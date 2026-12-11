# UrbanMind-X agent backend (Phase E)

A Python service that the existing Three.js city connects to. It receives the city's state and runs eight agents on operator-triggered (simulated) incidents: Vision, Coordinator, Emergency, Routing, Traffic, Knowledge, Energy and Evaluator. It streams every agent status, message, tool call and action to the AI Agent Monitor in the browser.

Agents only **propose** actions. Each proposal goes through the same path:

```
agent proposals -> plan check (RCCA: up to 3 candidate plans tested in the shadow simulator) -> chosen plan
                -> policy gate (fixed rules) -> operator Approve / Reject -> policy gate again
                -> executor -> browser simulation applies it -> acknowledgement -> executed / failed
```

## Start it

**Windows:** double-click `START-BACKEND.bat`. The first run creates `.venv`, installs `requirements.txt` and copies `.env.example` to `.env`.

**Manual:**

```
cd backend
python -m venv .venv
.venv\Scripts\activate            (macOS/Linux: source .venv/bin/activate)
pip install -r requirements.txt
copy .env.example .env            (macOS/Linux: cp .env.example .env)
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

- The API docs are at http://127.0.0.1:8000/docs.
- Start the city as before with `START-WINDOWS.bat` (http://127.0.0.1:8080).
- Click **AI Agents** in the city's header. The panel connects to the backend.
- After the first successful connection, the city reconnects automatically on later visits.
- To use a different backend address, open the city with `?backend=http://host:port`.

**Optional explanations:** set `LLM_PROVIDER=groq` and `GROQ_API_KEY` in `.env` to let Groq rephrase incident summaries. The key stays on the server. Without it, summaries are deterministic templates, and the monitor shows which kind was used.

## Tests

```
cd backend
python -m pytest -q
```

## Who owns which state

| State | Authoritative | Notes |
|---|---|---|
| Vehicle movement, signal phases | Browser simulation (`ThreeJsAdapter`) | The backend keeps a read-only, numbered mirror (`state.version`) and runs no traffic model of its own. |
| Road closures | Browser | Agent closures happen only through approved actions applied by the executor. The browser reports every closure in telemetry. |
| Incidents, agent state, memory, actions | Backend | |

Shadow runs (Phase D) work on a frozen copy of this mirror and never write to it or to the browser. A future `SumoAdapter` would take over vehicle movement and signals; the browser would then become a viewer.

## Layout

```
app/
  main.py          FastAPI app, REST + WebSocket, origin check
  config.py        settings from .env
  models.py        Pydantic schemas (city state, telemetry, incidents, agent events)
  state.py         CityState mirror, NetworkX road graph, target validation, road load
  bus.py           event bus -> WebSocket clients + SQLite timeline
  db.py            SQLite: events, incidents, per-agent memory
  memory.py        per-agent namespaces: working / episodic / semantic / procedural
  runtime.py       agent status, messages and tool calls (all published)
  llm.py           one shared Groq client, explanations only
  incidents.py     observation -> Vision -> incident -> Coordinator graph -> executor
  policy.py        deterministic policy gate (fixed rules, no LLM)
  shadow.py        Phase D shadow simulator: traffic, units and power on a frozen snapshot (pure, seeded)
  rcca.py          Phase D RCCA planner: snapshot, <=3 candidates, policy check, shadow runs, risk-aware choice
  bench.py         Phase D benchmark runner: controllers A-D and ablations on matched scenarios
  executor.py      approval, execution through the adapter, unit reports, release
  agents/
    registry.py    contracts for all eight agents (inputs, outputs, activation, tools)
    vision.py      Vision Agent (+ SimulatedEventSource, CctvSource interface)
    coordinator.py Coordinator Agent (LangGraph StateGraph, conditional fan-out, `respond` node)
    emergency.py   Emergency Agent (unit registry, fastest available unit, no double assignment)
    routing.py     Routing Agent (directed road graph, Dijkstra, Yen alternatives, detour check)
    traffic.py     Traffic Agent (signal priority utility, road closure, congestion green)
    knowledge.py   Knowledge Agent (RDFLib graph: ontology + city facts, read-only SPARQL)
    energy.py      Energy Agent (hospital backup power, back-feed over tie lines, isolation before firefighting)
    evaluator.py   Evaluator Agent (arrival / timeout / failure / close evaluations, ETA calibration)
  knowledge/
    urbanmind.ttl  ontology (TBox) and the 10 safety rules
  adapters/
    base.py        SimulationAdapter protocol
    threejs.py     browser simulation adapter (sends approved actions, waits for acknowledgements)
    sumo.py        SUMO/TraCI: availability check and plain-XML network export (prepared, not active)
tests/             pytest suite (synthetic grid city)
```

