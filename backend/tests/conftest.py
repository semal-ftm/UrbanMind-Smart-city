import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402


def grid_city() -> dict:
    """A 3x3 grid of 100 m roads, two power zones, a hospital, a signal junction and two buildings."""
    roads, rid = [], 0
    for i in range(3):
        for j in range(2):
            roads.append({"id": rid, "x1": j * 100, "z1": i * 100, "x2": (j + 1) * 100, "z2": i * 100, "w": 12, "len": 100,
                          "major": i == 1, "one_way": 0, "a": f"{j},{i}", "b": f"{j + 1},{i}"}); rid += 1
            roads.append({"id": rid, "x1": i * 100, "z1": j * 100, "x2": i * 100, "z2": (j + 1) * 100, "w": 12, "len": 100,
                          "major": False, "one_way": 0, "a": f"{i},{j}", "b": f"{i},{j + 1}"}); rid += 1
    return {
        "source": "test",
        "roads": roads,
        "junctions": [{"id": "J-01", "x": 100, "z": 100, "phase": "NS", "mode": "auto"}],
        "facilities": [
            {"id": "PS-01", "type": "power", "name": "North Substation", "zone": "P-01", "x": 20, "z": 20},
            {"id": "PS-02", "type": "power", "name": "South Substation", "zone": "P-02", "x": 190, "z": 190},
            {"id": "H-01", "type": "hospital", "name": "City Hospital", "zone": "P-01", "x": 60, "z": 40},
            {"id": "S-01", "type": "school", "name": "Grid School", "zone": "P-02", "x": 160, "z": 150},
        ],
        "power_zones": [
            {"id": "P-01", "substation": "PS-01", "powered": True, "supplies": ["H-01"]},
            {"id": "P-02", "substation": "PS-02", "powered": True, "supplies": ["S-01"]},
        ],
        "buildings": [
            {"id": "B-1", "x": 150, "z": 50, "w": 20, "d": 20, "h": 12, "type": "apartment"},
            {"id": "B-2", "x": 50, "z": 150, "w": 20, "d": 20, "h": 30, "type": "office"},
        ],
    }


def telemetry(road=4, count=6, speed=0.2):
    vehicles = [{"id": f"V-{k}", "kind": "car", "road": road, "t": k / 10, "sign": 1, "x": 0, "z": 0, "speed": speed} for k in range(count)]
    return {"sim_time": 1, "vehicles": vehicles, "signals": [{"id": "J-01", "phase": "NS"}], "closures": []}


@pytest.fixture
def settings(tmp_path):
    return Settings(database_path=tmp_path / "test.db", allowed_origins=("http://127.0.0.1:8080",))


@pytest.fixture
def app(settings):
    return create_app(settings)


@pytest.fixture
def app_adaptive(tmp_path):
    """Phase B/C behaviour: the agents' plan goes to the operator without the Phase D plan check (controller C)."""
    return create_app(Settings(database_path=tmp_path / "c.db", allowed_origins=("http://127.0.0.1:8080",), planner_mode="off"))
