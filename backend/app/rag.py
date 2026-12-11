"""Retrieval-augmented generation (RAG) store for the Knowledge Enhanced Agent.

Corpus
- curated repository: markdown files in app/knowledge/docs (label `curated-synthetic`, written for this project);
- verified incidents: what the Evaluator Agent verified in the simulation (label `live-simulation`), added as they
  happen;
- optional online repository (app/online.py, label `external`), only when the operator configures it.

Pipeline: split each document into sections ("## " headings) -> embed every chunk -> index -> for a query, embed it
and return the k nearest chunks with their score and provenance.

Embeddings: fastembed (BAAI/bge-small-en-v1.5, 384-d, ONNX, runs on CPU) when the model is available; otherwise a
deterministic hashing embedding (bag of word and bigram hashes). The active embedder is always reported.
Index: FAISS (IndexFlatIP over L2-normalised vectors = cosine similarity) when faiss is installed, else numpy.
"""
from __future__ import annotations

import hashlib
import logging
import os
import re
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, Optional

import numpy as np

log = logging.getLogger("urbanmind.rag")
DOCS_DIR = Path(__file__).resolve().parent / "knowledge" / "docs"
MODEL_DIR = Path(os.getenv("RAG_MODEL_DIR", Path(__file__).resolve().parent.parent / "data" / "models"))
MODEL_NAME = "BAAI/bge-small-en-v1.5"
HASH_DIM = 512

try:
    import faiss  # type: ignore
except ImportError:  # pragma: no cover
    faiss = None


@dataclass
class Chunk:
    id: str
    source: str
    title: str
    section: str
    text: str
    provenance: str                      # curated-synthetic | live-simulation | external
    topic: str = ""
    ref: str = ""                        # file path, incident id or URL
    meta: dict[str, Any] = field(default_factory=dict)

    def cite(self) -> str:
        return f"[{self.id}] {self.title} - {self.section} ({self.provenance})"


