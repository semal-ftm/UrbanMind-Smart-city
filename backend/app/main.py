"""FastAPI application: REST API + WebSocket for the UrbanMind-X agent backend (Phase D).

Run from the backend folder:  python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
"""
from __future__ import annotations

import asyncio
import json
import logging
from contextlib import asynccontextmanager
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
from .agents.registry import SPECS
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
from .models import CityStatic, IncidentRequest, Telemetry
from .policy import RULES as POLICY_RULES
from .rcca import RCCA, RccaPlanner
from .shadow import MODEL as SHADOW_MODEL
from . import bench
from .runtime import AgentRuntime
from .state import CityState, UnknownTarget

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("urbanmind")
PROTOCOL_VERSION = 4


class Services:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.db = Database(settings.database_path)
        self.bus = EventBus(self.db)
        self.memory = MemoryHub(self.db)
        self.runtime = AgentRuntime(self.bus, self.memory)
        self.state = CityState()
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
                "recent": list(self.bus.recent)[-120:]}


def create_app(settings: Optional[Settings] = None) -> FastAPI:
    settings = settings or load_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.svc = Services(settings)
        summary = asyncio.create_task(_summary_loop(app))
        log.info("UrbanMind-X backend ready; LLM: %s", app.state.svc.llm.describe())
        yield
        summary.cancel()
        await app.state.svc.incidents.drain()
        app.state.svc.db.close()

    app = FastAPI(title="UrbanMind-X agent backend", version="0.4.0-phaseD", lifespan=lifespan)
    app.add_middleware(CORSMiddleware, allow_origins=list(settings.allowed_origins), allow_methods=["GET", "POST"],
                       allow_headers=["Content-Type"])

    def svc() -> Services:
        return app.state.svc

    # ---------- REST ----------
    @app.get("/api/health")
    async def health():
        s = svc()
        return {"status": "ok", "phase": "D", "approval_mode": s.executor.approval_mode, "planner_mode": s.planner.mode, "llm": s.llm.describe(), "city_loaded": s.state.loaded,
                "state_version": s.state.version, "clients": len(s.bus.clients)}

    @app.get("/api/agents")
    async def agents():
        s = svc()
        return [{**a.model_dump(), "contract": {"inputs": SPECS[a.name].inputs, "outputs": SPECS[a.name].outputs,
                                                 "activation": SPECS[a.name].activation, "tools": SPECS[a.name].tools}}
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
