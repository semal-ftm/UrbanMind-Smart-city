"""Optional online knowledge sources for the KEA. Off unless the operator configures them in backend/.env.

- KNOWLEDGE_REPO_URL: base URL of a markdown repository laid out like app/knowledge/docs, with an `index.json`
  listing file names (for example the raw URL of the docs folder of your own GitHub fork). Files are fetched,
  split and embedded like the local corpus, labelled `external` with their URL.
- ONLINE_SOURCES=wikipedia: allow short encyclopaedia summaries from the Wikipedia REST API for background terms.

Nothing is fetched when these are empty. Fetched text is always labelled `external` with its URL and fetch time;
the agents never treat it as a live fact about the simulated city. Failures are reported, never hidden.
"""
from __future__ import annotations

import time
from typing import Any, Optional
from urllib.parse import quote

import httpx

from .rag import Chunk

USER_AGENT = "UrbanMind-X-student-project/1.0 (educational; contact via repository)"


class OnlineRepository:
    def __init__(self, repo_url: str = "", sources: tuple[str, ...] = (), timeout: float = 6.0):
        self.repo_url = repo_url.rstrip("/")
        self.sources = tuple(s for s in sources if s)
        self.timeout = timeout
        self.last_error: Optional[str] = None
        self.fetched: list[dict[str, Any]] = []

    @property
    def enabled(self) -> bool:
        return bool(self.repo_url or self.sources)

    def describe(self) -> dict[str, Any]:
        return {"enabled": self.enabled, "repo_url": self.repo_url or None, "sources": list(self.sources),
                "last_error": self.last_error, "fetched": self.fetched[-10:]}

    async def fetch_repository(self) -> list[Chunk]:
        """Fetch index.json and every listed markdown file from the configured repository."""
        if not self.repo_url:
            return []
        out: list[Chunk] = []
        try:
            async with httpx.AsyncClient(timeout=self.timeout, headers={"User-Agent": USER_AGENT}) as client:
                idx = await client.get(f"{self.repo_url}/index.json")
                idx.raise_for_status()
                names = [n for n in idx.json() if isinstance(n, str) and n.endswith(".md")][:40]
                for n in names:
                    url = f"{self.repo_url}/{quote(n)}"
                    r = await client.get(url)
                    r.raise_for_status()
                    out.extend(self._chunks(n, r.text, url))
                    self.fetched.append({"url": url, "ts": time.time()})
        except Exception as exc:
            self.last_error = f"{type(exc).__name__}: {exc}"[:300]
        return out

    async def lookup(self, term: str) -> list[dict[str, Any]]:
        """Background definition of a term from Wikipedia's REST summary endpoint (only if enabled)."""
        if "wikipedia" not in self.sources or not term.strip():
            return []
        url = f"https://en.wikipedia.org/api/rest_v1/page/summary/{quote(term.strip().replace(' ', '_'))}"
        try:
            async with httpx.AsyncClient(timeout=self.timeout, headers={"User-Agent": USER_AGENT}) as client:
                r = await client.get(url)
                if r.status_code == 404:
                    return []
                r.raise_for_status()
                data = r.json()
        except Exception as exc:
            self.last_error = f"{type(exc).__name__}: {exc}"[:300]
            return []
        self.fetched.append({"url": url, "ts": time.time()})
        text = data.get("extract") or ""
        page = (data.get("content_urls") or {}).get("desktop", {}).get("page") or url
        return [{"id": f"wikipedia:{data.get('title', term)}", "title": data.get("title", term), "section": "summary",
                 "text": text, "score": None, "provenance": "external", "ref": page, "topic": "background",
                 "citation": f"[wikipedia:{data.get('title', term)}] {page} (external, fetched {time.strftime('%Y-%m-%d %H:%M')})"}] if text else []

    @staticmethod
    def _chunks(name: str, text: str, url: str) -> list[Chunk]:
        import re
        out = []
        for k, part in enumerate(re.split(r"^## ", text, flags=re.M)):
            part = part.strip()
            if not part or part.startswith("---"):
                continue
            section, _, body = part.partition("\n")
            body = " ".join(body.split())
            if body:
                out.append(Chunk(id=f"external:{name}#{k}", source=name, title=name, section=section.strip(), text=body,
                                 provenance="external", topic="", ref=url))
        return out
