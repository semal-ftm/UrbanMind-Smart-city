# UrbanMind-X agent backend (Phase A)

A Python service that the existing Three.js city connects to. It receives the city's state, runs the Vision and Coordinator agents on operator-triggered (simulated) incidents and streams every agent status, message and tool call to the AI Agent Monitor in the browser.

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
| Road closures | Browser (mirror) | From Phase B, closures change only through approved actions applied by the executor. |
| Incidents, agent state, memory | Backend | |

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
  incidents.py     observation -> Vision -> incident -> Coordinator graph
  agents/
    registry.py    contracts for all eight agents (inputs, outputs, activation, tools)
    vision.py      Vision Agent (+ SimulatedEventSource, CctvSource interface)
    coordinator.py Coordinator Agent (LangGraph StateGraph, conditional fan-out)
  adapters/
    base.py        SimulationAdapter protocol
    threejs.py     browser simulation adapter (current)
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

The other six agents are registered with their contracts and show as **unavailable**. The Coordinator records each delegation to them as *deferred* and produces **no proposals** for them.

## WebSocket protocol (`/ws`)

**Browser → backend:**

| Message | Contents |
|---|---|
| `city.static` | Roads, junctions, facilities, power zones and buildings. Sent once per connection. |
| `city.telemetry` | Vehicles, signals and closures. About once a second. |
| `incident.create` | `{type, target:{kind,id,name}, severity}` |
| `incident.close` | `{id}` |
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
| `error` | A message was rejected. |

**Reserved for Phase B:** `action.proposed`, `action.approved`, `action.rejected` and `action.executed`.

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

## Known limitations (Phase A)

- **No response actions:** no proposals are made and nothing is executed. The policy gate, executor, Traffic, Routing and Emergency agents arrive in Phase B.
- **Simulated incidents only:** they come from the scenario controls. No video or CCTV processing.
- **Working memory isn't persistent:** it uses LangGraph's in-memory checkpointer and is lost when the backend restarts. Episodic, semantic and procedural memory, incidents and the timeline persist in SQLite.
- **Incidents reload only from the browser's view:** after a backend restart, earlier incidents are in SQLite but aren't loaded back into the live registry.
- **City changes need a reconnect:** the static city is sent once per connection, so reconnecting re-sends it.
- **No user authentication:** the API is bound to 127.0.0.1, and the WebSocket and API accept only the origins in `ALLOWED_ORIGINS`.

## Remaining checklist

**Phase B**
- Traffic Agent: signal-phase proposals with delay and emergency-priority utility.
- Routing Agent: Dijkstra/A* on the NetworkX graph, avoiding closures, with alternatives and ETAs.
- Emergency Agent: unit registry from the research fleet's service vehicles, nearest unit by route time, no double assignment.
- Deterministic policy gate:
  - route validity
  - unit availability
  - allowed signal plans
  - state version
  - hospital power dependencies
  - authorised tool parameters
- Executor that applies approved actions through the adapter, with browser execution acknowledgements.
- A complete road-accident scenario, with visual updates driven by execution results.

**Phase C**
- Energy, Knowledge (RDFLib ontology, local document retrieval) and Evaluator agents.
- Persistent working-memory checkpoints.
- Fire and power-outage scenarios end to end.

**Phase D**
- SUMO/TraCI adapter as the authoritative simulator.
- RCCA candidate plans.
- Isolated shadow simulations.
- Risk-aware plan comparison and benchmarks.
