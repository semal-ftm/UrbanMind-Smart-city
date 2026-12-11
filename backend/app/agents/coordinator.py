"""Coordinator Agent (hierarchical), built as a LangGraph state graph.

    vision_report -> assess -> (conditional fan-out to the required specialists only) -> collect -> plan_check -> summarize

  Specialists run in the `respond` node in dependency order: the Knowledge Agent grounds the incident in the
  city knowledge graph (facts and safety rules), the Emergency Agent picks units using Routing Agent travel
  times, the Routing Agent proposes their routes, the Traffic Agent proposes signal priority and closures, and
  the Energy Agent proposes backup power, back-feeding and isolation using the Knowledge Agent's facts. They
  only *propose*: the proposals go to the policy gate and the operator; nothing here touches the simulation.
  The Evaluator Agent is not part of planning: it reviews outcomes after execution, failure, timeout or close.

- The graph state is the shared incident state. It is checkpointed per incident (thread_id = incident id),
  and each agent's slice of it (`working[agent]`) is that agent's working memory.
- `assess` decides which specialists to activate from procedural rules plus real city context (facility type,
  power zone, hospitals and signal junctions in the zone, live road load). Agents that are not needed are not
  activated.
- Specialists that are not implemented yet are recorded as deferred delegations; no proposal is invented for
  them. `collect` reconciles whatever proposals exist with `resolve_conflicts`.
- `plan_check` (Phase D) runs RCCA (app/rcca.py): up to 3 joint candidate plans are tested in the shadow simulator
  from one frozen snapshot with matched seeds, scored with the risk-aware loss, and only the chosen plan's actions go
  on to the policy gate and the operator. With the planner off, the adaptive plan goes ahead untested.
- `summarize` builds a deterministic summary; if an LLM is configured it may rephrase the same facts.

Phase E (adaptive hierarchical MAS): activation follows the course use cases - accident: Traffic, Emergency, Routing
(+ Knowledge for serious accidents); fire: Emergency, Routing, Traffic (+ Energy and Knowledge when the building is
in a power zone); outage: Energy, Knowledge (+ Traffic when signals are in the zone, + Emergency for hospitals);
congestion: Traffic (+ Routing). Vision is always on; the Evaluator runs after actions complete or fail.
After RCCA the Coordinator negotiates with the specialists: ACCEPT_PROPOSAL for kept actions, REJECT_PROPOSAL (with
the reason) for dropped ones, and a counter-PROPOSE when the chosen plan changes an agent's proposal.
"""
from __future__ import annotations

import operator
from typing import Annotated, Any, Optional, TypedDict

from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph

from ..llm import LLMProvider
from ..memory import AgentMemory
from ..reasoning import RuleEngine, coordinator_rules
from ..runtime import AgentRuntime
from ..state import CityState
from .registry import SPECS

SPECIALISTS = ("traffic", "routing", "emergency", "energy", "knowledge", "evaluator")
RESPONSE_TEAM = ("knowledge", "emergency", "routing", "traffic", "energy")   # run in this order inside `respond`

BASE_RULES: dict[str, list[str]] = {
    "road_accident": ["traffic", "routing", "emergency"],
    "building_fire": ["emergency", "routing", "traffic"],
    "power_outage": ["energy", "knowledge"],
    "traffic_congestion": ["traffic"],
}
CONDITIONAL_RULES = [
    "road_accident with severity >= 4 -> knowledge (KEA: guidelines, previous incidents, safety rules)",
    "building_fire in a known power zone -> energy (isolate the burning building's supply safely)",
    "building_fire in a known power zone or at a facility -> knowledge (safety rules R1/R3, at-risk inference)",
    "power_outage with signal junctions in the zone -> traffic (signals may go dark)",
    "power_outage with a hospital in the zone -> emergency (critical service at risk)",
    "traffic_congestion with severity >= 3 or telemetry showing congestion -> routing (diversions)",
    "compound -> union of the rules for each component",
]


