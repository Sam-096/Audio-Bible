"""Batch pre-generation of verse audio (one paid TTS call per verse, ever).

Finds verses that have no *current* ready audio for a voice (no row, not ready, or ready but for
older text), synthesises them, uploads the MP3 to object storage under the deterministic key, and
upserts ``audio_assets`` as ``ready``. Re-running is safe: finished verses are skipped, so a run
can be interrupted (Ctrl+C, quota) and resumed.

Concurrency with the TTS worker: rows are claimed by setting ``processing`` first; the worker only
claims ``pending`` rows, and rows another process is actively working on (``processing`` and
recently updated) are skipped here.
"""

import logging
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Protocol

from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import Settings
from app.models import AudioAsset, AudioStatus, Book, Chapter, Verse, verse_text_sha256
from app.services.audio_service import compute_text_hash, speech_text_for
from app.services.storage import build_object_key
from app.workers.engines.base import TTSEngine, TTSEngineError

logger = logging.getLogger("speaklord.pregenerate")

MAX_ATTEMPTS = 3
ABORT_AFTER_CONSECUTIVE_FAILURES = 3


@dataclass(frozen=True)
class VerseJob:
    book_code: str
    chapter: int
    verse: int
    speech_text: str
    text_hash: str
    verse_sha256: str = ""  # verses.text_sha256 of the text being voiced

    @property
    def ref(self) -> str:
        return f"{self.book_code} {self.chapter}:{self.verse}"


@dataclass
class PregenerationReport:
    voice_id: str
    candidates: int = 0  # verses in scope
    already_ready: int = 0
    busy: int = 0  # being processed by another worker right now
    planned: list[VerseJob] = field(default_factory=list)
    generated: list[str] = field(default_factory=list)
    failed: dict[str, str] = field(default_factory=dict)
    aborted: str | None = None

    @property
    def planned_characters(self) -> int:
        """Sarvam bills TTS per character: this is what a run will be charged for."""
        return sum(len(j.speech_text) for j in self.planned)


class Uploader(Protocol):  # the subset of StorageService used here
    def upload_bytes(self, key: str, data: bytes, *, content_type: str, metadata: dict[str, str]) -> None: ...


def find_missing(
    db: Session,
    settings: Settings,
    voice_id: str,
    *,
    book: str | None = None,
    chapter: int | None = None,
    stale_after: timedelta | None = None,
) -> tuple[list[VerseJob], PregenerationReport]:
    """Verses in scope lacking current ready audio for ``voice_id``, in canonical order."""
    report = PregenerationReport(voice_id=voice_id)
    query = (
        select(Book.code, Book.name_te, Chapter.number, Verse.number, Verse.text)
        .join(Chapter, Chapter.book_id == Book.id)
        .join(Verse, Verse.chapter_id == Chapter.id)
        .order_by(Book.position, Chapter.number, Verse.number)
    )
    if book:
        query = query.where(Book.code == book.upper())
    if chapter:
        query = query.where(Chapter.number == chapter)

    asset_query = select(AudioAsset).where(AudioAsset.voice_id == voice_id)
    if book:
        asset_query = asset_query.where(AudioAsset.book_code == book.upper())
    if chapter:
        asset_query = asset_query.where(AudioAsset.chapter == chapter)
    assets = {(a.book_code, a.chapter, a.verse): a for a in db.scalars(asset_query)}

    stale_after = stale_after or timedelta(seconds=settings.worker_stale_after_seconds)
    busy_cutoff = datetime.now(UTC) - stale_after
    jobs: list[VerseJob] = []
    for code, name_te, ch, v, text in db.execute(query):
        report.candidates += 1
        speech = speech_text_for(settings, text, name_te, ch, v)
        text_hash = compute_text_hash(speech, voice_id)
        verse_sha256 = verse_text_sha256(text)
        asset = assets.get((code, ch, v))
        if asset is not None:
            if (
                asset.status == AudioStatus.READY
                and asset.text_hash == text_hash
                and asset.expected_text_hash == verse_sha256
            ):
                report.already_ready += 1
                continue
            if asset.status == AudioStatus.PROCESSING and _aware(asset.updated_at) > busy_cutoff:
                report.busy += 1
                continue
        jobs.append(VerseJob(code, ch, v, speech, text_hash, verse_sha256))
    return jobs, report


def _aware(ts: datetime | None) -> datetime:
    if ts is None:
        return datetime.min.replace(tzinfo=UTC)
    return ts if ts.tzinfo else ts.replace(tzinfo=UTC)  # SQLite returns naive datetimes


