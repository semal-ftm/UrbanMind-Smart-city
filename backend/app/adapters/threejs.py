"""Adapter for the existing browser simulation (Three.js / canvas).

The browser runs vehicle movement and signal phases and pushes them here over the WebSocket:
`city.static` once per connection and `city.telemetry` about once a second. The backend mirrors that state
(CityState) and does not run its own traffic model.

From Phase B the executor (and only the executor) calls `apply` for approved actions. The action is sent to the
one browser tab that runs the simulation (the last one that sent `city.static`), which applies it and answers
with `action.ack`. No acknowledgement within the timeout means the action failed.
"""
from __future__ import annotations

import asyncio
import json
from typing import Any, Optional


class AdapterError(Exception):
    pass


class ThreeJsAdapter:
    name = "threejs"
    authoritative_for = ("vehicle_movement", "signal_phases", "road_closures")
    ACK_TIMEOUT_S = 8.0

    def __init__(self) -> None:
        self.connected_clients = 0
        self.sim_client: Any = None
        self._pending: dict[str, asyncio.Future] = {}

    def describe(self) -> dict[str, Any]:
        return {"name": self.name, "authoritative_for": list(self.authoritative_for),
                "connected_clients": self.connected_clients, "accepts_actions": True,
                "simulation_client": self.sim_client is not None}

    def set_sim_client(self, ws: Any) -> None:
        self.sim_client = ws

    def drop_client(self, ws: Any) -> None:
        if self.sim_client is ws:
            self.sim_client = None
            for fut in self._pending.values():
                if not fut.done():
                    fut.set_exception(AdapterError("the simulation disconnected"))
            self._pending.clear()

    async def apply(self, action: dict[str, Any]) -> dict[str, Any]:
        ws = self.sim_client
        if ws is None:
            raise AdapterError("no browser simulation is connected")
        aid = str(action["action_id"])
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self._pending[aid] = fut
        try:
            await ws.send_text(json.dumps({"type": "action.execute", "data": action}, default=str))
            return await asyncio.wait_for(fut, self.ACK_TIMEOUT_S)
        except asyncio.TimeoutError:
            raise AdapterError(f"the simulation did not acknowledge within {self.ACK_TIMEOUT_S:.0f} s")
        except AdapterError:
            raise
        except Exception as exc:  # send failure
            raise AdapterError(f"could not reach the simulation: {exc}")
        finally:
            self._pending.pop(aid, None)

    def acknowledge(self, data: dict[str, Any]) -> bool:
        fut: Optional[asyncio.Future] = self._pending.get(str(data.get("action_id")))
        if fut is None or fut.done():
            return False
        fut.set_result({"ok": bool(data.get("ok")), "detail": str(data.get("detail") or "")[:300]})
        return True
