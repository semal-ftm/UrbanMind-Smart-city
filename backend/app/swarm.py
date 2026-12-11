"""Swarm intelligence: decentralised signal controllers at the research junctions.

Each junction has its own controller (a simple-reflex agent with a little adaptation). There is no central
optimiser: a controller only
  1. observes its LOCAL queues (vehicles within 70 m that are approaching it and nearly stopped, per axis);
  2. exchanges a short message with its NEIGHBOURS (the 2 nearest junctions): its own queues;
  3. applies its LOCAL rule (max-pressure with neighbour back-pressure):
        pressure_axis = own_queue_axis - BETA x mean(neighbour queue on the same axis)
        target_green_NS = 36 x (p_NS + 1) / (p_NS + p_EW + 2), clamped to [10, 26] s
     and moves its green split toward the target by at most 3 s per round (adaptation, no oscillation);
  4. contributes to the collective objective: the total queued vehicles over all junctions, which is logged each
     round so the effect of the swarm can be seen.
The host below only runs the rounds (like a clock); every decision is made by the controller from local data.

Safety: a controller never touches a junction under emergency priority or manual control, or a junction whose
power zone is dark (all-way stop, R5); the cycle (46 s), yellow (3 s) and all-red (2 s) never change; the change
is applied only through the adapter, and the browser re-checks the band and the junction mode before applying it.
"""
from __future__ import annotations

import asyncio
import logging
import math
import time
from collections import deque
from typing import Any, Optional

from .agents.routing import heading_axis

log = logging.getLogger("urbanmind.swarm")
RADIUS_M = 70.0
QUEUE_SPEED = 2.0
BETA = 0.5
MIN_G, MAX_G, DEFAULT_G, CYCLE_GREEN = 10.0, 26.0, 18.0, 36.0
MAX_STEP = 3.0
NEIGHBOURS = 2


class JunctionController:
    def __init__(self, jid: str, x: float, z: float):
        self.id, self.x, self.z = jid, x, z
        self.neighbours: list[str] = []
        self.green_ns = DEFAULT_G
        self.queues = {"NS": 0, "EW": 0}
        self.inbox: dict[str, dict[str, int]] = {}
        self.last: dict[str, Any] = {}

    def observe(self, city) -> dict[str, int]:
        q = {"NS": 0, "EW": 0}
        for v in city.telemetry.vehicles:
            if v.speed > QUEUE_SPEED or math.hypot(v.x - self.x, v.z - self.z) > RADIUS_M:
                continue
            r = city.roads.get(v.road)
            if not r:
                continue
            ex, ez = (r.x2, r.z2) if v.sign >= 0 else (r.x1, r.z1)        # the end the vehicle is driving to
            if math.hypot(ex - self.x, ez - self.z) >= math.hypot(v.x - self.x, v.z - self.z):
                continue                                                   # moving away from the junction
            q[heading_axis(city, r.id, v.sign)] += 1
        self.queues = q
        return q

    def decide(self) -> dict[str, Any]:
        nb = list(self.inbox.values())
        down = {a: (sum(m[a] for m in nb) / len(nb) if nb else 0.0) for a in ("NS", "EW")}
        p = {a: max(0.0, self.queues[a] - BETA * down[a]) for a in ("NS", "EW")}
        target = min(MAX_G, max(MIN_G, CYCLE_GREEN * (p["NS"] + 1) / (p["NS"] + p["EW"] + 2)))
        step = max(-MAX_STEP, min(MAX_STEP, target - self.green_ns))
        proposal = round(min(MAX_G, max(MIN_G, self.green_ns + step)), 1)
        self.last = {"queues": dict(self.queues), "neighbour_queues": {k: v for k, v in self.inbox.items()},
                     "pressure": {a: round(v, 2) for a, v in p.items()}, "target_ns": round(target, 1), "proposal_ns": proposal,
                     "rule": "max-pressure with neighbour back-pressure"}
        return self.last


