"""Benchmark runner (Phase D, proposal section 16): four controllers on matched scenarios, plus two ablations.

    python -m app.bench --seeds 5          (from the backend folder; writes data/bench/latest.json and latest.md)

Controllers (all use the real agents, policy gate and knowledge graph of this backend):
  A  fixed rules        nearest unit by straight-line distance, always close an accident road, no green holds,
                        back-feed from the nearest neighbour without checking it, cut power to a burning building
                        without checking for a hospital generator.
  B  independent        the same specialist agents without the Coordinator's shared information: the Traffic Agent
                        never sees the routes, so there is no green wave.
  C  adaptive MAS       the Coordinator's plan (Phase C behaviour, plan check off).
  D  RCCA               C + candidate plans tested in the shadow simulator and chosen by the risk-aware loss.
  D_no_cascade          ablation: D without the cascade term (w4 = 0).
  D_single_run          ablation: D with one shadow run per plan and no risk aversion.

Protocol: one synthetic test city (7 x 7 grid, four power zones of different size, two hospitals, eight signal
junctions); five scenarios x three traffic loads x N seeds. For every instance all controllers start from the same
live state. Each controller's actions go through the real policy gate (blocked actions are counted as attempted
safety violations and are not executed). The outcome is then measured in "truth" runs of the shadow simulator with
seeds the planner never saw and model parameters perturbed by up to +/-15 % (load, substation capacity, speeds,
switching times), so D is not graded by exactly the model it planned with.

Honest limits: truth runs still use the same simplified model family, not SUMO and not real-world data. Results are
evidence about this model only. Negative results are reported as they are.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import math
import random
import statistics
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Optional

from .models import CityStatic, Incident, IncidentRequest, Target, Telemetry
from .rcca import RCCA, RccaPlanner, describe
from .shadow import MODEL, rollout, stable_seed

CONTROLLERS = ("A_fixed_rules", "B_independent", "C_adaptive", "D_rcca", "D_no_cascade", "D_single_run")
LABELS = {"A_fixed_rules": "A - fixed rules", "B_independent": "B - independent agents", "C_adaptive": "C - adaptive agents",
          "D_rcca": "D - RCCA (plan check)", "D_no_cascade": "D without cascade term", "D_single_run": "D with one run per plan"}
SCENARIOS = ("road_accident", "building_fire", "outage_small_zone", "outage_large_zone", "compound")
LOADS = {"low": 0.6, "medium": 2.0, "high": 4.5}   # mean vehicles per road (main roads twice as busy)
KPIS = ("response_s", "delay_s_per_vehicle", "critical_downtime_s", "hospital_s", "cascade", "trips", "loss")
PERTURB = {"load_factor": 0.15, "capacity_margin": 0.10, "unit_speed_factor": 0.15, "generator_start_s": 0.15,
           "backfeed_switch_s": 0.15, "relax_s": 0.15}
SPACING, N = 150.0, 7


# ---------- the test city ----------
def bench_city() -> dict[str, Any]:
    rng = random.Random(20261210)
    roads, rid = [], 0
    for i in range(N):
        for j in range(N - 1):
            roads.append({"id": rid, "x1": j * SPACING, "z1": i * SPACING, "x2": (j + 1) * SPACING, "z2": i * SPACING, "w": 16 if i == 3 else 10,
                          "len": SPACING, "major": i == 3, "one_way": 0, "a": f"{j},{i}", "b": f"{j + 1},{i}"}); rid += 1
            roads.append({"id": rid, "x1": i * SPACING, "z1": j * SPACING, "x2": i * SPACING, "z2": (j + 1) * SPACING, "w": 16 if i == 3 else 10,
                          "len": SPACING, "major": i == 3, "one_way": 0, "a": f"{i},{j}", "b": f"{i},{j + 1}"}); rid += 1
    junctions = [{"id": f"J-{k + 1:02d}", "x": x * SPACING, "z": z * SPACING, "phase": "NS", "mode": "auto"}
                 for k, (x, z) in enumerate([(2, 2), (4, 2), (2, 4), (4, 4), (3, 3), (3, 1), (3, 5), (1, 3)])]
    half = (N - 1) * SPACING / 2
    subs = {"P-01": (half / 2, half / 2), "P-02": (half * 1.5, half / 2), "P-03": (half / 2, half * 1.5), "P-04": (half * 1.5, half * 1.5)}
    sizes = {"P-01": 120, "P-02": 40, "P-03": 70, "P-04": 25}
    facilities = [{"id": f"PS-0{k + 1}", "type": "power", "name": f"Substation {k + 1}", "zone": z, "x": x + 20, "z": y + 20}
                  for k, (z, (x, y)) in enumerate(subs.items())]
    facilities += [{"id": "H-01", "type": "hospital", "name": "North Hospital", "zone": "P-01", "x": 230, "z": 160},
                   {"id": "H-02", "type": "hospital", "name": "East Hospital", "zone": "P-04", "x": 610, "z": 620},
                   {"id": "F-01", "type": "fire", "name": "Fire Station", "zone": "P-02", "x": 520, "z": 70}]
    zones = [{"id": z, "substation": f"PS-0{k + 1}", "powered": True,
              "supplies": [f["id"] for f in facilities if f.get("zone") == z and f["type"] == "hospital"]} for k, z in enumerate(subs)]
    buildings = []
    for z, (cx, cz) in subs.items():
        for k in range(sizes[z]):
            x = cx + rng.uniform(-half / 2 + 12, half / 2 - 12)
            y = cz + rng.uniform(-half / 2 + 12, half / 2 - 12)
            buildings.append({"id": f"B-{z[-1]}{k:03d}", "x": round(x, 1), "z": round(y, 1), "w": 14, "d": 14, "h": 12, "type": "house"})
    return {"source": "bench", "roads": roads, "junctions": junctions, "facilities": facilities, "power_zones": zones, "buildings": buildings}


UNITS = [("AMB-1", "hospital", 4), ("AMB-2", "hospital", 61), ("FIRE-1", "fire", 9), ("FIRE-2", "fire", 70),
         ("POL-1", "police", 30), ("POL-2", "police", 55)]


def bench_telemetry(city: dict[str, Any], load: float, seed: int, dark: tuple[str, ...] = ()) -> dict[str, Any]:
    rng = random.Random(seed)
    vehicles = []
    for r in city["roads"]:
        mean = load * (2 if r["major"] else 1)
        n = _poisson(rng, mean)
        for k in range(n):
            t = rng.random()
            vehicles.append({"id": f"V-{r['id']}-{k}", "kind": "car", "road": r["id"], "t": t, "sign": rng.choice((1, -1)),
                             "x": r["x1"] + (r["x2"] - r["x1"]) * t, "z": r["z1"] + (r["z2"] - r["z1"]) * t,
                             "speed": 0.2 if n > 5 and rng.random() < 0.5 else 8.0, "ambient": True})
    roads = {r["id"]: r for r in city["roads"]}
    for uid, service, road in UNITS:
        r = roads[road]
        vehicles.append({"id": uid, "kind": service, "service": service, "road": road, "t": 0.5, "sign": 1,
                         "x": (r["x1"] + r["x2"]) / 2, "z": (r["z1"] + r["z2"]) / 2, "speed": 6.0})
    zones = [{"zone": z["id"], "powered": z["id"] not in dark, "faulted": z["id"] in dark, "fed_from": None} for z in city["power_zones"]]
    return {"sim_time": 1, "vehicles": vehicles, "signals": [{"id": j["id"], "phase": "NS"} for j in city["junctions"]],
            "closures": [], "power": {"zones": zones, "backup": [], "isolated": []}}


def _poisson(rng: random.Random, mean: float) -> int:
    limit, k, p = math.exp(-mean), 0, 1.0
    while True:
        p *= rng.random()
        if p <= limit:
            return k
        k += 1


def scenario_request(kind: str, city: dict[str, Any]) -> tuple[IncidentRequest, tuple[str, ...]]:
    """The incident and the zones that are dark in the live state when it is reported."""
    if kind == "road_accident":     # a main road near the centre
        road = next(r for r in city["roads"] if r["major"] and r["a"] == "2,3")
        return IncidentRequest(type="road_accident", severity=3, target=Target(kind="road", id=str(road["id"]))), ()
    if kind == "building_fire":
        b = min(city["buildings"], key=lambda b: math.hypot(b["x"] - 330, b["z"] - 330))
        return IncidentRequest(type="building_fire", severity=4, target=Target(kind="building", id=b["id"])), ()
    if kind == "outage_small_zone":
        return IncidentRequest(type="power_outage", severity=3, target=Target(kind="power_zone", id="P-04")), ("P-04",)
    if kind == "outage_large_zone":
        return IncidentRequest(type="power_outage", severity=3, target=Target(kind="power_zone", id="P-01")), ("P-01",)
    b = min(city["buildings"], key=lambda b: math.hypot(b["x"] - 200, b["z"] - 640))
    return IncidentRequest(type="compound", severity=4, target=Target(kind="building", id=b["id"])), ("P-03",)


def truth_model(rng: random.Random) -> dict[str, Any]:
    out = {}
    for k, pct in PERTURB.items():
        v = MODEL[k]
        f = 1 + rng.uniform(-pct, pct)
        out[k] = (v[0] * f, v[1]) if isinstance(v, tuple) else v * f
    return out


# ---------- controllers ----------
def fixed_rules(svc, incident: dict[str, Any]) -> list[dict[str, Any]]:
    """Controller A: pre-set heuristics, no coordination, no checks of its own."""
    from .agents.emergency import PRIORITY, UNIT_LABEL, EmergencyAgent
    from .agents.routing import NoRoute
    out: list[dict[str, Any]] = []
    em, routing, city = svc.emergency, svc.routing, svc.state
    dest = em.destination(incident)
    for service in EmergencyAgent.needs(incident):
        free = [u for u in em.units() if u["service"] == service and not u["assigned_to"]]
        if not free or not dest:
            continue
        u = min(free, key=lambda u: math.hypot(u["x"] - incident["location"]["x"], u["z"] - incident["location"]["z"]))
        try:
            route = routing.plan(u["road"], u["sign"], u["t"], dest["road"], dest["s"], dest["signs"])
        except NoRoute:
            continue
        out.append({"agent": "emergency", "type": "dispatch_unit", "resource": f"unit:{u['id']}", "priority": PRIORITY[service],
                    "params": {"unit": u["id"], "service": service, "label": UNIT_LABEL[service], "eta_s": route["eta_s"],
                               "length_m": route["length_m"], "destination": dest}})
        out.append({"agent": "routing", "type": "set_route", "resource": f"route:{u['id']}", "priority": 5,
                    "params": {"unit": u["id"], "steps": route["steps"], "nodes": route["nodes"], "dest": route["dest"], "eta_s": route["eta_s"],
                               "eta_raw_s": route["eta_raw_s"], "length_m": route["length_m"], "alternatives": []}})
    for comp in incident.get("components") or [{"type": incident["type"], "location": incident["location"]}]:
        loc = comp["location"]
        if comp["type"] == "road_accident" and loc.get("road_id") is not None:
            detour = routing.detour_exists(loc["road_id"])
            out.append({"agent": "traffic", "type": "close_road", "resource": f"road:{loc['road_id']}", "priority": 3,
                        "params": {"road": loc["road_id"], "reason": "fixed rule", "detour": detour}})
        if comp["type"] == "power_outage" and loc.get("zone"):
            zone = loc["zone"]
            for c in svc.knowledge.critical_in_zone(zone):
                if c["kind"] == "Hospital":
                    out.append({"agent": "energy", "type": "backup_power", "resource": f"generator:{c['facility']}", "priority": 5,
                                "params": {"facility": c["facility"], "name": c["name"], "zone": zone, "reason": "outage"}})
            ties = svc.knowledge.ties(zone)
            if ties:
                zf = {"info": svc.knowledge.zone_info(zone), "critical": svc.knowledge.critical_in_zone(zone)}
                out.append(svc.energy.backfeed_proposal(zone, ties[0], zf))
        if comp["type"] == "building_fire":
            b = city.buildings.get(loc["id"])
            out.append({"agent": "energy", "type": "isolate_power", "resource": f"supply:{loc['id']}", "priority": 5,
                        "params": {"target": loc["id"], "name": loc["name"], "zone": loc.get("zone"), "x": loc["x"], "z": loc["z"],
                                   "hospital": loc.get("facility_type") == "hospital", "w": b.w if b else None, "d": b.d if b else None}})
    seen, unique = set(), []
    for p in out:
        if p["resource"] not in seen:
            seen.add(p["resource"])
            unique.append(p)
    return unique


async def _plan(svc, incident: dict[str, Any], plan: dict[str, Any], weights=None, seeds=None, risk=None) -> tuple[list, float]:
    saved = {k: RCCA[k] for k in ("weights", "seeds", "risk_aversion")}
    try:
        if weights is not None:
            RCCA["weights"] = weights
        if seeds is not None:
            RCCA["seeds"] = seeds
        if risk is not None:
            RCCA["risk_aversion"] = risk
        svc.planner.mode = "rcca"
        t0 = time.perf_counter()
        new = await svc.planner.check(incident, plan)
        return new["selected"], (time.perf_counter() - t0) * 1000
    finally:
        RCCA.update(saved)
        svc.planner.mode = "off"


async def run_instance(svc, city: dict[str, Any], kind: str, load_name: str, seed: int, n: int, eval_seeds: int) -> list[dict[str, Any]]:
    req, dark = scenario_request(kind, city)
    svc.incidents.incidents.clear()
    svc.executor.actions.clear()
    svc.emergency.assignments.clear()
    svc.state.ingest(Telemetry.model_validate(bench_telemetry(city, LOADS[load_name], stable_seed("traffic", kind, load_name, seed), dark)))
    loc = svc.state.resolve(req.target)
    inc = Incident(id=f"INC-B{n:04d}", type=req.type, location=loc, components=svc.incidents._components(req, loc),
                   severity=req.severity, state_version=svc.state.version, status="coordinating")
    svc.incidents.incidents[inc.id] = inc
    incident = inc.model_dump()

    svc.planner.mode = "off"
    t0 = time.perf_counter()
    result = await svc.coordinator.run(incident, {"telemetry_supports": None, "reasons": [], "duplicate_of": None})
    c_ms = (time.perf_counter() - t0) * 1000
    plan = result.get("plan") or {"selected": []}
    proposals = result.get("proposals", [])
    plans: dict[str, tuple[list, float]] = {
        "A_fixed_rules": (fixed_rules(svc, incident), 0.0),
        "B_independent": ([p for p in proposals if not (p["type"] == "signal_priority" and p["params"].get("unit"))], c_ms),
        "C_adaptive": (plan["selected"], c_ms),
    }
    d_sel, d_ms = await _plan(svc, incident, plan)
    plans["D_rcca"] = (d_sel, c_ms + d_ms)
    record = svc.planner.records.get(inc.id)
    nc_sel, nc_ms = await _plan(svc, incident, plan, weights={**RCCA["weights"], "cascade": 0.0})
    plans["D_no_cascade"] = (nc_sel, c_ms + nc_ms)
    sr_sel, sr_ms = await _plan(svc, incident, plan, seeds=1, risk=0.0)
    plans["D_single_run"] = (sr_sel, c_ms + sr_ms)

    checked = {}
    for name, (props, _) in plans.items():
        checked[name] = svc.planner.validate(inc.id, props)
    union = list({json.dumps([p["type"], p["resource"], p["params"]], sort_keys=True, default=str): p
                  for ok, _ in checked.values() for p in ok}.values())
    snap = svc.planner.snapshot(incident, union)
    rng = random.Random(stable_seed("truth", kind, load_name, seed))
    models = [truth_model(rng) for _ in range(eval_seeds)]
    seeds = [stable_seed("eval", kind, load_name, seed, k) for k in range(eval_seeds)]
    rows = []
    for name, (props, ms) in plans.items():
        ok, blocked = checked[name]
        runs = [rollout(snap, ok, s, mdl) for s, mdl in zip(seeds, models)]
        row = {"controller": name, "scenario": kind, "load": load_name, "seed": seed, "planning_ms": round(ms, 1),
               "actions": len(ok), "attempted_invalid": len(blocked), "executed_invalid": 0,
               "action_list": [describe(p) for p in ok], "blocked": [b["action"] for b in blocked]}
        for k in ("response_s", "delay_s_per_vehicle", "critical_downtime_s", "hospital_s", "cascade"):
            vals = [r[k] for r in runs if r.get(k) is not None]
            row[k] = round(statistics.fmean(vals), 2) if vals else None
        row["trips"] = round(statistics.fmean([1.0 if r["trips"] else 0.0 for r in runs]), 2)
        row["loss"] = round(statistics.fmean([RccaPlanner.loss(r, RCCA["weights"], RCCA["refs"]) for r in runs]), 4)
        if name == "D_rcca" and record:
            pred = next((p for p in record["plans"] if p["id"] == record["chosen"]), {}).get("kpis") or {}
            row["chosen_plan"] = record["chosen_label"]
            row["prediction_error"] = {k: round(abs((pred.get(k) or 0) - (row.get(k) or 0)), 2)
                                       for k in ("response_s", "critical_downtime_s", "delay_s_per_vehicle") if pred.get(k) is not None and row.get(k) is not None}
        rows.append(row)
    return rows


def _stats(vals: list[float]) -> dict[str, Any]:
    if not vals:
        return {"n": 0}
    sd = statistics.stdev(vals) if len(vals) > 1 else 0.0
    return {"n": len(vals), "mean": round(statistics.fmean(vals), 3), "median": round(statistics.median(vals), 3), "sd": round(sd, 3),
            "ci95": round(1.96 * sd / math.sqrt(len(vals)), 3)}


def aggregate(rows: list[dict[str, Any]]) -> dict[str, Any]:
    by = {c: [r for r in rows if r["controller"] == c] for c in CONTROLLERS}
    summary = {c: {k: _stats([r[k] for r in rs if r.get(k) is not None]) for k in KPIS + ("planning_ms", "attempted_invalid", "executed_invalid")}
               for c, rs in by.items()}
    paired: dict[str, Any] = {}
    for other in ("C_adaptive", "A_fixed_rules", "B_independent"):
        key = f"D_rcca_vs_{other}"
        paired[key] = {}
        index = {(r["scenario"], r["load"], r["seed"]): r for r in by[other]}
        for k in KPIS:
            diffs, wins, ties, losses = [], 0, 0, 0
            for r in by["D_rcca"]:
                o = index.get((r["scenario"], r["load"], r["seed"]))
                if not o or r.get(k) is None or o.get(k) is None:
                    continue
                d = r[k] - o[k]
                diffs.append(d)
                tol = 0.01 * max(abs(o[k]), 1e-9) + 1e-9
                wins, ties, losses = wins + (d < -tol), ties + (abs(d) <= tol), losses + (d > tol)
            paired[key][k] = {**_stats(diffs), "d_better": wins, "same": ties, "d_worse": losses}
    per_scenario = {}
    for s in SCENARIOS:
        per_scenario[s] = {c: _stats([r["loss"] for r in by[c] if r["scenario"] == s]) for c in CONTROLLERS}
    chosen: dict[str, int] = {}
    for r in by["D_rcca"]:
        chosen[r.get("chosen_plan", "-")] = chosen.get(r.get("chosen_plan", "-"), 0) + 1
    errors = [r["prediction_error"] for r in by["D_rcca"] if r.get("prediction_error")]
    pred = {k: _stats([e[k] for e in errors if k in e]) for k in ("response_s", "critical_downtime_s", "delay_s_per_vehicle")}
    return {"summary": summary, "paired": paired, "per_scenario": per_scenario, "rcca_choices": chosen, "prediction_error": pred}


def markdown(report: dict[str, Any]) -> str:
    agg = report["results"]
    lines = [f"# UrbanMind-X benchmark ({report['finished']})", "",
             f"{report['instances']} matched instances: {len(SCENARIOS)} scenarios x {len(LOADS)} traffic loads x {report['seeds']} seeds; "
             f"{report['eval_seeds']} truth runs each with perturbed model parameters. Lower is better for every column.", "",
             "| Controller | Loss | Response (s) | Delay (s/veh) | Downtime (w. s) | Hospital (s) | Cascade | Trip chance | Blocked actions | Planning (ms) |",
             "|---|---|---|---|---|---|---|---|---|---|"]
    for c in CONTROLLERS:
        s = agg["summary"][c]
        f = lambda k: (f"{s[k]['mean']:.2f} ± {s[k]['ci95']:.2f}" if s[k].get("n") else "-")  # noqa: E731
        lines.append(f"| {LABELS[c]} | {f('loss')} | {f('response_s')} | {f('delay_s_per_vehicle')} | {f('critical_downtime_s')} | "
                     f"{f('hospital_s')} | {f('cascade')} | {f('trips')} | {f('attempted_invalid')} | {f('planning_ms')} |")
    lines += ["", "## D vs C (primary comparison, paired)", "", "| KPI | Mean difference (D - C) | 95% CI | D better | Same | D worse |", "|---|---|---|---|---|---|"]
    for k, v in agg["paired"]["D_rcca_vs_C_adaptive"].items():
        if v.get("n"):
            lines.append(f"| {k} | {v['mean']:+.3f} | ± {v['ci95']:.3f} | {v['d_better']} | {v['same']} | {v['d_worse']} |")
    lines += ["", "## Loss per scenario (mean)", "", "| Scenario | " + " | ".join(LABELS[c] for c in CONTROLLERS) + " |",
              "|---|" + "---|" * len(CONTROLLERS)]
    for s, row in agg["per_scenario"].items():
        lines.append(f"| {s} | " + " | ".join(f"{row[c]['mean']:.3f}" if row[c].get("n") else "-" for c in CONTROLLERS) + " |")
    lines += ["", "## What RCCA chose", ""] + [f"- {k}: {v}" for k, v in sorted(agg["rcca_choices"].items())]
    pe = agg["prediction_error"]
    lines += ["", "## Prediction error of the chosen plan (|predicted - truth|)", ""] + [
        f"- {k}: mean {v['mean']:.2f}, median {v['median']:.2f} (n={v['n']})" for k, v in pe.items() if v.get("n")]
    lines += ["", "## Limits", "", "- Truth runs use the same simplified shadow model family (with perturbed parameters and unseen seeds), "
              "not SUMO and not real-world data. These results are evidence about this model only.",
              "- One synthetic 7 x 7 test city. Weights, references and limits are fixed in app/rcca.py; the cost reference "
              "was tuned once during development (after a first run on this city), so this city is not a strictly untouched test set.",
              "- Blocked actions are attempts that the policy gate stopped; no blocked action is ever executed."]
    return "\n".join(lines) + "\n"


async def run_benchmark(seeds: int = 5, eval_seeds: int = 5, progress=None) -> dict[str, Any]:
    from .config import Settings
    from .main import Services
    started = time.time()
    with tempfile.TemporaryDirectory() as tmp:
        svc = Services(Settings(database_path=Path(tmp) / "bench.db", planner_mode="off"))
        city = bench_city()
        svc.state.load_static(CityStatic.model_validate(city))
        svc.knowledge.build()
        rows, n, total = [], 0, len(SCENARIOS) * len(LOADS) * seeds
        for kind in SCENARIOS:
            for load_name in LOADS:
                for seed in range(seeds):
                    n += 1
                    rows += await run_instance(svc, city, kind, load_name, seed, n, eval_seeds)
                    if progress:
                        progress(n, total)
        await svc.incidents.drain()
        svc.db.close()
    report = {"finished": time.strftime("%Y-%m-%d %H:%M:%S"), "duration_s": round(time.time() - started, 1), "seeds": seeds,
              "eval_seeds": eval_seeds, "instances": n, "controllers": {c: LABELS[c] for c in CONTROLLERS}, "scenarios": SCENARIOS,
              "loads": LOADS, "weights": RCCA["weights"], "refs": RCCA["refs"], "perturbation": PERTURB, "rows": rows}
    report["results"] = aggregate(rows)
    return report


def save(report: dict[str, Any], folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "latest.json").write_text(json.dumps(report, indent=1, default=str), encoding="utf-8")
    (folder / "latest.md").write_text(markdown(report), encoding="utf-8")


class BenchmarkJobs:
    """Runs one benchmark at a time in a background thread (its own event loop and its own temporary database)."""

    def __init__(self, folder: Path):
        self.folder = folder
        self._thread: Optional[threading.Thread] = None
        self._state: dict[str, Any] = {"running": False}

    def status(self) -> dict[str, Any]:
        out = dict(self._state)
        rep = self.latest()
        if rep:
            out["latest"] = {"finished": rep["finished"], "instances": rep["instances"], "duration_s": rep["duration_s"],
                             "summary": {c: {k: rep["results"]["summary"][c][k] for k in ("loss", "response_s", "critical_downtime_s",
                                                                                            "cascade", "delay_s_per_vehicle", "attempted_invalid")}
                                         for c in ("A_fixed_rules", "B_independent", "C_adaptive", "D_rcca")},
                             "paired": rep["results"]["paired"]["D_rcca_vs_C_adaptive"], "choices": rep["results"]["rcca_choices"]}
        return out

    def latest(self) -> Optional[dict[str, Any]]:
        p = self.folder / "latest.json"
        if not p.exists():
            return None
        try:
            return json.loads(p.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None

    def start(self, seeds: int, bus=None) -> bool:
        if self._thread and self._thread.is_alive():
            return False
        loop = asyncio.get_running_loop() if bus else None

        def tell(done: int, total: int, error: Optional[str] = None) -> None:
            self._state.update(running=error is None and done < total, done=done, total=total, error=error)
            if bus and loop:
                asyncio.run_coroutine_threadsafe(bus.publish("benchmark.status", self.status(), persist=False), loop)

        def work() -> None:
            try:
                report = asyncio.run(run_benchmark(seeds, progress=lambda d, t: tell(d, t)))
                save(report, self.folder)
                tell(report["instances"], report["instances"])
            except Exception as exc:  # reported, never hidden
                tell(0, 1, f"{type(exc).__name__}: {exc}")

        self._state = {"running": True, "done": 0, "total": len(SCENARIOS) * len(LOADS) * seeds, "seeds": seeds, "error": None}
        self._thread = threading.Thread(target=work, name="benchmark", daemon=True)
        self._thread.start()
        return True


def main() -> None:
    ap = argparse.ArgumentParser(description="UrbanMind-X Phase D benchmark (controllers A-D, ablations)")
    ap.add_argument("--seeds", type=int, default=5)
    ap.add_argument("--eval-seeds", type=int, default=5)
    ap.add_argument("--out", type=Path, default=Path(__file__).resolve().parent.parent / "data" / "bench")
    args = ap.parse_args()
    report = asyncio.run(run_benchmark(args.seeds, args.eval_seeds, progress=lambda d, t: print(f"\r{d}/{t} instances", end="", flush=True)))
    print()
    save(report, args.out)
    print(markdown(report))
    print(f"Saved {args.out / 'latest.json'} and {args.out / 'latest.md'}")


if __name__ == "__main__":
    main()
