"""Risk-Aware Counterfactual Coordination Algorithm (RCCA), Phase D.

Runs inside the Coordinator after the specialists have proposed and before anything goes to the policy gate and the
operator (proposal sections 10-11):

1. Freeze the planning state S_t: a plain-data snapshot of the roads around the incident, live traffic, closures,
   signal junctions, power zones (live state, load, capacity), hospitals and the units being dispatched.
2. Build at most 3 joint candidate plans from the specialists' proposals:
      agents   - what the specialists proposed (= the adaptive multi-agent plan, controller C)
      variant  - one deliberate change: another back-feed source, keep the road open, no green holds, or
                 generators only (the first that applies)
      minimum  - the prevalidated safe fallback: dispatches, routes, hospital generators and required isolation only
3. Check every action of every candidate with the real policy gate (in the candidate's own context). Actions that
   fail are left out of the shadow run (the gate will also reject them for real).
4. Run each candidate in the shadow simulator (app/shadow.py) from the same snapshot with the same seeds.
5. Score every plan:  L(p) = w1 response + w2 delay + w3 downtime + w4 cascade + w5 cost  (each normalised by a
   fixed reference and capped), averaged over the seeds plus `risk_aversion` x its spread. Hospital supply is a
   hard constraint: a plan that leaves a hospital without power for longer than `hospital_hard_s` is not allowed.
6. Pick the admissible plan with the lowest loss. If none is admissible, or the time budget runs out, use the safe
   minimum and flag it for careful review.
7. Re-check that the live state still matches the snapshot (closures, power, static city). If it changed, plan
   again once. The executor checks every action again just before it runs.
8. Keep the predictions: the Evaluator compares them with what really happens, and observed arrivals calibrate the
   shadow travel times (experience feedback).

Weights, references and limits are fixed here, before any evaluation, as the proposal requires.
"""
from __future__ import annotations

import asyncio
import json
import math
import statistics
import time
from typing import Any, Callable, Optional

import networkx as nx

from .agents.emergency import EmergencyAgent
from .models import Action
from .policy import PolicyGate, passed
from .shadow import MODEL, ROAD_LANES, rollout, stable_seed
from .state import _point_segment_distance

RCCA: dict[str, Any] = {
    "max_candidates": 3,
    "seeds": 5,
    "budget_s": 5.0,
    "risk_aversion": 0.5,
    "weights": {"response": 0.35, "delay": 0.20, "downtime": 0.25, "cascade": 0.15, "cost": 0.05},
    # cost ref 40: one extra action weighs about as much as 1 s of emergency response (raised from 8 after the first
    # development runs, where the step count outweighed real response-time gains from green-light holds).
    "refs": {"response": 300.0, "delay": 300.0, "downtime": 600.0, "cascade": 5.0, "cost": 40.0},
    "norm_cap": 3.0,
    "hospital_hard_s": 60.0,
    # The agents' plan is only replaced by a clearly better one: at least this much lower loss (absolute and relative).
    # Smaller differences are within the noise of a short, simple simulation.
    "min_gain": 0.005,
    "min_gain_pct": 0.02,
    "study_radius_m": 500.0,
    "junction_match_m": 30.0,
    "shadow_eta_bounds": (0.6, 2.0),
    "shadow_eta_min_samples": 3,
    "shadow_eta_samples": 20,
}
ESSENTIAL = ("dispatch_unit", "set_route", "backup_power", "isolate_power")
KPI_KEYS = {"response": "response_s", "delay": "delay_s_per_vehicle", "downtime": "critical_downtime_s", "cascade": "cascade", "cost": "cost"}
KPI_WORDS = {"response": "help arrives later", "delay": "more traffic delay", "downtime": "longer time without power",
             "cascade": "more risk elsewhere", "cost": "more steps"}


def describe(p: dict[str, Any]) -> str:
    """Plain-English text for one proposed action."""
    a = p["params"]
    t = p["type"]
    if t == "dispatch_unit":
        return f"Send {a.get('label', 'unit')} {a.get('unit')}"
    if t == "set_route":
        return f"Route for {a.get('unit')} ({float(a.get('length_m') or 0):.0f} m)"
    if t == "signal_priority":
        return f"Green light at {a.get('junction')}" + (f" for {a['unit']}" if a.get("unit") else " for the queue")
    if t == "close_road":
        return f"Close road {a.get('road')}"
    if t == "backup_power":
        return f"Start generator at {a.get('name')}"
    if t == "backfeed_zone":
        return f"Send power to area {a.get('zone')} from area {a.get('from_zone')}"
    if t == "isolate_power":
        return f"Cut power to {a.get('name')}"
    return t.replace("_", " ")


