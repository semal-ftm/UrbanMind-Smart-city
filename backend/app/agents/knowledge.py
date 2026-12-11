"""Knowledge Agent (knowledge-based).

Keeps the city knowledge graph: an RDF graph (RDFLib) made of the fixed ontology in `knowledge/urbanmind.ttl`
(classes, relations and safety rules) plus instances built from the live city state the browser sends
(facilities, power zones, substations, tie lines between neighbouring zones, signal junctions) and every
incident reported.

Other agents ask it questions; every answer comes from a SPARQL query over the graph, recorded as a tool call,
so a fact in an agent's reasoning can be traced to the graph. It does not invent facts: a question about
something the graph does not contain returns nothing.

Live values that change every second (which zone is powered, which unit is where) stay in the telemetry
mirror; the graph holds what things *are* and how they *relate*.

Phase E (Knowledge Enhanced Agent):
- Dynamic knowledge graph: roads, intersections, blockages, dispatched units, zone power and congestion are added
  as they happen (CONNECTS_TO, LOCATED_AT, BLOCKS, SUPPLIES, DEPENDS_ON, AFFECTS, REQUIRES, RESPONDS_TO).
- Formal inference: `infer()` runs OWL 2 RL (owlrl) over a copy of the graph plus SPARQL inference rules, e.g.
  fire F affects zone P, P supplies hospital H, H is critical  =>  H is a CriticalFacilityAtRisk.
  The LLM never replaces this inference or the safety rules.
- `graph_view()` returns nodes and edges for the monitor's knowledge-graph picture.
- Questions from other agents and the operator go through the KEA (app/kea.py) and the MCP server (app/mcp_server.py).
"""
from __future__ import annotations

import math
import threading
import time
from pathlib import Path
from typing import Any, Optional

from rdflib import Graph, Literal, Namespace, OWL, RDF, RDFS, URIRef
from rdflib.namespace import XSD

try:  # OWL 2 RL reasoner; without it inference falls back to the SPARQL rules only (reported in the result)
    import owlrl
except ImportError:  # pragma: no cover
    owlrl = None

from ..memory import AgentMemory
from ..runtime import AgentRuntime
from ..state import CityState

UM = Namespace("https://urbanmind-x.local/ontology#")
ID = Namespace("https://urbanmind-x.local/id/")
ONTOLOGY = Path(__file__).resolve().parent.parent / "knowledge" / "urbanmind.ttl"
PREFIXES = "PREFIX um: <https://urbanmind-x.local/ontology#>\nPREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>\n" \
           "PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>\n"
FACILITY_CLASS = {"hospital": UM.Hospital, "fire": UM.FireStation, "rescue": UM.EmergencyBase, "police": UM.PoliceStation,
                  "power": UM.Substation, "school": UM.School, "transport": UM.TransportHub}
INCIDENT_CLASS = {"road_accident": UM.RoadAccident, "building_fire": UM.BuildingFire, "power_outage": UM.PowerOutage,
                  "traffic_congestion": UM.TrafficCongestion, "compound": UM.CompoundEmergency}
UNIT_CLASS = {"hospital": UM.Ambulance, "fire": UM.FireTruck, "police": UM.PoliceCar}
REQUIRES = {"road_accident": [UM.Ambulance], "building_fire": [UM.FireTruck, UM.IsolatePower],
            "power_outage": [UM.BackupPower, UM.BackfeedZone], "traffic_congestion": [UM.SignalPriority]}
AGENT_TYPE_CLASS = {"Model-Based Reflex": UM.ModelBasedReflexAgent, "Utility-Based": UM.UtilityBasedAgent,
                    "Goal-Based": UM.GoalBasedAgent, "Knowledge Enhanced Agent (KEA)": UM.KnowledgeEnhancedAgent,
                    "Hierarchical": UM.HierarchicalAgent, "Learning": UM.LearningAgent}
REL_LABEL = {UM.connectsTo: "CONNECTS_TO", UM.locatedAt: "LOCATED_AT", UM.blocks: "BLOCKS", UM.supplies: "SUPPLIES",
             UM.dependsOn: "DEPENDS_ON", UM.affectsZone: "AFFECTS", UM.affects: "AFFECTS", UM.requires: "REQUIRES",
             UM.respondsTo: "RESPONDS_TO", UM.atFacility: "LOCATED_AT", UM.endangers: "ENDANGERS (inferred)",
             UM.controls: "CONTROLS", UM.hasComponent: "HAS_PART", UM.inZone: "IN_ZONE", UM.servedBy: "SERVED_BY", UM.adjacentZone: "TIE_LINE"}
