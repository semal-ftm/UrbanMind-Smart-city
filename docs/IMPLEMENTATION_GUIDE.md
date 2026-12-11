# Implementation guide (viva and quiz notes)

Each feature below answers the same ten questions:

1. What it is
2. Why we need it
3. How it works
4. Technology
5. Why that technology
6. Algorithm
7. Inputs and outputs
8. Communication
9. How to demo
10. How to test

All test commands are run from `backend/` with the venv active (see §12).

---

## 1. Agent taxonomy and contracts

- **What:** eight agents, each with a course agent type and a full contract (responsibilities, inputs, outputs,
  activation, reasoning, memory, beliefs, rules, communication, decision logic, justification).
- **Why:** the course asks us to justify *why* each agent is the type it is. The contract is the evidence.
- **How:** `AgentSpec` in `backend/app/agents/registry.py`. `contract()` returns it, `/api/agents` and `/api/system`
  serve it, and the Agents tab shows the type chip.
- **Technology:** Python dataclasses, FastAPI.
- **Why that technology:** one source of truth is read by the code, the API and the UI, so the documentation cannot
  drift away from the code.
- **Algorithm:** none; this is data.
- **Inputs / outputs:** none / a JSON contract.
- **Communication:** delivered to the UI in the WebSocket `hello` message.
- **Demo:** AI Agents → Agents tab.
- **Test:** `pytest tests/test_phase_e.py -k taxonomy`.

## 2. Adaptive activation (Coordinator)

- **What:** only the agents an incident needs are activated.
- **Why:** waking every agent for every incident wastes work and clutters the reasoning. Adaptive activation is what
  makes the system an *adaptive* hierarchical MAS.
- **How:** `BASE_RULES` per incident type, plus conditional rules:
  - severity ≥ 4 → Knowledge
  - fire in a power zone → Energy (C2)
  - outage with signals → Traffic
  - outage with a hospital → Emergency

  The Coordinator records a deductive trace and sends REQUEST (delegate) to each activated agent.
- **Technology:** LangGraph `StateGraph` (assess → delegate → resolve → shadow → plan).
- **Why that technology:** an explicit graph with one checkpoint per incident. That makes the steps visible,
  restartable and testable.
- **Algorithm:** rule lookup, then conditional rules.
- **Inputs / outputs:** a detection / `required_agents` and the trace.
- **Communication:** coordinator-mediated (REQUEST → PROPOSE).
- **Demo:** start a road accident and then a fire, and compare the "working" lists in the Agents tab.
- **Test:** `pytest tests/test_agents.py -k activates`.

## 3. Deductive reasoning (RuleEngine)

- **What:** forward chaining over IF-THEN rules, with a trace.
- **Why:** safety decisions must follow from rules for certain, and the operator must see *why*.
- **How:** `reasoning.RuleEngine.run(facts)` repeats until no rule adds a new fact (a fixed point). Each firing is
  recorded as (rule, IF text, THEN text, binding, conclusion). Agents publish the trace with
  `runtime.trace(...)` as a `reasoning.trace` event.
- **Technology:** plain Python.
- **Why that technology:** small, transparent and fully testable. A rule-engine library would hide the steps we want
  to show in the viva.
- **Algorithm:** naive forward chaining. Rules are matched against the fact set, and the loop stops when nothing new
  is derived.
- **Inputs / outputs:** facts (tuples) / derived facts and the trace.
- **Communication:** traces go to the monitor; conclusions go into proposals.
- **Demo:** the Reasoning tab after any incident (Coordinator, Emergency, Energy, Traffic traces).
- **Test:** `pytest tests/test_phase_e.py -k "deductive or traffic_rules"`.

## 4. Inductive learning

- **What:**
  - junction delay penalties (Routing)
  - congestion patterns per road and hour (Traffic)
  - ETA calibration (Evaluator and Routing)
- **Why:** agents should improve from experience. The Evaluator is the *learning agent*.
- **How:**
  - After an arrival, the Evaluator compares the predicted and actual ETA. The extra delay is shared among the signal
    junctions on the route, and `JunctionDelayLearner` keeps an EMA per junction.
  - Routing adds the penalty to the edge cost only after 2 samples, bounded to 0-30 s.
  - `PatternCounter` counts how often each road is congested, per hour.
