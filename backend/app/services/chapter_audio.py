"""Whole-chapter audio: the chapter's verse MP3s joined into one file, built once and stored.

A listener asking for a chapter gets one continuous recording (no per-verse fetch or gap) plus
the start time of every verse, so the app can highlight and seek. The file is rebuilt only when
a verse's audio changes: its version is a hash over every verse's content hash.

Stored next to the verse files as telugu-bible/{BOOK}/{chapter}/chapter_{voice}.mp3. Its manifest
(version and verse timings) rides inside the file as an ID3v2 PRIV frame, which players ignore:
the bucket only accepts audio types, and one object means the audio and its timings are written
in a single upload and can never disagree.
"""

import hashlib
import json
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

from app.services.mp3_concat import concat_verses
from app.services.storage import KEY_PREFIX, StorageService

logger = logging.getLogger(__name__)

# Bump when the join changes (gap length, frame handling) so every chapter file is rebuilt.
CHAPTER_REVISION = "2"
GAP_MS = 1100  # between verses: longer than a full stop inside one
_FETCH_WORKERS = 16
_PRIV_OWNER = b"speaklord.app/chapter-manifest"
_HEAD_PROBE_BYTES = 64 * 1024  # enough for the manifest of the longest chapter (176 verses)


@dataclass(frozen=True)
class ChapterManifest:
    version: str
    object_key: str
    size: int
    duration_ms: int
    verses: list[dict]  # {"verse", "start_ms", "duration_ms"}


def chapter_object_key(book_code: str, chapter: int, voice_id: str) -> str:
    return f"{KEY_PREFIX}/{book_code}/{chapter}/chapter_{voice_id}.mp3"


def chapter_version(verse_hashes: list[tuple[int, str]]) -> str:
    payload = "\x1f".join([CHAPTER_REVISION, str(GAP_MS), *(f"{n}:{h}" for n, h in verse_hashes)])
    return hashlib.sha256(payload.encode()).hexdigest()[:16]


def _syncsafe(n: int) -> bytes:
    return bytes([(n >> 21) & 0x7F, (n >> 14) & 0x7F, (n >> 7) & 0x7F, n & 0x7F])


def _unsyncsafe(b: bytes) -> int:
    return (b[0] << 21) | (b[1] << 14) | (b[2] << 7) | b[3]


def id3_manifest_tag(manifest: dict) -> bytes:
    """ID3v2.4 tag holding one PRIV frame with the manifest as ASCII JSON (no 0xFF bytes)."""
    body = _PRIV_OWNER + b"\x00" + json.dumps(manifest, separators=(",", ":")).encode("ascii")
    frame = b"PRIV" + _syncsafe(len(body)) + b"\x00\x00" + body
    return b"ID3\x04\x00\x00" + _syncsafe(len(frame)) + frame


def read_manifest_tag(head: bytes) -> tuple[dict | None, int]:
    """(manifest or None, total tag length). Needs at least the first 10 bytes of the file."""
    if len(head) < 10 or head[:3] != b"ID3":
        return None, 0
    tag_len = 10 + _unsyncsafe(head[6:10])
    i = 10
    while i + 10 <= min(tag_len, len(head)):
        frame_id, size = head[i : i + 4], _unsyncsafe(head[i + 4 : i + 8])
        body = head[i + 10 : i + 10 + size]
        if frame_id == b"PRIV" and body.startswith(_PRIV_OWNER + b"\x00") and len(body) == size:
            try:
                return json.loads(body[len(_PRIV_OWNER) + 1 :]), tag_len
            except ValueError:
                return None, tag_len
        if not frame_id.strip(b"\x00"):
            break  # padding
        i += 10 + size
    return None, tag_len


def _stored_manifest(storage: StorageService, key: str) -> ChapterManifest | None:
    got = storage.get_range(key, 0, _HEAD_PROBE_BYTES - 1)
    if not got:
        return None
    head, size = got
    manifest, tag_len = read_manifest_tag(head)
    if manifest is None and tag_len > len(head):  # unusually large tag: fetch all of it
        got = storage.get_range(key, 0, tag_len - 1)
        manifest, _ = read_manifest_tag(got[0]) if got else (None, 0)
    if not manifest:
        return None
    try:
        return ChapterManifest(object_key=key, size=size, **manifest)
    except TypeError:
        return None


# (book, chapter, voice) -> (checked at, manifest or None). Recordings are uploaded rarely, so a
# lookup is remembered per instance: found ones for an hour, missing ones for ten minutes.
_recorded_cache: dict[tuple[str, int, str], tuple[float, ChapterManifest | None]] = {}
_RECORDED_TTL_S = 3600.0
_RECORDED_MISS_TTL_S = 600.0


def recorded_chapter(storage: StorageService, book_code: str, chapter: int, voice_id: str) -> ChapterManifest | None:
    """A human-read recording of the whole chapter, uploaded with its manifest, or None."""
    cache_key = (book_code, chapter, voice_id)
    now = time.monotonic()
    hit = _recorded_cache.get(cache_key)
    if hit and now - hit[0] < (_RECORDED_TTL_S if hit[1] else _RECORDED_MISS_TTL_S):
        return hit[1]
    manifest = _stored_manifest(storage, chapter_object_key(book_code, chapter, voice_id))
    _recorded_cache[cache_key] = (now, manifest)
    return manifest


def ensure_chapter_audio(
    storage: StorageService,
    book_code: str,
    chapter: int,
    voice_id: str,
    verses: list[tuple[int, str, str]],
) -> ChapterManifest | None:
    """``verses`` is ``(number, object_key, text_hash)`` for every verse, all ready, in order.

    Returns the stored manifest, building and uploading the chapter file first if it is missing
    or out of date. Returns None when a verse file is missing from storage.
    """
    key = chapter_object_key(book_code, chapter, voice_id)
    version = chapter_version([(n, h) for n, _, h in verses])

    stored = _stored_manifest(storage, key)
    if stored and stored.version == version:
        return stored

    with ThreadPoolExecutor(max_workers=min(_FETCH_WORKERS, len(verses))) as pool:
        blobs = list(pool.map(lambda v: storage.get_bytes(v[1]), verses))
    missing = [n for (n, _, _), b in zip(verses, blobs, strict=True) if not b]
    if missing:
        logger.error("Cannot build %s %d: verse audio missing from storage: %s", book_code, chapter, missing)
        return None

    joined = concat_verses([(n, b) for (n, _, _), b in zip(verses, blobs, strict=True)], gap_ms=GAP_MS)
    manifest = {
        "version": version,
        "duration_ms": joined.duration_ms,
        "verses": [{"verse": t.verse, "start_ms": t.start_ms, "duration_ms": t.duration_ms} for t in joined.verses],
    }
    data = id3_manifest_tag(manifest) + joined.data
    storage.upload_bytes(key, data, metadata={"version": version})
    logger.info("Built chapter audio %s %d (%d verses, %d KB)", book_code, chapter, len(verses), len(data) // 1024)
    return ChapterManifest(object_key=key, size=len(data), **manifest)
