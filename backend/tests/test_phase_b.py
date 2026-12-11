"""Phase B: Routing, Emergency and Traffic agents, the policy gate, operator approval and execution."""
import json
import asyncio
import time

import pytest
from fastapi.testclient import TestClient

from app.agents.emergency import EmergencyAgent
from app.agents.routing import NoRoute, RoutingAgent
from app.bus import EventBus
from app.db import Database
from app.memory import MemoryHub
from app.models import Action, CityStatic, Incident, Target, Telemetry
from app.policy import PolicyGate, passed
from app.runtime import AgentRuntime
from app.state import CityState

from .conftest import grid_city
from .test_api import ORIGIN, until

# Grid roads (see conftest): row i, column j -> horizontal road 4i+2j, vertical road 4i+2j+1.
#   road 0: (0,0)-(100,0)   road 4: (0,100)-(100,100) major   road 8: (0,200)-(100,200)


def units_telemetry(extra=()):
    vehicles = [
        {"id": "AMB-NEAR", "kind": "van", "road": 0, "t": 0.5, "sign": 1, "x": 50, "z": 0, "speed": 8, "service": "hospital"},
        {"id": "AMB-FAR", "kind": "van", "road": 10, "t": 0.5, "sign": 1, "x": 150, "z": 200, "speed": 8, "service": "hospital"},
        {"id": "POL-1", "kind": "car", "road": 2, "t": 0.2, "sign": 1, "x": 120, "z": 0, "speed": 8, "service": "police"},
        {"id": "CAR-1", "kind": "car", "road": 6, "t": 0.5, "sign": 1, "x": 200, "z": 50, "speed": 8, "service": None},
        *extra,
    ]
    return {"sim_time": 1, "vehicles": vehicles, "signals": [{"id": "J-01", "phase": "NS"}], "closures": []}


@pytest.fixture
def city():
    s = CityState()
    s.load_static(CityStatic.model_validate(grid_city()))
    s.ingest(Telemetry.model_validate(units_telemetry()))
    return s


@pytest.fixture
def hub(tmp_path):
    return MemoryHub(Database(tmp_path / "b.db"))


def test_routing_follows_the_network_and_avoids_closures(city, hub):
    routing = RoutingAgent(city, hub.for_agent("routing"))
    route = routing.plan(0, 1, 0.5, 8, 50.0, [1, -1])
    assert routing.validate_steps(route["steps"]) == []
    assert route["steps"][0] == {"road": 0, "sign": 1} and route["steps"][-1]["road"] == 8
    assert route["eta_s"] > 0 and route["length_m"] >= 250
    # Closing the middle vertical roads forces a longer route, and the closed roads are never used.
    closed = {5, 7}
    detour = routing.plan(0, 1, 0.5, 8, 50.0, [1, -1], closed=closed)
    assert not ({s["road"] for s in detour["steps"][1:]} & closed)
    assert detour["eta_s"] >= route["eta_s"]
    # One-way roads are respected: make road 4 one-way b->a; a route may not drive it a->b.
    city.roads[4].one_way = -1
    city.static_serial += 1
    problems = routing.validate_steps([{"road": 1, "sign": 1}, {"road": 4, "sign": 1}])
    assert any("one-way" in p for p in problems)
    # A broken chain is reported.
    assert any("does not continue" in p for p in routing.validate_steps([{"road": 0, "sign": 1}, {"road": 8, "sign": 1}]))


def test_detour_check(city, hub):
    routing = RoutingAgent(city, hub.for_agent("routing"))
    assert routing.detour_exists(4)["exists"] is True
    # Corner road 1 with roads 0 and 3... still has a detour around the grid; isolating a node removes it.
    assert routing.detour_exists(0, closed={1})["exists"] is False


def test_emergency_picks_fastest_free_unit(city, hub):
    bus = EventBus(hub.db)
    runtime = AgentRuntime(bus, hub)
    routing = RoutingAgent(city, hub.for_agent("routing"))
    emergency = EmergencyAgent(city, runtime, hub.for_agent("emergency"), routing)
    loc = city.resolve(Target(kind="road", id="4", x=50, z=100))
    inc = Incident(id="INC-0001", type="road_accident", location=loc, severity=3).model_dump()
    out = asyncio.run(emergency.plan(inc))
    chosen = {p["params"]["service"]: p["params"]["unit"] for p in out["proposals"]}
    assert chosen == {"hospital": "AMB-NEAR", "police": "POL-1"}
    # Once AMB-NEAR is assigned elsewhere it is never proposed again.
    emergency.assignments["AMB-NEAR"] = "INC-0099"
    out2 = asyncio.run(emergency.plan({**inc, "id": "INC-0002"}))
    assert {p["params"]["unit"] for p in out2["proposals"] if p["params"]["service"] == "hospital"} == {"AMB-FAR"}
    # Severity 1 accidents need no police.
    out3 = asyncio.run(emergency.plan({**inc, "id": "INC-0003", "severity": 1}))
    assert [p["params"]["service"] for p in out3["proposals"]] == ["hospital"]


