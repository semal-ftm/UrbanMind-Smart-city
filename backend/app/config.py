"""Settings loaded from backend/.env. Secrets stay on the server; nothing here is sent to the browser."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class Settings:
    llm_provider: str = "none"
    groq_api_key: str = ""
    groq_model: str = "llama-3.3-70b-versatile"
    llm_timeout: float = 12.0
    host: str = "127.0.0.1"
    port: int = 8000
    allowed_origins: tuple[str, ...] = field(default=("http://127.0.0.1:8080", "http://localhost:8080"))
    database_path: Path = BACKEND_DIR / "data" / "urbanmind.db"
    planner_mode: str = "rcca"   # Phase D: "rcca" tests plans in the shadow simulator first; "off" = adaptive plan untested
    # Phase E
    rag_embedder: str = "auto"          # auto | fastembed | hashing
    knowledge_repo_url: str = ""        # optional online markdown repository (see app/online.py)
    online_sources: tuple[str, ...] = ()  # e.g. ("wikipedia",); empty = no online lookups
    swarm_mode: str = "on"              # on | off: decentralised signal controllers
    mcp_http: bool = True               # mount the MCP server at /mcp for external MCP clients (localhost)

    @property
    def llm_configured(self) -> bool:
        return self.llm_provider == "groq" and bool(self.groq_api_key)


def load_settings() -> Settings:
    load_dotenv(BACKEND_DIR / ".env", override=False)
    db = Path(os.getenv("DATABASE_PATH", "data/urbanmind.db"))
    if not db.is_absolute():
        db = BACKEND_DIR / db
    origins = tuple(o.strip() for o in os.getenv("ALLOWED_ORIGINS", "http://127.0.0.1:8080,http://localhost:8080").split(",") if o.strip())
    return Settings(
        llm_provider=os.getenv("LLM_PROVIDER", "none").strip().lower(),
        groq_api_key=os.getenv("GROQ_API_KEY", "").strip(),
        groq_model=os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile").strip(),
        llm_timeout=float(os.getenv("LLM_TIMEOUT_SECONDS", "12")),
        host=os.getenv("BACKEND_HOST", "127.0.0.1"),
        port=int(os.getenv("BACKEND_PORT", "8000")),
        allowed_origins=origins,
        database_path=db,
        planner_mode=os.getenv("PLANNER_MODE", "rcca").strip().lower(),
        rag_embedder=os.getenv("RAG_EMBEDDER", "auto").strip().lower(),
        knowledge_repo_url=os.getenv("KNOWLEDGE_REPO_URL", "").strip(),
        online_sources=tuple(x.strip().lower() for x in os.getenv("ONLINE_SOURCES", "").split(",") if x.strip()),
        swarm_mode=os.getenv("SWARM_MODE", "on").strip().lower(),
        mcp_http=os.getenv("MCP_HTTP", "on").strip().lower() in ("on", "1", "true", "yes"),
    )
