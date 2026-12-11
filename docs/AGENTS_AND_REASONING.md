# Agents, reasoning, beliefs, memory and communication

The system type is an **Adaptive Hierarchical Multi-Agent System**:

- **Hierarchical:** the Coordinator sits above the specialists.
- **Adaptive:** only the agents an incident needs are activated, and agents learn from outcomes.
- **Bottom-up:** the swarm signal controllers are simple-reflex agents with no central controller.

Code: `backend/app/agents/*.py`, `backend/app/reasoning.py`, `backend/app/beliefs.py`, `backend/app/memory.py`,
`backend/app/runtime.py`, `backend/app/swarm.py`. The full contracts are in `backend/app/agents/registry.py` and at
`GET /api/agents`.

## 1. The eight agents

| Agent | Type (course) | What makes it that type in the code |
|---|---|---|
| Vision | Model-Based Reflex | Condition-action rules (duplicate rule; V2: ≥3 stopped vehicles ⇒ suspect blockage) applied to an internal model: each road's learned speed/count baseline (EMA). |
| Traffic | Utility-Based | Proposes a signal hold only if utility = priority × red-wait saved − held cross traffic × hold × weight > 0. |
| Emergency | Goal-Based | The goal is "a suitable unit on scene as soon as possible". Rules E1/E2 deduce the goal; candidate units are compared by how fast they reach it (route ETA). |
| Energy | Model-Based Reflex | Grid rules (EN1-EN3) applied to its internal model of the grid: which zone is dark, who feeds whom, tie lines, backups. |
| Routing | Goal-Based | Searches the road graph toward the goal (Dijkstra, Yen k-shortest). RT1/RT2 exclude blocked roads. |
| Knowledge | Knowledge Enhanced Agent (KEA) | Chooses a source per question, retrieves through MCP, checks provenance, uses ontology inference, and lets the LLM explain only from evidence. |
| Coordinator | Hierarchical | Decomposes the incident, activates and delegates to specialists, resolves conflicts, runs RCCA, accepts or rejects proposals. |
| Evaluator | Learning | Critic plus learning element: compares predicted and observed outcomes, then updates ETA calibration, junction delay penalties and plan memory (all bounded). |
| Swarm controllers (one per research junction) | Simple Reflex (+ local adaptation) | Local queue → green split rule; they talk only with their two neighbours. |

The table below gives each agent's contract. Every field is also in `registry.py`.

| Agent | Responsibilities | Inputs | Outputs | Activation | Memory | Beliefs | Communication |
|---|---|---|---|---|---|---|---|
| Vision | Validates and de-duplicates detections; explains symptoms | simulated observations, symptom reports, telemetry | detections, hypotheses, REQUEST for evidence | always on | short-term symptom reports; semantic baselines; episodic detections | road blocked (fact), hypothesis (abductive) | INFORM to Coordinator, REQUEST to operator, publishes `road.blocked` |
| Traffic | Signal priority, closures, congestion patterns | telemetry, routes | signal_priority / close_road proposals | accident, fire with an access road, outage with junctions, congestion | short-term road loads; episodic `pattern:road:hour`; procedural counts | road congested, road blocked (told) | PROPOSE; subscribes to `road.blocked`, `zone.power` |
| Routing | Routes, ETAs, re-routes | road graph, closures, learned penalties | routes, re-route requests | dispatch or diversion | procedural ETA calibration and junction penalties; episodic route performance | road blocked (told → verified) | INFORM / PROPOSE; subscribes to `road.blocked` |
| Emergency | Unit selection | unit registry, ETAs | dispatch proposals | accident, fire, outage with a hospital | episodic dispatch outcomes | service available n | QUERY Routing (request-response), PROPOSE, REQUEST more units (E3) |
| Energy | Backup, back-feed, isolation | zone power, KG facts | energy proposals | outage, fire in a powered zone | semantic grid; procedural rules | zone powered | PROPOSE; publishes `zone.power` |
| Knowledge (KEA) | Facts, rules, inference, grounded answers | KG, ontology, RAG, MCP | facts, at-risk list, answers with citations | serious accident, fire, outage, operator questions | semantic KG; RAG index; verified incidents | via the KG | INFORM (shared knowledge), MCP request-response |
| Coordinator | Activation, delegation, conflict resolution, RCCA | detections, proposals | chosen plan, ACCEPT/REJECT, summary | every incident | working LangGraph state; procedural activation rules; episodic plans | which agents are needed | REQUEST (delegate), ACCEPT_PROPOSAL / REJECT_PROPOSAL / counter-PROPOSE |
| Evaluator | Evaluates outcomes and learns | predictions, observations | evaluations, calibration, penalties | after arrival, failure, timeout, close | episodic success/failure plans; procedural learned values | plan succeeded/failed | CONFIRM / FAILURE / INFORM |

