# Functional requirements and use cases

The status column says what the code does today. **Implemented** means the code exists and a test or a browser
end-to-end run exercised it. The tests are listed in the last column, and the browser runs are listed in
IMPLEMENTATION_GUIDE.md §10.

## 1. Functional requirements

| ID | Requirement | Acceptance criteria | Status / evidence |
|---|---|---|---|
| FR-01 | Detect incidents from simulated observations | Unknown targets rejected; duplicate at the same place suppressed; road incidents checked against telemetry | Implemented. `test_api::test_websocket_flow` |
| FR-02 | Explain symptoms by abduction | Ranked hypotheses with posteriors; checkable cues verified against the simulator; incident only if posterior ≥ 0.6, margin ≥ 0.2 and ≥ 1 verified supporting cue; otherwise a REQUEST naming the missing cues | Implemented. `test_phase_e::test_abduction_*`, `test_symptoms_*` |
| FR-03 | Adaptive activation | Only the agents listed in AGENTS_AND_REASONING §1 are activated per incident type and context; the decision is published as a reasoning trace | Implemented. `test_agents::test_coordinator_activates_only_needed_specialists`, `test_phase_e::test_messages_beliefs_*` |
| FR-04 | Agents behave by their type | Utility threshold (Traffic), goal search (Routing, Emergency), model-based reflex rules (Vision, Energy), hierarchy (Coordinator), learning (Evaluator), KEA (Knowledge) | Implemented. Unit and integration tests in phases B to E |
| FR-05 | Deductive rules with traces | Forward chaining to a fixed point; every firing traced (rule, IF, THEN, binding, conclusion) | Implemented. `test_deductive_*`, `test_traffic_rules_*` |
| FR-06 | Inductive learning, bounded | Junction penalty needs ≥ 2 samples and stays in 0-30 s; ETA calibration needs ≥ 3 samples and stays in 0.6-2.0; patterns need ≥ 3 observations | Implemented. `test_inductive_*`, `test_phase_c::test_evaluator_arrivals_calibrate_routing` |
| FR-07 | Belief base per agent | Facts, beliefs and rules kept separate; every item has the full field list; revisions keep (previous, updated, reason) | Implemented. `test_belief_revision_history_and_verification` |
| FR-08 | Verify safety-critical beliefs | Routing verifies a told "road blocked" against the simulator before acting; stale items marked after 60 s | Implemented. `test_closure_updates_beliefs_and_publish_subscribe` |
| FR-09 | Ontology with OWL-RL inference | `urbanmind.ttl` has the required classes, properties, axioms and rules; "H at risk" inferred by the property chain plus the intersection class; removed when the incident closes | Implemented. `test_owl_rl_infers_hospital_at_risk` |
| FR-10 | Dynamic knowledge graph | CONNECTS_TO, LOCATED_AT, BLOCKS, SUPPLIES, DEPENDS_ON, AFFECTS, REQUIRES, RESPONDS_TO added on incidents, closures, dispatches, power changes and congestion | Implemented. `test_dynamic_kg_relations`; browser run 2 (BLOCKS, RESPONDS_TO) |
| FR-11 | RAG over a curated repository | Markdown corpus chunked and embedded (fastembed or hashing fallback), FAISS index, provenance on every hit | Implemented. `test_rag_retrieves_with_provenance`; fastembed and FAISS verified on the live backend |
| FR-12 | Real MCP server | 10 tools registered, discoverable with tools/list, JSON-schema validation, per-agent permissions, errors as isError, every call logged; Streamable HTTP at `/mcp/` | Implemented. `test_mcp_server_*`; `scripts/mcp_demo.py` run against the live backend |
| FR-13 | KEA | Intent → source selection → MCP retrieval → provenance check → answer with citations (LLM only from evidence, citations checked; template otherwise) | Implemented. `test_kea_selects_sources_*`. LLM path: code exists but **not tested** (no API key here) |
| FR-14 | Memory per agent | working, short-term (TTL), episodic, semantic (with age check), procedural; agent-specific records | Implemented. `/api/memory/{agent}`; records written in executor and agents |
| FR-15 | Structured messages | All fields (performative, priority, evidence, state version, mechanism); six mechanisms used | Implemented. `test_messages_beliefs_*`; browser run 1 |
| FR-16 | Swarm signal control | Local observation, neighbour exchange, local rule, 10-26 s band, skips priority / manual / dark junctions, objective logged | Implemented. `test_swarm_controllers_are_local_and_safe`; browser run 1 (splits applied in the simulation) |
| FR-17 | RCCA plan check | ≤ 3 candidates, isolated shadow runs with matched seeds, invalid plans rejected, predicted vs actual compared, feedback to calibration | Implemented (Phase D, preserved). `test_phase_d.py` |
| FR-18 | Policy gate and operator approval | Every action checked at proposal and at execution; nothing executes without approval (or auto mode) | Implemented (Phase B, preserved). `test_phase_b.py` |
| FR-19 | Monitor panels from real execution | Agents, Messages, Reasoning, Beliefs, Knowledge (KG, inferences, KEA answer and evidence, MCP calls), Swarm, Memory, Results; no invented data | Implemented. Browser runs 1-3, screenshots |
| FR-20 | Optional online sources | Off unless configured; results labelled `external` with URL and time | Code implemented; **not exercised against a real online repository** in this environment |

## 2. Use cases

Each use case lists its trigger, actors, agents (with type), reasoning, rules, messages, knowledge sources, belief
updates, flows and expected result.

### UC-1 Road accident

- **Trigger:** the operator starts a road accident at a road or traffic light.
- **Actors:** operator, simulation.
- **Agents:**
  - Vision (MBR)
  - Coordinator (H)
  - Traffic (U)
  - Routing (G)
  - Emergency (G)
  - Knowledge (KEA), if severity ≥ 4
  - Evaluator (L), after actions
