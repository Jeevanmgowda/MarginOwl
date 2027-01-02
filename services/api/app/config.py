import re
from functools import lru_cache
from pathlib import Path
from typing import Literal, Self
from urllib.parse import urlsplit

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[3]


class Settings(BaseSettings):
    # The prefix keeps the app from inheriting unrelated keys (for example ANTHROPIC_API_KEY) from the shell.
    model_config = SettingsConfigDict(
        env_prefix="MARGINOWL_", env_file=REPO_ROOT / ".env", env_ignore_empty=True, extra="ignore"
    )

    env: Literal["development", "staging", "production"] = "development"
    database_url: str = "postgresql+psycopg://postgres:postgres@127.0.0.1:5432/marginowl"
    redis_url: str = "redis://127.0.0.1:6379/0"

    auth_mode: Literal["dev", "supabase"] = "dev"
    dev_auth_secret: str = ""
    supabase_url: str = ""
    supabase_anon_key: str = ""
    supabase_service_role_key: str = ""
    supabase_jwt_secret: str = ""  # only for projects still on legacy HS256 signing

    # Comma-separated. The default is the id that apps/extension gets from the key in its manifest.
    extension_ids: str = "emgoekdchmpipdhhbhfdcjggokjfbocl"

    storage_backend: Literal["local", "supabase"] = "local"
    storage_dir: Path = Path.home() / ".marginowl" / "files"
    storage_bucket: str = "resources"

    ai_provider: Literal["none", "anthropic", "openai", "demo"] = "none"
    ai_api_key: str = ""
    ai_base_url: str = ""
    ai_model: str = ""
    ai_effort: str = ""
    ai_max_output_tokens: int = 8000
    embedding_api_key: str = ""
    embedding_base_url: str = "https://api.openai.com/v1"
    embedding_model: str = ""

    # Where passages close in meaning are looked up. "shadow" answers from PostgreSQL and only compares with Qdrant.
    vector_backend: Literal["pgvector", "shadow", "qdrant"] = "pgvector"
    qdrant_url: str = ""
    qdrant_api_key: str = ""
    qdrant_prefix: str = "marginowl"  # its own for each database that shares a Qdrant server

    tesseract_cmd: str = ""  # found by itself when it is installed. "off" turns text recognition off

    max_upload_bytes: int = 25 * 1024 * 1024
    max_storage_bytes: int = 500 * 1024 * 1024
    max_pages: int = 1500
    daily_ai_responses: int = 30
    daily_ai_cards: int = 100
    daily_ai_quizzes: int = 5
    daily_ocr_pages: int = 30
    concurrent_documents: int = 2  # read at the same time for one student
    monthly_token_ceiling: int = 5_000_000  # an admin can set another one while the app runs
    # What the provider charges for a million tokens, for the estimate on the admin page. Without them it shows none.
    ai_input_price: float = 0
    ai_output_price: float = 0
    # Comma-separated ids of the accounts that may open /admin. Ids, because an email address can be unconfirmed.
    admin_ids: str = ""
    # shortcut: counted in each API process, move the counts to Redis when there are several
    requests_per_minute: int = 600  # for each student
    sign_ins_per_minute: int = 100  # for each address, and a proxy that hides addresses makes that everybody
    worker_memory_mb: int = 0  # the most that reading one document may use, on Linux only. 0 means no limit
    # shortcut: uncalibrated cosine cut-off, tune it once the evaluation set in docs/TESTING.md exists
    min_vector_similarity: float = 0.35

    @property
    def admins(self) -> set[str]:
        return {i.strip().lower() for i in self.admin_ids.split(",") if i.strip()}

    @model_validator(mode="after")
    def check(self) -> Self:
        if self.env != "development":
            if self.auth_mode == "dev":
                raise ValueError("Development sign-in is only allowed when MARGINOWL_ENV=development")
            if self.ai_provider == "demo":
                raise ValueError("The demo AI provider is only allowed when MARGINOWL_ENV=development")
        if self.auth_mode == "dev" and len(self.dev_auth_secret) < 32:
            raise ValueError("MARGINOWL_DEV_AUTH_SECRET must be at least 32 characters")
        if self.auth_mode == "supabase" and not (self.supabase_url and self.supabase_anon_key):
            raise ValueError("Supabase auth needs MARGINOWL_SUPABASE_URL and MARGINOWL_SUPABASE_ANON_KEY")
        if self.storage_backend == "supabase" and not (self.supabase_url and self.supabase_service_role_key):
            raise ValueError("Supabase storage needs its URL and MARGINOWL_SUPABASE_SERVICE_ROLE_KEY")
        if self.ai_provider in ("anthropic", "openai") and not self.ai_api_key:
            raise ValueError("MARGINOWL_AI_API_KEY is required for the selected AI provider")
        if self.ai_provider == "openai" and not self.ai_model:
            raise ValueError("MARGINOWL_AI_MODEL is required for OpenAI-compatible providers")
        if self.qdrant_url:
            url = urlsplit(self.qdrant_url)
            if url.scheme != "https" and (url.scheme, url.hostname) not in (
                ("http", "127.0.0.1"),
                ("http", "localhost"),
                ("http", "::1"),
            ):
                raise ValueError("MARGINOWL_QDRANT_URL must use https, except on this computer")
            if not re.fullmatch(r"[a-z0-9_]{1,40}", self.qdrant_prefix):
                raise ValueError("MARGINOWL_QDRANT_PREFIX can only have small letters, digits and _")
        elif self.vector_backend != "pgvector":
            raise ValueError("MARGINOWL_QDRANT_URL is required for this vector backend")
        if self.vector_backend != "pgvector" and not self.embedding_model:
            raise ValueError("MARGINOWL_EMBEDDING_MODEL is required for this vector backend")
        if self.concurrent_documents < 1:
            raise ValueError("MARGINOWL_CONCURRENT_DOCUMENTS must be at least 1")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