**Not activated all at once.** The Coordinator activates only the agents an incident needs:

| Incident | Agents activated |
|---|---|
| Accident | Traffic, Routing, Emergency, plus Knowledge if severity ≥ 4 |
| Fire | Emergency, Routing, Traffic, plus Energy and Knowledge if the building is in a power zone or is a facility |
| Outage | Energy, Knowledge, plus Traffic if there are signals in the zone, plus Emergency if there is a hospital in the zone |
| Congestion | Traffic, plus Routing if severity ≥ 3 |

Vision is always on. The Evaluator runs after actions complete or fail. Each decision is published as a deductive
`reasoning.trace` ("Which agents does INC-x need?").

## 2. Three kinds of reasoning

The three engines are in `backend/app/reasoning.py`. Each is unit-tested.

### Deductive: `RuleEngine` (forward chaining to a fixed point)

If the premises are true, the conclusion is certain. Rules are IF-THEN objects. The engine fires every rule whose
condition matches the facts, adds the conclusions, and repeats until nothing new appears. Each firing goes into a
trace.

| Agent | Rules |
|---|---|
| Routing | **RT1** IF blocked(road) THEN exclude(road)<br>**RT2** IF excluded(road) and route uses it THEN needs_alternative(route) |
| Traffic | **T1** IF density > 4 veh/100 m THEN congested<br>**T2** IF congested and junction controls the road THEN adjust signal<br>**T3** IF blocked and detour exists THEN close to traffic |
| Emergency | **E1** confirmed fire ⇒ fire truck<br>**E2** accident ⇒ ambulance<br>**E3** no unit free ⇒ request more units (reflex) |
| Energy | **EN1** IF isolating a protected hospital without backup THEN reject<br>**EN2** dark zone + hospital ⇒ backup<br>**EN3** dark zone ⇒ all-way stop (reflex) |
| Vision | **V1** IF posterior < 0.6 or nothing verified THEN request more information<br>**V2** ≥3 stopped ⇒ suspect blockage (reflex) |
| Coordinator | **C1** IF a plan violates a hard constraint THEN reject it<br>**C2** fire in a power zone ⇒ activate Energy |
| Knowledge | **K1-K3** SPARQL rules, plus OWL-RL (see ONTOLOGY.md) |

Live example: when a road is closed, Vision publishes `road.blocked`. Routing first verifies the closure in the
simulator, then runs RT1 → RT2. For every active unit whose route uses the road, it asks the executor to re-route it.

### Inductive: generalising from repeated observations

- **`JunctionDelayLearner`:**
  1. When a unit arrives later than predicted, the extra seconds are shared among the signal junctions on its route.
  2. Each junction keeps an exponential moving average (α = 0.35).
  3. Routing adds the penalty to roads ending at that junction, but only after **2 samples** and bounded to
     **0-30 s**. One bad run does not change routing, and nothing can grow without limit.
  4. The values are stored in procedural memory (`junction_delay_stats`).
