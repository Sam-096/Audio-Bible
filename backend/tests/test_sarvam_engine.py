import base64
import json

import httpx
import pytest

from app.core.config import Settings
from app.services.voices import available_voices, get_voice
from app.workers.engines import sarvam
from app.workers.engines.base import TTSEngineError
from app.workers.engines.registry import EngineRegistry
from app.workers.engines.sarvam import SarvamTTSEngine


def _engine(handler, **kwargs) -> SarvamTTSEngine:
    client = httpx.Client(transport=httpx.MockTransport(handler))
    return SarvamTTSEngine("test-key", client=client, **kwargs)


@pytest.fixture
def fake_encode(monkeypatch):
    seen: list[bytes] = []

    def encode(audio: bytes) -> tuple[bytes, int]:
        seen.append(audio)
        return b"ID3mp3", 1234

    monkeypatch.setattr(sarvam, "encode_mp3", encode)
    return seen


def test_request_shape_and_decoding(fake_encode) -> None:
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["key"] = request.headers.get("api-subscription-key")
        captured["body"] = json.loads(request.content)
        return httpx.Response(200, json={"request_id": "r1", "audios": [base64.b64encode(b"RIFFwav").decode()]})

    result = _engine(handler, speaker="kavitha", pace=0.9).synthesize("యెహోవా నా కాపరి")

    assert captured["url"] == "https://api.sarvam.ai/text-to-speech"
    assert captured["key"] == "test-key"
    body = captured["body"]
    assert body["text"] == "యెహోవా నా కాపరి"
    assert body["language_code"] == "te-IN"
    assert body["model"] == "bulbul:v3"
    assert body["speaker"] == "kavitha"
    assert body["pace"] == 0.9
    assert body["output_audio_codec"] == "wav"
    assert body["enable_preprocessing"] is False
    assert "temperature" not in body
    assert fake_encode == [b"RIFFwav"]
    assert result.audio == b"ID3mp3" and result.duration_ms == 1234


@pytest.mark.parametrize(("status", "retryable"), [(400, False), (403, False), (422, False), (429, True), (500, True)])
def test_http_errors_map_to_retryability(status: int, retryable: bool, fake_encode) -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json={"error": {"message": "nope", "code": "some_error"}})

    with pytest.raises(TTSEngineError) as exc:
        _engine(handler).synthesize("పరీక్ష")
    assert exc.value.retryable is retryable
    assert "some_error" in str(exc.value)


def test_network_error_is_retryable(fake_encode) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down", request=request)

    with pytest.raises(TTSEngineError) as exc:
        _engine(handler).synthesize("పరీక్ష")
    assert exc.value.retryable


def test_malformed_response(fake_encode) -> None:
    with pytest.raises(TTSEngineError):
        _engine(lambda _: httpx.Response(200, json={"audios": ["%%%not-base64"]})).synthesize("అ")


def test_rejects_overlong_text(fake_encode) -> None:
    with pytest.raises(TTSEngineError) as exc:
        _engine(lambda _: httpx.Response(200)).synthesize("అ" * 2501)
    assert not exc.value.retryable


def test_requires_key() -> None:
    with pytest.raises(TTSEngineError):
        SarvamTTSEngine("")


def test_voice_enabled_and_default_only_with_key() -> None:
    without = Settings(sarvam_api_key="")
    assert without.sarvam_api_key is None
    assert without.tts_default_voice == "te-espeak"
    assert get_voice(without, "sarvam-te") is None

    with_key = Settings(sarvam_api_key="k", sarvam_tts_speaker="anand")
    assert with_key.tts_default_voice == "sarvam-te"
    voice = get_voice(with_key, "sarvam-te")
    assert voice is not None and voice.engine == "sarvam"
    assert {v.voice_id for v in available_voices(with_key)} >= {"te-espeak", "sarvam-te"}

    pinned = Settings(sarvam_api_key="k", tts_default_voice="te-espeak")
    assert pinned.tts_default_voice == "te-espeak"


def test_registry_builds_sarvam_engine() -> None:
    registry = EngineRegistry(Settings(sarvam_api_key="k", sarvam_temperature=""))
    engine = registry.for_voice("sarvam-te")
    assert isinstance(engine, SarvamTTSEngine)
    assert engine.speaker == "kavitha"
    registry.close()


def test_phrase_pauses_synthesise_each_phrase_and_join(monkeypatch) -> None:
    sent: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content)["text"])
        return httpx.Response(200, json={"audios": [base64.b64encode(b"wav:" + sent[-1].encode()).decode()]})

    joined: dict = {}

    def fake_phrases(parts):
        joined["parts"] = parts
        return b"mp3", 4321

    monkeypatch.setattr(sarvam, "encode_phrases", fake_phrases)
    engine = _engine(handler, phrase_pauses=True)
    result = engine.synthesize("యెహోవా నా కాపరి; నాకు లేమి కలుగదు.")
    assert sent == ["యెహోవా నా కాపరి;", "నాకు లేమి కలుగదు."]
    assert [pause for _, pause in joined["parts"]] == [550, 0]
    assert result.audio == b"mp3" and result.duration_ms == 4321


def test_phrase_pauses_single_phrase_uses_one_request(fake_encode) -> None:
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        return httpx.Response(200, json={"audios": [base64.b64encode(b"wav").decode()]})

    _engine(handler, phrase_pauses=True).synthesize("ఒకే వాక్యము")
    assert len(calls) == 1
