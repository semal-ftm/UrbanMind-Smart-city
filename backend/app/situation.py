"""Perception -> belief revision -> publish-subscribe.

Called after every telemetry update. It compares the new simulator state with the previous one and, only when
something changed:
- revises the observing agent's belief base (facts read from the simulator are `verified`);
- publishes a topic message (publish-subscribe): `road.blocked` / `road.opened` (Vision), `zone.power` (Energy),
  `units.availability` (Emergency), `road.congested` (Traffic);
- keeps the dynamic knowledge graph in step (closures, zone power, congestion).
Subscribers react on their own: the Routing Agent re-routes active units around a newly blocked road (rules RT1/RT2),
the Knowledge Agent updates the graph, the Traffic Agent revises its beliefs.
"""
from __future__ import annotations

import logging
from typing import Any

log = logging.getLogger("urbanmind.situation")
CONGESTION_EVERY = 10          # telemetry updates between congestion scans
CONGESTION_DENSITY = 4.0       # vehicles per 100 m (same threshold as Traffic rule T1)


class SituationMonitor:
    def __init__(self, city, runtime, beliefs, knowledge, energy, emergency):
        self.city, self.runtime, self.beliefs, self.knowledge = city, runtime, beliefs, knowledge
        self.energy, self.emergency = energy, emergency
        self.closures: set[int] = set()
        self.power: dict[str, bool] = {}
        self.available: dict[str, int] = {}
        self.ticks = 0
        self.congested: set[int] = set()
        beliefs.verifiers["blocked"] = lambda subj: int(subj.split(":")[1]) in set(self.city.telemetry.closures)
        beliefs.verifiers["powered"] = lambda subj: bool(self.energy.zone_state(subj.split(":")[1]).get("powered", True))
        beliefs.verifiers["available"] = lambda subj: sum(1 for u in self.emergency.units()
                                                          if u["service"] == subj.split(":")[1] and not u["assigned_to"])

    async def on_telemetry(self) -> dict[str, Any]:
        self.ticks += 1
        changes: dict[str, Any] = {}
        tel = self.city.telemetry
        # ---- road closures (Vision perceives, Routing / Traffic / Knowledge subscribe) ----
        now = set(tel.closures)
        for r in sorted(now - self.closures):
            await self.beliefs.of("vision").revise(f"road:{r}", "blocked", True, source="telemetry", status="verified", kind="fact",
                                                   reasoning="observation", reason=f"road {r} appeared in the closure list")
            await self.runtime.publish_topic("vision", "road.blocked", "ALERT", f"Road {r} is now blocked.", None, {"road": r},
                                             priority=4, evidence=[f"telemetry:v{self.city.version}:closures"])
        for r in sorted(self.closures - now):
            await self.beliefs.of("vision").revise(f"road:{r}", "blocked", False, source="telemetry", status="verified", kind="fact",
                                                   reasoning="observation", reason=f"road {r} left the closure list")
            await self.runtime.publish_topic("vision", "road.opened", "INFORM", f"Road {r} is open again.", None, {"road": r}, priority=2)
        changes["closures"] = {"new": sorted(now - self.closures), "cleared": sorted(self.closures - now)}
        self.closures = now
        # ---- zone power (Energy perceives) ----
        for z in tel.power.zones:
            powered = bool(z.powered)
            if self.power.get(z.zone) != powered:
                first = z.zone not in self.power
                self.power[z.zone] = powered
                await self.beliefs.of("energy").revise(f"zone:{z.zone}", "powered", powered, source="telemetry", status="verified",
                                                       kind="fact", reasoning="observation",
                                                       reason="first reading" if first else ("power restored" if powered else "zone lost power"))
                if self.knowledge:
                    self.knowledge.note_power(z.zone, powered)
                if not first or not powered:
                    await self.runtime.publish_topic("energy", "zone.power", "INFORM" if powered else "ALERT",
                                                     f"Zone {z.zone} is {'powered' if powered else 'without power'}"
                                                     + (f" (back-fed from {z.fed_from})" if z.fed_from else "") + ".", None,
                                                     {"zone": z.zone, "powered": powered, "fed_from": z.fed_from}, priority=2 if powered else 4)
        # ---- unit availability (Emergency perceives) ----
        counts: dict[str, int] = {}
        for u in self.emergency.units():
            counts.setdefault(u["service"], 0)
            if not u["assigned_to"]:
                counts[u["service"]] += 1
        for service, n in counts.items():
            if self.available.get(service) != n:
                self.available[service] = n
                await self.beliefs.of("emergency").revise(f"service:{service}", "available", n, source="telemetry", status="verified",
                                                          kind="fact", reasoning="observation", reason="unit registry changed")
        # ---- congestion scan (Traffic perceives) ----
        if self.ticks % CONGESTION_EVERY == 0 and self.city.roads:
            loads = [self.city.road_load(r) for r in {v.road for v in tel.vehicles}]
            hot = {l["road"] for l in loads if (l["density_per_100m"] or 0) > CONGESTION_DENSITY and l["vehicles"] >= 4}
            for r in sorted(hot - self.congested)[:3]:
                l = self.city.road_load(r)
                await self.beliefs.of("traffic").revise(f"road:{r}", "congested", True, source="telemetry (rule T1)", confidence=0.9,
                                                        status="verified", reasoning="deductive",
                                                        reason=f"density {l['density_per_100m']}/100 m > {CONGESTION_DENSITY}")
                if self.knowledge:
                    self.knowledge.note_congestion(r, l["density_per_100m"] or 0)
            for r in sorted(self.congested - hot)[:6]:
                await self.beliefs.of("traffic").revise(f"road:{r}", "congested", False, source="telemetry (rule T1)", confidence=0.9,
                                                        status="verified", reasoning="deductive", reason="density back under the threshold")
            self.congested = hot
        for b in self.beliefs.bases.values():
            b.mark_stale()
        return changes
