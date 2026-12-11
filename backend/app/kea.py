"""Knowledge Enhanced Agent (KEA) pipeline, used by the Knowledge Agent.

question -> 1. classify intent -> 2. select the best source(s) -> 3. retrieve through MCP tools ->
4. provenance check -> 5. answer: the LLM explains ONLY from the retrieved evidence (with [n] citations, checked),
or a deterministic template when no LLM is configured or the LLM's answer fails the check.

Sources and when they are chosen
  live simulator state   get_city_state / get_traffic_status / get_power_zone_status / get_available_emergency_units
                         -> "now", "available", "congested", "powered", unit and traffic questions
  knowledge graph        query_knowledge_graph (SPARQL)   -> what supplies / is in / connects to what
  ontology + inference   query_ontology (OWL-RL + rules)  -> "at risk", "what kind of", safety rules
  curated repository     retrieve_emergency_guidelines (RAG) -> "how", "should", "procedure", "before"
  previous incidents     retrieve_previous_incidents (RAG over verified evaluations) -> "previous", "last time"
  online repository      search_knowledge_repository(include_online) -> only if the operator enabled it
Formal inference and safety rules come from the ontology, never from the LLM.
"""
from __future__ import annotations

import re
import time
from typing import Any, Optional

from .mcp_client import AgentMcpClient, McpCallError

INTENT_WORDS = {
    "live_state": ("now", "current", "currently", "live", "available", "free", "status", "congest", "traffic", "power", "dark",
                   "powered", "units", "ambulance", "fire engine", "fire truck", "open incident", "jam"),
    "inference": ("risk", "at risk", "danger", "endanger", "what kind", "class", "type of", "is a", "ontology", "infer", "critical"),
    "graph": ("supplies", "supplied", "depends", "connected", "connects", "which zone", "in zone", "tie line", "relation"),
    "procedure": ("how", "should", "procedure", "guideline", "rule", "before", "must", "policy", "allowed", "why", "steps"),
    "history": ("previous", "past", "last time", "history", "similar", "happened", "before now", "earlier"),
}
LLM_SYSTEM = (
    "You are the Knowledge Enhanced Agent of a smart-city emergency simulator. Answer the question using ONLY the numbered "
    "evidence. Cite every sentence with the evidence numbers in square brackets, like [1] or [2][3]. If the evidence does "
    "not answer the question, say 'The knowledge sources do not answer this.' Never invent places, units, numbers or rules. "
    "Say when evidence is synthetic project guidance or external. Plain English, at most 90 words."
)


def classify(question: str) -> dict[str, list[str]]:
    q = question.lower()
    hits: dict[str, list[str]] = {}
    for intent, words in INTENT_WORDS.items():
        found = [w for w in words if re.search(r"\b" + re.escape(w), q)]
        if found:
            hits[intent] = found
    return hits


def entities(question: str) -> dict[str, list[str]]:
    return {"incidents": re.findall(r"\bINC-\d{4}\b", question), "zones": re.findall(r"\bP-\d{2}\b", question),
            "facilities": re.findall(r"\b(?:H|F|R|PS|PO|S|T)-\d{2}\b", question), "roads": re.findall(r"\broad\s+(\d+)\b", question, re.I)}


