"""Voice navigation: short spoken request -> Sarvam STT -> Bible reference -> stored audio.

The spoken request only costs one STT call; the verse audio itself is never synthesised here.
It comes from the pre-generated MP3s in object storage (see scripts/pregenerate_sarvam_tts.py).
"""

from functools import lru_cache
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile
from pydantic import BaseModel

from app.api.deps import AppSettings, AudioSvc, DbSession
from app.api.routes.audio import _to_out
from app.core.errors import AppError, BadRequestError
from app.schemas.audio import ChapterAudioOut
from app.services import bible_service
from app.services.reference_parser import BookInfo, ReferenceNotFound, ReferenceParser
from app.services.sarvam_stt import SpeechToText, get_speech_to_text

router = APIRouter(prefix="/voice", tags=["voice"])


class ReferenceOut(BaseModel):
    book_code: str
    book_name_te: str
    book_name_en: str
    chapter: int
    verse: int | None
    matched: str


class VoiceNavigateOut(BaseModel):
    transcript: str
    language_code: str | None
    reference: ReferenceOut
    # False when the chapter's Telugu text isn't loaded on the server yet.
    available: bool
    # Verse to start playback from (the requested verse, else the chapter's first verse).
    start_verse: int | None
    # Per-verse status + presigned URLs of the stored MP3s (same shape as GET /audio/{book}/{ch}).
    audio: ChapterAudioOut | None


class ReferenceNotRecognized(AppError):
    status_code = 422
    code = "reference_not_recognized"


class UploadTooLarge(AppError):
    status_code = 413
    code = "upload_too_large"


@lru_cache(maxsize=4)
def _parser(books: tuple[BookInfo, ...]) -> ReferenceParser:
    return ReferenceParser(list(books))


def parser_for(db) -> ReferenceParser:
    books = tuple(BookInfo(b.code, b.name_te, b.name_en, b.chapter_count) for b, _ in bible_service.list_books(db))
    return _parser(books)


def _current(value: str | None) -> tuple[str, int] | None:
    """ "MRK.1" -> ("MRK", 1); anything malformed is ignored (the request still works without it)."""
    if not value:
        return None
    code, _, chapter = value.strip().upper().replace(":", ".").partition(".")
    return (code, int(chapter)) if chapter.isdigit() and 0 < int(chapter) <= 200 else None


@router.post("/navigate", response_model=VoiceNavigateOut)
def navigate(
    request: Request,
    db: DbSession,
    settings: AppSettings,
    audio_svc: AudioSvc,
    stt: Annotated[SpeechToText, Depends(get_speech_to_text)],
    file: Annotated[UploadFile, File(description="Short voice recording (WebM/Opus, MP4/AAC, WAV, MP3...)")],
    voice: Annotated[str | None, Form(description="Voice id for playback; defaults to the server default")] = None,
    current: Annotated[
        str | None,
        Form(description='Chapter on screen, e.g. "MRK.1", for "next chapter" or "verse 5"', max_length=12),
    ] = None,
) -> VoiceNavigateOut:
    """Say e.g. "యోహాను మూడవ అధ్యాయం పదహారవ వచనం" or "Psalm 23"; get the reference and its audio."""
    # Sync handler (runs in the threadpool): STT and DB calls below are blocking.
    audio = file.file.read(settings.voice_upload_max_bytes + 1)
    if len(audio) > settings.voice_upload_max_bytes:
        raise UploadTooLarge(f"Recording too large (max {settings.voice_upload_max_bytes // 1024} KB, ~30 s)")
    if not audio:
        raise BadRequestError("Empty recording", code="empty_upload")

    result = stt.transcribe(audio, file.filename or "request.webm", file.content_type or "application/octet-stream")
    if not result.transcript:
        raise ReferenceNotRecognized("Didn't catch that. Please say a book and chapter, e.g. “కీర్తనలు 23”.")

    try:
        ref = parser_for(db).parse(result.transcript, current=_current(current))
    except ReferenceNotFound as exc:
        raise ReferenceNotRecognized(
            f"Heard “{result.transcript}”, but couldn't find a Bible reference ({exc})."
        ) from exc

    book = bible_service.get_book(db, ref.book_code)
    reference = ReferenceOut(
        book_code=book.code,
        book_name_te=book.name_te,
        book_name_en=book.name_en,
        chapter=ref.chapter,
        verse=ref.verse,
        matched=ref.matched,
    )

    _, loaded = next((pair for pair in bible_service.list_books(db) if pair[0].code == book.code), (book, []))
    if ref.chapter not in loaded:
        return VoiceNavigateOut(
            transcript=result.transcript,
            language_code=result.language_code,
            reference=reference,
            available=False,
            start_verse=None,
            audio=None,
        )

    voice_id = voice or settings.tts_default_voice
    chapter, verses = audio_svc.chapter_audio(book.code, ref.chapter, voice_id)
    numbers = [v.number for v in chapter.verses]
    if ref.verse is not None and ref.verse not in numbers:
        raise ReferenceNotRecognized(
            f"Heard “{result.transcript}”: {book.name_en} {ref.chapter} has {len(numbers)} verses, not {ref.verse}."
        )
    return VoiceNavigateOut(
        transcript=result.transcript,
        language_code=result.language_code,
        reference=reference,
        available=True,
        start_verse=ref.verse or (numbers[0] if numbers else None),
        audio=_to_out(audio_svc, request, book.code, ref.chapter, voice_id, verses, expected_verses=len(numbers)),
    )
