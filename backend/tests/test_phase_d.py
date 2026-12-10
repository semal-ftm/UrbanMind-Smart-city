"""Phase D: shadow simulator, RCCA plan check, benchmark runner, SUMO export."""
import asyncio
import copy
import json

import pytest
from fastapi.testclient import TestClient

from app import bench
from app.adapters.sumo import export_plain_xml
from app.config import Settings
from app.main import Services
from app.models import CityStatic, Incident, Telemetry
from app.rcca import RCCA
from app.shadow import rollout, stable_seed

from .conftest import grid_city
from .test_api import ORIGIN, until
from .test_phase_b import units_telemetry


# ---------- shadow simulator ----------
def tiny_snapshot(src_load=10.0, src_capacity=40.0):
    """Two zones: Z1 dark with a hospital, Z2 healthy. One road, no units."""
    return {
        "version": 1, "roads": {1: {"len": 100.0, "lanes": 1, "vfree": 9.0, "a": "a", "b": "b", "q0": 3.0}}, "closed": [], "detours": {},
        "junctions": {}, "zone_weight": {"Z1": 4.0, "Z2": 4.0},
        "zones": {"Z1": {"powered": False, "faulted": True, "fed_from": None, "load": 30, "capacity": 33.0, "buildings": 25},
                  "Z2": {"powered": True, "faulted": False, "fed_from": None, "load": src_load, "capacity": src_capacity, "buildings": 9}},
        "backup": [], "isolated": [], "units": {},
        "hospitals": {"H1": {"zone": "Z1", "name": "H", "access_roads": []}, "H2": {"zone": "Z2", "name": "H2", "access_roads": []}},
        "incident": {"type": "power_outage", "needed": [], "blocked_road": None, "fire_target": None, "fire_zone": None},
    }


BACKUP = {"type": "backup_power", "params": {"facility": "H1", "name": "H", "zone": "Z1", "reason": "outage"}}
BACKFEED = {"type": "backfeed_zone", "params": {"zone": "Z1", "from_zone": "Z2", "from_substation": "S2", "tie": "Z1-Z2", "tie_m": 500, "buildings": 25}}


def test_shadow_runs_are_reproducible_and_never_touch_the_snapshot():
    snap = tiny_snapshot()
    before = copy.deepcopy(snap)
    a = rollout(snap, [BACKUP, BACKFEED], seed=7)
    b = rollout(snap, [BACKUP, BACKFEED], seed=7)
    assert a == b                                   # same snapshot + seed -> identical KPIs
    assert snap == before                           # the shadow run wrote nothing back


def test_backfeed_from_a_small_substation_can_cascade():
    weak = tiny_snapshot(src_load=10.0, src_capacity=12.0)     # 0.7 x (30 + 10) / 12 = 2.3x overload
    strong = tiny_snapshot(src_load=10.0, src_capacity=80.0)   # 0.35x: safe
    seeds = [stable_seed("t", k) for k in range(8)]
    weak_runs = [rollout(weak, [BACKUP, BACKFEED], s) for s in seeds]
    strong_runs = [rollout(strong, [BACKUP, BACKFEED], s) for s in seeds]
    assert sum(r["trips"] for r in weak_runs) >= 6 and all(r["cascade"] > 0 for r in weak_runs)
    assert all(r["trips"] == 0 and r["cascade"] == 0 for r in strong_runs)
    # A trip darkens the source zone too: its hospital (no generator) loses power.
    assert all(r["hospital_downtime_s"].get("H2", 0) > 0 for r in weak_runs if r["trips"])
    # Without the back-feed the dark zone stays dark: more weighted downtime than a safe back-feed.
    gens = [rollout(strong, [BACKUP], s) for s in seeds]
    assert sum(r["critical_downtime_s"] for r in gens) > sum(r["critical_downtime_s"] for r in strong_runs)


# ---------- RCCA on the benchmark city (four zones of different size) ----------
@pytest.fixture
def bench_world(tmp_path):
    svc = Services(Settings(database_path=tmp_path / "d.db"))
    city = bench.bench_city()
    svc.state.load_static(CityStatic.model_validate(city))
    svc.knowledge.build()
    return svc, city


def outage(svc, city, zone, iid):
    svc.state.ingest(Telemetry.model_validate(bench.bench_telemetry(city, 2.0, 1, dark=(zone,))))
    from app.models import Target
    loc = svc.state.resolve(Target(kind="power_zone", id=zone))
    inc = Incident(id=iid, type="power_outage", location=loc, severity=3, status="coordinating")
    svc.incidents.incidents[iid] = inc
    return inc.model_dump()