def make_gate(city, hub, incident, actions):
    routing = RoutingAgent(city, hub.for_agent("routing"))
    emergency = EmergencyAgent(city, AgentRuntime(EventBus(hub.db), hub), hub.for_agent("emergency"), routing)
    return PolicyGate(city, routing, emergency, lambda i: incident if i == incident.id else None, lambda: actions), emergency


def test_policy_gate_rules(city, hub):
    inc = Incident(id="INC-0001", type="road_accident", location=city.resolve(Target(kind="road", id="4")), status="coordinating")
    actions = []
    gate, emergency = make_gate(city, hub, inc, actions)

    def act(type_, **params):
        return Action(id=f"A-{len(actions)}", incident_id=inc.id, agent="x", type=type_, resource="r", params=params)

    assert passed(gate.check(act("dispatch_unit", unit="AMB-NEAR", service="hospital")))
    assert not passed(gate.check(act("dispatch_unit", unit="GHOST", service="hospital")))         # not in telemetry
    assert not passed(gate.check(act("dispatch_unit", unit="CAR-1", service="hospital")))         # not an emergency unit
    emergency.assignments["AMB-NEAR"] = "INC-0005"
    assert not passed(gate.check(act("dispatch_unit", unit="AMB-NEAR", service="hospital")))      # double assignment
    assert not passed(gate.check(act("dispatch_unit", unit="POL-1", service="police", sneaky=1)))  # unknown parameter

    routing = gate.routing
    good = routing.plan(0, 1, 0.5, 4, 50.0, [1, -1])
    assert passed(gate.check(act("set_route", unit="AMB-NEAR", steps=good["steps"], dest=good["dest"], length_m=good["length_m"])))
    broken = [{"road": 0, "sign": 1}, {"road": 8, "sign": 1}]
    assert not passed(gate.check(act("set_route", unit="AMB-NEAR", steps=broken, dest={"road": 8}, length_m=200)))

    assert passed(gate.check(act("signal_priority", junction="J-01", axis="NS", unit="AMB-NEAR", hold_s=20)))
    assert not passed(gate.check(act("signal_priority", junction="J-01", axis="UP", unit="AMB-NEAR", hold_s=20)))
    assert not passed(gate.check(act("signal_priority", junction="J-01", axis="NS", unit="AMB-NEAR", hold_s=300)))
    assert not passed(gate.check(act("signal_priority", junction="J-99", axis="NS", unit="AMB-NEAR", hold_s=20)))

    assert passed(gate.check(act("close_road", road=4, reason="test")))
    assert not passed(gate.check(act("close_road", road=999, reason="test")))

    # Stale state is refused.
    city.telemetry_at = time.time() - 60
    assert not passed(gate.check(act("close_road", road=4, reason="test")))


