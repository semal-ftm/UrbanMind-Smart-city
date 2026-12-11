"""Traffic Agent (utility-based; deductive rules T1-T3; inductive congestion patterns).

Reads live telemetry (vehicles per road, stopped vehicles, signal states) and proposes:

- signal_priority: hold green for an emergency unit's direction at each signal junction on its route.
      utility = unit priority x expected red wait saved  -  cross-traffic vehicles held x hold time x weight
  A junction is proposed only when the utility is positive.
- close_road: keep traffic off a road blocked by an accident, only if the Routing Agent confirms that a
  detour exists in every allowed direction.
- For congestion: extend green for the congested approach at the nearest signal junction.

Everything is a proposal; the policy gate, the operator and the executor decide what happens.

Phase E: before proposing a congestion action it runs the deductive rules T1 (density above threshold => congested)
and T2 (congested road + controlling junction => adjust that signal) and publishes the trace; every assessment is
also counted per road and hour, and a road congested in most observations of an hour is remembered as a recurrent
congestion pattern (inductive, episodic memory `pattern:<road>:<hour>`).
"""
from __future__ import annotations

import math
import time
from typing import Any

from ..memory import AgentMemory
from ..reasoning import PatternCounter, RuleEngine, traffic_rules
from ..runtime import AgentRuntime
from ..state import CityState
from .routing import RoutingAgent, heading_axis

RULES = {
    "junction_match_radius_m": 30.0,
    "cross_traffic_radius_m": 70.0,
    "hold_s": 20,
    "congestion_hold_s": 25,
    "cycle_s": 46,                 # browser signal cycle
    "expected_red_wait_s": 11.5,   # mean wait for a random arrival at a 23 s red
    "unit_priority_weight": 1.0,
    "held_vehicle_weight": 0.15,   # cost per held cross-traffic vehicle per second of hold
    "max_closures_per_incident": 1,
    "congestion_density_per_100m": 4.0,   # T1 threshold (vehicles per 100 m)
}