## Agents in Phase A

**Vision Agent** (reactive, learning-based):
- Validates that the selected building, road, junction or power zone exists.
- Labels every observation `simulated`.
- Measures live telemetry on the affected road: vehicles, stopped vehicles, mean speed and density.
- Learns a per-road baseline vehicle count from telemetry and uses it to judge congestion.
- Suppresses duplicate alerts for an incident already active at the same place.
- Records every detection in episodic memory.
- `CctvSource` is the interface a future OpenCV detector will implement; it raises `NotImplementedError` today.

**Coordinator Agent** (deliberative, hierarchical) is a LangGraph graph: `vision_report → assess → conditional fan-out → collect → summarize`.
- `assess` combines procedural rules with real context: facility type, power zone, hospitals and signal junctions in that zone, and the access road's live load. It activates only the specialists those facts call for.
- The graph state is checkpointed per incident (`thread_id` = incident ID). Each agent's slice of it is that agent's working memory.

## Agents in Phase B

The Coordinator's `respond` node runs these three in dependency order.

**Emergency Agent** (goal-based):
- **Unit registry:** the simulation's own ambulances, fire engines and police cars, read from live telemetry.
- **Units needed:** set by rules.
  - Road accident: an ambulance, plus a police car at severity 3 or more.
  - Building fire: a fire engine, plus an ambulance at severity 4 or more.
- **Choosing a unit:** for each needed service it asks the Routing Agent for travel times of the nearest five free units, and proposes the fastest one.
- A unit stays assigned to one incident until that incident is closed.

**Routing Agent** (search-based):
- **Road graph:** a directed graph of the roads, with one-way rules.
- **Costs:** road length at free speed, plus 2 s per intersection, plus a penalty for stopped and moving vehicles on that road from live telemetry.
- **Routes:** Dijkstra, plus up to three Yen alternatives for comparison. Routes are road-by-road steps the browser can drive.
- **Destination:** at an accident, units approach on the side of the road that isn't blocked.
- **Detour check:** used before any road closure.

**Traffic Agent** (utility-based):
- **Signal priority** for each signal junction on a unit's route:
  `utility = unit priority × expected red wait saved − held cross-traffic vehicles × hold time × weight`
  It proposes only when the utility is positive.
- **Road closure:** it closes the accident road to new traffic, but only when a detour exists.
- **Congestion:** it extends green for the congested approach.
- **Power outage:** it proposes nothing, because dark signals already run as all-way stops in the simulation. It says so in a message.

**Policy gate** (`policy.py`, no AI) checks every action when it is proposed, and again just before it is executed:
- only the defined parameters are present;
- telemetry is at most 10 s old and the proposal at most 180 s old;
- the incident is still active;
- the unit exists, is the right kind and is free;
- the route steps exist, connect to each other, follow one-way rules and avoid closed roads;
- the route starts on the unit's current road (checked at execution);
- signal hold: a known junction, axis NS or EW, 5–40 s, not held by another incident, at most 12 per incident;
- road closure: not a bridge, not already closed, a detour exists, at most 1 per incident.

**Executor** (`executor.py`):
- **Dispatch:** just before execution, the Routing Agent re-plans from where the unit is *now*, because it kept driving while the operator decided. The new route is checked again before it is sent.
- **Confirmation:** the browser applies each action and acknowledges it. No acknowledgement means the action failed. A late acknowledgement is recorded as such.
- **Unit reports:** the browser reports when a unit arrives. The incident becomes `on_scene`, and the actual and predicted travel times go to the Emergency Agent's episodic memory. A unit that leaves its route is re-routed within the approved dispatch, still through the policy rules.
- **Release:** closing an incident releases its units, closures and signal holds.

**Approval modes:**
- `operator` (default): nothing runs until you click Approve.
- `auto`: actions that pass the policy gate run straight away. The monitor asks you to confirm before switching to it.

## Agents in Phase C

