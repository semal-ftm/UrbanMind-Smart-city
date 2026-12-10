"""Evaluator Agent (feedback-based, adaptive).

Runs after execution, failure or timeout, and when an incident is closed. It compares what the agents predicted
with what the browser simulation reported, writes an evaluation, and feeds what it learned back:

- arrival:  a dispatched unit reported "arrived". Predicted travel time vs the observed one. Verified, because
            the arrival was observed in the simulation, not computed.
- timeout:  a dispatched unit has not arrived long after its predicted time.
- failure:  an approved action could not be executed (the reason is kept).
- close:    the whole response: proposals, policy and operator decisions, executions, arrivals, and how long a
            dark zone took to get power back.

Feedback: the ratio observed/predicted over the last arrivals becomes the Routing Agent's ETA calibration factor
(median, needs at least 3 arrivals, kept between 0.6 and 2.0). It is stored in procedural memory so it survives
restarts, and every change is announced to the Routing Agent as a message.
"""
from __future__ import annotations

import asyncio
import statistics
import time
from typing import Any, Optional

from ..bus import EventBus
from ..memory import AgentMemory
from ..models import Action, Evaluation, Incident
from ..runtime import AgentRuntime
from .routing import RoutingAgent

RULES = {
    "eta_good_error": 0.25,        # |observed - predicted| / predicted
    "eta_acceptable_error": 0.60,
    "timeout_factor": 3.0,         # no arrival after 3x the predicted time (and at least 90 s) is a timeout
    "timeout_min_s": 90.0,
    "calibration_samples": 20,
    "calibration_min_samples": 3,
    "calibration_bounds": (0.6, 2.0),
}


