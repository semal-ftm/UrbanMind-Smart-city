"""Pydantic schemas shared by the REST API, the WebSocket protocol and the agents."""
from __future__ import annotations

import time
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

IncidentType = Literal["road_accident", "building_fire", "power_outage", "traffic_congestion", "compound"]
TargetKind = Literal["building", "road", "power_zone", "junction"]
AgentState = Literal["idle", "active", "processing", "completed", "failed", "unavailable"]


def now() -> float:
    return time.time()


# ---------- City state sent by the browser simulation ----------
class Road(BaseModel):
    id: int
    x1: float
    z1: float
    x2: float
    z2: float
    w: float
    len: float
    major: bool = False
    one_way: int = 0
    a: str
    b: str
    kind: Optional[str] = None
    bridge: bool = False


class Junction(BaseModel):
    id: str
    x: float
    z: float
    phase: str = ""
    mode: str = "auto"


class Facility(BaseModel):
    id: str
    type: str
    name: str
    zone: Optional[str] = None
    x: float
    z: float


class PowerZone(BaseModel):
    id: str
    substation: str
    powered: bool = True
    supplies: list[str] = Field(default_factory=list)


class Building(BaseModel):
    id: str
    x: float
    z: float
    w: float
    d: float
    h: float = 0
    rot: float = 0
    type: str = ""


class CityStatic(BaseModel):
    source: str = "threejs"
    roads: list[Road]
    junctions: list[Junction]
    facilities: list[Facility]
    power_zones: list[PowerZone]
    buildings: list[Building] = Field(default_factory=list)


class Vehicle(BaseModel):
    id: str
    kind: str
    road: int
    t: float
    sign: int = 1
    x: float
    z: float
    speed: float
    service: Optional[str] = None
    ambient: bool = False


class SignalState(BaseModel):
    id: str
    phase: str
    mode: str = "auto"
    split: Optional[float] = None    # north-south green seconds the browser runs (swarm controllers may change it)


class ZonePower(BaseModel):
    """Live state of one power zone in the browser simulation."""
    zone: str
    powered: bool = True
    faulted: bool = False             # its own substation has a (simulated) fault
    fed_from: Optional[str] = None    # zone whose substation back-feeds it through a tie line


class PowerTelemetry(BaseModel):
    zones: list[ZonePower] = Field(default_factory=list)
    backup: list[str] = Field(default_factory=list)     # facilities running on their backup generator
    isolated: list[str] = Field(default_factory=list)   # buildings / facilities whose supply is isolated


class Telemetry(BaseModel):
    sim_time: float = 0
    vehicles: list[Vehicle] = Field(default_factory=list)
    signals: list[SignalState] = Field(default_factory=list)
    closures: list[int] = Field(default_factory=list)
    power: PowerTelemetry = Field(default_factory=PowerTelemetry)


# ---------- Incidents ----------
class Target(BaseModel):
    kind: TargetKind
    id: str
    name: Optional[str] = None
    # Optional exact point the operator clicked (world x/z). For roads it must lie on the segment.
    x: Optional[float] = None
    z: Optional[float] = None


class IncidentRequest(BaseModel):
    type: IncidentType
    target: Target
    severity: int = Field(3, ge=1, le=5)
    note: Optional[str] = Field(None, max_length=280)


Cue = Literal["smoke", "heat", "collision_sound", "stopped_traffic", "slow_traffic", "dark_signals", "dark_buildings"]


class SymptomReport(BaseModel):
    """Phase E: symptoms seen at a place, without saying what the incident is. The Vision Agent explains them by
    abduction and creates an incident only if the best explanation is confident and verified."""
    target: Target
    cues: list[Cue] = Field(..., min_length=1, max_length=7)
    severity: int = Field(3, ge=1, le=5)


class Location(BaseModel):
    """A target resolved against the city state: it exists, and these are its real coordinates."""
    kind: TargetKind
    id: str
    name: str
    x: float
    z: float
    zone: Optional[str] = None
    road_id: Optional[int] = None
    facility_type: Optional[str] = None


class Observation(BaseModel):
    id: str
    source: Literal["simulated", "telemetry", "cctv"] = "simulated"
    simulated: bool = True
    kind: IncidentType
    location: Location
    severity: int = 3
    confidence: float = 1.0
    evidence: dict[str, Any] = Field(default_factory=dict)
    observed_at: float = Field(default_factory=now)
    note: Optional[str] = None


