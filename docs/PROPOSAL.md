# UrbanMind-X: Risk-Aware Counterfactual Multi-Agent Coordination for Cascading Urban Emergencies

**Updated proposal (V44 / Phase E).** Course: Agent-Based Modeling and Agentic AI.

## 1. Problem

City emergencies cascade into each other:

- A fire can cut a power zone.
- The cut power can take out hospital supply and traffic signals.
- The dark signals can slow the ambulances going to the fire.

Separate agencies each see only one part of this chain. We need a system that:

1. Notices the problem.
2. Activates only the expertise that is needed.
3. Reasons in a way people can check.
4. Tests a plan before using it.
5. Learns from the result.

## 2. Objectives

1. Model the city as an **Adaptive Hierarchical Multi-Agent System** with eight agents of different course types.
2. Use **deductive, inductive and abductive** reasoning, each with real logic and a visible trace.
3. Give each agent a **belief base** (facts, beliefs, rules) that is checked against the simulator.
4. Ground knowledge in an **OWL ontology** and a dynamic knowledge graph, with **OWL-RL** inference and **SPARQL**.
5. Build a **Knowledge Enhanced Agent** that selects sources, retrieves through a real **MCP** server, uses **RAG**
   with provenance, and uses an LLM only to explain the evidence it retrieved.
6. Test plans in a **counterfactual shadow simulation** (RCCA) before execution.
7. Add **swarm** signal control: local controllers that coordinate only with their neighbours.
8. Show all of this live on a 3-D city of Lahore.

## 3. Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser (Three.js city, owns the simulation)"]
    SIM[Vehicles, signals, power, units]
    UI[AI Agents monitor: Agents, Messages, Reasoning, Beliefs, Knowledge, Swarm, Memory, Results]
  end
  subgraph Backend["FastAPI backend"]
    WS[WebSocket /ws]
    COORD[Coordinator<br/>Hierarchical, LangGraph]
    V[Vision<br/>Model-Based Reflex]
    T[Traffic<br/>Utility-Based]
    R[Routing<br/>Goal-Based]
    E[Emergency<br/>Goal-Based]
    EN[Energy<br/>Model-Based Reflex]
    K[Knowledge<br/>KEA]
    EV[Evaluator<br/>Learning]
    SW[Swarm controllers<br/>Simple Reflex]
    RCCA[RCCA shadow simulation]
    GATE[Policy gate + operator approval]
    BEL[Belief bases]
    MEM[(SQLite memory)]
    KG[(RDF KG + OWL ontology)]
    RAG[(FAISS RAG index)]
    MCP[MCP server: 10 tools]
  end
  SIM -- telemetry --> WS --> V
  V --> COORD
  COORD -->|REQUEST| T & R & E & EN & K
  T & R & E & EN -->|PROPOSE| COORD
  COORD --> RCCA --> COORD --> GATE --> WS -->|commands| SIM
  K -->|MCP client| MCP --> KG & RAG & MEM
  EV --> MEM
  SW -->|signal_split| WS
  BEL -.-> UI
  WS --> UI
```

**Who owns which state:**

- The browser owns the physical simulation.
- The backend owns decisions, knowledge and memory.
- Nothing runs in the city without passing the policy gate, and the operator approves each plan (or auto mode is on).

## 4. Agents

| Agent | Type | Main reasoning |
|---|---|---|
| Vision | Model-Based Reflex | reflex rules on a learned road model; abduction for symptoms |
| Traffic | Utility-Based | utility of signal holds; rules T1-T3; congestion patterns (induction) |
| Emergency | Goal-Based | goal "suitable unit on scene soonest"; rules E1-E3 |
| Energy | Model-Based Reflex | grid model; rules EN1-EN3; safety rules R1-R4, R9 |
| Routing | Goal-Based | Dijkstra / Yen search; RT1 / RT2; learned junction penalties |
| Knowledge | KEA | source selection, MCP, RAG, OWL-RL, grounded answers |
| Coordinator | Hierarchical | activation rules, conflict resolution, RCCA, accept / reject |
| Evaluator | Learning | compares prediction and outcome; bounded learning |
| Swarm controllers | Simple Reflex | local max-pressure split rule |

The full contracts are in [AGENTS_AND_REASONING.md](AGENTS_AND_REASONING.md).

### Dynamic activation

```mermaid
flowchart TD
  I[Incident detected] --> C{Type?}
  C -->|accident| A1[Traffic + Routing + Emergency]
  A1 -->|severity >= 4| A1K[+ Knowledge]
  C -->|fire| F1[Emergency + Routing + Traffic]
  F1 -->|in a power zone| F2[+ Energy + Knowledge]
  C -->|outage| O1[Energy + Knowledge]
  O1 -->|signals in zone| O2[+ Traffic]
  O1 -->|hospital in zone| O3[+ Emergency]
  C -->|congestion| G1[Traffic]
  A1 & F1 & O1 & G1 --> EV[Evaluator after actions finish or fail]
