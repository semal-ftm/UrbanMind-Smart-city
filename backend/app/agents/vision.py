"""Vision Agent (model-based reflex; abductive explanation of symptoms).

Phase A inputs are *simulated observations*: an operator injects an event for a real building, road or power
zone, and every observation and detection is labelled `simulated`. The agent:

- validates the target against the city state (it must exist),
- checks road incidents against live telemetry from the browser simulation and reports what it measured,
- learns a per-road traffic baseline (exponential moving average of vehicle counts) from telemetry, used to
  judge whether measured traffic on a road is unusual,
- suppresses duplicate alerts for an incident that is already active at the same place.

`CctvSource` is the interface a future OpenCV detector will implement; it is not used in Phase A.

Phase E: the agent is model-based reflex: condition-action rules (V2: >= 3 stopped vehicles => suspect a blockage)
applied to an internal model (each road's learned baseline). It also explains *symptoms* by abduction: given cues
such as smoke, stopped traffic or dark signals at a place, it ranks the incidents that would explain them
(reasoning.Abducer), verifies the cues the simulator can check (traffic on the road, power of the zone), and only
then confirms an incident; otherwise it asks for more information (rule V1).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Iterable, Optional, Protocol

from ..memory import AgentMemory
from ..models import Incident, Location, Observation
from ..reasoning import Abducer, RuleEngine, vision_rules
from ..state import CityState

DEFAULT_RULES = {
    # A second alert of the same type is a duplicate if it is at the same place as an active incident,
    # or (road incidents) on the same road segment within this distance.
    "dedupe_radius_m": 80.0,
    # Congestion evidence: at least this many vehicles, mean speed below this, and above the learned baseline.
    "congestion_min_vehicles": 4,
    "congestion_max_mean_speed_mps": 3.0,
    "congestion_baseline_factor": 1.8,
    # Baseline learning rate per telemetry update.
    "baseline_alpha": 0.02,
}


class ObservationSource(Protocol):
    name: str

    def poll(self) -> list[Observation]: ...


class SimulatedEventSource:
    """Operator-injected events from the scenario controls. Every observation is labelled simulated."""
    name = "simulated"

    def __init__(self) -> None:
        self._queue: list[Observation] = []

    def push(self, observation: Observation) -> None:
        observation.source, observation.simulated = "simulated", True
        self._queue.append(observation)

    def poll(self) -> list[Observation]:
        items, self._queue = self._queue, []
        return items


class CctvSource:
    """Future OpenCV CCTV detector. Phase A does not process video."""
    name = "cctv"

    def __init__(self, camera_id: str, stream_url: str, location_id: str):
        self.camera_id, self.stream_url, self.location_id = camera_id, stream_url, location_id

    def poll(self) -> list[Observation]:
        raise NotImplementedError("CCTV detection with OpenCV is planned; Phase A uses simulated observations only.")


@dataclass
class Detection:
    observation_id: str
    duplicate_of: Optional[str]
    kind: str
    location_key: str
    simulated: bool
    confidence: float
    telemetry: Optional[dict[str, Any]] = None
    telemetry_supports: Optional[bool] = None
    reasons: list[str] = field(default_factory=list)

    @property
    def is_new(self) -> bool:
        return self.duplicate_of is None

    def as_dict(self) -> dict[str, Any]:
        return {"observation_id": self.observation_id, "duplicate_of": self.duplicate_of, "kind": self.kind,
                "location_key": self.location_key, "simulated": self.simulated, "confidence": self.confidence,
                "telemetry": self.telemetry, "telemetry_supports": self.telemetry_supports, "reasons": self.reasons}


class VisionAgent:
    name = "vision"

    def __init__(self, state: CityState, memory: AgentMemory):
        self.state = state
        self.memory = memory
        self.simulated = SimulatedEventSource()
        self.baseline: dict[int, float] = {}
        self.telemetry_updates = 0
        for key, value in DEFAULT_RULES.items():
            if memory.rule(key) is None:
                memory.set_rule(key, value)
        self.abducer = Abducer(min_posterior=0.6, min_margin=0.2)
        self.rule_engine = RuleEngine(vision_rules(self.abducer.min_posterior))
        self.power_state = None   # set by the app: zone -> {"powered": bool, ...} (Energy Agent's live view)
        memory.set_rule("deductive_rules", [r.describe() for r in self.rule_engine.rules])

    # ---------- abduction (Phase E) ----------
    @staticmethod
    def candidates(loc: Location) -> list[str]:
        """Which incidents could be at this place at all (an accident needs a road, an outage a power zone...)."""
        out = []
        if loc.kind == "building":
            out.append("building_fire")
        if loc.road_id is not None:
            out += ["road_accident", "traffic_congestion"]
        if loc.zone:
            out.append("power_outage")
        return out

    def verify_cue(self, cue: str, loc: Location) -> Optional[bool]:
        """True / False when the simulator can confirm or contradict the cue; None when it cannot be checked."""
        if cue in ("stopped_traffic", "slow_traffic"):
            if loc.road_id is None:
                return None
            ev = self.road_evidence(loc.road_id)
            if ev["vehicles"] < 2:
                return None
            if cue == "stopped_traffic":
                return ev["stopped"] >= 2
            return ev["mean_speed_mps"] is not None and ev["mean_speed_mps"] <= self.rules()["congestion_max_mean_speed_mps"]
        if cue in ("dark_signals", "dark_buildings"):
            if not loc.zone or self.power_state is None:
                return None
            st = self.power_state(loc.zone)
            return None if st is None else not bool(st.get("powered", True))
        return None   # smoke, heat, collision sounds: no sensor in the simulation (CctvSource would check them)

    def abduce(self, cues: list[str], loc: Location) -> dict[str, Any]:
        result = self.abducer.explain(cues, lambda c: self.verify_cue(c, loc), self.candidates(loc))
        best = result["best"]
        facts = set()
        if best:
            facts.add(("best", "posterior", best["posterior"]))
            facts.add(("best", "verified_cues", len(result["supporting_verified_cues"])))
        if loc.road_id is not None:
            facts.add((f"road:{loc.road_id}", "stopped_vehicles", self.state.road_load(loc.road_id)["stopped"]))
        derived, trace = self.rule_engine.run(facts)
        result["rule_trace"] = trace
        result["reflex"] = [list(c) for c in derived if c[1] == "suspect_blockage"]
        if any(c[1] == "request_more_information" for c in derived) and result["decision"] == "confirm":
            result["decision"] = "request_more_information"
        self.memory.observe(f"symptoms:{loc.kind}:{loc.id}", {"cues": cues, "decision": result["decision"]}, ttl_s=120)
        return result

    def rules(self) -> dict[str, Any]:
        return {k: self.memory.rule(k, v) for k, v in DEFAULT_RULES.items()}

    # ---------- learning from telemetry ----------
    def learn(self) -> None:
        """Update each road's baseline vehicle count from the latest telemetry (roads with no vehicles decay)."""
        alpha = float(self.memory.rule("baseline_alpha", DEFAULT_RULES["baseline_alpha"]))
        counts: dict[int, int] = {}
        for v in self.state.telemetry.vehicles:
            counts[v.road] = counts.get(v.road, 0) + 1
        for road in set(self.baseline) | set(counts):
            prev = self.baseline.get(road, 0.0)
            value = prev + alpha * (counts.get(road, 0) - prev)
            if value < 0.01 and road not in counts:
                self.baseline.pop(road, None)
            else:
                self.baseline[road] = value
        self.telemetry_updates += 1

    def road_evidence(self, road_id: int) -> dict[str, Any]:
        load = self.state.road_load(road_id)
        load["baseline_vehicles"] = round(self.baseline.get(road_id, 0.0), 3)
        load["baseline_updates"] = self.telemetry_updates
        return load

    def congestion_supported(self, evidence: dict[str, Any]) -> bool:
        rules = self.rules()
        count, speed = evidence["vehicles"], evidence["mean_speed_mps"]
        return (count >= rules["congestion_min_vehicles"] and speed is not None
                and speed <= rules["congestion_max_mean_speed_mps"]
                and count >= rules["congestion_baseline_factor"] * max(evidence["baseline_vehicles"], 1.0))

    # ---------- detection ----------
    def location_key(self, observation: Observation) -> str:
        loc = observation.location
        return f"{loc.kind}:{loc.id}"

    def find_duplicate(self, observation: Observation, active: Iterable[Incident]) -> Optional[str]:
        radius = float(self.memory.rule("dedupe_radius_m", DEFAULT_RULES["dedupe_radius_m"]))
        loc = observation.location
        for incident in active:
            if incident.type != observation.kind:
                continue
            other = incident.location
            if other.kind == loc.kind and other.id == loc.id:
                return incident.id
            if (loc.road_id is not None and loc.road_id == other.road_id and loc.kind in ("road", "junction")
                    and math.hypot(loc.x - other.x, loc.z - other.z) <= radius):
                return incident.id
        return None

    def detect(self, observation: Observation, active: Iterable[Incident]) -> Detection:
        reasons = [f"Simulated observation from the {observation.source} source (not a real sensor reading)."]
        detection = Detection(observation_id=observation.id, duplicate_of=self.find_duplicate(observation, active),
                              kind=observation.kind, location_key=self.location_key(observation),
                              simulated=observation.simulated, confidence=observation.confidence, reasons=reasons)
        loc = observation.location
        if loc.road_id is not None and observation.kind in ("road_accident", "traffic_congestion", "compound"):
            evidence = self.road_evidence(loc.road_id)
            detection.telemetry = evidence
            if observation.kind == "traffic_congestion":
                detection.telemetry_supports = self.congestion_supported(evidence)
                reasons.append(
                    f"Live telemetry on road {loc.road_id}: {evidence['vehicles']} vehicles, mean speed "
                    f"{evidence['mean_speed_mps']} m/s, learned baseline {evidence['baseline_vehicles']}. "
                    + ("This supports congestion." if detection.telemetry_supports else
                       "This does not currently show congestion; the alert stands as a simulated event."))
        if detection.duplicate_of:
            reasons.append(f"Same {observation.kind.replace('_', ' ')} already active as {detection.duplicate_of}; alert suppressed.")
        self.memory.episode(observation.id, {"observation": observation.model_dump(), "detection": detection.as_dict()})
        return detection