class SwarmHost:
    def __init__(self, city, adapter, bus, executor=None, energy=None, interval_s: float = 6.0):
        self.city, self.adapter, self.bus, self.executor, self.energy = city, adapter, bus, executor, energy
        self.interval_s = interval_s
        self.enabled = True
        self.controllers: dict[str, JunctionController] = {}
        self.built_for = -1
        self.round = 0
        self.objective: deque[dict[str, Any]] = deque(maxlen=120)
        self.last_round: dict[str, Any] = {}

    def _build(self) -> None:
        if self.built_for == self.city.static_serial:
            return
        js = list(self.city.junctions.values())
        self.controllers = {j.id: JunctionController(j.id, j.x, j.z) for j in js}
        for c in self.controllers.values():
            others = sorted((o for o in self.controllers.values() if o.id != c.id), key=lambda o: math.hypot(o.x - c.x, o.z - c.z))
            c.neighbours = [o.id for o in others[:NEIGHBOURS]]
        self.built_for = self.city.static_serial

    def _blocked(self, jid: str) -> Optional[str]:
        sig = next((s for s in self.city.telemetry.signals if s.id == jid), None)
        if sig and sig.mode != "auto":
            return f"under {sig.mode} control"
        if self.executor and any(a.type == "signal_priority" and a.params.get("junction") == jid and a.status in ("approved", "executing", "executed")
                                 for a in self.executor.actions.values()):
            return "emergency signal priority is active"
        j = self.city.junctions.get(jid)
        zone = self.city.zone_for(j.x, j.z) if j else None
        if zone and self.energy and not self.energy.zone_state(zone).get("powered", True):
            return f"zone {zone} is dark (all-way stop, R5)"
        return None

    async def tick(self, apply: bool = True) -> dict[str, Any]:
        """One round: every controller observes, they exchange with neighbours, each decides; safe changes are applied."""
        if not self.city.loaded:
            return {}
        self._build()
        self.round += 1
        for c in self.controllers.values():
            c.observe(self.city)
            live = next((s for s in self.city.telemetry.signals if s.id == c.id), None)
            if live is not None and getattr(live, "split", None):
                c.green_ns = float(live.split)       # belief re-synchronised with what the simulator really runs
        for c in self.controllers.values():          # neighbour exchange (each reads only its neighbours)
            c.inbox = {n: dict(self.controllers[n].queues) for n in c.neighbours if n in self.controllers}
        decisions = []
        for c in self.controllers.values():
            d = c.decide()
            why_not = self._blocked(c.id)
            entry = {"junction": c.id, "neighbours": c.neighbours, **d, "current_ns": c.green_ns, "applied": False}
            if why_not:
                entry["skipped"] = why_not
            elif abs(d["proposal_ns"] - c.green_ns) >= 1.0 and apply and self.enabled:
                try:
                    ack = await self.adapter.apply({"type": "signal_split", "junction": c.id, "ns_green": d["proposal_ns"],
                                                    "action_id": f"SWARM-{self.round}-{c.id}"})
                    entry["applied"] = bool(ack.get("ok"))
                    entry["ack"] = ack.get("detail")
                    if ack.get("ok"):
                        c.green_ns = d["proposal_ns"]
                except Exception as exc:  # adapter offline: report, try next round
                    entry["error"] = str(exc)[:160]
            decisions.append(entry)
        total = sum(sum(c.queues.values()) for c in self.controllers.values())
        point = {"round": self.round, "ts": time.time(), "total_queue": total, "applied": sum(d["applied"] for d in decisions)}
        self.objective.append(point)
        self.last_round = {"enabled": self.enabled, "round": self.round, "objective": "minimise total queued vehicles at the junctions",
                           "total_queue": total, "controllers": decisions, "history": list(self.objective)[-40:]}
        await self.bus.publish("swarm.tick", self.last_round, persist=False)
        return self.last_round

    async def run(self) -> None:
        while True:
            await asyncio.sleep(self.interval_s)
            try:
                if self.enabled and self.adapter.sim_client is not None:
                    await self.tick()
            except Exception:  # keep the swarm alive
                log.exception("swarm round failed")
