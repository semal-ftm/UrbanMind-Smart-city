"""Shared plumbing for agents: status, messages and tool calls, all published on the event bus."""
from __future__ import annotations

import time
from typing import Any, Awaitable, Callable, Optional

from .agents.registry import SPECS
from .bus import EventBus
from .memory import MemoryHub
from .models import AgentInfo, AgentMessage, ToolCall


class AgentRuntime:
    def __init__(self, bus: EventBus, memory: MemoryHub):
        self.bus = bus
        self.memory = memory
        self.agents: dict[str, AgentInfo] = {
            s.name: AgentInfo(name=s.name, title=s.title, category=s.category, agent_type=s.agent_type, phase=s.phase,
                              implemented=s.implemented, responsibilities=s.responsibilities,
                              status="idle" if s.implemented else "unavailable",
                              summary=None if s.implemented else f"Planned for Phase {s.phase}.")
            for s in SPECS.values()
        }

    async def status(self, agent: str, status: str, task: Optional[str] = None, summary: Optional[str] = None,
                     incident_id: Optional[str] = None) -> None:
        info = self.agents[agent]
        info.status, info.task, info.incident_id, info.updated_at = status, task, incident_id, time.time()
        if summary is not None:
            info.summary = summary
        await self.bus.publish("agent.status", info.model_dump(), incident_id)

    async def message(self, sender: str, recipient: str, kind: str, content: str, incident_id: Optional[str],
                      data: Optional[dict[str, Any]] = None) -> AgentMessage:
        msg = AgentMessage(id=self.bus.next_id("MSG"), incident_id=incident_id, sender=sender, recipient=recipient,
                           kind=kind, content=content, data=data or {})
        await self.bus.publish("agent.message", msg.model_dump(), incident_id)
        return msg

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
