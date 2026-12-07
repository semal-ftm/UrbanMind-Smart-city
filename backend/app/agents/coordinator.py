"""Coordinator Agent (deliberative, hierarchical), built as a LangGraph state graph.

    vision_report -> assess -> (conditional fan-out to the required specialists only) -> collect -> summarize

- The graph state is the shared incident state. It is checkpointed per incident (thread_id = incident id),
  and each agent's slice of it (`working[agent]`) is that agent's working memory.
- `assess` decides which specialists to activate from procedural rules plus real city context (facility type,
  power zone, hospitals and signal junctions in the zone, live road load). Agents that are not needed are not
  activated.
- Specialists that are not implemented yet are recorded as deferred delegations; no proposal is invented for
  them. `collect` reconciles whatever proposals exist with `resolve_conflicts`.
- `summarize` builds a deterministic summary; if an LLM is configured it may rephrase the same facts.
"""
from __future__ import annotations

import operator
from typing import Annotated, Any, Optional, TypedDict

from langgraph.checkpoint.memory import InMemorySaver
from langgraph.graph import END, START, StateGraph

from ..llm import LLMProvider
from ..memory import AgentMemory
from ..runtime import AgentRuntime
from ..state import CityState
from .registry import SPECS

SPECIALISTS = ("traffic", "routing", "emergency", "energy", "knowledge", "evaluator")

BASE_RULES: dict[str, list[str]] = {
    "road_accident": ["traffic", "routing", "emergency", "knowledge"],
    "building_fire": ["emergency", "routing", "knowledge"],
    "power_outage": ["energy", "knowledge"],
    "traffic_congestion": ["traffic"],
}
CONDITIONAL_RULES = [
    "building_fire in a known power zone -> energy (isolate the burning building's supply safely)",
    "building_fire with a nearest access road -> traffic (keep the access road clear)",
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

    def __init__(self, state: CityState, runtime: AgentRuntime, memory: AgentMemory, llm: LLMProvider):
        self.city, self.runtime, self.memory, self.llm = state, runtime, memory, llm
        memory.set_rule("activation_rules", BASE_RULES)
        memory.set_rule("conditional_rules", CONDITIONAL_RULES)
        memory.set_rule("conflict_resolution", "one proposal per resource: highest priority, then highest utility")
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
        g.add_node("collect", self._collect)
        g.add_node("summarize", self._summarize)
        g.add_edge(START, "vision_report")
        g.add_edge("vision_report", "assess")
        g.add_conditional_edges("assess", self._route, [f"delegate_{a}" for a in SPECIALISTS] + ["collect"])
        g.add_edge("collect", "summarize")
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
        skipped = [a for a in SPECIALISTS if a not in reasons]
        await self.runtime.message("coordinator", "all", "inform",
                                   f"Activating {', '.join(SPECS[a].title for a in required) or 'no specialists'}; "
                                   f"not needed: {', '.join(SPECS[a].title for a in skipped) or 'none'}.",
                                   inc["id"], {"required": required, "reasons": reasons})
        return {"context": {"components": context}, "required": required, "reasons": reasons,
                "working": {"coordinator": {"required": required, "reasons": reasons, "context": context}}}

    def _route(self, s: IncidentState) -> list[str]:
        return [f"delegate_{a}" for a in s.get("required", [])] or ["collect"]

    def _delegate_node(self, agent: str):
        async def node(s: IncidentState) -> dict[str, Any]:
            inc, spec = s["incident"], SPECS[agent]
            task = "; ".join(s["reasons"].get(agent, []))
            if not spec.implemented:
                note = f"{spec.title} is not available until Phase {spec.phase}; no proposal was produced."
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

    async def _summarize(self, s: IncidentState) -> dict[str, Any]:
        inc, det = s["incident"], s["detection"]
        deferred = [d["agent"] for d in s.get("delegations", []) if d["status"] == "deferred"]
        facts = {
            "incident": {"id": inc["id"], "type": inc["type"], "location": inc["location"]["name"], "severity": inc.get("severity")},
            "observation": "simulated",
            "telemetry_supports_congestion": det.get("telemetry_supports"),
            "required_specialists": [SPECS[a].title for a in s.get("required", [])],
            "deferred_specialists": [f"{SPECS[a].title} (Phase {SPECS[a].phase})" for a in deferred],
            "proposals": s.get("plan", {}).get("proposal_count", 0),
        }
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
        if kind == "building_fire":
            if ctx["zone"]:
                yield "energy", f"building is in power zone {ctx['zone']}"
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
        if f["deferred_specialists"]:
            text += f" Not yet available: {', '.join(f['deferred_specialists'])}; no response actions have been proposed."
        if f["telemetry_supports_congestion"] is not None:
            text += " Live telemetry " + ("supports" if f["telemetry_supports_congestion"] else "does not currently show") + " congestion."
        return text
