from sqlalchemy import select

from app.core.config import Settings
from app.models import AudioAsset, AudioStatus, Verse
from app.services.pregeneration import find_missing, pregenerate
from app.workers.engines.base import SynthesisResult, TTSEngine, TTSEngineError

VOICE = "sarvam-te"


class CountingEngine(TTSEngine):
    def __init__(self, failures: list[Exception | None] | None = None):  # None = succeed once
        self.texts: list[str] = []
        self.failures = list(failures or [])

    def synthesize(self, text: str) -> SynthesisResult:
        self.texts.append(text)
        if self.failures and (failure := self.failures.pop(0)) is not None:
            raise failure
        return SynthesisResult(audio=b"ID3" + text.encode()[:20], duration_ms=2500)


def _assets(session_factory) -> dict[tuple[str, int, int], AudioAsset]:
    with session_factory() as db:
        return {(a.book_code, a.chapter, a.verse): a for a in db.scalars(select(AudioAsset))}


def _run(session_factory, storage, engine, **kwargs):
    return pregenerate(
        session_factory, Settings(sarvam_api_key="k"), storage, engine, VOICE, sleep=lambda _: None, **kwargs
    )


def test_generates_chapter_and_is_idempotent(session_factory, storage) -> None:
    engine = CountingEngine()
    report = _run(session_factory, storage, engine, book="PSA", chapter=23)
    assert report.generated == [f"PSA 23:{v}" for v in range(1, 7)]
    assert len(engine.texts) == 6
    assets = _assets(session_factory)
    assert len(assets) == 6
    a = assets[("PSA", 23, 1)]
    assert a.status == AudioStatus.READY and a.duration_ms == 2500 and a.voice_id == VOICE
    assert a.minio_object_key == "telugu-bible/PSA/23/1_sarvam-te.mp3"
    assert storage.objects[a.minio_object_key].startswith(b"ID3")

    # Second run: nothing to do, no API calls.
    again = _run(session_factory, storage, engine, book="PSA", chapter=23)
    assert again.already_ready == 6 and again.planned == [] and len(engine.texts) == 6


def test_dry_run_makes_no_calls_or_writes(session_factory, storage) -> None:
    engine = CountingEngine()
    report = _run(session_factory, storage, engine, book="JHN", dry_run=True)
    assert len(report.planned) == 14 and report.planned_characters > 0
    assert engine.texts == [] and storage.objects == {} and _assets(session_factory) == {}


def test_limit_and_resume(session_factory, storage) -> None:
    engine = CountingEngine()
    first = _run(session_factory, storage, engine, limit=5)
    assert len(first.generated) == 5
    second = _run(session_factory, storage, engine)
    assert second.already_ready == 5
    assert len(second.generated) == 6 + 14 - 5  # rest of PSA 23 + JHN 1
    assert len(engine.texts) == 20


def test_regenerates_when_verse_text_changes(session_factory, storage) -> None:
    engine = CountingEngine()
    _run(session_factory, storage, engine, book="PSA", chapter=23)
    with session_factory() as db:
        verse = db.scalars(select(Verse).where(Verse.number == 1)).first()
        verse.text = verse.text + " (సవరించబడింది)"
        db.commit()
    with session_factory() as db:
        jobs, _ = find_missing(db, Settings(sarvam_api_key="k"), VOICE, book="PSA", chapter=23)
    assert [j.verse for j in jobs] == [1]


def test_retries_transient_errors_and_records_permanent_failures(session_factory, storage) -> None:
    engine = CountingEngine(
        failures=[TTSEngineError("429", retryable=True), None, TTSEngineError("bad text", retryable=False)]
    )
    report = _run(session_factory, storage, engine, book="PSA", chapter=23, limit=2)
    # Verse 1: 429 then success. Verse 2: permanent error, no retry.
    assert report.generated == ["PSA 23:1"]
    assert list(report.failed) == ["PSA 23:2"]
    assets = _assets(session_factory)
    assert assets[("PSA", 23, 2)].status == AudioStatus.FAILED
    assert "bad text" in assets[("PSA", 23, 2)].error
    # Failed verses are picked up again on the next run.
    again = _run(session_factory, storage, CountingEngine(), book="PSA", chapter=23)
    assert "PSA 23:2" in again.generated


def test_aborts_after_repeated_failures(session_factory, storage) -> None:
    engine = CountingEngine(failures=[TTSEngineError("403 invalid key", retryable=False)] * 10)
    report = _run(session_factory, storage, engine, book="JHN")
    assert report.aborted and len(report.failed) == 3 and len(engine.texts) == 3


def test_skips_rows_being_processed_by_worker(session_factory, storage) -> None:
    with session_factory() as db:
        db.add(AudioAsset(book_code="PSA", chapter=23, verse=1, voice_id=VOICE, text_hash="h" * 64,
                          minio_object_key="telugu-bible/PSA/23/1_sarvam-te.mp3",
                          status=AudioStatus.PROCESSING.value))  # fmt: skip
        db.commit()
    report = _run(session_factory, storage, CountingEngine(), book="PSA", chapter=23)
    assert report.busy == 1 and "PSA 23:1" not in report.generated


def test_cli_dry_run(monkeypatch, session_factory, capsys) -> None:
    import scripts.pregenerate_sarvam_tts as cli

    monkeypatch.setattr(cli, "get_session_factory", lambda: session_factory)
    assert cli.main(["--book", "PSA", "--chapter", "23", "--dry-run"]) == 0
    out = capsys.readouterr().out
    assert "would generate: 6 verse(s)" in out and "PSA 23:1" in out