def test_full_response_with_operator_approval(app_adaptive):
    """Accident -> proposals -> policy gate -> operator approval -> browser executes -> on scene -> release.

    Runs with the Phase D plan check off: on this empty road the closure and the green hold change nothing in the
    shadow simulator, so RCCA would (correctly) drop them. The RCCA version of this flow is in test_phase_d.py."""
    with TestClient(app_adaptive) as client:
        with client.websocket_connect("/ws", headers=ORIGIN) as ws:
            assert ws.receive_json()["type"] == "hello"
            ws.send_json({"type": "city.static", "data": grid_city()})
            until(ws, lambda m: m["type"] == "city.ack")
            ws.send_json({"type": "city.telemetry", "data": units_telemetry()})
            until(ws, lambda m: m["type"] == "telemetry.ack")
            ws.send_json({"type": "incident.create", "data": {"type": "road_accident", "severity": 3,
                                                              "target": {"kind": "road", "id": "4", "x": 50, "z": 100}}})
            done, seen = until(ws, lambda m: m["type"] == "incident.updated" and m["data"]["incident"]["status"] == "awaiting_approval", 200)
            inc_id = done["data"]["incident"]["id"]
            proposed = {m["data"]["action"]["id"]: m["data"]["action"] for m in seen if m["type"] == "action.proposed"}
            types = sorted(a["type"] for a in proposed.values())
            assert types.count("dispatch_unit") == 2 and types.count("set_route") == 2 and "close_road" in types
            assert all(a["status"] == "awaiting_operator" and all(c["ok"] for c in a["checks"]) for a in proposed.values())
            kinds = {(m["data"]["sender"], m["data"]["recipient"], m["data"]["kind"]) for m in seen if m["type"] == "agent.message"}
            assert ("emergency", "routing", "request") in kinds and ("routing", "emergency", "report") in kinds
            assert ("emergency", "coordinator", "propose") in kinds and ("routing", "coordinator", "propose") in kinds
            assert ("traffic", "coordinator", "propose") in kinds
            # Nothing was executed before approval.
            assert not any(m["type"] == "action.execute" for m in seen)

            ws.send_json({"type": "action.decide", "data": {"incident_id": inc_id, "decision": "approve"}})
            executed, failed, executes = set(), {}, []
            for _ in range(400):
                m = ws.receive_json()
                if m["type"] == "action.execute":
                    executes.append(m["data"])
                    ws.send_json({"type": "action.ack", "data": {"action_id": m["data"]["action_id"], "ok": True, "detail": "applied"}})
                elif m["type"] == "action.executed":
                    executed.add(m["data"]["action"]["id"])
                elif m["type"] == "action.failed":
                    failed[m["data"]["action"]["id"]] = m["data"]["note"]
                if len(executed) + len(failed) == len(proposed):
                    break
            assert not failed, failed
            dispatch = [e for e in executes if e["type"] == "dispatch"]
            assert {e["unit"] for e in dispatch} == {"AMB-NEAR", "POL-1"}
            assert all(e["steps"] and e["dest"]["road"] == 4 for e in dispatch)
            assert any(e["type"] == "close_road" and e["road"] == 4 for e in executes)

            # The browser reports the ambulance on scene.
            # Travel time is reported in simulation seconds (the simulation may run faster than real time).
            ws.send_json({"type": "unit.event", "data": {"unit": "AMB-NEAR", "incident": inc_id, "event": "arrived", "sim_s": 33.5}})
            _, arrival = until(ws, lambda m: m["type"] == "incident.updated" and m["data"]["incident"]["status"] == "on_scene", 100)
            assert any('"actual_s": 33.5' in json.dumps(m) for m in arrival)
            # The assigned unit cannot be given to a second incident.
            ws.send_json({"type": "city.telemetry", "data": units_telemetry()})
            ws.send_json({"type": "incident.create", "data": {"type": "road_accident", "severity": 1,
                                                              "target": {"kind": "road", "id": "8", "x": 50, "z": 200}}})
            second, seen2 = until(ws, lambda m: m["type"] == "incident.updated" and m["data"]["incident"]["status"] in ("awaiting_approval", "awaiting_specialists"), 300)
            units2 = {m["data"]["action"]["params"].get("unit") for m in seen2 if m["type"] == "action.proposed" and m["data"]["action"]["type"] == "dispatch_unit"}
            assert "AMB-NEAR" not in units2 and units2 <= {"AMB-FAR"}

            # Closing releases everything through the executor.
            ws.send_json({"type": "incident.close", "data": {"id": inc_id}})
            released = []
            for _ in range(200):
                m = ws.receive_json()
                if m["type"] == "action.execute" and m["data"]["type"] == "release":
                    ws.send_json({"type": "action.ack", "data": {"action_id": m["data"]["action_id"], "ok": True}})
                if m["type"] == "action.released":
                    released.append(m["data"]["action"]["id"])
                if m["type"] == "incident.closed":
                    break
            assert set(executed) <= set(released)
        mem = client.get("/api/memory/emergency").json()
        assert any(e["key"].startswith("arrival:") for e in mem["episodic"])


def test_rejected_actions_are_never_executed(app):
    with TestClient(app) as client:
        with client.websocket_connect("/ws", headers=ORIGIN) as ws:
            ws.receive_json()
            ws.send_json({"type": "city.static", "data": grid_city()})
            until(ws, lambda m: m["type"] == "city.ack")
            ws.send_json({"type": "city.telemetry", "data": units_telemetry()})
            until(ws, lambda m: m["type"] == "telemetry.ack")
            ws.send_json({"type": "incident.create", "data": {"type": "road_accident", "severity": 1, "target": {"kind": "road", "id": "4"}}})
            done, _ = until(ws, lambda m: m["type"] == "incident.updated" and m["data"]["incident"]["status"] == "awaiting_approval", 200)
            inc_id = done["data"]["incident"]["id"]
            ws.send_json({"type": "action.decide", "data": {"incident_id": inc_id, "decision": "reject"}})
            rejected, seen = until(ws, lambda m: m["type"] == "agent.message" and m["data"]["sender"] == "operator", 100)
            assert not any(m["type"] == "action.execute" for m in seen)
        acts = client.get("/api/actions", params={"incident_id": inc_id}).json()
        assert acts and all(a["status"] == "rejected" and a["decided_by"] == "operator" for a in acts)


def test_no_execution_without_a_connected_simulation(app):
    """Approving through REST with no browser connected fails honestly instead of pretending."""
    with TestClient(app) as client:
        with client.websocket_connect("/ws", headers=ORIGIN) as ws:
            ws.receive_json()
            ws.send_json({"type": "city.static", "data": grid_city()})
            until(ws, lambda m: m["type"] == "city.ack")
            ws.send_json({"type": "city.telemetry", "data": units_telemetry()})
            until(ws, lambda m: m["type"] == "telemetry.ack")
            ws.send_json({"type": "incident.create", "data": {"type": "road_accident", "severity": 1, "target": {"kind": "road", "id": "4"}}})
            done, _ = until(ws, lambda m: m["type"] == "incident.updated" and m["data"]["incident"]["status"] == "awaiting_approval", 200)
            inc_id = done["data"]["incident"]["id"]
        # The simulation tab is gone now; telemetry is fresh enough, so only the adapter can refuse.
        client.post(f"/api/incidents/{inc_id}/actions/approve")
        acts = client.get("/api/actions", params={"incident_id": inc_id}).json()
        assert acts and all(a["status"] == "failed" for a in acts)
        assert any("no browser simulation" in str(a["result"]) for a in acts)
