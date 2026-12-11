"""Phase C: Knowledge Agent (RDF graph), Energy Agent, their policy rules, and the Evaluator Agent."""
import asyncio

import pytest
from fastapi.testclient import TestClient

from app.agents.emergency import EmergencyAgent
from app.agents.energy import EnergyAgent
from app.agents.evaluator import RULES as EVAL_RULES, EvaluatorAgent
from app.agents.knowledge import KnowledgeAgent, QueryError
from app.agents.routing import RoutingAgent
from app.bus import EventBus
from app.db import Database
from app.memory import MemoryHub
from app.models import Action, CityStatic, Incident, Location, Telemetry
from app.policy import PolicyGate, passed
from app.runtime import AgentRuntime
from app.state import CityState

from .conftest import grid_city
from .test_api import ORIGIN, until


def power_telemetry(dark=("P-01",), fed=None, backup=(), isolated=()):
    zones = [{"zone": z, "powered": z not in dark or z in (fed or {}), "faulted": z in dark, "fed_from": (fed or {}).get(z)}
             for z in ("P-01", "P-02")]
    return {"sim_time": 1, "vehicles": [], "signals": [{"id": "J-01", "phase": "NS"}], "closures": [],
            "power": {"zones": zones, "backup": list(backup), "isolated": list(isolated)}}


@pytest.fixture
def world(tmp_path):
    db = Database(tmp_path / "c.db")
    hub = MemoryHub(db)
    bus = EventBus(db)
    runtime = AgentRuntime(bus, hub)
    city = CityState()
    city.load_static(CityStatic.model_validate(grid_city()))
    city.ingest(Telemetry.model_validate(power_telemetry()))
    kg = KnowledgeAgent(city, runtime, hub.for_agent("knowledge"))
    kg.build()
    routing = RoutingAgent(city, hub.for_agent("routing"))
    energy = EnergyAgent(city, runtime, hub.for_agent("energy"), kg)
    emergency = EmergencyAgent(city, runtime, hub.for_agent("emergency"), routing)
    return {"city": city, "kg": kg, "energy": energy, "routing": routing, "emergency": emergency, "runtime": runtime, "bus": bus,
            "hub": hub}


def incident(city, kind, target_kind, target_id, iid="INC-0100"):
    from app.models import Target
    loc = city.resolve(Target(kind=target_kind, id=target_id))
    return Incident(id=iid, type=kind, location=loc, severity=3)


# ---------- Knowledge Agent ----------
def test_knowledge_graph_facts_and_rules(world):
    kg = world["kg"]
    stats = kg.stats()
    assert stats["power_zones"] == 2 and stats["tie_lines"] == 1 and stats["junctions"] == 1
    assert stats["safety_rules"] >= 9 and stats["triples"] > stats["ontology_triples"]
    # Class reasoning through rdfs:subClassOf: a hospital is a critical facility.
    assert [c["facility"] for c in kg.critical_in_zone("P-01")] == ["H-01"]
    assert kg.critical_in_zone("P-02") == []
    assert {"Hospital", "CriticalFacility", "Facility"} <= set(kg.facility_kind("H-01"))
    ties = kg.ties("P-01")
    assert len(ties) == 1 and ties[0]["neighbour"] == "P-02" and ties[0]["substation"] == "PS-02" and 200 < ties[0]["length"] < 260
    fire_rules = {r["rule"] for r in kg.rules_for(["building_fire"])}
    assert {"R1_IsolateBeforeWater", "R3_HospitalBackupBeforeIsolation", "R8_FireResponse", "R9_NoSubstationIsolation"} <= fire_rules
    assert "R2_HospitalBackupInOutage" not in fire_rules
    # Facts about an incident come from the graph, and the incident itself is added to it.
    inc = incident(world["city"], "power_outage", "power_zone", "P-01").model_dump()
    facts = kg.facts(inc)
    assert facts["zones"]["P-01"]["critical"][0]["name"] == "City Hospital"
    kg.add_incident(inc)
    assert kg.query("ASK { ?i a um:PowerOutage ; um:affectsZone ?z . ?z um:servedBy ?s }") == [{"answer": True}]


