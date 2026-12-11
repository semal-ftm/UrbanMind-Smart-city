# UrbanMind-X ontology

File: `backend/app/knowledge/urbanmind.ttl` (OWL 2 in Turtle, 196 lines, about 310 triples).
Namespace: `um: <https://urbanmind-x.local/ontology#>`. Instances: `id: <https://urbanmind-x.local/id/>`.
Code: `backend/app/agents/knowledge.py` (RDFLib graph, SPARQL, OWL-RL inference, dynamic updates).

## 1. What it is, and why

An **ontology** is a formal vocabulary. It says which kinds of things exist (classes), how they can be related
(properties), and which logical facts always hold (axioms). A reasoner can then **derive** new facts that nobody
typed in.

We use it for two reasons:

1. Every agent uses the same words with the same meaning. For example, "Hospital" is always a "CriticalFacility".
2. Safety-relevant conclusions come from **formal inference**, not from a language model. One example is "this
   hospital is at risk".

Technology:

- **RDFLib** stores the graph.
- **SPARQL** is used for queries and for the inference rules.
- **OWL-RL** (the `owlrl` package) applies the OWL 2 RL rule set.

OWL 2 RL is the OWL profile that can be computed by forward rules in polynomial time. That makes it fast enough to
run while the simulation is live.

## 2. Classes (T-Box)

| Area | Classes (subclass → superclass) |
|---|---|
| City and network | `City`; `Road`; `Intersection`; `SignalJunction ⊑ Intersection`; `TrafficSignal` |
| Vehicles | `Vehicle`; `EmergencyVehicle ⊑ Vehicle`; `Ambulance`, `FireTruck`, `PoliceCar ⊑ EmergencyVehicle` |
| Buildings | `Building`; `Facility ⊑ Building`; `CriticalFacility ⊑ Facility`; `EmergencyBase ⊑ Facility`; `Hospital ⊑ CriticalFacility, EmergencyBase`; `FireStation ⊑ CriticalFacility, EmergencyBase`; `PoliceStation ⊑ EmergencyBase`; `Substation`, `School`, `TransportHub ⊑ Facility` |
| Power | `PowerZone`; `TieLine` |
| Incidents | `Incident`; `FireIncident ⊑ Incident`; `BuildingFire ⊑ FireIncident`; `RoadAccident`, `PowerOutage`, `TrafficCongestion`, `CompoundEmergency ⊑ Incident` |
| Agents | `Agent`; `ModelBasedReflexAgent`, `SimpleReflexAgent`, `GoalBasedAgent`, `UtilityBasedAgent`, `LearningAgent`, `HierarchicalAgent`, `KnowledgeEnhancedAgent ⊑ Agent` |
| Percepts | `Observation` |
| Actions | `ResponseAction`; `DispatchUnit`, `SignalPriority`, `CloseRoad`, `BackupPower`, `BackfeedZone`, `IsolatePower ⊑ ResponseAction` |
| Rules | `SafetyRule` (10 individuals, R1-R10) |
| Defined (inferred only) | `AtRiskFacility ≡ ∃endangeredBy.Incident`; `CriticalFacilityAtRisk ≡ CriticalFacility ⊓ AtRiskFacility`; `BlockedRoad ≡ ∃blockedBy.Incident`; `DarkZone ≡ ∃powered.{false}` |

Disjointness axioms:

- `Road ⊥ Intersection`
- `Ambulance ⊥ FireTruck`
- `Hospital ⊥ Substation`
- `FireStation ⊥ Hospital`

## 3. Properties

### Object properties

| Property | Monitor label | Domain → Range | Notes |
|---|---|---|---|
| `connectsTo` | CONNECTS_TO | Road ↔ Intersection | symmetric |
| `locatedAt` | LOCATED_AT | Incident / Signal → place | |
| `blocks` | BLOCKS | Incident → Road | inverse `blockedBy` |
| `supplies` | SUPPLIES | PowerZone → Building | inverse `dependsOn` (DEPENDS_ON) |
| `affectsZone` | AFFECTS | Incident → PowerZone | sub-property of `affects`; only fires, outages and compound incidents |
| `requires` | REQUIRES | Incident → action or unit class | e.g. a fire requires `FireTruck` and `IsolatePower` |
| `respondsTo` | RESPONDS_TO | EmergencyVehicle → Incident | added when a dispatch is executed |
| `endangers` | (inferred) | Incident → Facility | property chain `affectsZone ∘ supplies`; `atFacility ⊑ endangers`; inverse `endangeredBy` |

Other object properties:

- `inZone`
- `servedBy` (functional)
- `connects`
- `adjacentZone` (symmetric)
- `atFacility`
- `hasComponent`
- `controls`
- `observedAt`
- `explains`
- `partOf` (transitive)
- `appliesTo`
- `requiresAction`
- `forbidsAction`
- `protects`
- `mustPrecede`

### Data properties

- `name`
- `x`, `z`
- `buildingCount`
- `lengthM`
- `severity`
- `powered` (functional, boolean)
- `congestion` (vehicles per 100 m)
- `status`
- `serviceType`

## 4. Individuals (A-Box)

The Knowledge Agent creates the individuals from the live city:

- one `City` (`id:city/lahore`)
- every power zone (`id:zone/P-0x`)
- every facility (`id:facility/H-01` and so on), each with its class and its zone (`inZone`, `SUPPLIES`, `DEPENDS_ON`)
- tie lines between neighbouring zones
- the six research junctions and their `TrafficSignal`s
- the eight agents, each typed by its agent class

