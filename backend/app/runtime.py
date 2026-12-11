"""Shared plumbing for agents: status, messages and tool calls, all published on the event bus.

Messages are structured (FIPA-ACL style): a performative (INFORM, REQUEST, ALERT, QUERY, PROPOSE, ACCEPT_PROPOSAL,
REJECT_PROPOSAL, CONFIRM, FAILURE), a priority, evidence references and the city state version. Six delivery
mechanisms are used and labelled on every message:

- direct                 one agent to one agent
- request_response       a REQUEST/QUERY answered by a message with `in_reply_to`
- publish_subscribe      sent to a topic; every agent subscribed to it receives it (see `subscribe`)
- coordinator_mediated   the Coordinator delegates and collects
- shared_knowledge       written to the knowledge graph / belief base that other agents read
- negotiation            PROPOSE -> ACCEPT_PROPOSAL / REJECT_PROPOSAL (+ a counter-PROPOSE)
"""
from __future__ import annotations

import logging
import time
from collections import deque
from typing import Any, Awaitable, Callable, Optional

from .agents.registry import SPECS
from .bus import EventBus
from .memory import MemoryHub
from .models import KIND_PERFORMATIVE, AgentInfo, AgentMessage, ToolCall

log = logging.getLogger("urbanmind.runtime")
Handler = Callable[[AgentMessage], Awaitable[None] | None]
PERFORMATIVE_KIND = {"INFORM": "inform", "REQUEST": "request", "ALERT": "notice", "QUERY": "request", "PROPOSE": "propose",
                     "ACCEPT_PROPOSAL": "report", "REJECT_PROPOSAL": "notice", "CONFIRM": "report", "FAILURE": "notice"}


class AgentRuntime:
    def __init__(self, bus: EventBus, memory: MemoryHub):
        self.bus = bus
        self.memory = memory
        self.version: Callable[[], int] = lambda: 0       # set by the app: the city state version
        self.agents: dict[str, AgentInfo] = {
            s.name: AgentInfo(name=s.name, title=s.title, category=s.category, agent_type=s.agent_type, phase=s.phase,
                              implemented=s.implemented, responsibilities=s.responsibilities,
                              status="idle" if s.implemented else "unavailable",
                              summary=None if s.implemented else f"Planned for Phase {s.phase}.")
            for s in SPECS.values()
        }
        self.inbox: dict[str, deque[dict[str, Any]]] = {name: deque(maxlen=40) for name in SPECS}
        self.subscriptions: dict[str, list[tuple[str, Handler]]] = {}
        self.activations: dict[str, int] = {name: 0 for name in SPECS}

    # ---------- status ----------
    async def status(self, agent: str, status: str, task: Optional[str] = None, summary: Optional[str] = None,
                     incident_id: Optional[str] = None) -> None:
        info = self.agents[agent]
        if status in ("active", "processing") and info.status not in ("active", "processing"):
            self.activations[agent] = self.activations.get(agent, 0) + 1
        info.status, info.task, info.incident_id, info.updated_at = status, task, incident_id, time.time()
        if summary is not None:
            info.summary = summary
        await self.bus.publish("agent.status", info.model_dump(), incident_id)

    # ---------- messages ----------
    def subscribe(self, topic: str, agent: str, handler: Handler) -> None:
        """Publish-subscribe: `agent` receives every message published on `topic`."""
        self.subscriptions.setdefault(topic, []).append((agent, handler))

    async def message(self, sender: str, recipient: str, kind: str, content: str, incident_id: Optional[str],
                      data: Optional[dict[str, Any]] = None, *, performative: Optional[str] = None,
                      mechanism: Optional[str] = None, priority: int = 3, evidence: Optional[list[str]] = None,
                      in_reply_to: Optional[str] = None, topic: Optional[str] = None) -> AgentMessage:
        perf = performative or KIND_PERFORMATIVE.get(kind, "INFORM")
        if mechanism is None:
            mechanism = ("publish_subscribe" if topic else "request_response" if in_reply_to
                         else "coordinator_mediated" if "coordinator" in (sender, recipient) else "direct")
        msg = AgentMessage(id=self.bus.next_id("MSG"), incident_id=incident_id, sender=sender, recipient=recipient,
                           kind=kind, content=content, data=data or {}, performative=perf, mechanism=mechanism,
                           priority=max(1, min(5, int(priority))), evidence=list(evidence or [])[:12],
                           state_version=self.version(), in_reply_to=in_reply_to, topic=topic)
        record = msg.model_dump()
        for name in ([recipient] if recipient in self.inbox else list(self.inbox) if recipient == "all" else []):
            if name != sender:
                self.inbox[name].append(record)
        await self.bus.publish("agent.message", record, incident_id)
        return msg

    async def send(self, sender: str, recipient: str, performative: str, content: str, incident_id: Optional[str],
                   data: Optional[dict[str, Any]] = None, **kw: Any) -> AgentMessage:
        """Same as `message`, addressed by performative (the older display `kind` is derived)."""
        return await self.message(sender, recipient, PERFORMATIVE_KIND.get(performative, "inform"), content, incident_id, data,
                                  performative=performative, **kw)

    async def publish_topic(self, sender: str, topic: str, performative: str, content: str, incident_id: Optional[str],
                            data: Optional[dict[str, Any]] = None, priority: int = 3, evidence: Optional[list[str]] = None) -> AgentMessage:
        """Publish-subscribe delivery: one message per topic, handled by every subscriber."""
        subs = self.subscriptions.get(topic, [])
        msg = await self.send(sender, ",".join(sorted({a for a, _ in subs})) or "all", performative, content, incident_id, data,
                              topic=topic, priority=priority, evidence=evidence, mechanism="publish_subscribe")
        for agent, handler in subs:
            if agent == sender:
                continue
            self.inbox.get(agent, deque()).append(msg.model_dump())
            try:
                out = handler(msg)
                if hasattr(out, "__await__"):
                    await out
            except Exception:  # one subscriber failing must not stop the others
                log.exception("subscriber %s failed on topic %s", agent, topic)
        return msg

    # ---------- reasoning traces ----------
    async def trace(self, agent: str, kind: str, title: str, steps: list[dict[str, Any]], incident_id: Optional[str],
                    conclusion: Any = None) -> None:
        """Publish how an agent reasoned (kind: deductive | inductive | abductive | utility | goal | reflex)."""
        await self.bus.publish("reasoning.trace", {"agent": agent, "kind": kind, "title": title, "steps": steps[:30],
                                                   "conclusion": conclusion, "state_version": self.version(), "ts": time.time()},
                               incident_id)

    # ---------- tools ----------
    async def tool(self, agent: str, tool: str, args: dict[str, Any], fn: Callable[[], Any | Awaitable[Any]],
                   incident_id: Optional[str]) -> Any:
        call = ToolCall(id=self.bus.next_id("TOOL"), incident_id=incident_id, agent=agent, tool=tool, args=args)
        await self.bus.publish("tool.call", call.model_dump(), incident_id)
        try:
            result = fn()
            if hasattr(result, "__await__"):
                result = await result
            call.status, call.result = "ok", result
            return result
        except Exception as exc:  # recorded, then re-raised for the caller to handle
            call.status, call.result = "error", f"{type(exc).__name__}: {exc}"
            raise
        finally:
            call.ts = time.time()
            await self.bus.publish("tool.call", call.model_dump(), incident_id)
