"""MCP client used by the agents (mainly the Knowledge Enhanced Agent).

Each call opens an MCP session to the UrbanMind-X MCP server over the SDK's in-memory transport, identifying the
agent in `clientInfo.name` (the server's permission check uses it), runs `initialize` -> `tools/call`, and closes
the session. A session per call keeps every call independent of the asyncio task that made it; the in-memory
handshake costs about a millisecond.
"""
from __future__ import annotations

import json
from typing import Any

from mcp import Client
from mcp.types import Implementation

from .mcp_server import McpHub


class McpCallError(RuntimeError):
    pass


class AgentMcpClient:
    def __init__(self, hub: McpHub, agent: str):
        self.hub, self.agent = hub, agent

    def _client(self) -> Client:
        return Client(self.hub.server, client_info=Implementation(name=self.agent, version="1.0"))

    async def list_tools(self) -> list[dict[str, Any]]:
        async with self._client() as c:
            res = await c.list_tools()
        return [{"name": t.name, "description": t.description, "input_schema": t.input_schema} for t in res.tools]

    async def call(self, tool: str, args: dict[str, Any] | None = None) -> dict[str, Any]:
        async with self._client() as c:
            res = await c.call_tool(tool, args or {})
        text = res.content[0].text if res.content else ""
        if res.is_error:
            raise McpCallError(text)
        if getattr(res, "structured_content", None):
            sc = res.structured_content
            return sc.get("result", sc) if isinstance(sc, dict) and set(sc) == {"result"} else sc
        try:
            return json.loads(text)
        except (TypeError, ValueError):
            return {"text": text}