# SPARQL inference rules (forward rules written as CONSTRUCT queries), applied after OWL-RL.
SPARQL_RULES = {
    "K1_hospital_at_risk": ("IF incident affects zone Z and Z supplies critical facility F THEN F is at risk",
        """CONSTRUCT { ?f um:atRiskFrom ?i } WHERE { ?i um:affectsZone ?z . ?z um:supplies ?f .
           ?f a/rdfs:subClassOf* um:CriticalFacility . FILTER NOT EXISTS { ?i um:status "closed" } }"""),
    "K2_dark_junction": ("IF zone Z is dark and junction J is in Z THEN J is an all-way stop",
        """CONSTRUCT { ?j um:operatesAs "all-way stop" } WHERE { ?z um:powered false . ?j a um:SignalJunction ; um:inZone ?z . }"""),
    "K3_road_needs_detour": ("IF incident blocks road R and R connects to intersection N THEN traffic at N needs a detour",
        """CONSTRUCT { ?n um:needsDetourAround ?r } WHERE { ?i um:blocks ?r . ?r um:connectsTo ?n . ?n a um:Intersection .
           FILTER NOT EXISTS { ?i um:status "closed" } }"""),
}
MAX_TIE_M = 4000.0          # zones whose substations are this close are linked by a tie line
MAX_ROWS = 500


class QueryError(ValueError):
    pass


def node(kind: str, ident: str) -> URIRef:
    return ID[f"{kind}/{ident}"]


def local(uri: Any) -> str:
    """Short readable form of a URI: the part after # or the last /."""
    s = str(uri)
    return s.split("#")[-1] if "#" in s else s.rsplit("/", 1)[-1]


