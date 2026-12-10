"""Generated audio for a single verse in a single voice."""

from enum import StrEnum

from sqlalchemy import CheckConstraint, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin
from app.models.bible import BOOK_CODE_SQL, SHA256_HEX_SQL, pg_only


class AudioStatus(StrEnum):
    PENDING = "pending"
    PROCESSING = "processing"
    READY = "ready"
    FAILED = "failed"
    # Set by the database when the verse text changes under a ready asset; regenerate before serving.
    STALE = "stale"


_STATUS_VALUES = ", ".join(f"'{s.value}'" for s in AudioStatus)


class AudioAsset(TimestampMixin, Base):
    __tablename__ = "audio_assets"
    __table_args__ = (
        UniqueConstraint("book_code", "chapter", "verse", "voice_id"),
        UniqueConstraint("minio_object_key"),
        Index("ix_audio_assets_chapter_lookup", "book_code", "chapter", "voice_id"),
        Index("ix_audio_assets_status_updated", "status", "updated_at"),
        Index(
            "ix_audio_assets_ready",
            "book_code",
            "chapter",
            "voice_id",
            "verse",
            postgresql_where="status = 'ready'",
            postgresql_include=["minio_object_key", "duration_ms"],
        ),
        CheckConstraint(f"status IN ({_STATUS_VALUES})", name="status"),
        CheckConstraint("chapter > 0 AND verse > 0", name="reference_positive"),
        CheckConstraint("attempts >= 0", name="attempts_nonnegative"),
        CheckConstraint("duration_ms IS NULL OR duration_ms >= 0", name="duration_nonnegative"),
        CheckConstraint("size_bytes IS NULL OR size_bytes >= 0", name="size_nonnegative"),
        CheckConstraint("status <> 'ready' OR expected_text_hash IS NOT NULL", name="ready_has_text_hash"),
        pg_only(CheckConstraint(f"book_code ~ '{BOOK_CODE_SQL}'", name="book_code_format")),
        pg_only(CheckConstraint(f"text_hash ~ '{SHA256_HEX_SQL}'", name="text_hash_format")),
        pg_only(
            CheckConstraint(
                f"expected_text_hash IS NULL OR expected_text_hash ~ '{SHA256_HEX_SQL}'",
                name="expected_text_hash_format",
            )
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    book_code: Mapped[str] = mapped_column(String(8), ForeignKey("books.code", onupdate="CASCADE", ondelete="CASCADE"))
    chapter: Mapped[int] = mapped_column(Integer)
    verse: Mapped[int] = mapped_column(Integer)
    voice_id: Mapped[str] = mapped_column(String(64))
    # sha256 of (engine revision, voice, normalized text) — a mismatch means the audio is stale.
    text_hash: Mapped[str] = mapped_column(String(64))
    # verses.text_sha256 the audio was synthesised from. The verses trigger compares it with the
    # new text hash and flips ready rows to 'stale' when the text changes.
    expected_text_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    minio_object_key: Mapped[str] = mapped_column(String(512))
    duration_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    size_bytes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    status: Mapped[str] = mapped_column(String(16), default=AudioStatus.PENDING.value)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
