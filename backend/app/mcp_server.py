"""UrbanMind-X MCP server (Model Context Protocol, official `mcp` Python SDK 2.x).

This is a real MCP server, not REST endpoints with new names: tools are registered with `MCPServer.tool`, clients
discover them with `tools/list` (JSON schema generated from the type hints) and call them with `tools/call` over an
MCP transport.

Transports
- in-memory: the agents' MCP clients (app/mcp_client.py) connect in-process; same JSON-RPC messages, no network.
- Streamable HTTP: mounted on the backend at http://127.0.0.1:8000/mcp/ for external MCP clients (MCP Inspector,
  IDEs). It is read-only and bound to localhost.

Every call goes through the same steps:
1. input validation: pydantic validates the arguments against the tool's schema (bad input -> isError result);
2. permission check: the caller is identified by the `clientInfo.name` it sent in `initialize`; each tool has an
   allow-list (TOOL_ACL). Unknown callers get the `external` role. A denied call returns an isError result;
3. execution against the live services (simulator mirror, knowledge graph, RAG store, ...);
4. logging: an `mcp.call` event (caller, tool, arguments, ok/error, duration, result size) goes on the event bus,
   so the monitor's MCP panel shows every call.
Note: client names are self-declared. That is enough to separate the in-process agents; for a networked deployment
you would add MCP authentication (the SDK supports OAuth token verification).
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from collections import deque
from typing import Annotated, Any, Callable, Literal, Optional

from mcp.server.mcpserver import Context, MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from pydantic import Field

log = logging.getLogger("urbanmind.mcp")

AGENTS = ("vision", "coordinator", "traffic", "routing", "emergency", "energy", "knowledge", "evaluator")
EVERYONE = AGENTS + ("operator", "external")
TOOL_ACL: dict[str, tuple[str, ...]] = {
    "get_city_state": EVERYONE,
    "get_traffic_status": ("vision", "coordinator", "traffic", "routing", "emergency", "knowledge", "evaluator", "operator", "external"),
    "get_incident_details": AGENTS + ("operator", "external"),
    "get_available_emergency_units": ("coordinator", "emergency", "routing", "knowledge", "evaluator", "operator"),
    "get_power_zone_status": ("coordinator", "energy", "traffic", "knowledge", "evaluator", "operator", "external"),
    "query_knowledge_graph": ("knowledge", "coordinator", "energy", "operator"),
    "query_ontology": ("knowledge", "coordinator", "energy", "emergency", "operator", "external"),
    "retrieve_emergency_guidelines": ("knowledge", "coordinator", "emergency", "operator", "external"),
    "retrieve_previous_incidents": ("knowledge", "coordinator", "evaluator", "emergency", "operator"),
    "search_knowledge_repository": ("knowledge", "coordinator", "operator", "external"),
}


def caller_of(ctx: Optional[Context]) -> str:
    try:
        name = ctx.session.client_params.client_info.name  # type: ignore[union-attr]
    except Exception:
        return "external"
    return name if name in AGENTS + ("operator",) else "external"


class McpHub:
    """Builds the MCP server around the live services and keeps the call log."""

    def __init__(self, svc_getter: Callable[[], Any]):
        self._svc = svc_getter
        self.calls: deque[dict[str, Any]] = deque(maxlen=200)
        self.server = MCPServer("urbanmind-x", title="UrbanMind-X city knowledge", version="1.0",
                                instructions="Read-only tools over the UrbanMind-X simulated city: live state, incidents, units, "
                                             "power, knowledge graph, ontology inference and the curated knowledge repository.")
        self._serial = 0
        self._register()

    @property
    def svc(self) -> Any:
        return self._svc()

    async def _run(self, ctx: Optional[Context], tool: str, args: dict[str, Any], fn: Callable[[], Any]) -> Any:
        who = caller_of(ctx)
        self._serial += 1
        rec = {"id": f"MCP-{self._serial:05d}", "client": who, "tool": tool, "args": args, "ts": time.time()}
        t0 = time.perf_counter()
        try:
            if who not in TOOL_ACL[tool]:
                raise ToolError(f"permission denied: '{who}' may not call {tool} (allowed: {', '.join(TOOL_ACL[tool])})")
            out = fn()
            if hasattr(out, "__await__"):
                out = await out
            rec.update(ok=True, size=len(json.dumps(out, default=str)))
            return out
        except ToolError as exc:
            rec.update(ok=False, error=str(exc))
            raise
        except Exception as exc:  # reported to the client as a tool error with the reason
            rec.update(ok=False, error=f"{type(exc).__name__}: {exc}")
            raise ToolError(f"{tool} failed: {type(exc).__name__}: {exc}") from exc
        finally:
            rec["ms"] = round((time.perf_counter() - t0) * 1000, 1)
            self.calls.append(rec)
            try:
                await self.svc.bus.publish("mcp.call", rec, args.get("incident_id") if isinstance(args, dict) else None)
            except Exception:  # logging must never break a call
                log.exception("could not publish mcp.call")

    def list_acl(self) -> dict[str, list[str]]:
        return {k: list(v) for k, v in TOOL_ACL.items()}

    # ------------------------------------------------------------------ tools
    def _register(self) -> None:
        srv = self.server
        hub = self

        @srv.tool(description="Summary of the live simulated city: version, roads, vehicles, signals, closures and power zones.")
        async def get_city_state(ctx: Context) -> dict:
            def fn():
                s = hub.svc
                summ = {k: v for k, v in s.state.summary().items() if k != "authority"}
                summ["power_zones_live"] = [z.model_dump() for z in s.state.telemetry.power.zones]
                summ["open_incidents"] = [i.id for i in s.incidents.active()]
                summ["source"] = "live-simulation"
                return summ
            return await hub._run(ctx, "get_city_state", {}, fn)

        @srv.tool(description="Live traffic: one road's load (vehicles, stopped, speed, density, closed) or the most congested roads, plus signal states.")
        async def get_traffic_status(ctx: Context, road_id: Annotated[Optional[int], Field(ge=0)] = None,
                                     top: Annotated[int, Field(ge=1, le=20)] = 5) -> dict:
            def fn():
                s = hub.svc
                if road_id is not None:
                    if road_id not in s.state.roads:
                        raise ToolError(f"unknown road {road_id}")
                    roads = [s.state.road_load(road_id)]
                else:
                    loads = [s.state.road_load(r) for r in {v.road for v in s.state.telemetry.vehicles}]
                    roads = sorted((l for l in loads if l["density_per_100m"] is not None), key=lambda l: -l["density_per_100m"])[:top]
                return {"roads": roads, "signals": [x.model_dump() for x in s.state.telemetry.signals],
                        "closures": list(s.state.telemetry.closures), "state_version": s.state.version, "source": "live-simulation"}
            return await hub._run(ctx, "get_traffic_status", {"road_id": road_id, "top": top}, fn)

        @srv.tool(description="One incident: type, place, status, required agents, actions and their status, RCCA plan check.")
        async def get_incident_details(ctx: Context, incident_id: Annotated[str, Field(pattern=r"^INC-\d{4}$")]) -> dict:
            def fn():
                s = hub.svc
                inc = s.incidents.incidents.get(incident_id)
                if not inc:
                    raise ToolError(f"unknown incident {incident_id}")
                return {"incident": inc.model_dump(), "source": "live-simulation",
                        "actions": [{"id": a.id, "type": a.type, "agent": a.agent, "status": a.status, "resource": a.resource}
                                    for a in s.executor.for_incident(incident_id)]}
            return await hub._run(ctx, "get_incident_details", {"incident_id": incident_id}, fn)

        @srv.tool(description="Emergency units in the simulation that are not assigned to an incident, optionally for one service.")
        async def get_available_emergency_units(ctx: Context, service: Optional[Literal["hospital", "fire", "police"]] = None) -> dict:
            def fn():
                units = [u for u in hub.svc.emergency.units() if not u["assigned_to"] and (service is None or u["service"] == service)]
                return {"available": [{k: u[k] for k in ("id", "service", "label", "road", "x", "z")} for u in units],
                        "count": len(units), "source": "live-simulation"}
            return await hub._run(ctx, "get_available_emergency_units", {"service": service}, fn)

        @srv.tool(description="Live power state of one zone or all zones, with the critical facilities each zone supplies.")
        async def get_power_zone_status(ctx: Context, zone: Annotated[Optional[str], Field(pattern=r"^[A-Za-z0-9_-]{1,16}$")] = None) -> dict:
            def fn():
                s = hub.svc
                zones = [zone] if zone else sorted(s.state.power_zones)
                if zone and zone not in s.state.power_zones:
                    raise ToolError(f"unknown power zone {zone}")
                out = []
                for z in zones:
                    out.append({**s.energy.zone_state(z), "critical": s.knowledge.critical_in_zone(z),
                                "backup": [f for f in s.state.telemetry.power.backup if (s.state.facilities.get(f) and s.state.facilities[f].zone == z)]})
                return {"zones": out, "source": "live-simulation + knowledge graph"}
            return await hub._run(ctx, "get_power_zone_status", {"zone": zone}, fn)

        @srv.tool(description="Read-only SPARQL SELECT/ASK over the city knowledge graph (prefix um: is predefined).")
        async def query_knowledge_graph(ctx: Context, sparql: Annotated[str, Field(min_length=6, max_length=2000)],
                                        limit: Annotated[int, Field(ge=1, le=200)] = 50) -> dict:
            def fn():
                rows = hub.svc.knowledge.query(sparql, limit=limit)
                return {"rows": rows, "count": len(rows), "source": "knowledge graph (RDFLib)"}
            return await hub._run(ctx, "query_knowledge_graph", {"sparql": sparql[:200], "limit": limit}, fn)

        @srv.tool(description="Ontology questions answered by formal inference (OWL 2 RL + SPARQL rules): at-risk facilities, "
                              "class hierarchy, classes of an individual, safety rules for an incident type, all inferences.")
        async def query_ontology(ctx: Context, question: Literal["at_risk", "class_hierarchy", "classes_of", "safety_rules", "inferences"],
                                 subject: Annotated[Optional[str], Field(max_length=64)] = None) -> dict:
            async def fn():
                kg = hub.svc.knowledge
                if question in ("at_risk", "inferences"):
                    inf = await asyncio.to_thread(kg.infer)    # OWL-RL can take a second on the full city
                    if question == "at_risk":
                        return {"critical_at_risk": inf["critical_at_risk"], "engine": inf["engine"], "source": "ontology inference"}
                    return {**{k: v for k, v in inf.items()}, "source": "ontology inference"}
                if question == "class_hierarchy":
                    rows = kg.query("SELECT ?cls ?parent WHERE { ?cls a owl:Class ; rdfs:subClassOf ?parent . FILTER(isIRI(?parent)) } ORDER BY ?cls"
                                    .replace("SELECT", "PREFIX owl: <http://www.w3.org/2002/07/owl#>\nSELECT", 1))
                    return {"subclass_of": rows, "source": "ontology (urbanmind.ttl)"}
                if question == "classes_of":
                    if not subject:
                        raise ToolError("classes_of needs a subject, e.g. H-01")
                    return {"subject": subject, "classes": kg.facility_kind(subject), "source": "ontology (rdfs:subClassOf*)"}
                types = [subject] if subject else ["road_accident", "building_fire", "power_outage", "traffic_congestion", "compound"]
                return {"rules": kg.rules_for(types), "source": "ontology safety rules"}
            return await hub._run(ctx, "query_ontology", {"question": question, "subject": subject}, fn)

        @srv.tool(description="Semantic search (RAG) over the curated emergency guidelines: procedures, traffic, fire, power, project rules.")
        async def retrieve_emergency_guidelines(ctx: Context, query: Annotated[str, Field(min_length=3, max_length=400)],
                                                k: Annotated[int, Field(ge=1, le=8)] = 4,
                                                topic: Optional[Literal["procedures", "traffic", "fire", "power", "project"]] = None) -> dict:
            def fn():
                hits = hub.svc.rag.search(query, k=k, provenance=["curated-synthetic"], topic=topic)
                return {"passages": hits, "embedder": hub.svc.rag.embedder.name, "source": "curated repository (synthetic project guidance)"}
            return await hub._run(ctx, "retrieve_emergency_guidelines", {"query": query, "k": k, "topic": topic}, fn)

        @srv.tool(description="Previous incidents verified by the Evaluator Agent in this simulation, most similar first.")
        async def retrieve_previous_incidents(ctx: Context, query: Annotated[str, Field(min_length=3, max_length=400)],
                                              k: Annotated[int, Field(ge=1, le=8)] = 3) -> dict:
            def fn():
                hits = hub.svc.rag.search(query, k=k, provenance=["live-simulation"], min_score=-1.0)
                return {"incidents": hits, "count": len(hits), "source": "verified incidents (live-simulation)"}
            return await hub._run(ctx, "retrieve_previous_incidents", {"query": query, "k": k}, fn)

        @srv.tool(description="Search the whole knowledge repository (curated + verified incidents + external sources if the operator enabled them).")
        async def search_knowledge_repository(ctx: Context, query: Annotated[str, Field(min_length=3, max_length=400)],
                                              k: Annotated[int, Field(ge=1, le=10)] = 5, include_online: bool = False) -> dict:
            async def fn():
                s = hub.svc
                hits = s.rag.search(query, k=k)
                online = {"enabled": s.online.enabled, "used": False}
                if include_online and s.online.enabled:
                    extra = await s.online.lookup(query)
                    hits = hits + extra
                    online.update(used=True, results=len(extra), error=s.online.last_error)
                return {"passages": hits, "online": online, "source": "knowledge repository"}
            return await hub._run(ctx, "search_knowledge_repository", {"query": query, "k": k, "include_online": include_online}, fn)