class KnowledgeAgent:
    name = "knowledge"

    def __init__(self, city: CityState, runtime: AgentRuntime, memory: AgentMemory):
        self.city, self.runtime, self.memory = city, runtime, memory
        self._lock = threading.RLock()
        self.graph = Graph()
        self.graph.bind("um", UM)
        self.graph.bind("id", ID)
        self.ontology_triples = 0
        self.built_for = -1
        self.revision = 0                     # bumps on every change; inference is cached per revision
        self._inferred: Optional[dict[str, Any]] = None
        self.changes: list[dict[str, Any]] = []   # recent dynamic updates (for the monitor)
        self.kea = None                           # Phase E: KEA pipeline (app/kea.py), set by the app
        self._load_ontology()
        memory.set_rule("source_of_truth", "every fact comes from a SPARQL query over the city knowledge graph")
        memory.set_rule("ontology", str(ONTOLOGY.name))

    # ---------- building the graph ----------
    def _load_ontology(self) -> None:
        with self._lock:
            self.graph.parse(ONTOLOGY, format="turtle")
            self.ontology_triples = len(self.graph)

    def build(self) -> dict[str, Any]:
        """(Re)build the instance part of the graph from the city state. Ontology triples are kept."""
        if self.built_for == self.city.static_serial:
            return self.stats()
        g = Graph()
        g.bind("um", UM)
        g.bind("id", ID)
        g.parse(ONTOLOGY, format="turtle")
        c = self.city
        counts: dict[str, int] = {}
        for b in c.buildings.values():
            z = c.zone_for(b.x, b.z)
            if z:
                counts[z] = counts.get(z, 0) + 1
        city = node("city", "lahore")
        g.add((city, RDF.type, UM.City))
        g.add((city, UM.name, Literal("Simulated Lahore")))
        from .registry import SPECS   # agents are individuals of the ontology too
        for spec in SPECS.values():
            an = node("agent", spec.name)
            g.add((an, RDF.type, AGENT_TYPE_CLASS.get(spec.agent_type, UM.Agent)))
            g.add((an, UM.name, Literal(spec.title)))
        for z in c.power_zones.values():
            zn = node("zone", z.id)
            g.add((zn, RDF.type, UM.PowerZone))
            g.add((zn, UM.partOf, city))
            g.add((zn, UM.name, Literal(f"Power zone {z.id}")))
            g.add((zn, UM.servedBy, node("facility", z.substation)))
            g.add((zn, UM.buildingCount, Literal(counts.get(z.id, 0), datatype=XSD.integer)))
        for f in c.facilities.values():
            fn = node("facility", f.id)
            g.add((fn, RDF.type, FACILITY_CLASS.get(f.type, UM.Facility)))
            g.add((fn, UM.name, Literal(f.name)))
            g.add((fn, UM.x, Literal(round(f.x, 1), datatype=XSD.decimal)))
            g.add((fn, UM.z, Literal(round(f.z, 1), datatype=XSD.decimal)))
            zone = f.zone or c.zone_for(f.x, f.z)
            if zone:
                g.add((fn, UM.inZone, node("zone", zone)))
                g.add((node("zone", zone), UM.supplies, fn))
                g.add((fn, UM.dependsOn, node("zone", zone)))
        # Tie lines between zones whose substations are close enough (normally open links).
        subs = [(z.id, c.facilities.get(z.substation)) for z in c.power_zones.values()]
        subs = [(zid, f) for zid, f in subs if f]
        for i, (za, fa) in enumerate(subs):
            for zb, fb in subs[i + 1:]:
                d = math.hypot(fa.x - fb.x, fa.z - fb.z)
                if d > MAX_TIE_M:
                    continue
                tie = node("tie", f"{za}-{zb}")
                g.add((tie, RDF.type, UM.TieLine))
                g.add((tie, UM.connects, node("zone", za)))
                g.add((tie, UM.connects, node("zone", zb)))
                g.add((tie, UM.lengthM, Literal(round(d, 1), datatype=XSD.decimal)))
                g.add((node("zone", za), UM.adjacentZone, node("zone", zb)))
                g.add((node("zone", zb), UM.adjacentZone, node("zone", za)))
        for j in c.junctions.values():
            jn = node("junction", j.id)
            g.add((jn, RDF.type, UM.SignalJunction))
            g.add((jn, UM.name, Literal(f"Signal junction {j.id}")))
            sig = node("signal", j.id)
            g.add((sig, RDF.type, UM.TrafficSignal))
            g.add((sig, UM.controls, jn))
            g.add((sig, UM.locatedAt, jn))
            zone = c.zone_for(j.x, j.z)
            if zone:
                g.add((jn, UM.inZone, node("zone", zone)))
        with self._lock:
            # Dynamic parts (incidents, roads, units, observations) survive a rebuild.
            keep = tuple(str(ID) + k for k in ("incident/", "road/", "node/", "unit/", "obs/", "building/"))
            for s, p, o in self.graph.triples((None, None, None)):
                if str(s).startswith(keep):
                    g.add((s, p, o))
            self.graph = g
        self.built_for = c.static_serial
        self.revision += 1
        stats = self.stats()
        self.memory.set_fact("graph", stats)
        return stats

    def add_incident(self, incident: dict[str, Any]) -> None:
        inc = node("incident", incident["id"])
        loc = incident["location"]
        with self._lock:
            g = self.graph
            g.set((inc, RDF.type, INCIDENT_CLASS.get(incident["type"], UM.Incident)))
            g.set((inc, UM.name, Literal(f"{incident['id']} at {loc['name']}")))
            g.set((inc, UM.severity, Literal(int(incident.get("severity", 3)), datatype=XSD.integer)))
            # Only incidents that act on the power supply AFFECT a zone (an accident on a road in the zone does not).
            if loc.get("zone") and incident["type"] in ("building_fire", "power_outage", "compound"):
                g.set((inc, UM.affectsZone, node("zone", loc["zone"])))
            if loc.get("kind") == "building" and loc["id"] in self.city.facilities:
                g.set((inc, UM.atFacility, node("facility", loc["id"])))
            g.set((inc, UM.status, Literal("active")))
            self._situate(inc, incident["type"], loc)
            for k, comp in enumerate(incident.get("components") or []):
                part = node("incident", f"{incident['id']}-{k + 1}")
                g.set((part, RDF.type, INCIDENT_CLASS.get(comp["type"], UM.Incident)))
                g.add((inc, UM.hasComponent, part))
                g.add((part, UM.partOf, inc))
                if comp["location"].get("zone") and comp["type"] in ("building_fire", "power_outage"):
                    g.set((part, UM.affectsZone, node("zone", comp["location"]["zone"])))
                self._situate(part, comp["type"], comp["location"])
            for obs in incident.get("observations") or []:
                on = node("obs", obs)
                g.add((on, RDF.type, UM.Observation))
                g.add((inc, UM.explains, on))
        self._changed("incident", incident["id"], f"{incident['type']} at {loc['name']}")

    # ---------- dynamic knowledge graph (Phase E) ----------
    def _changed(self, kind: str, subject: str, detail: str) -> None:
        self.revision += 1
        self.changes.append({"kind": kind, "subject": subject, "detail": detail, "ts": time.time(), "revision": self.revision})
        del self.changes[:-60]

    def _road(self, road_id: int) -> Optional[URIRef]:
        """Add a road segment and its two intersections (CONNECTS_TO) the first time it is involved in something."""
        r = self.city.roads.get(int(road_id))
        if not r:
            return None
        rn = node("road", str(r.id))
        g = self.graph
        if (rn, RDF.type, UM.Road) not in g:
            g.add((rn, RDF.type, UM.Road))
            g.add((rn, UM.name, Literal(f"Road {r.id}")))
            g.add((rn, UM.lengthM, Literal(round(r.len, 1), datatype=XSD.decimal)))
            for end in (r.a, r.b):
                nn = node("node", str(end).replace(",", "_").replace(" ", ""))
                g.add((nn, RDF.type, UM.Intersection))
                g.add((rn, UM.connectsTo, nn))
                g.add((nn, UM.connectsTo, rn))
            zone = self.city.zone_for((r.x1 + r.x2) / 2, (r.z1 + r.z2) / 2)
            if zone:
                g.add((rn, UM.inZone, node("zone", zone)))
        return rn

    def _situate(self, inc: URIRef, kind: str, loc: dict[str, Any]) -> None:
        g = self.graph
        if loc.get("road_id") is not None and kind in ("road_accident", "traffic_congestion"):
            rn = self._road(loc["road_id"])
            if rn is not None:
                g.add((inc, UM.locatedAt, rn))
                if kind == "road_accident":
                    g.add((inc, UM.blocks, rn))
        if loc.get("kind") == "building":
            bn = node("facility", loc["id"]) if loc["id"] in self.city.facilities else node("building", loc["id"])
            if loc["id"] not in self.city.facilities:
                g.add((bn, RDF.type, UM.Building))
                g.add((bn, UM.name, Literal(loc.get("name") or loc["id"])))
                if loc.get("zone"):
                    g.add((bn, UM.dependsOn, node("zone", loc["zone"])))
                    g.add((node("zone", loc["zone"]), UM.supplies, bn))
            g.add((inc, UM.locatedAt, bn))
        if loc.get("kind") == "power_zone":
            g.add((inc, UM.locatedAt, node("zone", loc["id"])))
        for need in REQUIRES.get(kind, []):
            g.add((inc, UM.requires, need))

    def note_dispatch(self, incident_id: str, unit: str, service: str) -> None:
        un = node("unit", unit)
        with self._lock:
            self.graph.set((un, RDF.type, UNIT_CLASS.get(service, UM.EmergencyVehicle)))
            self.graph.set((un, UM.name, Literal(unit)))
            self.graph.add((un, UM.respondsTo, node("incident", incident_id)))
        self._changed("dispatch", unit, f"{unit} RESPONDS_TO {incident_id}")

    def note_closure(self, incident_id: Optional[str], road_id: int) -> None:
        with self._lock:
            rn = self._road(road_id)
            if rn is not None and incident_id:
                self.graph.add((node("incident", incident_id), UM.blocks, rn))
        self._changed("closure", f"road {road_id}", f"{incident_id or 'roadworks'} BLOCKS road {road_id}")

    def note_power(self, zone: str, powered: bool) -> None:
        zn = node("zone", zone)
        with self._lock:
            old = self.graph.value(zn, UM.powered)
            if old is not None and bool(old.toPython()) == powered:
                return
            self.graph.set((zn, UM.powered, Literal(powered)))
        self._changed("power", zone, f"zone {zone} {'powered' if powered else 'DARK'}")

    def note_congestion(self, road_id: int, density: float) -> None:
        with self._lock:
            rn = self._road(road_id)
            if rn is None:
                return
            self.graph.set((rn, UM.congestion, Literal(round(density, 2), datatype=XSD.decimal)))
        self._changed("traffic", f"road {road_id}", f"congestion {density:.1f} veh/100 m")

    def note_closed(self, incident_id: str) -> None:
        inc = node("incident", incident_id)
        with self._lock:
            self.graph.set((inc, UM.status, Literal("closed")))
            for part in list(self.graph.objects(inc, UM.hasComponent)):
                self.graph.set((part, UM.status, Literal("closed")))
            # A closed incident no longer blocks or endangers anything.
            for s_ in [inc] + list(self.graph.objects(inc, UM.hasComponent)):
                self.graph.remove((s_, UM.blocks, None))
                self.graph.remove((s_, UM.affectsZone, None))
                self.graph.remove((s_, UM.atFacility, None))
        self._changed("close", incident_id, f"{incident_id} closed: its BLOCKS / AFFECTS links removed")

    def infer(self) -> dict[str, Any]:
        """OWL 2 RL closure over a copy of the graph, then the SPARQL inference rules. Cached per graph revision."""
        if self._inferred and self._inferred["revision"] == self.revision:
            return self._inferred
        t0 = time.perf_counter()
        # Focused copy: the T-Box plus the instances the inference rules use. Signals, tie lines and agent individuals
        # do not take part in these rules, so leaving them out keeps OWL-RL fast on the full city.
        skip = tuple(str(ID) + k for k in ("signal/", "tie/", "agent/"))
        with self._lock:
            g = Graph()
            for t in self.graph:
                if not str(t[0]).startswith(skip):
                    g.add(t)
            rev = self.revision
        before = len(g)
        engine = "none"
        if owlrl is not None:
            owlrl.DeductiveClosure(owlrl.OWLRL_Semantics, axiomatic_triples=False, datatype_axioms=False).expand(g)
            engine = "owlrl (OWL 2 RL)"
        owl_added = len(g) - before
        rule_hits: list[dict[str, Any]] = []
        for rid, (text, q) in SPARQL_RULES.items():
            for t in g.query(PREFIXES + q):
                g.add(t)
                rule_hits.append({"rule": rid, "if_then": text, "triple": [local(x) if isinstance(x, URIRef) else str(x) for x in t]})
        def instances(cls):  # noqa: E306
            return sorted(local(x) for x in g.subjects(RDF.type, cls) if str(x).startswith(str(ID)))
        at_risk = []
        for f in g.subjects(RDF.type, UM.CriticalFacilityAtRisk):
            for i in g.objects(f, UM.endangeredBy):
                zone = next((local(z) for z in g.objects(i, UM.affectsZone) if (z, UM.supplies, f) in g), None)
                if (i, UM.status, Literal("closed")) in g:
                    continue
                name = g.value(f, UM.name)
                at_risk.append({"facility": local(f), "name": str(name) if name else local(f), "incident": local(i), "zone": zone,
                                "chain": f"{local(i)} AFFECTS {zone} ; {zone} SUPPLIES {local(f)} ; {local(f)} is a CriticalFacility"
                                if zone else f"{local(i)} is LOCATED_AT {local(f)} ; {local(f)} is a CriticalFacility"})
        result = {"revision": rev, "engine": engine, "triples_before": before, "owl_inferred_triples": owl_added,
                  "critical_at_risk": at_risk, "blocked_roads": instances(UM.BlockedRoad), "dark_zones": instances(UM.DarkZone),
                  "at_risk": instances(UM.AtRiskFacility), "rule_hits": rule_hits[:80],
                  "ms": round((time.perf_counter() - t0) * 1000, 1)}
        self._inferred = result
        return result

    def graph_view(self, limit: int = 160) -> dict[str, Any]:
        """Nodes and edges of the dynamic part of the KG (plus the zones and critical facilities around it)."""
        inf = self.infer()
        risk = {"facility/" + r["facility"] for r in inf["critical_at_risk"]}
        with self._lock:
            g = self.graph
            nodes: dict[str, dict[str, Any]] = {}
            edges: list[dict[str, Any]] = []

            def key_of(n):
                t = str(n)
                return t[len(str(ID)):] if t.startswith(str(ID)) else local(n)

            def add(n):
                key = key_of(n)
                if key not in nodes:
                    types = [local(t) for t in g.objects(n, RDF.type)]
                    name = g.value(n, UM.name)
                    short = "junction" if key.startswith("node/") else local(n)
                    nodes[key] = {"id": key, "type": types[0] if types else "Thing", "label": str(name) if name else key,
                                  "at_risk": key in risk, "name": str(name) if name else short}
                    pw = g.value(n, UM.powered)
                    if pw is not None:
                        nodes[key]["powered"] = bool(pw.toPython())
                    st = g.value(n, UM.status)
                    if st is not None:
                        nodes[key]["status"] = str(st)
                return key
            # Keep the picture readable: active incidents and what they touch, units responding to them, power zones.
            closed = Literal("closed")
            active = [i for i in g.subjects(UM.status, Literal("active")) if (i, UM.status, closed) not in g]
            focus = list(active)
            for i in list(active):
                parts = list(g.objects(i, UM.hasComponent))
                focus += parts + [u for x in [i] + parts for u in g.subjects(UM.respondsTo, x)]
            for n in focus:
                for p, o in g.predicate_objects(n):
                    if p in REL_LABEL and isinstance(o, URIRef) and str(o).startswith(str(ID)):
                        edges.append({"from": add(n), "to": add(o), "rel": REL_LABEL[p]})
                        if p == UM.blocks:   # the blocked road's two intersections
                            for x in g.objects(o, UM.connectsTo):
                                edges.append({"from": add(o), "to": add(x), "rel": "CONNECTS_TO"})
                    elif p == UM.requires and isinstance(o, URIRef):
                        edges.append({"from": add(n), "to": local(o), "rel": "REQUIRES"})
                        nodes.setdefault(local(o), {"id": local(o), "type": "Requirement", "label": local(o), "at_risk": False, "name": local(o)})
            for z in g.subjects(RDF.type, UM.PowerZone):
                add(z)
                for sub in g.objects(z, UM.servedBy):
                    edges.append({"from": add(z), "to": add(sub), "rel": "SERVED_BY"})
            for z in g.subjects(RDF.type, UM.PowerZone):
                for f in g.objects(z, UM.supplies):
                    if (f, RDF.type, UM.Hospital) in g or key_of(f) in risk:
                        edges.append({"from": add(z), "to": add(f), "rel": "SUPPLIES"})
        for r in inf["critical_at_risk"]:
            a, b = "incident/" + r["incident"], "facility/" + r["facility"]
            if a in nodes and b in nodes:
                edges.append({"from": a, "to": b, "rel": "ENDANGERS (inferred)"})
        uniq = {(e["from"], e["to"], e["rel"]): e for e in edges}
        return {"nodes": list(nodes.values())[:limit], "edges": list(uniq.values())[:limit * 2], "revision": self.revision,
                "inference": {k: inf[k] for k in ("engine", "critical_at_risk", "blocked_roads", "dark_zones", "ms")},
                "changes": self.changes[-20:]}

    def stats(self) -> dict[str, Any]:
        with self._lock:
            g = self.graph
            count = lambda cls: sum(1 for _ in g.subjects(RDF.type, cls))  # noqa: E731
            return {"triples": len(g), "ontology_triples": self.ontology_triples,
                    "facilities": sum(count(c) for c in set(FACILITY_CLASS.values()) | {UM.Facility}),
                    "power_zones": count(UM.PowerZone), "tie_lines": count(UM.TieLine), "junctions": count(UM.SignalJunction),
                    "safety_rules": count(UM.SafetyRule), "incidents": sum(count(c) for c in INCIDENT_CLASS.values()),
                    "roads": count(UM.Road), "units": sum(count(c) for c in UNIT_CLASS.values()), "revision": self.revision,
                    "classes": count(OWL.Class)}

    # ---------- queries ----------
    def query(self, sparql: str, limit: int = MAX_ROWS) -> list[dict[str, Any]]:
        """Run a read-only SPARQL SELECT or ASK query. Results are plain values (URIs shortened)."""
        text = sparql.strip()
        head = " ".join(line for line in text.splitlines() if not line.strip().upper().startswith(("PREFIX", "BASE"))).strip().upper()
        if not (head.startswith("SELECT") or head.startswith("ASK")):
            raise QueryError("Only SELECT and ASK queries are allowed.")
        full = text if "PREFIX um:" in text else PREFIXES + text
        with self._lock:
            try:
                res = self.graph.query(full)
            except Exception as exc:  # parse errors are the caller's problem, reported plainly
                raise QueryError(f"{type(exc).__name__}: {exc}") from exc
            if res.type == "ASK":
                return [{"answer": bool(res.askAnswer)}]
            out = []
            for row in res:
                out.append({str(k): (local(v) if isinstance(v, URIRef) else (v.toPython() if v is not None else None))
                            for k, v in row.asdict().items()})
                if len(out) >= limit:
                    break
            return out

    def critical_in_zone(self, zone: str) -> list[dict[str, Any]]:
        return self.query(f"""
            SELECT ?facility ?name ?kind WHERE {{
              ?f um:inZone <{node('zone', zone)}> ; um:name ?name ; a ?cls .
              ?cls rdfs:subClassOf* um:CriticalFacility .
              BIND(?f AS ?facility) BIND(?cls AS ?kind)
            }} ORDER BY ?facility""")

    def ties(self, zone: str) -> list[dict[str, Any]]:
        return self.query(f"""
            SELECT ?tie ?neighbour ?substation ?length ?buildings WHERE {{
              ?tie a um:TieLine ; um:connects <{node('zone', zone)}> , ?neighbour ; um:lengthM ?length .
              FILTER(?neighbour != <{node('zone', zone)}>)
              ?neighbour um:servedBy ?substation .
              OPTIONAL {{ ?neighbour um:buildingCount ?buildings }}
            }} ORDER BY ?length""")

    def zone_info(self, zone: str) -> Optional[dict[str, Any]]:
        rows = self.query(f"""
            SELECT ?substation ?subname ?buildings WHERE {{
              <{node('zone', zone)}> um:servedBy ?substation .
              OPTIONAL {{ ?substation um:name ?subname }}
              OPTIONAL {{ <{node('zone', zone)}> um:buildingCount ?buildings }}
            }}""")
        return rows[0] if rows else None

    def junctions_in_zone(self, zone: str) -> list[str]:
        return [r["j"] for r in self.query(f"SELECT ?j WHERE {{ ?j a um:SignalJunction ; um:inZone <{node('zone', zone)}> }} ORDER BY ?j")]

    def facility_kind(self, facility_id: str) -> list[str]:
        """Every class the facility belongs to, following rdfs:subClassOf."""
        return [r["cls"] for r in self.query(f"""
            SELECT DISTINCT ?cls WHERE {{ <{node('facility', facility_id)}> a ?c . ?c rdfs:subClassOf* ?cls . }}""")]

    def rules_for(self, incident_types: list[str]) -> list[dict[str, Any]]:
        classes = " ".join(f"<{INCIDENT_CLASS[t]}>" for t in incident_types if t in INCIDENT_CLASS)
        if not classes:
            return []
        return self.query(f"""
            SELECT ?rule ?label ?comment ?requires ?forbids ?protects ?precedes ?service WHERE {{
              VALUES ?cls {{ {classes} }}
              ?rule a um:SafetyRule ; um:appliesTo ?cls ; rdfs:label ?label ; rdfs:comment ?comment .
              OPTIONAL {{ ?rule um:requiresAction ?requires }}
              OPTIONAL {{ ?rule um:forbidsAction ?forbids }}
              OPTIONAL {{ ?rule um:protects ?protects }}
              OPTIONAL {{ ?rule um:mustPrecede ?precedes }}
              OPTIONAL {{ ?rule um:serviceType ?service }}
            }} ORDER BY ?rule""")

    def nearest(self, kind_class: str, x: float, z: float, limit: int = 2) -> list[dict[str, Any]]:
        rows = self.query(f"""
            SELECT ?f ?name ?x ?z WHERE {{ ?f a/rdfs:subClassOf* um:{kind_class} ; um:name ?name ; um:x ?x ; um:z ?z . }}""")
        for r in rows:
            r["distance_m"] = round(math.hypot(float(r["x"]) - x, float(r["z"]) - z), 1)
        return sorted(rows, key=lambda r: r["distance_m"])[:limit]

    # ---------- answering an incident ----------
    @staticmethod
    def _types(incident: dict[str, Any]) -> list[str]:
        comps = incident.get("components") or []
        return [incident["type"]] + [c["type"] for c in comps if c["type"] != incident["type"]]

    def facts(self, incident: dict[str, Any]) -> dict[str, Any]:
        loc = incident["location"]
        zones = {c["location"].get("zone") for c in (incident.get("components") or [])} | {loc.get("zone")}
        zones.discard(None)
        out: dict[str, Any] = {"incident_class": local(INCIDENT_CLASS.get(incident["type"], UM.Incident)),
                               "rules": self.rules_for(self._types(incident)), "zones": {}}
        for z in sorted(zones):
            out["zones"][z] = {"info": self.zone_info(z), "critical": self.critical_in_zone(z), "ties": self.ties(z),
                               "junctions": self.junctions_in_zone(z)}
        if loc.get("kind") == "building" and loc["id"] in self.city.facilities:
            out["target_classes"] = self.facility_kind(loc["id"])
        out["nearest_hospitals"] = self.nearest("Hospital", loc["x"], loc["z"])
        out["nearest_fire_stations"] = self.nearest("FireStation", loc["x"], loc["z"])
        return out

    async def ground(self, incident: dict[str, Any]) -> dict[str, Any]:
        """Record the incident in the graph and return the facts and safety rules that apply to it."""
        iid = incident["id"]
        await self.runtime.status(self.name, "processing", f"Grounding {iid} in the knowledge graph", incident_id=iid)
        await self.runtime.tool(self.name, "kg.add_incident", {"incident": iid, "class": local(INCIDENT_CLASS.get(incident["type"], UM.Incident))},
                                lambda: (self.add_incident(incident), self.stats())[1], iid)
        facts = await self.runtime.tool(self.name, "kg.sparql", {"queries": ["rules_for", "zone_info", "critical_in_zone", "ties",
                                                                             "junctions_in_zone", "nearest"]},
                                        lambda: self.facts(incident), iid)
        rules = facts["rules"]
        critical = sorted({c["name"] for z in facts["zones"].values() for c in z["critical"]})
        text = (f"{len(rules)} safety rule(s) apply: " + "; ".join(r["label"] for r in rules) + "."
                if rules else "No safety rule in the ontology applies.")
        if critical:
            text += f" Critical facilities in the affected zone(s): {', '.join(critical)}."
        evidence = [f"kg:{r['rule']}" for r in rules]
        if self.kea is not None:   # KEA: guidelines (RAG), previous incidents and ontology inference, all through MCP
            kea = await self.kea.ground_incident(incident)
            facts["kea"] = kea
            inf = (kea.get("inference") or {}).get("critical_at_risk") or []
            mine = [r for r in inf if r["incident"] == iid or r["incident"].startswith(iid + "-")]
            if mine:
                facts["at_risk"] = mine
                text += " Inferred at risk (OWL-RL): " + "; ".join(f"{r['name']} ({r['chain']})" for r in mine) + "."
            guides = (kea.get("guidelines") or {}).get("passages") or []
            if guides:
                text += f" Guideline: {guides[0]['section']} [{guides[0]['id']}, synthetic project guidance]."
                evidence += [g["id"] for g in guides]
            prev = (kea.get("previous") or {}).get("incidents") or []
            if prev:
                text += f" {len(prev)} similar verified incident(s) found."
                evidence += [p_["id"] for p_ in prev]
        await self.runtime.message(self.name, "coordinator", "inform", text, iid,
                                   {"rules": [r["rule"] for r in rules], "zones": {z: {"critical": [c["facility"] for c in v["critical"]],
                                                                                       "ties": [t["neighbour"] for t in v["ties"]]}
                                                                                   for z, v in facts["zones"].items()},
                                    "at_risk": [r["facility"] for r in facts.get("at_risk", [])]},
                                   mechanism="shared_knowledge", evidence=evidence[:12], priority=4 if facts.get("at_risk") else 3)
        self.memory.episode(f"grounded:{iid}", {"incident": iid, "rules": [r["rule"] for r in rules], "critical": critical})
        await self.runtime.status(self.name, "completed", "Facts and rules provided", summary=text, incident_id=iid)
        return facts
