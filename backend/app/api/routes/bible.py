from fastapi import APIRouter, Path, Response

from app.api.deps import DbSession
from app.schemas.bible import BookOut, ChapterOut, VerseOut
from app.services import bible_service

router = APIRouter(prefix="/books", tags=["bible"])

BookCode = Path(pattern=r"^[1-3]?[A-Za-z]{2,3}$", examples=["PSA", "JHN"])
# Bible text changes rarely; let clients and proxies cache it.
_CACHE = "public, max-age=3600"


@router.get("", response_model=list[BookOut])
def list_books(db: DbSession, response: Response) -> list[BookOut]:
    response.headers["Cache-Control"] = _CACHE
    return [
        BookOut(
            code=book.code,
            position=book.position,
            testament=book.testament,
            name_te=book.name_te,
            name_en=book.name_en,
            chapter_count=book.chapter_count,
            available_chapters=chapters,
        )
        for book, chapters in bible_service.list_books(db)
    ]


@router.get("/{book_code}/chapters/{chapter}", response_model=ChapterOut)
def get_chapter(
    db: DbSession,
    response: Response,
    book_code: str = BookCode,
    chapter: int = Path(ge=1, le=150),
) -> ChapterOut:
    ch = bible_service.get_chapter(db, book_code, chapter)
    response.headers["Cache-Control"] = _CACHE
    return ChapterOut(
        book_code=ch.book.code,
        book_name_te=ch.book.name_te,
        number=ch.number,
        verse_count=len(ch.verses),
        previous=ch.number - 1 if ch.number > 1 else None,
        next=ch.number + 1 if ch.number < ch.book.chapter_count else None,
        verses=[VerseOut.model_validate(v) for v in ch.verses],
    )
