"""Per-agent memory namespaces.

- working:    the agent's slice of the incident's LangGraph state, read from the graph checkpoint
              (thread_id = incident id). It lives as long as the backend process.
- episodic:   append-only records of what the agent observed or decided (SQLite).
- semantic:   facts about the city that the agent relies on (SQLite, keyed).
- procedural: rules and thresholds the agent follows (SQLite, keyed).
"""
from __future__ import annotations

from typing import Any, Awaitable, Callable, Optional

from .db import Database

KINDS = ("working", "episodic", "semantic", "procedural")
WorkingReader = Callable[[str], Awaitable[Optional[dict[str, Any]]]]


class AgentMemory:
    def __init__(self, agent: str, db: Database, hub: "MemoryHub"):
        self.agent, self.db, self.hub = agent, db, hub

    def episode(self, key: str, value: dict[str, Any]) -> None:
        self.db.remember(self.agent, "episodic", key, value)

    def episodes(self, limit: int = 50) -> list[dict[str, Any]]:
        return self.db.recall(self.agent, "episodic", limit)

    def set_fact(self, key: str, value: Any) -> None:
        self.db.remember(self.agent, "semantic", key, value)

    def fact(self, key: str) -> Any:
        return self.db.fact(self.agent, "semantic", key)

    def set_rule(self, key: str, value: Any) -> None:
        self.db.remember(self.agent, "procedural", key, value)

    def rule(self, key: str, default: Any = None) -> Any:
        value = self.db.fact(self.agent, "procedural", key)
        return default if value is None else value

    async def working(self, incident_id: str) -> Optional[dict[str, Any]]:
        state = await self.hub.read_working(incident_id) if self.hub.read_working else None
        if not state:
            return None
        return (state.get("working") or {}).get(self.agent)

    async def snapshot(self, incident_id: Optional[str]) -> dict[str, Any]:
        return {
            "agent": self.agent,
            "incident_id": incident_id,
            "working": await self.working(incident_id) if incident_id else None,
            "episodic": self.episodes(25),
            "semantic": self.db.recall(self.agent, "semantic", 50),
            "procedural": self.db.recall(self.agent, "procedural", 50),
        }


class MemoryHub:
    def __init__(self, db: Database):
        self.db = db
        self.read_working: Optional[WorkingReader] = None
        self._spaces: dict[str, AgentMemory] = {}

    def for_agent(self, agent: str) -> AgentMemory:
        if agent not in self._spaces:
            self._spaces[agent] = AgentMemory(agent, self.db, self)
        return self._spaces[agent]
