"""Contracts for the eight agents: role, inputs, outputs, activation conditions and tools.

`implemented` reflects the code that exists today. Agents that are not implemented are never shown as
working; the coordinator records that their delegation is deferred.
"""
from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True)
class AgentSpec:
    name: str
    title: str
    category: str
    agent_type: str
    phase: str
    implemented: bool
    responsibilities: str
    inputs: tuple[str, ...] = field(default_factory=tuple)
    outputs: tuple[str, ...] = field(default_factory=tuple)
    activation: str = ""
    tools: tuple[str, ...] = field(default_factory=tuple)


SPECS: dict[str, AgentSpec] = {s.name: s for s in [
    AgentSpec("vision", "Vision Agent", "perception", "Reactive, learning-based", "A", True,
              "Turns simulated observations and live telemetry into validated, de-duplicated incident detections.",
              ("simulated observations", "vehicle telemetry"), ("detections", "duplicate notices"),
              "Every observation; every telemetry update (baseline learning).",
              ("resolve_target", "road_telemetry", "active_incident_index")),
    AgentSpec("coordinator", "Coordinator Agent", "orchestration", "Deliberative, hierarchical", "A", True,
              "Keeps the shared incident state, decides which specialists to activate, collects and reconciles proposals, "
              "and (Phase D) tests up to 3 candidate plans in the shadow simulator before choosing one (RCCA).",
              ("detections", "specialist proposals"), ("delegations", "tested candidate plans", "chosen plan", "summary"),
              "Every new incident.", ("activation_rules", "city_context", "resolve_conflicts", "rcca.candidates", "shadow.rollout", "llm.explain")),
    AgentSpec("traffic", "Traffic Agent", "traffic", "Utility-based", "B", True,
              "Reads counts, densities, queues and signal states; proposes signal phases with delay and priority utility.",
              ("telemetry", "signal states"), ("signal-priority proposals", "road-closure proposals"), "Incidents on or near roads and junctions.",
              ("road_load", "junctions_on_route", "cross_traffic", "detour_exists")),
    AgentSpec("routing", "Routing Agent", "routing", "Search-based", "B", True,
              "Builds the road graph and finds feasible routes, alternatives and arrival times around blocked roads.",
              ("road graph", "closures"), ("routes", "ETAs"), "Dispatch or diversion needed.",
              ("routing.eta", "routing.alternatives", "routing.replan", "detour_exists")),
    AgentSpec("emergency", "Emergency Agent", "response", "Goal-based", "B", True,
              "Tracks emergency units and proposes the nearest suitable available unit by route travel time.",
              ("units", "routes"), ("dispatch proposals",), "Incidents needing a response unit.",
              ("unit_registry", "routing.eta")),
    AgentSpec("energy", "Energy Agent", "energy", "Rule- and goal-based", "C", True,
              "Tracks power zones and dependencies; proposes backup power for hospitals, back-feeding dark zones through tie "
              "lines, and isolating burning buildings.",
              ("live zone power state", "knowledge-graph facts and safety rules"), ("backup / back-feed / isolation proposals",),
              "Power outages, and fires in a powered building.",
              ("power.zone_state", "kg.sparql", "kg.facility_kind")),
    AgentSpec("knowledge", "Knowledge Agent", "knowledge", "Knowledge-based", "C", True,
              "Maintains the city knowledge graph (RDF ontology, RDFLib) and answers grounded facts and safety rules with SPARQL.",
              ("city state", "ontology (urbanmind.ttl)"), ("facts", "applicable safety rules"),
              "Road accidents, fires, outages and compound emergencies.",
              ("kg.add_incident", "kg.sparql")),
    AgentSpec("evaluator", "Evaluator Agent", "evaluation", "Feedback-based adaptive", "C", True,
              "After execution, failure, timeout or close, compares predicted and observed outcomes, stores verified results "
              "and feeds an ETA calibration back to the Routing Agent.",
              ("predictions", "observed results from the simulation"), ("evaluations", "verified episodes", "ETA calibration"),
              "After arrival, failure, timeout or close.",
              ("evaluate.arrival", "evaluate.close", "routing.calibration")),
]}
