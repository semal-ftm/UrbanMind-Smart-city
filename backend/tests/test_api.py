import time

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from .conftest import grid_city, telemetry

ORIGIN = {"origin": "http://127.0.0.1:8080"}


def until(ws, predicate, limit=80):
    seen = []
    for _ in range(limit):
        msg = ws.receive_json()
        seen.append(msg)
        if predicate(msg):
            return msg, seen
    raise AssertionError(f"event not received; saw {[m['type'] for m in seen]}")


def test_health_and_agents(app):
    with TestClient(app) as client:
        health = client.get("/api/health").json()
        assert health["status"] == "ok" and health["city_loaded"] is False and health["llm"]["available"] is False
        agents = client.get("/api/agents").json()
        assert len(agents) == 8
        assert all(a["implemented"] for a in agents)   # Phase C: all eight agents
        assert all(a["status"] == "idle" for a in agents)


def test_incident_before_city_is_rejected(app):
    with TestClient(app) as client:
        r = client.post("/api/incidents", json={"type": "building_fire", "target": {"kind": "building", "id": "H-01"}})
        assert r.status_code == 422


def test_websocket_flow(app):
    with TestClient(app) as client:
        with client.websocket_connect("/ws", headers=ORIGIN) as ws:
            hello = ws.receive_json()
            assert hello["type"] == "hello" and len(hello["data"]["agents"]) == 8
            ws.send_json({"type": "city.static", "data": grid_city(), "ref": 1})
            ack, _ = until(ws, lambda m: m["type"] == "city.ack")
            assert ack["data"]["roads"] == 12 and ack["data"]["intersections"] == 9
            ws.send_json({"type": "city.telemetry", "data": telemetry(), "ref": 2})
            tack, _ = until(ws, lambda m: m["type"] == "telemetry.ack")
            assert tack["data"]["version"] == ack["data"]["version"] + 1

            ws.send_json({"type": "incident.create", "ref": 3,
                          "data": {"type": "road_accident", "target": {"kind": "road", "id": "4"}, "severity": 4}})
            created, _ = until(ws, lambda m: m["type"] == "incident.created")
            inc = created["data"]["incident"]
            assert inc["id"] == "INC-0001" and inc["location"]["road_id"] == 4
            assert created["data"]["detection"]["simulated"] is True
            assert created["data"]["detection"]["telemetry"]["vehicles"] == 6
            # No emergency units in this telemetry: the Traffic Agent still proposes closing the blocked road
            # (a detour exists in the grid), so the incident waits for operator approval.
            done, seen = until(ws, lambda m: m["type"] == "incident.updated" and m["data"]["incident"]["status"] == "awaiting_approval")
            proposed = [m["data"]["action"] for m in seen if m["type"] == "action.proposed"]
            assert [a["type"] for a in proposed] == ["close_road"] and proposed[0]["params"]["road"] == 4
            final = done["data"]["incident"]
            assert final["required_agents"] == ["traffic", "routing", "emergency", "knowledge"]
            assert final["summary_source"] == "template"
            statuses = {(m["data"]["name"], m["data"]["status"]) for m in seen if m["type"] == "agent.status"}
            assert ("coordinator", "completed") in statuses and ("traffic", "completed") in statuses
            assert ("knowledge", "completed") in statuses
            assert not any(n == "energy" for n, _ in statuses)  # not needed for a road accident
            # The Knowledge Agent grounded the accident in the graph and found the rules for it.
            grounded = [m for m in seen if m["type"] == "agent.message" and m["data"]["sender"] == "knowledge"]
            assert grounded and "R7_MedicalResponse" in grounded[0]["data"]["data"]["rules"]

            # The same accident again is suppressed as a duplicate.
            ws.send_json({"type": "incident.create", "ref": 4,
                          "data": {"type": "road_accident", "target": {"kind": "road", "id": "4"}}})
            dup, _ = until(ws, lambda m: m["type"] == "incident.duplicate")
            assert dup["data"]["incident"]["id"] == "INC-0001" and len(dup["data"]["incident"]["observations"]) == 2

            # Unknown targets are refused.
            ws.send_json({"type": "incident.create", "ref": 5, "data": {"type": "building_fire", "target": {"kind": "building", "id": "ZZZ"}}})
            err, _ = until(ws, lambda m: m["type"] == "error")
            assert "does not exist" in err["data"]["message"]

        # REST views of the same state.
        detail = client.get("/api/incidents/INC-0001").json()
        assert any(e["type"] == "tool.call" for e in detail["timeline"])
        mem = client.get("/api/memory/coordinator", params={"incident_id": "INC-0001"}).json()
        assert mem["working"]["required"] == ["traffic", "routing", "emergency", "knowledge"]
        assert any(r["key"] == "activation_rules" for r in mem["procedural"])
        assert any(r["key"] == "city_summary" for r in mem["semantic"])
        vision_mem = client.get("/api/memory/vision").json()
        assert len(vision_mem["episodic"]) == 2
        closed = client.post("/api/incidents/INC-0001/close").json()
        assert closed["status"] == "closed"


def test_compound_emergency_components(app):
    with TestClient(app) as client:
        with client.websocket_connect("/ws", headers=ORIGIN) as ws:
            ws.receive_json()
            ws.send_json({"type": "city.static", "data": grid_city()})
            until(ws, lambda m: m["type"] == "city.ack")
        r = client.post("/api/incidents", json={"type": "compound", "target": {"kind": "building", "id": "H-01"}})
        assert r.status_code == 201
        inc = r.json()["incident"]
        assert [c["type"] for c in inc["components"]] == ["building_fire", "road_accident", "power_outage"]
        # The Energy Agent waits up to 3 s for telemetry to show the outage (none is sent here).
        for _ in range(100):
            state = client.get(f"/api/incidents/{inc['id']}").json()["incident"]
            if state["status"] != "coordinating" and state["status"] != "detected":
                break
            time.sleep(0.1)
        assert set(state["required_agents"]) == {"traffic", "routing", "emergency", "energy", "knowledge"}


def test_websocket_rejects_foreign_origin(app):
    with TestClient(app) as client:
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect("/ws", headers={"origin": "http://evil.example"}) as ws:
                ws.receive_json()
