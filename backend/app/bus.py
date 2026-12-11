"""Event bus: every agent status change, message and tool call goes through here.

Each event is pushed to connected WebSocket clients and written to the SQLite timeline, so the monitor
shows exactly what the backend did; nothing is generated for display only.
"""
from __future__ import annotations

import asyncio
import itertools
import json
import logging
import time
from collections import deque
from typing import Any, Awaitable, Callable, Optional

from fastapi import WebSocket

from .db import Database

log = logging.getLogger("urbanmind.bus")


class EventBus:
    def __init__(self, db: Database):
        self.db = db
        self.clients: set[WebSocket] = set()
        self.recent: deque[dict[str, Any]] = deque(maxlen=300)
        self._ids = itertools.count(1)
        # In-process subscribers (knowledge graph, belief bases, ...). Each gets every published event.
        self.listeners: list[Callable[[dict[str, Any]], Optional[Awaitable[None]]]] = []

    def next_id(self, prefix: str) -> str:
        return f"{prefix}-{next(self._ids):05d}"

    async def publish(self, type_: str, data: dict[str, Any], incident_id: Optional[str] = None, persist: bool = True) -> None:
        event = {"type": type_, "data": data, "incident_id": incident_id, "ts": time.time()}
        if persist:
            self.db.add_event(type_, data, incident_id)
            self.recent.append(event)
        await self._send_all(event)
        for fn in list(self.listeners):
            try:
                out = fn(event)
                if out is not None and hasattr(out, "__await__"):
                    await out
            except Exception:  # a listener must never break publishing
                log.exception("bus listener failed on %s", type_)

    async def _send_all(self, event: dict[str, Any]) -> None:
        if not self.clients:
            return
        text = json.dumps(event, default=str)
        dead = []
        clients = list(self.clients)
        results = await asyncio.gather(*(ws.send_text(text) for ws in clients), return_exceptions=True)
        for ws, result in zip(clients, results):
            if isinstance(result, Exception):
                dead.append(ws)
        for ws in dead:
            self.clients.discard(ws)
            log.info("dropped websocket client after send failure")