- **`PatternCounter`:** the Traffic Agent counts congestion per road and hour. "Recurrent congestion" is believed
  once a road was congested in at least half of at least 3 observations.
- **ETA calibration** (from Phase C): the median observed/predicted ratio over the last arrivals, bounded 0.6-2.0.
  It needs at least 3 samples.
- **Vision baseline:** a per-road EMA of the vehicle count.

### Abductive: inference to the best explanation (`Abducer`)

The operator reports symptoms without naming the incident ("Explain symptoms" in the Reasoning tab), choosing from:
smoke, heat, crash sound, stopped traffic, slow traffic, dark signals, dark buildings. The Vision Agent then:

1. Lists the incidents that could exist at that place. A building can have a fire; a road an accident or congestion;
   a power zone an outage.
2. Scores them with naive Bayes:
   `P(h | cues) ∝ P(h) × Π P(cue | h)`
   The priors and likelihoods are in `reasoning.py`; cues a hypothesis does not explain get a leak probability of 0.04.
3. **Verifies** the cues the simulator can check:
   - stopped or slow traffic → live road load
   - dark signals or buildings → zone power
   Smoke, heat and sound cannot be checked, because there is no camera in the simulation.
4. Drops contradicted cues and ranks again.
5. **Confirms** only if all of these hold:
   - the best posterior is ≥ 0.6
   - it is at least 0.2 ahead of the second explanation
   - at least one *verified* cue supports it

   Otherwise it sends a **REQUEST** naming the cues that would best separate the top two explanations. Nothing is
   dispatched.

Example: "smoke + stopped traffic" at a building where the simulator shows free-flowing traffic. The stopped-traffic
cue is contradicted and smoke cannot be verified, so the agent asks for a camera check instead of dispatching a fire
engine. This is tested in `test_abduction_ranks_explanations_and_requires_verification` and
`test_symptoms_ask_for_more_information_or_confirm`.

### Utility and goal reasoning

- **Utility:** Traffic's signal utility, and RCCA's risk-aware loss.
- **Goal:** Emergency and Routing search for the action that reaches the goal state soonest.

## 3. Belief base (`backend/app/beliefs.py`)

Every agent has a `BeliefBase` with three separate parts:

- **Facts:** read from the simulator. `kind="fact"`, `status="verified"`.
- **Beliefs:** told by another agent, learned or hypothesised. Status `unverified` or `hypothesis`, with a confidence
  below 1.
- **Rules:** the agent's IF-THEN rules, shown next to them.

Each item stores:

- agent
- subject
- predicate
- value
- confidence
- source
- timestamp
- status (`verified | unverified | hypothesis | retracted | stale`)
- **state version**
- kind
- reasoning type (`observation | deductive | inductive | abductive | told`)

Every change goes through `revise()`. It records a `Revision(previous, updated, reason)` and publishes a
`belief.updated` event.

`verify(subject, predicate)` re-reads the simulator through a verifier. The verifiers are blocked road, zone powered,
and units available. A contradicted belief is replaced by the observed fact, and the history says so. Safety-critical
beliefs are verified before use; for example, Routing verifies "road blocked" before re-routing.

**Outdated memory is not current fact.** Safety-critical items (`blocked`, `powered`, `available`, `on_fire`,
`at_risk`) older than 60 s are marked `stale` and must be verified again. Short-term memory items expire after their
time-to-live, and `fresh_fact(key, max_age)` refuses old semantic facts.

Where beliefs come from: `backend/app/situation.py` compares every telemetry update with the previous one. It only
revises beliefs when something changed, and it publishes topics: `road.blocked`, `road.opened`, `zone.power`.

## 4. Memory (`backend/app/memory.py`)

