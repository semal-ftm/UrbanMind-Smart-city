"""Built-in shadow simulator (Phase D): try a candidate plan on a frozen copy of the city before anything is done.

The live simulation (the browser) is never touched. A shadow run starts from a *snapshot* (plain data frozen by the
RCCA planner at time t), applies only the candidate's actions inside its own copy of that data, and runs a short,
fixed horizon. The same seeds are used for every candidate, so differences between plans come from the plans and
not from luck. Nothing in this module writes outside the dictionaries it creates.

The model is deliberately simple (mesoscopic: whole roads, not single cars) and fast enough to run several plans
with several seeds in well under a second:

Traffic   each road holds q vehicles and moves toward a target count (its live count, with per-seed demand noise).
          Speed falls linearly with density (Greenshields). An accident blocks one lane, so the road slows and its
          queue grows; closing it drains it and sends its flow over the detour roads, which get busier.
          Junctions add delay per passing vehicle: a working signal ~5.75 s; a dark signal (zone without power)
          behaves like an all-way stop whose delay grows with the queue.
Units     dispatched units drive their approved route road by road. They are faster than traffic but slowed by
          density. At a signal junction they wait a random share of red unless a green hold is in the plan (the held
          cross traffic then pays for it); at a dark junction they cross carefully.
Power     zone load = buildings + critical facilities; a substation can carry its own load times a margin. Actions
          take effect after a random switching time (generator start, remote isolation, back-feed switching).
          A back-fed source carries both zones: above its capacity it can trip (random, faster when more
          overloaded), and then both zones go dark - the cascade RCCA is meant to catch before it happens.

KPIs per run: response time (s), traffic delay (s per vehicle), weighted downtime (hospital-seconds, plus dark
signals x 0.25 and dark buildings / 200), cascade exposure (weighted services put at risk), and planning cost. See MODEL for every parameter.
"""
from __future__ import annotations

import hashlib
import math
import random
from typing import Any, Iterable, Optional

MODEL: dict[str, Any] = {
    "dt_s": 5.0,
    "horizon_s": 600.0,
    "jam_density_per_m": 1 / 7.0,       # vehicles per metre per lane at a standstill
    "min_speed_ratio": 0.08,
    "relax_s": 30.0,                    # how quickly a road's count moves toward its target
    "demand_noise": 0.12,               # log-normal per road and seed
    "queue_growth": 0.6,                # an open, blocked accident road collects this much more traffic over 5 min
    "detour_share": (0.7, 1.0),         # share of a closed road's flow that takes the detour
    "closure_s": (20.0, 5.0),           # time to put a closure in place (mean, sd)
    "signal_junction_s": 5.75,          # mean delay at a working signal (half the red time, half the arrivals)
    "dark_junction_s": (4.0, 0.6, 30.0),  # all-way stop: base + per approaching vehicle, capped
    "junction_spacing_s": 30.0,         # a vehicle near a junction passes one about this often
    "unit_speed_factor": 1.25,
    "unit_density_slowdown": 0.6,
    "unit_min_speed_mps": 3.0,
    "signal_cycle_s": 46.0,
    "signal_red_s": 23.0,
    "unit_red_factor": 0.5,             # emergency vehicles edge through a red: they wait half of it
    "hold_cross_factor": 0.5,           # held cross traffic: vehicles x hold x factor seconds of delay
    "generator_start_s": (15.0, 5.0),
    "isolation_s": (10.0, 4.0),
    "manual_isolation_s": 180.0,        # without remote isolation, fire crews wait for the utility to cut supply
    "backfeed_switch_s": (45.0, 15.0),
    "load_factor": 0.7,                 # share of peak load drawn right now
    "load_noise": 0.08,
    "capacity_margin": 1.1,             # a substation carries its own peak load x this
    "substation_min_units": 20,         # ...but every substation is rated for at least this many load units
    "signal_weight": 0.25,              # downtime weight of one dark signal junction (a hospital counts 1)
    "building_weight": 1 / 200,         # downtime weight of one building without power
    "trip_rate_per_min": 0.8,           # per unit of overload (ratio - 1)
    "hospital_access_m": 150.0,
    "missing_unit_factor": 1.5,         # a needed service with no unit counts as horizon x this
}

ROAD_LANES = lambda w: 2 if w >= 14 else 1  # noqa: E731


def stable_seed(*parts: Any) -> int:
    """Deterministic seed from any values (Python's hash() changes between runs)."""
    return int(hashlib.sha256("|".join(str(p) for p in parts).encode()).hexdigest()[:12], 16)


def zone_powered(z: dict[str, Any]) -> bool:
    return bool(z.get("powered")) and (not z.get("faulted") or bool(z.get("fed_from")))


