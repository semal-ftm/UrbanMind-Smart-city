"""Incident lifecycle: observation -> Vision detection -> incident -> Coordinator graph."""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Any, Optional

from .agents.coordinator import CoordinatorAgent
from .agents.vision import VisionAgent
from .bus import EventBus
from .db import Database
from .models import Incident, IncidentRequest, Location, Observation, SymptomReport, Target
from .runtime import AgentRuntime
from .state import CityState, UnknownTarget

log = logging.getLogger("urbanmind.incidents")


class IncidentService:
    def __init__(self, state: CityState, bus: EventBus, db: Database, runtime: AgentRuntime,
                 vision: VisionAgent, coordinator: CoordinatorAgent):
        self.state, self.bus, self.db, self.runtime = state, bus, db, runtime
        self.vision, self.coordinator = vision, coordinator
        self.incidents: dict[str, Incident] = {}
        self._serial = db.max_incident_number()
        self._obs_serial = 0
        self._tasks: set[asyncio.Task] = set()
        self.executor = None  # set by the app (Phase B): receives proposals, releases actions on close
        self.evaluator = None  # set by the app (Phase C): evaluates the response when the incident closes
        self.beliefs = None    # set by the app (Phase E): belief bases
        self.knowledge = None  # set by the app (Phase E): dynamic knowledge graph updates

    async def publish(self, incident: Incident) -> None:
        incident.updated_at = time.time()
        self.db.save_incident(incident.id, incident.model_dump(), incident.status)
        await self.bus.publish("incident.updated", {"incident": incident.model_dump()}, incident.id)

    def active(self) -> list[Incident]:
        return [i for i in self.incidents.values() if i.status not in ("closed", "failed")]

    def _components(self, req: IncidentRequest, loc: Location) -> list[dict[str, Any]]:
        """A compound emergency at a building: fire there, an accident on its access road, an outage in its zone."""
        if req.type != "compound":
            return []
        if loc.kind != "building":
            raise UnknownTarget("A compound emergency needs a building as its target.")
        parts: list[dict[str, Any]] = [{"type": "building_fire", "location": loc.model_dump()}]
        if loc.road_id is not None:
            r = self.state.roads[loc.road_id]
            parts.append({"type": "road_accident", "location": Location(kind="road", id=str(r.id), name=f"Access road {r.id}",
                          x=(r.x1 + r.x2) / 2, z=(r.z1 + r.z2) / 2, road_id=r.id, zone=loc.zone).model_dump()})
        if loc.zone and loc.zone in self.state.power_zones:
            sub = self.state.facilities[self.state.power_zones[loc.zone].substation]
            parts.append({"type": "power_outage", "location": Location(kind="power_zone", id=loc.zone, name=f"Power zone {loc.zone}",
                          x=sub.x, z=sub.z, zone=loc.zone, facility_type="power").model_dump()})
        return parts

    async def report(self, req: IncidentRequest) -> dict[str, Any]:
        await self.runtime.status("vision", "processing", f"Validating {req.type.replace('_', ' ')} observation")
        try:
            loc = await self.runtime.tool("vision", "resolve_target", req.target.model_dump(), lambda: self.state.resolve(req.target), None)
            components = self._components(req, loc)
        except UnknownTarget as exc:
            await self.runtime.status("vision", "failed", "Observation rejected", summary=str(exc))
            raise
        self._obs_serial += 1
        obs = Observation(id=f"OBS-{int(time.time())}-{self._obs_serial:03d}", kind=req.type, location=loc,
                          severity=req.severity, note=req.note)
        self.vision.simulated.push(obs)
        detections = []
        for observation in self.vision.simulated.poll():
            detections.append(await self.runtime.tool("vision", "detect", {"observation": observation.id, "kind": observation.kind},
                                                      lambda o=observation: self.vision.detect(o, self.active()).as_dict(), None))
        detection = detections[-1]
        if detection["duplicate_of"]:
            existing = self.incidents[detection["duplicate_of"]]
            existing.observations.append(obs.id)
            existing.updated_at = time.time()
            await self.runtime.status("vision", "completed", "Duplicate alert suppressed",
                                      summary=detection["reasons"][-1], incident_id=existing.id)
            await self.bus.publish("incident.duplicate", {"incident": existing.model_dump(), "observation": obs.model_dump(),
                                                          "detection": detection}, existing.id)
            return {"status": "duplicate", "incident": existing.model_dump(), "detection": detection}

        self._serial += 1
        incident = Incident(id=f"INC-{self._serial:04d}", type=req.type, location=loc, components=components,
                            severity=req.severity, observations=[obs.id], state_version=self.state.version)
        self.incidents[incident.id] = incident
        self.db.save_incident(incident.id, incident.model_dump(), incident.status)
        await self.runtime.status("vision", "completed", "Detection confirmed", summary=" ".join(detection["reasons"]), incident_id=incident.id)
        await self.bus.publish("incident.created", {"incident": incident.model_dump(), "detection": detection}, incident.id)
        task = asyncio.create_task(self._coordinate(incident, detection))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return {"status": "created", "incident": incident.model_dump(), "detection": detection}

    async def report_symptoms(self, rep: SymptomReport) -> dict[str, Any]:
        """Abductive detection: explain the symptoms, verify, then confirm an incident or ask for more evidence."""
        await self.runtime.status("vision", "processing", f"Explaining {len(rep.cues)} symptom(s) by abduction")
        try:
            loc = await self.runtime.tool("vision", "resolve_target", rep.target.model_dump(), lambda: self.state.resolve(rep.target), None)
        except UnknownTarget as exc:
            await self.runtime.status("vision", "failed", "Symptoms rejected", summary=str(exc))
            raise
        result = await self.runtime.tool("vision", "abduce.symptoms", {"cues": rep.cues, "place": loc.name},
                                         lambda: self.vision.abduce(list(rep.cues), loc), None)
        best = result["best"]
        steps = ([{"step": "rank before verification", "ranked": result["ranked_before_verification"]},
                  {"step": "verify cues against the simulator", "checks": result["checks"]},
                  {"step": "rank after verification", "ranked": result["ranked"]}] + result["rule_trace"])
        await self.runtime.trace("vision", "abductive", f"What explains {', '.join(rep.cues)} at {loc.name}?", steps, None,
                                 {"best": best, "decision": result["decision"], "ask_for": result["ask_for"]})
        bb = self.beliefs.of("vision") if self.beliefs else None
        subject = f"{loc.kind}:{loc.id}"
        if bb and best:
            await bb.revise(subject, "hypothesis", best["hypothesis"], source="abduction", confidence=best["posterior"],
                            status="hypothesis", reasoning="abductive",
                            reason=f"best explanation of {', '.join(rep.cues)} (posterior {best['posterior']})")
        if result["decision"] != "confirm" or not best:
            ask = ", ".join(c.replace("_", " ") for c in result["ask_for"]) or "a camera check of the place"
            msg = await self.runtime.send("vision", "operator", "REQUEST",
                                          f"Not enough evidence at {loc.name}: best explanation "
                                          f"{best['hypothesis'].replace('_', ' ') if best else 'none'} ({best['posterior'] if best else 0:.0%}). "
                                          f"Please check: {ask}. Nothing was dispatched (rule V1).", None,
                                          {"result": {k: result[k] for k in ("ranked", "checks", "ask_for")}}, priority=3,
                                          evidence=[f"cue:{c}" for c in rep.cues])
            await self.runtime.status("vision", "completed", "More information requested", summary=msg.content)
            return {"status": "need_more_information", "abduction": result, "location": loc.model_dump()}
        if bb:
            await bb.revise(subject, "hypothesis", best["hypothesis"], source="abduction + simulator", confidence=best["posterior"],
                            status="verified", reasoning="abductive",
                            reason=f"confirmed: verified cue(s) {', '.join(result['supporting_verified_cues'])} support it")
        kind = best["hypothesis"]
        if kind == "power_outage":
            target = Target(kind="power_zone", id=str(loc.zone))
        elif kind in ("road_accident", "traffic_congestion") and loc.kind == "building":
            target = Target(kind="road", id=str(loc.road_id))
        else:
            target = rep.target
        note = f"abduction: {', '.join(rep.cues)} -> {kind} ({best['posterior']:.0%}); verified {', '.join(result['supporting_verified_cues'])}"
        out = await self.report(IncidentRequest(type=kind, target=target, severity=rep.severity, note=note[:280]))
        return {**out, "status": "confirmed", "incident_status": out["status"], "abduction": result}

    async def _coordinate(self, incident: Incident, detection: dict[str, Any]) -> None:
        incident.status = "coordinating"
        await self.bus.publish("incident.updated", {"incident": incident.model_dump()}, incident.id)
        try:
            await self.runtime.status("coordinator", "active", "Incident received", incident_id=incident.id)
            result = await self.coordinator.run(incident.model_dump(), detection)
            incident.required_agents = result.get("required", [])
            incident.summary, incident.summary_source = result.get("summary"), result.get("summary_source")
            deferred = any(d["status"] == "deferred" for d in result.get("delegations", []))
            selected = result.get("plan", {}).get("selected", [])
            rcca = result.get("plan", {}).get("rcca")
            if rcca:
                incident.plan_check = {"plans": len(rcca["plans"]), "chosen": rcca["chosen"], "label": rcca["chosen_label"],
                                       "fallback": rcca["fallback"], "needs_review": rcca["needs_review"], "predicted": rcca["predicted"],
                                       "why": rcca["why"]}
            actions = await self.executor.submit(incident, selected) if self.executor and selected else []
            if incident.status in ("responding", "on_scene", "stabilised"):
                pass  # auto-approval already executed something
            elif any(a.status == "awaiting_operator" for a in actions):
                incident.status = "awaiting_approval"
            else:
                incident.status = "awaiting_specialists" if deferred else "coordinating"
        except Exception as exc:
            log.exception("coordination failed for %s", incident.id)
            incident.status = "failed"
            incident.summary = f"Coordination failed: {type(exc).__name__}: {exc}"
            await self.runtime.status("coordinator", "failed", "Coordination failed", summary=incident.summary, incident_id=incident.id)
        incident.updated_at = time.time()
        self.db.save_incident(incident.id, incident.model_dump(), incident.status)
        await self.bus.publish("incident.updated", {"incident": incident.model_dump()}, incident.id)

    async def close(self, incident_id: str) -> Optional[Incident]:
        incident = self.incidents.get(incident_id)
        if not incident:
            return None
        incident.status, incident.updated_at = "closed", time.time()
        if self.executor:
            await self.executor.release(incident_id)
        if self.evaluator:
            try:
                await self.evaluator.close(incident, self.executor.for_incident(incident_id) if self.executor else [])
            except Exception:  # an evaluation problem must never block closing the incident
                log.exception("evaluation of %s failed", incident_id)
        self.db.save_incident(incident.id, incident.model_dump(), incident.status)
        if self.knowledge:
            self.knowledge.note_closed(incident.id)
        await self.bus.publish("incident.updated", {"incident": incident.model_dump()}, incident.id)
        # Agents requested for this incident go back to their resting state.
        for name, info in self.runtime.agents.items():
            if info.incident_id == incident_id:
                await self.runtime.status(name, "idle" if info.implemented else "unavailable", None, incident_id=None)
        return incident

    async def drain(self) -> None:
        if self._tasks:
            await asyncio.gather(*self._tasks, return_exceptions=True)
