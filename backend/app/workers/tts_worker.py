"""TTS worker: Redis job -> normalise Telugu text -> synthesise -> upload MP3 -> mark ready.

Run with ``python -m app.workers.tts_worker``. Safe to scale horizontally: each job claims its
row with ``SELECT ... FOR UPDATE SKIP LOCKED`` and the DB status is the source of truth.
"""

import logging
import signal
import time
from datetime import UTC, datetime, timedelta

from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import Settings, get_settings
from app.core.database import get_session_factory
from app.core.logging import configure_logging
from app.models import AudioAsset, AudioStatus, Book, Chapter, Verse, verse_text_sha256
from app.services.audio_service import compute_text_hash, speech_text_for
from app.services.job_queue import JobQueue, RedisJobQueue, get_job_queue
from app.services.storage import StorageService, get_storage
from app.workers.engines.base import TTSEngineError
from app.workers.engines.registry import EngineRegistry

logger = logging.getLogger("speaklord.worker")


class TTSWorker:
    def __init__(
        self,
        settings: Settings,
        session_factory: sessionmaker[Session],
        storage: StorageService,
        queue: JobQueue,
        engines: EngineRegistry,
    ):
        self.settings = settings
        self.session_factory = session_factory
        self.storage = storage
        self.queue = queue
        self.engines = engines
        self._running = True
        self._last_sweep = 0.0

    # -- lifecycle -------------------------------------------------------------
    def stop(self, *_: object) -> None:
        logger.info("Shutdown requested; finishing current job")
        self._running = False

    def run_forever(self, queue: RedisJobQueue) -> None:
        signal.signal(signal.SIGTERM, self.stop)
        signal.signal(signal.SIGINT, self.stop)
        logger.info("TTS worker started (queue=%s)", queue.name)
        while self._running:
            if time.monotonic() - self._last_sweep > self.settings.worker_sweep_interval_seconds:
                self.requeue_stale()
                self._last_sweep = time.monotonic()
            try:
                asset_id = queue.dequeue(timeout_seconds=5)
            except Exception:
                logger.exception("Queue error; backing off")
                time.sleep(3)
                continue
            if asset_id is not None:
                self.process(asset_id)
        self.engines.close()
        logger.info("TTS worker stopped")

    def requeue_stale(self) -> int:
        """Re-enqueue pending rows whose message may be lost and processing rows from crashed workers."""
        cutoff = datetime.now(UTC) - timedelta(seconds=self.settings.worker_stale_after_seconds)
        with self.session_factory() as db:
            ids = list(
                db.scalars(
                    select(AudioAsset.id).where(
                        or_(AudioAsset.status == AudioStatus.PENDING, AudioAsset.status == AudioStatus.PROCESSING),
                        AudioAsset.updated_at < cutoff,
                    )
                )
            )
            if ids:
                db.execute(
                    update(AudioAsset)
                    .where(AudioAsset.id.in_(ids))
                    .values(status=AudioStatus.PENDING.value, updated_at=datetime.now(UTC))
                )
                db.commit()
        if ids:
            self.queue.enqueue(ids)
            logger.warning("Re-queued %d stale audio job(s)", len(ids))
        return len(ids)

    # -- job -----------------------------------------------------------------
    def _claim(self, db: Session, asset_id: int) -> AudioAsset | None:
        asset = db.scalar(
            select(AudioAsset)
            .where(AudioAsset.id == asset_id, AudioAsset.status == AudioStatus.PENDING)
            .with_for_update(skip_locked=True)
        )
        if asset is None:
            return None  # already done, being processed elsewhere, or a duplicate message
        asset.status = AudioStatus.PROCESSING.value
        asset.attempts += 1
        db.commit()
        return asset

    def process(self, asset_id: int) -> str:
        """Process one job. Returns the asset's final status (or 'skipped')."""
        with self.session_factory() as db:
            asset = self._claim(db, asset_id)
            if asset is None:
                return "skipped"
            ref = f"{asset.book_code} {asset.chapter}:{asset.verse} [{asset.voice_id}]"
            started = time.perf_counter()
            try:
                row = db.execute(
                    select(Verse.text, Book.name_te)
                    .join(Chapter, Verse.chapter_id == Chapter.id)
                    .join(Book, Chapter.book_id == Book.id)
                    .where(Book.code == asset.book_code, Chapter.number == asset.chapter, Verse.number == asset.verse)
                ).one_or_none()
                if row is None:
                    raise TTSEngineError("verse text no longer exists", retryable=False)

                speech_text = speech_text_for(self.settings, row.text, row.name_te, asset.chapter, asset.verse)
                result = self.engines.for_voice(asset.voice_id).synthesize(speech_text)
                self.storage.upload_bytes(
                    asset.minio_object_key,
                    result.audio,
                    content_type=result.content_type,
                    metadata={"voice": asset.voice_id, "ref": f"{asset.book_code}.{asset.chapter}.{asset.verse}"},
                )
                asset.text_hash = compute_text_hash(speech_text, asset.voice_id)
                asset.expected_text_hash = verse_text_sha256(row.text)
                asset.duration_ms = result.duration_ms
                asset.size_bytes = len(result.audio)
                asset.status = AudioStatus.READY.value
                asset.error = None
                db.commit()
                logger.info("Ready %s (%d ms audio, %.2fs)", ref, result.duration_ms, time.perf_counter() - started)
            except Exception as exc:
                db.rollback()
                retryable = getattr(exc, "retryable", True)
                retry = retryable and asset.attempts < self.settings.worker_max_attempts
                asset.status = (AudioStatus.PENDING if retry else AudioStatus.FAILED).value
                asset.error = f"{type(exc).__name__}: {exc}"[:2000]
                db.commit()
                logger.exception("Failed %s (attempt %d, retry=%s)", ref, asset.attempts, retry)
                if retry:
                    time.sleep(min(2**asset.attempts, 30))
                    self.queue.enqueue([asset.id])
            return asset.status


def main() -> None:
    settings = get_settings()
    configure_logging(settings.log_level)
    storage = get_storage()
    storage.ensure_bucket()
    queue = get_job_queue()
    if not isinstance(queue, RedisJobQueue):
        raise SystemExit("The TTS worker needs REDIS_URL (it consumes the Redis job queue).")
    worker = TTSWorker(settings, get_session_factory(), storage, queue, EngineRegistry(settings))
    worker.run_forever(queue)


if __name__ == "__main__":
    main()