def _gauss(rng: random.Random, spec: tuple[float, float], low: float) -> float:
    return max(low, rng.gauss(spec[0], spec[1]))


def rollout(snap: dict[str, Any], actions: Iterable[dict[str, Any]], seed: int, model: Optional[dict[str, Any]] = None,
            eta_factor: float = 1.0) -> dict[str, Any]:
    """Run one candidate plan on the snapshot for the model horizon. Pure: reads `snap`, writes only local copies."""
    m = {**MODEL, **(model or {})}
    rng = random.Random(seed)
    dt, horizon = float(m["dt_s"]), float(m["horizon_s"])
    roads: dict[int, dict[str, Any]] = snap["roads"]
    inc = snap["incident"]
    acts = list(actions)
    by: dict[str, list[dict[str, Any]]] = {}
    for a in acts:
        by.setdefault(a["type"], []).append(a["params"])

    # ---------- traffic ----------
    order = sorted(roads)
    noise = {rid: math.exp(rng.gauss(0, m["demand_noise"])) for rid in order}
    share = rng.uniform(*m["detour_share"])
    close_at = _gauss(rng, m["closure_s"], 5.0)
    live_closed = set(snap.get("closed", []))
    closing = {int(p["road"]) for p in by.get("close_road", []) if int(p["road"]) in roads}
    blocked = inc.get("blocked_road")
    base = {rid: roads[rid]["q0"] * noise[rid] for rid in order}
    extra = {rid: 0.0 for rid in order}
    for c in sorted(closing):
        r = roads[c]
        flow = base[c] * r["vfree"] / max(r["len"], 1.0)                  # vehicles per second that used the road
        paths = snap.get("detours", {}).get(c, [])
        for path in paths:                                                 # one path per direction: the flow is split
            for d in path:
                if d in roads and d != c:
                    extra[d] += flow * share / len(paths) * roads[d]["len"] / roads[d]["vfree"]
    q = {rid: (0.0 if rid in live_closed else base[rid]) for rid in order}
    delay = 0.0
    present = 0.0   # vehicle-seconds in the study area; delay per vehicle = delay / mean vehicles present

    def density_ratio(rid: int) -> float:
        r = roads[rid]
        lanes = r["lanes"] * (0.5 if rid == blocked and rid not in closing else 1.0)
        return q[rid] / max(1e-6, lanes * r["len"] * m["jam_density_per_m"])

    # ---------- power ----------
    zones = {z: dict(v) for z, v in snap["zones"].items()}
    backup, isolated = set(snap.get("backup", [])), set(snap.get("isolated", []))
    events: list[tuple[float, str, dict[str, Any]]] = []
    for p in by.get("backup_power", []):
        events.append((_gauss(rng, m["generator_start_s"], 3.0), "backup", p))
    for p in by.get("isolate_power", []):
        events.append((_gauss(rng, m["isolation_s"], 2.0), "isolate", p))
    for p in by.get("backfeed_zone", []):
        events.append((_gauss(rng, m["backfeed_switch_s"], 10.0), "backfeed", p))
    events.sort(key=lambda e: (e[0], e[1]))
    load_factor = m["load_factor"] * math.exp(rng.gauss(0, m["load_noise"]))
    hospitals: dict[str, dict[str, Any]] = snap.get("hospitals", {})
    downtime = {h: 0.0 for h in sorted(hospitals)}
    dark_signal_s = 0.0
    dark_building_s = 0.0
    trips: list[dict[str, Any]] = []
    max_overload: dict[str, float] = {}
    restored_at: Optional[float] = None
    fire = inc.get("fire_target")
    fire_needs_isolation = bool(fire) and zone_powered(zones.get(inc.get("fire_zone") or "", {"powered": False})) and fire not in isolated
    isolated_at: Optional[float] = 0.0 if not fire_needs_isolation else None

    # ---------- units ----------
    junction_at = {j["node"]: jid for jid, j in snap.get("junctions", {}).items()}
    holds: dict[str, set] = {}
    hold_s: dict[str, float] = {}
    for p in by.get("signal_priority", []):
        holds.setdefault(str(p["junction"]), set()).add(p.get("unit"))
        hold_s[str(p["junction"])] = float(p.get("hold_s") or 20)
    routes = {p["unit"]: p for p in by.get("set_route", [])}
    movers: dict[str, dict[str, Any]] = {}
    for d in by.get("dispatch_unit", []):
        uid, r = d["unit"], routes.get(d["unit"])
        u = snap.get("units", {}).get(uid)
        if not r or not u or not r.get("steps"):
            continue
        steps = r["steps"]
        dest = r.get("dest") or {}
        last = roads.get(steps[-1]["road"])
        dl = last["len"] if last else 0.0
        along = (dest.get("s", dl) if steps[-1]["sign"] == 1 else dl - dest.get("s", 0.0)) if last else 0.0
        first = roads.get(steps[0]["road"])
        fl = first["len"] if first else 0.0
        if len(steps) == 1:
            segs = [max(0.0, along - u["t"] * fl)]
        else:
            segs = [(1 - u["t"]) * fl] + [roads[s["road"]]["len"] if s["road"] in roads else 0.0 for s in steps[1:-1]] + [along]
        movers[uid] = {"service": d["service"], "steps": steps, "segs": segs, "i": 0, "left": segs[0], "wait": 0.0, "arrived": None}

    def junction_wait(uid: str, step: dict[str, Any]) -> float:
        nonlocal delay
        r = roads.get(step["road"])
        if not r:
            return 0.0
        node = r["b"] if step["sign"] == 1 else r["a"]
        jid = junction_at.get(node)
        if not jid:
            return 0.0
        j = snap["junctions"][jid]
        near = sum(q.get(x, 0.0) for x in j["roads"]) / 2
        if not zone_powered(zones.get(j["zone"], {"powered": True})):
            b, per, cap = m["dark_junction_s"]
            return min(cap, b + per * near) * 0.5
        if jid in holds and (uid in holds[jid] or None in holds[jid]):
            delay += near / 2 * hold_s.get(jid, 20.0) * m["hold_cross_factor"]
            return 0.0
        if rng.random() < m["signal_red_s"] / m["signal_cycle_s"]:
            return rng.uniform(0, m["signal_red_s"]) * m["unit_red_factor"]
        return 0.0

    def unit_speed(rid: int) -> float:
        r = roads.get(rid)
        if not r:
            return 10.0
        k = min(1.0, density_ratio(rid))
        return max(m["unit_min_speed_mps"], r["vfree"] * m["unit_speed_factor"] * (1 - m["unit_density_slowdown"] * k))

    steps_n = int(horizon / dt)
    for n in range(steps_n):
        t = n * dt
        # power events due by the end of this step
        while events and events[0][0] <= t + dt:
            at, kind, p = events.pop(0)
            if kind == "backup":
                backup.add(p["facility"])
            elif kind == "isolate":
                isolated.add(p["target"])
                if p["target"] == fire and isolated_at is None:
                    isolated_at = at
            elif kind == "backfeed":
                z, src = zones.get(p["zone"]), zones.get(p["from_zone"])
                if z and src and zone_powered(src) and not src.get("fed_from") and not zone_powered(z):
                    z["fed_from"], z["powered"] = p["from_zone"], True
                    restored_at = at if restored_at is None else restored_at
        # substations carrying a back-fed zone can trip
        for sid, src in sorted(zones.items()):
            fed = [z for z, v in zones.items() if v.get("fed_from") == sid]
            if not fed or not zone_powered(src):
                continue
            ratio = load_factor * (src["load"] + sum(zones[z]["load"] for z in fed)) / max(1e-6, src["capacity"])
            max_overload[sid] = max(max_overload.get(sid, 0.0), ratio)
            if ratio > 1 and rng.random() < 1 - math.exp(-m["trip_rate_per_min"] * (ratio - 1) * dt / 60):
                src["powered"], src["faulted"] = False, True
                for z in fed:
                    zones[z]["powered"], zones[z]["fed_from"] = False, None
                trips.append({"substation_zone": sid, "zones": [sid] + fed, "t": t, "ratio": round(ratio, 2)})
        for h, info in hospitals.items():
            z = zones.get(info["zone"])
            if not ((z is not None and zone_powered(z) and h not in isolated) or h in backup):
                downtime[h] += dt
        for jid, j in snap.get("junctions", {}).items():
            if not zone_powered(zones.get(j["zone"], {"powered": True})):
                dark_signal_s += dt
        for zid, z in zones.items():
            if not zone_powered(z):
                dark_building_s += z.get("buildings", 0) * dt

        # traffic
        frac = min(1.0, dt / m["relax_s"])
        for rid in order:
            if rid in live_closed or (rid in closing and t >= close_at):
                target = 0.0
            elif rid == blocked:
                target = base[rid] * (1 + m["queue_growth"] * min(1.0, t / 300.0))
            else:
                target = base[rid] + (extra[rid] if t >= close_at else 0.0)
            q[rid] += (target - q[rid]) * frac
            present += q[rid] * dt
            delay += q[rid] * (1 - max(m["min_speed_ratio"], 1 - density_ratio(rid))) * dt
        for jid, j in snap.get("junctions", {}).items():
            near = sum(q.get(x, 0.0) for x in j["roads"]) / 2
            if zone_powered(zones.get(j["zone"], {"powered": True})):
                per = m["signal_junction_s"]
            else:
                b, k, cap = m["dark_junction_s"]
                per = min(cap, b + k * near)
            delay += near * per / m["junction_spacing_s"] * dt

        # units
        for uid in sorted(movers):
            u = movers[uid]
            if u["arrived"] is not None:
                continue
            budget = dt
            while budget > 1e-9 and u["arrived"] is None:
                if u["wait"] > 0:
                    used = min(u["wait"], budget)
                    u["wait"] -= used
                    budget -= used
                    continue
                step = u["steps"][u["i"]]
                v = unit_speed(step["road"])
                if v * budget >= u["left"]:
                    budget -= u["left"] / v
                    u["i"] += 1
                    if u["i"] >= len(u["segs"]):
                        u["arrived"] = t + dt - budget
                        break
                    u["left"] = u["segs"][u["i"]]
                    u["wait"] = junction_wait(uid, step)
                else:
                    u["left"] -= v * budget
                    budget = 0

    # ---------- KPIs ----------
    arrivals: dict[str, float] = {}
    for uid, u in movers.items():
        if u["arrived"] is not None:
            arrivals[uid] = round(u["arrived"] * eta_factor, 1)
        else:   # still driving at the horizon: what is left at free speed
            left = u["left"] + sum(u["segs"][u["i"] + 1:])
            arrivals[uid] = round((horizon + left / 10.0) * eta_factor, 1)
    response: dict[str, float] = {}
    missing = horizon * m["missing_unit_factor"]
    for service in inc.get("needed", []):
        times = [arrivals[uid] for uid, u in movers.items() if u["service"] == service]
        response[service] = min(times) if times else missing
    if fire and "fire" in response:
        ready = isolated_at if isolated_at is not None else m["manual_isolation_s"]
        response["fire"] = max(response["fire"], ready)
    response_s = round(sum(response.values()) / len(response), 1) if response else None

    cascade, parts = 0.0, []
    weights = snap.get("zone_weight", {})
    for sid, ratio in sorted(max_overload.items()):
        if ratio > 0.9:
            x = min(1.0, (ratio - 0.9) / 0.3) * weights.get(sid, 1.0)
            cascade += x
            parts.append({"kind": "overload", "zone": sid, "ratio": round(ratio, 2), "score": round(x, 2)})
    for tr in trips:
        x = sum(weights.get(z, 1.0) for z in tr["zones"])
        cascade += x
        parts.append({"kind": "trip", "zone": tr["substation_zone"], "zones": tr["zones"], "score": round(x, 2)})
    for c in sorted(closing):
        for h, info in hospitals.items():
            busier = sorted({d for path in snap.get("detours", {}).get(c, []) for d in path if d in info.get("access_roads", []) and d in roads
                             and extra[d] >= 1.0 and extra[d] >= 0.3 * max(base[d], 0.5)})
            if busier:
                cascade += 1.0
                parts.append({"kind": "hospital_access", "facility": h, "roads": busier, "score": 1.0})
    cost = len(acts) + sum(float(p.get("hold_s") or 0) for p in by.get("signal_priority", [])) / 40

    return {
        "response_s": response_s,
        "response_max_s": round(max(response.values()), 1) if response else None,
        "response_by_service": {k: round(v, 1) for k, v in response.items()},
        "arrivals": arrivals,
        # Extra seconds per vehicle over the horizon, relative to free flow (vehicles present on average).
        "delay_s_per_vehicle": round(delay / max(1.0, present / horizon), 2),
        "units_sent": len(movers),
        # Weighted downtime: hospital-seconds + dark signal-seconds x 0.25 + dark building-seconds / 200.
        "critical_downtime_s": round(sum(downtime.values()) + m["signal_weight"] * dark_signal_s + m["building_weight"] * dark_building_s, 1),
        "hospital_s": round(sum(downtime.values()), 1),
        "hospital_downtime_s": {h: round(v, 1) for h, v in downtime.items() if v},
        "dark_building_s": round(dark_building_s, 1),
        "cascade": round(cascade, 2),
        "cascade_parts": parts,
        "trips": len(trips),
        "max_overload": round(max(max_overload.values()), 2) if max_overload else None,
        "dark_signal_s": round(dark_signal_s, 1),
        "power_restored_s": round(restored_at, 1) if restored_at is not None and not trips else None,
        "cost": round(cost, 2),
    }
