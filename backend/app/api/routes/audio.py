import logging
import re

from fastapi import APIRouter, Header, Path, Query, Request, Response

from app.api.deps import AppSettings, AudioSvc, Storage
from app.core.errors import NotFoundError
from app.models import AudioStatus
from app.schemas.audio import ChapterAudioOut, ChapterFileOut, VerseAudioOut, VerseTimingOut, VoiceOut
from app.services.chapter_audio import chapter_object_key, ensure_chapter_audio, recorded_chapter
from app.services.storage import KEY_PREFIX, build_object_key
from app.services.voices import available_voices

logger = logging.getLogger(__name__)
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


_FILE_RE = re.compile(r"^(?P<verse>[1-9][0-9]{0,2}|chapter)_(?P<voice>[a-z0-9][a-z0-9_-]{0,62})\.mp3$")
_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")
# The URL carries the content hash (?v=), so a given URL always maps to the same bytes.
_IMMUTABLE = "public, max-age=31536000, s-maxage=31536000, immutable"
# Serverless responses are capped at 4.5 MB (Vercel), so long chapters are served in byte ranges:
# a request for more (or for the whole file) gets at most this much, as a standard 206 partial.
MAX_CHUNK_BYTES = 4_000_000


def _public_origin(request: Request, settings) -> str:
    if settings.public_base_url:
        return settings.public_base_url.rstrip("/")
    proto = request.headers.get("x-forwarded-proto", request.url.scheme).split(",")[0].strip()
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
    return f"{proto}://{host.split(',')[0].strip()}"


def _proxied_url(request: Request, settings, object_key: str, version: str) -> str:
    # object_key is telugu-bible/{BOOK}/{chapter}/{verse|chapter}_{voice}.mp3.
    rest = object_key.removeprefix(f"{KEY_PREFIX}/")
    path = request.app.url_path_for("audio_file", object_path=rest)
    return f"{_public_origin(request, settings)}{path}?v={version[:16]}"


def _file_out(svc: AudioSvc, request: Request, key: str, manifest) -> ChapterFileOut:
    url = (
        _proxied_url(request, svc.settings, key, manifest.version)
        if svc.settings.audio_proxy
        else svc.storage.presigned_get_url(key)
    )
    return ChapterFileOut(
        url=url,
        cache_key=f"{key}#{manifest.version}",
        size=manifest.size,
        duration_ms=manifest.duration_ms,
        verses=[VerseTimingOut(**v) for v in manifest.verses],
    )


def _recorded_file(
    svc: AudioSvc, request: Request, book_code: str, chapter: int, expected_verses: int
) -> ChapterFileOut | None:
    """The human-read recording of this chapter, when one has been uploaded."""
    voice = svc.settings.recorded_voice
    if not voice:
        return None
    try:
        manifest = recorded_chapter(svc.storage, book_code.upper(), chapter, voice)
    except Exception:
        logger.exception("Recorded chapter lookup failed for %s %d", book_code, chapter)
        return None
    if manifest is None:
        return None
    if len(manifest.verses) != expected_verses:
        # Timings were made against another text; highlighting would drift. Keep synthesized audio.
        logger.warning(
            "Recorded %s %d has %d verse timings, chapter has %d; ignored",
            book_code,
            chapter,
            len(manifest.verses),
            expected_verses,
        )
        return None
    return _file_out(svc, request, chapter_object_key(book_code.upper(), chapter, voice), manifest)


def _chapter_file(
    svc: AudioSvc,
    request: Request,
    book_code: str,
    chapter: int,
    voice_id: str,
    results,
    *,
    complete: bool,
    expected_verses: int,
) -> ChapterFileOut | None:
    """The whole chapter as one recording. Any failure only drops it: verse files still play."""
    recorded = _recorded_file(svc, request, book_code, chapter, expected_verses)
    if recorded:
        return recorded
    if not complete:
        return None
    try:
        manifest = ensure_chapter_audio(
            svc.storage,
            book_code.upper(),
            chapter,
            voice_id,
            [(r.verse, r.object_key, r.text_hash) for r in results],
        )
    except Exception:
        logger.exception("Chapter audio unavailable for %s %d [%s]", book_code, chapter, voice_id)
        return None
    if manifest is None:
        return None
    return _file_out(svc, request, chapter_object_key(book_code.upper(), chapter, voice_id), manifest)


