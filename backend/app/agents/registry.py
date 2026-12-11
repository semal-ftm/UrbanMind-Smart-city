"""Contracts for the eight agents, in the course's agent taxonomy.

The system as a whole is an **Adaptive Hierarchical Multi-Agent System**: the Coordinator (hierarchical) sits above
the specialists and activates only the ones an incident needs; the Evaluator (learning) closes the loop after
actions complete or fail; the swarm signal controllers (simple reflex) work bottom-up without a central controller.

For every agent the contract lists: type, responsibilities, inputs, outputs, activation, reasoning, memory,
beliefs, rules, communication, decision logic and why that type fits. The monitor and /api/agents show it.
`implemented` reflects the code that exists today.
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
    reasoning: tuple[str, ...] = field(default_factory=tuple)
    memory: tuple[str, ...] = field(default_factory=tuple)
    beliefs: tuple[str, ...] = field(default_factory=tuple)
    rules: tuple[str, ...] = field(default_factory=tuple)
    communication: tuple[str, ...] = field(default_factory=tuple)
    decision_logic: str = ""
    justification: str = ""

    def contract(self) -> dict:
        return {k: getattr(self, k) for k in ("inputs", "outputs", "activation", "tools", "reasoning", "memory", "beliefs",
                                              "rules", "communication", "decision_logic", "justification")}


SYSTEM_TYPE = "Adaptive Hierarchical Multi-Agent System"

SPECS: dict[str, AgentSpec] = {s.name: s for s in [
    AgentSpec("vision", "Vision Agent", "perception", "Model-Based Reflex", "A", True,
              "Turns simulated observations, reported symptoms and live telemetry into validated, de-duplicated incident "
              "detections; explains symptoms by abduction and asks for more evidence when they are ambiguous.",
              ("simulated observations", "reported symptoms (smoke, stopped traffic, dark signals...)", "vehicle telemetry"),
              ("detections", "duplicate notices", "hypotheses", "REQUEST for more information"),
              "Always on: every observation and every telemetry update (baseline learning).",
              ("resolve_target", "road_telemetry", "active_incident_index", "abduce.symptoms", "verify.cue"),
              ("abductive: symptoms -> best explaining incident (naive-Bayes), verified before dispatch",
               "inductive: per-road speed baseline (EMA) learned from telemetry",
               "deductive: duplicate rule (same type + same place = same incident)"),
              ("short-term: recent symptom reports", "semantic: per-road speed baselines", "episodic: detections"),
              ("hypothesis(incident at X) with posterior", "road X congested (telemetry)"),
              ("V1 IF posterior < 0.6 or nothing verified THEN request more information",
               "V2 IF >= 3 stopped vehicles on a road THEN suspect blockage (simple reflex)"),
              ("INFORM detection to Coordinator", "REQUEST more evidence from the operator", "ALERT duplicate"),
              "Condition-action rules over an internal model of each road (its learned baseline), so it reacts to the "
              "current percept *and* to what it remembers about that road.",
              "Model-based reflex fits perception: it must react immediately to each percept, but a percept alone "
              "(a slow road) is ambiguous without an internal model of what is normal for that road."),
    AgentSpec("coordinator", "Coordinator Agent", "orchestration", "Hierarchical", "A", True,
              "Top of the hierarchy: keeps the shared incident state, activates only the specialists an incident needs, "
              "mediates their messages, reconciles proposals and runs RCCA (tests up to 3 candidate plans in the shadow "
              "simulator before choosing one).",
              ("detections", "specialist proposals", "beliefs of specialists"), ("delegations", "tested candidate plans",
                                                                                 "ACCEPT/REJECT_PROPOSAL", "summary"),
              "Every new incident.", ("activation_rules", "city_context", "resolve_conflicts", "rcca.candidates", "shadow.rollout", "llm.explain"),
              ("deductive: activation rules (incident type + context -> agents)",
               "deductive: hard safety constraints reject a plan (C1)", "counterfactual: shadow rollouts compare plans"),
              ("working: LangGraph state per incident (checkpointed)", "procedural: activation rules", "episodic: plan records"),
              ("which agents are needed for incident X", "plan P is feasible / rejected"),
              ("C1 IF plan violates a hard constraint THEN reject", "C2 IF fire in a power zone THEN activate Energy"),
              ("REQUEST (delegate) to specialists", "ACCEPT_PROPOSAL / REJECT_PROPOSAL + counter-PROPOSE", "INFORM all"),
              "Decomposes the incident into sub-goals, delegates them to lower-level agents, then selects the plan with "
              "the lowest risk-aware loss among the feasible tested candidates.",
              "Hierarchical control fits cascading emergencies: one agent must see the whole incident, decide who works "
              "on it and resolve conflicts, while specialists stay simple and focused."),
    AgentSpec("traffic", "Traffic Agent", "traffic", "Utility-Based", "B", True,
              "Reads counts, densities, queues and signal states; proposes signal priority and closures by expected "
              "utility, and remembers recurrent congestion patterns.",
              ("telemetry", "signal states", "routes"), ("signal-priority proposals", "road-closure proposals", "congestion beliefs"),
              "Accidents, fires with an access road, outages with signal junctions, congestion.",
              ("road_load", "junctions_on_route", "cross_traffic", "detour_exists"),
              ("utility: priority x red wait saved - held cross traffic x hold x weight",
               "deductive: T1-T3 density/blocked rules", "inductive: recurrent congestion per road and hour"),
              ("short-term: last road loads", "episodic: congestion patterns per road/hour", "procedural: thresholds"),
              ("road X congested", "road X has recurrent congestion at hour H"),
              ("T1 IF density > threshold THEN congested", "T2 IF congested and junction controls road THEN adjust signal",
               "T3 IF blocked and detour exists THEN close to traffic"),
              ("PROPOSE signal_priority / close_road to Coordinator", "subscribes to topic road.blocked"),
              "Evaluates each candidate signal hold by its utility and proposes it only if the utility is positive.",
              "Signal control is a trade-off (an ambulance's delay against many held cars); a utility function makes the "
              "trade-off explicit and comparable."),
    AgentSpec("routing", "Routing Agent", "routing", "Goal-Based", "B", True,
              "Builds the road graph and searches for routes that reach the goal (the incident) around blocked roads, "
              "with alternatives, using learned junction delay penalties.",
              ("road graph", "closures", "learned junction penalties"), ("routes", "ETAs", "re-routes"),
              "Whenever a unit must reach a goal (dispatch) or a diversion is needed.",
              ("routing.eta", "routing.alternatives", "routing.replan", "detour_exists"),
              ("goal-directed search: Dijkstra / Yen k-shortest to the goal",
               "deductive: RT1 blocked road -> excluded from every route", "inductive: junction delay penalty"),
              ("procedural: ETA calibration, junction penalties", "episodic: route performance per dispatch"),
              ("road X blocked", "route R needs an alternative"),
              ("RT1 IF blocked(road) THEN exclude(road)", "RT2 IF route uses an excluded road THEN find alternative"),
              ("INFORM route to Coordinator", "subscribes to topic road.blocked (re-plan affected routes)"),
              "Searches the state space (road graph) for an action sequence that reaches the goal at the lowest cost.",
              "Routing has a clear goal (reach the incident) and needs look-ahead over many possible paths: a goal-based "
              "agent with search is the textbook fit."),
    AgentSpec("emergency", "Emergency Agent", "response", "Goal-Based", "B", True,
              "Keeps the unit registry and plans which unit(s) reach the goal (incident) first, using Routing ETAs; "
              "remembers dispatch outcomes.",
              ("units", "routes", "confirmed incident type"), ("dispatch proposals", "dispatch outcomes"),
              "Incidents that need a response unit (accident, fire, outage with a hospital).",
              ("unit_registry", "routing.eta"),
              ("goal-based: choose the unit that achieves 'unit on scene' soonest",
               "deductive: E1 confirmed fire -> fire truck, E2 accident -> ambulance"),
              ("episodic: dispatch outcomes (unit, predicted, observed)", "semantic: unit registry"),
              ("unit U available", "incident X requires service S"),
              ("E1 IF confirmed fire THEN require fire truck", "E2 IF confirmed accident THEN require ambulance",
               "E3 IF required service has no free unit THEN request more units (reflex)"),
              ("PROPOSE dispatch_unit to Coordinator", "QUERY Routing for ETAs"),
              "For each required service, ranks available units by route travel time and proposes the best.",
              "Dispatch is defined by a goal state (a suitable unit at the incident); the agent compares how well each "
              "option reaches it."),
    AgentSpec("energy", "Energy Agent", "energy", "Model-Based Reflex", "C", True,
              "Tracks power zones and dependencies (its internal model of the grid) and reacts to outages and fires with "
              "backup power, back-feeding and isolation proposals that satisfy the safety rules.",
              ("live zone power state", "knowledge-graph facts and safety rules"), ("backup / back-feed / isolation proposals",),
              "Power outages, and fires in a powered building.",
              ("power.zone_state", "kg.sparql", "kg.facility_kind"),
              ("deductive: EN1-EN3 grid rules over the KG", "model-based: zone state + tie-line model decide the reaction"),
              ("semantic: grid topology", "short-term: last zone states", "procedural: grid rules"),
              ("zone Z powered", "hospital H on backup", "isolation of B is safe"),
              ("EN1 IF isolate a protected hospital without backup THEN reject",
               "EN2 IF zone dark and hospital in zone THEN backup", "EN3 IF zone dark THEN its junctions are all-way stops (reflex)"),
              ("PROPOSE energy actions to Coordinator", "QUERY Knowledge for zone facts"),
              "Condition-action rules applied to an internal model of the grid (which zone feeds which, which tie lines exist).",
              "Grid reactions are well-defined rules (backup before isolation), but which rule applies depends on hidden "
              "state (who feeds whom) that only an internal model tracks."),
    AgentSpec("knowledge", "Knowledge Agent (KEA)", "knowledge", "Knowledge Enhanced Agent (KEA)", "C", True,
              "Knowledge Enhanced Agent: answers questions by choosing the best source (live simulator, knowledge graph, "
              "ontology + OWL-RL inference, RAG repository, previous verified incidents, optional online repository) "
              "through the MCP server, checks provenance, and lets the LLM explain only from what was retrieved.",
              ("city state", "ontology (urbanmind.ttl)", "RAG corpus", "MCP tools"), ("facts", "safety rules", "inferences",
                                                                                        "grounded explanations with citations"),
              "Accidents (when relevant), fires, outages, compound emergencies, and any operator question.",
              ("mcp:get_city_state", "mcp:query_knowledge_graph", "mcp:query_ontology", "mcp:retrieve_emergency_guidelines",
               "mcp:retrieve_previous_incidents", "mcp:search_knowledge_repository", "kg.add_incident", "kg.sparql"),
              ("deductive: OWL-RL entailment + SPARQL inference rules (e.g. hospital at risk)",
               "retrieval: semantic search over the curated repository"),
              ("semantic: knowledge graph + ontology", "episodic: previous verified incidents", "long-term: RAG index"),
              ("facility F at risk", "rule R applies to incident X"),
              ("K1 IF incident affects zone Z and Z supplies critical facility F THEN F atRisk (ontology rule)",
               "K2 IF no source returns evidence THEN answer 'unknown' (never invent)"),
              ("INFORM facts to Coordinator", "shared knowledge: knowledge graph read by every agent",
               "request-response over MCP"),
              "Classifies the question's intent, selects the source(s), retrieves through MCP, keeps only answers with "
              "provenance, then builds the explanation from the retrieved text.",
              "Emergencies need facts that are not in any single agent's percepts (procedures, dependencies, history); a "
              "KEA combines symbolic knowledge, retrieval and an LLM while keeping every claim traceable."),
    AgentSpec("evaluator", "Evaluator Agent", "evaluation", "Learning", "C", True,
              "Learning element of the system: after execution, failure, timeout or close it compares predicted and "
              "observed outcomes and updates ETA calibration, junction delay penalties and plan memory (bounded learning).",
              ("predictions", "observed results from the simulation"), ("evaluations", "verified episodes", "ETA calibration",
                                                                        "junction penalties", "plan outcomes"),
              "After actions complete or fail (arrival, failure, timeout, close).",
              ("evaluate.arrival", "evaluate.close", "routing.calibration", "learn.junction_delay"),
              ("inductive: median ratio -> ETA calibration (bounded 0.6-2.0)",
               "inductive: junction delay EMA (bounded 0-30 s)", "deductive: verdict thresholds"),
              ("episodic: successful and failed plans", "procedural: learned parameters"),
              ("plan P succeeded / failed", "junction J delays units"),
              ("L1 IF |error| <= 20 % THEN good", "L2 IF >= 3 samples THEN update calibration (bounded)",
               "L3 IF unit late THEN share delay among route junctions"),
              ("INFORM evaluation to Coordinator", "INFORM calibration / penalties to Routing (CONFIRM on success, FAILURE on fail)"),
              "Critic + learning element: measures performance against the prediction and changes the parameters the "
              "other agents use.",
              "Without feedback the system repeats its mistakes; a learning agent turns observed outcomes into better "
              "future predictions, with bounds so it cannot learn something unsafe."),
]}