class KEA:
    def __init__(self, mcp_hub, llm, bus, agent: str = "knowledge"):
        self.client = AgentMcpClient(mcp_hub, agent)
        self.llm, self.bus, self.agent = llm, bus, agent
        self.history: list[dict[str, Any]] = []

    # ---------- 2. source selection ----------
    def plan(self, question: str) -> list[dict[str, Any]]:
        intents, ents = classify(question), entities(question)
        steps: list[dict[str, Any]] = []

        def add(tool, args, why):
            if not any(s["tool"] == tool and s["args"] == args for s in steps):
                steps.append({"tool": tool, "args": args, "why": why})
        for inc in ents["incidents"][:2]:
            add("get_incident_details", {"incident_id": inc}, f"the question names {inc}")
        if "live_state" in intents:
            words = intents["live_state"]
            if any(w in words for w in ("power", "dark", "powered")) or ents["zones"]:
                add("get_power_zone_status", {"zone": ents["zones"][0]} if ents["zones"] else {}, "live power question")
            if any(w in words for w in ("available", "free", "units", "ambulance", "fire engine", "fire truck")):
                service = "hospital" if "ambulance" in question.lower() else "fire" if "fire" in question.lower() else None
                add("get_available_emergency_units", {"service": service} if service else {}, "live unit availability")
            if any(w in words for w in ("congest", "traffic", "jam")):
                add("get_traffic_status", {"road_id": int(ents["roads"][0])} if ents["roads"] else {"top": 5}, "live traffic question")
            if not steps:
                add("get_city_state", {}, "general live-state question")
        if "inference" in intents:
            add("query_ontology", {"question": "at_risk"} if any("risk" in w or "danger" in w for w in intents["inference"]) or "critical" in intents["inference"]
                else {"question": "classes_of", "subject": (ents["facilities"] or ["H-01"])[0]} if ents["facilities"]
                else {"question": "inferences"}, "needs formal inference over the ontology")
        if "graph" in intents:
            zone = ents["zones"][0] if ents["zones"] else None
            if zone:
                q = f"SELECT ?f ?name WHERE {{ <https://urbanmind-x.local/id/zone/{zone}> um:supplies ?f . ?f um:name ?name }}"
            else:
                q = "SELECT ?zone ?f ?name WHERE { ?zone um:supplies ?f . ?f a/rdfs:subClassOf* um:CriticalFacility ; um:name ?name }"
            add("query_knowledge_graph", {"sparql": q, "limit": 30}, "infrastructure relation in the knowledge graph")
        if "procedure" in intents or not intents:
            add("retrieve_emergency_guidelines", {"query": question[:400], "k": 3}, "procedural question -> curated guidelines (RAG)")
        if "history" in intents:
            add("retrieve_previous_incidents", {"query": question[:400], "k": 3}, "asks about previous incidents")
        return steps

    # ---------- 3 + 4. retrieval and provenance ----------
    async def retrieve(self, steps: list[dict[str, Any]], include_online: bool = False, question: str = "") -> tuple[list[dict], list[dict]]:
        calls, evidence = [], []
        if include_online:
            steps = steps + [{"tool": "search_knowledge_repository", "args": {"query": question[:400], "k": 3, "include_online": True},
                              "why": "operator allowed online sources"}]
        for st in steps:
            t0 = time.perf_counter()
            try:
                out = await self.client.call(st["tool"], st["args"])
                calls.append({**st, "ok": True, "ms": round((time.perf_counter() - t0) * 1000, 1)})
            except McpCallError as exc:
                calls.append({**st, "ok": False, "error": str(exc)[:300]})
                continue
            evidence.extend(self._evidence(st["tool"], out))
        # Provenance check: every item must name its source; external text is never presented as live fact.
        checked = []
        for e in evidence:
            if not e.get("provenance"):
                continue
            e["live_fact"] = e["provenance"] == "live-simulation"
            checked.append(e)
        for n, e in enumerate(checked, 1):
            e["n"] = n
        return calls, checked

    @staticmethod
    def _evidence(tool: str, out: dict[str, Any]) -> list[dict[str, Any]]:
        ev: list[dict[str, Any]] = []
        if tool in ("retrieve_emergency_guidelines", "search_knowledge_repository"):
            for p in out.get("passages", []):
                ev.append({"text": f"{p['title']} / {p['section']}: {p['text']}", "provenance": p["provenance"], "ref": p.get("ref"),
                           "citation": p.get("citation"), "score": p.get("score"), "tool": tool})
        elif tool == "retrieve_previous_incidents":
            for p in out.get("incidents", []):
                ev.append({"text": p["text"], "provenance": "live-simulation", "ref": p.get("ref"), "citation": p.get("citation"),
                           "score": p.get("score"), "tool": tool})
        elif tool == "query_ontology":
            for r in out.get("critical_at_risk", []) or []:
                ev.append({"text": f"Inferred: {r['name']} ({r['facility']}) is a critical facility at risk because {r['chain']}.",
                           "provenance": "ontology-inference", "ref": "OWL 2 RL + K1", "tool": tool})
            if "classes" in out:
                ev.append({"text": f"{out['subject']} belongs to the classes: {', '.join(out['classes']) or 'none'}.",
                           "provenance": "ontology-inference", "ref": "rdfs:subClassOf*", "tool": tool})
            for r in out.get("rules", []) or []:
                ev.append({"text": f"Safety rule {r['label']}: {r['comment']}", "provenance": "ontology", "ref": r["rule"], "tool": tool})
            if "dark_zones" in out:
                ev.append({"text": f"Inferred dark zones: {out['dark_zones'] or 'none'}; blocked roads: {out['blocked_roads'] or 'none'}; "
                                   f"at-risk facilities: {out['at_risk'] or 'none'}.", "provenance": "ontology-inference", "ref": out.get("engine"), "tool": tool})
            if not ev and "critical_at_risk" in out:
                ev.append({"text": "Inference found no critical facility at risk right now.", "provenance": "ontology-inference",
                           "ref": out.get("engine"), "tool": tool})
        elif tool == "query_knowledge_graph":
            rows = out.get("rows", [])
            ev.append({"text": f"Knowledge graph returned {len(rows)} row(s): " + "; ".join(", ".join(f"{k}={v}" for k, v in r.items()) for r in rows[:12]),
                       "provenance": "knowledge-graph", "ref": "SPARQL", "tool": tool})
        elif tool == "get_power_zone_status":
            for z in out.get("zones", []):
                crit = ", ".join(c["name"] for c in z.get("critical", [])) or "none"
                ev.append({"text": f"Zone {z['zone']} is {'powered' if z.get('powered') else 'WITHOUT POWER'}"
                                   + (f" (back-fed from {z['fed_from']})" if z.get("fed_from") else "") + f"; critical facilities: {crit}; on backup: {z.get('backup') or 'none'}.",
                           "provenance": "live-simulation", "ref": "telemetry", "tool": tool})
        elif tool == "get_available_emergency_units":
            ev.append({"text": f"{out['count']} unit(s) available now: " + ", ".join(f"{u['label']} {u['id']}" for u in out["available"][:10]),
                       "provenance": "live-simulation", "ref": "telemetry", "tool": tool})
        elif tool == "get_traffic_status":
            ev.append({"text": "Live traffic: " + "; ".join(f"road {r['road']} {r['vehicles']} vehicles, {r['stopped']} stopped, density "
                                                            f"{r['density_per_100m']}/100 m{' CLOSED' if r['closed'] else ''}" for r in out["roads"][:6])
                       + f". Closures: {out['closures'] or 'none'}.", "provenance": "live-simulation", "ref": f"state v{out['state_version']}", "tool": tool})
        elif tool == "get_city_state":
            ev.append({"text": f"City state v{out.get('version')}: {out.get('vehicles')} vehicles, {out.get('signals')} signals, closures "
                               f"{out.get('closures') or 'none'}, open incidents {out.get('open_incidents') or 'none'}.",
                       "provenance": "live-simulation", "ref": "telemetry", "tool": tool})
        elif tool == "get_incident_details":
            inc = out["incident"]
            ev.append({"text": f"{inc['id']}: {inc['type'].replace('_', ' ')} at {inc['location']['name']}, status {inc['status']}, agents "
                               f"{', '.join(inc.get('required_agents') or []) or 'none yet'}; actions: "
                               + (", ".join(f"{a['type']} {a['status']}" for a in out["actions"]) or "none"),
                       "provenance": "live-simulation", "ref": inc["id"], "tool": tool})
        return ev

    # ---------- 5. answer ----------
    async def answer(self, question: str, include_online: bool = False, incident_id: Optional[str] = None) -> dict[str, Any]:
        t0 = time.perf_counter()
        intents = classify(question)
        steps = self.plan(question)
        calls, evidence = await self.retrieve(steps, include_online, question)
        text, source, rejected = self._template(evidence), "template", None
        if evidence and self.llm.available:
            numbered = "\n".join(f"[{e['n']}] ({e['provenance']}) {e['text']}" for e in evidence[:10])
            try:
                out = await self.llm.complete(LLM_SYSTEM, f"Question: {question}\n\nEvidence:\n{numbered}")
            except Exception as exc:  # LLM down: keep the template
                out, rejected = None, f"LLM error: {type(exc).__name__}"
            if out:
                cited = {int(n) for n in re.findall(r"\[(\d+)\]", out)}
                valid = {e["n"] for e in evidence[:10]}
                if cited and cited <= valid:
                    text, source = out, "llm (grounded, citations checked)"
                else:
                    rejected = f"LLM answer rejected: cites {sorted(cited - valid) or 'nothing'} outside the evidence"
        result = {"question": question, "intents": intents, "plan": steps, "mcp_calls": calls, "evidence": evidence,
                  "answer": text, "answer_source": source, "llm_rejected": rejected, "ms": round((time.perf_counter() - t0) * 1000, 1),
                  "ts": time.time()}
        self.history.append(result)
        del self.history[:-20]
        await self.bus.publish("kea.answer", result, incident_id)
        return result

    @staticmethod
    def _template(evidence: list[dict[str, Any]]) -> str:
        if not evidence:
            return "The knowledge sources do not answer this (no source returned evidence)."
        parts = []
        for e in evidence[:4]:
            label = {"curated-synthetic": "project guidance", "live-simulation": "live simulation", "external": "external source",
                     "ontology-inference": "ontology inference", "ontology": "ontology", "knowledge-graph": "knowledge graph"}.get(e["provenance"], e["provenance"])
            text = e["text"] if len(e["text"]) <= 260 else e["text"][:257].rsplit(" ", 1)[0] + "..."
            parts.append(f"{text.rstrip('.')} [{e['n']}, {label}].")
        return " ".join(parts)

    # ---------- grounding an incident ----------
    async def ground_incident(self, incident: dict[str, Any]) -> dict[str, Any]:
        """Retrieve guidelines, previous incidents and ontology inferences for an incident, all through MCP."""
        kind = incident["type"].replace("_", " ")
        out: dict[str, Any] = {"calls": []}
        for key, tool, args in (("guidelines", "retrieve_emergency_guidelines", {"query": f"{kind} response procedure", "k": 2}),
                                ("previous", "retrieve_previous_incidents", {"query": f"{kind} {incident['location']['name']}", "k": 2}),
                                ("inference", "query_ontology", {"question": "at_risk"})):
            try:
                out[key] = await self.client.call(tool, args)
                out["calls"].append({"tool": tool, "ok": True})
            except McpCallError as exc:
                out[key] = None
                out["calls"].append({"tool": tool, "ok": False, "error": str(exc)[:200]})
        return out