- **Reasoning:**
  - deductive activation
  - E2 ⇒ ambulance
  - goal search for the fastest ambulance
  - T3 closure if a detour exists
  - utility for each signal hold
- **Rules:** R7, R6, policy "closure needs a detour", RT1.
- **Messages:**
  - REQUEST (delegate)
  - QUERY Emergency → Routing, with INFORM in reply
  - PROPOSE
  - ACCEPT_PROPOSAL / REJECT_PROPOSAL
  - INFORM to the operator
  - CONFIRM from the Evaluator
- **Knowledge:** live road load; KG (BLOCKS, CONNECTS_TO, REQUIRES Ambulance); guidelines (RAG) when Knowledge is
  active.
- **Belief updates:**
  - Vision: road blocked (fact) once the closure executes
  - Routing: told, then verified
  - Emergency: service available count
- **Normal flow:** detect → activate → propose (dispatch, route, closure, signal holds) → RCCA → policy gate →
  approve → execute → arrival → evaluation (CONFIRM, calibration).
- **Alternative flows:**
  - no free ambulance → REQUEST more units (E3)
  - no detour → no closure (notice)
  - unit leaves its route → re-route
  - road blocked later → publish-subscribe re-route
- **Expected:** ambulance on scene, road closed, KG shows `unit RESPONDS_TO incident` and `incident BLOCKS road`.
  This was verified in browser run 2.

### UC-2 Building fire

- **Trigger:** fire at a building.
- **Agents:**
  - Vision
  - Coordinator
  - Emergency
  - Routing
  - Traffic
  - Energy and Knowledge, when the building is in a power zone or is a facility
  - Evaluator
- **Reasoning:**
  - OWL-RL: the zone's critical facilities are at risk
  - E1 ⇒ fire truck
  - EN1 / R3 (a hospital is isolated only after backup)
  - RCCA plan comparison
- **Rules:** R1, R3, R8, R9.
- **Messages:** Knowledge INFORM (shared knowledge, at-risk list, guideline citation), Energy PROPOSE isolation,
  Coordinator ACCEPT_PROPOSAL.
- **Knowledge:**
  - ontology inference
  - `fire_guidelines.md` and `power_policies.md` (curated, synthetic)
  - previous verified incidents
- **Belief updates:** Energy: zone powered; the at-risk conclusion is written in the KG.
- **Alternative flows:**
  - fire at a hospital → backup first, then isolation
  - fire at a substation → isolation forbidden (R9)
- **Expected:** fire engine dispatched, isolation proposed, at-risk hospital highlighted. Verified in browser run 1
  (H-02 and FS-01 at risk).

### UC-3 Congestion

- **Trigger:** a traffic jam is reported, or a road becomes dense in telemetry.
- **Agents:** Vision, Coordinator, Traffic, plus Routing if severity ≥ 3; swarm controllers all the time.
- **Reasoning:**
  - Vision compares the road with its baseline
  - T1 / T2 deduction
  - inductive pattern counting
  - swarm max-pressure
- **Messages:** Traffic PROPOSE signal priority; the `road.congested` belief is revised by the situation monitor.
- **Knowledge:** live traffic (`get_traffic_status`); congestion value in the KG.
- **Alternative flow:** utility ≤ 0 → no hold (notice).
- **Expected:** a reasoning trace "Is road X congested?" with T1 / T2, and the pattern counts stored.

### UC-4 Power outage

- **Trigger:** power cut in a zone.
- **Agents:**
  - Energy
  - Knowledge
  - Coordinator
  - Traffic, if there are signals in the zone
  - Emergency, if there is a hospital in the zone
  - Evaluator
- **Reasoning:** EN2 (backup), EN3 (all-way stop), tie-line choice, RCCA back-feed overload check, OWL-RL `DarkZone`.
- **Rules:** R2, R4, R5.
- **Messages:** `zone.power` ALERT (publish-subscribe), Energy PROPOSE, Evaluator power-restored metric.
- **Expected:** hospitals on backup, zone back-fed, dark zone shown in inferences. Tested in Phase C and D tests, and
  browser run 3 (P-02 dark, H-02 at risk).

### UC-5 Routing around a blocked road

- **Trigger:** a closure appears in telemetry (roadworks or an executed closure) while units are driving.
- **Agents:**
  - Vision (perceives)
  - Routing (subscriber)
  - Traffic and Knowledge (subscribers)
  - executor
- **Reasoning:**
  1. Routing verifies the told belief against the simulator.
  2. RT1 excludes the road.
  3. RT2 finds the routes that need an alternative.
  4. Routing plans the new route (goal search).
- **Messages:** ALERT on topic `road.blocked`; Routing REQUEST to the executor; INFORM with the new route.
- **Belief updates:** Routing `road:N blocked` goes from unverified (told) to verified (simulator).
- **Expected:** affected units re-routed; tested in `test_closure_updates_beliefs_and_publish_subscribe`.
  The re-route itself needs a unit driving over that road. That part uses the existing off-route re-route code
  (Phase B tests).

### UC-6 Multiple emergencies

- **Trigger:** two or more incidents open at the same time, or one compound incident.
- **Agents:** the union of each incident's agents; the Coordinator runs one LangGraph thread per incident.
- **Reasoning:**
  - "no double assignment" rule
  - E3 when a service runs out
  - RCCA per incident, with the other incidents' live actions included in the snapshot
- **Expected:** units are never assigned twice; a compound incident inherits all component rules (R10).
  Tested in `test_api::test_compound_emergency_components` and browser run 3 (outage plus accident together).
