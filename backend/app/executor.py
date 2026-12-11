"""Executor: the only component that changes the simulation, and only for approved actions.

    agent proposal -> policy gate -> operator approval (or auto-approval mode) -> policy gate again
                   -> adapter.apply -> browser acknowledgement -> action.executed / action.failed

- A dispatch and its route are executed together. Just before execution the Routing Agent re-plans from the
  unit's *current* position (it kept driving while the operator decided), and the new route is checked again.
- A unit that leaves its route is re-routed by the Routing Agent; that stays within the approved dispatch and
  is still checked by the policy gate.
- Closing an incident releases its units, closures and signal holds.
"""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Any, Callable, Optional

from .adapters.threejs import AdapterError
from .agents.emergency import EmergencyAgent
from .agents.routing import NoRoute, RoutingAgent
from .bus import EventBus
from .models import Action, Incident
from .policy import RULES as POLICY_RULES, PolicyGate, passed
from .runtime import AgentRuntime

log = logging.getLogger("urbanmind.executor")
ORDER = {"dispatch_unit": 0, "set_route": 1, "backup_power": 2, "isolate_power": 3, "close_road": 4, "backfeed_zone": 5,
         "signal_priority": 6}
ENERGY = ("backup_power", "backfeed_zone", "isolate_power")
MAX_REROUTES = 6