**Knowledge Agent** (`agents/knowledge.py`)
- Builds an RDFLib graph from the ontology (`knowledge/urbanmind.ttl`) and the city the browser sends: facilities, power zones (with building counts), tie lines between substations up to 4 km apart, signal junctions, and each incident.
- Grounds every incident: it adds the incident to the graph, then answers with SPARQL which safety rules apply (`rdfs:subClassOf*`, so a hospital is also a critical facility), which critical facilities are in the zone and which tie lines exist. The Coordinator puts the rules in its context.
- Queries are read-only: only SELECT and ASK are accepted.

**Energy Agent** (`agents/energy.py`)
- Power outage: `backup_power` for each hospital in the zone (rule R2), then `backfeed_zone` from the healthy neighbour with the shortest free tie line (R4).
- Building fire: `isolate_power` for the building (R1). For a hospital, `backup_power` first (R3). Substations are never isolated (R9).

**Evaluator Agent** (`agents/evaluator.py`)
- Arrival: compares the unit's actual travel time with the predicted ETA (good within 25%, acceptable within 60%).
- Timeout: no arrival after 3× the ETA (at least 90 s).
- Failure: an action the simulation refused.
- Close: proposed / executed / blocked / rejected / failed counts, mean time to execute, power restoration time, and a verdict.
- Feedback: the median of observed / raw-predicted travel time over the last 20 arrivals (at least 3, clamped to 0.6–2.0) becomes the Routing Agent's ETA calibration factor. It is stored in procedural memory.

**Safety rules in the ontology:**

| Rule | Meaning |
|---|---|
| R1 | Isolate a burning building's power before water. |
| R2 | Hospitals in a dark zone get backup power. |
| R3 | A hospital's backup must run before its supply is isolated. |
| R4 | Restore a dark zone by back-feeding from a healthy neighbour. |
| R5 | Dark signals work as all-way stops. |
| R6 | Never close a bridge. |
| R7 | Medical response for accidents. |
| R8 | Fire response for building fires. |
| R9 | Never isolate a substation. |
| R10 | A compound emergency gets every rule of its components. |

**Policy gate additions:**
- `backup_power`: the facility exists, is a hospital, and isn't already on backup.
- `backfeed_zone`: both zones exist, the target zone is dark, the source zone is healthy and not already feeding another zone, and the tie line exists and is at most 4 km.
- `isolate_power`: the target exists, isn't a substation, and isn't already isolated. A hospital needs its backup first: a pending backup is enough at proposal, but it must be running at execution.

## Phase D: plan check (RCCA) and benchmarks

**Where it runs.** A new node in the Coordinator's LangGraph graph: `collect -> plan_check -> summarize`. Only the chosen plan's actions go on to the policy gate and the operator. Everything else is kept in the plan record as "not chosen".

**Steps** (`rcca.py`, proposal sections 10–11):
1. **Snapshot.** Freeze the planning state as plain data: roads within 500 m of the incident plus every route and detour road, their live vehicle counts, closures, signal junctions, power zones (live state, load, capacity), hospitals and the units being dispatched.
2. **Candidates.** Build at most 3 plans: the agents' plan (controller C); one variant (another back-feed source, keep the road open, no green holds, or generators only: the first that applies); and the safe minimum (dispatches, routes, generators and required isolation).
3. **Policy check.** Check every action of every candidate with the real `PolicyGate`, in that candidate's own context. Blocked actions are left out of the shadow run.
4. **Shadow runs.** Run each candidate 5 times (600 s horizon, 5 s steps) from the same snapshot, with the same 5 seeds for every candidate.
5. **Scoring.** `L(p) = 0.35·response + 0.20·delay + 0.25·downtime + 0.15·cascade + 0.05·cost`. Each term is divided by a fixed reference (300 s, 300 s/vehicle, 600 weighted s, 5, 40 actions) and capped at 3. The score is the mean over the seeds plus 0.5 × its spread (risk aversion).
6. **Choice.** The lowest score among the allowed plans wins, but the agents' plan is replaced only when another plan is clearly better: at least 2 % and 0.005 lower. Smaller differences are within the noise of a short, simple simulation. **Hard rule:** a plan that leaves a hospital without power for more than 60 s is not allowed. If no plan is allowed, or the 5 s budget runs out, the safe minimum is chosen and flagged `needs_review`.
7. **Commit check.** If the city changed during planning (closures, power state or the static city), plan again once. The executor still checks every action again just before it runs.
8. **Feedback.** Predicted arrival times are kept. When a unit really arrives, the Evaluator compares the two (`shadow_predicted_s`). The observed/predicted ratio calibrates later shadow travel times (median of the last 20, at least 3, clamped to 0.6–2.0). The plan record is stored in the Coordinator's episodic memory.

