"""Emergency Agent (goal-based).

Goal: get the right kind of unit to the incident as fast as possible, without taking a unit away from another
active incident.

- The unit registry is the browser simulation's own emergency fleet (ambulances, fire engines, police cars),
  read from live telemetry: id, position, road and direction. Nothing is invented.
- Which units an incident needs comes from procedural rules (incident type and severity).
- Candidates are ranked by *route travel time* from the Routing Agent, not straight-line distance.
- A unit stays assigned to one incident until that incident is closed (no double assignment).
"""
from __future__ import annotations

import math
from typing import Any, Optional

from ..memory import AgentMemory
from ..reasoning import RuleEngine, emergency_rules
from ..runtime import AgentRuntime
from ..state import CityState
from .routing import NoRoute, RoutingAgent

UNIT_LABEL = {"hospital": "ambulance", "fire": "fire engine", "police": "police car"}
NEEDS_RULES = {
    "road_accident": [("hospital", 1), ("police", 3)],      # (service, minimum severity)
    "building_fire": [("fire", 1), ("hospital", 4)],
    "compound": [("fire", 1), ("hospital", 1), ("police", 1)],
    "power_outage": [],
    "traffic_congestion": [],
}
PRIORITY = {"hospital": 5, "fire": 5, "police": 4}
CANDIDATES_PER_SERVICE = 5


