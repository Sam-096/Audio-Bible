import httpx
import pytest
from sqlalchemy import select

from app.core.config import Settings, get_settings
from app.models import AudioAsset, AudioStatus
from app.services import sarvam_stt
from app.services.pregeneration import pregenerate
from app.services.sarvam_stt import SarvamSpeechToText, SpeechToTextError, Transcription, get_speech_to_text
from app.workers.engines.base import SynthesisResult, TTSEngine
from tests.conftest import FakeStorage


class FakeSTT:
    def __init__(self, transcript: str = "", error: Exception | None = None):
        self.transcript = transcript
        self.error = error
        self.calls: list[tuple[int, str, str]] = []

    def transcribe(self, audio: bytes, filename: str, content_type: str) -> Transcription:
        self.calls.append((len(audio), filename, content_type))
        if self.error:
            raise self.error
        return Transcription(self.transcript, "te-IN")


@pytest.fixture
def voice_client(client):
    def _make(stt: FakeSTT, **settings_overrides):
        client.app.dependency_overrides[get_speech_to_text] = lambda: stt
        if settings_overrides:
            settings = Settings(**settings_overrides)
            client.app.dependency_overrides[get_settings] = lambda: settings
        return client

    return _make


def _post(client, data: bytes = b"\x1aE\xdf\xa3webm", **form):
    return client.post("/api/v1/voice/navigate", files={"file": ("req.webm", data, "audio/webm")}, data=form)


class _StubEngine(TTSEngine):
    def synthesize(self, text: str) -> SynthesisResult:
        return SynthesisResult(audio=b"ID3stub", duration_ms=3000)


def _mark_ready(session_factory, book: str, chapter: int, voice: str = "te-espeak") -> None:
    """Store audio the way the batch pre-generator does (current text hashes, status ready)."""
    report = pregenerate(
        session_factory, get_settings(), FakeStorage(), _StubEngine(), voice, book=book, chapter=chapter
    )
    assert report.generated and not report.failed
    with session_factory() as db:
        assert all(a.status == AudioStatus.READY for a in db.scalars(select(AudioAsset)))


def test_navigate_resolves_telugu_request_and_returns_stored_audio(voice_client, session_factory, queue) -> None:
    _mark_ready(session_factory, "PSA", 23)
    stt = FakeSTT("కీర్తనలు ఇరవై మూడవ అధ్యాయం నాలుగవ వచనం")
    resp = _post(voice_client(stt))
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["transcript"].startswith("కీర్తనలు")
    assert body["reference"]["book_code"] == "PSA"
    assert (body["reference"]["chapter"], body["reference"]["verse"]) == (23, 4)
    assert body["available"] is True
    assert body["start_verse"] == 4
    audio = body["audio"]
    assert audio["complete"] is True
    assert [v["verse"] for v in audio["verses"]] == [1, 2, 3, 4, 5, 6]
    assert all(v["url"].startswith("http://phone-visible-host:9000/") for v in audio["verses"])
    assert queue.jobs == []  # stored audio only, nothing synthesised
    assert stt.calls == [(len(b"\x1aE\xdf\xa3webm"), "req.webm", "audio/webm")]


def test_navigate_english_chapter_defaults_to_first_verse(voice_client, session_factory) -> None:
    _mark_ready(session_factory, "JHN", 1)
    resp = _post(voice_client(FakeSTT("play John chapter one")))
    assert resp.status_code == 200
    assert resp.json()["start_verse"] == 1


def test_batch_only_mode_never_queues_synthesis(voice_client, queue) -> None:
    resp = _post(voice_client(FakeSTT("John 1:3"), tts_on_demand=False))
    assert resp.status_code == 200
    assert resp.json()["audio"]["verses"] == []  # nothing pre-generated yet
    assert queue.jobs == []


def test_navigate_chapter_without_text(voice_client) -> None:
    resp = _post(voice_client(FakeSTT("Romans 8 28")))
    assert resp.status_code == 200
    body = resp.json()
    assert body["reference"]["book_code"] == "ROM"
    assert body["available"] is False
    assert body["audio"] is None


@pytest.mark.parametrize("transcript", ["", "what is the weather", "Psalm 23 verse 40"])
def test_navigate_unrecognised(voice_client, transcript: str) -> None:
    resp = _post(voice_client(FakeSTT(transcript)))
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "reference_not_recognized"


