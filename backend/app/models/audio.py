"""Generated audio for a single verse in a single voice."""

from enum import StrEnum

from sqlalchemy import CheckConstraint, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin


class AudioStatus(StrEnum):
    PENDING = "pending"
    PROCESSING = "processing"
    READY = "ready"
    FAILED = "failed"


_STATUS_VALUES = ", ".join(f"'{s.value}'" for s in AudioStatus)


class AudioAsset(TimestampMixin, Base):
    __tablename__ = "audio_assets"
    __table_args__ = (
        UniqueConstraint("book_code", "chapter", "verse", "voice_id"),
        Index("ix_audio_assets_chapter_lookup", "book_code", "chapter", "voice_id"),
        Index("ix_audio_assets_status_updated", "status", "updated_at"),
        CheckConstraint(f"status IN ({_STATUS_VALUES})", name="status"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    book_code: Mapped[str] = mapped_column(String(8))
    chapter: Mapped[int] = mapped_column(Integer)
    verse: Mapped[int] = mapped_column(Integer)
    voice_id: Mapped[str] = mapped_column(String(64))
    # sha256 of (engine revision, voice, normalized text) — a mismatch means the audio is stale.
    text_hash: Mapped[str] = mapped_column(String(64))
    minio_object_key: Mapped[str] = mapped_column(String(512))
    duration_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    size_bytes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    status: Mapped[str] = mapped_column(String(16), default=AudioStatus.PENDING.value)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
