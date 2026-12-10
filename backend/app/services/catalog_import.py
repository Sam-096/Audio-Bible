"""Idempotent import of book metadata and verse text (used by the seed script and tests)."""

from collections.abc import Iterable, Mapping
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Book, Chapter, Verse


@dataclass
class ImportStats:
    books: int = 0
    chapters: int = 0
    verses_inserted: int = 0
    verses_updated: int = 0


def upsert_books(db: Session, books: Iterable[Mapping], stats: ImportStats | None = None) -> ImportStats:
    stats = stats or ImportStats()
    by_code = {b.code: b for b in db.scalars(select(Book))}
    for row in books:
        book = by_code.get(row["code"])
        if book is None:
            book = Book(code=row["code"])
            db.add(book)
            by_code[book.code] = book
        book.position = row["position"]
        book.testament = row["testament"]
        book.name_te = row["name_te"]
        book.name_en = row["name_en"]
        book.chapter_count = row["chapters"]
        stats.books += 1
    db.flush()
    return stats


def upsert_verses(
    db: Session,
    book_code: str,
    chapter_number: int,
    verses: Mapping[int, str],
    stats: ImportStats | None = None,
) -> ImportStats:
    """Insert or update verses of one chapter. Existing verses not in ``verses`` are left alone."""
    stats = stats or ImportStats()
    book = db.scalar(select(Book).where(Book.code == book_code))
    if book is None:
        raise ValueError(f"Unknown book {book_code}; import book metadata first")
    if not 1 <= chapter_number <= book.chapter_count:
        raise ValueError(f"{book_code} has no chapter {chapter_number}")

    chapter = db.scalar(select(Chapter).where(Chapter.book_id == book.id, Chapter.number == chapter_number))
    if chapter is None:
        chapter = Chapter(book_id=book.id, number=chapter_number, verse_count=0)
        db.add(chapter)
        db.flush()

    current = {v.number: v for v in db.scalars(select(Verse).where(Verse.chapter_id == chapter.id))}
    for number, text in sorted(verses.items()):
        text = " ".join(text.split())
        verse = current.get(number)
        if verse is None:
            verse = Verse(chapter_id=chapter.id, number=number, text=text)
            db.add(verse)
            current[number] = verse
            stats.verses_inserted += 1
        elif verse.text != text:
            verse.text = text  # audio for this verse becomes stale via text_hash
            stats.verses_updated += 1
    chapter.verse_count = len(current)
    stats.chapters += 1
    db.flush()
    return stats
