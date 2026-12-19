import re

from fastapi import APIRouter, Header, Path, Query, Request, Response

from app.api.deps import AppSettings, AudioSvc, Storage
from app.core.errors import NotFoundError
from app.models import AudioStatus
from app.schemas.audio import ChapterAudioOut, VerseAudioOut, VoiceOut
from app.services.storage import KEY_PREFIX, build_object_key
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


_FILE_RE = re.compile(r"^(?P<verse>[1-9][0-9]{0,2})_(?P<voice>[a-z0-9][a-z0-9_-]{0,62})\.mp3$")
_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")
# The URL carries the content hash (?v=), so a given URL always maps to the same bytes.
_IMMUTABLE = "public, max-age=31536000, s-maxage=31536000, immutable"


def _public_origin(request: Request, settings) -> str:
    if settings.public_base_url:
        return settings.public_base_url.rstrip("/")
    proto = request.headers.get("x-forwarded-proto", request.url.scheme).split(",")[0].strip()
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    return f"{proto}://{host.split(',')[0].strip()}"


def _proxied_url(request: Request, settings, object_key: str, text_hash: str) -> str:
    # object_key is telugu-bible/{BOOK}/{chapter}/{verse}_{voice}.mp3 (see build_object_key).
    rest = object_key.removeprefix(f"{KEY_PREFIX}/")
    path = request.app.url_path_for("audio_file", object_path=rest)
    return f"{_public_origin(request, settings)}{path}?v={text_hash[:16]}"


def _to_out(
    svc: AudioSvc, request: Request, book_code: str, chapter: int, voice_id: str, results
) -> ChapterAudioOut:
    proxy = bool(svc.settings.audio_proxy)

    def url_of(r) -> str | None:
        if not r.url:
            return None
        return _proxied_url(request, svc.settings, r.object_key, r.text_hash) if proxy else r.url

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
                url=url_of(r),
                duration_ms=r.duration_ms,
                cache_key=f"{r.object_key}#{r.text_hash[:16]}",
            )
            for r in results
        ],
    )


@router.get(
    "/audio/files/{object_path:path}",
    name="audio_file",
    response_class=Response,
    responses={200: {"content": {"audio/mpeg": {}}}, 206: {"content": {"audio/mpeg": {}}}},
)
def audio_file(
    storage: Storage,
    object_path: str,
    range_header: str | None = Header(default=None, alias="range"),
) -> Response:
    """One verse MP3, streamed from storage through the API's own domain.

    Listeners on networks that block the storage host can still play audio, and the CDN caches
    each response for a year (the URL's ``v`` query changes whenever the audio content does).
    """
    parts = object_path.split("/")
    match = _FILE_RE.match(parts[-1]) if len(parts) == 3 else None
    if not match or not parts[1].isdigit():
        raise NotFoundError("Audio file not found", code="audio_not_found")
    try:
        key = build_object_key(parts[0].upper(), int(parts[1]), int(match["verse"]), match["voice"])
    except ValueError:
        raise NotFoundError("Audio file not found", code="audio_not_found") from None

    data = storage.get_bytes(key)
    if not data:
        raise NotFoundError("Audio file not found", code="audio_not_found")

    headers = {"Cache-Control": _IMMUTABLE, "Accept-Ranges": "bytes"}
    size = len(data)
    # Single byte ranges, so browser <audio> (notably Safari) can seek. Anything else: full body.
    m = _RANGE_RE.match(range_header.strip()) if range_header else None
    if m and (m[1] or m[2]):
        if m[1]:
            start, end = int(m[1]), int(m[2]) if m[2] else size - 1
        else:
            start, end = max(0, size - int(m[2])), size - 1
        end = min(end, size - 1)
        if start > end or start >= size:
            return Response(status_code=416, headers={**headers, "Content-Range": f"bytes */{size}"})
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"
        return Response(data[start : end + 1], status_code=206, media_type="audio/mpeg", headers=headers)
    return Response(data, media_type="audio/mpeg", headers=headers)


@router.get("/audio/{book_code}/{chapter}", response_model=ChapterAudioOut)
def chapter_audio(
    request: Request,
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
    return _to_out(svc, request, book_code, chapter, voice_id, results)


@router.get("/audio/{book_code}/{chapter}/{verse}", response_model=ChapterAudioOut)
def verse_audio(
    request: Request,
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
    return _to_out(svc, request, book_code, chapter, voice_id, results)