- **Technology:** Python, stored in SQLite procedural memory.
- **Why that technology:** survives restarts; small enough to explain.
- **Algorithm:** exponential moving average, `v ← (1 − α)·v + α·x` with α = 0.35, plus a minimum sample count and
  hard bounds.
- **Inputs / outputs:** observed arrivals and congestion / penalties, a calibration factor, pattern beliefs.
- **Communication:** the Evaluator sends INFORM "learned …".
- **Demo:** run two or three dispatches through signal junctions, then open the Memory tab and look for
  `junction_delay_stats` and `eta_ratio_samples`.
- **Test:** `pytest tests/test_phase_e.py -k inductive` and `pytest tests/test_phase_c.py -k calibrate`.

## 5. Abductive reasoning (symptoms)

- **What:** guessing the best explanation for reported symptoms.
- **Why:** real reports are often symptoms ("smoke, traffic stopped"), not a labelled incident.
- **How:**
  1. `Abducer.explain` lists the hypotheses possible at that place.
  2. It scores them with naive Bayes.
  3. It verifies the checkable cues against the simulator (road load, zone power).
  4. It drops contradicted cues and scores again.
  5. It confirms only if the posterior is ≥ 0.6, the margin is ≥ 0.2 and at least one verified cue supports it.
     Otherwise it asks for the cues that would best separate the top two hypotheses.
- **Technology:** Python; the simulator's telemetry is the verifier.
- **Why that technology:** probability gives a ranking that can be explained, and verification keeps it honest.
- **Algorithm:** `P(h|cues) ∝ P(h) Π P(cue|h)`, with a leak probability of 0.04 for cues a hypothesis does not explain.
- **Inputs / outputs:** a place and its cues / the ranked hypotheses, the decision, and the cues still needed.
- **Communication:** INFORM (hypothesis) or REQUEST (more information) to the operator; the `symptoms.result` WebSocket
  message.
- **Demo:** Reasoning tab → Explain symptoms.
- **Test:** `pytest tests/test_phase_e.py -k "abduction or symptoms"`.

## 6. Belief base and verification

- **What:** per-agent facts, beliefs and rules, with confidence, source, status, state version and a revision history.
- **Why:** the brief asks for it. It also lets us separate "I saw it" from "I was told it".
- **How:**
  - `beliefs.BeliefBase.revise / retract / verify / mark_stale`.
  - `situation.SituationMonitor` turns telemetry changes into facts and topics.
  - Verifiers re-read the simulator.
- **Technology:** Pydantic models; in memory, plus `belief.updated` events.
- **Why that technology:** typed records that serialise directly to the UI.
- **Algorithm:**
  - change detection on telemetry
  - a revision record on every change
  - a verification that overrides contradicted beliefs
  - a 60 s staleness rule for safety-critical predicates
- **Inputs / outputs:** telemetry and messages / belief snapshots.
- **Communication:** publish-subscribe topics; the `belief.updated` event.
- **Demo:** Beliefs tab → choose Energy or Routing; start an outage or close a road; then press **Verify** on a belief.
- **Test:** `pytest tests/test_phase_e.py -k "belief or closure"`.

## 7. Ontology with OWL-RL and SPARQL

See [ONTOLOGY.md](ONTOLOGY.md).

- **Demo:** Knowledge tab, "Ontology inferences".
- **Test:** `pytest tests/test_phase_e.py -k owl`.

## 8. Dynamic knowledge graph

- **What:** an RDF graph that changes as the simulation runs. It uses the relations CONNECTS_TO, LOCATED_AT, BLOCKS,
  SUPPLIES, DEPENDS_ON, AFFECTS, REQUIRES and RESPONDS_TO.
- **Why:** agents share knowledge through it (the shared-knowledge mechanism), and the ontology reasons over it.
- **How:**
  - `KnowledgeAgent.add_incident / note_dispatch / note_closure / note_power / note_congestion / note_closed`, called
    from bus listeners in `main.py`.
  - `graph_view()` returns the nodes and edges that matter now (active incidents, their roads, units, zones,
    at-risk facilities).
  - `insight.js` draws them with a small force layout on a canvas.