**Shadow model** (`shadow.py`; every parameter is in `MODEL`):

| Part | How it is modelled |
|---|---|
| Roads | Whole roads, not single cars. Speed falls with density (Greenshields), and each seed adds demand noise. |
| Accident | One lane is blocked and the queue grows. Closing the road drains it and moves its flow to the detour, split by direction. |
| Junctions | A working signal adds ~5.75 s per vehicle. A dark signal is an all-way stop whose delay grows with the queue. |
| Units | Faster than traffic, but slowed by density. They wait part of a red light unless the plan holds the light green; the held cross traffic then pays for it. |
| Switching times | Generator ~15 s, remote isolation ~10 s, back-feed ~45 s. Without remote isolation, fire crews wait 180 s for the utility. |
| Substations | A substation carries its own peak load × 1.1 (at least 20 units). A back-fed load above that can **trip** the source substation, which darkens both zones: this is the cascade RCCA looks for. |
| Downtime | Hospital-seconds + 0.25 × dark-signal-seconds + dark building-seconds / 200. |
| Cascade | Overload exposure + tripped zones (weighted by their hospitals, junctions and buildings) + detours that load a hospital's access roads. |

**Benchmark** (`bench.py`, proposal section 16): run `python -m app.bench --seeds 5`, or use **Run test** in the monitor's Results tab.
- **Controllers:**
  - A: fixed rules;
  - B: independent specialists;
  - C: the adaptive agents (plan check off);
  - D: RCCA;
  - plus two ablations: D without the cascade term, and D with one run per plan.
- **Scenarios:** five (accident, fire, small-zone outage, large-zone outage, compound) × three traffic loads × N seeds, in one synthetic 7 × 7 test city with four power zones of different size.
- **Matched starts:** every controller starts from the same live state.
- **Truth runs:** outcomes are measured with seeds the planner never saw, and with model parameters shifted by up to ±15 %.
- **Output:** `data/bench/latest.json` and `latest.md`.

**Latest results** (75 matched instances, `data/bench/latest.md`; lower is better):

| Controller | Loss | Response (s) | Hospital without power (s) | Cascade | Trip chance |
|---|---|---|---|---|---|
| A fixed rules | 0.39 | 56.8 | 15.8 | 4.45 | 0.32 |
| B independent | 0.39 | 57.4 | 15.8 | 4.45 | 0.32 |
| C adaptive | 0.39 | 53.2 | 16.2 | 4.49 | 0.32 |
| D RCCA | **0.27** | 54.9 | **9.0** | **0.60** | **0.02** |

- **D vs C (paired):**
  - Loss is lower by 0.118 ± 0.045 (D better in 40 cases, same in 28, worse in 7).
  - Substation trips fall from 32 % to 2 %.
  - Cascade exposure falls from 4.5 to 0.6.
- **Cost:** help arrives **1.7 ± 0.8 s later** with D (worse in 18 cases, never better), because it sometimes drops green-light holds or a closure. Planning takes about 0.4 s longer.
- **Where the gain comes from:** outages. RCCA avoids back-feeding from a substation that would be overloaded, and picks another source or generators only. For accidents and fires the scores are almost the same.
- **Ablations:**
  - Without the cascade term: more risk (cascade 0.92, trips 5 %).
  - With one run per plan: more hospital downtime (11.8 s against 9.0 s), and more risk (cascade 0.96).

## Phase E: agent types, reasoning, beliefs, KEA, MCP, RAG, swarm

Full notes are in [`../docs/`](../docs/): PROPOSAL, AGENTS_AND_REASONING, ONTOLOGY, REQUIREMENTS_AND_USE_CASES, IMPLEMENTATION_GUIDE and CHECKLIST.

**New modules in `app/`:**