def test_rcca_avoids_a_backfeed_that_would_overload_its_source(bench_world):
    svc, city = bench_world
    inc = outage(svc, city, "P-01", "INC-0901")        # the big zone: every neighbour is too small to carry it
    svc.planner.mode = "off"
    plan = asyncio.run(svc.coordinator.run(inc, {"telemetry_supports": None}))["plan"]
    assert any(p["type"] == "backfeed_zone" for p in plan["selected"])    # the adaptive agents would back-feed
    svc.planner.mode = "rcca"
    new = asyncio.run(svc.planner.check(inc, plan))
    rec = new["rcca"]
    agents = next(p for p in rec["plans"] if p["key"] == "agents")
    assert agents["kpis"]["max_overload"] > 1 and agents["kpis"]["cascade"] > 0
    assert not any(p["type"] == "backfeed_zone" for p in new["selected"])   # RCCA keeps the generators, not the risk
    assert any(p["type"] == "backup_power" for p in new["selected"])
    assert rec["chosen"] != agents["id"] and not rec["needs_review"]
    assert len(rec["plans"]) <= RCCA["max_candidates"] and rec["rollouts"] == len(rec["plans"]) * RCCA["seeds"]
    assert len(set(rec["seeds"])) == RCCA["seeds"]
    # Dropped proposals are recorded as not chosen; nothing reached the executor.
    assert any("plan check chose" in p["rejected_because"] for p in new["rejected"])
    assert svc.executor.actions == {}


def test_rcca_keeps_a_safe_backfeed(bench_world):
    svc, city = bench_world
    inc = outage(svc, city, "P-04", "INC-0902")         # the small zone: P-03 can carry it, P-02 only barely
    svc.planner.mode = "off"
    plan = asyncio.run(svc.coordinator.run(inc, {"telemetry_supports": None}))["plan"]
    svc.planner.mode = "rcca"
    new = asyncio.run(svc.planner.check(inc, plan))
    chosen = next(p for p in new["rcca"]["plans"] if p["id"] == new["rcca"]["chosen"])
    bf = [p for p in new["selected"] if p["type"] == "backfeed_zone"]
    assert bf, new["rcca"]["why"]                                   # power is restored, not just generators
    assert chosen["kpis"]["max_overload"] < 1 and chosen["kpis"]["trip_chance"] == 0
    assert chosen["kpis"]["power_restored_s"] is not None


def test_rcca_falls_back_safely_when_time_runs_out(bench_world, monkeypatch):
    svc, city = bench_world
    inc = outage(svc, city, "P-04", "INC-0903")
    svc.planner.mode = "off"
    plan = asyncio.run(svc.coordinator.run(inc, {"telemetry_supports": None}))["plan"]
    svc.planner.mode = "rcca"
    monkeypatch.setitem(RCCA, "budget_s", 0.0)
    rec = asyncio.run(svc.planner.check(inc, plan))["rcca"]
    assert rec["timed_out"] and rec["fallback"] and rec["needs_review"]
    assert rec["chosen_label"] == "Safe minimum" and "check it carefully" in rec["why"]


# ---------- end to end over the WebSocket, with the plan check on ----------
def busy_road_telemetry():
    queue = [{"id": f"Q-{k}", "kind": "car", "road": 4, "t": k / 12, "sign": 1, "x": 50, "z": 100, "speed": 0.2} for k in range(10)]
    return units_telemetry(extra=queue)


def test_accident_response_with_plan_check(app):
    with TestClient(app) as client:
        with client.websocket_connect("/ws", headers=ORIGIN) as ws:
            hello = ws.receive_json()
            assert hello["data"]["planner_mode"] == "rcca"
            ws.send_json({"type": "city.static", "data": grid_city()})
            until(ws, lambda m: m["type"] == "city.ack")
            ws.send_json({"type": "city.telemetry", "data": busy_road_telemetry()})
            until(ws, lambda m: m["type"] == "telemetry.ack")
            ws.send_json({"type": "incident.create", "data": {"type": "road_accident", "severity": 3,
                                                              "target": {"kind": "road", "id": "4", "x": 50, "z": 100}}})
            done, seen = until(ws, lambda m: m["type"] == "incident.updated" and m["data"]["incident"]["status"] == "awaiting_approval", 300)
            inc = done["data"]["incident"]
            compared = [m for m in seen if m["type"] == "plan.compared"]
            assert len(compared) == 1
            rec = compared[0]["data"]
            assert rec["plans"][0]["key"] == "agents" and all(p["tested"] for p in rec["plans"])
            # Plan check happens before the policy gate: the plan event comes before any proposal.
            order = [m["type"] for m in seen]
            assert order.index("plan.compared") < order.index("action.proposed")
            proposed = [m["data"]["action"] for m in seen if m["type"] == "action.proposed"]
            # Exactly the chosen plan goes to the policy gate and the operator.
            chosen = next(p for p in rec["plans"] if p["id"] == rec["chosen"])
            assert sorted(a["type"] for a in proposed) == sorted(a["type"] for a in chosen["actions"]), rec["why"]
            assert {"dispatch_unit", "set_route"} <= {a["type"] for a in proposed}
            # The closure changes the shadow outcome: less delay on the blocked road, more on the detour near the hospital.
            agents = next(p for p in rec["plans"] if p["key"] == "agents")
            road_open = next(p for p in rec["plans"] if p["key"] == "road_open")
            assert agents["kpis"]["delay_s_per_vehicle"] < road_open["kpis"]["delay_s_per_vehicle"]
            assert any(r["kind"] == "hospital_access" for r in agents["risks"])
            assert inc["plan_check"]["label"] == rec["chosen_label"] and "Plan check" in inc["summary"]

            ws.send_json({"type": "action.decide", "data": {"incident_id": inc["id"], "decision": "approve"}})
            executed = set()
            for _ in range(400):
                m = ws.receive_json()
                if m["type"] == "action.execute":
                    ws.send_json({"type": "action.ack", "data": {"action_id": m["data"]["action_id"], "ok": True, "detail": "applied"}})
                elif m["type"] == "action.executed":
                    executed.add(m["data"]["action"]["id"])
                if len(executed) == len(proposed):
                    break
            assert len(executed) == len(proposed)
            ws.send_json({"type": "unit.event", "data": {"unit": "AMB-NEAR", "incident": inc["id"], "event": "arrived"}})
            arrival, _ = until(ws, lambda m: m["type"] == "evaluation.created" and m["data"]["evaluation"]["trigger"] == "arrival", 100)
            assert "shadow_predicted_s" in arrival["data"]["evaluation"]["metrics"]
        rest = client.get(f"/api/plans/{inc['id']}").json()
        assert rest["chosen"] == rec["chosen"] and rest["snapshot"]["roads"] > 0
        p = client.get("/api/planner").json()
        assert p["mode"] == "rcca" and p["rcca"]["max_candidates"] == 3 and "usable" in p["sumo"]
        mem = client.get("/api/memory/coordinator").json()
        assert any(e["key"] == f"rcca:{inc['id']}" for e in mem["episodic"])


