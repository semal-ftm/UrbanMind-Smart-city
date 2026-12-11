"""Per-agent memory.

Short-term (lives in this process only)
- working:     the agent's slice of the incident's LangGraph state, read from the graph checkpoint
               (thread_id = incident id).
- short_term:  the agent's recent observations, each with a time-to-live. An expired item is dropped, so an old
               reading is never mistaken for the current state.

Long-term (SQLite, survives restarts)
- episodic:    append-only records of what the agent observed, decided and how it turned out.
- semantic:    facts about the city the agent relies on (keyed). Facts carry their write time; `fresh_fact`
               refuses a fact older than its maximum age.
- procedural:  rules, thresholds and learned parameters (keyed).

Agent-specific long-term records (written by the agents):
  traffic   - congestion patterns (pattern:<road>:<hour>)
  routing   - route performance (route:<unit>:<incident>) and learned junction penalties
  emergency - dispatch outcomes (dispatch:<incident>:<unit>)
  evaluator - successful and failed plans (plan:<incident>)
"""
from __future__ import annotations

import time
from collections import OrderedDict
from typing import Any, Awaitable, Callable, Optional

from .db import Database

KINDS = ("working", "short_term", "episodic", "semantic", "procedural")
TERM = {"working": "short-term", "short_term": "short-term", "episodic": "long-term", "semantic": "long-term",
        "procedural": "long-term"}
WorkingReader = Callable[[str], Awaitable[Optional[dict[str, Any]]]]


class AgentMemory:
    SHORT_TERM_SIZE = 40

    def __init__(self, agent: str, db: Database, hub: "MemoryHub"):
        self.agent, self.db, self.hub = agent, db, hub
        self._short: "OrderedDict[str, tuple[Any, float, float]]" = OrderedDict()   # key -> (value, written, ttl)

    # ---------- short-term ----------
    def observe(self, key: str, value: Any, ttl_s: float = 30.0) -> None:
        self._short[key] = (value, time.time(), ttl_s)
        self._short.move_to_end(key)
        while len(self._short) > self.SHORT_TERM_SIZE:
            self._short.popitem(last=False)

    def recent(self, key: str) -> Any:
        item = self._short.get(key)
        if not item:
            return None
        value, written, ttl = item
        if time.time() - written > ttl:
            del self._short[key]          # outdated: never returned as current
            return None
        return value

    def short_term(self) -> list[dict[str, Any]]:
        now = time.time()
        for k in [k for k, (_, w, ttl) in self._short.items() if now - w > ttl]:
            del self._short[k]
        return [{"key": k, "value": v, "age_s": round(now - w, 1), "ttl_s": ttl} for k, (v, w, ttl) in reversed(self._short.items())]

    # ---------- long-term ----------
    def episode(self, key: str, value: dict[str, Any]) -> None:
        self.db.remember(self.agent, "episodic", key, value)

    def episodes(self, limit: int = 50, prefix: Optional[str] = None) -> list[dict[str, Any]]:
        if prefix:
            return self.db.recall_prefix(self.agent, "episodic", prefix, limit)
        return self.db.recall(self.agent, "episodic", limit)

    def set_fact(self, key: str, value: Any) -> None:
        self.db.remember(self.agent, "semantic", key, value)

    def fact(self, key: str) -> Any:
        return self.db.fact(self.agent, "semantic", key)

    def fresh_fact(self, key: str, max_age_s: float) -> Any:
        """A semantic fact only if it was written within `max_age_s`; older facts are not treated as current."""
        got = self.db.fact_with_time(self.agent, "semantic", key)
        if not got or time.time() - got[1] > max_age_s:
            return None
        return got[0]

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
            "short_term": self.short_term(),
            "episodic": self.episodes(25),
            "semantic": self.db.recall(self.agent, "semantic", 50),
            "procedural": self.db.recall(self.agent, "procedural", 50),
            "terms": TERM,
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