def _key(p: dict[str, Any]) -> str:
    return json.dumps([p["type"], p["resource"], p["params"]], sort_keys=True, default=str)


class RccaPlanner:
    name = "rcca"

    def __init__(self, city, runtime, memory, routing, emergency: EmergencyAgent, energy, knowledge,
                 incident: Callable[[str], Any], actions: Callable[[], list[Action]]):
        self.city, self.runtime, self.memory = city, runtime, memory
        self.routing, self.emergency, self.energy, self.knowledge = routing, emergency, energy, knowledge
        self.incident, self.actions = incident, actions
        self.mode = "rcca"   # or "off": the adaptive multi-agent plan goes to the operator untested (controller C)
        self.records: dict[str, dict[str, Any]] = {}
        self.expect: dict[tuple[str, str], float] = {}   # (incident, unit) -> shadow-predicted arrival (s)
        self._zone_cache: tuple[int, dict[str, dict[str, Any]]] = (-1, {})
        memory.set_rule("rcca", {k: v for k, v in RCCA.items()})
        memory.set_rule("rcca_objective", "L(p) = w1 response + w2 delay + w3 downtime + w4 cascade + w5 cost "
                                          "(normalised, mean over seeds + risk_aversion x spread); hospital supply is a hard constraint")

    # ---------- experience: shadow travel-time calibration ----------
    @property
    def eta_factor(self) -> float:
        samples = self.memory.rule("shadow_eta_samples", []) or []
        if len(samples) < RCCA["shadow_eta_min_samples"]:
            return 1.0
        lo, hi = RCCA["shadow_eta_bounds"]
        return round(min(hi, max(lo, statistics.median(samples))), 3)

    def observe_arrival(self, incident_id: str, unit: str, actual_s: float) -> Optional[float]:
        """Called by the Evaluator when a unit arrives. Returns the shadow prediction it is compared with."""
        predicted = self.expect.pop((incident_id, unit), None)
        if predicted and predicted > 0:
            raw = predicted / max(self.eta_factor, 1e-6)
            samples = ((self.memory.rule("shadow_eta_samples", []) or []) + [round(actual_s / raw, 3)])[-RCCA["shadow_eta_samples"]:]
            self.memory.set_rule("shadow_eta_samples", samples)
        return predicted

    # ---------- 1. snapshot ----------
    def _zones(self) -> dict[str, dict[str, Any]]:
        """Static part of each power zone: buildings, hospitals, junctions, load and capacity (cached per city)."""
        serial, cached = self._zone_cache
        if serial == self.city.static_serial:
            return cached
        c = self.city
        out: dict[str, dict[str, Any]] = {z: {"buildings": 0, "hospitals": [], "junctions": []} for z in c.power_zones}
        for b in c.buildings.values():
            z = c.zone_for(b.x, b.z)
            if z in out:
                out[z]["buildings"] += 1
        for f in c.facilities.values():
            z = f.zone or c.zone_for(f.x, f.z)
            if f.type == "hospital" and z in out:
                out[z]["hospitals"].append(f.id)
        for j in c.junctions.values():
            z = c.zone_for(j.x, j.z)
            if z in out:
                out[z]["junctions"].append(j.id)
        for z, v in out.items():
            v["load"] = 1 + v["buildings"] + 5 * len(v["hospitals"])
            v["capacity"] = max(v["load"], MODEL["substation_min_units"]) * MODEL["capacity_margin"]
            v["weight"] = round(1 + 3 * len(v["hospitals"]) + len(v["junctions"]) + v["buildings"] / 200, 2)
        self._zone_cache = (c.static_serial, out)
        return out

    def signature(self) -> str:
        """What must not change between the snapshot and committing the plan."""
        p = self.city.telemetry.power
        return json.dumps([self.city.static_serial, sorted(self._closed()),
                           sorted((z.zone, z.powered, z.faulted, z.fed_from) for z in p.zones), sorted(p.backup), sorted(p.isolated)])

    def _closed(self) -> set[int]:
        closed = set(self.city.telemetry.closures)
        for a in self.actions():
            if a.type == "close_road" and a.status in ("executing", "executed"):
                closed.add(int(a.params["road"]))
        return closed

    def _detour(self, road: int, closed: set[int]) -> list[list[int]]:
        """The detour path for each direction the closed road carried traffic in (its flow is split between them)."""
        r = self.city.roads.get(road)
        if not r:
            return []
        g = self.routing._graph(self.routing.closed_roads(closed) | {road})
        out: list[list[int]] = []
        for u, v, allowed in ((r.a, r.b, r.one_way in (0, 1)), (r.b, r.a, r.one_way in (0, -1))):
            if not allowed:
                continue
            try:
                path = nx.shortest_path(g, u, v, weight="cost")
            except (nx.NetworkXNoPath, nx.NodeNotFound):
                continue
            out.append([g[x][y]["road"] for x, y in zip(path, path[1:])])
        return out

    def snapshot(self, incident: dict[str, Any], proposals: list[dict[str, Any]]) -> dict[str, Any]:
        c = self.city
        comps = incident.get("components") or [{"type": incident["type"], "location": incident["location"]}]
        closed = self._closed()
        study: set[int] = set()
        points = [(cp["location"]["x"], cp["location"]["z"]) for cp in comps]
        rad = RCCA["study_radius_m"]
        for r in c.roads.values():
            mx, mz = (r.x1 + r.x2) / 2, (r.z1 + r.z2) / 2
            if any(math.hypot(mx - x, mz - z) <= rad for x, z in points):
                study.add(r.id)
        detours: dict[int, list[int]] = {}
        for p in proposals:
            if p["type"] == "set_route":
                study.update(int(s["road"]) for s in p["params"].get("steps", []))
            elif p["type"] == "close_road":
                road = int(p["params"]["road"])
                detours[road] = self._detour(road, closed)
                study.update(x for path in detours[road] for x in path)
                study.add(road)
        zones_static = self._zones()
        relevant = {cp["location"].get("zone") for cp in comps} | {p["params"].get("from_zone") for p in proposals if p["type"] == "backfeed_zone"}
        relevant.discard(None)
        # Junctions: matched to a road-network node; their approach roads join the study area.
        node_roads: dict[str, list[int]] = {}
        for r in c.roads.values():
            node_roads.setdefault(r.a, []).append(r.id)
            node_roads.setdefault(r.b, []).append(r.id)
        junctions: dict[str, dict[str, Any]] = {}
        for j in c.junctions.values():
            best, dist = None, RCCA["junction_match_m"]
            for n, data in c.graph.nodes(data=True):
                d = math.hypot(data.get("x", 1e9) - j.x, data.get("z", 1e9) - j.z)
                if d <= dist:
                    best, dist = n, d
            if best is None:
                continue
            zone = c.zone_for(j.x, j.z)
            touches = set(node_roads.get(best, []))
            if zone in relevant or touches & study:
                study.update(touches)
                junctions[j.id] = {"node": best, "zone": zone, "roads": sorted(touches)}
        roads: dict[int, dict[str, Any]] = {}
        for rid in sorted(study):
            r = c.roads.get(rid)
            if not r:
                continue
            roads[rid] = {"len": max(r.len, 1.0), "lanes": ROAD_LANES(r.w), "vfree": 12.5 if r.major else 9.0, "a": r.a, "b": r.b,
                          "q0": float(c.road_load(rid)["vehicles"])}
        zones = {}
        for z in c.power_zones:
            live = self.energy.zone_state(z) if self.energy else {"powered": True, "faulted": False, "fed_from": None}
            st = zones_static.get(z, {"buildings": 0, "hospitals": [], "junctions": [], "load": 1, "capacity": 22.0, "weight": 1.0})
            zones[z] = {"powered": bool(live.get("powered")), "faulted": bool(live.get("faulted")), "fed_from": live.get("fed_from"),
                        "load": st["load"], "capacity": st["capacity"], "buildings": st["buildings"]}
        hospitals = {}
        for f in c.facilities.values():
            if f.type != "hospital":
                continue
            access = [rid for rid, r in roads.items()
                      if _point_segment_distance(f.x, f.z, c.roads[rid].x1, c.roads[rid].z1, c.roads[rid].x2, c.roads[rid].z2) <= MODEL["hospital_access_m"]]
            hospitals[f.id] = {"zone": f.zone or c.zone_for(f.x, f.z), "name": f.name, "access_roads": access}
        accident = next((cp for cp in comps if cp["type"] == "road_accident"), None)
        fire = next((cp for cp in comps if cp["type"] == "building_fire"), None)
        units = {}
        for p in proposals:
            if p["type"] == "dispatch_unit":
                u = self.emergency.unit(p["params"]["unit"])
                if u:
                    units[u["id"]] = {"service": u["service"], "road": u["road"], "t": u["t"], "sign": u["sign"]}
        return {
            "version": c.version, "signature": self.signature(), "taken_at": time.time(),
            "roads": roads, "closed": sorted(closed & set(roads)), "detours": detours, "junctions": junctions,
            "zones": zones, "zone_weight": {z: v["weight"] for z, v in zones_static.items()},
            "backup": list(c.telemetry.power.backup), "isolated": list(c.telemetry.power.isolated), "hospitals": hospitals,
            "units": units,
            "incident": {"type": incident["type"], "needed": EmergencyAgent.needs(incident),
                         "blocked_road": accident["location"].get("road_id") if accident else None,
                         "fire_target": fire["location"]["id"] if fire else None,
                         "fire_zone": fire["location"].get("zone") if fire else None},
        }

    # ---------- 2. candidates ----------
    def candidates(self, incident: dict[str, Any], selected: list[dict[str, Any]]) -> list[dict[str, Any]]:
        agents = list(selected)
        out = [{"key": "agents", "label": "Agents' plan", "proposals": agents,
                "idea": "Everything the specialist agents proposed."}]
        v = self._variant(incident, agents)
        if v:
            out.append(v)
        out.append({"key": "minimum", "label": "Safe minimum", "proposals": [p for p in agents if p["type"] in ESSENTIAL],
                    "idea": "Only the essentials: send units, hospital generators and required power cuts.", "fallback": True})
        unique, seen = [], {}
        for cand in out:
            sig = tuple(sorted(_key(p) for p in cand["proposals"]))
            if sig in seen:
                if cand.get("fallback"):
                    seen[sig]["fallback"] = True
                continue
            seen[sig] = cand
            unique.append(cand)
        for i, cand in enumerate(unique[:RCCA["max_candidates"]]):
            cand["id"] = f"P{i + 1}"
        return unique[:RCCA["max_candidates"]]

    def _variant(self, incident: dict[str, Any], agents: list[dict[str, Any]]) -> Optional[dict[str, Any]]:
        bf = next((p for p in agents if p["type"] == "backfeed_zone"), None)
        if bf and self.energy and self.knowledge:
            zone = bf["params"]["zone"]
            usable, _ = self.energy.backfeed_options(self.knowledge.ties(zone))
            other = next((t for t in usable if t["neighbour"] != bf["params"]["from_zone"]), None)
            if other:
                zf = {"info": self.knowledge.zone_info(zone), "critical": self.knowledge.critical_in_zone(zone)}
                alt = self.energy.backfeed_proposal(zone, other, zf)
                return {"key": "other_source", "label": f"Power from area {other['neighbour']} instead",
                        "idea": f"Same plan, but area {zone} gets power from area {other['neighbour']}.",
                        "proposals": [alt if p is bf else p for p in agents]}
        if any(p["type"] == "close_road" for p in agents):
            return {"key": "road_open", "label": "Keep the road open", "idea": "Same plan without closing the road.",
                    "proposals": [p for p in agents if p["type"] != "close_road"]}
        if any(p["type"] == "signal_priority" for p in agents):
            return {"key": "no_holds", "label": "No green-light holds", "idea": "Same plan without holding signals green.",
                    "proposals": [p for p in agents if p["type"] != "signal_priority"]}
        if bf:
            return {"key": "generators_only", "label": "Generators only", "idea": "Same plan without moving power between areas.",
                    "proposals": [p for p in agents if p["type"] != "backfeed_zone"]}
        return None

    # ---------- 3. policy check in each candidate's own context ----------
    def validate(self, incident_id: str, proposals: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        temp = [Action(id=f"SIM-{i}", incident_id=incident_id, agent=p["agent"], type=p["type"], resource=p["resource"],
                       params=p["params"], priority=p.get("priority", 0), utility=p.get("utility", 0.0), status="awaiting_operator")
                for i, p in enumerate(proposals)]
        live = [a for a in self.actions() if not a.id.startswith("SIM-")]
        gate = PolicyGate(self.city, self.routing, self.emergency, self.incident, lambda: live + temp, self.energy, self.knowledge)
        ok, blocked = [], []
        for p, a in zip(proposals, temp):
            checks = gate.check(a)
            if passed(checks):
                ok.append(p)
            else:
                blocked.append({"action": describe(p), "why": "; ".join(f"{c['rule']}: {c['detail']}" for c in checks if not c["ok"])})
        return ok, blocked

    # ---------- 4-5. shadow runs and scoring ----------
    @staticmethod
    def normalise(kpis: dict[str, Any], refs: dict[str, float]) -> dict[str, float]:
        out = {}
        for k, field in KPI_KEYS.items():
            x = kpis.get(field)
            out[k] = min(RCCA["norm_cap"], (x or 0.0) / refs[k])
        return out

    @classmethod
    def loss(cls, kpis: dict[str, Any], weights: dict[str, float], refs: dict[str, float]) -> float:
        n = cls.normalise(kpis, refs)
        return sum(weights[k] * n[k] for k in weights)

    def evaluate(self, snap: dict[str, Any], cands: list[dict[str, Any]], seeds: list[int], deadline: float,
                 weights: Optional[dict[str, float]] = None, risk: Optional[float] = None, model: Optional[dict[str, Any]] = None,
                 eta_factor: float = 1.0) -> dict[str, Any]:
        """Run every candidate with the same seeds. Pure with respect to the live city (reads `snap` only)."""
        weights = weights or RCCA["weights"]
        refs = RCCA["refs"]
        risk = RCCA["risk_aversion"] if risk is None else risk
        results, rollouts, timed_out = [], 0, False
        for cand in cands:
            runs = []
            for s in seeds:
                if time.perf_counter() > deadline:
                    timed_out = True
                    break
                runs.append(rollout(snap, cand["sim"], s, model, eta_factor))
                rollouts += 1
            if timed_out:
                break
            losses = [self.loss(r, weights, refs) for r in runs]
            mean = statistics.fmean(losses)
            spread = statistics.pstdev(losses) if len(losses) > 1 else 0.0
            k = {}
            for field in ("response_s", "response_max_s", "delay_s_per_vehicle", "critical_downtime_s", "hospital_s", "dark_signal_s",
                          "dark_building_s", "cascade", "cost"):
                vals = [r[field] for r in runs if r.get(field) is not None]
                k[field] = round(statistics.fmean(vals), 1) if vals else None
            resp = sorted(r["response_s"] for r in runs if r.get("response_s") is not None)
            k["response_p90_s"] = resp[min(len(resp) - 1, int(0.9 * len(resp)))] if resp else None
            k["trip_chance"] = round(sum(1 for r in runs if r["trips"]) / len(runs), 2)
            k["units_sent"] = runs[0]["units_sent"] if runs else 0
            over = [r["max_overload"] for r in runs if r.get("max_overload") is not None]
            k["max_overload"] = round(max(over), 2) if over else None
            restored = [r["power_restored_s"] for r in runs if r.get("power_restored_s") is not None]
            k["power_restored_s"] = round(statistics.fmean(restored), 1) if restored else None
            arrivals: dict[str, list[float]] = {}
            for r in runs:
                for u, t in r["arrivals"].items():
                    arrivals.setdefault(u, []).append(t)
            k["arrivals"] = {u: round(statistics.fmean(v), 1) for u, v in arrivals.items()}
            worst_hospital = statistics.fmean([max(r["hospital_downtime_s"].values(), default=0.0) for r in runs])
            parts = {}
            for r in runs:
                for part in r["cascade_parts"]:
                    key = (part["kind"], part.get("zone") or part.get("facility"))
                    parts.setdefault(key, {**part, "runs": 0})["runs"] += 1
            reasons = []
            if worst_hospital > RCCA["hospital_hard_s"]:
                reasons.append(f"a hospital would be without power for about {worst_hospital:.0f} s (limit {RCCA['hospital_hard_s']:.0f} s)")
            results.append({"id": cand["id"], "kpis": k, "loss": round(mean + risk * spread, 4), "loss_mean": round(mean, 4),
                            "loss_spread": round(spread, 4), "normalised": {key: round(v, 3) for key, v in self.normalise(k, refs).items()},
                            "admissible": not reasons, "reasons": reasons, "worst_hospital_s": round(worst_hospital, 1),
                            "risks": sorted(parts.values(), key=lambda p: -p["score"])[:4], "runs": len(runs)})
        return {"results": results, "rollouts": rollouts, "timed_out": timed_out}

    # ---------- the whole check ----------
    async def check(self, incident: dict[str, Any], plan: dict[str, Any]) -> dict[str, Any]:
        iid = incident["id"]
        selected = plan.get("selected", [])
        if self.mode != "rcca" or not selected:
            return plan
        await self.runtime.status("coordinator", "processing", "Testing plans in a copy of the city", incident_id=iid)
        started = time.perf_counter()
        record: dict[str, Any] = {}
        for attempt in (1, 2):
            cands = self.candidates(incident, selected)
            for cand in cands:
                cand["sim"], cand["blocked"] = self.validate(iid, cand["proposals"])
            await self.runtime.tool("coordinator", "rcca.candidates", {"proposals": len(selected)},
                                    lambda: [{"id": c["id"], "label": c["label"], "actions": [describe(p) for p in c["proposals"]],
                                              "blocked": len(c["blocked"])} for c in cands], iid)
            union = list({_key(p): p for c in cands for p in c["proposals"]}.values())
            snap = self.snapshot(incident, union)
            seeds = [stable_seed(iid, snap["version"], k) for k in range(RCCA["seeds"])]
            deadline = time.perf_counter() + RCCA["budget_s"]
            factor = self.eta_factor
            outcome: dict[str, Any] = {}

            async def job() -> dict[str, Any]:
                outcome.update(await asyncio.to_thread(self.evaluate, snap, cands, seeds, deadline, None, None, None, factor))
                return {"rollouts": outcome["rollouts"], "timed_out": outcome["timed_out"],
                        "plans": [{"id": r["id"], "loss": r["loss"], "admissible": r["admissible"]} for r in outcome["results"]]}

            await self.runtime.tool("coordinator", "shadow.rollout", {"plans": len(cands), "seeds": len(seeds), "horizon_s": MODEL["horizon_s"],
                                                                      "roads": len(snap["roads"]), "snapshot_version": snap["version"]},
                                    job, iid)
            record = self._decide(incident, cands, outcome, snap, seeds, factor)
            if self.signature() == snap["signature"] or attempt == 2:
                record["state_changed"] = self.signature() != snap["signature"]
                break
            await self.runtime.message("coordinator", "coordinator", "notice",
                                       "The city changed while the plans were being tested; testing again with the new state.", iid)
        record["elapsed_ms"] = round((time.perf_counter() - started) * 1000, 1)
        chosen = next(c for c in record["_cands"] if c["id"] == record["chosen"])
        cands = record.pop("_cands")
        self.records[iid] = record
        for u, t in (next(p for p in record["plans"] if p["id"] == record["chosen"]).get("kpis") or {}).get("arrivals", {}).items():
            self.expect[(iid, u)] = t
        await self.runtime.bus.publish("plan.compared", record, iid)
        await self.runtime.message("coordinator", "operator", "report", record["why"], iid,
                                   {"chosen": record["chosen"], "plans": [{"id": p["id"], "label": p["label"], "loss": p.get("loss")} for p in record["plans"]],
                                    "fallback": record["fallback"], "needs_review": record["needs_review"]})
        self.memory.episode(f"rcca:{iid}", {"incident": iid, "type": incident["type"], "chosen": record["chosen"],
                                            "label": record["chosen_label"], "predicted": record["predicted"],
                                            "plans": [{"id": p["id"], "label": p["label"], "loss": p.get("loss"), "admissible": p.get("admissible")}
                                                      for p in record["plans"]]})
        # The chosen plan's actions go on to the policy gate and the operator; everything else is recorded as not chosen.
        keep = {_key(p) for p in chosen["proposals"]}
        dropped = [{**p, "rejected_because": f"plan check chose {chosen['label']}"} for c in cands for p in c["proposals"]
                   if _key(p) not in keep]
        dropped = list({_key(p): p for p in dropped}.values())
        return {**plan, "selected": chosen["proposals"], "rejected": plan.get("rejected", []) + dropped, "rcca": record}

    def _decide(self, incident: dict[str, Any], cands: list[dict[str, Any]], outcome: dict[str, Any], snap: dict[str, Any],
                seeds: list[int], factor: float) -> dict[str, Any]:
        results = {r["id"]: r for r in outcome["results"]}
        plans = []
        for c in cands:
            r = results.get(c["id"])
            plans.append({"id": c["id"], "key": c["key"], "label": c["label"], "idea": c["idea"], "fallback": bool(c.get("fallback")),
                          "actions": [{"type": p["type"], "text": describe(p)} for p in c["proposals"]],
                          "blocked": c["blocked"], "tested": r is not None,
                          **({k: r[k] for k in ("kpis", "loss", "loss_mean", "loss_spread", "normalised", "admissible", "reasons",
                                                "worst_hospital_s", "risks", "runs")} if r else {"admissible": False,
                                                                                                "reasons": ["not tested: the time budget ran out"]})})
        ok = [p for p in plans if p["tested"] and p["admissible"]]
        fallback = next((p for p in plans if p["fallback"]), plans[-1])
        kept = False
        if ok and not outcome["timed_out"]:
            best = min(ok, key=lambda p: (p["loss"], len(p["actions"]), p["id"]))
            agents = next((p for p in ok if p["key"] == "agents"), None)
            if agents and best is not agents:
                gain = agents["loss"] - best["loss"]
                if gain < max(RCCA["min_gain"], RCCA["min_gain_pct"] * agents["loss"]):
                    best, kept = agents, True
            used_fallback, review = False, False
        else:
            best, used_fallback, review = fallback, True, True
        why = self._why(best, plans, used_fallback, outcome["timed_out"], kept)
        k = best.get("kpis") or {}
        return {
            "incident_id": incident["id"], "mode": self.mode, "algorithm": "RCCA", "simulator": "built-in shadow model",
            "snapshot": {"version": snap["version"], "taken_at": snap["taken_at"], "roads": len(snap["roads"]),
                         "junctions": len(snap["junctions"])},
            "seeds": seeds, "horizon_s": MODEL["horizon_s"], "weights": RCCA["weights"], "refs": RCCA["refs"],
            "risk_aversion": RCCA["risk_aversion"], "eta_factor": factor, "rollouts": outcome["rollouts"], "timed_out": outcome["timed_out"],
            "plans": plans, "chosen": best["id"], "chosen_label": best["label"], "fallback": used_fallback, "needs_review": review,
            "kept_agents_plan": kept,
            "predicted": {"response_s": k.get("response_s"), "arrivals": k.get("arrivals", {}), "hospital_s": k.get("hospital_s"),
                          "critical_downtime_s": k.get("critical_downtime_s"), "power_restored_s": k.get("power_restored_s"),
                          "delay_s_per_vehicle": k.get("delay_s_per_vehicle"), "cascade": k.get("cascade")},
            "why": why, "_cands": cands,
        }

    @staticmethod
    def _why(best: dict[str, Any], plans: list[dict[str, Any]], fallback: bool, timed_out: bool, kept: bool = False) -> str:
        n = len(plans)
        k = best.get("kpis") or {}
        head = f"Tested {n} plan{'s' if n != 1 else ''} in a copy of the city ({best.get('runs', 0)} runs each). "
        if fallback:
            head += ("Time ran out, so " if timed_out else "No plan was safe enough, so ") + f"the safe minimum was chosen. Please check it carefully."
            return head
        bits = []
        if k.get("response_s") is not None and k.get("units_sent"):
            bits.append(f"help arrives in about {k['response_s']:.0f} s")
        elif k.get("response_s") is not None:
            bits.append("no unit could be sent")
        if k.get("hospital_s"):
            bits.append(f"hospital without power about {k['hospital_s']:.0f} s")
        if k.get("power_restored_s") is not None:
            bits.append(f"power back in about {k['power_restored_s']:.0f} s")
        bits.append("low risk elsewhere" if (k.get("cascade") or 0) < 0.5 else f"risk elsewhere {k['cascade']:.1f}")
        text = head + f"Chose \"{best['label']}\": " + ", ".join(bits) + "."
        if kept:
            return text + " The other plans were not clearly better (less than 2% difference), so the agents' plan stays."
        for p in plans:
            if p["id"] == best["id"]:
                continue
            if not p["tested"] or not p["admissible"]:
                text += f" \"{p['label']}\" was not allowed: {p['reasons'][0]}."
                continue
            diff = {key: p["normalised"][key] - best["normalised"][key] for key in p["normalised"]}
            worse = max(diff, key=lambda key: diff[key] * RCCA["weights"][key])
            if diff[worse] > 0.01:
                text += f" \"{p['label']}\" scored worse: {KPI_WORDS[worse]}."
            else:
                text += f" \"{p['label']}\" was close but not better."
        return text
