"""The backend's view of the city.

Authority (Phase A):
- Vehicle movement and signal phases: the browser simulation (Three.js adapter). The backend keeps a
  read-only mirror, numbered by `version`, and never runs a second traffic simulation.
- Incidents: the backend.
- Road closures: currently reported by the browser (bazaar roadworks). From Phase B, closures change only
  through actions approved by the policy gate and applied by the executor through the adapter.
"""
from __future__ import annotations

import math
import time
from typing import Optional

import networkx as nx

from .models import Building, CityStatic, Location, Road, Target, Telemetry

AUTHORITY = {
    "vehicle_movement": "threejs",
    "signal_phases": "threejs",
    "road_closures": "threejs; agent-proposed closures only via policy gate + operator approval + executor",
    "incidents": "backend",
    "agent_state": "backend",
}


class UnknownTarget(ValueError):
    pass


class CityState:
    def __init__(self) -> None:
        self.version = 0
        self.static_serial = 0  # changes only when the road network is (re)loaded
        self.loaded = False
        self.source = None
        self.roads: dict[int, Road] = {}
        self.junctions = {}
        self.facilities = {}
        self.power_zones = {}
        self.buildings: dict[str, Building] = {}
        self.graph = nx.MultiGraph()
        self.telemetry = Telemetry()
        self.telemetry_at: Optional[float] = None
        self._road_load: dict[int, dict] = {}

    # ---------- updates from the adapter ----------
    def load_static(self, city: CityStatic) -> dict:
        self.source = city.source
        self.roads = {r.id: r for r in city.roads}
        self.junctions = {j.id: j for j in city.junctions}
        self.facilities = {f.id: f for f in city.facilities}
        self.power_zones = {p.id: p for p in city.power_zones}
        self.buildings = {b.id: b for b in city.buildings}
        g = nx.MultiGraph()
        for r in city.roads:
            g.add_node(r.a, x=r.x1, z=r.z1)
            g.add_node(r.b, x=r.x2, z=r.z2)
            g.add_edge(r.a, r.b, key=r.id, road=r.id, length=r.len, major=r.major, one_way=r.one_way)
        self.graph = g
        self.loaded = True
        self.version += 1
        self.static_serial += 1
        return self.summary()

    def ingest(self, telemetry: Telemetry) -> int:
        self.telemetry = telemetry
        self.telemetry_at = time.time()
        load: dict[int, dict] = {}
        for v in telemetry.vehicles:
            entry = load.setdefault(v.road, {"count": 0, "speed_sum": 0.0, "stopped": 0})
            entry["count"] += 1
            entry["speed_sum"] += v.speed
            if v.speed < 0.5:
                entry["stopped"] += 1
        self._road_load = load
        self.version += 1
        return self.version

    # ---------- queries ----------
    def summary(self) -> dict:
        return {
            "loaded": self.loaded,
            "source": self.source,
            "version": self.version,
            "roads": len(self.roads),
            "intersections": self.graph.number_of_nodes(),
            "junctions": len(self.junctions),
            "facilities": len(self.facilities),
            "power_zones": len(self.power_zones),
            "buildings": len(self.buildings),
            "vehicles": len(self.telemetry.vehicles),
            "signals": len(self.telemetry.signals),
            "closures": list(self.telemetry.closures),
            "telemetry_age_s": None if self.telemetry_at is None else round(time.time() - self.telemetry_at, 2),
            "graph_components": nx.number_connected_components(self.graph) if self.loaded else 0,
            "authority": AUTHORITY,
        }

    def road_load(self, road_id: int) -> dict:
        r = self.roads.get(road_id)
        e = self._road_load.get(road_id, {"count": 0, "speed_sum": 0.0, "stopped": 0})
        count = e["count"]
        return {
            "road": road_id,
            "length_m": round(r.len, 1) if r else None,
            "vehicles": count,
            "stopped": e["stopped"],
            "mean_speed_mps": round(e["speed_sum"] / count, 2) if count else None,
            "density_per_100m": round(count / r.len * 100, 2) if r and r.len else None,
            "closed": road_id in self.telemetry.closures,
            "telemetry_version": self.version,
        }

    def nearest_road(self, x: float, z: float, max_distance: float = 120.0) -> Optional[tuple[int, float]]:
        best: Optional[tuple[int, float]] = None
        for r in self.roads.values():
            if r.bridge:
                continue
            d = _point_segment_distance(x, z, r.x1, r.z1, r.x2, r.z2)
            if best is None or d < best[1]:
                best = (r.id, d)
        return best if best and best[1] <= max_distance else None

    def zone_for(self, x: float, z: float) -> Optional[str]:
        """Power zone of the nearest substation (the same rule the browser uses)."""
        best, dist = None, math.inf
        for f in self.facilities.values():
            if f.type != "power":
                continue
            d = math.hypot(f.x - x, f.z - z)
            if d < dist:
                best, dist = f.zone, d
        return best

    def resolve(self, target: Target) -> Location:
        """Validate a user-selected target against the city and return its real coordinates."""
        if not self.loaded:
            raise UnknownTarget("City state has not been received from the simulation yet.")
        if target.kind == "road":
            try:
                r = self.roads[int(target.id)]
            except (KeyError, ValueError):
                raise UnknownTarget(f"Road segment {target.id!r} does not exist.")
            name = target.name or f"Road segment {r.id}"
            x, z = (r.x1 + r.x2) / 2, (r.z1 + r.z2) / 2
            if target.x is not None and target.z is not None:
                # Use the clicked point, projected onto the segment, if it really is on this road.
                if _point_segment_distance(target.x, target.z, r.x1, r.z1, r.x2, r.z2) > r.w / 2 + 20:
                    raise UnknownTarget(f"The selected point is not on road segment {r.id}.")
                x, z = _project(target.x, target.z, r.x1, r.z1, r.x2, r.z2)
            return Location(kind="road", id=str(r.id), name=name, x=x, z=z, road_id=r.id, zone=self.zone_for(x, z))
        if target.kind == "junction":
            j = self.junctions.get(target.id)
            if not j:
                raise UnknownTarget(f"Junction {target.id!r} does not exist.")
            near = self.nearest_road(j.x, j.z)
            return Location(kind="junction", id=j.id, name=target.name or f"Signal junction {j.id}", x=j.x, z=j.z,
                            road_id=near[0] if near else None, zone=self.zone_for(j.x, j.z))
        if target.kind == "power_zone":
            p = self.power_zones.get(target.id)
            if not p:
                raise UnknownTarget(f"Power zone {target.id!r} does not exist.")
            sub = self.facilities.get(p.substation)
            if not sub:
                raise UnknownTarget(f"Power zone {target.id!r} has no known substation.")
            return Location(kind="power_zone", id=p.id, name=target.name or f"Power zone {p.id}", x=sub.x, z=sub.z,
                            zone=p.id, facility_type="power")
        # building: a facility id or a building id from the footprint list
        f = self.facilities.get(target.id)
        if f:
            near = self.nearest_road(f.x, f.z, 400)
            return Location(kind="building", id=f.id, name=f.name, x=f.x, z=f.z, zone=f.zone or self.zone_for(f.x, f.z),
                            road_id=near[0] if near else None, facility_type=f.type)
        b = self.buildings.get(target.id)
        if not b:
            raise UnknownTarget(f"Building {target.id!r} does not exist.")
        near = self.nearest_road(b.x, b.z, 400)
        return Location(kind="building", id=b.id, name=target.name or f"{(b.type or 'Building').title()} {b.id}",
                        x=b.x, z=b.z, zone=self.zone_for(b.x, b.z), road_id=near[0] if near else None)


def _project(px: float, pz: float, x1: float, z1: float, x2: float, z2: float) -> tuple[float, float]:
    dx, dz = x2 - x1, z2 - z1
    length2 = dx * dx + dz * dz
    t = 0.0 if length2 == 0 else max(0.0, min(1.0, ((px - x1) * dx + (pz - z1) * dz) / length2))
    return x1 + t * dx, z1 + t * dz


def _point_segment_distance(px: float, pz: float, x1: float, z1: float, x2: float, z2: float) -> float:
    dx, dz = x2 - x1, z2 - z1
    length2 = dx * dx + dz * dz
    t = 0.0 if length2 == 0 else max(0.0, min(1.0, ((px - x1) * dx + (pz - z1) * dz) / length2))
    return math.hypot(px - (x1 + t * dx), pz - (z1 + t * dz))