- **Technology:** RDFLib; HTML canvas.
- **Why that technology:** RDF is the standard data model for an ontology. Canvas needs no extra library.
- **Algorithm:**
  - Event → triples.
  - Graph view: a focused sub-graph.
  - Layout: force-directed (repulsion 1800/d², springs with rest length 75).
- **Inputs / outputs:** events / triples, and a node-and-edge view.
- **Communication:** the Knowledge Agent's INFORM with `mechanism = shared_knowledge`.
- **Demo:** start a fire, approve the plan, then open the Knowledge tab. You see BLOCKS, AFFECTS, RESPONDS_TO and red
  ENDANGERS edges.
- **Test:** `pytest tests/test_phase_e.py -k dynamic_kg`.

## 9. RAG (retrieval-augmented generation)

- **What:** search over a curated knowledge repository, with the provenance of every passage.
- **Why:** grounding. The KEA must answer from sources, not from the LLM's memory.
- **How:**
  1. `rag.load_markdown` reads `backend/app/knowledge/docs/*.md`. Each file starts with front-matter giving its
     `provenance` and `topic`.
  2. Files are split at `##` headings.
  3. Each chunk is embedded and stored in a FAISS inner-product index.
  4. `search()` filters by provenance and topic and applies a minimum score.
  5. Verified incidents are added as `live-simulation` chunks.
- **Technology:** fastembed (BAAI/bge-small-en-v1.5, 384-d, ONNX runs on the CPU), FAISS `IndexFlatIP`, and a
  hashing embedder as an offline fallback.
- **Why that technology:**
  - fastembed: real sentence embeddings without PyTorch.
  - FAISS: the standard vector index; exact search is enough for a small corpus.
  - The fallback means tests never need the internet.
- **Algorithm:** cosine similarity on L2-normalised vectors (inner product); top k.
- **Inputs / outputs:** query text / passages with score, source file, section, provenance and topic.
- **Communication:** reached through the MCP tools `retrieve_emergency_guidelines` and
  `search_knowledge_repository`.
- **Demo:** Knowledge tab → ask "what to do at a fire near a hospital?". The evidence list shows `[curated-synthetic]`
  passages.
- **Test:** `pytest tests/test_phase_e.py -k rag`. Live: `GET /api/rag/search?q=fire`.
- **Honest note:** the documents are *synthetic project guidance*, written for this project and labelled
  `curated-synthetic`. They are **not** official Lahore or Rescue 1122 procedures.

## 10. Online repository (optional)

- **What:** `online.py` can load an index of extra markdown files from a URL you configure (`KNOWLEDGE_REPO_URL`).
  It can also use Wikipedia summaries, if `ONLINE_SOURCES=wikipedia`.
- **Why:** the brief asks for an online repository. It is **off by default**, so the demo works offline and nothing
  is fabricated.
- **Provenance:** results are labelled `external`, with the URL and fetch time.
- **Status:** the code exists. It was **not tested against a real online repository** here.

## 11. MCP server and client

- **What:** a real Model Context Protocol server, `backend/app/mcp_server.py`, with 10 tools:
  1. `get_city_state`
  2. `get_traffic_status`
  3. `get_incident_details`
  4. `get_available_emergency_units`
  5. `get_power_zone_status`
  6. `query_knowledge_graph`
  7. `query_ontology`
  8. `retrieve_emergency_guidelines`
  9. `retrieve_previous_incidents`
  10. `search_knowledge_repository`

  There is also an MCP client, `backend/app/mcp_client.py`, used by the KEA.
- **Why:** MCP is the standard way for an AI agent to discover and call tools. Here the agents use it like any MCP
  client would. It is not a set of renamed REST endpoints.
- **How:**
  - Built with the official `mcp` Python SDK (`MCPServer`, `@tool`).
  - Each tool has a JSON schema made from its Python type hints: patterns, ranges, `Literal` choices.
  - Permissions are an ACL per caller. The caller name comes from the MCP `initialize` client info.
  - Errors are returned as `isError` results.
  - Every call is logged (caller, tool, args, ok/error, ms), kept in memory and published as an `mcp.call` event.
  - Transports:
    - in-memory, for agents inside the backend
    - Streamable HTTP at `/mcp/`, for external clients
- **Technology:** `mcp` 2.x SDK.
- **Why that technology:** it implements the real protocol (initialize, tools/list, tools/call). Any MCP client,
  including Claude Desktop or the MCP Inspector, can connect to it.