| Module | Purpose |
|---|---|
| `reasoning.py` | Deductive RuleEngine (forward chaining with traces), inductive JunctionDelayLearner and PatternCounter, abductive naive-Bayes Abducer |
| `beliefs.py` | Per-agent facts, beliefs, revision history, verification against the simulator, and staleness |
| `situation.py` | Turns telemetry changes into facts and the topics `road.blocked`, `road.opened` and `zone.power` |
| `rag.py` | RAG with fastembed and FAISS; every passage carries its provenance |
| `online.py` | Optional online repository and Wikipedia lookup. Off by default. |
| `mcp_server.py` | Real MCP server with 10 tools, validation, per-agent ACL and a call log. Served in memory and at `/mcp/` (Streamable HTTP). |
| `mcp_client.py` | MCP client used by the agents |
| `kea.py` | Knowledge Enhanced Agent: source selection → MCP → provenance check → grounded answer |
| `swarm.py` | Local junction controllers with neighbour exchange and safety skips |

**Settings** (environment variables, see `.env.example`):

- `RAG_EMBEDDER=fastembed|hashing`
- `KNOWLEDGE_REPO_URL`
- `ONLINE_SOURCES`
- `SWARM_MODE=apply|advise|off`
- `MCP_HTTP=1`

**MCP demo** (with the backend running on port 8000):

```
.venv\Scripts\python scripts\mcp_demo.py
.venv\Scripts\python scripts\mcp_demo.py --as vision     # shows a permission denial
```

**New REST endpoints:**

- `GET /api/system`
- `GET /api/beliefs`, `GET /api/beliefs/{agent}`, `POST /api/beliefs/{agent}/verify`
- `GET /api/kg/view`
- `GET /api/ontology/inferences`
- `GET /api/rag/search?q=`
- `GET /api/mcp/tools`, `GET /api/mcp/calls`, `POST /api/mcp/call {tool, args, as_agent}`
- `POST /api/kea/ask {question}`
- `GET /api/swarm`, `POST /api/swarm {mode}`, `POST /api/swarm/tick`
- `POST /api/symptoms`

**New WebSocket message types:**

- `symptoms.report` → `symptoms.result`
- `kea.ask` → `kea.result`
- `swarm.mode`
- events: `reasoning.trace`, `belief.updated`, `mcp.call`, `kea.answer`, `swarm.tick`

**Phase E limitations:**

- The LLM explanation path was not run (no key configured).
- Online sources are off by default and untested against a real remote.
- MCP caller names are self-declared, with no authentication.
- OWL-RL inference takes 1.5–2.4 s on the full city; it is cached per graph revision.
- The swarm runs only while a simulation tab is connected.


## WebSocket protocol (`/ws`)

**Browser → backend:**

| Message | Contents |
|---|---|
| `city.static` | Roads, junctions, facilities, power zones and buildings. Sent once per connection. |
| `city.telemetry` | Vehicles, signals, closures and the power state (zones, back-feeds, backups, isolations). About once a second. |
| `incident.create` | `{type, target:{kind,id,name,x,z}, severity}` |
| `incident.close` | `{id}` |
| `action.decide` | `{incident_id, action_ids (empty = all waiting), decision: approve or reject}` |
| `approval.mode` | `{mode: operator or auto}` |
| `planner.mode` | `{mode: rcca or off}`: turn the Phase D plan check on or off. |
| `action.ack` | `{action_id, ok, detail}`: the simulation applied an action, or refused it. |
| `unit.event` | `{unit, incident, event: arrived or off_route, road, sign, t}` |
| `ping` | — |

**Backend → browser:**

| Message | When |
|---|---|
| `hello` | On connect: agents, state, LLM, incidents and recent events. |
| `city.ack` | After `city.static`. |
| `telemetry.ack` | After each `city.telemetry`. |
| `state.summary` | Every 5 s. |
| `agent.status` | An agent's status changes. |
| `agent.message` | An agent sends a message. |
| `tool.call` | A tool call starts or finishes. |
| `incident.created`, `incident.updated`, `incident.duplicate` | Incident lifecycle changes. |
| `incident.result` | Reply to `incident.create`. |
| `action.proposed`, `action.approved`, `action.rejected`, `action.executing`, `action.executed`, `action.failed`, `action.updated`, `action.released` | Action lifecycle. Each carries the action with its policy checks. |
| `action.execute` | Sent only to the simulation tab: apply an approved action. |
| `approval.mode` | The approval mode changed. |
| `evaluation.created` | The Evaluator wrote an evaluation. |
| `plan.compared` | The plan check finished: every candidate with its actions, KPIs, score, risks, and the choice and why. |
| `planner.mode` | The plan check was turned on or off. |
| `benchmark.status` | Progress and the latest results of a benchmark run (not stored). |
| `error` | A message was rejected. |

