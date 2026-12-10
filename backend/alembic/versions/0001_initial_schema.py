"""Initial schema: books, chapters, verses, audio_assets.

Revision ID: 0001
Revises:
Create Date: 2026-12-10
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _timestamps() -> list[sa.Column]:
    return [
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    ]


def upgrade() -> None:
    op.create_table(
        "books",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("code", sa.String(length=8), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("testament", sa.String(length=2), nullable=False),
        sa.Column("name_te", sa.String(length=128), nullable=False),
        sa.Column("name_en", sa.String(length=128), nullable=False),
        sa.Column("chapter_count", sa.Integer(), nullable=False),
        *_timestamps(),
        sa.CheckConstraint("testament IN ('OT', 'NT')", name=op.f("ck_books_testament")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_books")),
        sa.UniqueConstraint("position", name=op.f("uq_books_position")),
    )
    op.create_index(op.f("ix_books_code"), "books", ["code"], unique=True)

    op.create_table(
        "chapters",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("book_id", sa.Integer(), nullable=False),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("verse_count", sa.Integer(), nullable=False),
        *_timestamps(),
        sa.ForeignKeyConstraint(
            ["book_id"], ["books.id"], name=op.f("fk_chapters_book_id_books"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_chapters")),
        sa.UniqueConstraint("book_id", "number", name=op.f("uq_chapters_book_id_number")),
    )
    op.create_index(op.f("ix_chapters_book_id"), "chapters", ["book_id"], unique=False)

    op.create_table(
        "verses",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("chapter_id", sa.Integer(), nullable=False),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        *_timestamps(),
        sa.ForeignKeyConstraint(
            ["chapter_id"], ["chapters.id"], name=op.f("fk_verses_chapter_id_chapters"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_verses")),
        sa.UniqueConstraint("chapter_id", "number", name=op.f("uq_verses_chapter_id_number")),
    )
    op.create_index(op.f("ix_verses_chapter_id"), "verses", ["chapter_id"], unique=False)

    op.create_table(
        "audio_assets",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("book_code", sa.String(length=8), nullable=False),
        sa.Column("chapter", sa.Integer(), nullable=False),
        sa.Column("verse", sa.Integer(), nullable=False),
        sa.Column("voice_id", sa.String(length=64), nullable=False),
        sa.Column("text_hash", sa.String(length=64), nullable=False),
        sa.Column("minio_object_key", sa.String(length=512), nullable=False),
        sa.Column("duration_ms", sa.Integer(), nullable=True),
        sa.Column("size_bytes", sa.Integer(), nullable=True),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("error", sa.Text(), nullable=True),
        *_timestamps(),
        sa.CheckConstraint(
            "status IN ('pending', 'processing', 'ready', 'failed')", name=op.f("ck_audio_assets_status")
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_audio_assets")),
        sa.UniqueConstraint(
            "book_code", "chapter", "verse", "voice_id",
            name=op.f("uq_audio_assets_book_code_chapter_verse_voice_id"),
        ),  # fmt: skip
    )
    op.create_index("ix_audio_assets_chapter_lookup", "audio_assets", ["book_code", "chapter", "voice_id"])
    op.create_index("ix_audio_assets_status_updated", "audio_assets", ["status", "updated_at"])


def downgrade() -> None:
    op.drop_index("ix_audio_assets_status_updated", table_name="audio_assets")
    op.drop_index("ix_audio_assets_chapter_lookup", table_name="audio_assets")
    op.drop_table("audio_assets")
    op.drop_index(op.f("ix_verses_chapter_id"), table_name="verses")
    op.drop_table("verses")
    op.drop_index(op.f("ix_chapters_book_id"), table_name="chapters")
    op.drop_table("chapters")
    op.drop_index(op.f("ix_books_code"), table_name="books")
    op.drop_table("books")
