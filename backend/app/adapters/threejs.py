"""Adapter for the existing browser simulation (Three.js / canvas).

The browser runs vehicle movement and signal phases and pushes them here over the WebSocket:
`city.static` once per connection and `city.telemetry` about once a second. The backend mirrors that state
(CityState) and does not run its own traffic model.
"""
from __future__ import annotations

from typing import Any


class ThreeJsAdapter:
    name = "threejs"
    authoritative_for = ("vehicle_movement", "signal_phases", "road_closures")

    def __init__(self) -> None:
        self.connected_clients = 0

    def describe(self) -> dict[str, Any]:
        return {"name": self.name, "authoritative_for": list(self.authoritative_for),
                "connected_clients": self.connected_clients, "accepts_actions": False}

    async def apply(self, action: dict[str, Any]) -> dict[str, Any]:
        raise NotImplementedError("Controlled execution through the policy gate and executor arrives in Phase B.")
