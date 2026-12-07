import asyncio

import pytest

from app.agents.coordinator import CoordinatorAgent, resolve_conflicts
from app.agents.vision import CctvSource, VisionAgent
from app.bus import EventBus
from app.config import Settings
from app.db import Database
from app.llm import LLMProvider
from app.memory import MemoryHub
from app.models import CityStatic, Incident, Observation, Target, Telemetry
from app.runtime import AgentRuntime
from app.state import CityState, UnknownTarget

from .conftest import grid_city, telemetry


@pytest.fixture
def city():
    s = CityState()
    s.load_static(CityStatic.model_validate(grid_city()))
    return s


@pytest.fixture
def hub(tmp_path):
    return MemoryHub(Database(tmp_path / "m.db"))


def obs(city, kind, target, n=1):
    return Observation(id=f"OBS-{n}", kind=kind, location=city.resolve(target))


def test_city_graph_and_targets(city):
    summary = city.summary()
    assert summary["roads"] == 12 and summary["intersections"] == 9 and summary["graph_components"] == 1
    loc = city.resolve(Target(kind="building", id="H-01"))
    assert loc.name == "City Hospital" and loc.zone == "P-01" and loc.facility_type == "hospital"
    assert city.resolve(Target(kind="building", id="B-1")).zone == "P-01"  # nearer PS-01 than PS-02
    assert city.resolve(Target(kind="road", id="4")).road_id == 4
    # A clicked point on the road becomes the incident location; a point far away is refused.
    on_road = city.resolve(Target(kind="road", id="4", x=30, z=103))
    assert (on_road.x, on_road.z) == (30, 100)
    with pytest.raises(UnknownTarget):
        city.resolve(Target(kind="road", id="4", x=30, z=180))
    with pytest.raises(UnknownTarget):
        city.resolve(Target(kind="road", id="999"))
    with pytest.raises(UnknownTarget):
        city.resolve(Target(kind="building", id="nope"))


def test_road_load(city):
    city.ingest(Telemetry.model_validate(telemetry(road=4, count=5, speed=1.0)))
    load = city.road_load(4)
    assert load["vehicles"] == 5 and load["mean_speed_mps"] == 1.0 and load["density_per_100m"] == 5.0
    assert city.road_load(3)["vehicles"] == 0


def test_vision_dedupes_same_place(city, hub):
    vision = VisionAgent(city, hub.for_agent("vision"))
    first = obs(city, "building_fire", Target(kind="building", id="H-01"))
    det = vision.detect(first, [])
    assert det.is_new and det.simulated
    active = [Incident(id="INC-0001", type="building_fire", location=first.location)]
    again = vision.detect(obs(city, "building_fire", Target(kind="building", id="H-01"), 2), active)
    assert again.duplicate_of == "INC-0001"
    other_type = vision.detect(obs(city, "power_outage", Target(kind="power_zone", id="P-01"), 3), active)
    assert other_type.is_new
    assert len(hub.for_agent("vision").episodes()) == 3


def test_vision_congestion_uses_live_telemetry_and_learned_baseline(city, hub):
    vision = VisionAgent(city, hub.for_agent("vision"))
    city.ingest(Telemetry.model_validate(telemetry(road=4, count=6, speed=0.2)))
    vision.learn()
    det = vision.detect(obs(city, "traffic_congestion", Target(kind="road", id="4")), [])
    assert det.telemetry["vehicles"] == 6 and det.telemetry_supports is True
    # Once the baseline has learned that six vehicles is normal for this road, the same count is not unusual.
    for _ in range(400):
        vision.learn()
    det = vision.detect(obs(city, "traffic_congestion", Target(kind="road", id="4"), 2), [])
    assert det.telemetry["baseline_vehicles"] > 5 and det.telemetry_supports is False
    # An empty road never supports congestion.
    city.ingest(Telemetry.model_validate(telemetry(road=4, count=0)))
    det = vision.detect(obs(city, "traffic_congestion", Target(kind="road", id="7"), 3), [])
    assert det.telemetry_supports is False


def test_cctv_interface_is_not_faked():
    with pytest.raises(NotImplementedError):
        CctvSource("CAM-1", "rtsp://example", "J-01").poll()


def test_conflict_resolution_is_deterministic():
    plan = resolve_conflicts([
        {"id": "a", "resource": "unit:AMB-1", "priority": 2, "utility": 0.4},
        {"id": "b", "resource": "unit:AMB-1", "priority": 2, "utility": 0.9},
        {"id": "c", "resource": "signal:J-01", "priority": 1, "utility": 0.1},
    ])
    assert [p["id"] for p in plan["selected"]] == ["c", "b"]
    assert plan["rejected"][0]["id"] == "a"
    assert resolve_conflicts([]) == {"selected": [], "rejected": [], "proposal_count": 0}


def run_coordinator(city, hub, kind, target, severity=3, detection=None):
    bus = EventBus(hub.db)
    runtime = AgentRuntime(bus, hub)
    coord = CoordinatorAgent(city, runtime, hub.for_agent("coordinator"), LLMProvider(Settings()))
    loc = city.resolve(target)
    incident = Incident(id="INC-0007", type=kind, location=loc, severity=severity).model_dump()
    result = asyncio.run(coord.run(incident, detection or {"telemetry_supports": None}))
    return coord, result, bus


def test_coordinator_activates_only_needed_specialists(city, hub):
    _, light, _ = run_coordinator(city, hub, "traffic_congestion", Target(kind="road", id="4"), severity=1)
    assert light["required"] == ["traffic"]
    _, heavy, _ = run_coordinator(city, hub, "traffic_congestion", Target(kind="road", id="4"), severity=4)
    assert heavy["required"] == ["traffic", "routing"]
    # P-01 supplies the hospital, and J-01 (100,100) is nearer PS-01 (20,20) than PS-02 (190,190).
    _, outage, _ = run_coordinator(city, hub, "power_outage", Target(kind="power_zone", id="P-01"))
    assert set(outage["required"]) == {"energy", "knowledge", "traffic", "emergency"}
    _, outage2, _ = run_coordinator(city, hub, "power_outage", Target(kind="power_zone", id="P-02"))
    assert set(outage2["required"]) == {"energy", "knowledge"}


def test_coordinator_defers_unimplemented_agents_without_inventing_proposals(city, hub):
    coord, result, bus = run_coordinator(city, hub, "building_fire", Target(kind="building", id="H-01"))
    assert result["plan"]["proposal_count"] == 0 and result["plan"]["selected"] == []
    assert {d["agent"] for d in result["delegations"]} == set(result["required"])
    assert all(d["status"] == "deferred" for d in result["delegations"])
    assert result["summary_source"] == "template" and "no response actions have been proposed" in result["summary"]
    # Working memory comes from the LangGraph checkpoint for this incident.
    working = asyncio.run(coord.read_working("INC-0007"))
    assert working["working"]["vision"]["location"]["id"] == "H-01"
    assert working["working"]["coordinator"]["required"] == result["required"]
    types = [e["type"] for e in bus.recent]
    assert "agent.message" in types and "tool.call" in types
