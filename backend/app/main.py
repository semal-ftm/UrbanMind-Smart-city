"""FastAPI application: REST API + WebSocket + MCP server for the UrbanMind-X agent backend (Phase E).

Run from the backend folder:  python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from contextlib import AsyncExitStack, asynccontextmanager
from typing import Any, Optional

from fastapi import Body, FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import PlainTextResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import ValidationError

from .adapters.threejs import ThreeJsAdapter
from .adapters import sumo as sumo_adapter
from .agents.coordinator import CoordinatorAgent
from .agents.emergency import EmergencyAgent
from .agents.energy import EnergyAgent
from .agents.evaluator import EvaluatorAgent
from .agents.knowledge import KnowledgeAgent, QueryError
from .agents.registry import SPECS, SYSTEM_TYPE
from .beliefs import BeliefHub
from .kea import KEA
from .mcp_client import AgentMcpClient, McpCallError
from .mcp_server import McpHub
from .online import OnlineRepository
from .rag import RagStore, incident_chunk
from .situation import SituationMonitor
from .swarm import SwarmHost
from .agents.routing import RoutingAgent
from .agents.traffic import TrafficAgent
from .agents.vision import VisionAgent
from .bus import EventBus
from .config import Settings, load_settings
from .db import Database
from .executor import Executor
from .incidents import IncidentService
from .llm import LLMProvider
from .memory import KINDS, MemoryHub
from .models import CityStatic, IncidentRequest, SymptomReport, Telemetry
from .policy import RULES as POLICY_RULES
from .rcca import RCCA, RccaPlanner
from .shadow import MODEL as SHADOW_MODEL
from . import bench
from .runtime import AgentRuntime
from .state import CityState, UnknownTarget

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("urbanmind")
PROTOCOL_VERSION = 5


class Services:
    def __init__(self, settings: Settings, mcp_hub: Optional[McpHub] = None):
        self.settings = settings
        self.db = Database(settings.database_path)
        self.bus = EventBus(self.db)
        self.memory = MemoryHub(self.db)
        self.runtime = AgentRuntime(self.bus, self.memory)
        self.state = CityState()
        self.runtime.version = lambda: self.state.version
        self.beliefs = BeliefHub(self.bus, lambda: self.state.version)
        self.adapter = ThreeJsAdapter()
        self.llm = LLMProvider(settings)
        self.vision = VisionAgent(self.state, self.memory.for_agent("vision"))
        self.routing = RoutingAgent(self.state, self.memory.for_agent("routing"))
        self.emergency = EmergencyAgent(self.state, self.runtime, self.memory.for_agent("emergency"), self.routing)
        self.traffic = TrafficAgent(self.state, self.runtime, self.memory.for_agent("traffic"), self.routing)
        self.knowledge = KnowledgeAgent(self.state, self.runtime, self.memory.for_agent("knowledge"))
        self.energy = EnergyAgent(self.state, self.runtime, self.memory.for_agent("energy"), self.knowledge)
        self.evaluator = EvaluatorAgent(self.bus, self.runtime, self.memory.for_agent("evaluator"), self.routing)
        self.coordinator = CoordinatorAgent(self.state, self.runtime, self.memory.for_agent("coordinator"), self.llm,
                                            team={"emergency": self.emergency, "routing": self.routing, "traffic": self.traffic,
                                                  "knowledge": self.knowledge, "energy": self.energy})
        self.memory.read_working = self.coordinator.read_working
        self.incidents = IncidentService(self.state, self.bus, self.db, self.runtime, self.vision, self.coordinator)
        self.executor = Executor(self.bus, self.runtime, self.adapter, self.routing, self.emergency,
                                 incident=lambda i: self.incidents.incidents.get(i), on_incident_change=self.incidents.publish,
                                 energy=self.energy, knowledge=self.knowledge)
        self.executor.evaluator = self.evaluator
        # Phase D: RCCA plan check inside the Coordinator, before the policy gate and the operator.
        self.planner = RccaPlanner(self.state, self.runtime, self.memory.for_agent("coordinator"), self.routing, self.emergency,
                                   self.energy, self.knowledge, incident=lambda i: self.incidents.incidents.get(i),
                                   actions=lambda: list(self.executor.actions.values()))
        if settings.planner_mode in ("rcca", "off"):
            self.planner.mode = settings.planner_mode
        self.coordinator.planner = self.planner
        self.evaluator.planner = self.planner
        self.bench = bench.BenchmarkJobs(settings.database_path.parent / "bench")
        self.incidents.executor = self.executor
        self.incidents.evaluator = self.evaluator
        self.tasks: set[asyncio.Task] = set()
        # ---------- Phase E ----------
        self.vision.power_state = lambda zone: self.energy.zone_state(zone) if self.state.loaded else None
        self.incidents.beliefs = self.beliefs
        self.incidents.knowledge = self.knowledge
        self.rag = RagStore(settings.rag_embedder)
        self.online = OnlineRepository(settings.knowledge_repo_url, settings.online_sources)
        self.mcp = mcp_hub or McpHub(lambda: self)
        self.kea = KEA(self.mcp, self.llm, self.bus)
        self.knowledge.kea = self.kea
        self.swarm = SwarmHost(self.state, self.adapter, self.bus, self.executor, self.energy)
        self.swarm.enabled = settings.swarm_mode != "off"
        self.situation = SituationMonitor(self.state, self.runtime, self.beliefs, self.knowledge, self.energy, self.emergency)
        self.evaluator.route_of = self._route_of
        self.evaluator.sim_clock = self._sim_clock
        self.evaluator.on_verified = lambda ev: self.rag.add([incident_chunk(ev)]) if self.rag.ready else None
        self.bus.listeners.append(self._kg_listener)
        self.runtime.subscribe("road.blocked", "routing", self._routing_on_blocked)
        self.runtime.subscribe("road.blocked", "traffic", self._told("traffic", "blocked", True))
        self.runtime.subscribe("road.opened", "traffic", self._told("traffic", "blocked", False))
        self.runtime.subscribe("road.blocked", "knowledge", lambda m: self.knowledge.note_closure(None, int(m.data["road"])))
        self.runtime.subscribe("zone.power", "traffic", self._told("traffic", "powered", None))
        self.runtime.subscribe("zone.power", "coordinator", self._told("coordinator", "powered", None))
        for spec in SPECS.values():
            rules = self.memory.for_agent(spec.name).rule("deductive_rules") or [{"id": r.split(" ")[0], "text": r} for r in spec.rules]
            self.beliefs.of(spec.name).rules = rules

    # ---------- Phase E wiring ----------
    def _sim_clock(self) -> Optional[float]:
        """Simulation seconds from the latest telemetry, or None while it is stale (no simulation tab sending)."""
        at = self.state.telemetry_at
        if at is None or time.time() - at > 15:
            return None
        return float(self.state.telemetry.sim_time)

    def _route_of(self, incident_id: str, unit: str) -> Optional[dict[str, Any]]:
        r = next((a for a in self.executor.for_incident(incident_id) if a.type == "set_route" and a.params.get("unit") == unit), None)
        return r.params if r else None

    def _kg_listener(self, ev: dict[str, Any]) -> None:
        t, d = ev["type"], ev.get("data") or {}
        if t == "incident.created":
            self.knowledge.add_incident(d["incident"])
        elif t == "action.executed":
            a = d["action"]
            if a["type"] == "dispatch_unit":
                self.knowledge.note_dispatch(a["incident_id"], a["params"]["unit"], a["params"].get("service", ""))
            elif a["type"] == "close_road":
                self.knowledge.note_closure(a["incident_id"], int(a["params"]["road"]))

    def _told(self, agent: str, predicate: str, value: Any):
        async def handler(msg) -> None:
            data = msg.data
            subject = f"road:{data['road']}" if "road" in data else f"zone:{data.get('zone')}"
            val = data.get("powered") if value is None else value
            await self.beliefs.of(agent).revise(subject, predicate, val, source=f"{msg.sender} ({msg.id}, topic {msg.topic})",
                                                confidence=0.9, status="unverified", reasoning="told",
                                                reason=f"told by the {msg.sender} agent on topic {msg.topic}")
        return handler

    async def _routing_on_blocked(self, msg) -> None:
        road = int(msg.data["road"])
        bb = self.beliefs.of("routing")
        await bb.revise(f"road:{road}", "blocked", True, source=f"vision ({msg.id})", confidence=0.9, status="unverified",
                        reasoning="told", reason="told by the Vision Agent on topic road.blocked")
        confirmed = await bb.verify(f"road:{road}", "blocked")      # safety-critical: check the simulator first
        if confirmed is False:
            return
        routes = {}
        for d in self.executor.actions.values():
            if d.type == "dispatch_unit" and d.status == "executed":
                r = self._route_of(d.incident_id, d.params["unit"])
                if r:
                    routes[d.params["unit"]] = [int(s["road"]) for s in r.get("steps") or []]
        derived, trace = self.routing.deduce([road], routes)
        need = sorted(c[0] for c in derived if c[1] == "needs_alternative")
        await self.runtime.trace("routing", "deductive", f"Road {road} is blocked: which routes must change?", trace, None,
                                 {"excluded_roads": [road], "routes_needing_alternative": need, "active_routes": len(routes)})
        if need:
            await self.executor.reroute_for_closure(road)

    @staticmethod
    def adapter_sumo_status() -> dict[str, Any]:
        return sumo_adapter.status()

    def spawn(self, coro) -> None:
        task = asyncio.create_task(coro)
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    def hello(self) -> dict[str, Any]:
        return {"protocol": PROTOCOL_VERSION, "agents": [a.model_dump() for a in self.runtime.agents.values()],
                "state": self.state.summary(), "adapter": self.adapter.describe(), "llm": self.llm.describe(),
                "incidents": [i.model_dump() for i in self.incidents.incidents.values()],
                "actions": [a.model_dump() for a in self.executor.actions.values()],
                "approval_mode": self.executor.approval_mode,
                "evaluations": [e.model_dump() for e in self.evaluator.evaluations.values()],
                "knowledge": self.knowledge.stats(), "eta_calibration": self.routing.calibration,
                "planner_mode": self.planner.mode, "plans": list(self.planner.records.values())[-20:],
                "benchmark": self.bench.status(),
                "system": {"type": SYSTEM_TYPE, "agent_types": {s.name: s.agent_type for s in SPECS.values()}},
                "swarm": self.swarm.last_round or {"enabled": self.swarm.enabled},
                "rag": self.rag.describe(), "mcp_tools": sorted(self.mcp.list_acl()), "online": self.online.describe(),
                "kea_history": self.kea.history[-3:],
                "recent": list(self.bus.recent)[-120:]}

    async def startup(self) -> None:
        """Background start-up work: embed the knowledge repository, load verified incidents, fetch online sources."""
        await asyncio.to_thread(self.rag.build)
        olds = [r["value"] for r in self.memory.for_agent("evaluator").episodes(200, prefix="verified:")]
        if olds:
            self.rag.add([incident_chunk(ev) for ev in olds if isinstance(ev, dict) and ev.get("id")])
        if self.online.repo_url:
            chunks = await self.online.fetch_repository()
            if chunks:
                await asyncio.to_thread(self.rag.add, chunks)


def create_app(settings: Optional[Settings] = None) -> FastAPI:
    settings = settings or load_settings()

    mcp_hub = McpHub(lambda: app.state.svc)
    mcp_http = mcp_hub.server.streamable_http_app(streamable_http_path="/") if settings.mcp_http else None

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        svc_ = Services(settings, mcp_hub)
        app.state.svc = svc_
        summary = asyncio.create_task(_summary_loop(app))
        swarm = asyncio.create_task(svc_.swarm.run())
        svc_.spawn(svc_.startup())
        log.info("UrbanMind-X backend ready; LLM: %s", svc_.llm.describe())
        async with AsyncExitStack() as stack:
            if mcp_http is not None:
                await stack.enter_async_context(mcp_hub.server.session_manager.run())
            yield
            summary.cancel()
            swarm.cancel()
            await svc_.incidents.drain()
            for t in list(svc_.tasks):
                t.cancel()
        svc_.db.close()

    app = FastAPI(title="UrbanMind-X agent backend", version="0.5.0-phaseE", lifespan=lifespan)
    if mcp_http is not None:
        app.mount("/mcp", mcp_http)
    app.add_middleware(CORSMiddleware, allow_origins=list(settings.allowed_origins), allow_methods=["GET", "POST"],
                       allow_headers=["Content-Type"])

    def svc() -> Services:
        return app.state.svc

    # ---------- REST ----------
    @app.get("/api/health")
    async def health():
        s = svc()
        return {"status": "ok", "phase": "E", "system": SYSTEM_TYPE, "rag": s.rag.describe()["embedder"], "swarm": s.swarm.enabled, "approval_mode": s.executor.approval_mode, "planner_mode": s.planner.mode, "llm": s.llm.describe(), "city_loaded": s.state.loaded,
                "state_version": s.state.version, "clients": len(s.bus.clients)}

    @app.get("/api/agents")
    async def agents():
        s = svc()
        return [{**a.model_dump(), "contract": SPECS[a.name].contract(), "activations": s.runtime.activations.get(a.name, 0)}
                for a in s.runtime.agents.values()]

    @app.get("/api/state")
    async def state():
        return {**svc().state.summary(), "adapter": svc().adapter.describe()}

    @app.get("/api/roads/{road_id}")
    async def road(road_id: int):
        s = svc()
        if road_id not in s.state.roads:
            raise HTTPException(404, "Unknown road")
        return {**s.state.roads[road_id].model_dump(), "load": s.vision.road_evidence(road_id)}

    @app.get("/api/incidents")
    async def incidents():
        return [i.model_dump() for i in svc().incidents.incidents.values()]

    @app.get("/api/incidents/{incident_id}")
    async def incident(incident_id: str):
        s = svc()
        inc = s.incidents.incidents.get(incident_id)
        if not inc:
            raise HTTPException(404, "Unknown incident")
        return {"incident": inc.model_dump(), "timeline": s.db.events(incident_id)}

    @app.post("/api/incidents", status_code=201)
    async def create_incident(req: IncidentRequest):
        try:
            return await svc().incidents.report(req)
        except UnknownTarget as exc:
            raise HTTPException(422, str(exc))

    @app.post("/api/incidents/{incident_id}/close")
    async def close_incident(incident_id: str):
        inc = await svc().incidents.close(incident_id)
        if not inc:
            raise HTTPException(404, "Unknown incident")
        return inc.model_dump()

    @app.get("/api/actions")
    async def actions(incident_id: Optional[str] = None):
        s = svc()
        return [a.model_dump() for a in s.executor.actions.values() if not incident_id or a.incident_id == incident_id]

    @app.post("/api/incidents/{incident_id}/actions/{decision}")
    async def decide(incident_id: str, decision: str, action_ids: Optional[list[str]] = None):
        if decision not in ("approve", "reject"):
            raise HTTPException(404, "Unknown decision")
        s = svc()
        if incident_id not in s.incidents.incidents:
            raise HTTPException(404, "Unknown incident")
        return await s.executor.decide(incident_id, action_ids, decision)

    @app.get("/api/policy")
    async def policy():
        return {"rules": POLICY_RULES, "approval_mode": svc().executor.approval_mode}

    # ---------- Phase C: knowledge graph and evaluations ----------
    @app.get("/api/knowledge")
    async def knowledge():
        s = svc()
        rules = s.knowledge.query("SELECT ?rule ?label ?comment WHERE { ?rule a um:SafetyRule ; rdfs:label ?label ; rdfs:comment ?comment } ORDER BY ?rule")
        return {"stats": s.knowledge.stats(), "safety_rules": rules, "namespace": "https://urbanmind-x.local/ontology#"}

    @app.get("/api/knowledge/graph.ttl", response_class=PlainTextResponse)
    async def knowledge_graph():
        s = svc()
        with s.knowledge._lock:
            return PlainTextResponse(s.knowledge.graph.serialize(format="turtle"), media_type="text/turtle")

    @app.post("/api/knowledge/query")
    async def knowledge_query(query: str = Body(..., embed=True)):
        try:
            rows = await asyncio.to_thread(svc().knowledge.query, query)
        except QueryError as exc:
            raise HTTPException(400, str(exc))
        return {"rows": rows, "count": len(rows)}

    @app.get("/api/evaluations")
    async def evaluations(incident_id: Optional[str] = None):
        s = svc()
        return {"eta_calibration": s.routing.calibration,
                "evaluations": [e.model_dump() for e in s.evaluator.evaluations.values() if not incident_id or e.incident_id == incident_id]}

    # ---------- Phase D: RCCA plan check and benchmarks ----------
    @app.get("/api/planner")
    async def planner():
        s = svc()
        return {"mode": s.planner.mode, "rcca": RCCA, "shadow_model": SHADOW_MODEL, "shadow_eta_factor": s.planner.eta_factor,
                "simulator": "built-in shadow model", "sumo": s.adapter_sumo_status()}

    @app.post("/api/planner")
    async def set_planner(mode: str = Body(..., embed=True)):
        s = svc()
        if mode not in ("rcca", "off"):
            raise HTTPException(400, "mode must be rcca or off")
        s.planner.mode = mode
        await s.bus.publish("planner.mode", {"mode": mode})
        return {"mode": mode}

    @app.get("/api/plans/{incident_id}")
    async def plan_record(incident_id: str):
        rec = svc().planner.records.get(incident_id)
        if not rec:
            raise HTTPException(404, "No plan check for this incident")
        return rec

    @app.get("/api/benchmarks/latest")
    async def bench_latest():
        report = svc().bench.latest()
        if not report:
            raise HTTPException(404, "No benchmark has been run yet")
        return report

    @app.post("/api/benchmarks/run", status_code=202)
    async def bench_run(seeds: int = Body(3, embed=True)):
        s = svc()
        if not 1 <= seeds <= 10:
            raise HTTPException(400, "seeds must be 1-10")
        started = s.bench.start(seeds, s.bus)
        if not started:
            raise HTTPException(409, "A benchmark is already running")
        return s.bench.status()

    # ---------- Phase E: beliefs, reasoning, KG, ontology, RAG, MCP, KEA, swarm ----------
    @app.get("/api/system")
    async def system():
        s = svc()
        return {"type": SYSTEM_TYPE, "agents": {n: {"type": sp.agent_type, "title": sp.title} for n, sp in SPECS.items()},
                "activations": s.runtime.activations, "subscriptions": {t: [a for a, _ in v] for t, v in s.runtime.subscriptions.items()},
                "mcp": {"tools": s.mcp.list_acl(), "http": settings.mcp_http}, "rag": s.rag.describe(), "online": s.online.describe(),
                "swarm": {"enabled": s.swarm.enabled, "controllers": len(s.swarm.controllers)}, "llm": s.llm.describe()}

    @app.get("/api/beliefs")
    async def beliefs_all():
        s = svc()
        return {name: s.beliefs.of(name).snapshot() for name in SPECS}

    @app.get("/api/beliefs/{agent}")
    async def beliefs(agent: str):
        if agent not in SPECS:
            raise HTTPException(404, "Unknown agent")
        return svc().beliefs.of(agent).snapshot()

    @app.post("/api/beliefs/{agent}/verify")
    async def verify_belief(agent: str, subject: str = Body(...), predicate: str = Body(...)):
        if agent not in SPECS:
            raise HTTPException(404, "Unknown agent")
        return {"result": await svc().beliefs.of(agent).verify(subject, predicate)}

    @app.get("/api/kg/view")
    async def kg_view():
        return await asyncio.to_thread(svc().knowledge.graph_view)

    @app.get("/api/ontology/inferences")
    async def ontology_inferences():
        return await asyncio.to_thread(svc().knowledge.infer)

    @app.get("/api/rag/search")
    async def rag_search(q: str, k: int = 4):
        if not 3 <= len(q) <= 400 or not 1 <= k <= 10:
            raise HTTPException(400, "q must be 3-400 characters and k 1-10")
        s = svc()
        return {"hits": await asyncio.to_thread(s.rag.search, q, k), "store": s.rag.describe()}

    @app.get("/api/mcp/tools")
    async def mcp_tools():
        s = svc()
        return {"tools": await AgentMcpClient(s.mcp, "operator").list_tools(), "acl": s.mcp.list_acl(),
                "http_endpoint": "/mcp/" if settings.mcp_http else None}

    @app.get("/api/mcp/calls")
    async def mcp_calls():
        return list(svc().mcp.calls)[-100:]

    @app.post("/api/mcp/call")
    async def mcp_call(tool: str = Body(...), args: dict = Body(default={}), as_agent: str = Body("operator")):
        if as_agent not in tuple(SPECS) + ("operator", "external"):
            raise HTTPException(400, "unknown caller")
        try:
            return {"ok": True, "result": await AgentMcpClient(svc().mcp, as_agent).call(tool, args)}
        except McpCallError as exc:
            return {"ok": False, "error": str(exc)}

    @app.post("/api/kea/ask")
    async def kea_ask(question: str = Body(..., embed=True), include_online: bool = Body(False, embed=True)):
        if not 3 <= len(question) <= 400:
            raise HTTPException(400, "question must be 3-400 characters")
        return await svc().kea.answer(question, include_online)

    @app.get("/api/swarm")
    async def swarm_state():
        s = svc()
        return s.swarm.last_round or {"enabled": s.swarm.enabled, "round": 0}

    @app.post("/api/swarm")
    async def swarm_set(mode: str = Body(..., embed=True)):
        if mode not in ("on", "off"):
            raise HTTPException(400, "mode must be on or off")
        s = svc()
        s.swarm.enabled = mode == "on"
        await s.bus.publish("swarm.mode", {"enabled": s.swarm.enabled})
        return {"enabled": s.swarm.enabled}

    @app.post("/api/swarm/tick")
    async def swarm_tick(apply: bool = Body(True, embed=True)):
        return await svc().swarm.tick(apply=apply)

    @app.post("/api/symptoms", status_code=201)
    async def symptoms(rep: SymptomReport):
        try:
            return await svc().incidents.report_symptoms(rep)
        except UnknownTarget as exc:
            raise HTTPException(422, str(exc))

    @app.get("/api/memory/{agent}")
    async def memory(agent: str, incident_id: Optional[str] = None):
        if agent not in SPECS:
            raise HTTPException(404, "Unknown agent")
        return {**await svc().memory.for_agent(agent).snapshot(incident_id), "kinds": KINDS}

    # ---------- WebSocket ----------
    @app.websocket("/ws")
    async def ws_endpoint(ws: WebSocket):
        origin = ws.headers.get("origin")
        if origin and origin not in settings.allowed_origins:
            await ws.close(code=4403)
            return
        await ws.accept()
        s = svc()
        s.bus.clients.add(ws)
        s.adapter.connected_clients = len(s.bus.clients)
        await ws.send_text(json.dumps({"type": "hello", "data": s.hello()}, default=str))
        try:
            while True:
                raw = await ws.receive_text()
                await _handle(s, ws, raw)
        except WebSocketDisconnect:
            pass
        finally:
            s.bus.clients.discard(ws)
            s.adapter.drop_client(ws)
            s.adapter.connected_clients = len(s.bus.clients)

    return app


async def _reply(ws: WebSocket, type_: str, data: dict[str, Any], ref: Any = None) -> None:
    await ws.send_text(json.dumps({"type": type_, "data": data, "ref": ref}, default=str))


async def _handle(s: Services, ws: WebSocket, raw: str) -> None:
    try:
        msg = json.loads(raw)
        kind, data, ref = msg.get("type"), msg.get("data") or {}, msg.get("ref")
    except (json.JSONDecodeError, AttributeError):
        await _reply(ws, "error", {"message": "Malformed message"})
        return
    try:
        if kind == "city.static":
            summary = s.state.load_static(CityStatic.model_validate(data))
            s.adapter.set_sim_client(ws)  # this tab runs the simulation that approved actions are applied to
            s.memory.for_agent("coordinator").set_fact("city_summary", {k: summary[k] for k in
                                                       ("roads", "intersections", "junctions", "facilities", "power_zones", "buildings")})
            s.memory.for_agent("coordinator").set_fact("facilities", [f.model_dump() for f in s.state.facilities.values()])
            s.memory.for_agent("coordinator").set_fact("power_zones", [p.model_dump() for p in s.state.power_zones.values()])
            summary = {**summary, "knowledge": await asyncio.to_thread(s.knowledge.build)}
            await _reply(ws, "city.ack", summary, ref)
            await s.bus.publish("state.summary", summary, persist=False)
        elif kind == "city.telemetry":
            version = s.state.ingest(Telemetry.model_validate(data))
            s.vision.learn()
            await _reply(ws, "telemetry.ack", {"version": version}, ref)
            try:
                await s.situation.on_telemetry()
            except Exception:  # perception problems must never stop telemetry
                log.exception("situation monitor failed")
        elif kind == "incident.create":
            result = await s.incidents.report(IncidentRequest.model_validate(data))
            await _reply(ws, "incident.result", result, ref)
        elif kind == "incident.close":
            # In the background: releasing units waits for acknowledgements that arrive on this same socket.
            async def close_and_reply(incident_id=str(data.get("id"))):
                inc = await s.incidents.close(incident_id)
                await _reply(ws, "incident.closed", {"id": incident_id, "found": inc is not None}, ref)
            s.spawn(close_and_reply())
        elif kind == "action.ack":
            if not s.adapter.acknowledge(data):
                s.spawn(s.executor.late_ack(data))  # arrived after the timeout: reconcile, do not hide it
        elif kind == "unit.event":
            s.spawn(s.executor.unit_event(data))
        elif kind == "action.decide":
            # Runs in the background: execution waits for acknowledgements that arrive on this same socket.
            decision = data.get("decision")
            if decision not in ("approve", "reject") or str(data.get("incident_id")) not in s.incidents.incidents:
                await _reply(ws, "error", {"message": "Invalid decision", "for": kind}, ref)
                return
            ids = [str(i) for i in data.get("action_ids") or []] or None
            s.spawn(s.executor.decide(str(data["incident_id"]), ids, decision, by="operator"))
        elif kind == "approval.mode":
            mode = data.get("mode")
            if mode not in ("operator", "auto"):
                await _reply(ws, "error", {"message": "Invalid approval mode", "for": kind}, ref)
                return
            s.executor.approval_mode = mode
            await s.bus.publish("approval.mode", {"mode": mode})
        elif kind == "planner.mode":
            mode = data.get("mode")
            if mode not in ("rcca", "off"):
                await _reply(ws, "error", {"message": "Invalid planner mode", "for": kind}, ref)
                return
            s.planner.mode = mode
            await s.bus.publish("planner.mode", {"mode": mode})
        elif kind == "symptoms.report":
            result = await s.incidents.report_symptoms(SymptomReport.model_validate(data))
            await _reply(ws, "symptoms.result", result, ref)
        elif kind == "kea.ask":
            q = str(data.get("question") or "")[:400]
            if len(q) < 3:
                await _reply(ws, "error", {"message": "Ask a longer question", "for": kind}, ref)
                return

            async def ask(q=q, online=bool(data.get("include_online"))):
                try:
                    await _reply(ws, "kea.result", await s.kea.answer(q, online), ref)
                except Exception as exc:
                    await _reply(ws, "error", {"message": f"KEA failed: {exc}", "for": kind}, ref)
            s.spawn(ask())
        elif kind == "swarm.mode":
            if data.get("mode") not in ("on", "off"):
                await _reply(ws, "error", {"message": "Invalid swarm mode", "for": kind}, ref)
                return
            s.swarm.enabled = data["mode"] == "on"
            await s.bus.publish("swarm.mode", {"enabled": s.swarm.enabled})
        elif kind == "ping":
            await _reply(ws, "pong", {"version": s.state.version}, ref)
        else:
            await _reply(ws, "error", {"message": f"Unknown message type {kind!r}"}, ref)
    except (ValidationError, UnknownTarget) as exc:
        await _reply(ws, "error", {"message": str(exc)[:600], "for": kind}, ref)


async def _summary_loop(app: FastAPI) -> None:
    while True:
        await asyncio.sleep(5)
        try:
            s = app.state.svc
            await s.bus.publish("state.summary", s.state.summary(), persist=False)
        except Exception:  # keep the loop alive; the next tick retries
            log.exception("state summary failed")


app = create_app()
