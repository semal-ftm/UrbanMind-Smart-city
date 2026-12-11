"""SQLite persistence: event timeline, incidents and per-agent long-term memory."""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Optional

SCHEMA = """
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY AUTOINCREMENT, incident_id TEXT, type TEXT NOT NULL, data TEXT NOT NULL, ts REAL NOT NULL);
CREATE INDEX IF NOT EXISTS events_incident ON events(incident_id);
CREATE TABLE IF NOT EXISTS incidents(
  id TEXT PRIMARY KEY, data TEXT NOT NULL, status TEXT NOT NULL, ts REAL NOT NULL);
CREATE TABLE IF NOT EXISTS memory(
  id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL, kind TEXT NOT NULL,
  key TEXT NOT NULL, value TEXT NOT NULL, ts REAL NOT NULL);
CREATE INDEX IF NOT EXISTS memory_agent ON memory(agent, kind);
CREATE UNIQUE INDEX IF NOT EXISTS memory_unique_fact ON memory(agent, kind, key) WHERE kind IN ('semantic','procedural');
"""


class Database:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(str(path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.executescript(SCHEMA)
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # ---- events ----
    def add_event(self, type_: str, data: dict[str, Any], incident_id: Optional[str]) -> None:
        with self._lock:
            self._conn.execute("INSERT INTO events(incident_id,type,data,ts) VALUES(?,?,?,?)",
                               (incident_id, type_, json.dumps(data, default=str), time.time()))
            self._conn.commit()

    def events(self, incident_id: str, limit: int = 500) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute("SELECT type,data,ts FROM events WHERE incident_id=? ORDER BY id LIMIT ?",
                                      (incident_id, limit)).fetchall()
        return [{"type": r["type"], "data": json.loads(r["data"]), "ts": r["ts"]} for r in rows]

    # ---- incidents ----
    def save_incident(self, incident_id: str, data: dict[str, Any], status: str) -> None:
        with self._lock:
            self._conn.execute("INSERT INTO incidents(id,data,status,ts) VALUES(?,?,?,?) "
                               "ON CONFLICT(id) DO UPDATE SET data=excluded.data,status=excluded.status,ts=excluded.ts",
                               (incident_id, json.dumps(data, default=str), status, time.time()))
            self._conn.commit()

    def max_incident_number(self) -> int:
        with self._lock:
            rows = self._conn.execute("SELECT id FROM incidents").fetchall()
        nums = [int(r["id"].split("-")[-1]) for r in rows if r["id"].split("-")[-1].isdigit()]
        return max(nums, default=0)

    # ---- memory ----
    def remember(self, agent: str, kind: str, key: str, value: Any) -> None:
        payload = json.dumps(value, default=str)
        with self._lock:
            if kind in ("semantic", "procedural"):
                self._conn.execute("INSERT INTO memory(agent,kind,key,value,ts) VALUES(?,?,?,?,?) "
                                   "ON CONFLICT(agent,kind,key) WHERE kind IN ('semantic','procedural') "
                                   "DO UPDATE SET value=excluded.value, ts=excluded.ts",
                                   (agent, kind, key, payload, time.time()))
            else:
                self._conn.execute("INSERT INTO memory(agent,kind,key,value,ts) VALUES(?,?,?,?,?)",
                                   (agent, kind, key, payload, time.time()))
            self._conn.commit()

    def recall(self, agent: str, kind: str, limit: int = 50) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute("SELECT key,value,ts FROM memory WHERE agent=? AND kind=? ORDER BY id DESC LIMIT ?",
                                      (agent, kind, limit)).fetchall()
        return [{"key": r["key"], "value": json.loads(r["value"]), "ts": r["ts"]} for r in rows]

    def fact_with_time(self, agent: str, kind: str, key: str) -> Optional[tuple[Any, float]]:
        with self._lock:
            row = self._conn.execute("SELECT value,ts FROM memory WHERE agent=? AND kind=? AND key=?",
                                     (agent, kind, key)).fetchone()
        return (json.loads(row["value"]), row["ts"]) if row else None

    def recall_prefix(self, agent: str, kind: str, prefix: str, limit: int = 50) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute("SELECT key,value,ts FROM memory WHERE agent=? AND kind=? AND key LIKE ? ORDER BY id DESC LIMIT ?",
                                      (agent, kind, prefix + "%", limit)).fetchall()
        return [{"key": r["key"], "value": json.loads(r["value"]), "ts": r["ts"]} for r in rows]

    def fact(self, agent: str, kind: str, key: str) -> Any:
        with self._lock:
            row = self._conn.execute("SELECT value FROM memory WHERE agent=? AND kind=? AND key=?",
                                     (agent, kind, key)).fetchone()
        return json.loads(row["value"]) if row else None