def test_knowledge_queries_are_read_only(world):
    kg = world["kg"]
    with pytest.raises(QueryError):
        kg.query("INSERT DATA { <urn:a> <urn:b> <urn:c> }")
    with pytest.raises(QueryError):
        kg.query("SELECT ?x WHERE { ?x ")
    before = kg.stats()["triples"]
    assert kg.stats()["triples"] == before


# ---------- Energy Agent ----------
def test_outage_backup_and_backfeed(world):
    city, energy = world["city"], world["energy"]
    inc = incident(city, "power_outage", "power_zone", "P-01").model_dump()
    facts = asyncio.run(world["kg"].ground(inc))
    proposals = asyncio.run(energy.propose(inc, facts))
    kinds = {p["type"]: p for p in proposals}
    assert kinds["backup_power"]["params"]["facility"] == "H-01"
    bf = kinds["backfeed_zone"]["params"]
    assert bf["zone"] == "P-01" and bf["from_zone"] == "P-02" and bf["tie"] == "P-01-P-02"

    # A source that already back-feeds another zone cannot be used again.
    city.ingest(Telemetry.model_validate(power_telemetry(dark=("P-01",), fed={"P-01": "P-02"})))
    again = asyncio.run(energy.propose({**inc, "id": "INC-0101"}, facts))
    assert not any(p["type"] == "backfeed_zone" for p in again)


def test_fire_isolation_rules(world):
    city, energy = world["city"], world["energy"]
    city.ingest(Telemetry.model_validate(power_telemetry(dark=())))
    hosp = incident(city, "building_fire", "building", "H-01").model_dump()
    facts = world["kg"].facts(hosp)
    props = asyncio.run(energy.propose(hosp, facts))
    assert [p["type"] for p in props] == ["backup_power", "isolate_power"] and props[1]["params"]["hospital"] is True
    # A substation on fire is never isolated by an agent (rule R9).
    sub = incident(city, "building_fire", "building", "PS-01", "INC-0102").model_dump()
    assert asyncio.run(energy.propose(sub, world["kg"].facts(sub))) == []
    # An ordinary building is isolated without a generator.
    bld = incident(city, "building_fire", "building", "B-2", "INC-0103").model_dump()
    assert [p["type"] for p in asyncio.run(energy.propose(bld, world["kg"].facts(bld)))] == ["isolate_power"]


def test_policy_gate_power_rules(world):
    city, energy, kg = world["city"], world["energy"], world["kg"]
    actions: list[Action] = []
    inc = incident(city, "building_fire", "building", "H-01")
    gate = PolicyGate(city, world["routing"], world["emergency"], lambda i: inc, lambda: actions, energy, kg)
    city.ingest(Telemetry.model_validate(power_telemetry(dark=())))

    def act(t, **params):
        a = Action(id=f"A-{len(actions)}", incident_id=inc.id, agent="energy", type=t, resource=t, params=params)
        actions.append(a)
        return a

    iso = act("isolate_power", target="H-01", name="City Hospital", zone="P-01", x=60, z=40, hospital=True)
    bad = {c["rule"] for c in gate.check(iso) if not c["ok"]}
    assert bad == {"hospital_backup_first"}     # no generator proposed yet
    backup = act("backup_power", facility="H-01", name="City Hospital", zone="P-01", reason="fire")
    backup.status = "awaiting_operator"
    assert passed(gate.check(backup)) and passed(gate.check(iso))          # proposal stage: a pending backup is enough
    assert not passed(gate.check(iso, execution=True))                      # execution: it must have run
    backup.status = "executed"
    assert passed(gate.check(iso, execution=True))
    # Never a substation, never a non-hospital generator.
    assert "not_substation" in {c["rule"] for c in gate.check(act("isolate_power", target="PS-01", name="S", zone="P-01", x=0, z=0, hospital=False)) if not c["ok"]}
    assert "is_hospital" in {c["rule"] for c in gate.check(act("backup_power", facility="S-01", name="School", zone="P-02", reason="x")) if not c["ok"]}
    # Back-feed: only into a dark zone, only from a healthy one.
    bf = act("backfeed_zone", zone="P-01", from_zone="P-02", from_substation="PS-02", tie="P-01-P-02", tie_m=240.0, buildings=1)
    assert "zone_dark" in {c["rule"] for c in gate.check(bf) if not c["ok"]}
    city.ingest(Telemetry.model_validate(power_telemetry(dark=("P-01",))))
    assert passed(gate.check(bf))
    city.ingest(Telemetry.model_validate(power_telemetry(dark=("P-01", "P-02"))))
    assert "source_healthy" in {c["rule"] for c in gate.check(bf) if not c["ok"]}


