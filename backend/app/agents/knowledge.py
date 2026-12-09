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
"""
from __future__ import annotations

import math
import threading
from pathlib import Path
from typing import Any, Optional

from rdflib import Graph, Literal, Namespace, RDF, RDFS, URIRef
from rdflib.namespace import XSD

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
        for z in c.power_zones.values():
            zn = node("zone", z.id)
            g.add((zn, RDF.type, UM.PowerZone))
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
            zone = c.zone_for(j.x, j.z)
            if zone:
                g.add((jn, UM.inZone, node("zone", zone)))
        with self._lock:
            # Incidents already recorded survive a rebuild.
            for s, p, o in self.graph.triples((None, None, None)):
                if str(s).startswith(str(ID) + "incident/"):
                    g.add((s, p, o))
            self.graph = g
        self.built_for = c.static_serial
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
            if loc.get("zone"):
                g.set((inc, UM.affectsZone, node("zone", loc["zone"])))
            if loc.get("kind") == "building" and loc["id"] in self.city.facilities:
                g.set((inc, UM.atFacility, node("facility", loc["id"])))
            for k, comp in enumerate(incident.get("components") or []):
                part = node("incident", f"{incident['id']}-{k + 1}")
                g.set((part, RDF.type, INCIDENT_CLASS.get(comp["type"], UM.Incident)))
                g.add((inc, UM.hasComponent, part))
                if comp["location"].get("zone"):
                    g.set((part, UM.affectsZone, node("zone", comp["location"]["zone"])))

    def stats(self) -> dict[str, Any]:
        with self._lock:
            g = self.graph
            count = lambda cls: sum(1 for _ in g.subjects(RDF.type, cls))  # noqa: E731
            return {"triples": len(g), "ontology_triples": self.ontology_triples,
                    "facilities": sum(count(c) for c in set(FACILITY_CLASS.values()) | {UM.Facility}),
                    "power_zones": count(UM.PowerZone), "tie_lines": count(UM.TieLine), "junctions": count(UM.SignalJunction),
                    "safety_rules": count(UM.SafetyRule), "incidents": sum(count(c) for c in INCIDENT_CLASS.values())}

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
        await self.runtime.message(self.name, "coordinator", "inform", text, iid,
                                   {"rules": [r["rule"] for r in rules], "zones": {z: {"critical": [c["facility"] for c in v["critical"]],
                                                                                       "ties": [t["neighbour"] for t in v["ties"]]}
                                                                                   for z, v in facts["zones"].items()}})
        self.memory.episode(f"grounded:{iid}", {"incident": iid, "rules": [r["rule"] for r in rules], "critical": critical})
        await self.runtime.status(self.name, "completed", "Facts and rules provided", summary=text, incident_id=iid)
        return facts
