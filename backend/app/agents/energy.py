"""Energy Agent (rule- and goal-based).

Goal: keep critical facilities powered and get dark zones back on supply, without creating a new hazard.

It reads the live power state of each zone from telemetry (powered, faulted, back-fed from where) and asks the
Knowledge Agent for what the graph knows: critical facilities in a zone, tie lines to neighbouring zones, and the
safety rules for the incident. It proposes:

- backup_power:  start the backup generator of a hospital in a dark zone (rule R2), or of a burning hospital
                 before its supply is cut (rule R3).
- backfeed_zone: supply a dark zone from a healthy neighbouring substation through a tie line (rule R4). The
                 shortest tie to a powered zone that is not already back-feeding or back-fed is chosen.
- isolate_power: cut the supply to a burning building before firefighters use water (rule R1). Substations are
                 never isolated by agents (rule R9).

Like every specialist it only proposes; the policy gate, the operator and the executor decide.
"""
from __future__ import annotations

import asyncio
from typing import Any, Optional

from ..memory import AgentMemory
from ..reasoning import RuleEngine, energy_rules
from ..runtime import AgentRuntime
from ..state import CityState
from .knowledge import KnowledgeAgent

RULES = {
    "max_tie_m": 4000,
    "backup_priority": 5,
    "backfeed_priority": 4,
    "isolation_priority": 5,
}