## REST

| Endpoint | Returns |
|---|---|
| `GET /api/health` | Service status. |
| `GET /api/agents` | Agents with their contracts. |
| `GET /api/state` | The state mirror. |
| `GET /api/roads/{id}` | A road segment with its live load. |
| `GET /api/incidents` | All incidents. |
| `GET /api/incidents/{id}` | One incident with its timeline. |
| `POST /api/incidents` | Create an incident. |
| `POST /api/incidents/{id}/close` | Close an incident. |
| `GET /api/memory/{agent}?incident_id=` | The agent's memory. |
| `GET /api/actions?incident_id=` | Actions with their status and policy checks. |
| `POST /api/incidents/{id}/actions/approve` or `.../reject` | Decide all waiting actions. |
| `GET /api/policy` | Policy gate rules and the approval mode. |
| `GET /api/knowledge` | Knowledge graph size and the safety rules. |
| `GET /api/knowledge/graph.ttl` | The whole graph as Turtle. |
| `POST /api/knowledge/query` | `{query}`: a read-only SPARQL SELECT or ASK. |
| `GET /api/evaluations?incident_id=` | Evaluations and the current ETA calibration. |
| `GET /api/planner` / `POST /api/planner {mode}` | Plan-check settings (weights, limits, shadow model, SUMO status); turn it on or off. |
| `GET /api/plans/{incident_id}` | The full plan-check record of an incident. |
| `GET /api/benchmarks/latest` | The latest benchmark report. |
| `POST /api/benchmarks/run {seeds}` | Start a benchmark in the background (1–10 seeds; one at a time). |

## Known limitations (Phase D)

- **Shadow model, not SUMO:** shadow runs use the simple built-in model above. SUMO isn't installed here. `adapters/sumo.py` can export the road network for `netconvert`, but TraCI isn't connected yet.
- **The benchmark grades with the same model family:** its truth runs use unseen seeds and shifted parameters, but they are still this simple model. The results are evidence about the model only, not about real traffic or real grids.
- **Weights were tuned once:** the cost reference was raised from 8 to 40 after the first development runs. That included one run on the benchmark city, so the benchmark city isn't a strictly untouched test set.
- **Simple power model:** each zone is one circle around its substation. Its load is its building count, and its capacity is that load × 1.1. There are no load flows and no line limits.
- **Document retrieval (Phase E):** the RAG corpus in `app/knowledge/docs` is synthetic project guidance, labelled `curated-synthetic`. It is not official procedures.
- **One simulation tab:** actions go to the browser tab that last sent the city. Other tabs only watch.
- **Arrival times use wall-clock time:** they become inaccurate if the browser tab is paused or throttled.
- **Simulated incidents only:** they come from the scenario controls. No video or CCTV processing.
- **Working memory isn't persistent:** it uses LangGraph's in-memory checkpointer and is lost when the backend restarts. Episodic, semantic and procedural memory, incidents and the timeline persist in SQLite.
- **Incidents reload only from the browser's view:** after a backend restart, earlier incidents are in SQLite but aren't loaded back into the live registry.
- **City changes need a reconnect:** the static city is sent once per connection, so reconnecting re-sends it.
- **No user authentication:** the API is bound to 127.0.0.1, and the WebSocket and API accept only the origins in `ALLOWED_ORIGINS`.

## Remaining checklist

**Phase B** (done)
- Traffic, Routing and Emergency agents.
- Policy gate.
- Operator approval.
- Executor with acknowledgements.
- The full road-accident response.
- The hospital power-dependency check moves to Phase C with the Energy agent.

**Phase C** (done, except where noted)
- Energy, Knowledge (RDFLib ontology) and Evaluator agents.
- Fire and power-outage scenarios end to end.
- Not done yet: local document retrieval and persistent working-memory checkpoints.

**Phase D** (done, except where noted)
- RCCA candidate plans (at most 3), checked by the policy gate in each plan's own context.
- Isolated, seeded shadow simulations (built-in model), with a time budget and a safe fallback.
- Risk-aware plan comparison with a hospital hard constraint, and prediction feedback from observed arrivals.
- Benchmark runner: controllers A–D, two ablations, paired D-vs-C statistics, and a report.
- Not done yet: SUMO/TraCI as the authoritative simulator (only the plain-XML network export and an availability check exist).
