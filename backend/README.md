# UrbanMind-X agent backend (Phase C)

A Python service that the existing Three.js city connects to. It receives the city's state and runs eight agents on operator-triggered (simulated) incidents: Vision, Coordinator, Emergency, Routing, Traffic, Knowledge, Energy and Evaluator. It streams every agent status, message, tool call and action to the AI Agent Monitor in the browser.

Agents only **propose** actions. Each proposal goes through the same path:

```
agent proposal -> policy gate (fixed rules) -> operator Approve / Reject -> policy gate again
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

A future `SumoAdapter` (Phase D) takes over vehicle movement and signals; the browser then becomes a viewer.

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
    sumo.py        SUMO/TraCI adapter (Phase D, not implemented)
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

## Known limitations (Phase C)

- **Simple power model:** each zone is one circle around its substation, and a tie line can carry a whole zone. There are no load flows or line capacities.
- **No document retrieval yet:** the Knowledge Agent answers only from the graph, not from local documents.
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

**Phase D**
- SUMO/TraCI adapter as the authoritative simulator.
- RCCA candidate plans.
- Isolated shadow simulations.
- Risk-aware plan comparison and benchmarks.
