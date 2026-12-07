"""Planned SUMO / TraCI adapter (Phase D).

When enabled, SUMO becomes authoritative for vehicle movement and signal states, and the browser becomes a
viewer of SUMO's state. Expected responsibilities:

- convert the city road graph to a SUMO network (netconvert) with stable edge ids that map to road ids,
- step SUMO through TraCI and publish vehicle positions and signal states as `Telemetry`,
- apply approved actions (signal programs, closures, vehicle routes) through TraCI,
- run isolated shadow simulations for candidate-plan comparison.

Nothing here runs in Phase A.
"""
from __future__ import annotations

from typing import Any


class SumoAdapter:
    name = "sumo"
    authoritative_for = ("vehicle_movement", "signal_phases", "road_closures")

    def __init__(self, config_path: str, port: int = 8813):
        self.config_path, self.port = config_path, port

    def describe(self) -> dict[str, Any]:
        return {"name": self.name, "authoritative_for": list(self.authoritative_for), "status": "not implemented (Phase D)"}

    async def apply(self, action: dict[str, Any]) -> dict[str, Any]:
        raise NotImplementedError("SUMO/TraCI integration is planned for Phase D.")