def test_navigate_rejects_empty_and_oversized_uploads(voice_client) -> None:
    stt = FakeSTT("Psalm 23")
    assert _post(voice_client(stt), data=b"").json()["error"]["code"] == "empty_upload"
    resp = _post(voice_client(stt, voice_upload_max_bytes=10), data=b"x" * 11)
    assert resp.status_code == 413
    assert stt.calls == []


def test_navigate_stt_failure_maps_to_envelope(voice_client) -> None:
    resp = _post(voice_client(FakeSTT(error=SpeechToTextError("Speech service error (429)", status_code=503))))
    assert resp.status_code == 503
    assert resp.json()["error"]["code"] == "speech_service_error"


def test_navigate_without_key_is_503(client) -> None:
    settings = Settings(sarvam_api_key="")
    client.app.dependency_overrides[get_settings] = lambda: settings
    with pytest.raises(SpeechToTextError):
        SarvamSpeechToText(settings)


def test_sarvam_stt_request_shape(monkeypatch) -> None:
    monkeypatch.setattr(sarvam_stt, "to_wav_16k", lambda audio: b"RIFF....WAVE" + audio)
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["key"] = request.headers["api-subscription-key"]
        captured["body"] = request.content
        return httpx.Response(200, json={"request_id": "r", "transcript": " యోహాను 3 16 ", "language_code": "te-IN"})

    stt = SarvamSpeechToText(Settings(sarvam_api_key="k"), client=httpx.Client(transport=httpx.MockTransport(handler)))
    result = stt.transcribe(b"opus", "req.webm", "audio/webm")
    assert result == Transcription("యోహాను 3 16", "te-IN")
    assert captured["url"] == "https://api.sarvam.ai/speech-to-text"
    assert captured["key"] == "k"
    body = captured["body"]
    for part in (b'name="model"', b"saaras:v4", b'name="language_code"', b"te-IN", b'name="mode"',
                 b"transcribe", b'filename="request.wav"', b"audio/wav"):  # fmt: skip
        assert part in body


def test_sarvam_stt_strips_codec_params_without_ffmpeg(monkeypatch) -> None:
    """Vercel has no ffmpeg: the raw upload goes through, and Sarvam rejects 'audio/webm;codecs=opus'."""
    monkeypatch.setattr(sarvam_stt, "to_wav_16k", lambda audio: None)
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["body"] = request.content
        return httpx.Response(200, json={"transcript": "John 3 16", "language_code": "en-IN"})

    stt = SarvamSpeechToText(Settings(sarvam_api_key="k"), client=httpx.Client(transport=httpx.MockTransport(handler)))
    stt.transcribe(b"opus", "request.webm", "audio/webm;codecs=opus")
    assert b"Content-Type: audio/webm\r\n" in captured["body"]
    assert b"codecs" not in captured["body"]


@pytest.mark.parametrize(
    ("content_type", "filename", "expected"),
    [
        ("audio/webm;codecs=opus", "request.webm", "audio/webm"),
        ("audio/mp4; codecs=mp4a.40.2", "request.m4a", "audio/mp4"),
        ("audio/x-m4a", "a.m4a", "audio/mp4"),
        ("", "request.ogg", "audio/ogg"),
        ("application/octet-stream", "request.m4a", "audio/mp4"),
        (None, "noext", "application/octet-stream"),
    ],
)
def test_normalize_content_type(content_type, filename, expected) -> None:
    assert sarvam_stt.normalize_content_type(content_type, filename) == expected


def test_sarvam_stt_http_error(monkeypatch) -> None:
    monkeypatch.setattr(sarvam_stt, "to_wav_16k", lambda audio: None)
    transport = httpx.MockTransport(
        lambda _: httpx.Response(403, json={"error": {"message": "invalid key", "code": "invalid_api_key_error"}})
    )
    stt = SarvamSpeechToText(Settings(sarvam_api_key="k"), client=httpx.Client(transport=transport))
    with pytest.raises(SpeechToTextError) as exc:
        stt.transcribe(b"x", "a.webm", "audio/webm")
    assert exc.value.status_code == 503
    assert "invalid key" in exc.value.message
