"""Read-side queries for Bible text."""

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.core.errors import NotFoundError
from app.models import Book, Chapter


def list_books(db: Session) -> list[tuple[Book, list[int]]]:
    """All books in canonical order, each with the chapter numbers that have text loaded."""
    books = db.scalars(select(Book).order_by(Book.position)).all()
    loaded: dict[int, list[int]] = {}
    for book_id, number in db.execute(
        select(Chapter.book_id, Chapter.number).where(Chapter.verse_count > 0).order_by(Chapter.number)
    ):
        loaded.setdefault(book_id, []).append(number)
    return [(b, loaded.get(b.id, [])) for b in books]


def get_book(db: Session, code: str) -> Book:
    book = db.scalar(select(Book).where(Book.code == code.upper()))
    if book is None:
        raise NotFoundError(f"Book {code!r} not found")
    return book


def get_chapter(db: Session, code: str, number: int) -> Chapter:
    chapter = db.scalar(
        select(Chapter)
        .join(Book)
        .where(Book.code == code.upper(), Chapter.number == number)
        .options(selectinload(Chapter.verses), selectinload(Chapter.book))
    )
    if chapter is None or not chapter.verses:
        raise NotFoundError(f"Chapter {code.upper()} {number} has not been loaded yet")
    return chapter