```

## 5. Example flow: a building fire

```mermaid
sequenceDiagram
  participant Op as Operator
  participant V as Vision
  participant C as Coordinator
  participant K as Knowledge (KEA)
  participant E as Emergency
  participant R as Routing
  participant EN as Energy
  participant S as RCCA shadow
  participant G as Policy gate
  Op->>V: fire at building
  V->>C: INFORM detection
  C->>C: activation rules (deductive trace)
  C->>K: REQUEST ground
  K->>K: MCP: query_ontology(at_risk), guidelines, previous incidents
  K-->>C: INFORM at-risk H-02 [ontology], guideline [curated-synthetic]
  C->>E: REQUEST
  E->>R: QUERY ETA
  R-->>E: INFORM route (in_reply_to)
  E-->>C: PROPOSE dispatch fire truck
  C->>EN: REQUEST
  EN-->>C: PROPOSE backup, then isolate (R3, R1)
  C->>S: test up to 3 candidate plans
  S-->>C: best plan by risk-aware loss
  C-->>E: ACCEPT_PROPOSAL
  C->>G: check the plan
  G-->>Op: approval request
  Op->>G: approve
  G->>G: execute in the city
```

## 6. Knowledge layer

- **Ontology:** `urbanmind.ttl` (OWL 2), with defined classes such as `CriticalFacilityAtRisk` and the property chain
  `endangers = affectsZone ∘ supplies`. See [ONTOLOGY.md](ONTOLOGY.md).
- **Dynamic knowledge graph:** RDFLib with the relations CONNECTS_TO, LOCATED_AT, BLOCKS, SUPPLIES, DEPENDS_ON,
  AFFECTS, REQUIRES and RESPONDS_TO. It is updated from live events.
- **RAG:** the curated markdown repository is embedded with fastembed (BAAI/bge-small-en-v1.5) and indexed with FAISS.
  Every passage carries a provenance label (`curated-synthetic`, `live-simulation` or `external`).
- **MCP:** a real MCP server with 10 tools, schema validation, per-agent permissions and a call log, served in memory
  and over Streamable HTTP. The KEA is an MCP client.
- **LLM:** Groq, optional. It is used only to phrase an answer from numbered evidence, and its citations are checked.
  Without a key, the KEA uses a template.

## 7. Risk-aware counterfactual coordination (RCCA)

For each incident:

1. Up to 3 candidate plans run in isolated shadow cities with the same random seeds.
2. Loss = expected time + λ·risk (CVaR of the worst runs) + penalties for hard-constraint violations.
3. The best valid plan goes to the policy gate.
4. After execution, the predicted and actual results are compared, and the error feeds calibration.

## 8. Swarm intelligence

There is one controller per research junction. Each one:

- counts its own queue
- reads its 2 neighbours' queues
- sets its green split with a max-pressure rule, kept between 10 and 26 s

The objective is the total queue over all junctions, logged each round. Controllers skip junctions that are under
emergency priority, manual control or a power cut.

## 9. Evaluation

| Metric | How it is measured |
|---|---|
| Response time | predicted vs. actual ETA (Evaluator) |
| Plan quality | RCCA loss, and predicted vs. actual |
| Safety | policy gate rejections; hard-constraint violations (must be 0 when executed) |
| Learning | ETA calibration error before and after; junction penalties |
| Swarm | total queue over time |
| Correctness | 51 automated backend tests, plus frontend regression checks |

## 10. Technology

| Area | Tools |
|---|---|
| City and simulation | Three.js, browser JavaScript |
| Backend | Python 3.11, FastAPI, WebSocket |
| Coordination | LangGraph |
| Knowledge | RDFLib, OWL-RL, SPARQL, NetworkX |
| Retrieval | fastembed, FAISS |
| Tool protocol | MCP (official Python SDK) |
| Memory | SQLite |
| LLM | Groq, optional |

## 11. What is complete and what is not

**Complete and tested:** everything marked *Done* in [CHECKLIST.md](CHECKLIST.md).

**Incomplete or limited (clearly labelled):**

- **LLM explanation path:** the code is written, but it was **not run**, because no API key is configured here.
  The template answers are used instead.
- **Online repository / Wikipedia:** the code is written, but it is **off by default and not tested** against a real
  remote source.
- **Knowledge documents** are *synthetic project guidance*, not official emergency procedures.
- **MCP security:** caller names are self-declared and there is no authentication. It is meant only for a local
  demo.
- **OWL-RL inference** takes 1.5-2.4 s on the full city. It is cached and runs in a thread.
- **Swarm** runs only while the browser simulation is connected.
- **SUMO** is not integrated; the built-in simulator is used.
- **Perception is simulated.** Vision does not process camera images.