def merge(a: Optional[dict], b: Optional[dict]) -> dict:
    return {**(a or {}), **(b or {})}


class IncidentState(TypedDict, total=False):
    incident: dict[str, Any]
    detection: dict[str, Any]
    context: dict[str, Any]
    required: list[str]
    reasons: dict[str, list[str]]
    delegations: Annotated[list[dict[str, Any]], operator.add]
    proposals: Annotated[list[dict[str, Any]], operator.add]
    plan: dict[str, Any]
    summary: str
    summary_source: str
    working: Annotated[dict[str, Any], merge]


def resolve_conflicts(proposals: list[dict[str, Any]]) -> dict[str, Any]:
    """Keep one proposal per contested resource: highest priority, then highest utility. Deterministic."""
    by_resource: dict[str, list[dict[str, Any]]] = {}
    for p in proposals:
        by_resource.setdefault(str(p.get("resource", p.get("id"))), []).append(p)
    selected, rejected = [], []
    for resource, group in sorted(by_resource.items()):
        ranked = sorted(group, key=lambda p: (-int(p.get("priority", 0)), -float(p.get("utility", 0)), str(p.get("id"))))
        selected.append(ranked[0])
        rejected.extend({**p, "rejected_because": f"conflicts on {resource} with {ranked[0].get('id')}"} for p in ranked[1:])
    return {"selected": selected, "rejected": rejected, "proposal_count": len(proposals)}


