# ruff: noqa: E501  (SQL fixtures read better on one line)
"""Migration 0003 against a real Postgres: trigger, constraints, RLS and grants.

Skipped unless TEST_POSTGRES_URL points at a server where the user may CREATE DATABASE (and, to
exercise the Supabase branch, CREATE ROLE). It works in a throwaway database it creates and drops:

    docker compose run --rm -T --no-deps -v <repo>/backend:/app -e TEST_POSTGRES_URL=postgresql+psycopg://speaklord:...@postgres:5432/postgres migrate sh -c "pip install -q pytest && pytest -q tests/test_postgres_schema.py"
"""

import hashlib
import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest
from sqlalchemy import create_engine, make_url, text
from sqlalchemy.exc import DBAPIError, IntegrityError

ADMIN_URL = os.environ.get("TEST_POSTGRES_URL")
pytestmark = pytest.mark.skipif(not ADMIN_URL, reason="TEST_POSTGRES_URL not set")
BACKEND = Path(__file__).resolve().parents[1]


def _alembic(url: str, *args: str) -> None:
    env = {**os.environ, "DATABASE_URL": url}
    subprocess.run([sys.executable, "-m", "alembic", *args], cwd=BACKEND, env=env, check=True)


@pytest.fixture(scope="module")
def db_url():
    name = f"speaklord_schema_{uuid.uuid4().hex[:8]}"
    admin = create_engine(ADMIN_URL, isolation_level="AUTOCOMMIT")
    with admin.connect() as c:
        for role in ("anon", "authenticated"):  # Supabase's API roles, so the RLS branch runs
            c.execute(
                text(f"DO $$ BEGIN CREATE ROLE {role} NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$")
            )
        c.execute(text(f'CREATE DATABASE "{name}"'))
    url = make_url(ADMIN_URL).set(database=name).render_as_string(hide_password=False)
    try:
        _alembic(url, "upgrade", "head")
        yield url
    finally:
        with admin.connect() as c:
            c.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))
        admin.dispose()


@pytest.fixture
def conn(db_url):
    engine = create_engine(db_url)
    with engine.connect() as c:
        tx = c.begin()
        c.execute(
            text(
                "INSERT INTO books (code, position, testament, name_te, name_en, chapter_count) VALUES ('PSA', 19, 'OT', 'కీర్తనలు', 'Psalms', 150)"
            )
        )
        c.execute(
            text("INSERT INTO chapters (book_id, number, verse_count) SELECT id, 23, 1 FROM books WHERE code = 'PSA'")
        )
        c.execute(text("INSERT INTO verses (chapter_id, number, text) SELECT id, 1, 'యెహోవా నా కాపరి' FROM chapters"))
        yield c
        tx.rollback()
    engine.dispose()


def _sha(s: str) -> str:
    return hashlib.sha256(s.encode()).hexdigest()


def _ready_asset(c, verse_hash: str) -> None:
    c.execute(
        text(
            "INSERT INTO audio_assets (book_code, chapter, verse, voice_id, text_hash, expected_text_hash, "
            "minio_object_key, status, attempts) VALUES ('PSA', 23, 1, 'sarvam-te', :h, :e, 'k/PSA/23/1.mp3', 'ready', 0)"
        ),
        {"h": "a" * 64, "e": verse_hash},
    )


def test_trigger_computes_hash_and_marks_audio_stale(conn) -> None:
    assert conn.execute(text("SELECT text_sha256 FROM verses")).scalar() == _sha("యెహోవా నా కాపరి")
    _ready_asset(conn, _sha("యెహోవా నా కాపరి"))

    # A client can't forge the hash; it is recomputed from the text.
    conn.execute(text("UPDATE verses SET text_sha256 = :x"), {"x": "b" * 64})
    assert conn.execute(text("SELECT text_sha256 FROM verses")).scalar() == _sha("యెహోవా నా కాపరి")
    assert conn.execute(text("SELECT status FROM audio_assets")).scalar() == "ready"

    conn.execute(text("UPDATE verses SET text = 'క్రొత్త పాఠము'"))
    assert conn.execute(text("SELECT text_sha256 FROM verses")).scalar() == _sha("క్రొత్త పాఠము")
    assert conn.execute(text("SELECT status FROM audio_assets")).scalar() == "stale"


@pytest.mark.parametrize(
    "sql",
    [
        "UPDATE verses SET number = 0",
        "UPDATE verses SET text = '   '",
        "UPDATE chapters SET number = -1",
        "UPDATE books SET code = 'psa''; DROP TABLE books;--'",
        "INSERT INTO audio_assets (book_code, chapter, verse, voice_id, text_hash, minio_object_key, status, attempts) VALUES ('PSA', 23, 1, 'v', 'zz', 'k', 'ready', 0)",
        "INSERT INTO audio_assets (book_code, chapter, verse, voice_id, text_hash, minio_object_key, status, attempts) VALUES ('PSA', 23, 1, 'v', repeat('a', 64), 'k', 'bogus', 0)",
        "INSERT INTO audio_assets (book_code, chapter, verse, voice_id, text_hash, minio_object_key, status, attempts) VALUES ('GEN', 1, 1, 'v', repeat('a', 64), 'k', 'pending', 0)",
    ],
)
def test_constraints_reject_bad_rows(conn, sql) -> None:
    with pytest.raises((IntegrityError, DBAPIError)), conn.begin_nested():
        conn.execute(text(sql))


def test_rls_and_grants_lock_down_the_public_api(conn) -> None:
    rls = dict(
        conn.execute(
            text(
                "SELECT relname, relrowsecurity FROM pg_class WHERE relname IN ('books','chapters','verses','audio_assets','alembic_version')"
            )
        ).all()
    )
    assert rls and all(rls.values()), rls
    conn.execute(text("SET LOCAL ROLE anon"))
    assert conn.execute(text("SELECT count(*) FROM verses")).scalar() == 1  # public text is readable
    for sql in (
        "SELECT 1 FROM audio_assets",
        "UPDATE verses SET text = 'x'",
        "DELETE FROM books",
        "INSERT INTO books (code) VALUES ('X')",
    ):
        with pytest.raises(DBAPIError, match="permission denied"), conn.begin_nested():
            conn.execute(text(sql))


def test_covering_and_partial_indexes_exist(conn) -> None:
    defs = dict(conn.execute(text("SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'")).all())
    assert "INCLUDE (text_sha256)" in defs["ix_verses_chapter_read"]
    assert "WHERE ((status)::text = 'ready'::text)" in defs["ix_audio_assets_ready"]
    assert "gin_trgm_ops" in defs["ix_books_name_te_trgm"]


def test_downgrade_and_upgrade_round_trip(db_url) -> None:
    _alembic(db_url, "downgrade", "0002")
    _alembic(db_url, "upgrade", "head")
