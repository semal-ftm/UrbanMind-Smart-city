"""Per-agent belief base: facts, beliefs and rules kept apart, with a revision history.

- A **fact** is something the agent read directly from the simulator (the source of truth), e.g. "road 41 is in the
  closure list of telemetry version 812". Facts are `verified`.
- A **belief** is what the agent holds to be true but has not verified, or derived by reasoning: a hypothesis
  (abduction), a learned value (induction) or a conclusion (deduction). It has a confidence below 1 until verified.
- A **rule** is an IF-THEN rule the agent uses (see reasoning.py). Rules are listed here so the monitor can show
  facts, beliefs and rules side by side.

Every change goes through `revise`, which keeps (previous, updated, reason) and publishes a `belief.updated` event.
Safety-critical beliefs (road blocked, zone dark, unit available, fire confirmed) must be verified against the
simulator before an agent acts on them: `verify` re-reads the live state through a verifier function.
"""
from __future__ import annotations

import time
from collections import deque
from typing import Any, Awaitable, Callable, Literal, Optional

from pydantic import BaseModel, Field

Status = Literal["verified", "unverified", "hypothesis", "retracted", "stale"]
SAFETY_CRITICAL = {"blocked", "powered", "available", "on_fire", "at_risk"}
STALE_AFTER_S = 60.0


class Belief(BaseModel):
    agent: str
    subject: str
    predicate: str
    value: Any
    confidence: float = Field(1.0, ge=0, le=1)
    source: str
    ts: float = Field(default_factory=time.time)
    status: Status = "unverified"
    state_version: int = 0
    kind: Literal["fact", "belief"] = "belief"
    reasoning: Optional[Literal["observation", "deductive", "inductive", "abductive", "told"]] = None

    @property
    def key(self) -> str:
        return f"{self.subject}|{self.predicate}"


class Revision(BaseModel):
    agent: str
    key: str
    previous: Optional[dict[str, Any]]
    updated: Optional[dict[str, Any]]
    reason: str
    ts: float = Field(default_factory=time.time)


class BeliefBase:
    def __init__(self, agent: str, hub: "BeliefHub"):
        self.agent, self.hub = agent, hub
        self.items: dict[str, Belief] = {}
        self.history: deque[Revision] = deque(maxlen=200)
        self.rules: list[dict[str, Any]] = []

    # ---------- reading ----------
    def get(self, subject: str, predicate: str) -> Optional[Belief]:
        b = self.items.get(f"{subject}|{predicate}")
        return b if b and b.status != "retracted" else None

    def value(self, subject: str, predicate: str, default: Any = None) -> Any:
        b = self.get(subject, predicate)
        return default if b is None else b.value

    def holds(self, subject: str, predicate: str, value: Any = True, min_conf: float = 0.0) -> bool:
        b = self.get(subject, predicate)
        return bool(b and b.value == value and b.confidence >= min_conf and b.status != "stale")

    def facts(self) -> list[Belief]:
        return [b for b in self.items.values() if b.kind == "fact" and b.status != "retracted"]

    def beliefs(self) -> list[Belief]:
        return [b for b in self.items.values() if b.kind == "belief" and b.status != "retracted"]

    # ---------- changing ----------
    async def revise(self, subject: str, predicate: str, value: Any, *, source: str, reason: str, confidence: float = 1.0,
                     status: Status = "unverified", kind: str = "belief", reasoning: Optional[str] = None,
                     incident_id: Optional[str] = None) -> Optional[Belief]:
        key = f"{subject}|{predicate}"
        old = self.items.get(key)
        if old and old.value == value and old.status == status and abs(old.confidence - confidence) < 1e-6:
            old.ts, old.state_version = time.time(), self.hub.version()
            return old    # nothing changed; refresh the time only (no history entry)
        new = Belief(agent=self.agent, subject=subject, predicate=predicate, value=value, confidence=round(confidence, 3),
                     source=source, status=status, state_version=self.hub.version(), kind=kind, reasoning=reasoning)
        self.items[key] = new
        rev = Revision(agent=self.agent, key=key, previous=old.model_dump() if old else None, updated=new.model_dump(), reason=reason)
        self.history.append(rev)
        await self.hub.publish(rev, incident_id)
        return new

    async def retract(self, subject: str, predicate: str, reason: str, incident_id: Optional[str] = None) -> None:
        key = f"{subject}|{predicate}"
        old = self.items.get(key)
        if not old or old.status == "retracted":
            return
        new = old.model_copy(update={"status": "retracted", "ts": time.time(), "state_version": self.hub.version()})
        self.items[key] = new
        rev = Revision(agent=self.agent, key=key, previous=old.model_dump(), updated=new.model_dump(), reason=reason)
        self.history.append(rev)
        await self.hub.publish(rev, incident_id)

    async def verify(self, subject: str, predicate: str, incident_id: Optional[str] = None) -> Optional[bool]:
        """Check a belief against the simulator. Returns True (confirmed), False (contradicted) or None (no verifier)."""
        b = self.get(subject, predicate)
        fn = self.hub.verifiers.get(predicate)
        if not b or not fn:
            return None
        live = fn(subject)
        if live is None:
            return None
        if live == b.value:
            await self.revise(subject, predicate, live, source="simulator", reason="verified against live simulator state",
                              confidence=1.0, status="verified", kind="fact", reasoning="observation", incident_id=incident_id)
            return True
        await self.revise(subject, predicate, live, source="simulator",
                          reason=f"belief contradicted by the simulator (was {b.value!r}); replaced by the observed value",
                          confidence=1.0, status="verified", kind="fact", reasoning="observation", incident_id=incident_id)
        return False

    def mark_stale(self, now: Optional[float] = None) -> int:
        """Outdated memory is not current fact: unverified/verified items older than STALE_AFTER_S become `stale`."""
        now = now or time.time()
        n = 0
        for k, b in list(self.items.items()):
            if b.status in ("verified", "unverified") and b.predicate in SAFETY_CRITICAL and now - b.ts > STALE_AFTER_S:
                self.items[k] = b.model_copy(update={"status": "stale"})
                n += 1
        return n

    def snapshot(self) -> dict[str, Any]:
        self.mark_stale()
        return {"agent": self.agent, "facts": [b.model_dump() for b in self.facts()],
                "beliefs": [b.model_dump() for b in self.beliefs()], "rules": self.rules,
                "history": [r.model_dump() for r in list(self.history)[-60:]]}


class BeliefHub:
    """All agents' belief bases, plus the verifiers that read the simulator mirror."""

    def __init__(self, bus=None, version: Callable[[], int] = lambda: 0):
        self.bus = bus
        self.version = version
        self.bases: dict[str, BeliefBase] = {}
        self.verifiers: dict[str, Callable[[str], Any]] = {}

    def of(self, agent: str) -> BeliefBase:
        if agent not in self.bases:
            self.bases[agent] = BeliefBase(agent, self)
        return self.bases[agent]

    async def publish(self, rev: Revision, incident_id: Optional[str]) -> None:
        if self.bus is not None:
            await self.bus.publish("belief.updated", rev.model_dump(), incident_id)