def _tokens(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", text.lower())


class HashingEmbedder:
    name = "hashing (bag of words + bigrams, 512-d)"
    dim = HASH_DIM

    def embed(self, texts: Iterable[str]) -> np.ndarray:
        rows = []
        for t in texts:
            v = np.zeros(self.dim, dtype=np.float32)
            toks = _tokens(t)
            for tok in toks + [a + "_" + b for a, b in zip(toks, toks[1:])]:
                h = int(hashlib.md5(tok.encode()).hexdigest(), 16)
                v[h % self.dim] += 1.0 if (h >> 20) & 1 else -1.0
            rows.append(v)
        return _normalise(np.vstack(rows) if rows else np.zeros((0, self.dim), np.float32))


class FastEmbedder:
    dim = 384

    def __init__(self) -> None:
        from fastembed import TextEmbedding  # imported lazily: optional dependency
        self.model = TextEmbedding(MODEL_NAME, cache_dir=str(MODEL_DIR))
        self.name = f"fastembed {MODEL_NAME} (384-d)"

    def embed(self, texts: Iterable[str]) -> np.ndarray:
        vecs = list(self.model.embed(list(texts)))
        return _normalise(np.vstack(vecs).astype(np.float32) if vecs else np.zeros((0, self.dim), np.float32))


def _normalise(m: np.ndarray) -> np.ndarray:
    if m.size == 0:
        return m
    n = np.linalg.norm(m, axis=1, keepdims=True)
    n[n == 0] = 1.0
    return (m / n).astype(np.float32)


def load_markdown(path: Path) -> list[Chunk]:
    raw = path.read_text(encoding="utf-8")
    meta: dict[str, str] = {}
    body = raw
    if raw.startswith("---"):
        head, _, body = raw[3:].partition("---")
        for line in head.strip().splitlines():
            if ":" in line:
                k, v = line.split(":", 1)
                meta[k.strip()] = v.strip()
    title = meta.get("title", path.stem)
    chunks = []
    for k, part in enumerate(re.split(r"^## ", body, flags=re.M)):
        part = part.strip()
        if not part:
            continue
        section, _, text = part.partition("\n")
        text = " ".join(text.split())
        if not text:
            continue
        chunks.append(Chunk(id=f"{path.stem}#{k}", source=path.stem, title=title, section=section.strip(), text=text,
                            provenance=meta.get("provenance", "curated-synthetic"), topic=meta.get("topic", ""),
                            ref=f"backend/app/knowledge/docs/{path.name}"))
    return chunks


class RagStore:
    def __init__(self, embedder: str = "auto", docs_dir: Path = DOCS_DIR):
        self.wanted = embedder
        self.docs_dir = docs_dir
        self.chunks: list[Chunk] = []
        self.embedder: Any = HashingEmbedder()
        self._vecs = np.zeros((0, self.embedder.dim), np.float32)
        self._index = None
        self._lock = threading.RLock()
        self._build_lock = threading.Lock()
        self.ready = False
        self.load_error: Optional[str] = None

    # ---------- building ----------
    def build(self, force: bool = False) -> dict[str, Any]:
        """Load the curated corpus and embed it. Tries fastembed unless `embedder` is 'hashing'."""
        with self._build_lock:
            if self.ready and not force:
                return self.describe()
            return self._build()

    def _build(self) -> dict[str, Any]:
        t0 = time.perf_counter()
        emb: Any = HashingEmbedder()
        if self.wanted in ("auto", "fastembed"):
            try:
                emb = FastEmbedder()
            except Exception as exc:  # no model / no network: fall back, and say so
                self.load_error = f"{type(exc).__name__}: {exc}"[:300]
                log.warning("fastembed unavailable, using hashing embeddings: %s", self.load_error)
        chunks: list[Chunk] = []
        for p in sorted(self.docs_dir.glob("*.md")):
            chunks.extend(load_markdown(p))
        vecs = emb.embed([c.title + ". " + c.section + ". " + c.text for c in chunks])
        with self._lock:
            keep = [c for c in self.chunks if c.provenance != "curated-synthetic"]   # live incidents survive a rebuild
            self.embedder = emb
            self.chunks = chunks
            self._vecs = vecs
            self._reindex()
            self.ready = True
        if keep:
            self.add(keep)
        return {**self.describe(), "build_ms": round((time.perf_counter() - t0) * 1000, 1)}

    def _reindex(self) -> None:
        if faiss is not None and len(self._vecs):
            idx = faiss.IndexFlatIP(self._vecs.shape[1])
            idx.add(self._vecs)
            self._index = idx
        else:
            self._index = None

    def add(self, chunks: list[Chunk]) -> None:
        with self._lock:
            fresh = [c for c in chunks if all(c.id != o.id for o in self.chunks)]
            if not fresh:
                return
            v = self.embedder.embed([c.title + ". " + c.section + ". " + c.text for c in fresh])
            self.chunks.extend(fresh)
            self._vecs = np.vstack([self._vecs, v]) if len(self._vecs) else v
            if self._index is not None:
                self._index.add(v)
            else:
                self._reindex()

    # ---------- searching ----------
    def search(self, query: str, k: int = 4, provenance: Optional[Iterable[str]] = None, topic: Optional[str] = None,
               min_score: float = 0.05) -> list[dict[str, Any]]:
        if not self.ready:
            self.build()
        allowed = set(provenance) if provenance else None
        with self._lock:
            if not self.chunks:
                return []
            q = self.embedder.embed([query])
            n = len(self.chunks)
            if self._index is not None:
                scores, ids = self._index.search(q, n)
                pairs = list(zip(ids[0].tolist(), scores[0].tolist()))
            else:
                s = (self._vecs @ q[0]).tolist()
                pairs = sorted(enumerate(s), key=lambda p: -p[1])
            out = []
            for i, score in pairs:
                if i < 0:
                    continue
                c = self.chunks[i]
                if allowed and c.provenance not in allowed:
                    continue
                if topic and c.topic and c.topic != topic:
                    continue
                if score < min_score:
                    break
                out.append({"id": c.id, "title": c.title, "section": c.section, "text": c.text, "score": round(float(score), 4),
                            "provenance": c.provenance, "ref": c.ref, "topic": c.topic, "citation": c.cite(), **({"meta": c.meta} if c.meta else {})})
                if len(out) >= k:
                    break
            return out

    def describe(self) -> dict[str, Any]:
        counts: dict[str, int] = {}
        for c in self.chunks:
            counts[c.provenance] = counts.get(c.provenance, 0) + 1
        return {"ready": self.ready, "embedder": self.embedder.name, "index": "faiss.IndexFlatIP" if self._index is not None else "numpy",
                "chunks": len(self.chunks), "by_provenance": counts, "documents": sorted({c.source for c in self.chunks}),
                "fallback_reason": self.load_error}


def incident_chunk(ev: dict[str, Any]) -> Chunk:
    """A verified evaluation (from the Evaluator Agent) as a retrievable passage, labelled live-simulation."""
    notes = " ".join(ev.get("notes") or [])
    obs = ev.get("observed") or {}
    pred = ev.get("predicted") or {}
    text = (f"Incident {ev['incident_id']} ({ev.get('subject', '')}): trigger {ev['trigger']}, verdict {ev['verdict']}. "
            f"Predicted {pred}. Observed {obs}. {notes}")
    return Chunk(id=f"verified:{ev['id']}", source="verified_incidents", title=f"Verified incident {ev['incident_id']}",
                 section=f"{ev['trigger']} - {ev['verdict']}", text=" ".join(text.split()), provenance="live-simulation",
                 topic="history", ref=ev["incident_id"], meta={"verified": bool(ev.get("verified")), "evaluation": ev["id"]})