class Executor:
    def __init__(self, bus: EventBus, runtime: AgentRuntime, adapter, routing: RoutingAgent, emergency: EmergencyAgent,
                 incident: Callable[[str], Optional[Incident]], on_incident_change: Callable[[Incident], Any],
                 energy=None, knowledge=None):
        self.bus, self.runtime, self.adapter, self.routing, self.emergency = bus, runtime, adapter, routing, emergency
        self.incident, self.on_incident_change = incident, on_incident_change
        self.actions: dict[str, Action] = {}
        self.approval_mode = "operator"   # or "auto"
        self.gate = PolicyGate(routing.city, routing, emergency, incident, lambda: list(self.actions.values()), energy, knowledge)
        self.evaluator = None   # Phase C: set by the app; told about arrivals, failures and timeouts
        self._lock = asyncio.Lock()
        self._reroutes: dict[str, int] = {}
        runtime.memory.for_agent("coordinator").set_rule("policy_gate", POLICY_RULES)

    # ---------- helpers ----------
    def for_incident(self, incident_id: str) -> list[Action]:
        return sorted((a for a in self.actions.values() if a.incident_id == incident_id), key=lambda a: (ORDER[a.type], a.created_at))

    async def _publish(self, kind: str, a: Action, note: Optional[str] = None) -> None:
        a.updated_at = time.time()
        await self.bus.publish(kind, {"action": a.model_dump(), "note": note}, a.incident_id)

    def describe(self, a: Action) -> str:
        p = a.params
        if a.type == "dispatch_unit":
            return f"dispatch {p.get('label')} {p.get('unit')}"
        if a.type == "set_route":
            return f"route for {p.get('unit')} ({p.get('length_m', 0):.0f} m)"
        if a.type == "signal_priority":
            return f"green {p.get('axis')} at {p.get('junction')}" + (f" for {p['unit']}" if p.get("unit") else "")
        if a.type == "backup_power":
            return f"backup generator at {p.get('name')}"
        if a.type == "backfeed_zone":
            return f"back-feed zone {p.get('zone')} from {p.get('from_zone')}"
        if a.type == "isolate_power":
            return f"isolate supply to {p.get('name')}"
        return f"close road {p.get('road')}"

    # ---------- proposals ----------
    async def submit(self, incident: Incident, proposals: list[dict[str, Any]]) -> list[Action]:
        created = []
        for p in proposals:
            a = Action(id=self.bus.next_id("ACT"), incident_id=incident.id, agent=p["agent"], type=p["type"], resource=p["resource"],
                       params=p["params"], priority=p.get("priority", 0), utility=p.get("utility", 0.0), rationale=p.get("rationale", ""),
                       state_version=self.routing.city.version)
            self.actions[a.id] = a
            a.checks = await self.runtime.tool("coordinator", "policy_gate.check", {"action": a.id, "type": a.type},
                                               lambda a=a: self.gate.check(a), incident.id)
            if passed(a.checks):
                a.status = "awaiting_operator"
                await self._publish("action.proposed", a)
            else:
                a.status = "policy_rejected"
                await self._publish("action.rejected", a, "; ".join(f"{c['rule']}: {c['detail']}" for c in a.checks if not c["ok"]))
            created.append(a)
        ok = [a for a in created if a.status == "awaiting_operator"]
        if created:
            await self.runtime.message("policy_gate", "operator" if self.approval_mode == "operator" else "executor", "report",
                                       f"{len(ok)} of {len(created)} action(s) passed the policy rules"
                                       + (" and wait for operator approval." if ok and self.approval_mode == "operator" else "."),
                                       incident.id, {"passed": [a.id for a in ok], "rejected": [a.id for a in created if a not in ok]})
        if ok and self.approval_mode == "auto":
            asyncio.create_task(self.decide(incident.id, [a.id for a in ok], "approve", by="auto-approval"))
        return created

    # ---------- operator decisions ----------
    async def decide(self, incident_id: str, action_ids: Optional[list[str]], decision: str, by: str = "operator") -> dict[str, Any]:
        async with self._lock:
            pending = [a for a in self.for_incident(incident_id) if a.status == "awaiting_operator" and (not action_ids or a.id in action_ids)]
            if not pending:
                return {"decided": 0}
            for a in pending:
                a.decided_by = by
                a.status = "approved" if decision == "approve" else "rejected"
                await self._publish("action.approved" if decision == "approve" else "action.rejected", a,
                                    f"{'approved' if decision == 'approve' else 'rejected'} by {by}")
            await self.runtime.message(by if by == "operator" else "executor", "executor" if decision == "approve" else "coordinator",
                                       "inform", f"{'Approved' if decision == 'approve' else 'Rejected'}: " + ", ".join(self.describe(a) for a in pending) + ".",
                                       incident_id, {"actions": [a.id for a in pending], "decision": decision, "by": by})
            if decision == "approve":
                await self._execute_incident(incident_id)
            return {"decided": len(pending)}

    async def _execute_incident(self, incident_id: str) -> None:
        approved = [a for a in self.for_incident(incident_id) if a.status == "approved"]
        routes = {a.params.get("unit"): a for a in self.for_incident(incident_id) if a.type == "set_route"}
        for a in approved:
            if a.status != "approved":
                continue  # executed together with its dispatch
            if a.type == "dispatch_unit":
                await self._dispatch(a, routes.get(a.params["unit"]))
            elif a.type == "set_route":
                d = next((x for x in self.for_incident(incident_id) if x.type == "dispatch_unit" and x.params["unit"] == a.params["unit"]), None)
                if d is None or d.status in ("rejected", "policy_rejected", "failed"):
                    await self._fail(a, "its dispatch was not approved")
            elif a.type == "signal_priority":
                await self._signal(a)
            elif a.type == "close_road":
                await self._simple(a, {"type": "close_road", "road": a.params["road"]})
            elif a.type in ENERGY:
                await self._simple(a, {"type": a.type, **a.params})
                if a.status == "executed":
                    await self._energy_done(a)

    async def _fail(self, a: Action, why: str) -> None:
        a.status, a.result = "failed", why
        await self._publish("action.failed", a, why)
        await self.runtime.message("executor", "coordinator", "notice", f"Not executed: {self.describe(a)} - {why}.", a.incident_id, {"action": a.id})
        if self.evaluator:
            await self.evaluator.failure(a, self.describe(a))

    async def _energy_done(self, a: Action) -> None:
        """Tell the Energy Agent, and move the incident on: a back-fed outage has its power back."""
        await self.runtime.message("executor", "energy", "report", f"Executed: {self.describe(a)}; the simulation confirmed it.",
                                   a.incident_id, {"action": a.id, "ack": a.result})
        inc = self.incident(a.incident_id)
        if not inc or inc.status in ("closed", "failed", "on_scene"):
            return
        if a.type == "backfeed_zone" and inc.type == "power_outage":
            inc.status = "stabilised"
        elif inc.status in ("awaiting_approval", "awaiting_specialists", "coordinating"):
            inc.status = "responding"
        else:
            return
        await self.on_incident_change(inc)

    async def _apply(self, a: Action, payload: dict[str, Any]) -> Optional[dict[str, Any]]:
        a.status = "executing"
        await self._publish("action.executing", a)
        try:
            ack = await self.adapter.apply({**payload, "action_id": a.id, "incident": a.incident_id})
        except AdapterError as exc:
            await self._fail(a, str(exc))
            return None
        if not ack.get("ok"):
            await self._fail(a, f"simulation refused: {ack.get('detail')}")
            return None
        return ack

    async def _gate_again(self, a: Action) -> bool:
        a.checks = await self.runtime.tool("executor", "policy_gate.check", {"action": a.id, "stage": "execution"},
                                           lambda: self.gate.check(a, execution=True), a.incident_id)
        if not passed(a.checks):
            await self._fail(a, "policy check at execution: " + "; ".join(f"{c['rule']} ({c['detail']})" for c in a.checks if not c["ok"]))
            return False
        return True

    async def _dispatch(self, d: Action, r: Optional[Action]) -> None:
        if r is None or r.status not in ("approved",):
            await self._fail(d, "no approved route for the unit")
            return
        # Units drive around the city while the plan waits for approval. Re-plan from where the unit is now; if it moves
        # on again before the execution check (only route_start fails), re-plan again (at most three times).
        for attempt in range(3):
            unit = self.emergency.unit(d.params["unit"])
            if not unit:
                break
            try:
                dest = r.params["dest"]
                fresh = await self.runtime.tool("routing", "routing.replan",
                                                {"unit": unit["id"], "from_road": unit["road"], "dest_road": dest["road"]},
                                                lambda: self.routing.plan(unit["road"], unit["sign"], unit["t"], dest["road"], dest["s"], [dest["sign"]]),
                                                d.incident_id)
                if fresh["steps"] != r.params["steps"]:
                    r.params.update(steps=fresh["steps"], nodes=fresh["nodes"], eta_s=fresh["eta_s"], length_m=fresh["length_m"])
                    await self.runtime.message("routing", "executor", "report",
                                               f"Unit {unit['id']} moved while waiting; route re-planned from its current road ({fresh['eta_s']:.0f} s).",
                                               d.incident_id, {"unit": unit["id"], "eta_s": fresh["eta_s"]})
            except NoRoute as exc:
                await self._fail(d, f"no route from the unit's current position: {exc}")
                await self._fail(r, "re-planning failed")
                return
            bad = [c["rule"] for c in self.gate.check(r, execution=True) if not c["ok"]]
            if not (bad and set(bad) == {"route_start"}):
                break
        if not await self._gate_again(d) or not await self._gate_again(r):
            if r.status != "failed":
                await self._fail(r, "dispatch failed the policy check")
            if d.status != "failed":
                await self._fail(d, "route failed the policy check")
            return
        r.status = "executing"
        ack = await self._apply(d, {"type": "dispatch", "unit": d.params["unit"], "service": d.params["service"],
                                    "steps": r.params["steps"], "dest": r.params["dest"], "eta_s": r.params["eta_s"]})
        if not ack:
            await self._fail(r, "dispatch was not executed")
            return
        self.emergency.assignments[d.params["unit"]] = d.incident_id
        now = time.time()
        for a in (d, r):
            a.status, a.result = "executed", {**ack, "executed_at": now}
            await self._publish("action.executed", a)
        # The prediction the Evaluator Agent will judge the arrival against: the route as executed.
        d.result.update(eta_s=r.params["eta_s"], eta_raw_s=r.params.get("eta_raw_s", r.params["eta_s"]))
        if self.evaluator:
            self.evaluator.watch(d.incident_id, d.params["unit"], d.params["label"], r.params["eta_s"])
        await self.runtime.message("executor", "emergency", "report",
                                   f"{d.params['label'].capitalize()} {d.params['unit']} dispatched; the simulation confirmed the route.",
                                   d.incident_id, {"actions": [d.id, r.id], "ack": ack})
        inc = self.incident(d.incident_id)
        if inc and inc.status not in ("on_scene", "closed"):
            inc.status = "responding"
            await self.on_incident_change(inc)

    async def _signal(self, a: Action) -> None:
        unit = a.params.get("unit")
        if unit:
            d = next((x for x in self.for_incident(a.incident_id) if x.type == "dispatch_unit" and x.params["unit"] == unit), None)
            if not d or d.status != "executed":
                await self._fail(a, f"unit {unit} was not dispatched")
                return
        await self._simple(a, {"type": "signal_priority", "junction": a.params["junction"], "axis": a.params["axis"],
                               "unit": unit, "hold_s": a.params["hold_s"]})

    async def _simple(self, a: Action, payload: dict[str, Any]) -> None:
        if not await self._gate_again(a):
            return
        ack = await self._apply(a, payload)
        if ack:
            a.status, a.result = "executed", {**ack, "executed_at": time.time()}
            await self._publish("action.executed", a)

    async def late_ack(self, data: dict[str, Any]) -> None:
        """The simulation applied an action after the executor had given up waiting. Record what really happened."""
        a = self.actions.get(str(data.get("action_id")))
        if not a or a.status != "failed" or "did not acknowledge" not in str(a.result) or not data.get("ok"):
            return
        a.status, a.result = "executed", {"ok": True, "detail": str(data.get("detail") or ""), "executed_at": time.time(), "late": True}
        await self._publish("action.executed", a, "late acknowledgement from the simulation")
        await self.runtime.message("executor", "coordinator", "notice",
                                   f"{self.describe(a)} was applied after the acknowledgement timeout; status corrected to executed.",
                                   a.incident_id, {"action": a.id})

    # ---------- reports from the simulation ----------
    async def unit_event(self, data: dict[str, Any]) -> None:
        unit, incident_id, event = data.get("unit"), data.get("incident"), data.get("event")
        d = next((a for a in self.for_incident(str(incident_id)) if a.type == "dispatch_unit" and a.params.get("unit") == unit
                  and a.status == "executed"), None)
        if not d:
            return
        if event == "arrived":
            wall = time.time() - d.result["executed_at"]
            # The browser reports the travel time in simulation seconds, which stays comparable with the predicted ETA
            # when the operator speeds the simulation up or slows it down. Older clients send nothing: use wall-clock time.
            sim = data.get("sim_s")
            took = float(sim) if isinstance(sim, (int, float)) and 0 <= sim < 86400 else wall
            predicted = d.result.get("eta_s") or d.params.get("eta_s")
            speed_note = f", {wall:.0f} s real time" if abs(took - wall) > 2 else ""
            await self.runtime.message("emergency", "coordinator", "report",
                                       f"{d.params['label'].capitalize()} {unit} is on scene after {took:.0f} s of simulation time{speed_note} (predicted {predicted:.0f} s).",
                                       incident_id, {"unit": unit, "actual_s": round(took, 1), "predicted_s": predicted})
            self.emergency.memory.episode(f"arrival:{incident_id}:{unit}", {"incident": incident_id, "unit": unit,
                                                                           "predicted_s": predicted, "actual_s": round(took, 1)})
            # Dispatch outcome memory (Emergency) and route performance memory (Routing).
            err = (took - predicted) / predicted if predicted else None
            self.emergency.memory.episode(f"dispatch:{incident_id}:{unit}", {
                "incident": incident_id, "unit": unit, "service": d.params.get("service"), "outcome": "arrived",
                "on_time": err is not None and err <= 0.25, "error_pct": round(err * 100, 1) if err is not None else None})
            r_act = next((a for a in self.for_incident(str(incident_id)) if a.type == "set_route" and a.params.get("unit") == unit), None)
            if r_act:
                self.routing.memory.episode(f"route:{unit}:{incident_id}", {
                    "unit": unit, "incident": incident_id, "length_m": r_act.params.get("length_m"), "predicted_s": predicted,
                    "actual_s": round(took, 1), "roads": len(r_act.params.get("steps") or []), "reroutes": self._reroutes.get(unit, 0)})
            if self.evaluator:
                await self.evaluator.arrival(str(incident_id), unit, d.params["label"], d.result.get("eta_s", predicted), took,
                                             d.result.get("eta_raw_s"))
            inc = self.incident(incident_id)
            if inc and inc.status in ("responding", "awaiting_approval", "awaiting_specialists", "stabilised"):
                inc.status = "on_scene"
                await self.on_incident_change(inc)
        elif event == "off_route":
            await self._reroute(d, data)

    async def _reroute(self, d: Action, data: dict[str, Any]) -> None:
        unit = d.params["unit"]
        n = self._reroutes.get(unit, 0) + 1
        self._reroutes[unit] = n
        r = next((a for a in self.for_incident(d.incident_id) if a.type == "set_route" and a.params.get("unit") == unit), None)
        if not r or n > MAX_REROUTES:
            await self.runtime.message("executor", "coordinator", "notice", f"{unit} left its route; no further re-routing ({n - 1} done).", d.incident_id)
            return
        dest = r.params["dest"]
        try:
            fresh = await self.runtime.tool("routing", "routing.replan",
                                            {"unit": unit, "from_road": data.get("road"), "reason": "off_route"},
                                            lambda: self.routing.plan(int(data["road"]), int(data["sign"]), float(data.get("t", 0)),
                                                                      dest["road"], dest["s"], [dest["sign"]]), d.incident_id)
        except (NoRoute, KeyError, ValueError) as exc:
            await self.runtime.message("routing", "executor", "notice", f"Could not re-route {unit}: {exc}", d.incident_id)
            return
        problems = self.routing.validate_steps(fresh["steps"], closed=self.gate._closures(), allow=[dest["road"]])
        if problems:
            await self.runtime.message("executor", "coordinator", "notice", f"Re-route for {unit} rejected by the policy gate: {problems[0]}", d.incident_id)
            return
        try:
            ack = await self.adapter.apply({"type": "update_route", "unit": unit, "steps": fresh["steps"], "dest": dest,
                                            "action_id": r.id, "incident": d.incident_id})
        except AdapterError as exc:
            await self.runtime.message("executor", "coordinator", "notice", f"Re-route for {unit} not applied: {exc}", d.incident_id)
            return
        if ack.get("ok"):
            r.params.update(steps=fresh["steps"], nodes=fresh["nodes"], eta_s=fresh["eta_s"], length_m=fresh["length_m"])
            await self._publish("action.updated", r, "re-routed")
            await self.runtime.message("routing", "emergency", "report",
                                       f"{unit} left its planned route; new route {fresh['length_m']:.0f} m, ETA {fresh['eta_s']:.0f} s.",
                                       d.incident_id, {"unit": unit, "reroute": n})

    async def reroute_for_closure(self, road_id: int) -> list[str]:
        """Dynamic adaptation: a road was blocked; re-route every active unit whose remaining route uses it."""
        done = []
        for d in [a for a in self.actions.values() if a.type == "dispatch_unit" and a.status == "executed"]:
            unit = self.emergency.unit(d.params["unit"])
            r = next((a for a in self.for_incident(d.incident_id) if a.type == "set_route" and a.params.get("unit") == d.params["unit"]), None)
            if not unit or not r or (d.incident_id, d.params["unit"]) in getattr(self.evaluator, "_arrived", set()):
                continue
            steps = [int(s["road"]) for s in r.params.get("steps") or []]
            if road_id not in steps or road_id == r.params["dest"]["road"]:
                continue
            await self.runtime.message("routing", "executor", "request",
                                       f"Road {road_id} is now blocked and {unit['id']}'s route uses it (rules RT1/RT2): re-route it.",
                                       d.incident_id, {"road": road_id, "unit": unit["id"]}, performative="REQUEST", priority=5,
                                       evidence=[f"telemetry:closures:{road_id}"])
            await self._reroute(d, {"road": unit["road"], "sign": unit["sign"], "t": unit["t"]})
            done.append(unit["id"])
        return done

    async def release(self, incident_id: str) -> None:
        live = [a for a in self.for_incident(incident_id) if a.status in ("executed", "executing")]
        for a in self.for_incident(incident_id):
            if a.status == "awaiting_operator":
                a.status, a.decided_by = "rejected", "incident closed"
                await self._publish("action.rejected", a, "incident closed before approval")
        freed = self.emergency.release(incident_id)
        if not live:
            return
        try:
            await self.adapter.apply({"type": "release", "action_id": f"REL-{incident_id}", "incident": incident_id})
        except AdapterError as exc:
            log.warning("release of %s not acknowledged: %s", incident_id, exc)
        for a in live:
            a.status = "released"
            await self._publish("action.released", a)
        await self.runtime.message("executor", "coordinator", "report",
                                   f"Incident closed: released {len(freed)} unit(s), "
                                   f"{sum(a.type == 'close_road' for a in live)} closure(s) and {sum(a.type == 'signal_priority' for a in live)} signal hold(s).",
                                   incident_id, {"units": freed})