class Incident(BaseModel):
    id: str
    type: IncidentType
    status: Literal["detected", "coordinating", "awaiting_specialists", "awaiting_approval", "responding", "on_scene",
                    "stabilised", "closed", "failed"] = "detected"
    location: Location
    components: list[dict[str, Any]] = Field(default_factory=list)
    severity: int = 3
    observations: list[str] = Field(default_factory=list)
    state_version: int = 0
    required_agents: list[str] = Field(default_factory=list)
    summary: Optional[str] = None
    summary_source: Optional[Literal["template", "llm"]] = None
    # Phase D: short result of the RCCA plan check (the full record is the plan.compared event).
    plan_check: Optional[dict[str, Any]] = None
    created_at: float = Field(default_factory=now)
    updated_at: float = Field(default_factory=now)


# ---------- Monitoring ----------
class AgentInfo(BaseModel):
    name: str
    title: str
    category: str
    agent_type: str
    phase: str
    implemented: bool
    responsibilities: str
    status: AgentState = "idle"
    task: Optional[str] = None
    summary: Optional[str] = None
    incident_id: Optional[str] = None
    updated_at: float = Field(default_factory=now)


Performative = Literal["INFORM", "REQUEST", "ALERT", "QUERY", "PROPOSE", "ACCEPT_PROPOSAL", "REJECT_PROPOSAL", "CONFIRM", "FAILURE"]
Mechanism = Literal["direct", "request_response", "publish_subscribe", "coordinator_mediated", "shared_knowledge", "negotiation"]
# Older `kind` values (kept so the existing monitor keeps working) mapped to the course performatives.
KIND_PERFORMATIVE = {"inform": "INFORM", "request": "REQUEST", "delegate": "REQUEST", "report": "INFORM", "notice": "ALERT",
                     "propose": "PROPOSE"}


class AgentMessage(BaseModel):
    """One structured agent message (FIPA-ACL style). `kind` is the older display category; `performative` is the
    speech act. Every message carries the incident, a priority, the evidence it is based on and the city state
    version it was written against, so a receiver can tell whether it is out of date."""
    id: str
    incident_id: Optional[str]
    sender: str
    recipient: str
    kind: Literal["inform", "request", "delegate", "report", "notice", "propose"]
    content: str
    data: dict[str, Any] = Field(default_factory=dict)
    ts: float = Field(default_factory=now)
    performative: Performative = "INFORM"
    mechanism: Mechanism = "direct"
    topic: Optional[str] = None
    priority: int = Field(3, ge=1, le=5)
    evidence: list[str] = Field(default_factory=list)
    state_version: int = 0
    in_reply_to: Optional[str] = None


class ToolCall(BaseModel):
    id: str
    incident_id: Optional[str]
    agent: str
    tool: str
    args: dict[str, Any] = Field(default_factory=dict)
    status: Literal["running", "ok", "error"] = "running"
    result: Any = None
    ts: float = Field(default_factory=now)


# ---------- Phase B: actions proposed by agents ----------
ActionType = Literal["dispatch_unit", "set_route", "signal_priority", "close_road",
                     "backup_power", "backfeed_zone", "isolate_power"]   # the last three: Phase C, Energy Agent
ActionStatus = Literal["proposed", "policy_rejected", "awaiting_operator", "approved", "rejected", "executing", "executed",
                       "failed", "released"]


class Action(BaseModel):
    """One proposal by a specialist agent. Agents only propose; the policy gate checks it, the operator (or the
    auto-approval mode) approves it, and only the executor applies it through the simulation adapter."""
    id: str
    incident_id: str
    agent: str
    type: ActionType
    resource: str
    params: dict[str, Any] = Field(default_factory=dict)
    priority: int = 0
    utility: float = 0.0
    rationale: str = ""
    status: ActionStatus = "proposed"
    checks: list[dict[str, Any]] = Field(default_factory=list)
    decided_by: Optional[str] = None
    result: Any = None
    state_version: int = 0
    created_at: float = Field(default_factory=now)
    updated_at: float = Field(default_factory=now)


# ---------- Phase C: evaluations by the Evaluator Agent ----------
class Evaluation(BaseModel):
    """What the Evaluator Agent concluded after an arrival, a failure, a timeout or the end of an incident: the
    prediction, what was really observed in the simulation, and a verdict. Only observed outcomes are verified."""
    id: str
    incident_id: str
    trigger: Literal["arrival", "timeout", "failure", "close"]
    subject: str
    predicted: dict[str, Any] = Field(default_factory=dict)
    observed: dict[str, Any] = Field(default_factory=dict)
    metrics: dict[str, Any] = Field(default_factory=dict)
    verdict: Literal["good", "acceptable", "poor", "failed", "info"] = "info"
    verified: bool = False
    notes: list[str] = Field(default_factory=list)
    ts: float = Field(default_factory=now)
