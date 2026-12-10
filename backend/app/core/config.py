"""Application settings, loaded from environment variables (and an optional .env file)."""

from functools import lru_cache

from pydantic import AliasChoices, Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

SARVAM_VOICE_ID = "sarvam-te"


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
    # Serverless (Vercel sets VERCEL=1 automatically): no connection pool kept between invocations,
    # and no server-side prepared statements, so transaction poolers (Supabase :6543, Neon -pooler,
    # PgBouncer) work. Can be forced either way with SERVERLESS=true/false.
    serverless: bool = Field(default=False, validation_alias=AliasChoices("serverless", "vercel"))

    # --- Redis (job queue) -----------------------------------------------
    # Blank = no queue (e.g. on Vercel): on-demand synthesis is then off and the API serves only
    # audio made by the batch pre-generator. Any redis:// or rediss:// URL (e.g. Upstash) works.
    redis_url: str | None = "redis://localhost:6379/0"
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
    # Blank = automatic: "sarvam-te" when SARVAM_API_KEY is set, else "te-espeak".
    tts_default_voice: str = ""
    tts_announce_reference: bool = False
    # When true, GET /audio queues synthesis for verses that have no stored audio yet (each verse is
    # still synthesised only once). Set false to serve ONLY audio produced by the batch
    # pre-generator (scripts/pregenerate_sarvam_tts.py), so listeners never trigger paid API calls.
    tts_on_demand: bool = True
    # Optional self-hosted neural TTS (OpenAI-compatible /v1/audio/speech server).
    tts_http_url: str | None = None
    tts_http_model: str = "svara-tts"
    tts_http_voice: str = "te_female"
    tts_http_api_key: str | None = None
    tts_http_timeout_seconds: float = 120.0
    # Sarvam AI (hosted). Setting SARVAM_API_KEY enables the "sarvam-te" voice (Bulbul TTS) and
    # voice navigation (Saaras speech-to-text).
    sarvam_api_key: str | None = None
    sarvam_api_url: str = "https://api.sarvam.ai/text-to-speech"
    # SARVAM_MODEL / SARVAM_SPEAKER are accepted as older spellings.
    sarvam_tts_model: str = Field(
        default="bulbul:v3", validation_alias=AliasChoices("sarvam_tts_model", "sarvam_model")
    )
    # Must belong to the model (bulbul:v3: e.g. kavitha, anand, priya, rahul...). Blank = API default.
    sarvam_tts_speaker: str = Field(
        default="kavitha", validation_alias=AliasChoices("sarvam_tts_speaker", "sarvam_speaker")
    )
    sarvam_pace: float = 0.95  # 0.5-2.0; slightly slow suits scripture
    sarvam_sample_rate: int = 24000
    sarvam_temperature: float | None = None  # 0.01-1.0; None = API default
    sarvam_timeout_seconds: float = 60.0
    # Speech-to-text for voice navigation ("యోహాను మూడవ అధ్యాయం పదహారవ వచనం").
    sarvam_stt_url: str = "https://api.sarvam.ai/speech-to-text"
    sarvam_stt_model: str = "saaras:v4"
    sarvam_stt_language: str = "te-IN"  # "unknown" = auto-detect (Telugu or English requests)
    sarvam_stt_timeout_seconds: float = 30.0
    voice_upload_max_bytes: int = 5 * 1024 * 1024
    espeak_speed_wpm: int = 140

    # --- Worker ------------------------------------------------------------
    worker_max_attempts: int = 3
    worker_stale_after_seconds: int = 600
    worker_sweep_interval_seconds: int = 60

    @field_validator(
        "sarvam_api_key", "sarvam_temperature", "tts_http_url", "tts_http_api_key", "redis_url", mode="before"
    )
    @classmethod
    def _blank_is_none(cls, value: object) -> object:
        # docker compose passes unset variables as "", which should mean "not configured".
        return None if isinstance(value, str) and not value.strip() else value

    @field_validator("database_url", mode="before")
    @classmethod
    def _psycopg_driver(cls, value: object) -> object:
        # Hosted Postgres (Supabase, Neon, Vercel Postgres) hands out postgres:// URLs; SQLAlchemy
        # would pick psycopg2, which isn't installed. Use psycopg 3.
        if isinstance(value, str):
            value = value.strip()
            for prefix in ("postgres://", "postgresql://"):
                if value.startswith(prefix):
                    return "postgresql+psycopg://" + value[len(prefix) :]
        return value

    @model_validator(mode="after")
    def _pick_default_voice(self) -> "Settings":
        if not self.tts_default_voice.strip():
            self.tts_default_voice = SARVAM_VOICE_ID if self.sarvam_api_key else "te-espeak"
        if self.redis_url is None:
            self.tts_on_demand = False  # nothing would ever consume the jobs
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