# ---------- Evaluator Agent ----------
def test_evaluator_arrivals_calibrate_routing(world, monkeypatch):
    ev = EvaluatorAgent(world["bus"], world["runtime"], world["hub"].for_agent("evaluator"), world["routing"])
    assert world["routing"].calibration == 1.0
    base = world["routing"].plan(0, 1, 0.5, 8, 50.0, [1, -1])["eta_s"]

    async def run():
        first = await ev.arrival("INC-1", "AMB-1", "ambulance", 40, 46, 40)
        assert first.verdict == "good" and first.verified and first.metrics["error_pct"] == 15.0
        assert world["routing"].calibration == 1.0      # needs three arrivals
        await ev.arrival("INC-1", "AMB-2", "ambulance", 40, 60, 40)
        await ev.arrival("INC-2", "AMB-3", "ambulance", 40, 100, 40)
    asyncio.run(run())
    assert world["routing"].calibration == 1.5          # median of 1.15, 1.5, 2.5
    scaled = world["routing"].plan(0, 1, 0.5, 8, 50.0, [1, -1])
    assert scaled["eta_raw_s"] == base and scaled["eta_s"] == round(base * 1.5, 1)
    # The factor is in procedural memory, so a new evaluator (after a restart) restores it.
    world["routing"].calibration = 1.0
    EvaluatorAgent(world["bus"], world["runtime"], world["hub"].for_agent("evaluator"), world["routing"])
    assert world["routing"].calibration == 1.5

    monkeypatch.setitem(EVAL_RULES, "timeout_min_s", 0.05)
    monkeypatch.setitem(EVAL_RULES, "timeout_factor", 0.0)

    async def timeout():
        ev.watch("INC-3", "AMB-9", "ambulance", 30)
        await asyncio.sleep(0.2)
    asyncio.run(timeout())
    late = [e for e in ev.evaluations.values() if e.trigger == "timeout"]
    assert len(late) == 1 and late[0].verdict == "poor" and late[0].subject == "ambulance AMB-9"


def test_evaluator_timeout_counts_simulation_time(world, monkeypatch):
    """A faster simulation reaches the timeout sooner; a paused one never times out while it is paused."""
    ev = EvaluatorAgent(world["bus"], world["runtime"], world["hub"].for_agent("evaluator"), world["routing"])
    monkeypatch.setitem(EVAL_RULES, "timeout_min_s", 1.0)
    monkeypatch.setitem(EVAL_RULES, "timeout_factor", 0.0)
    clock = {"t": 0.0, "rate": 0.0}

    def sim():
        clock["t"] += clock["rate"]
        return clock["t"]
    ev.sim_clock = sim

    async def run(rate, unit):
        clock["rate"] = rate
        ev.watch("INC-9", unit, "ambulance", 1.0)
        await asyncio.sleep(1.3)
    asyncio.run(run(0.0, "AMB-P"))      # paused: no simulation time passes
    assert not [e for e in ev.evaluations.values() if e.trigger == "timeout"]
    asyncio.run(run(5.0, "AMB-F"))      # fast: 5 simulated seconds per check
    late = [e for e in ev.evaluations.values() if e.trigger == "timeout"]
    assert len(late) == 1 and late[0].subject == "ambulance AMB-F"


