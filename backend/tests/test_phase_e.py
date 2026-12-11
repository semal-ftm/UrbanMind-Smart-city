"""Phase E: beliefs, reasoning (deductive / inductive / abductive), ontology inference, dynamic KG, RAG, MCP, KEA,
structured messages, swarm controllers and adaptive activation."""
import asyncio
import time

import pytest
from fastapi.testclient import TestClient

from app.agents.knowledge import KnowledgeAgent
from app.agents.registry import SPECS, SYSTEM_TYPE
from app.beliefs import BeliefHub
from app.bus import EventBus
from app.config import Settings
from app.db import Database
from app.main import create_app
from app.memory import MemoryHub
from app.models import CityStatic, Incident, Target, Telemetry
from app.rag import RagStore
from app.reasoning import Abducer, JunctionDelayLearner, PatternCounter, RuleEngine, routing_rules, traffic_rules
from app.runtime import AgentRuntime
from app.state import CityState

from .conftest import grid_city, telemetry
from .test_api import ORIGIN, until


@pytest.fixture
def app_e(tmp_path):
    return create_app(Settings(database_path=tmp_path / "e.db", allowed_origins=("http://127.0.0.1:8080",),
                               rag_embedder="hashing", swarm_mode="off", mcp_http=True))


def run(coro):
    return asyncio.get_event_loop().run_until_complete(coro) if False else asyncio.run(coro)


# ---------- agent taxonomy ----------
def test_agent_types_follow_the_course_taxonomy():
    expected = {"vision": "Model-Based Reflex", "traffic": "Utility-Based", "emergency": "Goal-Based", "energy": "Model-Based Reflex",
                "routing": "Goal-Based", "knowledge": "Knowledge Enhanced Agent (KEA)", "coordinator": "Hierarchical", "evaluator": "Learning"}
    assert {n: s.agent_type for n, s in SPECS.items()} == expected
    assert SYSTEM_TYPE == "Adaptive Hierarchical Multi-Agent System"
    for s in SPECS.values():
        c = s.contract()
        assert all(c[k] for k in ("inputs", "outputs", "activation", "reasoning", "memory", "beliefs", "rules", "communication",
                                  "decision_logic", "justification")), s.name


# ---------- reasoning engines ----------
def test_deductive_forward_chaining_blocked_road_is_excluded():
    engine = RuleEngine(routing_rules())
    derived, trace = engine.run({("road:7", "blocked", True), ("road:7", "used_by_route", "AMB-1"), ("road:8", "used_by_route", "AMB-2")})
    assert ("road:7", "excluded", True) in derived
    assert ("AMB-1", "needs_alternative", True) in derived and ("AMB-2", "needs_alternative", True) not in derived
    assert [t["rule"] for t in trace] == ["RT1", "RT2"]          # chained: RT2 fires on RT1's conclusion


def test_traffic_rules_density_to_signal_adjustment():
    derived, _ = RuleEngine(traffic_rules(4.0)).run({("road:3", "density", 6.5), ("road:3", "controlled_by", "J-01"),
                                                     ("road:4", "density", 1.0), ("road:4", "controlled_by", "J-02")})
    assert ("J-01", "adjust_signal", "road:3") in derived and not any(c[0] == "J-02" for c in derived)


def test_inductive_junction_penalty_needs_repeated_evidence_and_is_bounded():
    l = JunctionDelayLearner()
    l.observe(["J-01", "J-02"], predicted_s=60, actual_s=100)           # 20 s extra each
    assert l.penalty("J-01") == 0.0                                       # one sample is not a pattern
    l.observe(["J-01"], predicted_s=60, actual_s=90)
    assert 0 < l.penalty("J-01") <= 30
    for _ in range(10):
        l.observe(["J-01"], 10, 500)
    assert l.penalty("J-01") == 30.0                                      # bounded
    p = PatternCounter(min_obs=3, min_ratio=0.5)
    for hit in (True, False, True):
        p.observe("4:08", hit)
    assert p.pattern("4:08") and not p.pattern("5:08")