class EvaluatorAgent:
    name = "evaluator"

    def __init__(self, bus: EventBus, runtime: AgentRuntime, memory: AgentMemory, routing: RoutingAgent):
        self.bus, self.runtime, self.memory, self.routing = bus, runtime, memory, routing
        self.evaluations: dict[str, Evaluation] = {}
        self._arrived: set[tuple[str, str]] = set()
        self._watch: dict[tuple[str, str], asyncio.Task] = {}
        self.planner = None   # Phase D: the RCCA planner, told about arrivals so its shadow travel times learn
        memory.set_rule("evaluation_rules", {k: v for k, v in RULES.items()})
        samples = memory.rule("eta_ratio_samples", []) or []
        self.routing.calibration = self._factor(samples)

    # ---------- helpers ----------
    def for_incident(self, incident_id: str) -> list[Evaluation]:
        return sorted((e for e in self.evaluations.values() if e.incident_id == incident_id), key=lambda e: e.ts)

    async def _record(self, ev: Evaluation, recipient: str = "coordinator") -> Evaluation:
        self.evaluations[ev.id] = ev
        await self.bus.publish("evaluation.created", {"evaluation": ev.model_dump()}, ev.incident_id)
        if ev.verified:
            self.memory.episode(f"verified:{ev.incident_id}:{ev.trigger}:{ev.subject}", ev.model_dump())
        else:
            self.memory.episode(f"evaluation:{ev.incident_id}:{ev.trigger}:{ev.subject}", ev.model_dump())
        await self.runtime.message(self.name, recipient, "report", self._text(ev), ev.incident_id,
                                   {"evaluation": ev.id, "verdict": ev.verdict, "metrics": ev.metrics, "verified": ev.verified})
        return ev

    @staticmethod
    def _text(ev: Evaluation) -> str:
        m = ev.metrics
        if ev.trigger == "arrival":
            return (f"{ev.subject} arrived in {m['actual_s']:.0f} s against {m['predicted_s']:.0f} s predicted "
                    f"({m['error_pct']:+.0f}%): {ev.verdict}.")
        if ev.trigger == "timeout":
            return f"{ev.subject} has not arrived {m['waited_s']:.0f} s after dispatch (predicted {m['predicted_s']:.0f} s): {ev.verdict}."
        if ev.trigger == "failure":
            return f"Action failed: {ev.subject} - {ev.notes[0] if ev.notes else 'no reason given'}."
        return (f"Response to {ev.incident_id}: {m['executed']} of {m['proposed']} proposed action(s) executed, "
                f"{m['policy_rejected']} blocked by rules, {m['operator_rejected']} rejected by the operator, {m['failed']} failed"
                + (f"; {m['arrivals']} unit(s) on scene" if m.get("arrivals") else "")
                + (f"; power restored after {m['power_restored_s']:.0f} s" if m.get("power_restored_s") is not None else "")
                + f". Verdict: {ev.verdict}.")

    @staticmethod
    def _factor(samples: list[float]) -> float:
        if len(samples) < RULES["calibration_min_samples"]:
            return 1.0
        lo, hi = RULES["calibration_bounds"]
        return round(min(hi, max(lo, statistics.median(samples))), 3)

    async def _calibrate(self, ratio: float, incident_id: str) -> None:
        samples = (self.memory.rule("eta_ratio_samples", []) or []) + [round(ratio, 3)]
        samples = samples[-RULES["calibration_samples"]:]
        self.memory.set_rule("eta_ratio_samples", samples)
        old, new = self.routing.calibration, self._factor(samples)
        if new == old:
            return
        self.routing.calibration = new
        self.routing.memory.set_rule("eta_calibration", {"factor": new, "samples": len(samples), "set_by": "evaluator"})
        await self.runtime.message(self.name, "routing", "inform",
                                   f"ETA calibration updated from x{old:.2f} to x{new:.2f} (median of {len(samples)} observed arrivals). "
                                   "New travel-time predictions are scaled by it.", incident_id, {"factor": new, "previous": old, "samples": samples})

    # ---------- triggers ----------
    async def arrival(self, incident_id: str, unit: str, label: str, predicted_s: Optional[float], actual_s: float,
                      raw_predicted_s: Optional[float] = None) -> Optional[Evaluation]:
        self._arrived.add((incident_id, unit))
        task = self._watch.pop((incident_id, unit), None)
        if task:
            task.cancel()
        if not predicted_s:
            return None
        await self.runtime.status(self.name, "processing", f"Evaluating arrival of {unit}", incident_id=incident_id)
        err = (actual_s - predicted_s) / predicted_s
        verdict = "good" if abs(err) <= RULES["eta_good_error"] else "acceptable" if abs(err) <= RULES["eta_acceptable_error"] else "poor"
        shadow = self.planner.observe_arrival(incident_id, unit, actual_s) if self.planner else None
        extra = {"shadow_predicted_s": round(shadow, 1), "shadow_error_pct": round((actual_s - shadow) / shadow * 100, 1)} if shadow else {}
        ev = Evaluation(id=self.bus.next_id("EVAL"), incident_id=incident_id, trigger="arrival", subject=f"{label} {unit}",
                        predicted={"eta_s": predicted_s, **({"shadow_eta_s": shadow} if shadow else {})}, observed={"travel_s": round(actual_s, 1)},
                        metrics={"predicted_s": round(predicted_s, 1), "actual_s": round(actual_s, 1), "error_pct": round(err * 100, 1),
                                 "calibration_used": self.routing.calibration, **extra},
                        verdict=verdict, verified=True,
                        notes=["observed in the simulation (unit.event arrived)"])
        await self._record(ev)
        # Learn from the uncalibrated prediction, so the factor converges instead of compounding.
        base = raw_predicted_s or predicted_s
        if base > 0:
            await self._calibrate(actual_s / base, incident_id)
        await self.runtime.status(self.name, "completed", "Arrival evaluated", summary=self._text(ev), incident_id=incident_id)
        return ev

    def watch(self, incident_id: str, unit: str, label: str, predicted_s: float) -> None:
        """Start a timeout check for a dispatched unit."""
        wait = max(RULES["timeout_min_s"], RULES["timeout_factor"] * (predicted_s or 0))
        key = (incident_id, unit)
        old = self._watch.pop(key, None)
        if old:
            old.cancel()

        async def check() -> None:
            start = time.time()
            await asyncio.sleep(wait)
            if key in self._arrived:
                return
            ev = Evaluation(id=self.bus.next_id("EVAL"), incident_id=incident_id, trigger="timeout", subject=f"{label} {unit}",
                            predicted={"eta_s": predicted_s}, observed={"arrived": False},
                            metrics={"predicted_s": round(predicted_s or 0, 1), "waited_s": round(time.time() - start, 1)},
                            verdict="poor", verified=True, notes=["no arrival was reported by the simulation"])
            await self._record(ev)
            self._watch.pop(key, None)

        self._watch[key] = asyncio.create_task(check())

    async def failure(self, action: Action, describe: str) -> Evaluation:
        ev = Evaluation(id=self.bus.next_id("EVAL"), incident_id=action.incident_id, trigger="failure", subject=describe,
                        predicted={"type": action.type, "agent": action.agent}, observed={"status": action.status},
                        metrics={"action": action.id}, verdict="failed", verified=True, notes=[str(action.result)])
        return await self._record(ev)

    async def close(self, incident: Incident, actions: list[Action]) -> Evaluation:
        for key in [k for k in self._watch if k[0] == incident.id]:
            self._watch.pop(key).cancel()
        await self.runtime.status(self.name, "processing", f"Evaluating the response to {incident.id}", incident_id=incident.id)
        count = lambda *st: sum(1 for a in actions if a.status in st)  # noqa: E731
        executed = [a for a in actions if a.status in ("executed", "released") and isinstance(a.result, dict) and a.result.get("executed_at")]
        arrivals = [e for e in self.for_incident(incident.id) if e.trigger == "arrival"]
        backfeed = next((a for a in executed if a.type == "backfeed_zone"), None)
        delays = [a.result["executed_at"] - a.created_at for a in executed]
        metrics = {
            "proposed": len(actions), "executed": len(executed), "policy_rejected": count("policy_rejected"),
            "operator_rejected": sum(1 for a in actions if a.status == "rejected" and a.decided_by == "operator"),
            "failed": count("failed"), "arrivals": len(arrivals),
            "mean_proposal_to_execution_s": round(sum(delays) / len(delays), 1) if delays else None,
            "power_restored_s": round(backfeed.result["executed_at"] - incident.created_at, 1) if backfeed else None,
            "duration_s": round(time.time() - incident.created_at, 1),
            "arrival_verdicts": [e.verdict for e in arrivals],
        }
        # Phase D: what the plan check predicted, next to what was observed (prediction error, proposal 16.2).
        rec = self.planner.records.get(incident.id) if self.planner else None
        if rec:
            pred = rec["predicted"]
            # Both arrival times count from the moment the dispatch is carried out, so they can be compared.
            metrics["plan_check"] = {"chosen": rec["chosen_label"], "fallback": rec["fallback"],
                                     "predicted_arrivals_s": pred.get("arrivals", {}),
                                     "observed_arrivals_s": {e.subject.split()[-1]: e.metrics["actual_s"] for e in arrivals}}
        if not actions:
            verdict = "info"
        elif metrics["failed"] and not executed:
            verdict = "failed"
        elif metrics["failed"] or any(v == "poor" for v in metrics["arrival_verdicts"]):
            verdict = "acceptable"
        elif executed:
            verdict = "good"
        else:
            verdict = "info"
        notes = []
        if not executed and actions:
            notes.append("nothing was executed (rejected, blocked or not yet approved)")
        ev = Evaluation(id=self.bus.next_id("EVAL"), incident_id=incident.id, trigger="close", subject=incident.id,
                        predicted={"actions": [f"{a.type} {a.resource}" for a in actions]},
                        observed={"statuses": {a.id: a.status for a in actions}}, metrics=metrics, verdict=verdict,
                        verified=bool(executed), notes=notes)
        await self._record(ev)
        await self.runtime.status(self.name, "completed", "Response evaluated", summary=self._text(ev), incident_id=incident.id)
        return ev
