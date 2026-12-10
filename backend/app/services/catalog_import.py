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
    verses_unchanged: int = 0
    verses_kept: int = 0  # differed, but tagged with an edition and keep_tagged was set
    skipped: int = 0  # verses outside the book's canonical chapters, or empty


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
    *,
    source: str | None = None,
    keep_tagged: bool = False,
) -> ImportStats:
    """Insert or update verses of one chapter. Existing verses not in ``verses`` are left alone."""
    return upsert_book_text(
        db, book_code, {chapter_number: verses}, stats, source=source, strict=True, keep_tagged=keep_tagged
    )


def upsert_book_text(
    db: Session,
    book_code: str,
    chapters: Mapping[int, Mapping[int, str]],
    stats: ImportStats | None = None,
    *,
    source: str | None = None,
    strict: bool = False,
    keep_tagged: bool = False,
) -> ImportStats:
    """Upsert many chapters of one book in a few queries (one batch per book for bulk imports).

    Verses are matched on (chapter, number): new ones are inserted, changed text is updated (its
    audio then becomes stale through text_hash), identical text is left untouched, so re-running an
    import is a no-op. ``source`` tags each written verse with its edition; None leaves tags alone.
    Chapters outside the book's canonical range raise when ``strict``, else are counted as skipped.
    ``keep_tagged`` never overwrites a verse that carries an edition tag (used by the sample seed,
    which runs on every stack start and must not revert imported text).
    """
    stats = stats or ImportStats()
    book = db.scalar(select(Book).where(Book.code == book_code))
    if book is None:
        raise ValueError(f"Unknown book {book_code}; import book metadata first")

    wanted: dict[int, Mapping[int, str]] = {}
    for number, verses in chapters.items():
        if 1 <= number <= book.chapter_count:
            wanted[number] = verses
        elif strict:
            raise ValueError(f"{book_code} has no chapter {number}")
        else:
            stats.skipped += len(verses)
    if not wanted:
        return stats

    by_number = {
        c.number: c for c in db.scalars(select(Chapter).where(Chapter.book_id == book.id, Chapter.number.in_(wanted)))
    }
    for number in wanted:
        if number not in by_number:
            by_number[number] = Chapter(book_id=book.id, number=number, verse_count=0)
            db.add(by_number[number])
    db.flush()

    by_id = {c.id: c for c in by_number.values()}
    current: dict[int, dict[int, Verse]] = {c.id: {} for c in by_number.values()}
    for verse in db.scalars(select(Verse).where(Verse.chapter_id.in_(by_id))):
        current[verse.chapter_id][verse.number] = verse

    for number, verses in sorted(wanted.items()):
        chapter = by_number[number]
        existing = current[chapter.id]
        for verse_number, raw in sorted(verses.items()):
            text = " ".join(raw.split())
            if verse_number < 1 or not text:
                stats.skipped += 1
                continue
            verse = existing.get(verse_number)
            if verse is None:
                existing[verse_number] = Verse(chapter_id=chapter.id, number=verse_number, text=text, source=source)
                db.add(existing[verse_number])
                stats.verses_inserted += 1
            elif keep_tagged and verse.source is not None and verse.source != source:
                stats.verses_kept += 1
            elif verse.text != text or (source is not None and verse.source != source):
                verse.text = text
                if source is not None:
                    verse.source = source
                stats.verses_updated += 1
            else:
                stats.verses_unchanged += 1
        chapter.verse_count = len(existing)
        stats.chapters += 1
    db.flush()
    return stats