def test_abduction_ranks_explanations_and_requires_verification():
    a = Abducer()
    ranked = a.score(["smoke", "heat"], ["building_fire", "road_accident", "power_outage"])
    assert ranked[0]["hypothesis"] == "building_fire" and ranked[0]["posterior"] > 0.9
    # Smoke + stopped traffic, but the simulator shows free-flowing traffic: the stopped-traffic cue is dropped.
    r = a.explain(["smoke", "stopped_traffic"], lambda c: False if c == "stopped_traffic" else None,
                  ["building_fire", "road_accident"])
    assert r["checks"]["stopped_traffic"] is False and r["decision"] == "request_more_information"   # nothing verified
    # Dark signals verified by the simulator: the outage is confirmed.
    r2 = a.explain(["dark_signals", "dark_buildings"], lambda c: True, ["power_outage", "road_accident", "traffic_congestion"])
    assert r2["decision"] == "confirm" and r2["best"]["hypothesis"] == "power_outage"


# ---------- beliefs ----------
def test_belief_revision_history_and_verification():
    async def go():
        hub = BeliefHub()
        closed = {41}
        hub.verifiers["blocked"] = lambda s: int(s.split(":")[1]) in closed
        bb = hub.of("routing")
        await bb.revise("road:41", "blocked", False, source="vision", reason="initial", status="unverified", reasoning="told")
        assert len(bb.history) == 1 and bb.history[0].previous is None
        assert await bb.verify("road:41", "blocked") is False            # contradicted by the simulator
        b = bb.get("road:41", "blocked")
        assert b.value is True and b.status == "verified" and b.kind == "fact"
        assert bb.history[-1].previous["value"] is False and "contradicted" in bb.history[-1].reason
        snap = bb.snapshot()
        assert snap["facts"] and {"previous", "updated", "reason"} <= set(snap["history"][-1])
    run(go())


# ---------- ontology + dynamic KG ----------
@pytest.fixture
def kg(tmp_path):
    db = Database(tmp_path / "k.db")
    hub = MemoryHub(db)
    rt = AgentRuntime(EventBus(db), hub)
    city = CityState()
    city.load_static(CityStatic.model_validate(grid_city()))
    k = KnowledgeAgent(city, rt, hub.for_agent("knowledge"))
    k.build()
    return k, city


def test_owl_rl_infers_hospital_at_risk(kg):
    k, city = kg
    loc = city.resolve(Target(kind="building", id="B-2"))                 # an office in zone P-01, which supplies H-01
    k.add_incident(Incident(id="INC-0007", type="building_fire", location=loc).model_dump())
    inf = k.infer()
    assert inf["engine"].startswith("owlrl") and inf["owl_inferred_triples"] > 0
    hit = [r for r in inf["critical_at_risk"] if r["facility"] == "H-01"]
    assert hit and hit[0]["incident"] == "INC-0007" and "P-01 SUPPLIES H-01" in hit[0]["chain"]
    # Closing the incident removes its AFFECTS link, so the inference no longer holds.
    k.note_closed("INC-0007")
    assert not [r for r in k.infer()["critical_at_risk"] if r["incident"] == "INC-0007"]


def test_dynamic_kg_relations(kg):
    k, city = kg
    loc = city.resolve(Target(kind="road", id="4"))
    k.add_incident(Incident(id="INC-0008", type="road_accident", location=loc).model_dump())
    k.note_dispatch("INC-0008", "AMB-1", "hospital")
    k.note_power("P-02", False)
    view = k.graph_view()
    rels = {(e["from"], e["rel"], e["to"]) for e in view["edges"]}
    assert ("incident/INC-0008", "BLOCKS", "road/4") in rels
    assert ("unit/AMB-1", "RESPONDS_TO", "incident/INC-0008") in rels
    assert any(r == "CONNECTS_TO" for _, r, _ in rels) and any(r == "REQUIRES" for _, r, _ in rels)
    inf = k.infer()
    assert "4" in inf["blocked_roads"] and "P-02" in inf["dark_zones"]
    assert view["changes"] and view["revision"] > 1


# ---------- RAG ----------
def test_rag_retrieves_with_provenance():
    store = RagStore("hashing")
    info = store.build()
    assert info["chunks"] >= 15 and info["by_provenance"].get("curated-synthetic")
    hits = store.search("isolate electricity before water on a burning building", k=3)
    assert hits and hits[0]["provenance"] == "curated-synthetic" and hits[0]["ref"].endswith(".md")
    assert any("water" in h["text"].lower() for h in hits)


