"""Audio asset lifecycle: look up cached audio, detect staleness, request generation."""

import hashlib
import logging
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import BadRequestError, NotFoundError
from app.models import AudioAsset, AudioStatus, Chapter
from app.services import bible_service
from app.services.job_queue import JobQueue
from app.services.storage import StorageService, build_object_key
from app.services.telugu_normalizer import build_speech_text
from app.services.voices import get_voice

logger = logging.getLogger(__name__)

# Bump when the normaliser or audio pipeline changes in a way that should regenerate audio.
PIPELINE_REVISION = "2"  # 2: phrase-by-phrase synthesis with pauses at punctuation


def speech_text_for(settings: Settings, verse_text: str, book_name_te: str, chapter: int, verse: int) -> str:
    return build_speech_text(
        verse_text,
        book_name_te=book_name_te,
        chapter=chapter,
        verse=verse,
        announce_reference=settings.tts_announce_reference,
    )


def compute_text_hash(speech_text: str, voice_id: str) -> str:
    payload = f"{PIPELINE_REVISION}\x1f{voice_id}\x1f{speech_text}".encode()
    return hashlib.sha256(payload).hexdigest()


def _matches(asset: AudioAsset, text_hash: str, verse_sha256: str | None) -> bool:
    """Ready audio is current only if both the speech pipeline hash and the verse text hash agree."""
    return asset.text_hash == text_hash and (verse_sha256 is None or asset.expected_text_hash == verse_sha256)


@dataclass(frozen=True)
class VerseAudio:
    verse: int
    status: str
    url: str | None
    duration_ms: int | None
    object_key: str
    text_hash: str


class AudioService:
    def __init__(self, db: Session, storage: StorageService, queue: JobQueue, settings: Settings):
        self.db = db
        self.storage = storage
        self.queue = queue
        self.settings = settings

    def _validate_voice(self, voice_id: str) -> None:
        if get_voice(self.settings, voice_id) is None:
            raise BadRequestError(f"Unknown or disabled voice {voice_id[:64]!r}", code="unknown_voice")

    def chapter_audio(
        self,
        book_code: str,
        chapter_number: int,
        voice_id: str,
        *,
        verse: int | None = None,
        generate: bool = True,
        retry_failed: bool = False,
    ) -> tuple[Chapter, list[VerseAudio]]:
        """Return per-verse audio state for a chapter, queueing generation for missing/stale verses."""
        self._validate_voice(voice_id)
        # Batch-only mode (TTS_ON_DEMAND=false): never queue synthesis from a listener's request.
        generate = generate and self.settings.tts_on_demand
        chapter = bible_service.get_chapter(self.db, book_code, chapter_number)
        book = chapter.book
        verses = chapter.verses if verse is None else [v for v in chapter.verses if v.number == verse]
        if verse is not None and not verses:
            raise NotFoundError(f"Verse {book.code} {chapter_number}:{verse} not found")

        existing = {
            a.verse: a
            for a in self.db.scalars(
                select(AudioAsset).where(
                    AudioAsset.book_code == book.code,
                    AudioAsset.chapter == chapter_number,
                    AudioAsset.voice_id == voice_id,
                )
            )
        }

        to_enqueue: list[AudioAsset] = []
        text_hash_of: dict[int, str] = {}
        for v in verses:
            text_hash = compute_text_hash(
                speech_text_for(self.settings, v.text, book.name_te, chapter_number, v.number), voice_id
            )
            text_hash_of[v.number] = text_hash
            asset = existing.get(v.number)
            if asset is None:
                if not generate:
                    continue
                asset = AudioAsset(
                    book_code=book.code,
                    chapter=chapter_number,
                    verse=v.number,
                    voice_id=voice_id,
                    text_hash=text_hash,
                    minio_object_key=build_object_key(book.code, chapter_number, v.number, voice_id),
                    status=AudioStatus.PENDING.value,
                )
                self.db.add(asset)
                existing[v.number] = asset
                to_enqueue.append(asset)
            elif generate and (
                asset.status == AudioStatus.STALE
                or (asset.status == AudioStatus.READY and not _matches(asset, text_hash, v.text_sha256))
                or (asset.status == AudioStatus.FAILED and retry_failed)
            ):
                # Verse text / pipeline changed (the DB trigger marks such rows 'stale'), or a
                # manual retry: regenerate in place.
                asset.status = AudioStatus.PENDING.value
                asset.text_hash = text_hash
                asset.attempts = 0
                asset.error = None
                to_enqueue.append(asset)

        if to_enqueue:
            try:
                self.db.commit()
            except IntegrityError:
                # A concurrent request created the same rows; theirs win, ours are dropped.
                self.db.rollback()
                return self.chapter_audio(book_code, chapter_number, voice_id, verse=verse, generate=False)
            self.queue.enqueue([a.id for a in to_enqueue])
            logger.info(
                "Queued %d verse(s) of %s %d for voice %s", len(to_enqueue), book.code, chapter_number, voice_id
            )

        results: list[VerseAudio] = []
        for v in verses:
            asset = existing.get(v.number)
            if asset is None:
                continue
            ready = asset.status == AudioStatus.READY and _matches(asset, text_hash_of[v.number], v.text_sha256)
            results.append(
                VerseAudio(
                    verse=v.number,
                    # Never hand out audio for text that has since changed.
                    status=asset.status if ready or asset.status != AudioStatus.READY else AudioStatus.STALE.value,
                    url=self.storage.presigned_get_url(asset.minio_object_key) if ready else None,
                    duration_ms=asset.duration_ms if ready else None,
                    object_key=asset.minio_object_key,
                    text_hash=asset.text_hash,
                )
            )
        return chapter, results