def test_planner_can_be_switched_off(app):
    with TestClient(app) as client:
        assert client.post("/api/planner", json={"mode": "bogus"}).status_code == 400
        with client.websocket_connect("/ws", headers=ORIGIN) as ws:
            ws.receive_json()
            ws.send_json({"type": "planner.mode", "data": {"mode": "off"}})
            until(ws, lambda m: m["type"] == "planner.mode" and m["data"]["mode"] == "off")
            ws.send_json({"type": "city.static", "data": grid_city()})
            until(ws, lambda m: m["type"] == "city.ack")
            ws.send_json({"type": "city.telemetry", "data": busy_road_telemetry()})
            until(ws, lambda m: m["type"] == "telemetry.ack")
            ws.send_json({"type": "incident.create", "data": {"type": "road_accident", "severity": 3, "target": {"kind": "road", "id": "4"}}})
            done, seen = until(ws, lambda m: m["type"] == "incident.updated" and m["data"]["incident"]["status"] == "awaiting_approval", 300)
            assert not any(m["type"] == "plan.compared" for m in seen) and done["data"]["incident"]["plan_check"] is None
        assert client.get("/api/health").json()["planner_mode"] == "off"


# ---------- benchmark and SUMO export ----------
def test_benchmark_runs_all_controllers_on_matched_instances(tmp_path, monkeypatch):
    monkeypatch.setattr(bench, "SCENARIOS", ("road_accident", "outage_large_zone"))
    monkeypatch.setattr(bench, "LOADS", {"medium": 2.0})
    report = asyncio.run(bench.run_benchmark(seeds=1, eval_seeds=2))
    rows = report["rows"]
    assert {r["controller"] for r in rows} == set(bench.CONTROLLERS) and report["instances"] == 2
    assert all(r["executed_invalid"] == 0 for r in rows)
    # Every controller is measured on the same instances.
    keys = {c: {(r["scenario"], r["load"], r["seed"]) for r in rows if r["controller"] == c} for c in bench.CONTROLLERS}
    assert len({frozenset(v) for v in keys.values()}) == 1
    big = {r["controller"]: r for r in rows if r["scenario"] == "outage_large_zone"}
    assert big["D_rcca"]["cascade"] <= big["C_adaptive"]["cascade"]
    assert big["D_rcca"]["prediction_error"] is not None
    bench.save(report, tmp_path)
    md = (tmp_path / "latest.md").read_text(encoding="utf-8")
    assert "D vs C" in md and "Limits" in md
    assert json.loads((tmp_path / "latest.json").read_text(encoding="utf-8"))["results"]["paired"]["D_rcca_vs_C_adaptive"]


def test_sumo_plain_xml_export(tmp_path):
    from app.state import CityState
    city = CityState()
    city.load_static(CityStatic.model_validate(grid_city()))
    out = export_plain_xml(city, tmp_path)
    assert out["node_count"] == 9 and out["edge_count"] == 24
    edges = (tmp_path / "city.edg.xml").read_text(encoding="utf-8")
    assert 'id="r4"' in edges and 'id="r4_rev"' in edges
