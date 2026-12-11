"""The three kinds of reasoning the agents use, as small, testable engines.

Deductive  - `RuleEngine`: forward chaining over IF-THEN rules. From true premises the conclusion is certain:
             "road 41 is blocked" + "blocked roads are not drivable" => "exclude road 41 from every route".
Inductive  - `JunctionDelayLearner` and `PatternCounter`: generalise from repeated observations. A junction that
             keeps delaying units gets a higher learned cost; a road congested again and again at the same time of
             day is believed to have recurrent congestion. Learned values are bounded and need a minimum number of
             samples, so one bad run cannot swing them.
Abductive  - `Abducer`: inference to the best explanation. From symptoms (smoke, stopped traffic, dark signals...)
             it ranks the incidents that would explain them (naive-Bayes scores), checks the cues the simulator can
             verify, and either confirms the best explanation or asks for more evidence. A hypothesis is never acted
             on before it is verified.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Optional

Fact = tuple[str, str, Any]          # (subject, predicate, value)


# ---------------------------------------------------------------- deductive
@dataclass
class Rule:
    id: str
    agent: str
    if_text: str
    then_text: str
    when: Callable[[set[Fact]], list[dict[str, Any]]]   # returns one binding per match
    then: Callable[[dict[str, Any]], list[Fact]]         # conclusions for one binding
    reflex: bool = False                                  # a simple reflex rule (condition -> action, no model)

    def describe(self) -> dict[str, Any]:
        return {"id": self.id, "agent": self.agent, "if": self.if_text, "then": self.then_text,
                "kind": "simple reflex" if self.reflex else "deductive"}


def match(facts: set[Fact], predicate: str, value: Any = None, test: Optional[Callable[[Any], bool]] = None) -> list[dict[str, Any]]:
    out = []
    for s, p, v in facts:
        if p != predicate:
            continue
        if value is not None and v != value:
            continue
        if test is not None and not test(v):
            continue
        out.append({"s": s, "v": v})
    return out


class RuleEngine:
    """Forward chaining to a fixed point. Returns the new facts and a trace of every rule firing."""

    def __init__(self, rules: Iterable[Rule]):
        self.rules = list(rules)

    def run(self, facts: Iterable[Fact], max_rounds: int = 8) -> tuple[set[Fact], list[dict[str, Any]]]:
        known: set[Fact] = set(facts)
        derived: set[Fact] = set()
        trace: list[dict[str, Any]] = []
        for _ in range(max_rounds):
            new: set[Fact] = set()
            for r in self.rules:
                for b in r.when(known):
                    for c in r.then(b):
                        if c not in known and c not in new:
                            new.add(c)
                            trace.append({"rule": r.id, "if": r.if_text, "then": r.then_text, "binding": b,
                                          "conclusion": list(c), "kind": "simple reflex" if r.reflex else "deductive"})
            if not new:
                break
            known |= new
            derived |= new
        return derived, trace


# Rules used by the agents (kept here so they are tested in one place and shown on the monitor).
def traffic_rules(density_threshold: float) -> list[Rule]:
    return [
        Rule("T1", "traffic", f"density(road) > {density_threshold} veh/100 m", "congested(road)",
             lambda f: match(f, "density", test=lambda v: v is not None and v > density_threshold),
             lambda b: [(b["s"], "congested", True)]),
        Rule("T2", "traffic", "congested(road) and junction J controls road", "adjust_signal(J) toward road",
             lambda f: [{"s": s, "j": v} for s, p, v in f if p == "controlled_by" and (s, "congested", True) in f],
             lambda b: [(b["j"], "adjust_signal", b["s"])]),
        Rule("T3", "traffic", "blocked(road) and a detour exists", "close_to_traffic(road)",
             lambda f: [{"s": s} for s, p, v in f if p == "blocked" and v is True and (s, "detour_exists", True) in f],
             lambda b: [(b["s"], "close_to_traffic", True)]),
    ]


def routing_rules() -> list[Rule]:
    return [
        Rule("RT1", "routing", "blocked(road)", "exclude(road) from all routes",
             lambda f: match(f, "blocked", True), lambda b: [(b["s"], "excluded", True)]),
        Rule("RT2", "routing", "excluded(road) and route R uses road", "needs_alternative(R)",
             lambda f: [{"s": v, "road": s} for s, p, v in f if p == "used_by_route" and (s, "excluded", True) in f],
             lambda b: [(b["s"], "needs_alternative", True)]),
    ]


def emergency_rules() -> list[Rule]:
    return [
        Rule("E1", "emergency", "confirmed(fire at X)", "require(fire_truck, X)",
             lambda f: [{"s": s} for s, p, v in f if p == "incident_type" and v == "building_fire" and (s, "confirmed", True) in f],
             lambda b: [(b["s"], "requires_unit", "fire")]),
        Rule("E2", "emergency", "confirmed(road accident at X)", "require(ambulance, X)",
             lambda f: [{"s": s} for s, p, v in f if p == "incident_type" and v == "road_accident" and (s, "confirmed", True) in f],
             lambda b: [(b["s"], "requires_unit", "hospital")]),
        Rule("E3", "emergency", "requires_unit(X, service) and no unit of service is available", "request_mutual_aid(X)",
             lambda f: [{"s": s, "v": v} for s, p, v in f if p == "requires_unit" and (v, "available_units", 0) in f],
             lambda b: [(b["s"], "request_more_units", b["v"])], reflex=True),
    ]


def energy_rules() -> list[Rule]:
    return [
        Rule("EN1", "energy", "isolate(B) and B is a protected hospital without backup", "reject(isolate B)",
             lambda f: [{"s": s} for s, p, v in f if p == "isolation_requested" and v is True
                        and (s, "protected", True) in f and (s, "on_backup", True) not in f],
             lambda b: [(b["s"], "reject_isolation", "protected hospital is not on backup")]),
        Rule("EN2", "energy", "zone Z is dark and hospital H in Z", "require(backup power, H)",
             lambda f: [{"s": h, "z": z} for z, p, v in f if p == "powered" and v is False
                        for h, p2, z2 in f if p2 == "in_zone" and z2 == z and (h, "is_hospital", True) in f],
             lambda b: [(b["s"], "requires_backup", True)]),
        Rule("EN3", "energy", "zone Z is dark and signal junction J in Z", "J operates as all-way stop (no priority)",
             lambda f: [{"s": j, "z": z} for z, p, v in f if p == "powered" and v is False
                        for j, p2, z2 in f if p2 == "junction_in_zone" and z2 == z],
             lambda b: [(b["s"], "all_way_stop", True)], reflex=True),
    ]


def vision_rules(min_posterior: float) -> list[Rule]:
    return [
        Rule("V1", "vision", f"best explanation posterior < {min_posterior} or no cue verified", "request_more_information",
             lambda f: [{"s": s} for s, p, v in f if p == "posterior" and (v < min_posterior or (s, "verified_cues", 0) in f)],
             lambda b: [(b["s"], "request_more_information", True)]),
        Rule("V2", "vision", "stopped vehicles on a road >= 3 and none moving", "suspect_blockage(road)",
             lambda f: match(f, "stopped_vehicles", test=lambda v: v >= 3),
             lambda b: [(b["s"], "suspect_blockage", True)], reflex=True),
    ]


def coordinator_rules() -> list[Rule]:
    return [
        Rule("C1", "coordinator", "plan P violates a hard safety constraint", "reject(P)",
             lambda f: match(f, "violations", test=lambda v: v > 0), lambda b: [(b["s"], "rejected", True)]),
        Rule("C2", "coordinator", "incident is fire and building is in a power zone", "activate(energy)",
             lambda f: [{"s": s} for s, p, v in f if p == "incident_type" and v == "building_fire" and any(
                 s2 == s and p2 == "zone" for s2, p2, _ in f)],
             lambda b: [(b["s"], "activate", "energy")]),
    ]


# ---------------------------------------------------------------- inductive
class JunctionDelayLearner:
    """Learn a per-junction delay penalty (seconds) from observed arrivals.

    When a unit arrives later than predicted, the extra time is shared among the signal junctions on its route.
    Each junction keeps an exponential moving average of its share; the penalty used by routing is that average,
    bounded to [0, MAX_PENALTY_S] and only once a junction has MIN_SAMPLES observations (generalisation needs
    repeated evidence). An on-time arrival pulls the average back down.
    """
    ALPHA = 0.35
    MIN_SAMPLES = 2
    MAX_PENALTY_S = 30.0

    def __init__(self, store: Optional[dict[str, Any]] = None):
        self.stats: dict[str, dict[str, float]] = {k: dict(v) for k, v in (store or {}).items()}

    def observe(self, junctions: list[str], predicted_s: float, actual_s: float) -> list[dict[str, Any]]:
        if not junctions or predicted_s <= 0:
            return []
        extra = max(0.0, actual_s - predicted_s) / len(junctions)
        out = []
        for j in junctions:
            s = self.stats.setdefault(j, {"ema_s": 0.0, "samples": 0})
            s["ema_s"] = extra if s["samples"] == 0 else (1 - self.ALPHA) * s["ema_s"] + self.ALPHA * extra
            s["samples"] += 1
            out.append({"junction": j, "share_s": round(extra, 2), "ema_s": round(s["ema_s"], 2), "samples": int(s["samples"]),
                        "penalty_s": self.penalty(j)})
        return out

    def penalty(self, junction: str) -> float:
        s = self.stats.get(junction)
        if not s or s["samples"] < self.MIN_SAMPLES:
            return 0.0
        return round(min(self.MAX_PENALTY_S, max(0.0, s["ema_s"])), 2)

    def table(self) -> dict[str, Any]:
        return {j: {**v, "penalty_s": self.penalty(j)} for j, v in self.stats.items()}


class PatternCounter:
    """Count how often an event is seen per key and bucket (e.g. road x hour of day). A pattern is believed once it
    has been seen in at least `min_hits` of at least `min_obs` observations in that bucket."""

    def __init__(self, min_obs: int = 3, min_ratio: float = 0.5, store: Optional[dict[str, Any]] = None):
        self.min_obs, self.min_ratio = min_obs, min_ratio
        self.counts: dict[str, dict[str, int]] = {k: dict(v) for k, v in (store or {}).items()}

    def observe(self, key: str, hit: bool) -> dict[str, Any]:
        c = self.counts.setdefault(key, {"obs": 0, "hits": 0})
        c["obs"] += 1
        c["hits"] += int(hit)
        return {"key": key, **c, "pattern": self.pattern(key)}

    def pattern(self, key: str) -> bool:
        c = self.counts.get(key)
        return bool(c and c["obs"] >= self.min_obs and c["hits"] / c["obs"] >= self.min_ratio)


# ---------------------------------------------------------------- abductive
CUES = ("smoke", "heat", "collision_sound", "stopped_traffic", "slow_traffic", "dark_signals", "dark_buildings")
# P(cue is reported | incident). Every other cue has the leak probability.
LIKELIHOOD: dict[str, dict[str, float]] = {
    "building_fire": {"smoke": 0.92, "heat": 0.85, "stopped_traffic": 0.45, "slow_traffic": 0.35},
    "road_accident": {"collision_sound": 0.85, "stopped_traffic": 0.75, "slow_traffic": 0.55, "smoke": 0.12},
    "power_outage": {"dark_signals": 0.85, "dark_buildings": 0.9, "stopped_traffic": 0.3, "slow_traffic": 0.35},
    "traffic_congestion": {"slow_traffic": 0.85, "stopped_traffic": 0.55},
}
PRIOR = {"building_fire": 0.2, "road_accident": 0.3, "power_outage": 0.15, "traffic_congestion": 0.35}
LEAK = 0.04


class Abducer:
    def __init__(self, min_posterior: float = 0.6, min_margin: float = 0.2):
        self.min_posterior, self.min_margin = min_posterior, min_margin

    @staticmethod
    def score(cues: Iterable[str], candidates: Iterable[str] = tuple(PRIOR)) -> list[dict[str, Any]]:
        cues = [c for c in cues if c in CUES]
        logs = {}
        for h in candidates:
            lp = math.log(PRIOR[h])
            for c in cues:
                lp += math.log(LIKELIHOOD[h].get(c, LEAK))
            logs[h] = lp
        if not logs:
            return []
        m = max(logs.values())
        z = sum(math.exp(v - m) for v in logs.values())
        ranked = sorted(({"hypothesis": h, "posterior": round(math.exp(v - m) / z, 3),
                          "explains": [c for c in cues if LIKELIHOOD[h].get(c, LEAK) > 0.3]} for h, v in logs.items()),
                        key=lambda r: -r["posterior"])
        return ranked

    def explain(self, reported: list[str], verify: Callable[[str], Optional[bool]], candidates: Iterable[str]) -> dict[str, Any]:
        """Rank explanations, verify the checkable cues against the simulator and decide.

        `verify(cue)` returns True (simulator confirms), False (simulator contradicts) or None (cannot be checked
        from telemetry, e.g. smoke without a camera). Contradicted cues are dropped before the final ranking.
        """
        candidates = [c for c in candidates if c in PRIOR]
        before = self.score(reported, candidates)
        checks = {c: verify(c) for c in reported}
        kept = [c for c in reported if checks[c] is not False]
        after = self.score(kept, candidates)
        best = after[0] if after else None
        second = after[1]["posterior"] if len(after) > 1 else 0.0
        verified = [c for c in kept if checks[c] is True]
        support = [c for c in verified if best and LIKELIHOOD[best["hypothesis"]].get(c, LEAK) > 0.3]
        confident = bool(best and best["posterior"] >= self.min_posterior and best["posterior"] - second >= self.min_margin)
        decision = "confirm" if confident and support else "request_more_information"
        missing = []
        if best and decision != "confirm":
            # The cues that would best separate the top two explanations.
            rival = after[1]["hypothesis"] if len(after) > 1 else None
            for c, p in sorted(LIKELIHOOD[best["hypothesis"]].items(), key=lambda kv: -kv[1]):
                if c not in reported and (not rival or p - LIKELIHOOD[rival].get(c, LEAK) > 0.3):
                    missing.append(c)
        return {"reported": reported, "checks": checks, "ranked_before_verification": before, "ranked": after,
                "best": best, "verified_cues": verified, "supporting_verified_cues": support, "decision": decision,
                "ask_for": missing[:3], "thresholds": {"min_posterior": self.min_posterior, "min_margin": self.min_margin}}
