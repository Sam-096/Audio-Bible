"""Production hardening for Postgres / Supabase.

* CHECK constraints on every table (book code format, positive chapter/verse numbers, audio status
  enum incl. the new 'stale', non-negative counters, sha256 formats) plus UNIQUE(minio_object_key)
  and an audio_assets.book_code -> books.code foreign key.
* verses.text_sha256, kept by a BEFORE INSERT OR UPDATE trigger. When a verse's text changes, the
  same trigger flips matching 'ready' audio_assets rows to 'stale' (compared against
  audio_assets.expected_text_hash, the verse hash the audio was synthesised from).
* Indexes: covering chapter-read index, partial index on ready audio, pg_trgm GIN on book names.
* Row-Level Security on every table, writes revoked from Supabase's anon/authenticated roles and
  read-only SELECT policies for the public Bible text, so the auto-generated PostgREST API
  (https://<ref>.supabase.co/rest/v1) can't be used to change or scrape internal state.

The backend connects as the table owner (``postgres``), which RLS does not restrict, so the app is
unaffected. Every Supabase-specific statement is skipped when those roles don't exist (local Docker).

Revision ID: 0003
Revises: 0002
Create Date: 2026-12-11
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLES = ("books", "chapters", "verses", "audio_assets", "alembic_version")
PUBLIC_READ = ("books", "chapters", "verses")  # Bible text is public; audio_assets/alembic stay private
BOOK_CODE = "^[1-3]?[A-Z]{2,3}$"
SHA256_HEX = "^[0-9a-f]{64}$"
HASH_SQL = "encode(sha256(convert_to({col}, 'UTF8')), 'hex')"

CHECKS: list[tuple[str, str, str]] = [
    ("books", "position_positive", "position > 0"),
    ("books", "chapter_count_positive", "chapter_count > 0"),
    ("books", "names_present", "length(trim(name_te)) > 0 AND length(trim(name_en)) > 0"),
    ("books", "code_format", f"code ~ '{BOOK_CODE}'"),
    ("chapters", "number_positive", "number > 0"),
    ("chapters", "verse_count_nonnegative", "verse_count >= 0"),
    ("verses", "number_positive", "number > 0"),
    ("verses", "text_present", "length(trim(text)) > 0"),
    ("verses", "text_sha256_format", f"text_sha256 ~ '{SHA256_HEX}'"),
    ("audio_assets", "reference_positive", "chapter > 0 AND verse > 0"),
    ("audio_assets", "attempts_nonnegative", "attempts >= 0"),
    ("audio_assets", "duration_nonnegative", "duration_ms IS NULL OR duration_ms >= 0"),
    ("audio_assets", "size_nonnegative", "size_bytes IS NULL OR size_bytes >= 0"),
    ("audio_assets", "ready_has_text_hash", "status <> 'ready' OR expected_text_hash IS NOT NULL"),
    ("audio_assets", "book_code_format", f"book_code ~ '{BOOK_CODE}'"),
    ("audio_assets", "text_hash_format", f"text_hash ~ '{SHA256_HEX}'"),
    (
        "audio_assets",
        "expected_text_hash_format",
        f"expected_text_hash IS NULL OR expected_text_hash ~ '{SHA256_HEX}'",
    ),
]

STATUSES_OLD = "'pending', 'processing', 'ready', 'failed'"
STATUSES_NEW = "'pending', 'processing', 'ready', 'failed', 'stale'"

# search_path is pinned to '' (Supabase's function linter, and no search_path hijacking): every
# object below is schema-qualified.
TRIGGER_FUNCTION = f"""
CREATE OR REPLACE FUNCTION public.verses_text_integrity() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
    NEW.text_sha256 := {HASH_SQL.format(col="NEW.text")};
    IF TG_OP = 'UPDATE' AND NEW.text_sha256 IS DISTINCT FROM OLD.text_sha256 THEN
        UPDATE public.audio_assets AS a
           SET status = 'stale', updated_at = now()
          FROM public.chapters AS c
          JOIN public.books AS b ON b.id = c.book_id
         WHERE c.id = NEW.chapter_id
           AND a.book_code = b.code
           AND a.chapter = c.number
           AND a.verse = NEW.number
           AND a.status = 'ready'
           AND a.expected_text_hash IS DISTINCT FROM NEW.text_sha256;
    END IF;
    RETURN NEW;