def _to_out(
    svc: AudioSvc,
    request: Request,
    book_code: str,
    chapter: int,
    voice_id: str,
    results,
    *,
    expected_verses: int | None = None,
) -> ChapterAudioOut:
    """``expected_verses``: the chapter's verse count, when ``results`` should cover it all."""
    proxy = bool(svc.settings.audio_proxy)
    # Verses with no audio row at all are left out of ``results`` (batch-only mode), so "complete"
    # must also check that every verse of the chapter is present.
    complete = (
        bool(results)
        and all(r.status == AudioStatus.READY for r in results)
        and (expected_verses is None or len(results) == expected_verses)
    )

    def url_of(r) -> str | None:
        if not r.url:
            return None
        return _proxied_url(request, svc.settings, r.object_key, r.text_hash) if proxy else r.url

    return ChapterAudioOut(
        book_code=book_code.upper(),
        chapter=chapter,
        voice_id=voice_id,
        complete=complete,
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
        chapter_file=(
            _chapter_file(
                svc,
                request,
                book_code,
                chapter,
                voice_id,
                results,
                complete=complete,
                expected_verses=expected_verses,
            )
            if expected_verses is not None
            else None
        ),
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
    """A verse or whole-chapter MP3, streamed from storage through the API's own domain.

    Listeners on networks that block the storage host can still play audio, and the CDN caches
    each response for a year (the URL's ``v`` query changes whenever the audio content does).
    Single byte ranges are honoured (browser <audio> seeks with them); a response never carries
    more than MAX_CHUNK_BYTES, so clients fetch long chapters in successive ranges.
    """
    not_found = NotFoundError("Audio file not found", code="audio_not_found")
    parts = object_path.split("/")
    match = _FILE_RE.match(parts[-1]) if len(parts) == 3 else None
    if not match or not parts[1].isdigit():
        raise not_found
    book, chapter, voice = parts[0].upper(), int(parts[1]), match["voice"]
    try:
        # Validates book / chapter / voice for both kinds, so a key can never leave its prefix.
        key = build_object_key(book, chapter, 1 if match["verse"] == "chapter" else int(match["verse"]), voice)
    except ValueError:
        raise not_found from None
    if match["verse"] == "chapter":
        key = chapter_object_key(book, chapter, voice)

    m = _RANGE_RE.match(range_header.strip()) if range_header else None
    ranged = bool(m and (m[1] or m[2]))
    if ranged and not m[1]:  # suffix range: the last N bytes
        size = storage.size_of(key)
        if size is None:
            raise not_found
        start = max(0, size - int(m[2]))
        end = size - 1
    elif ranged:
        start = int(m[1])
        end = int(m[2]) if m[2] else start + MAX_CHUNK_BYTES - 1
    else:
        start, end = 0, MAX_CHUNK_BYTES - 1
    end = min(end, start + MAX_CHUNK_BYTES - 1)

    headers = {"Cache-Control": _IMMUTABLE, "Accept-Ranges": "bytes"}
    if end < start:
        return Response(status_code=416, headers={**headers, "Content-Range": "bytes */*"})
    got = storage.get_range(key, start, end)
    if got is None:
        raise not_found
    data, size = got
    if not data or start >= size:
        return Response(status_code=416, headers={**headers, "Content-Range": f"bytes */{size}"})
    if not ranged and len(data) == size:
        return Response(data, media_type="audio/mpeg", headers=headers)
    headers["Content-Range"] = f"bytes {start}-{start + len(data) - 1}/{size}"
    return Response(data, status_code=206, media_type="audio/mpeg", headers=headers)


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
    """Playlist for a whole chapter. Poll until ``complete`` is true.

    Ready verses carry URLs; once every verse is ready, ``chapter`` is the whole chapter as one
    recording with each verse's start time (built on first request, then stored).
    """
    voice_id = voice or svc.settings.tts_default_voice
    found, results = svc.chapter_audio(book_code, chapter, voice_id, generate=generate, retry_failed=retry_failed)
    return _to_out(svc, request, book_code, chapter, voice_id, results, expected_verses=len(found.verses))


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