class EnergyAgent:
    name = "energy"

    def __init__(self, city: CityState, runtime: AgentRuntime, memory: AgentMemory, knowledge: KnowledgeAgent):
        self.city, self.runtime, self.memory, self.knowledge = city, runtime, memory, knowledge
        memory.set_rule("energy_rules", RULES)
        memory.set_rule("backfeed_choice", "shortest tie line to a powered zone that is neither back-feeding nor back-fed")
        memory.set_rule("safety_rules", ["R1 isolate before water", "R2 hospitals on backup in an outage",
                                         "R3 backup before isolating a hospital", "R4 restore through a tie line",
                                         "R9 substations are not isolated by agents"])
        self.rules = RuleEngine(energy_rules())
        memory.set_rule("deductive_rules", [r.describe() for r in self.rules.rules])

    def model_facts(self, incident: dict[str, Any], facts: dict[str, Any]) -> set:
        """The agent's internal model of the grid as facts: zone power, what is in each zone, backups, requests."""
        out: set = set()
        for zone, zf in (facts.get("zones") or {}).items():
            st = self.zone_state(zone)
            out.add((zone, "powered", bool(st.get("powered", True)) and not st.get("faulted")))
            for c in zf.get("critical", []):
                out.add((c["facility"], "in_zone", zone))
                if "Hospital" in str(c.get("kind")):
                    out.add((c["facility"], "is_hospital", True))
                    out.add((c["facility"], "protected", True))
                if self.on_backup(c["facility"]):
                    out.add((c["facility"], "on_backup", True))
            for j in zf.get("junctions", []):
                out.add((j, "junction_in_zone", zone))
        for comp in incident.get("components") or [{"type": incident["type"], "location": incident["location"]}]:
            loc = comp["location"]
            if comp["type"] == "building_fire" and loc.get("kind") == "building":
                out.add((loc["id"], "isolation_requested", True))
                f = self.city.facilities.get(loc["id"])
                if f and f.type == "hospital":
                    out.add((loc["id"], "protected", True))
                if self.on_backup(loc["id"]):
                    out.add((loc["id"], "on_backup", True))
        return out

    # ---------- live state ----------
    def zone_state(self, zone: str) -> dict[str, Any]:
        for z in self.city.telemetry.power.zones:
            if z.zone == zone:
                return z.model_dump()
        rec = self.city.power_zones.get(zone)
        return {"zone": zone, "powered": bool(rec.powered) if rec else True, "faulted": False, "fed_from": None}

    def feeding(self, zone: str) -> Optional[str]:
        """The zone this zone's substation is back-feeding, if any."""
        return next((z.zone for z in self.city.telemetry.power.zones if z.fed_from == zone), None)

    def on_backup(self, facility: str) -> bool:
        return facility in self.city.telemetry.power.backup

    def isolated(self, target: str) -> bool:
        return target in self.city.telemetry.power.isolated

    # ---------- proposals ----------
    async def propose(self, incident: dict[str, Any], facts: Optional[dict[str, Any]]) -> list[dict[str, Any]]:
        iid = incident["id"]
        await self.runtime.status(self.name, "processing", f"Checking power supply for {iid}", incident_id=iid)
        components = incident.get("components") or [{"type": incident["type"], "location": incident["location"]}]
        proposals: list[dict[str, Any]] = []
        if facts is None:   # the Knowledge Agent did not run: ask the graph directly, still through recorded tool calls
            facts = await self.runtime.tool(self.name, "kg.sparql", {"queries": ["facts"]}, lambda: self.knowledge.facts(incident), iid)
        rules = {r["rule"] for r in facts.get("rules", [])}
        model = self.model_facts(incident, facts)
        derived, trace = self.rules.run(model)
        await self.runtime.trace(self.name, "deductive", f"Grid rules for {iid}", trace, iid,
                                 {"conclusions": sorted([list(map(str, c)) for c in derived])[:20], "model_facts": len(model)})
        for comp in components:
            loc = comp["location"]
            if comp["type"] == "power_outage" and loc.get("zone"):
                proposals += await self._outage(iid, loc["zone"], facts, rules)
            elif comp["type"] == "building_fire":
                proposals += await self._fire(iid, loc, rules)
        # One proposal per resource (a compound incident may ask for the same generator twice).
        seen, unique = set(), []
        for p in proposals:
            if p["resource"] not in seen:
                seen.add(p["resource"])
                unique.append(p)
        if unique:
            await self.runtime.message(self.name, "coordinator", "propose",
                                       "; ".join(p["rationale"].split(":")[0] for p in unique) + ".", iid,
                                       {"proposals": [{k: v for k, v in p.items()} for p in unique]})
        else:
            await self.runtime.message(self.name, "coordinator", "report", "No power action is needed or possible.", iid)
        self.memory.episode(f"plan:{iid}", {"incident": iid, "proposals": [p["type"] + " " + p["resource"] for p in unique]})
        await self.runtime.status(self.name, "completed", f"{len(unique)} power proposal(s)",
                                  summary="; ".join(p["rationale"] for p in unique[:2]) or "No power action needed.", incident_id=iid)
        return unique

    async def await_fault(self, zone: str, timeout_s: float = 3.0) -> dict[str, Any]:
        """The browser darkens a zone when it receives the outage incident; give its telemetry a moment to show it."""
        loop = asyncio.get_running_loop()
        end = loop.time() + timeout_s
        state = self.zone_state(zone)
        while state.get("powered") and not state.get("faulted") and loop.time() < end:
            await asyncio.sleep(0.25)
            state = self.zone_state(zone)
        return state

    async def _outage(self, iid: str, zone: str, facts: dict[str, Any], rules: set[str]) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        state = await self.runtime.tool(self.name, "power.zone_state", {"zone": zone}, lambda: self.await_fault(zone), iid)
        zf = facts.get("zones", {}).get(zone) or {}
        # R2: hospitals in the dark zone go on backup generators.
        if "R2_HospitalBackupInOutage" in rules:
            for c in zf.get("critical", []):
                if c["kind"] != "Hospital":
                    continue
                if self.on_backup(c["facility"]):
                    continue
                out.append({"agent": self.name, "type": "backup_power", "resource": f"generator:{c['facility']}",
                            "params": {"facility": c["facility"], "name": c["name"], "zone": zone, "reason": "outage"},
                            "priority": RULES["backup_priority"], "utility": 10.0,
                            "rationale": f"Start backup generator at {c['name']}: zone {zone} is without power (rule R2)."})
        # R4: restore the zone through a tie line from a healthy neighbour.
        if "R4_RestoreByBackfeed" in rules:
            if state.get("powered") and not state.get("faulted"):
                await self.runtime.message(self.name, "coordinator", "notice", f"Zone {zone} is still powered in the simulation; no restoration needed.", iid)
            elif state.get("fed_from"):
                await self.runtime.message(self.name, "coordinator", "notice", f"Zone {zone} is already back-fed from {state['fed_from']}.", iid)
            else:
                ties = zf.get("ties", [])
                await self.runtime.message(self.name, "knowledge", "request", f"Tie lines from zone {zone} and their neighbours.", iid, {"zone": zone})
                await self.runtime.message("knowledge", self.name, "report",
                                           ("Tie lines: " + "; ".join(f"{t['neighbour']} ({t['length']:.0f} m)" for t in ties)) if ties
                                           else f"The graph has no tie line from zone {zone}.", iid, {"ties": ties})
                usable, candidates = self.backfeed_options(ties)
                if not usable:
                    await self.runtime.message(self.name, "coordinator", "notice",
                                               f"Zone {zone} cannot be back-fed: " + "; ".join(f"{t['neighbour']}: {why}" for t, why in candidates) if candidates
                                               else f"Zone {zone} has no tie line in the knowledge graph.", iid)
                else:
                    out.append(self.backfeed_proposal(zone, usable[0], zf))
        return out

    def backfeed_options(self, ties: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[tuple[dict[str, Any], Optional[str]]]]:
        """Tie lines that could back-feed a dark zone now (shortest first), and every tie with the reason it cannot."""
        candidates: list[tuple[dict[str, Any], Optional[str]]] = []
        for t in ties:
            n = t["neighbour"]
            ns = self.zone_state(n)
            why = None
            if not ns.get("powered") or ns.get("faulted"):
                why = "it is without power itself"
            elif ns.get("fed_from"):
                why = f"it is itself back-fed from {ns['fed_from']}"
            elif self.feeding(n):
                why = f"its substation already back-feeds {self.feeding(n)}"
            elif float(t["length"]) > RULES["max_tie_m"]:
                why = "the tie line is too long"
            candidates.append((t, why))
        usable = sorted((t for t, why in candidates if why is None), key=lambda t: float(t["length"]))
        return usable, candidates

    def backfeed_proposal(self, zone: str, t: dict[str, Any], zf: dict[str, Any]) -> dict[str, Any]:
        info = zf.get("info") or {}
        crit = len(zf.get("critical", []))
        return {"agent": self.name, "type": "backfeed_zone", "resource": f"zone:{zone}",
                "params": {"zone": zone, "from_zone": t["neighbour"], "from_substation": t["substation"], "tie": t["tie"],
                           "tie_m": float(t["length"]), "buildings": int(info.get("buildings") or 0)},
                "priority": RULES["backfeed_priority"], "utility": round(5 * crit + int(info.get("buildings") or 0) / 100, 1),
                "rationale": f"Back-feed zone {zone} from {t['neighbour']} through tie {t['tie']} ({float(t['length']):.0f} m): "
                             f"restores {int(info.get('buildings') or 0)} buildings and {crit} critical facilities (rule R4)."}

    async def _fire(self, iid: str, loc: dict[str, Any], rules: set[str]) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        target = loc["id"]
        classes: list[str] = []
        if target in self.city.facilities:
            classes = await self.runtime.tool(self.name, "kg.facility_kind", {"facility": target},
                                              lambda: self.knowledge.facility_kind(target), iid)
        if "Substation" in classes:
            await self.runtime.message(self.name, "coordinator", "notice",
                                       f"{loc['name']} is a substation: isolating it would black out its zone, so no isolation is proposed (rule R9).", iid)
            return out
        if self.isolated(target):
            return out
        hospital = "Hospital" in classes
        if hospital and "R3_HospitalBackupBeforeIsolation" in rules and not self.on_backup(target):
            out.append({"agent": self.name, "type": "backup_power", "resource": f"generator:{target}",
                        "params": {"facility": target, "name": loc["name"], "zone": loc.get("zone"), "reason": "fire"},
                        "priority": RULES["backup_priority"], "utility": 10.0,
                        "rationale": f"Start backup generator at {loc['name']}: its supply must be cut for firefighting (rule R3)."})
        if "R1_IsolateBeforeWater" in rules:
            b = self.city.buildings.get(target)
            out.append({"agent": self.name, "type": "isolate_power", "resource": f"supply:{target}",
                        "params": {"target": target, "name": loc["name"], "zone": loc.get("zone"), "x": loc["x"], "z": loc["z"],
                                   "hospital": hospital, "w": b.w if b else None, "d": b.d if b else None},
                        "priority": RULES["isolation_priority"], "utility": 8.0,
                        "rationale": f"Isolate the supply to {loc['name']}: firefighters need it de-energised before using water (rule R1"
                                     + (", after its backup generator starts, rule R3)." if hospital else ").")})
        return out