- **Inputs / outputs:** MCP JSON-RPC requests / structured content.
- **Communication:** request-response.
- **Demo:**
  ```
  cd backend
  .venv\Scripts\python scripts\mcp_demo.py                  # with the backend running on port 8000
  .venv\Scripts\python scripts\mcp_demo.py --as vision      # shows a permission denial
  ```
  Also see the Knowledge tab → "MCP calls".
- **Test:** `pytest tests/test_phase_e.py -k mcp` (in-memory and HTTP initialize).
- **Honest note:** the client name is self-declared. There is no authentication; this is a local demo.

## 12. KEA (Knowledge Agent)

- **What:** the Knowledge Enhanced Agent.
- **Why:** to show that the agent chooses its knowledge sources and cites them.
- **How:**
  1. `classify()` finds the intents in a question: live state, inference, graph, procedure, history.
  2. `plan()` chooses the MCP tools, with a reason for each.
  3. `retrieve()` calls them and keeps only items whose provenance is allowed. Each kept item is numbered as evidence.
  4. `answer()`:
     - If an LLM key exists, the LLM gets only the evidence and must cite it as [n]. Citations that do not exist cause
       a rejection, and the template is used instead.
     - With no key, a template answer is built from the evidence.
- **Technology:**
  - MCP client
  - Groq LLM, optional, with the key from the environment and never in code
- **Why that technology:** keeps the LLM in the explainer role only.
- **Algorithm:** intent rules, then source mapping, then a provenance filter, then a grounded answer with citation
  checks.
- **Inputs / outputs:** a question / the answer, evidence, plan, sources used, and whether an LLM was used.
- **Communication:** MCP (request-response); INFORM with shared knowledge.
- **Demo:** Knowledge tab → Ask.
- **Test:** `pytest tests/test_phase_e.py -k kea`.
- **Status:** the LLM path was **not tested here**, because no key is configured. The template path is tested.

## 13. Memory

See AGENTS_AND_REASONING §4.

- **Demo:** Memory tab.
- **API:** `GET /api/memory/{agent}`.

## 14. Structured messaging

See AGENTS_AND_REASONING §5.

- **Demo:** Messages tab.
- **Test:** `pytest tests/test_phase_e.py -k messages`.

## 15. Swarm signal control

See AGENTS_AND_REASONING §6.

- **Demo:** Swarm tab → on. Watch the sparkline and the splits; the signals in the city change their green time.
- **Test:** `pytest tests/test_phase_e.py -k swarm`.
- **Config:** `SWARM_MODE=apply|advise|off`.

## 16. RCCA / shadow simulation (preserved from Phase D)

- **What:** before execution, up to 3 candidate plans are run in isolated shadow copies of the city with matched
  random seeds. The plan with the lowest risk-aware loss is chosen.
- **Feedback into the system:**
  - The Coordinator sends ACCEPT_PROPOSAL / REJECT_PROPOSAL / counter-PROPOSE to the agents whose actions were kept,
    dropped or changed.
  - After execution, the Evaluator compares the predicted ETA with the actual one. That error feeds the ETA
    calibration and the junction penalties.
- **Demo:** the Results tab ("Plan check").
- **Test:** `pytest tests/test_phase_d.py`.

## 17. Monitor panels

All panels in AI Agents are filled from real backend events; none hold sample data:

- Agents
- Messages
- Reasoning
- Beliefs
- Knowledge
- Swarm
- Memory
- Results
- Incidents
- Log

Code: `agents.js` and `insight.js`.

## 18. Tests and checks

| Command | What it checks |
|---|---|
| `pytest tests -p no:cacheprovider` | all backend tests (phases A-E) |
| `npm test` (repo root) | frontend regression checks (`verify.cjs`) |
| `python scripts/mcp_demo.py` | live MCP over HTTP |

## 19. Run it

```
cd backend
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
copy .env.example .env      (optional: set GROQ_API_KEY in your own .env)
START-BACKEND.bat           (or: .venv\Scripts\uvicorn app.main:app --port 8000)
cd ..
node server.mjs             (open http://localhost:8080)
```

The first run downloads the fastembed model (about 130 MB) into `backend/data/models/`. If there is no internet, set
`RAG_EMBEDDER=hashing`.