# ---------- MCP, KEA, messages, beliefs, symptoms: end to end ----------
def _city(ws):
    ws.receive_json()
    ws.send_json({"type": "city.static", "data": grid_city()})
    until(ws, lambda m: m["type"] == "city.ack")
    ws.send_json({"type": "city.telemetry", "data": telemetry()})
    until(ws, lambda m: m["type"] == "telemetry.ack")


def test_mcp_server_tools_validation_permissions_and_logging(app_e):
    with TestClient(app_e) as client:
        with client.websocket_connect("/ws", headers=ORIGIN) as ws:
            _city(ws)
        tools = client.get("/api/mcp/tools").json()
        names = {t["name"] for t in tools["tools"]}
        assert names == {"get_city_state", "get_traffic_status", "get_incident_details", "get_available_emergency_units",
                         "get_power_zone_status", "query_knowledge_graph", "query_ontology", "retrieve_emergency_guidelines",
                         "retrieve_previous_incidents", "search_knowledge_repository"}
        assert all(t["input_schema"]["type"] == "object" for t in tools["tools"])
        ok = client.post("/api/mcp/call", json={"tool": "get_traffic_status", "args": {"road_id": 4}, "as_agent": "traffic"}).json()
        assert ok["ok"] and ok["result"]["roads"][0]["vehicles"] == 6
        bad = client.post("/api/mcp/call", json={"tool": "get_traffic_status", "args": {"top": 99}, "as_agent": "traffic"}).json()
        assert not bad["ok"] and "validation" in bad["error"]
        denied = client.post("/api/mcp/call", json={"tool": "query_knowledge_graph", "args": {"sparql": "SELECT ?z WHERE { ?z a um:PowerZone }"},
                                                    "as_agent": "vision"}).json()
        assert not denied["ok"] and "permission denied" in denied["error"]
        allowed = client.post("/api/mcp/call", json={"tool": "query_knowledge_graph", "args": {"sparql": "SELECT ?z WHERE { ?z a um:PowerZone }"},
                                                     "as_agent": "knowledge"}).json()
        assert allowed["ok"] and allowed["result"]["count"] == 2
        calls = client.get("/api/mcp/calls").json()
        assert any(c["client"] == "vision" and not c["ok"] for c in calls) and any(c["client"] == "knowledge" and c["ok"] for c in calls)
        # The streamable HTTP transport is mounted for external MCP clients.
        r = client.post("/mcp/", json={"jsonrpc": "2.0", "id": 1, "method": "initialize",
                                       "params": {"protocolVersion": "2025-06-18", "capabilities": {},
                                                  "clientInfo": {"name": "test-client", "version": "1"}}},
                        headers={"Accept": "application/json, text/event-stream", "Content-Type": "application/json", "Host": "127.0.0.1:8000"})
        assert r.status_code == 200 and "urbanmind-x" in r.text


def test_kea_selects_sources_and_answers_from_evidence(app_e):
    with TestClient(app_e) as client:
        with client.websocket_connect("/ws", headers=ORIGIN) as ws:
            _city(ws)
        res = client.post("/api/kea/ask", json={"question": "What should be done before water is used on a burning building?"}).json()
        assert "procedure" in res["intents"] and res["plan"][0]["tool"] == "retrieve_emergency_guidelines"
        assert res["mcp_calls"][0]["ok"] and res["evidence"] and res["answer_source"] == "template"
        assert "[1, project guidance]" in res["answer"]
        live = client.post("/api/kea/ask", json={"question": "Which ambulance units are available now?"}).json()
        assert [s["tool"] for s in live["plan"]] == ["get_available_emergency_units"] and live["evidence"][0]["provenance"] == "live-simulation"
        risk = client.post("/api/kea/ask", json={"question": "Is any critical facility at risk?"}).json()
        assert any(s["tool"] == "query_ontology" for s in risk["plan"])


