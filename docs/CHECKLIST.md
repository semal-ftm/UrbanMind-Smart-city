# Academic checklist

Status values:

- **Done:** implemented and tested.
- **Done (demo):** implemented and shown in a browser end-to-end run, with no automated test.
- **Partial:** part of it works; what is missing is written down.
- **Not done:** not implemented.

| # | Course requirement | Status | Where | Evidence |
|---|---|---|---|---|
| 1 | Agent types: model-based reflex, utility, goal, learning, hierarchical, KEA, simple reflex | Done | `agents/registry.py`, each agent file | `test_phase_e::test_agent_taxonomy` |
| 2 | Full agent contracts | Done | `registry.py` `contract()`, `/api/agents` | taxonomy test; Agents tab |
| 3 | Adaptive activation per incident | Done | `agents/coordinator.py` | `test_agents`, `test_phase_e` |
| 4 | Deductive reasoning with traces | Done | `reasoning.py` RuleEngine; rule sets per agent | deductive tests |
| 5 | Inductive reasoning | Done | JunctionDelayLearner, PatternCounter, ETA calibration | inductive tests, phase C |
| 6 | Abductive reasoning with verification | Done | `reasoning.Abducer`, `vision.abduce`, `/api/symptoms` | abduction and symptoms tests |
| 7 | Facts / beliefs / rules, separated; belief history | Done | `beliefs.py`, Beliefs tab | belief tests |
| 8 | Belief verification against the simulator | Done | `situation.py` verifiers | closure test |
| 9 | KEA with source selection and provenance | Done | `kea.py` | KEA test |
| 10 | LLM explains only from evidence | Partial | `kea.answer` with citation check | code done; **LLM path not run** (no key); template path tested |
| 11 | Real MCP server, 10 tools, validation, permissions, errors, logging | Done | `mcp_server.py`, `/mcp/` | MCP tests; `scripts/mcp_demo.py` live |
| 12 | MCP client used by agents | Done | `mcp_client.py`, KEA | KEA test |
| 13 | Ontology TTL and documentation | Done | `knowledge/urbanmind.ttl`, `docs/ONTOLOGY.md` | — |
| 14 | RDFLib, OWL-RL, SPARQL; "H-01 at risk" inference | Done | `knowledge.py` `infer()` | `test_owl_rl_infers_hospital_at_risk` |
| 15 | Dynamic KG with the 8 relations, plus a visual KG | Done | `knowledge.py`, `insight.js` | `test_dynamic_kg_relations`; browser |
| 16 | RAG: corpus, embeddings, FAISS, provenance | Done | `rag.py`, `knowledge/docs` | RAG test; fastembed live |
| 17 | Online repository | Partial | `online.py` | off by default; **not tested against a real remote** |
| 18 | No fabricated sources | Done | corpus labelled `curated-synthetic` | front-matter on every document |
| 19 | Memory: short-term, long-term, episodic, semantic, procedural | Done | `memory.py`, `db.py` | Memory tab; phase C and E tests |
| 20 | Outdated memory not treated as fact | Done | `mark_stale`, `fresh_fact`, short-term TTL | belief test |
| 21 | Structured messages with all fields; 6 mechanisms; 9 performatives | Done | `models.AgentMessage`, `runtime.py` | messages test; Messages tab |
| 22 | Swarm: local controllers, neighbours, objective, safety | Done | `swarm.py`, `signals.js`, `response.js` | swarm test; browser |
| 23 | RCCA / shadow with feedback | Done | `rcca.py`, `shadow.py`, coordinator `_negotiate` | `test_phase_d` |
| 24 | Functional requirements with acceptance criteria | Done | `docs/REQUIREMENTS_AND_USE_CASES.md` | — |
| 25 | 6 use cases | Done | same file | — |
| 26 | Dashboard panels from real data | Done (demo) | `agents.js`, `insight.js` | browser runs, screenshots |
| 27 | Feature documentation for the viva | Done | `docs/IMPLEMENTATION_GUIDE.md` | — |
| 28 | Updated proposal with diagrams | Done | `docs/PROPOSAL.md` | — |
| 29 | SUMO integration | Not done | — | the built-in simulator is used; SUMO is future work |
| 30 | City UI preserved (night mode, traffic, camera, tags) | Done | frontend | `npm test` passes |
