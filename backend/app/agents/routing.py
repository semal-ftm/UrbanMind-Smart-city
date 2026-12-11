"""Routing Agent (goal-based: search toward the goal, the incident).

Builds a directed road graph from the city the browser sent (one-way rules, drivable roads only) and finds
routes with Dijkstra on travel-time costs:

    cost(road) = length / free speed (main roads faster) + 2 s per intersection
                 + 2.5 s per stopped vehicle and 0.3 s per moving vehicle on it (live telemetry)

Closed roads are left out of the search. Routes are expressed exactly as the browser drives them: a list of
(road, direction) steps from the unit's current road to the incident road. Alternatives come from Yen's
k-shortest simple paths on the same costs.

Phase E reasoning
- deductive (RT1/RT2): a blocked road is excluded from every route; a route that uses an excluded road needs an
  alternative. When the perception layer publishes `road.blocked`, the Routing Agent (a subscriber) runs these rules
  and asks for the affected active dispatches to be re-routed.
- inductive: junctions that repeatedly delay units get a learned penalty (seconds, bounded 0-30 s, needs 2+ samples),
  added to the cost of every road ending at that junction. The Evaluator Agent supplies the observations.
"""
from __future__ import annotations

import math
from itertools import islice
from typing import Any, Iterable, Optional

import networkx as nx

from ..memory import AgentMemory
from ..reasoning import JunctionDelayLearner, RuleEngine, routing_rules
from ..state import CityState

RULES = {
    "free_speed_mps": {"main": 12.5, "street": 9.0},
    "intersection_s": 2.0,
    "stopped_vehicle_s": 2.5,
    "moving_vehicle_s": 0.3,
    "min_road_width_m": 8.0,
    "alternatives": 3,
}


class NoRoute(Exception):
    pass


