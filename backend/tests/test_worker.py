from sqlalchemy import select

from app.core.config import Settings
from app.models import AudioAsset, AudioStatus
from app.services.audio_service import AudioService
from app.workers.engines.base import SynthesisResult, TTSEngine, TTSEngineError
from app.workers.tts_worker import TTSWorker


class RecordingEngine(TTSEngine):
    def __init__(self, fail_with: Exception | None = None):
        self.texts: list[str] = []
        self.fail_with = fail_with

    def synthesize(self, text: str) -> SynthesisResult:
        self.texts.append(text)
        if self.fail_with:
            raise self.fail_with
        return SynthesisResult(audio=b"ID3fake-mp3", duration_ms=4321)


class StaticRegistry:
    def __init__(self, engine: TTSEngine):
        self.engine = engine

    def for_voice(self, _: str) -> TTSEngine:
        return self.engine

    def close(self) -> None:
        pass


def _queue_psalm(session_factory, storage, queue, settings) -> list[int]:
    with session_factory() as db:
        AudioService(db, storage, queue, settings).chapter_audio("PSA", 23, "te-espeak")
    return list(queue.jobs)


def test_worker_synthesises_and_uploads(session_factory, storage, queue) -> None:
    settings = Settings(tts_announce_reference=True)
    ids = _queue_psalm(session_factory, storage, queue, settings)
    engine = RecordingEngine()
    worker = TTSWorker(settings, session_factory, storage, queue, StaticRegistry(engine))

    assert worker.process(ids[0]) == AudioStatus.READY
    assert worker.process(ids[0]) == "skipped"  # duplicate message is a no-op

    # Reference digits were spoken as Telugu words.
    assert engine.texts[0].startswith("కీర్తనల గ్రంథము, ఇరవై మూడవ అధ్యాయము, ఒకటవ వచనము.")
    assert storage.objects["telugu-bible/PSA/23/1_te-espeak.mp3"] == b"ID3fake-mp3"
    with session_factory() as db:
        asset = db.get(AudioAsset, ids[0])
        assert (asset.status, asset.duration_ms, asset.size_bytes) == ("ready", 4321, 11)


def test_worker_retries_then_fails(session_factory, storage, queue, monkeypatch) -> None:
    monkeypatch.setattr("app.workers.tts_worker.time.sleep", lambda _: None)
    settings = Settings(worker_max_attempts=2)
    ids = _queue_psalm(session_factory, storage, queue, settings)
    queue.jobs.clear()
    worker = TTSWorker(settings, session_factory, storage, queue, StaticRegistry(RecordingEngine(RuntimeError("boom"))))

    assert worker.process(ids[0]) == AudioStatus.PENDING  # attempt 1 -> re-queued
    assert queue.jobs == [ids[0]]
    assert worker.process(ids[0]) == AudioStatus.FAILED  # attempt 2 -> gives up
    with session_factory() as db:
        assert "boom" in db.scalar(select(AudioAsset.error).where(AudioAsset.id == ids[0]))


def test_non_retryable_error_fails_immediately(session_factory, storage, queue) -> None:
    settings = Settings()
    ids = _queue_psalm(session_factory, storage, queue, settings)
    engine = RecordingEngine(TTSEngineError("binary missing", retryable=False))
    worker = TTSWorker(settings, session_factory, storage, queue, StaticRegistry(engine))
    assert worker.process(ids[0]) == AudioStatus.FAILED
