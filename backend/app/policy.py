"""Deterministic policy gate. No LLM, no learning: fixed rules that every proposed action must pass before it can
be approved, and again just before it is executed (the city may have changed in between).

Each check returns {rule, ok, detail}; an action passes only if every check is ok.
"""
from __future__ import annotations

import time
from typing import Any, Callable, Optional

from .agents.emergency import UNIT_LABEL, EmergencyAgent
from .agents.routing import RoutingAgent
from .models import Action, Incident
from .state import CityState

ALLOWED_PARAMS = {
    "dispatch_unit": {"unit", "service", "label", "eta_s", "length_m", "destination"},
    "set_route": {"unit", "steps", "nodes", "dest", "eta_s", "length_m", "alternatives"},
    "signal_priority": {"junction", "axis", "unit", "hold_s", "order"},
    "close_road": {"road", "reason", "detour"},
}
SERVICES_FOR = {
    "road_accident": {"hospital", "police"},
    "building_fire": {"fire", "hospital"},
    "compound": {"fire", "hospital", "police"},
}
LIMITS = {
    "max_proposal_age_s": 180,
    "max_telemetry_age_s": 10,
    "hold_s": (5, 40),
    "max_signal_holds_per_incident": 12,
    "max_closures_per_incident": 1,
    "max_route_length_m": 15000,
}
RULES = [
    "parameters: only the parameters defined for the action type",
    "fresh_state: live telemetry is at most 10 s old and the proposal at most 180 s old",
    "incident_active: the incident is not closed",
    "unit_exists / unit_service / unit_free: the unit is in live telemetry, is the right kind, and is not assigned elsewhere",
    "route_valid: every step exists, continues from the previous one, respects one-way rules and avoids closed roads",
    "route_start: the route starts on the road the unit is on now (checked at execution)",
    "signal_allowed: known junction, axis NS or EW, hold 5-40 s, not held by another incident, at most 12 per incident",
    "closure_allowed: road exists, not a bridge, not already closed, a detour exists, at most 1 per incident",
]


class PolicyGate:
    def __init__(self, city: CityState, routing: RoutingAgent, emergency: EmergencyAgent,
                 incident: Callable[[str], Optional[Incident]], active_actions: Callable[[], list[Action]]):
        self.city, self.routing, self.emergency = city, routing, emergency
        self.incident, self.active_actions = incident, active_actions

    def check(self, a: Action, execution: bool = False) -> list[dict[str, Any]]:
        checks: list[dict[str, Any]] = []

        def rule(name: str, ok: bool, detail: str = "") -> None:
            checks.append({"rule": name, "ok": bool(ok), "detail": detail})

        extra = set(a.params) - ALLOWED_PARAMS.get(a.type, set())
        rule("parameters", a.type in ALLOWED_PARAMS and not extra, f"unexpected: {sorted(extra)}" if extra else "ok")
        age = None if self.city.telemetry_at is None else time.time() - self.city.telemetry_at
        rule("fresh_state", age is not None and age <= LIMITS["max_telemetry_age_s"] and time.time() - a.created_at <= LIMITS["max_proposal_age_s"],
             f"telemetry {age:.1f} s old, proposal {time.time() - a.created_at:.0f} s old" if age is not None else "no telemetry yet")
        inc = self.incident(a.incident_id)
        status = inc.status if inc else None
        rule("incident_active", status not in (None, "closed", "failed"), f"incident status {status}")

        p = a.params
        if a.type == "dispatch_unit":
            unit = self.emergency.unit(str(p.get("unit")))
            rule("unit_exists", unit is not None, f"{p.get('unit')} in live telemetry" if unit else f"{p.get('unit')} not in live telemetry")
            if unit:
                kind = inc.type if inc else ""
                rule("unit_service", unit["service"] in SERVICES_FOR.get(kind, set()), f"{UNIT_LABEL.get(unit['service'])} for {kind}")
                other = unit["assigned_to"]
                rule("unit_free", other in (None, a.incident_id), f"assigned to {other}" if other else "available")
        elif a.type == "set_route":
            steps = p.get("steps") or []
            problems = self.routing.validate_steps(steps, closed=self._closures(), allow=[p.get("dest", {}).get("road")])
            rule("route_valid", bool(steps) and not problems, "; ".join(problems[:3]) or f"{len(steps)} steps ok")
            length = float(p.get("length_m") or 0)
            rule("route_length", 0 < length <= LIMITS["max_route_length_m"], f"{length:.0f} m")
            if execution:
                unit = self.emergency.unit(str(p.get("unit")))
                ok = bool(unit and steps and unit["road"] == steps[0]["road"] and unit["sign"] == steps[0]["sign"])
                rule("route_start", ok, "starts on the unit's current road" if ok else "unit is no longer on the first road")
        elif a.type == "signal_priority":
            j = self.city.junctions.get(str(p.get("junction")))
            rule("junction_exists", j is not None, str(p.get("junction")))
            rule("axis_allowed", p.get("axis") in ("NS", "EW"), str(p.get("axis")))
            lo, hi = LIMITS["hold_s"]
            hold = p.get("hold_s")
            rule("hold_limits", isinstance(hold, (int, float)) and lo <= hold <= hi, f"{hold} s (allowed {lo}-{hi})")
            others = [x for x in self.active_actions() if x.type == "signal_priority" and x.params.get("junction") == p.get("junction")
                      and x.incident_id != a.incident_id and x.status in ("approved", "executing", "executed")]
            rule("signal_not_held", not others, f"held for {others[0].incident_id}" if others else "free")
            mine = [x for x in self.active_actions() if x.type == "signal_priority" and x.incident_id == a.incident_id and x.id != a.id
                    and x.status in ("awaiting_operator", "approved", "executing", "executed")]
            rule("signal_count", len(mine) < LIMITS["max_signal_holds_per_incident"], f"{len(mine) + 1} for this incident")
        elif a.type == "close_road":
            r = self.city.roads.get(p.get("road")) if isinstance(p.get("road"), int) else None
            rule("road_exists", r is not None, str(p.get("road")))
            if r:
                rule("not_bridge", not r.bridge, "surface road" if not r.bridge else "bridges are never closed by agents")
                rule("not_closed", r.id not in self._closures(exclude_incident=a.incident_id), "open")
                detour = self.routing.detour_exists(r.id, closed=self._closures(exclude_incident=a.incident_id))
                rule("detour_exists", detour["exists"], "detour in every allowed direction" if detour["exists"] else "no detour")
            mine = [x for x in self.active_actions() if x.type == "close_road" and x.incident_id == a.incident_id and x.id != a.id
                    and x.status in ("approved", "executing", "executed")]
            rule("closure_count", len(mine) < LIMITS["max_closures_per_incident"], f"{len(mine) + 1} for this incident")
        return checks

    def _closures(self, exclude_incident: Optional[str] = None) -> set[int]:
        closed = set(self.city.telemetry.closures)
        for x in self.active_actions():
            if x.type == "close_road" and x.status in ("executing", "executed") and x.incident_id != exclude_incident:
                closed.add(int(x.params["road"]))
        return closed


def passed(checks: list[dict[str, Any]]) -> bool:
    return all(c["ok"] for c in checks)