def test_messages_beliefs_and_reasoning_traces_in_a_fire(app_e):
    with TestClient(app_e) as client:
        with client.websocket_connect("/ws", headers=ORIGIN) as ws:
            _city(ws)
            ws.send_json({"type": "incident.create", "data": {"type": "building_fire", "target": {"kind": "building", "id": "B-2"}}})
            done, seen = until(ws, lambda m: m["type"] == "incident.updated" and m["data"]["incident"]["status"] in ("awaiting_approval", "coordinating", "awaiting_specialists")
                               and m["data"]["incident"].get("summary"), limit=600)
            inc = done["data"]["incident"]
            # Adaptive activation for a fire in a power zone: Emergency, Routing, Traffic + Energy + Knowledge.
            assert set(inc["required_agents"]) == {"emergency", "routing", "traffic", "energy", "knowledge"}
            msgs = [m["data"] for m in seen if m["type"] == "agent.message"]
            assert msgs and all({"performative", "priority", "evidence", "state_version", "mechanism"} <= set(m) for m in msgs)
            assert {"INFORM", "REQUEST"} <= {m["performative"] for m in msgs}
            kmsg = next(m for m in msgs if m["sender"] == "knowledge")
            assert "H-01" in kmsg["data"]["at_risk"] and kmsg["mechanism"] == "shared_knowledge"
            traces = [m["data"] for m in seen if m["type"] == "reasoning.trace"]
            assert {"coordinator", "emergency", "energy"} <= {t["agent"] for t in traces}
            assert any(c["data"]["client"] == "knowledge" for c in [m for m in seen if m["type"] == "mcp.call"])
        kv = client.get("/api/kg/view").json()
        assert any(n["at_risk"] for n in kv["nodes"])


def test_closure_updates_beliefs_and_publish_subscribe(app_e):
    with TestClient(app_e) as client:
        with client.websocket_connect("/ws", headers=ORIGIN) as ws:
            _city(ws)
            t = telemetry()
            t["closures"] = [5]
            ws.send_json({"type": "city.telemetry", "data": t})
            msg, seen = until(ws, lambda m: m["type"] == "agent.message" and m["data"].get("topic") == "road.blocked")
            assert msg["data"]["performative"] == "ALERT" and msg["data"]["mechanism"] == "publish_subscribe"
            until(ws, lambda m: m["type"] == "reasoning.trace" and m["data"]["agent"] == "routing")
        b = client.get("/api/beliefs/routing").json()
        fact = next(x for x in b["facts"] if x["subject"] == "road:5")
        assert fact["value"] is True and fact["status"] == "verified"      # told by Vision, then verified
        assert any(h["reason"].startswith("told by") for h in b["history"])
        assert client.get("/api/beliefs/vision").json()["facts"]


def test_symptoms_ask_for_more_information_or_confirm(app_e):
    with TestClient(app_e) as client:
        with client.websocket_connect("/ws", headers=ORIGIN) as ws:
            _city(ws)
            # Smoke alone at a building: nothing the simulator can verify -> ask for more information, no incident.
            ws.send_json({"type": "symptoms.report", "data": {"target": {"kind": "building", "id": "B-1"}, "cues": ["smoke"]}})
            res, _ = until(ws, lambda m: m["type"] == "symptoms.result")
            assert res["data"]["status"] == "need_more_information"
            # Stopped traffic + collision sound on road 4 (6 nearly stopped vehicles in telemetry): verified -> incident.
            ws.send_json({"type": "symptoms.report", "data": {"target": {"kind": "road", "id": "4"}, "cues": ["collision_sound", "stopped_traffic"]}})
            res2, _ = until(ws, lambda m: m["type"] == "symptoms.result")
            assert res2["data"]["status"] == "confirmed" and res2["data"]["incident"]["type"] == "road_accident"
            assert "stopped_traffic" in res2["data"]["abduction"]["supporting_verified_cues"]


def test_swarm_controllers_are_local_and_safe(app_e):
    with TestClient(app_e) as client:
        with client.websocket_connect("/ws", headers=ORIGIN) as ws:
            _city(ws)
        r = client.post("/api/swarm/tick", json={"apply": False}).json()
        c = r["controllers"][0]
        assert c["junction"] == "J-01" and 10 <= c["proposal_ns"] <= 26 and c["rule"].startswith("max-pressure")
        assert "total_queue" in r and r["history"]
        s = client.app.state.svc
        t = Telemetry.model_validate({**telemetry(), "signals": [{"id": "J-01", "phase": "NS", "mode": "priority"}]})
        s.state.ingest(t)
        r2 = client.post("/api/swarm/tick", json={"apply": True}).json()
        assert r2["controllers"][0]["skipped"] == "under priority control" and not r2["controllers"][0]["applied"]