# ---------- End to end over the WebSocket ----------
def test_outage_response_end_to_end(app):
    with TestClient(app) as client:
        with client.websocket_connect("/ws", headers=ORIGIN) as ws:
            hello = ws.receive_json()
            assert all(a["implemented"] for a in hello["data"]["agents"])
            ws.send_json({"type": "city.static", "data": grid_city()})
            ack, _ = until(ws, lambda m: m["type"] == "city.ack")
            assert ack["data"]["knowledge"]["tie_lines"] == 1
            ws.send_json({"type": "city.telemetry", "data": power_telemetry(dark=())})
            until(ws, lambda m: m["type"] == "telemetry.ack")
            ws.send_json({"type": "incident.create", "data": {"type": "power_outage", "severity": 3, "target": {"kind": "power_zone", "id": "P-01"}}})
            # The browser darkens the zone when it sees the incident; its telemetry then shows the fault.
            until(ws, lambda m: m["type"] == "incident.created")
            ws.send_json({"type": "city.telemetry", "data": power_telemetry(dark=("P-01",))})
            done, seen = until(ws, lambda m: m["type"] == "incident.updated" and m["data"]["incident"]["status"] == "awaiting_approval", 300)
            inc = done["data"]["incident"]
            assert {"energy", "knowledge"} <= set(inc["required_agents"])
            assert "Hospitals on backup during an outage" in inc["summary"]
            proposed = {m["data"]["action"]["type"] for m in seen if m["type"] == "action.proposed"}
            assert proposed == {"backup_power", "backfeed_zone"}

            ws.send_json({"type": "action.decide", "data": {"incident_id": inc["id"], "decision": "approve"}})
            applied = []
            for _ in range(300):
                m = ws.receive_json()
                if m["type"] == "action.execute":
                    applied.append(m["data"]["type"])
                    if m["data"]["type"] == "backup_power":   # the browser's telemetry shows the generator running
                        ws.send_json({"type": "city.telemetry", "data": power_telemetry(dark=("P-01",), backup=("H-01",))})
                    ws.send_json({"type": "action.ack", "data": {"action_id": m["data"]["action_id"], "ok": True, "detail": "applied"}})
                if m["type"] == "incident.updated" and m["data"]["incident"]["status"] == "stabilised":
                    break
            assert applied == ["backup_power", "backfeed_zone"]

            ws.send_json({"type": "incident.close", "data": {"id": inc["id"]}})
            for _ in range(300):
                m = ws.receive_json()
                if m["type"] == "action.execute" and m["data"]["type"] == "release":
                    ws.send_json({"type": "action.ack", "data": {"action_id": m["data"]["action_id"], "ok": True}})
                if m["type"] == "evaluation.created":
                    evaluation = m["data"]["evaluation"]
                    break
            assert evaluation["trigger"] == "close" and evaluation["verdict"] == "good"
            assert evaluation["metrics"]["executed"] == 2 and evaluation["metrics"]["power_restored_s"] is not None
        rest = client.get("/api/evaluations", params={"incident_id": inc["id"]}).json()
        assert rest["evaluations"][0]["id"] == evaluation["id"]
        k = client.get("/api/knowledge").json()
        assert k["stats"]["incidents"] >= 1 and any(r["rule"] == "R4_RestoreByBackfeed" for r in k["safety_rules"])
        q = client.post("/api/knowledge/query", json={"query": "SELECT ?z WHERE { ?z a um:PowerZone } ORDER BY ?z"}).json()
        assert [r["z"] for r in q["rows"]] == ["P-01", "P-02"]
        assert client.post("/api/knowledge/query", json={"query": "DELETE WHERE { ?s ?p ?o }"}).status_code == 400
        assert "um:TieLine" in client.get("/api/knowledge/graph.ttl").text