class EmergencyAgent:
    name = "emergency"

    def __init__(self, city: CityState, runtime: AgentRuntime, memory: AgentMemory, routing: RoutingAgent):
        self.city, self.runtime, self.memory, self.routing = city, runtime, memory, routing
        self.assignments: dict[str, str] = {}   # unit id -> incident id (set when a dispatch is executed)
        memory.set_rule("units_needed", {k: [{"service": s, "label": UNIT_LABEL[s], "min_severity": m} for s, m in v]
                                         for k, v in NEEDS_RULES.items()})
        memory.set_rule("selection", "fastest route travel time among available units of the needed service")
        memory.set_rule("no_double_assignment", True)
        self.rules = RuleEngine(emergency_rules())
        memory.set_rule("deductive_rules", [r.describe() for r in self.rules.rules])

    def deduce_needs(self, incident: dict[str, Any]) -> tuple[set, list[dict[str, Any]]]:
        """Goal formulation by deduction: which services the (confirmed) incident requires, and whether any is missing."""
        subject = f"incident:{incident['id']}"
        facts = {(subject, "incident_type", incident["type"]), (subject, "confirmed", True)}
        for c in incident.get("components") or []:
            facts.add((f"{subject}:{c['type']}", "incident_type", c["type"]))
            facts.add((f"{subject}:{c['type']}", "confirmed", True))
        reg = self._registry_summary()
        for service, label in UNIT_LABEL.items():
            facts.add((service, "available_units", reg[label]["available"]))
        return self.rules.run(facts)

    # ---------- registry ----------
    def units(self) -> list[dict[str, Any]]:
        out = []
        for v in self.city.telemetry.vehicles:
            if v.service in UNIT_LABEL and v.road in self.city.roads:
                out.append({"id": v.id, "service": v.service, "label": UNIT_LABEL[v.service], "road": v.road, "t": v.t,
                            "sign": v.sign, "x": v.x, "z": v.z, "speed": v.speed, "assigned_to": self.assignments.get(v.id)})
        return out

    def unit(self, unit_id: str) -> Optional[dict[str, Any]]:
        return next((u for u in self.units() if u["id"] == unit_id), None)

    def release(self, incident_id: str) -> list[str]:
        freed = [u for u, i in self.assignments.items() if i == incident_id]
        for u in freed:
            del self.assignments[u]
        return freed

    # ---------- what and where ----------
    @staticmethod
    def needs(incident: dict[str, Any]) -> list[str]:
        sev = incident.get("severity", 3)
        return [s for s, m in NEEDS_RULES.get(incident["type"], []) if sev >= m]

    def destination(self, incident: dict[str, Any]) -> Optional[dict[str, Any]]:
        """Point on the road network the units drive to. An accident blocks its lane, so units approach on the
        other side of the road when it is two-way (the same lane rule the browser uses)."""
        loc = incident["location"]
        road_id = loc.get("road_id")
        if road_id is None or road_id not in self.city.roads:
            return None
        r = self.city.roads[road_id]
        s = self.routing.project(road_id, loc["x"], loc["z"])
        accident = incident["type"] in ("road_accident",) or any(c.get("type") == "road_accident" for c in incident.get("components") or [])
        if r.one_way:
            signs = [r.one_way]
        elif accident and incident["type"] == "road_accident":
            blocked = 1
            signs = [-blocked, blocked]
        else:
            signs = [1, -1]
        return {"road": road_id, "s": round(s, 1), "signs": signs, "name": loc["name"]}

    # ---------- planning ----------
    async def plan(self, incident: dict[str, Any]) -> dict[str, Any]:
        iid = incident["id"]
        await self.runtime.status(self.name, "processing", f"Choosing response units for {iid}", incident_id=iid)
        needed = self.needs(incident)
        registry = await self.runtime.tool(self.name, "unit_registry", {"services": needed},
                                           lambda: self._registry_summary(), iid)
        derived, trace = self.deduce_needs(incident)
        await self.runtime.trace(self.name, "deductive", f"Which units does {iid} require?", trace, iid,
                                 {"goal": "a suitable unit on scene as early as possible",
                                  "requires": sorted({c[2] for c in derived if c[1] == "requires_unit"}),
                                  "request_more_units": sorted({c[2] for c in derived if c[1] == "request_more_units"})})
        if not needed:
            await self.runtime.message(self.name, "coordinator", "report",
                                       f"No response unit is needed for a {incident['type'].replace('_', ' ')} by the dispatch rules.", iid,
                                       {"needed": [], "registry": registry})
            await self.runtime.status(self.name, "completed", "No dispatch needed", summary="Dispatch rules require no unit.", incident_id=iid)
            return {"proposals": [], "dispatches": []}
        dest = self.destination(incident)
        if not dest:
            await self.runtime.message(self.name, "coordinator", "notice", "The incident has no reachable road; no unit can be routed.", iid)
            await self.runtime.status(self.name, "failed", "No reachable road", incident_id=iid)
            return {"proposals": [], "dispatches": []}

        proposals, dispatches = [], []
        for service in needed:
            free = [u for u in self.units() if u["service"] == service and not u["assigned_to"]]
            if not free:
                await self.runtime.message(self.name, "coordinator", "notice",
                                           f"No available {UNIT_LABEL[service]}: all are assigned to other incidents. Requesting more units (rule E3).", iid,
                                           {"service": service, "rule": "E3"}, performative="REQUEST", priority=5)
                continue
            free.sort(key=lambda u: math.hypot(u["x"] - incident["location"]["x"], u["z"] - incident["location"]["z"]))
            candidates = free[:CANDIDATES_PER_SERVICE]
            query = await self.runtime.message(self.name, "routing", "request",
                                               f"Travel times for {len(candidates)} {UNIT_LABEL[service]}(s) to {dest['name']}.", iid,
                                               {"units": [u["id"] for u in candidates], "destination": dest}, performative="QUERY",
                                               mechanism="request_response", priority=PRIORITY[service])
            await self.runtime.status("routing", "processing", f"Travel times for {UNIT_LABEL[service]}s", incident_id=iid)
            etas = await self.runtime.tool("routing", "routing.eta",
                                           {"units": [u["id"] for u in candidates], "dest_road": dest["road"], "dest_s": dest["s"]},
                                           lambda: self._etas(candidates, dest), iid)
            reachable = [e for e in etas if e.get("eta_s") is not None]
            await self.runtime.message("routing", self.name, "report",
                                       ("Travel times: " + "; ".join(f"{e['unit']} {e['eta_s']:.0f} s ({e['length_m']:.0f} m)" for e in reachable))
                                       if reachable else "None of the candidate units can reach the incident.", iid, {"etas": etas},
                                       performative="INFORM" if reachable else "FAILURE", in_reply_to=query.id)
            await self.runtime.status("routing", "completed", "Travel times computed", incident_id=iid)
            if not reachable:
                continue
            best = min(reachable, key=lambda e: e["eta_s"])
            unit = next(u for u in candidates if u["id"] == best["unit"])
            dispatches.append({"unit": unit, "route": best["route"], "eta_s": best["eta_s"], "dest": dest})
            proposals.append({
                "agent": self.name, "type": "dispatch_unit", "resource": f"unit:{unit['id']}",
                "params": {"unit": unit["id"], "service": service, "label": UNIT_LABEL[service], "eta_s": best["eta_s"],
                           "length_m": best["length_m"], "destination": dest},
                "priority": PRIORITY[service], "utility": round(-best["eta_s"], 1),
                "rationale": f"Fastest available {UNIT_LABEL[service]} by route travel time "
                             f"({best['eta_s']:.0f} s; {len(reachable)} candidate(s) compared).",
            })
        if proposals:
            await self.runtime.message(self.name, "coordinator", "propose",
                                       "Dispatch " + ", ".join(f"{p['params']['label']} {p['params']['unit']} (ETA {p['params']['eta_s']:.0f} s)" for p in proposals) + ".",
                                       iid, {"proposals": proposals})
        self.memory.episode(f"plan:{iid}", {"incident": iid, "needed": needed,
                                            "chosen": [{"unit": d["unit"]["id"], "eta_s": d["eta_s"]} for d in dispatches]})
        await self.runtime.status(self.name, "completed", "Dispatch proposed" if proposals else "No unit available",
                                  summary="; ".join(p["rationale"] for p in proposals) or "No unit could be proposed.", incident_id=iid)
        return {"proposals": proposals, "dispatches": dispatches}

    def _registry_summary(self) -> dict[str, Any]:
        units = self.units()
        out: dict[str, Any] = {}
        for s, label in UNIT_LABEL.items():
            mine = [u for u in units if u["service"] == s]
            out[label] = {"total": len(mine), "available": sum(1 for u in mine if not u["assigned_to"])}
        return out

    def _etas(self, candidates: list[dict[str, Any]], dest: dict[str, Any]) -> list[dict[str, Any]]:
        out = []
        for u in candidates:
            try:
                route = self.routing.plan(u["road"], u["sign"], u["t"], dest["road"], dest["s"], dest["signs"])
                out.append({"unit": u["id"], "eta_s": route["eta_s"], "length_m": route["length_m"], "roads": len(route["steps"]), "route": route})
            except NoRoute as exc:
                out.append({"unit": u["id"], "eta_s": None, "error": str(exc)})
        return out
