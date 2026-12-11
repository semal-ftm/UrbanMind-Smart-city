"""One shared language-model client for the whole backend.

It is used only to phrase short explanations from facts the agents already computed. It never chooses
actions and has no access to the simulator. Without a configured key every explanation is a deterministic
template, and the monitor labels which one was used.
"""
from __future__ import annotations

import json
import logging
from typing import Any, Optional

from .config import Settings

log = logging.getLogger("urbanmind.llm")

SYSTEM_PROMPT = (
    "You write two-sentence operational summaries for a smart-city incident monitor. "
    "Use only the facts in the JSON you are given. Do not invent units, times, outcomes or actions. "
    "If specialist agents are unavailable, say so plainly. Plain English, no lists, under 60 words."
)


class LLMProvider:
    def __init__(self, settings: Settings):
        self.provider = settings.llm_provider
        self.model = settings.groq_model
        self._client = None
        if settings.llm_configured:
            from groq import AsyncGroq  # imported lazily so the backend runs without the key

            self._client = AsyncGroq(api_key=settings.groq_api_key, timeout=settings.llm_timeout, max_retries=1)

    @property
    def available(self) -> bool:
        return self._client is not None

    def describe(self) -> dict[str, Any]:
        return {"provider": self.provider if self.available else "none", "model": self.model if self.available else None,
                "available": self.available}

    async def explain(self, facts: dict[str, Any]) -> Optional[str]:
        if not self._client:
            return None
        response = await self._client.chat.completions.create(
            model=self.model,
            temperature=0.2,
            max_tokens=160,
            messages=[{"role": "system", "content": SYSTEM_PROMPT},
                      {"role": "user", "content": json.dumps(facts, default=str)}],
        )
        text = (response.choices[0].message.content or "").strip()
        return text or None

    async def complete(self, system: str, user: str, max_tokens: int = 260) -> Optional[str]:
        """Free-form completion with a caller-supplied system prompt (used by the KEA for grounded answers)."""
        if not self._client:
            return None
        response = await self._client.chat.completions.create(
            model=self.model, temperature=0.1, max_tokens=max_tokens,
            messages=[{"role": "system", "content": system}, {"role": "user", "content": user}],
        )
        text = (response.choices[0].message.content or "").strip()
        return text or None