| Kind | Term | Store | Example |
|---|---|---|---|
| working | short-term | LangGraph checkpoint per incident | the Coordinator's required agents and plan for INC-0003 |
| short_term | short-term | in process, with TTL | Traffic's last road loads (20 s); Vision's last symptom report (120 s) |
| episodic | long-term | SQLite | `dispatch:INC:unit` (Emergency outcomes), `route:unit:INC` (Routing performance), `plan:INC` (Evaluator successful and failed plans), `pattern:road:hour` (Traffic congestion patterns), `verified:...` |
| semantic | long-term | SQLite, with write time | city summary, facilities, KG statistics, road baselines |
| procedural | long-term | SQLite | rules, thresholds, `eta_ratio_samples`, `junction_delay_stats`, `congestion_counts` |

Shown in the monitor under **Memory**. Also at `GET /api/memory/{agent}`.

## 5. Communication (`backend/app/runtime.py`, `models.AgentMessage`)

Every message has these fields:

- id
- sender
- receiver
- **performative**
- content
- data
- timestamp
- incident id
- **priority (1-5)**
- **evidence references**
- **state version**
- `in_reply_to`
- `mechanism`
- `topic`

**Performatives:**

- INFORM
- REQUEST
- ALERT
- QUERY
- PROPOSE
- ACCEPT_PROPOSAL
- REJECT_PROPOSAL
- CONFIRM
- FAILURE

| Mechanism | Where it happens |
|---|---|
| direct | executor → agent reports |
| request-response | Emergency QUERY → Routing INFORM (`in_reply_to`); the KEA's MCP calls |
| publish-subscribe | `road.blocked` (subscribers: Routing, Traffic, Knowledge), `zone.power` (Traffic, Coordinator), `road.opened` |
| coordinator-mediated | Coordinator REQUEST (delegate) → specialist PROPOSE |
| shared knowledge | the Knowledge Agent writes to the KG; others read it; the INFORM carries `mechanism=shared_knowledge` |
| proposal / counter-proposal | after RCCA: ACCEPT_PROPOSAL for kept actions, REJECT_PROPOSAL (with the reason) for dropped ones, counter-PROPOSE for actions the tested plan changed |

The **Messages** tab shows each packet with its act, mechanism, topic, priority, state version, evidence and
reply-to.

## 6. Swarm intelligence (`backend/app/swarm.py`)

There is one `JunctionController` per research junction (J-01 to J-06). Each round, every 6 s:

1. **Observe locally.** Count vehicles within 70 m that are approaching and nearly stopped, per axis (NS, EW).
2. **Exchange with neighbours.** Read the queues of the 2 nearest junctions only.
3. **Apply the local rule** (max-pressure with neighbour back-pressure):
   - `p_axis = own_queue − 0.5 × mean(neighbour queue on that axis)`
   - target NS green = `36 × (p_NS + 1) / (p_NS + p_EW + 2)`, clamped to 10-26 s
   - move toward the target by at most 3 s per round
4. **Collective objective.** The total queued vehicles at all junctions is logged each round. The Swarm tab draws it.

Safety:

- A controller never changes a junction that is under emergency priority, under manual control, or in a dark zone.
- Yellow (3 s), all-red (2 s) and the 46 s cycle never change.
- The browser re-checks the 10-26 s band and the junction mode before applying a change.
- Emergency actions still go through the policy gate.

The host only runs the rounds; it decides nothing.

## 7. How to demo

1. Start a fire at a building whose zone supplies a hospital.
2. Open these tabs in turn:
   - **Agents:** types, and which agents are working.
   - **Messages:** acts, mechanisms, and ACCEPT_PROPOSAL after RCCA.
   - **Reasoning:** the traces from Coordinator, Emergency and Energy.
   - **Knowledge:** the hospital has a red ring, with its inference chain.
   - **Beliefs → Energy:** zone powered facts and their history.
   - **Swarm:** controllers and the queue line.
3. Show abduction: in **Reasoning → Explain symptoms**, tick "smoke" at a building. The agent asks for more
   information. Then tick "crash sound + stopped traffic" at a busy traffic light. It is confirmed and a problem starts.
