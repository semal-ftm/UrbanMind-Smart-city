"""MCP demo for the viva: an external MCP client talks to the running UrbanMind-X backend over Streamable HTTP.

Start the backend first (START-BACKEND.bat) and open the city in the browser so live state exists. Then:

    .venv\\Scripts\\python scripts\\mcp_demo.py                # as the Knowledge agent (KEA)
    .venv\\Scripts\\python scripts\\mcp_demo.py --as vision    # shows a permission denial

It lists the registered tools (tools/list), calls several of them (tools/call), sends one invalid argument to show
input validation, and prints the KEA-style evidence. Every call also appears in the monitor's Knowledge tab (MCP calls).
"""
from __future__ import annotations

import argparse
import asyncio
import json

from mcp import Client
from mcp.types import Implementation


def show(title: str, res) -> None:
    text = res.content[0].text if res.content else ""
    print(f"\n--- {title}  (isError={res.is_error})")
    print(text[:900])


async def main(url: str, who: str) -> None:
    async with Client(url, client_info=Implementation(name=who, version="1.0")) as c:
        tools = (await c.list_tools()).tools
        print(f"Connected to {url} as '{who}'. {len(tools)} tools registered:")
        for t in tools:
            print(f"  - {t.name}: {(t.description or '')[:80]}  args={list((t.input_schema or {}).get('properties', {}))}")
        show("get_city_state", await c.call_tool("get_city_state", {}))
        show("get_power_zone_status", await c.call_tool("get_power_zone_status", {}))
        show("query_ontology(at_risk)", await c.call_tool("query_ontology", {"question": "at_risk"}))
        show("retrieve_emergency_guidelines", await c.call_tool("retrieve_emergency_guidelines",
                                                                 {"query": "fire in a building next to a hospital", "k": 2}))
        show("query_knowledge_graph", await c.call_tool("query_knowledge_graph",
                                                         {"sparql": "SELECT ?zone ?f WHERE { ?zone um:supplies ?f . ?f a um:Hospital }"}))
        show("INVALID: get_traffic_status(top=99)", await c.call_tool("get_traffic_status", {"top": 99}))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:8000/mcp/")
    ap.add_argument("--as", dest="who", default="knowledge", help="agent name sent as clientInfo.name (permission check)")
    a = ap.parse_args()
    asyncio.run(main(a.url, a.who))