def pregenerate(
    session_factory: sessionmaker[Session],
    settings: Settings,
    storage: Uploader,
    engine: TTSEngine,
    voice_id: str,
    *,
    book: str | None = None,
    chapter: int | None = None,
    limit: int | None = None,
    dry_run: bool = False,
    pause_seconds: float = 0.0,
    sleep: Callable[[float], None] = time.sleep,
    on_progress: Callable[[str], None] | None = None,
) -> PregenerationReport:
    log = on_progress or logger.info
    with session_factory() as db:
        jobs, report = find_missing(db, settings, voice_id, book=book, chapter=chapter)
    report.planned = jobs[:limit] if limit else jobs
    if dry_run or not report.planned:
        return report

    consecutive_failures = 0
    for i, job in enumerate(report.planned, 1):
        if not _claim(session_factory, job, voice_id):
            report.busy += 1
            continue
        error: Exception | None = None
        for attempt in range(1, MAX_ATTEMPTS + 1):
            try:
                result = engine.synthesize(job.speech_text)
                key = build_object_key(job.book_code, job.chapter, job.verse, voice_id)
                storage.upload_bytes(
                    key,
                    result.audio,
                    content_type=result.content_type,
                    metadata={"voice": voice_id, "ref": f"{job.book_code}.{job.chapter}.{job.verse}"},
                )
                _finish(session_factory, job, voice_id, attempt, duration_ms=result.duration_ms, size=len(result.audio))
                error = None
                break
            except Exception as exc:
                error = exc
                if not getattr(exc, "retryable", True) or attempt == MAX_ATTEMPTS:
                    break
                sleep(min(2**attempt, 30))  # 429 / 5xx / network: back off and retry
        if error is None:
            consecutive_failures = 0
            report.generated.append(job.ref)
            log(f"[{i}/{len(report.planned)}] ready {job.ref}")
        else:
            consecutive_failures += 1
            message = f"{type(error).__name__}: {error}"[:500]
            report.failed[job.ref] = message
            _finish(session_factory, job, voice_id, MAX_ATTEMPTS, error=message)
            log(f"[{i}/{len(report.planned)}] FAILED {job.ref}: {message}")
            if consecutive_failures >= ABORT_AFTER_CONSECUTIVE_FAILURES:
                report.aborted = f"{consecutive_failures} failures in a row (bad key or quota?); last: {message}"
                break
        if pause_seconds and i < len(report.planned):
            sleep(pause_seconds)
    return report


def _claim(session_factory: sessionmaker[Session], job: VerseJob, voice_id: str) -> bool:
    """Upsert the row as 'processing'. False if another process holds it."""
    with session_factory() as db:
        asset = db.scalar(
            select(AudioAsset)
            .where(
                AudioAsset.book_code == job.book_code,
                AudioAsset.chapter == job.chapter,
                AudioAsset.verse == job.verse,
                AudioAsset.voice_id == voice_id,
            )
            .with_for_update(skip_locked=True)
        )
        if asset is None:
            # Another process may hold the row lock; check before inserting a duplicate.
            exists = db.scalar(
                select(AudioAsset.id).where(
                    AudioAsset.book_code == job.book_code,
                    AudioAsset.chapter == job.chapter,
                    AudioAsset.verse == job.verse,
                    AudioAsset.voice_id == voice_id,
                )
            )
            if exists is not None:
                return False
            asset = AudioAsset(
                book_code=job.book_code,
                chapter=job.chapter,
                verse=job.verse,
                voice_id=voice_id,
                minio_object_key=build_object_key(job.book_code, job.chapter, job.verse, voice_id),
            )
            db.add(asset)
        elif (
            asset.status == AudioStatus.READY
            and asset.text_hash == job.text_hash
            and asset.expected_text_hash == job.verse_sha256
        ):
            return False  # finished meanwhile
        asset.text_hash = job.text_hash
        asset.status = AudioStatus.PROCESSING.value
        asset.error = None
        asset.updated_at = datetime.now(UTC)
        db.commit()
        return True


def _finish(
    session_factory: sessionmaker[Session],
    job: VerseJob,
    voice_id: str,
    attempts: int,
    *,
    duration_ms: int | None = None,
    size: int | None = None,
    error: str | None = None,
) -> None:
    with session_factory() as db:
        asset = db.scalar(
            select(AudioAsset).where(
                AudioAsset.book_code == job.book_code,
                AudioAsset.chapter == job.chapter,
                AudioAsset.verse == job.verse,
                AudioAsset.voice_id == voice_id,
            )
        )
        if asset is None:  # pragma: no cover - row was claimed above
            raise TTSEngineError(f"audio row for {job.ref} disappeared", retryable=False)
        asset.attempts = (asset.attempts or 0) + attempts
        if error is None:
            asset.status = AudioStatus.READY.value
            asset.text_hash = job.text_hash
            asset.expected_text_hash = job.verse_sha256 or None
            asset.duration_ms = duration_ms
            asset.size_bytes = size
            asset.error = None
        else:
            asset.status = AudioStatus.FAILED.value
            asset.error = error
        db.commit()
