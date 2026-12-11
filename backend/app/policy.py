"""Deterministic policy gate. No LLM, no learning: fixed rules that every proposed action must pass before it can
be approved, and again just before it is executed (the city may have changed in between).

Each check returns {rule, ok, detail}; an action passes only if every check is ok.
"""
from __future__ import annotations

import time
from typing import TYPE_CHECKING, Any, Callable, Optional

from .agents.emergency import UNIT_LABEL, EmergencyAgent
from .agents.routing import RoutingAgent
from .models import Action, Incident
from .state import CityState

if TYPE_CHECKING:
    from .agents.energy import EnergyAgent
    from .agents.knowledge import KnowledgeAgent

ALLOWED_PARAMS = {
    "dispatch_unit": {"unit", "service", "label", "eta_s", "length_m", "destination"},
    "set_route": {"unit", "steps", "nodes", "dest", "eta_s", "eta_raw_s", "length_m", "alternatives"},
    "signal_priority": {"junction", "axis", "unit", "hold_s", "order"},
    "close_road": {"road", "reason", "detour"},
    "backup_power": {"facility", "name", "zone", "reason"},
    "backfeed_zone": {"zone", "from_zone", "from_substation", "tie", "tie_m", "buildings"},
    "isolate_power": {"target", "name", "zone", "x", "z", "hospital", "w", "d"},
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
    "max_tie_m": 4000,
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
    "backup_allowed: the facility exists, is a hospital in the knowledge graph, and is not already on backup",
    "backfeed_allowed: the zone is dark now; the source zone is powered, not back-fed and not already back-feeding; "
    "a tie line between them exists in the knowledge graph and is at most 4000 m",
    "isolation_allowed: the target exists, is not a substation, is not already isolated; a hospital only after its "
    "backup generator is running or approved (safety rule R3)",
]


class PolicyGate:
    def __init__(self, city: CityState, routing: RoutingAgent, emergency: EmergencyAgent,
                 incident: Callable[[str], Optional[Incident]], active_actions: Callable[[], list[Action]],
                 energy: Optional["EnergyAgent"] = None, knowledge: Optional["KnowledgeAgent"] = None):
        self.city, self.routing, self.emergency = city, routing, emergency
        self.incident, self.active_actions = incident, active_actions
        self.energy, self.knowledge = energy, knowledge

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
                # A moving unit may already be a few roads along its route; the simulation follows the route from there.
                at = next((i for i, s in enumerate(steps[:4]) if unit and unit["road"] == s["road"] and unit["sign"] == s["sign"]), None)
                ok = at is not None
                rule("route_start", ok, ("starts on the unit's current road" if at == 0 else f"unit is already on step {at + 1} of the route")
                     if ok else "unit is no longer on the route")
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
        elif a.type in ("backup_power", "backfeed_zone", "isolate_power"):
            self._energy(a, rule, execution)
        return checks

    # ---------- Phase C: power actions ----------
    def _energy(self, a: Action, rule: Callable[[str, bool, str], None], execution: bool) -> None:
        p, en, kg = a.params, self.energy, self.knowledge
        if en is None or kg is None:
            rule("energy_available", False, "the Energy and Knowledge agents are not connected")
            return
        if a.type == "backup_power":
            f = self.city.facilities.get(str(p.get("facility")))
            rule("facility_exists", f is not None, str(p.get("facility")))
            if f:
                classes = kg.facility_kind(f.id)
                rule("is_hospital", "Hospital" in classes, ", ".join(classes) or "not in the knowledge graph")
                rule("not_on_backup", not en.on_backup(f.id), "already on backup" if en.on_backup(f.id) else "on mains")
        elif a.type == "backfeed_zone":
            zone, src = str(p.get("zone")), str(p.get("from_zone"))
            known = zone in self.city.power_zones and src in self.city.power_zones
            rule("zones_exist", known, f"{zone} from {src}")
            if not known:
                return
            zs, ss = en.zone_state(zone), en.zone_state(src)
            rule("zone_dark", not zs.get("powered") and not zs.get("fed_from"),
                 "without power" if not zs.get("powered") else ("already back-fed" if zs.get("fed_from") else "still powered"))
            rule("source_healthy", bool(ss.get("powered")) and not ss.get("faulted") and not ss.get("fed_from"),
                 "powered and on its own substation" if ss.get("powered") and not ss.get("fed_from") else "not a healthy source")
            other = en.feeding(src)
            rule("source_free", other in (None, zone), f"already back-feeds {other}" if other else "not back-feeding")
            ties = [t for t in kg.ties(zone) if t["neighbour"] == src]
            length = float(ties[0]["length"]) if ties else None
            rule("tie_line", bool(ties) and length <= LIMITS["max_tie_m"],
                 f"{ties[0]['tie']} {length:.0f} m" if ties else "no tie line in the knowledge graph")
        else:
            target = str(p.get("target"))
            f = self.city.facilities.get(target)
            exists = f is not None or target in self.city.buildings
            rule("target_exists", exists, target)
            if not exists:
                return
            classes = kg.facility_kind(target) if f else ["Building"]
            rule("not_substation", "Substation" not in classes, "substations are never isolated by agents (R9)" if "Substation" in classes else ", ".join(classes))
            rule("not_isolated", not en.isolated(target), "already isolated" if en.isolated(target) else "energised")
            if "Hospital" in classes:
                # At proposal a backup waiting for approval is enough; at execution it must have been executed.
                ok_status = ("executed",) if execution else ("awaiting_operator", "approved", "executing", "executed")
                backed = en.on_backup(target) or any(x.type == "backup_power" and x.params.get("facility") == target and x.incident_id == a.incident_id
                                                     and x.status in ok_status for x in self.active_actions())
                rule("hospital_backup_first", backed, ("backup generator running" if execution else "backup generator running or proposed")
                     if backed else "backup generator not running (R3)")

    def _closures(self, exclude_incident: Optional[str] = None) -> set[int]:
        closed = set(self.city.telemetry.closures)
        for x in self.active_actions():
            if x.type == "close_road" and x.status in ("executing", "executed") and x.incident_id != exclude_incident:
                closed.add(int(x.params["road"]))
        return closed


def passed(checks: list[dict[str, Any]]) -> bool:
    return all(c["ok"] for c in checks)
