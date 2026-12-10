"""Guards for the Vercel serverless deployment (backend/vercel.json, pyproject.toml)."""

import json
import re
import tomllib
from pathlib import Path

import pytest
from sqlalchemy.pool import NullPool

from app.api.deps import get_job_queue
from app.core.config import Settings, get_settings
from app.core.database import engine_options
from app.services.job_queue import DisabledJobQueue, RedisJobQueue

ROOT = Path(__file__).resolve().parents[1]


def _names(reqs: list[str]) -> list[str]:
    return [re.split(r"[\[<>=~!]", r, maxsplit=1)[0].strip().lower() for r in reqs]


def test_pyproject_dependencies_match_requirements() -> None:
    pyproject = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    reqs = [
        line.strip()
        for line in (ROOT / "requirements.txt").read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.startswith("#")
    ]
    assert pyproject["project"]["dependencies"] == reqs
    assert pyproject["tool"]["vercel"]["entrypoint"] == "app.main:app"
    assert "pytest" not in _names(reqs)  # dev tools stay out of the function bundle


def test_vercel_json_points_at_the_app_and_excludes_bloat() -> None:
    config = json.loads((ROOT / "vercel.json").read_text(encoding="utf-8"))
    (entry, fn), *_ = config["functions"].items()
    assert (ROOT / entry).is_file()
    for pattern in ("tests/**", "scripts/**", ".venv/**"):
        assert pattern in fn["excludeFiles"]
    assert fn["maxDuration"] <= 300


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("postgres://u:p@db.example.com:5432/x", "postgresql+psycopg://u:p@db.example.com:5432/x"),
        ("postgresql://u:p@h/x?sslmode=require", "postgresql+psycopg://u:p@h/x?sslmode=require"),
        ("postgresql+psycopg://u:p@h/x", "postgresql+psycopg://u:p@h/x"),
        ("sqlite+pysqlite:///:memory:", "sqlite+pysqlite:///:memory:"),
    ],
)
def test_database_url_uses_psycopg3(raw: str, expected: str) -> None:
    assert Settings(database_url=raw).database_url == expected


def test_serverless_engine_has_no_pool_and_no_prepared_statements(monkeypatch) -> None:
    monkeypatch.setenv("VERCEL", "1")  # set by Vercel on every deployment
    settings = Settings(database_url="postgres://u:p@pooler.example.com:6543/postgres")
    assert settings.serverless is True
    opts = engine_options(settings)
    assert opts["poolclass"] is NullPool
    assert opts["connect_args"]["prepare_threshold"] is None
    assert "pool_size" in engine_options(Settings(database_url="postgresql://u:p@h/x", serverless=False))


def test_without_redis_on_demand_synthesis_is_off() -> None:
    settings = Settings(redis_url="", tts_on_demand=True)
    assert settings.redis_url is None and settings.tts_on_demand is False
    assert Settings().tts_on_demand is True


def test_job_queue_factory(monkeypatch) -> None:
    monkeypatch.setenv("REDIS_URL", "")
    get_settings.cache_clear()
    try:
        assert isinstance(get_job_queue(), DisabledJobQueue)
        monkeypatch.setenv("REDIS_URL", "rediss://default:x@example.upstash.io:6379")
        get_settings.cache_clear()
        assert isinstance(get_job_queue(), RedisJobQueue)
    finally:
        get_settings.cache_clear()


def test_readiness_without_redis_and_health_aliases(client) -> None:
    client.app.dependency_overrides[get_job_queue] = DisabledJobQueue
    body = client.get("/health/ready").json()
    assert body == {"status": "ok", "checks": {"database": "ok", "storage": "ok", "redis": "disabled"}}
    assert client.get("/health").json() == {"status": "ok"}
    assert client.get("/").json()["health"] == "/health/ready"


def test_audio_without_queue_serves_only_stored_audio(client, session_factory) -> None:
    client.app.dependency_overrides[get_job_queue] = DisabledJobQueue
    settings = Settings(redis_url="")
    client.app.dependency_overrides[get_settings] = lambda: settings
    resp = client.get("/api/v1/audio/PSA/23")
    assert resp.status_code == 200
    with session_factory() as db:
        from app.models import AudioAsset

        assert db.query(AudioAsset).count() == 0  # nothing marked pending that no worker would pick up