END
$$;
"""


def _supabase_roles_exist() -> bool:
    bind = op.get_bind()
    return bool(
        bind.execute(sa.text("SELECT count(*) = 2 FROM pg_roles WHERE rolname IN ('anon', 'authenticated')")).scalar()
    )


def _trgm_schema() -> str:
    """Install pg_trgm (Supabase keeps extensions in schema 'extensions') and return its schema."""
    bind = op.get_bind()
    schema = bind.execute(
        sa.text(
            "SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace "
            "WHERE e.extname = 'pg_trgm'"
        )
    ).scalar()
    if schema is None:
        op.execute("CREATE SCHEMA IF NOT EXISTS extensions")
        op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions")
        schema = "extensions"
    # Quote the identifier the way Postgres would; it comes from the catalog, not from input.
    return bind.execute(sa.text("SELECT quote_ident(:s)"), {"s": schema}).scalar()


def upgrade() -> None:
    # --- verses.text_sha256 ------------------------------------------------------------------
    op.add_column("verses", sa.Column("text_sha256", sa.String(length=64), nullable=True))
    op.execute(f"UPDATE verses SET text_sha256 = {HASH_SQL.format(col='text')}")
    op.alter_column("verses", "text_sha256", nullable=False)

    # --- audio_assets.expected_text_hash (+ backfill for rows that are ready today) ------------
    op.add_column("audio_assets", sa.Column("expected_text_hash", sa.String(length=64), nullable=True))
    op.execute(
        """
        UPDATE audio_assets AS a SET expected_text_hash = v.text_sha256
          FROM verses AS v
          JOIN chapters AS c ON c.id = v.chapter_id
          JOIN books AS b ON b.id = c.book_id
         WHERE a.book_code = b.code AND a.chapter = c.number AND a.verse = v.number
        """
    )
    # Ready rows whose verse no longer exists can't be verified: mark them stale.
    op.execute("UPDATE audio_assets SET status = 'stale' WHERE status = 'ready' AND expected_text_hash IS NULL")

    # --- CHECK / UNIQUE / FK ------------------------------------------------------------------
    op.drop_constraint(op.f("ck_audio_assets_status"), "audio_assets", type_="check")
    op.create_check_constraint(op.f("ck_audio_assets_status"), "audio_assets", f"status IN ({STATUSES_NEW})")
    for table, name, condition in CHECKS:
        op.create_check_constraint(op.f(f"ck_{table}_{name}"), table, condition)
    op.create_unique_constraint(op.f("uq_audio_assets_minio_object_key"), "audio_assets", ["minio_object_key"])
    op.execute("DELETE FROM audio_assets a WHERE NOT EXISTS (SELECT 1 FROM books b WHERE b.code = a.book_code)")
    op.create_foreign_key(
        "fk_audio_assets_book_code_books",
        "audio_assets",
        "books",
        ["book_code"],
        ["code"],
        onupdate="CASCADE",
        ondelete="CASCADE",
    )

    # --- trigger ------------------------------------------------------------------------------
    op.execute(TRIGGER_FUNCTION)
    op.execute(
        "CREATE TRIGGER trg_verses_text_integrity BEFORE INSERT OR UPDATE OF text, text_sha256 ON public.verses "
        "FOR EACH ROW EXECUTE FUNCTION public.verses_text_integrity()"
    )

    # --- indexes ------------------------------------------------------------------------------
    # Chapter reads: WHERE chapter_id = ? ORDER BY number. The verse text is deliberately NOT in
    # INCLUDE: btree leaf tuples are capped at ~2.7 kB and long Telugu verses (3 bytes per code
    # point) can exceed that, which would make INSERTs of those verses fail outright. The text is
    # fetched from the heap (one chapter = one or two pages), which is effectively free.
    op.create_index(op.f("ix_verses_chapter_read"), "verses", ["chapter_id", "number"], postgresql_include=["text_sha256"])
    op.drop_index(op.f("ix_verses_chapter_id"), table_name="verses")  # left prefix of the index above
    op.create_index(
        "ix_audio_assets_ready",
        "audio_assets",
        ["book_code", "chapter", "voice_id", "verse"],
        postgresql_where=sa.text("status = 'ready'"),
        postgresql_include=["minio_object_key", "duration_ms"],
    )
    trgm = _trgm_schema()
    op.execute(f"CREATE INDEX ix_books_name_en_trgm ON public.books USING gin (name_en {trgm}.gin_trgm_ops)")
    op.execute(f"CREATE INDEX ix_books_name_te_trgm ON public.books USING gin (name_te {trgm}.gin_trgm_ops)")

    # --- Row-Level Security -------------------------------------------------------------------
    for table in TABLES:
        op.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY")
    if _supabase_roles_exist():
        tables = ", ".join(f"public.{t}" for t in TABLES)
        op.execute(f"REVOKE ALL ON {tables} FROM anon, authenticated")
        op.execute("REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated")
        op.execute("REVOKE ALL ON FUNCTION public.verses_text_integrity() FROM PUBLIC, anon, authenticated")
        # Tables created later by this owner don't silently become writable through PostgREST.
        op.execute(
            "ALTER DEFAULT PRIVILEGES IN SCHEMA public "
            "REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLES FROM anon, authenticated"
        )
        for table in PUBLIC_READ:
            op.execute(f"GRANT SELECT ON public.{table} TO anon, authenticated")
            op.execute(
                f"CREATE POLICY {table}_public_read ON public.{table} "
                "AS PERMISSIVE FOR SELECT TO anon, authenticated USING (true)"
            )


def downgrade() -> None:
    supabase = _supabase_roles_exist()
    if supabase:
        for table in PUBLIC_READ:
            op.execute(f"DROP POLICY IF EXISTS {table}_public_read ON public.{table}")
        op.execute(
            "ALTER DEFAULT PRIVILEGES IN SCHEMA public "
            "GRANT INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLES TO anon, authenticated"
        )
        tables = ", ".join(f"public.{t}" for t in TABLES)
        op.execute(f"GRANT ALL ON {tables} TO anon, authenticated")
    for table in TABLES:
        op.execute(f"ALTER TABLE public.{table} DISABLE ROW LEVEL SECURITY")

    op.execute("DROP INDEX IF EXISTS public.ix_books_name_te_trgm")
    op.execute("DROP INDEX IF EXISTS public.ix_books_name_en_trgm")
    op.drop_index(op.f("ix_audio_assets_ready"), table_name="audio_assets")
    op.create_index(op.f("ix_verses_chapter_id"), "verses", ["chapter_id"])
    op.drop_index(op.f("ix_verses_chapter_read"), table_name="verses")

    op.execute("DROP TRIGGER IF EXISTS trg_verses_text_integrity ON public.verses")
    op.execute("DROP FUNCTION IF EXISTS public.verses_text_integrity()")

    op.drop_constraint(op.f("fk_audio_assets_book_code_books"), "audio_assets", type_="foreignkey")
    op.drop_constraint(op.f("uq_audio_assets_minio_object_key"), "audio_assets", type_="unique")
    for table, name, _ in reversed(CHECKS):
        op.drop_constraint(op.f(f"ck_{table}_{name}"), table, type_="check")
    op.execute("UPDATE audio_assets SET status = 'pending' WHERE status = 'stale'")
    op.drop_constraint(op.f("ck_audio_assets_status"), "audio_assets", type_="check")
    op.create_check_constraint(op.f("ck_audio_assets_status"), "audio_assets", f"status IN ({STATUSES_OLD})")

    op.drop_column("audio_assets", "expected_text_hash")
    op.drop_column("verses", "text_sha256")