It also adds individuals while the city runs (the **dynamic knowledge graph**):

| Event | Triples added |
|---|---|
| incident created | incident type, `LOCATED_AT`, `AFFECTS` (fire/outage), `BLOCKS` (accident), `REQUIRES`, observations |
| road closed | the road, its two intersections (`CONNECTS_TO`), `BLOCKS` |
| unit dispatched (executed) | the unit as `Ambulance` / `FireTruck`, `RESPONDS_TO` the incident |
| zone power changes | `powered true/false` |
| road congested (rule T1) | `congestion` value |
| incident closed | `status "closed"`; its `BLOCKS` / `AFFECTS` / `atFacility` links are removed |

Roads and intersections are added **only when involved**. The full city has about 6,500 road segments, and adding
all of them would make inference slow without adding value.

## 5. Safety rules (R1-R10)

The safety rules are individuals of `SafetyRule`. They are read by:

- the Energy, Emergency and Traffic agents
- the policy gate (`backend/app/policy.py`)
- the RCCA hard constraints

| Rule | Meaning |
|---|---|
| R1 | Isolate the building's supply before water is used. |
| R2 | Hospitals in a dark zone run on backup power. |
| R3 | Start a hospital's backup before isolating it. |
| R4 | Restore power through a tie line, within the back-feed limits. |
| R5 | Dark signals act as all-way stops. |
| R6 | Agents never close bridges. |
| R7 | Every accident gets an ambulance. |
| R8 | Every fire gets a fire engine. |
| R9 | Agents never isolate substations. |
| R10 | A compound emergency inherits the rules of its parts. |

## 6. Inference

`KnowledgeAgent.infer()` (cached per graph revision) runs in four steps:

1. Copy the graph, leaving out signals, tie lines and agent individuals, which take no part in the rules.
2. Run **OWL 2 RL closure**: `owlrl.DeductiveClosure(OWLRL_Semantics).expand(g)`. This applies:
   - subclass, sub-property, inverse and symmetric rules
   - the property chain (`prp-spo2`)
   - the `someValuesFrom` restriction (`cls-svf1`)
   - intersection classes (`cls-int1`)
   - `hasValue` (`cls-hv2`)
3. Apply the **SPARQL inference rules**, written as forward rules with `CONSTRUCT`:
   - **K1:** IF an incident affects zone Z and Z supplies critical facility F, THEN F is at risk from it.
   - **K2:** IF zone Z is dark and junction J is in Z, THEN J operates as an all-way stop.
   - **K3:** IF an incident blocks road R and R connects to intersection N, THEN N needs a detour.
4. Report:
   - the inferred `CriticalFacilityAtRisk` individuals, each with its explanation chain
   - `BlockedRoad`
   - `DarkZone`
   - the rule hits
   - the time taken

### Worked example (the one in the brief)

```
asserted:  INC-0007 a BuildingFire ; um:affectsZone zone/P-02 .
asserted:  zone/P-02 um:supplies facility/H-01 .          (built from the city state)
asserted:  facility/H-01 a um:Hospital .   Hospital ⊑ CriticalFacility
OWL-RL:    INC-0007 um:endangers H-01                     (property chain affectsZone ∘ supplies)
OWL-RL:    H-01 um:endangeredBy INC-0007                  (inverseOf)
OWL-RL:    H-01 a AtRiskFacility                          (∃endangeredBy.Incident)
OWL-RL:    H-01 a CriticalFacility                        (subClassOf)
OWL-RL:    H-01 a CriticalFacilityAtRisk                  (intersectionOf)
```

This example is tested in `backend/tests/test_phase_e.py::test_owl_rl_infers_hospital_at_risk`. The test also checks
that closing the incident removes the conclusion.

Measured time:

- grid test city: about 1 s
- full Lahore city: 1.5 to 2.4 s

Because of this time, the result is cached per graph revision, and the MCP tool and REST endpoint run it in a worker
thread.

## 7. How the LLM is (not) involved

The LLM never decides facts.

- At-risk facilities, applicable rules and blocked roads come only from OWL-RL, SPARQL and the policy gate.
- The KEA may ask the LLM to *phrase* an answer, but only from the retrieved, numbered evidence.
- Every citation is checked. An answer that cites something it was not given is rejected, and the template answer
  is used instead.

## 8. How to demo and test

- **Monitor:** open **AI Agents → Knowledge**. It shows the knowledge-graph picture (red ring = critical facility at
  risk) and the "Ontology inferences" list.
- **REST:** `GET /api/ontology/inferences`, `GET /api/kg/view`, `GET /api/knowledge/graph.ttl` (the full graph),
  and `POST /api/knowledge/query` (read-only SPARQL).
- **MCP:** `query_ontology {"question":"at_risk"}`, for example with `scripts/mcp_demo.py`.
- **Tests:**
  - `pytest tests/test_phase_e.py -k "owl or kg"`
  - `pytest tests/test_phase_c.py -k knowledge`

## 9. Limits

- OWL 2 RL is not complete OWL DL reasoning. For example, it does not prove that an unknown individual exists. That
  is a deliberate choice for speed.
- Disjointness axioms are declared but only reported if violated. The project data never violates them.
- Buildings that are not facilities are added only when an incident happens at them.