class RoutingAgent:
    name = "routing"

    def __init__(self, city: CityState, memory: AgentMemory):
        self.city, self.memory = city, memory
        memory.set_rule("edge_cost", "length / free speed + intersection delay + live stopped/moving vehicle penalty")
        memory.set_rule("routing_rules", RULES)
        self._serial = -1
        self._edges: list[tuple[str, str, int, int]] = []  # (from node, to node, road id, direction)
        self._xy: dict[str, tuple[float, float]] = {}
        # Phase C: set by the Evaluator Agent from observed arrivals (observed / predicted travel time).
        self.calibration = 1.0
        # Phase E: inductive junction delay penalties, persisted in procedural memory.
        self.learner = JunctionDelayLearner(memory.rule("junction_delay_stats", {}) or {})
        self._node_junction: dict[str, str] = {}
        self.rules = RuleEngine(routing_rules())
        memory.set_rule("deductive_rules", [r.describe() for r in self.rules.rules])

    # ---------- graph ----------
    def drivable(self, road_id: int) -> bool:
        r = self.city.roads.get(road_id)
        return bool(r) and r.w >= RULES["min_road_width_m"] and not (r.kind or "").startswith("parking")

    def _rebuild(self) -> None:
        if self._serial == self.city.static_serial:
            return
        edges, xy = [], {}
        for r in self.city.roads.values():
            xy.setdefault(r.a, (r.x1, r.z1))
            xy.setdefault(r.b, (r.x2, r.z2))
            if not self.drivable(r.id):
                continue
            if r.one_way in (0, 1):
                edges.append((r.a, r.b, r.id, 1))
            if r.one_way in (0, -1):
                edges.append((r.b, r.a, r.id, -1))
        self._edges, self._xy, self._serial = edges, xy, self.city.static_serial
        self._node_junction = {}
        for node, (x, z) in xy.items():
            for j in self.city.junctions.values():
                if math.hypot(j.x - x, j.z - z) <= 30.0:
                    self._node_junction[node] = j.id
                    break

    def junction_of(self, node: str) -> Optional[str]:
        self._rebuild()
        return self._node_junction.get(node)

    def junctions_on_nodes(self, nodes: list[str]) -> list[str]:
        out: list[str] = []
        for n in nodes:
            j = self.junction_of(n)
            if j and j not in out:
                out.append(j)
        return out

    def learn_junction_delay(self, nodes: list[str], predicted_s: float, actual_s: float) -> list[dict[str, Any]]:
        """Inductive step (called by the Evaluator): share a late arrival's extra time among the route's junctions."""
        out = self.learner.observe(self.junctions_on_nodes(nodes), predicted_s, actual_s)
        self.memory.set_rule("junction_delay_stats", self.learner.stats)
        return out

    def deduce(self, blocked: Iterable[int], routes: dict[str, list[int]]) -> tuple[set, list[dict[str, Any]]]:
        """Deductive rules RT1/RT2: which roads are excluded and which routes need an alternative."""
        facts = {(f"road:{r}", "blocked", True) for r in blocked}
        for unit, roads in routes.items():
            for r in roads:
                facts.add((f"road:{r}", "used_by_route", unit))
        return self.rules.run(facts)

    def road_cost(self, road_id: int) -> float:
        r = self.city.roads[road_id]
        load = self.city.road_load(road_id)
        speed = RULES["free_speed_mps"]["main" if r.major else "street"]
        moving = load["vehicles"] - load["stopped"]
        return r.len / speed + RULES["intersection_s"] + load["stopped"] * RULES["stopped_vehicle_s"] + moving * RULES["moving_vehicle_s"]

    def _graph(self, avoid: set[int]) -> nx.DiGraph:
        """Directed graph of the roads that can be used now; parallel roads keep the cheaper one."""
        self._rebuild()
        g = nx.DiGraph()
        for u, v, rid, sign in self._edges:
            if rid in avoid:
                continue
            c = self.road_cost(rid) + self.learner.penalty(self._node_junction.get(v, ""))
            if not g.has_edge(u, v) or g[u][v]["cost"] > c:
                g.add_edge(u, v, cost=c, road=rid, sign=sign)
        return g

    def closed_roads(self, extra: Iterable[int] = ()) -> set[int]:
        return set(self.city.telemetry.closures) | set(extra)

    # ---------- geometry helpers ----------
    def project(self, road_id: int, x: float, z: float) -> float:
        """Distance from the road's `a` end to the point projected onto it."""
        r = self.city.roads[road_id]
        dx, dz = (r.x2 - r.x1) / r.len, (r.z2 - r.z1) / r.len
        return max(0.0, min(r.len, (x - r.x1) * dx + (z - r.z1) * dz))

    def node_xy(self, node: str) -> Optional[tuple[float, float]]:
        self._rebuild()
        return self._xy.get(node)

    # ---------- routes ----------
    def plan(self, start_road: int, start_sign: int, start_t: float, dest_road: int, dest_s: float,
             dest_signs: Iterable[int], closed: Iterable[int] = (), alternatives: int = 0) -> dict[str, Any]:
        """Fastest route from a vehicle (road, direction, progress) to a point on `dest_road`."""
        if start_road not in self.city.roads or dest_road not in self.city.roads:
            raise NoRoute("unknown road")
        s, d = self.city.roads[start_road], self.city.roads[dest_road]
        avoid = self.closed_roads(closed) | {start_road, dest_road}
        g = self._graph(avoid)
        start_node = s.b if start_sign == 1 else s.a
        start_left = (1 - start_t) * s.len
        best: Optional[dict[str, Any]] = None
        for sd in dest_signs:
            if d.one_way and sd != d.one_way:
                continue
            along = dest_s if sd == 1 else d.len - dest_s
            # Already on the incident road, driving towards the incident.
            if start_road == dest_road and start_sign == sd and start_t * d.len <= along:
                cand = self._route([], [{"road": dest_road, "sign": sd}], along - start_t * d.len, along - start_t * d.len)
                if best is None or cand["eta_s"] < best["eta_s"]:
                    best = cand
                continue
            entry = d.a if sd == 1 else d.b
            try:
                nodes = nx.shortest_path(g, start_node, entry, weight="cost")
            except (nx.NetworkXNoPath, nx.NodeNotFound):
                continue
            cand = self._from_nodes(g, nodes, start_road, start_sign, start_left, dest_road, sd, along)
            cand["dest_sign"] = sd
            if best is None or cand["eta_s"] < best["eta_s"]:
                best = cand
        if best is None:
            raise NoRoute(f"no drivable route from road {start_road} to road {dest_road}")
        best["start"] = {"road": start_road, "sign": start_sign, "t": round(start_t, 4)}
        best["dest"] = {"road": dest_road, "s": round(dest_s, 1), "sign": best.get("dest_sign", best["steps"][-1]["sign"])}
        if alternatives and best["nodes"]:
            best["alternatives"] = self._alternatives(g, best, start_road, start_sign, start_left, dest_road, alternatives)
        # The free-flow estimate, scaled by what the Evaluator Agent learned from real arrivals.
        best["eta_raw_s"] = best["eta_s"]
        if self.calibration != 1.0:
            best["eta_s"] = round(best["eta_s"] * self.calibration, 1)
            for alt in best.get("alternatives", []):
                alt["eta_s"] = round(alt["eta_s"] * self.calibration, 1)
        return best

    def _from_nodes(self, g, nodes, start_road, start_sign, start_left, dest_road, dest_sign, along) -> dict[str, Any]:
        steps = [{"road": start_road, "sign": start_sign}]
        eta = start_left / RULES["free_speed_mps"]["main" if self.city.roads[start_road].major else "street"]
        length = start_left
        for u, v in zip(nodes, nodes[1:]):
            e = g[u][v]
            steps.append({"road": e["road"], "sign": e["sign"]})
            eta += e["cost"]
            length += self.city.roads[e["road"]].len
        steps.append({"road": dest_road, "sign": dest_sign})
        d = self.city.roads[dest_road]
        eta += along / RULES["free_speed_mps"]["main" if d.major else "street"]
        length += along
        return {"steps": steps, "nodes": nodes, "length_m": round(length, 1), "eta_s": round(eta, 1)}

    @staticmethod
    def _route(nodes, steps, length, eta_len) -> dict[str, Any]:
        return {"steps": steps, "nodes": nodes, "length_m": round(length, 1), "eta_s": round(eta_len / RULES["free_speed_mps"]["street"], 1)}

    def _alternatives(self, g, best, start_road, start_sign, start_left, dest_road, k) -> list[dict[str, Any]]:
        src, dst = best["nodes"][0], best["nodes"][-1]
        along = best["dest"]["s"] if best["dest"]["sign"] == 1 else self.city.roads[dest_road].len - best["dest"]["s"]
        out = []
        try:
            for nodes in islice(nx.shortest_simple_paths(g, src, dst, weight="cost"), k):
                alt = self._from_nodes(g, nodes, start_road, start_sign, start_left, dest_road, best["dest"]["sign"], along)
                out.append({"eta_s": alt["eta_s"], "length_m": alt["length_m"], "roads": len(alt["steps"]),
                            "same_as_best": nodes == best["nodes"]})
        except (nx.NetworkXNoPath, nx.NodeNotFound):
            pass
        return out

    def detour_exists(self, road_id: int, closed: Iterable[int] = ()) -> dict[str, Any]:
        """Can traffic still get between the two ends of `road_id` if it is closed?"""
        r = self.city.roads[road_id]
        g = self._graph(self.closed_roads(closed) | {road_id})
        out: dict[str, Any] = {"road": road_id}
        for name, (u, v) in (("a_to_b", (r.a, r.b)), ("b_to_a", (r.b, r.a))):
            try:
                path = nx.shortest_path(g, u, v, weight="cost")
                out[name] = {"exists": True, "roads": len(path) - 1,
                             "length_m": round(sum(self.city.roads[g[x][y]["road"]].len for x, y in zip(path, path[1:])), 1)}
            except (nx.NetworkXNoPath, nx.NodeNotFound):
                out[name] = {"exists": False}
        directions = [k for k, allowed in (("a_to_b", r.one_way in (0, 1)), ("b_to_a", r.one_way in (0, -1))) if allowed]
        out["exists"] = all(out[k]["exists"] for k in directions)
        return out

    def validate_steps(self, steps: list[dict[str, Any]], closed: Iterable[int] = (), allow: Iterable[int] = ()) -> list[str]:
        """Problems with a route as the browser would drive it (empty list = valid)."""
        problems = []
        closed_set = self.closed_roads(closed) - set(allow)
        prev_end = None
        for i, st in enumerate(steps):
            r = self.city.roads.get(int(st.get("road", -1)))
            sign = st.get("sign")
            if not r:
                problems.append(f"step {i}: road {st.get('road')} does not exist")
                break
            if sign not in (1, -1):
                problems.append(f"step {i}: invalid direction {sign!r}")
                break
            if r.one_way and sign != r.one_way:
                problems.append(f"step {i}: road {r.id} is one-way")
            if i > 0 and not self.drivable(r.id):
                problems.append(f"step {i}: road {r.id} is not drivable")
            if i > 0 and r.id in closed_set:
                problems.append(f"step {i}: road {r.id} is closed")
            start = r.a if sign == 1 else r.b
            if prev_end is not None and start != prev_end:
                problems.append(f"step {i}: road {r.id} does not continue from the previous road")
            prev_end = r.b if sign == 1 else r.a
        return problems

    # ---------- proposals ----------
    async def propose(self, runtime, incident: dict[str, Any], dispatches: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """One route proposal per dispatched unit, with alternatives for comparison."""
        iid, proposals = incident["id"], []
        if not dispatches:
            await runtime.message(self.name, "coordinator", "report", "No unit is being dispatched, so no route is proposed.", iid)
            await runtime.status(self.name, "completed", "No route needed", incident_id=iid)
            return []
        await runtime.status(self.name, "processing", f"Planning routes for {len(dispatches)} unit(s)", incident_id=iid)
        for d in dispatches:
            u, dest = d["unit"], d["dest"]
            route = await runtime.tool(self.name, "routing.alternatives",
                                       {"unit": u["id"], "dest_road": dest["road"], "k": RULES["alternatives"]},
                                       lambda u=u, dest=dest: self.plan(u["road"], u["sign"], u["t"], dest["road"], dest["s"], dest["signs"],
                                                                        alternatives=RULES["alternatives"]), iid)
            alts = [a for a in route.get("alternatives", []) if not a["same_as_best"]]
            proposals.append({
                "agent": self.name, "type": "set_route", "resource": f"route:{u['id']}",
                "params": {"unit": u["id"], "steps": route["steps"], "nodes": route["nodes"], "dest": route["dest"],
                           "eta_s": route["eta_s"], "eta_raw_s": route["eta_raw_s"], "length_m": route["length_m"], "alternatives": alts},
                "priority": 5, "utility": round(-route["eta_s"], 1),
                "rationale": f"Fastest of {1 + len(alts)} route(s): {route['length_m']:.0f} m over {len(route['steps'])} road segments, "
                             f"ETA {route['eta_s']:.0f} s" + (f" (next best {alts[0]['eta_s']:.0f} s)." if alts else "."),
            })
        await runtime.message(self.name, "coordinator", "propose",
                              "Routes: " + "; ".join(f"{p['params']['unit']} {p['params']['length_m']:.0f} m, ETA {p['params']['eta_s']:.0f} s" for p in proposals) + ".",
                              iid, {"proposals": [{**p, "params": {k: v for k, v in p["params"].items() if k not in ("steps", "nodes")}} for p in proposals]})
        await runtime.status(self.name, "completed", "Routes proposed", summary=proposals[0]["rationale"], incident_id=iid)
        return proposals


def heading_axis(city: CityState, road_id: int, sign: int) -> str:
    """Signal axis a vehicle on this road uses: NS if it runs mostly along z, EW if along x (same as the browser)."""
    r = city.roads[road_id]
    dx, dz = (r.x2 - r.x1) * sign, (r.z2 - r.z1) * sign
    return "NS" if abs(dz) >= abs(dx) else "EW"


def distance(a: tuple[float, float], b: tuple[float, float]) -> float:
    return math.hypot(a[0] - b[0], a[1] - b[1])
