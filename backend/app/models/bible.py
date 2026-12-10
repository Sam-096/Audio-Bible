"""Bible text: books -> chapters -> verses."""

import hashlib

from sqlalchemy import CheckConstraint, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship, validates

from app.models.base import Base, TimestampMixin

# USFM-style book code: PSA, JHN, 1SA ... (the same rule the API path parameter enforces).
BOOK_CODE_SQL = "^[1-3]?[A-Z]{2,3}$"
SHA256_HEX_SQL = "^[0-9a-f]{64}$"


def verse_text_sha256(text: str) -> str:
    """Hex sha256 of the UTF-8 verse text; byte-identical to the Postgres trigger's
    ``encode(sha256(convert_to(text, 'UTF8')), 'hex')``."""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def pg_only(constraint: CheckConstraint) -> CheckConstraint:
    """Regex CHECKs use Postgres' ``~``; skip them when the test suite builds tables on SQLite."""
    return constraint.ddl_if(dialect="postgresql")


class Book(TimestampMixin, Base):
    __tablename__ = "books"
    __table_args__ = (
        CheckConstraint("testament IN ('OT', 'NT')", name="testament"),
        CheckConstraint("position > 0", name="position_positive"),
        CheckConstraint("chapter_count > 0", name="chapter_count_positive"),
        CheckConstraint("length(trim(name_te)) > 0 AND length(trim(name_en)) > 0", name="names_present"),
        pg_only(CheckConstraint(f"code ~ '{BOOK_CODE_SQL}'", name="code_format")),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    code: Mapped[str] = mapped_column(String(8), unique=True, index=True)  # USFM code, e.g. PSA
    position: Mapped[int] = mapped_column(Integer, unique=True)  # canonical order 1..66
    testament: Mapped[str] = mapped_column(String(2))
    name_te: Mapped[str] = mapped_column(String(128))
    name_en: Mapped[str] = mapped_column(String(128))
    chapter_count: Mapped[int] = mapped_column(Integer)  # canonical count (may exceed loaded chapters)

    chapters: Mapped[list["Chapter"]] = relationship(
        back_populates="book", cascade="all, delete-orphan", order_by="Chapter.number"
    )


class Chapter(TimestampMixin, Base):
    __tablename__ = "chapters"
    __table_args__ = (
        UniqueConstraint("book_id", "number"),
        CheckConstraint("number > 0", name="number_positive"),
        CheckConstraint("verse_count >= 0", name="verse_count_nonnegative"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    book_id: Mapped[int] = mapped_column(ForeignKey("books.id", ondelete="CASCADE"), index=True)
    number: Mapped[int] = mapped_column(Integer)
    verse_count: Mapped[int] = mapped_column(Integer, default=0)

    book: Mapped[Book] = relationship(back_populates="chapters")
    verses: Mapped[list["Verse"]] = relationship(
        back_populates="chapter", cascade="all, delete-orphan", order_by="Verse.number"
    )


class Verse(TimestampMixin, Base):
    __tablename__ = "verses"
    __table_args__ = (
        UniqueConstraint("chapter_id", "number"),
        CheckConstraint("number > 0", name="number_positive"),
        CheckConstraint("length(trim(text)) > 0", name="text_present"),
        pg_only(CheckConstraint(f"text_sha256 ~ '{SHA256_HEX_SQL}'", name="text_sha256_format")),
        # Chapter reads (WHERE chapter_id = ? ORDER BY number) are answered from the index; the
        # verse text itself stays in the heap (see migration 0003 for why it isn't INCLUDEd).
        Index("ix_verses_chapter_read", "chapter_id", "number", postgresql_include=["text_sha256"]),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    chapter_id: Mapped[int] = mapped_column(ForeignKey("chapters.id", ondelete="CASCADE"))
    number: Mapped[int] = mapped_column(Integer)
    text: Mapped[str] = mapped_column(Text)
    # Edition the text came from, e.g. "prototype-bolls" or a future "bsi-te-ov". Lets an import be
    # counted, replaced or purged as a unit (scripts/import_bolls_telugu.py --purge-edition).
    source: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    # sha256 of ``text``. On Postgres a BEFORE INSERT/UPDATE trigger owns this column (so raw SQL
    # edits can't skip it); the ORM sets the same value so SQLite tests and fresh objects agree.
    text_sha256: Mapped[str] = mapped_column(String(64))

    @validates("text")
    def _hash_text(self, _key: str, value: str) -> str:
        self.text_sha256 = verse_text_sha256(value)
        return value

    chapter: Mapped[Chapter] = relationship(back_populates="verses")
