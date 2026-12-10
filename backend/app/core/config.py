"""Application settings, loaded from environment variables (and an optional .env file)."""

from functools import lru_cache

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # --- App -------------------------------------------------------------
    app_name: str = "Speak Lord API"
    environment: str = "development"
    log_level: str = "INFO"
    api_v1_prefix: str = "/api/v1"
    # JSON list in env, e.g. CORS_ORIGINS='["https://example.org"]'
    cors_origins: list[str] = Field(default_factory=lambda: ["*"])

    # --- PostgreSQL ------------------------------------------------------
    database_url: str = "postgresql+psycopg://speaklord:speaklord@localhost:5432/speaklord"
    database_pool_size: int = 5
    database_max_overflow: int = 10

    # --- Redis (job queue) -----------------------------------------------
    redis_url: str = "redis://localhost:6379/0"
    tts_queue_name: str = "speaklord:tts:jobs"

    # --- S3 / MinIO --------------------------------------------------------
    s3_endpoint_url: str = "http://localhost:9000"
    # Endpoint the *phone* can reach. Presigned URLs are signed for this host,
    # so it must be the address clients use (e.g. http://192.168.1.20:9000).
    s3_public_endpoint_url: str | None = None
    s3_access_key: str = "minioadmin"
    s3_secret_key: str = "minioadmin"
    s3_bucket: str = "speak-lord-audio"
    s3_region: str = "us-east-1"
    presigned_url_ttl_seconds: int = Field(default=900, ge=60, le=7 * 24 * 3600)

    # --- TTS ---------------------------------------------------------------
    tts_default_voice: str = "te-espeak"
    tts_announce_reference: bool = False
    # Optional self-hosted neural TTS (OpenAI-compatible /v1/audio/speech server).
    tts_http_url: str | None = None
    tts_http_model: str = "svara-tts"
    tts_http_voice: str = "te_female"
    tts_http_api_key: str | None = None
    tts_http_timeout_seconds: float = 120.0
    espeak_speed_wpm: int = 140

    # --- Worker ------------------------------------------------------------
    worker_max_attempts: int = 3
    worker_stale_after_seconds: int = 600
    worker_sweep_interval_seconds: int = 60


@lru_cache
def get_settings() -> Settings:
    return Settings()