class CoordinatorAgent:
    name = "coordinator"

    def __init__(self, state: CityState, runtime: AgentRuntime, memory: AgentMemory, llm: LLMProvider, team: Optional[dict[str, Any]] = None):
        self.city, self.runtime, self.memory, self.llm = state, runtime, memory, llm
        self.team = team or {}
        self.planner = None   # Phase D: RccaPlanner, set by the app
        memory.set_rule("activation_rules", BASE_RULES)
        memory.set_rule("conditional_rules", CONDITIONAL_RULES)
        memory.set_rule("conflict_resolution", "one proposal per resource: highest priority, then highest utility")
        self.rules = RuleEngine(coordinator_rules())
        memory.set_rule("deductive_rules", [r.describe() for r in self.rules.rules])
        self.checkpointer = InMemorySaver()
        self.graph = self._build()

    # ---------- graph ----------
    def _build(self):
        g = StateGraph(IncidentState)
        g.add_node("vision_report", self._vision_report)
        g.add_node("assess", self._assess)
        for agent in SPECIALISTS:
            g.add_node(f"delegate_{agent}", self._delegate_node(agent))
            g.add_edge(f"delegate_{agent}", "collect")
        g.add_node("respond", self._respond)
        g.add_edge("respond", "collect")
        g.add_node("collect", self._collect)
        g.add_node("plan_check", self._plan_check)
        g.add_node("summarize", self._summarize)
        g.add_edge(START, "vision_report")
        g.add_edge("vision_report", "assess")
        g.add_conditional_edges("assess", self._route, [f"delegate_{a}" for a in SPECIALISTS] + ["respond", "collect"])
        g.add_edge("collect", "plan_check")
        g.add_edge("plan_check", "summarize")
        g.add_edge("summarize", END)
        return g.compile(checkpointer=self.checkpointer)

    async def run(self, incident: dict[str, Any], detection: dict[str, Any]) -> dict[str, Any]:
        config = {"configurable": {"thread_id": incident["id"]}}
        return await self.graph.ainvoke({"incident": incident, "detection": detection, "working": {}}, config)

    async def read_working(self, incident_id: str) -> Optional[dict[str, Any]]:
        snapshot = await self.graph.aget_state({"configurable": {"thread_id": incident_id}})
        return dict(snapshot.values) if snapshot and snapshot.values else None

    # ---------- nodes ----------
    async def _vision_report(self, s: IncidentState) -> dict[str, Any]:
        inc, det = s["incident"], s["detection"]
        await self.runtime.message("vision", "coordinator", "report",
                                   f"Detected {inc['type'].replace('_', ' ')} at {inc['location']['name']} (simulated observation).",
                                   inc["id"], {"detection": det})
        return {"working": {"vision": {"detection": det, "location": inc["location"]}}}

    async def _assess(self, s: IncidentState) -> dict[str, Any]:
        inc = s["incident"]
        await self.runtime.status("coordinator", "processing", "Assessing incident and choosing specialists", incident_id=inc["id"])
        components = inc.get("components") or [{"type": inc["type"], "location": inc["location"]}]
        context = await self.runtime.tool("coordinator", "city_context", {"components": len(components)},
                                          lambda: [self._context(c) for c in components], inc["id"])
        rules = await self.runtime.tool("coordinator", "activation_rules", {"incident_type": inc["type"]},
                                        lambda: self.memory.rule("activation_rules", BASE_RULES), inc["id"])
        reasons: dict[str, list[str]] = {}
        for comp, ctx in zip(components, context):
            for agent, why in self._activation(comp["type"], ctx, inc.get("severity", 3), s["detection"], rules):
                reasons.setdefault(agent, []).append(why)
        required = [a for a in SPECIALISTS if a in reasons]
        skipped = [a for a in SPECIALISTS if a not in reasons and a != "evaluator"]
        await self.runtime.trace("coordinator", "deductive", f"Which agents does {inc['id']} need?",
                                 [{"rule": f"activate {a}", "if": "; ".join(w), "then": f"activate({a})", "kind": "deductive"}
                                  for a, w in reasons.items()], inc["id"],
                                 {"activated": required, "not_needed": skipped, "always_on": ["vision"], "after_actions": ["evaluator"]})
        await self.runtime.message("coordinator", "all", "inform",
                                   f"Activating {', '.join(SPECS[a].title for a in required) or 'no specialists'}; "
                                   f"not needed: {', '.join(SPECS[a].title for a in skipped) or 'none'}. "
                                   "The Evaluator Agent reviews the outcome after execution.",
                                   inc["id"], {"required": required, "reasons": reasons})
        return {"context": {"components": context}, "required": required, "reasons": reasons,
                "working": {"coordinator": {"required": required, "reasons": reasons, "context": context}}}

    def _live(self, agent: str) -> bool:
        return SPECS[agent].implemented and agent in self.team

    def _route(self, s: IncidentState) -> list[str]:
        required = s.get("required", [])
        targets = [f"delegate_{a}" for a in required if not self._live(a)]
        if any(self._live(a) for a in required):
            targets.append("respond")
        return targets or ["collect"]

    async def _respond(self, s: IncidentState) -> dict[str, Any]:
        inc, required = s["incident"], s.get("required", [])
        reasons = s.get("reasons", {})
        proposals: list[dict[str, Any]] = []
        delegations: list[dict[str, Any]] = []
        dispatches: list[dict[str, Any]] = []
        routes: list[dict[str, Any]] = []
        facts: Optional[dict[str, Any]] = None
        for agent in RESPONSE_TEAM:
            if agent not in required or not self._live(agent):
                continue
            task = "; ".join(reasons.get(agent, []))
            await self.runtime.message("coordinator", agent, "delegate", self._brief(agent, inc, dispatches), inc["id"], {"task": task})
            try:
                if agent == "knowledge":
                    facts, new = await self.team["knowledge"].ground(inc), []
                elif agent == "energy":
                    new = await self.team["energy"].propose(inc, facts)
                elif agent == "emergency":
                    out = await self.team["emergency"].plan(inc)
                    dispatches, new = out["dispatches"], out["proposals"]
                elif agent == "routing":
                    new = await self.team["routing"].propose(self.runtime, inc, dispatches)
                    routes = new
                else:
                    new = await self.team["traffic"].propose(inc, routes)
            except Exception as exc:  # recorded honestly; other specialists still run
                await self.runtime.status(agent, "failed", "Planning failed", summary=f"{type(exc).__name__}: {exc}", incident_id=inc["id"])
                delegations.append({"agent": agent, "task": task, "status": "failed", "reason": str(exc)})
                continue
            proposals.extend(new)
            delegations.append({"agent": agent, "task": task, "status": "done", "proposals": len(new)})
        working = {a: {"proposals": [p for p in proposals if p["agent"] == a]} for a in RESPONSE_TEAM if a in required}
        if facts is not None:
            working["knowledge"] = {"facts": facts}
        return {"proposals": proposals, "delegations": delegations, "working": working,
                "context": {**(s.get("context") or {}), "safety_rules": [r["label"] for r in (facts or {}).get("rules", [])]}}

    @staticmethod
    def _brief(agent: str, inc: dict[str, Any], dispatches: list[dict[str, Any]]) -> str:
        where = inc["location"]["name"]
        if agent == "knowledge":
            return f"Ground {inc['id']} in the knowledge graph: affected zones, critical facilities and the safety rules that apply."
        if agent == "energy":
            return f"Protect critical loads and restore or isolate power for {inc['type'].replace('_', ' ')} at {where}."
        if agent == "emergency":
            return f"Find and propose the fastest suitable unit(s) for {inc['type'].replace('_', ' ')} at {where}."
        if agent == "routing":
            units = ", ".join(d["unit"]["id"] for d in dispatches) or "no unit"
            return f"Propose routes to {where} for {units}, with alternatives."
        return f"Propose signal priority along the routes and keep traffic clear of {where}."

    def _delegate_node(self, agent: str):
        async def node(s: IncidentState) -> dict[str, Any]:
            inc, spec = s["incident"], SPECS[agent]
            task = "; ".join(s["reasons"].get(agent, []))
            if not self._live(agent):
                note = (f"{spec.title} is not available until Phase {spec.phase}; no proposal was produced." if not spec.implemented
                        else f"{spec.title} is not connected in this deployment; no proposal was produced.")
                await self.runtime.status(agent, "unavailable", task=task, summary=f"Requested for {inc['id']} - Phase {spec.phase}.",
                                          incident_id=inc["id"])
                await self.runtime.message("coordinator", agent, "delegate", f"Delegation deferred: {note}", inc["id"],
                                           {"task": task, "deferred": True})
                return {"delegations": [{"agent": agent, "task": task, "status": "deferred", "reason": note}]}
            raise RuntimeError(f"{spec.title} is marked implemented but has no executor in this phase.")
        return node

    async def _collect(self, s: IncidentState) -> dict[str, Any]:
        inc = s["incident"]
        proposals = s.get("proposals", [])
        plan = await self.runtime.tool("coordinator", "resolve_conflicts", {"proposals": len(proposals)},
                                       lambda: resolve_conflicts(proposals), inc["id"])
        return {"plan": plan, "working": {"coordinator": {**(s.get("working", {}).get("coordinator") or {}), "plan": plan,
                                                          "delegations": s.get("delegations", [])}}}

    async def _plan_check(self, s: IncidentState) -> dict[str, Any]:
        inc, plan = s["incident"], s.get("plan") or {}
        if not self.planner or self.planner.mode != "rcca" or not plan.get("selected"):
            return {}
        try:
            new = await self.planner.check(inc, plan)
        except Exception as exc:  # the plan check must never stop the response; say so plainly
            await self.runtime.message("coordinator", "operator", "notice",
                                       f"The plan check failed ({type(exc).__name__}: {exc}); the agents' plan goes ahead untested.", inc["id"])
            return {}
        await self._negotiate(inc, plan.get("selected", []), new)
        return {"plan": new, "working": {"coordinator": {**(s.get("working", {}).get("coordinator") or {}), "plan": new}}}

    async def _negotiate(self, inc: dict[str, Any], before: list[dict[str, Any]], new: dict[str, Any]) -> None:
        """Proposal / counter-proposal after RCCA: accept, reject (with the reason) or counter-propose, per agent."""
        rec = new.get("rcca") or {}
        key = lambda p: (p.get("type"), p.get("resource"))  # noqa: E731
        kept = {key(p) for p in new.get("selected", [])}
        old = {key(p) for p in before}
        facts = {(p["id"], "violations", 0 if p.get("admissible") else 1) for p in rec.get("plans", [])}
        derived, trace = self.rules.run(facts)
        await self.runtime.trace("coordinator", "deductive", f"Which tested plans are allowed for {inc['id']}?", trace, inc["id"],
                                 {"rejected_plans": sorted(c[0] for c in derived if c[1] == "rejected"), "chosen": rec.get("chosen")})
        agents = sorted({p["agent"] for p in before} | {p["agent"] for p in new.get("selected", [])})
        for agent in agents:
            acc = [p for p in before if p["agent"] == agent and key(p) in kept]
            rej = [p for p in before if p["agent"] == agent and key(p) not in kept]
            counter = [p for p in new.get("selected", []) if p["agent"] == agent and key(p) not in old]
            if acc:
                await self.runtime.message("coordinator", agent, "report",
                                           f"Accepted: {', '.join(p['type'].replace('_', ' ') + ' ' + p['resource'] for p in acc)}.", inc["id"],
                                           {"accepted": [p["resource"] for p in acc], "plan": rec.get("chosen")},
                                           performative="ACCEPT_PROPOSAL", mechanism="negotiation", priority=3)
            if rej:
                await self.runtime.message("coordinator", agent, "notice",
                                           f"Rejected: {', '.join(p['type'].replace('_', ' ') + ' ' + p['resource'] for p in rej)} - the plan check chose "
                                           f"\"{rec.get('chosen_label')}\", which scored better in the shadow simulation.", inc["id"],
                                           {"rejected": [p["resource"] for p in rej], "plan": rec.get("chosen")},
                                           performative="REJECT_PROPOSAL", mechanism="negotiation", priority=3,
                                           evidence=[f"plan.compared:{inc['id']}"])
            if counter:
                await self.runtime.message("coordinator", agent, "propose",
                                           f"Counter-proposal from the tested plan: {', '.join(p['type'].replace('_', ' ') + ' ' + p['resource'] for p in counter)}.",
                                           inc["id"], {"counter": [p["resource"] for p in counter], "plan": rec.get("chosen")},
                                           performative="PROPOSE", mechanism="negotiation", priority=3)

    async def _summarize(self, s: IncidentState) -> dict[str, Any]:
        inc, det = s["incident"], s["detection"]
        deferred = [d["agent"] for d in s.get("delegations", []) if d["status"] == "deferred"]
        facts = {
            "incident": {"id": inc["id"], "type": inc["type"], "location": inc["location"]["name"], "severity": inc.get("severity")},
            "observation": "simulated",
            "telemetry_supports_congestion": det.get("telemetry_supports"),
            "required_specialists": [SPECS[a].title for a in s.get("required", [])],
            "safety_rules": (s.get("context") or {}).get("safety_rules", []),
            "deferred_specialists": [f"{SPECS[a].title} (Phase {SPECS[a].phase})" for a in deferred],
            "proposals": s.get("plan", {}).get("proposal_count", 0),
            "proposed": [f"{p['type'].replace('_', ' ')} ({p['agent']})" for p in s.get("plan", {}).get("selected", [])],
        }
        rcca = (s.get("plan") or {}).get("rcca")
        if rcca:
            facts["plan_check"] = {"plans_tested": len(rcca["plans"]), "chosen": rcca["chosen_label"], "fallback": rcca["fallback"]}
        summary = self._template(facts)
        source = "template"
        if self.llm.available:
            try:
                text = await self.runtime.tool("coordinator", "llm.explain", {"model": self.llm.model},
                                               lambda: self.llm.explain(facts), inc["id"])
                if text:
                    summary, source = text, "llm"
            except Exception:
                pass  # the failed tool call is already on the timeline; keep the deterministic summary
        status = "completed"
        await self.runtime.status("coordinator", status, "Incident assessed", summary=summary, incident_id=inc["id"])
        return {"summary": summary, "summary_source": source,
                "working": {"coordinator": {**(s.get("working", {}).get("coordinator") or {}), "summary": summary}}}

    # ---------- rules ----------
    def _context(self, component: dict[str, Any]) -> dict[str, Any]:
        loc = component["location"]
        zone = loc.get("zone")
        zone_rec = self.city.power_zones.get(zone) if zone else None
        supplies = zone_rec.supplies if zone_rec else []
        hospitals = [f for f in supplies if self.city.facilities.get(f) and self.city.facilities[f].type == "hospital"]
        junctions = [j.id for j in self.city.junctions.values() if self.city.zone_for(j.x, j.z) == zone] if zone else []
        road = self.city.road_load(loc["road_id"]) if loc.get("road_id") is not None else None
        return {"type": component["type"], "location": loc["name"], "facility_type": loc.get("facility_type"),
                "zone": zone, "zone_supplies": supplies, "hospitals_in_zone": hospitals,
                "signal_junctions_in_zone": junctions, "access_road": road}

    def _activation(self, kind: str, ctx: dict[str, Any], severity: int, detection: dict[str, Any],
                    rules: dict[str, list[str]]):
        for agent in rules.get(kind, []):
            yield agent, f"{kind.replace('_', ' ')} rule"
        if kind == "road_accident" and severity >= 4:
            yield "knowledge", "serious accident: guidelines, previous incidents and safety rules"
        if kind == "building_fire":
            if ctx["zone"]:
                yield "energy", f"building is in power zone {ctx['zone']}"
            if ctx["zone"] or ctx.get("facility_type"):
                yield "knowledge", "power and facility safety rules apply (R1, R3, at-risk inference)"
            if ctx["access_road"]:
                yield "traffic", f"access road {ctx['access_road']['road']} must stay clear"
        if kind == "power_outage":
            if ctx["signal_junctions_in_zone"]:
                yield "traffic", f"signal junctions in zone: {', '.join(ctx['signal_junctions_in_zone'])}"
            if ctx["hospitals_in_zone"]:
                yield "emergency", f"hospital(s) in zone: {', '.join(ctx['hospitals_in_zone'])}"
        if kind == "traffic_congestion" and (severity >= 3 or detection.get("telemetry_supports")):
            yield "routing", "severity or telemetry warrants diversion routes"

    @staticmethod
    def _template(f: dict[str, Any]) -> str:
        inc = f["incident"]
        text = (f"{inc['id']}: simulated {inc['type'].replace('_', ' ')} at {inc['location']} (severity {inc['severity']}). "
                f"Specialists required: {', '.join(f['required_specialists']) or 'none'}.")
        if f.get("safety_rules"):
            text += f" Safety rules: {', '.join(f['safety_rules'])}."
        if f["proposed"]:
            text += f" {len(f['proposed'])} action(s) proposed for the policy gate and operator approval."
        if f.get("plan_check"):
            pc = f["plan_check"]
            text += f" Plan check: tested {pc['plans_tested']} plan(s) in a copy of the city and chose \"{pc['chosen']}\"" + (
                " (safe fallback, needs careful review)." if pc["fallback"] else ".")
        if f["deferred_specialists"]:
            text += f" Not yet available: {', '.join(f['deferred_specialists'])}"
            text += "." if f["proposed"] else "; no response actions have been proposed."
        if f["telemetry_supports_congestion"] is not None:
            text += " Live telemetry " + ("supports" if f["telemetry_supports_congestion"] else "does not currently show") + " congestion."
        return text
