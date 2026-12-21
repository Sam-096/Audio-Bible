"""Application settings, loaded from environment variables (and an optional .env file)."""

import re
from functools import lru_cache
from urllib.parse import parse_qsl, urlencode

from pydantic import AliasChoices, Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

SARVAM_VOICE_ID = "sarvam-te"

# Query parameters some providers add for their own clients (Supabase's integration adds "supa",
# Prisma-style URLs add "pgbouncer"...). libpq rejects unknown ones, so they're dropped.
_NON_LIBPQ_PARAMS = frozenset(
    {"supa", "pgbouncer", "connection_limit", "pool_timeout", "schema", "statement_cache_size"}
)
_SUPABASE_POOLER_REGION = re.compile(r"@aws-\d+-([a-z]+-[a-z]+-\d+)\.pooler\.supabase\.com")


def _strip_non_libpq_params(url: str) -> str:
    base, sep, query = url.partition("?")
    if not sep:
        return url
    kept = [(k, v) for k, v in parse_qsl(query, keep_blank_values=True) if k.lower() not in _NON_LIBPQ_PARAMS]
    return base + ("?" + urlencode(kept) if kept else "")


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
    # DATABASE_URL, else POSTGRES_URL (what Vercel's Supabase/Neon integrations inject: the pooled URL).
    database_url: str = Field(
        default="postgresql+psycopg://speaklord:speaklord@localhost:5432/speaklord",
        validation_alias=AliasChoices("database_url", "postgres_url"),
    )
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

    # --- S3 / MinIO / Supabase Storage ---------------------------------------
    # Supabase (e.g. via Vercel's integration): when SUPABASE_URL is set and S3_ENDPOINT_URL isn't,
    # the endpoint is {SUPABASE_URL}/storage/v1/s3. The S3 access keys are never injected: create
    # them in Supabase (Storage > Settings > S3 access keys) and set S3_ACCESS_KEY / S3_SECRET_KEY.
    supabase_url: str | None = Field(
        default=None, validation_alias=AliasChoices("supabase_url", "next_public_supabase_url")
    )
    s3_endpoint_url: str = "http://localhost:9000"
    # Endpoint the *phone* can reach. Presigned URLs are signed for this host,
    # so it must be the address clients use (e.g. http://192.168.1.20:9000).
    s3_public_endpoint_url: str | None = None
    s3_access_key: str = "minioadmin"
    s3_secret_key: str = "minioadmin"
    s3_bucket: str = "bible-audio-source"
    # Unset: taken from a Supabase pooler host (aws-0-<region>.pooler.supabase.com), else us-east-1.
    s3_region: str | None = None
    presigned_url_ttl_seconds: int = Field(default=900, ge=60, le=7 * 24 * 3600)
    # Serve verse audio through this API (GET /audio/files/...) instead of handing phones presigned
    # storage URLs. Some ISPs block or hijack *.supabase.co, so in production listeners must only
    # ever need to reach the API's own domain; responses are immutable and cached by the CDN.
    # Unset: on when running serverless (Vercel), off for local MinIO setups.
    audio_proxy: bool | None = None
    # Absolute origin for proxied audio URLs (e.g. https://audio-bible-backend.vercel.app).
    # Unset: derived from the request (X-Forwarded-Proto / Host).
    public_base_url: str | None = None
    # Human-read chapter recordings, stored as telugu-bible/{BOOK}/{ch}/chapter_{recorded_voice}.mp3.
    # Where one exists it is offered as the chapter's recording ahead of synthesized audio.
    # Blank disables the lookup.
    recorded_voice: str | None = "pushpa"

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
    # Read like a person reads scripture: real pauses at commas, semicolons and full stops.
    sarvam_phrase_pauses: bool = True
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
        "sarvam_api_key",
        "sarvam_temperature",
        "tts_http_url",
        "tts_http_api_key",
        "redis_url",
        "supabase_url",
        "s3_region",
        mode="before",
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
            value = _strip_non_libpq_params(value.strip())
            for prefix in ("postgres://", "postgresql://"):
                if value.startswith(prefix):
                    return "postgresql+psycopg://" + value[len(prefix) :]
        return value

    @model_validator(mode="after")
    def _pick_default_voice(self) -> "Settings":
        if not self.tts_default_voice.strip():
            self.tts_default_voice = SARVAM_VOICE_ID if self.sarvam_api_key else "te-espeak"
        if self.serverless and "redis_url" not in self.model_fields_set:
            self.redis_url = None  # the localhost default never exists on Vercel; set REDIS_URL to opt in
        if self.redis_url is None:
            self.tts_on_demand = False  # nothing would ever consume the jobs
        if self.supabase_url and "s3_endpoint_url" not in self.model_fields_set:
            self.s3_endpoint_url = self.supabase_url.rstrip("/") + "/storage/v1/s3"
            if "s3_public_endpoint_url" not in self.model_fields_set:
                self.s3_public_endpoint_url = self.s3_endpoint_url
        if self.audio_proxy is None:
            self.audio_proxy = self.serverless
        if not self.s3_region:
            match = _SUPABASE_POOLER_REGION.search(self.database_url)
            self.s3_region = match.group(1) if match else "us-east-1"
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
