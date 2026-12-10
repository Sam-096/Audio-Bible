from fastapi import APIRouter, Path, Query

from app.api.deps import AppSettings, AudioSvc
from app.models import AudioStatus
from app.schemas.audio import ChapterAudioOut, VerseAudioOut, VoiceOut
from app.services.voices import available_voices

router = APIRouter(tags=["audio"])

BookCode = Path(pattern=r"^[1-3]?[A-Za-z]{2,3}$", examples=["PSA"])


@router.get("/voices", response_model=list[VoiceOut])
def list_voices(settings: AppSettings) -> list[VoiceOut]:
    return [
        VoiceOut(
            voice_id=v.voice_id,
            name=v.name,
            language=v.language,
            description=v.description,
            is_default=v.voice_id == settings.tts_default_voice,
        )
        for v in available_voices(settings)
    ]


def _to_out(svc: AudioSvc, book_code: str, chapter: int, voice_id: str, results) -> ChapterAudioOut:
    return ChapterAudioOut(
        book_code=book_code.upper(),
        chapter=chapter,
        voice_id=voice_id,
        complete=bool(results) and all(r.status == AudioStatus.READY for r in results),
        url_expires_in=svc.settings.presigned_url_ttl_seconds,
        verses=[
            VerseAudioOut(
                verse=r.verse,
                status=r.status,
                url=r.url,
                duration_ms=r.duration_ms,
                cache_key=f"{r.object_key}#{r.text_hash[:16]}",
            )
            for r in results
        ],
    )


@router.get("/audio/{book_code}/{chapter}", response_model=ChapterAudioOut)
def chapter_audio(
    svc: AudioSvc,
    book_code: str = BookCode,
    chapter: int = Path(ge=1, le=150),
    voice: str | None = Query(default=None, description="Voice id; defaults to the server default"),
    generate: bool = Query(default=True, description="Queue synthesis for missing or stale verses"),
    retry_failed: bool = Query(default=False),
) -> ChapterAudioOut:
    """Playlist for a whole chapter. Poll until ``complete`` is true; ready verses carry presigned URLs."""
    voice_id = voice or svc.settings.tts_default_voice
    _, results = svc.chapter_audio(book_code, chapter, voice_id, generate=generate, retry_failed=retry_failed)
    return _to_out(svc, book_code, chapter, voice_id, results)


@router.get("/audio/{book_code}/{chapter}/{verse}", response_model=ChapterAudioOut)
def verse_audio(
    svc: AudioSvc,
    book_code: str = BookCode,
    chapter: int = Path(ge=1, le=150),
    verse: int = Path(ge=1, le=176),
    voice: str | None = Query(default=None),
    generate: bool = Query(default=True),
) -> ChapterAudioOut:
    """Same shape as the chapter endpoint, restricted to one verse."""
    voice_id = voice or svc.settings.tts_default_voice
    _, results = svc.chapter_audio(book_code, chapter, voice_id, verse=verse, generate=generate)
    return _to_out(svc, book_code, chapter, voice_id, results)