class TrafficAgent:
    name = "traffic"

    def __init__(self, city: CityState, runtime: AgentRuntime, memory: AgentMemory, routing: RoutingAgent):
        self.city, self.runtime, self.memory, self.routing = city, runtime, memory, routing
        memory.set_rule("traffic_rules", RULES)
        memory.set_rule("signal_utility", "priority x expected red wait saved - held cross traffic x hold x weight")
        self.rules = RuleEngine(traffic_rules(RULES["congestion_density_per_100m"]))
        memory.set_rule("deductive_rules", [r.describe() for r in self.rules.rules])
        self.patterns = PatternCounter(store=memory.rule("congestion_counts", {}) or {})

    def assess_congestion(self, road_id: int, junction: str | None) -> dict[str, Any]:
        """Deductive T1/T2 over live density + inductive pattern counting. Returns the conclusions and the trace."""
        load = self.city.road_load(road_id)
        facts = {(f"road:{road_id}", "density", load["density_per_100m"])}
        if junction:
            facts.add((f"road:{road_id}", "controlled_by", junction))
        if road_id in self.city.telemetry.closures:
            facts.add((f"road:{road_id}", "blocked", True))
        derived, trace = self.rules.run(facts)
        congested = (f"road:{road_id}", "congested", True) in derived
        key = f"{road_id}:{time.localtime().tm_hour:02d}"
        seen = self.patterns.observe(key, congested)
        self.memory.set_rule("congestion_counts", self.patterns.counts)
        self.memory.observe(f"road:{road_id}", load, ttl_s=20)
        if seen["pattern"]:
            self.memory.episode(f"pattern:{key}", {"road": road_id, "hour": key.split(":")[1], **seen})
        return {"load": load, "congested": congested, "adjust_signal": [c for c in derived if c[1] == "adjust_signal"],
                "trace": trace, "pattern": seen}

    # ---------- helpers ----------
    def junction_near(self, x: float, z: float, radius: float) -> dict[str, Any] | None:
        best, dist = None, radius
        for j in self.city.junctions.values():
            d = math.hypot(j.x - x, j.z - z)
            if d <= dist:
                best, dist = j, d
        return {"id": best.id, "x": best.x, "z": best.z, "distance_m": round(dist, 1)} if best else None

    def cross_traffic(self, jx: float, jz: float, axis: str) -> int:
        n = 0
        for v in self.city.telemetry.vehicles:
            r = self.city.roads.get(v.road)
            if not r or math.hypot(v.x - jx, v.z - jz) > RULES["cross_traffic_radius_m"]:
                continue
            if heading_axis(self.city, r.id, v.sign) != axis:
                n += 1
        return n

    def junctions_on_route(self, steps: list[dict[str, Any]], nodes: list[str]) -> list[dict[str, Any]]:
        """Signal junctions the route passes, with the axis the unit arrives on. nodes[k] is the end of steps[k]."""
        out, seen = [], set()
        for k, node in enumerate(nodes):
            xy = self.routing.node_xy(node)
            if not xy or k >= len(steps):
                continue
            j = self.junction_near(xy[0], xy[1], RULES["junction_match_radius_m"])
            if not j or j["id"] in seen:
                continue
            seen.add(j["id"])
            arriving = steps[k]
            out.append({**j, "axis": heading_axis(self.city, arriving["road"], arriving["sign"]), "order": len(out),
                        "via_road": arriving["road"]})
        return out

    # ---------- proposals ----------
    async def propose(self, incident: dict[str, Any], routes: list[dict[str, Any]]) -> list[dict[str, Any]]:
        iid = incident["id"]
        await self.runtime.status(self.name, "processing", f"Evaluating signals and closures for {iid}", incident_id=iid)
        proposals: list[dict[str, Any]] = []
        components = incident.get("components") or [{"type": incident["type"], "location": incident["location"]}]

        # 1. Green wave for each dispatched unit.
        for rp in routes:
            p = rp["params"]
            unit_priority = 5 if rp.get("priority", 5) >= 5 else 4
            junctions = await self.runtime.tool(self.name, "junctions_on_route", {"unit": p["unit"], "roads": len(p["steps"])},
                                                lambda p=p: self.junctions_on_route(p["steps"], p["nodes"]), iid)
            for j in junctions:
                held = await self.runtime.tool(self.name, "cross_traffic", {"junction": j["id"], "axis": j["axis"]},
                                               lambda j=j: self.cross_traffic(j["x"], j["z"], j["axis"]), iid)
                benefit = unit_priority * RULES["unit_priority_weight"] * RULES["expected_red_wait_s"]
                cost = held * RULES["hold_s"] * RULES["held_vehicle_weight"]
                utility = round(benefit - cost, 2)
                if utility <= 0:
                    await self.runtime.message(self.name, "coordinator", "notice",
                                               f"No priority at {j['id']}: holding {held} cross vehicles costs more than it saves.", iid,
                                               {"junction": j["id"], "utility": utility})
                    continue
                proposals.append({
                    "agent": self.name, "type": "signal_priority", "resource": f"signal:{j['id']}",
                    "params": {"junction": j["id"], "axis": j["axis"], "unit": p["unit"], "hold_s": RULES["hold_s"], "order": j["order"]},
                    "priority": unit_priority, "utility": utility,
                    "rationale": f"Green on {j['axis']} for {p['unit']}: saves ~{RULES['expected_red_wait_s']} s of red for a priority-{unit_priority} "
                                 f"unit; holds {held} cross-traffic vehicle(s) (utility {utility}).",
                })

        # 2. Keep traffic off a road blocked by an accident.
        closures = 0
        for comp in components:
            loc = comp["location"]
            if comp["type"] != "road_accident" or loc.get("road_id") is None or closures >= RULES["max_closures_per_incident"]:
                continue
            road = loc["road_id"]
            if road in self.city.telemetry.closures:
                continue
            detour = await self.runtime.tool("routing", "detour_exists", {"road": road}, lambda road=road: self.routing.detour_exists(road), iid)
            if not detour["exists"]:
                await self.runtime.message(self.name, "coordinator", "notice",
                                           f"Road {road} is not closed: the Routing Agent found no detour around it.", iid, {"detour": detour})
                continue
            load = self.city.road_load(road)
            closures += 1
            proposals.append({
                "agent": self.name, "type": "close_road", "resource": f"road:{road}",
                "params": {"road": road, "reason": f"accident {iid}", "detour": detour},
                "priority": 3, "utility": round(1 + load["vehicles"] + load["stopped"], 1),
                "rationale": f"Accident blocks road {road}; {load['vehicles']} vehicle(s) on it ({load['stopped']} stopped). "
                             f"A detour exists, so new traffic can be kept off it.",
            })

        # 3. Congestion: extend green for the congested approach.
        for comp in components:
            loc = comp["location"]
            if comp["type"] != "traffic_congestion" or loc.get("road_id") is None:
                continue
            r = self.city.roads[loc["road_id"]]
            load = self.city.road_load(r.id)
            near = self.junction_near(r.x2, r.z2, 80) or self.junction_near(r.x1, r.z1, 80)
            a = await self.runtime.tool(self.name, "rules.T1_T2", {"road": r.id, "junction": near and near["id"]},
                                        lambda: self.assess_congestion(r.id, near and near["id"]), iid)
            await self.runtime.trace(self.name, "deductive", f"Is road {r.id} congested?",
                                     a["trace"] or [{"rule": "T1", "if": "density > threshold", "then": "not satisfied",
                                                     "binding": {"density": a["load"]["density_per_100m"]}}], iid,
                                     {"congested": a["congested"], "recurrent_pattern": a["pattern"]["pattern"],
                                      "pattern_counts": {k: a["pattern"][k] for k in ("obs", "hits")}})
            for sign, (x, z) in ((1, (r.x2, r.z2)), (-1, (r.x1, r.z1))):
                j = self.junction_near(x, z, 80)
                if not j or (r.one_way and r.one_way != sign):
                    continue
                axis = heading_axis(self.city, r.id, sign)
                held = self.cross_traffic(j["x"], j["z"], axis)
                utility = round(load["stopped"] * RULES["expected_red_wait_s"] * 0.3 - held * RULES["congestion_hold_s"] * RULES["held_vehicle_weight"], 2)
                if utility > 0:
                    proposals.append({
                        "agent": self.name, "type": "signal_priority", "resource": f"signal:{j['id']}",
                        "params": {"junction": j["id"], "axis": axis, "unit": None, "hold_s": RULES["congestion_hold_s"], "order": 0},
                        "priority": 2, "utility": utility,
                        "rationale": f"Extend green on {axis} at {j['id']} to drain road {r.id} ({load['stopped']} stopped, {held} cross vehicles).",
                    })
                break

        # 4. Power outage: signals in the zone go dark; the browser already runs them as all-way stops.
        if incident["type"] == "power_outage":
            await self.runtime.message(self.name, "coordinator", "notice",
                                       "Signals in the outage zone run as all-way stops in the simulation; no signal action is proposed.", iid)

        if proposals:
            await self.runtime.message(self.name, "coordinator", "propose",
                                       f"{sum(p['type'] == 'signal_priority' for p in proposals)} signal priority and "
                                       f"{sum(p['type'] == 'close_road' for p in proposals)} road closure proposal(s).", iid,
                                       {"proposals": [{k: v for k, v in p.items() if k != 'params'} | {"params": {k: v for k, v in p["params"].items() if k != "detour"}} for p in proposals]})
        elif incident["type"] != "power_outage":
            await self.runtime.message(self.name, "coordinator", "report", "No signal or closure action is warranted.", iid)
        await self.runtime.status(self.name, "completed", f"{len(proposals)} proposal(s)",
                                  summary="; ".join(p["rationale"] for p in proposals[:2]) or "No traffic action warranted.", incident_id=iid)
        return proposals
