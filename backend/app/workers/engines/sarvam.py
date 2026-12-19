"""Sarvam AI "Bulbul" text-to-speech: natural, native Telugu pronunciation (hosted API).

API: ``POST https://api.sarvam.ai/text-to-speech`` with header ``api-subscription-key``.
Request: ``{"text", "language_code": "te-IN", "model", "speaker", "pace", ...}`` (max 2,500 chars).
Response: ``{"request_id", "audios": [<base64 audio>]}``; errors ``{"error": {"message", "code"}}``.
Docs: https://docs.sarvam.ai/api-reference-docs/text-to-speech/convert

We request WAV and transcode with ffmpeg like every other engine, so all stored audio is uniform
mono MP3 with an exact, measured duration.
"""

import base64
import binascii

import httpx

from app.services.telugu_normalizer import split_phrases
from app.workers.engines.audio_utils import encode_mp3, encode_phrases
from app.workers.engines.base import SynthesisResult, TTSEngine, TTSEngineError

DEFAULT_URL = "https://api.sarvam.ai/text-to-speech"
MAX_CHARS = 2500
# 400 bad params, 403 bad key / no access, 404 unknown dict_id, 422 unprocessable: retrying won't help.
_PERMANENT = {400, 401, 403, 404, 422}


class SarvamTTSEngine(TTSEngine):
    engine_id = "sarvam"

    def __init__(
        self,
        api_key: str,
        *,
        model: str = "bulbul:v3",
        speaker: str | None = None,
        language_code: str = "te-IN",
        pace: float = 1.0,
        sample_rate: int = 24000,
        temperature: float | None = None,
        url: str = DEFAULT_URL,
        timeout: float = 60.0,
        client: httpx.Client | None = None,
        phrase_pauses: bool = False,
    ):
        if not api_key:
            raise TTSEngineError("SARVAM_API_KEY is not configured", retryable=False)
        if not 0.5 <= pace <= 2.0:
            raise TTSEngineError(f"SARVAM_PACE must be 0.5-2.0, got {pace}", retryable=False)
        self.url = url
        self.model = model
        self.speaker = speaker or None
        self.language_code = language_code
        self.pace = pace
        self.sample_rate = sample_rate
        self.temperature = temperature
        self.client = client or httpx.Client(timeout=timeout)
        self._headers = {"api-subscription-key": api_key}
        # Synthesise phrase by phrase and set real pauses at punctuation (see split_phrases):
        # the model alone runs commas and full stops together. Same characters billed.
        self.phrase_pauses = phrase_pauses

    def build_payload(self, text: str) -> dict:
        payload: dict = {
            "text": text,
            "language_code": self.language_code,
            "model": self.model,
            "pace": self.pace,
            "speech_sample_rate": self.sample_rate,
            "output_audio_codec": "wav",
            # Numbers are already spelled out in Telugu by our normaliser.
            "enable_preprocessing": False,
        }
        if self.speaker:
            payload["speaker"] = self.speaker
        if self.temperature is not None:
            payload["temperature"] = self.temperature
        return payload

    def synthesize(self, text: str) -> SynthesisResult:
        text = text.strip()
        if not text:
            raise TTSEngineError("Empty text", retryable=False)
        if len(text) > MAX_CHARS:
            raise TTSEngineError(f"Text is {len(text)} chars; Sarvam accepts at most {MAX_CHARS}", retryable=False)
        phrases = split_phrases(text) if self.phrase_pauses else []
        if len(phrases) > 1:
            mp3, duration_ms = encode_phrases([(self._request_wav(p), pause) for p, pause in phrases])
            return SynthesisResult(audio=mp3, duration_ms=duration_ms)
        mp3, duration_ms = encode_mp3(self._request_wav(text))
        return SynthesisResult(audio=mp3, duration_ms=duration_ms)

    def _request_wav(self, text: str) -> bytes:
        try:
            resp = self.client.post(self.url, json=self.build_payload(text), headers=self._headers)
        except httpx.HTTPError as exc:
            raise TTSEngineError(f"Sarvam API unreachable: {exc}") from exc

        if resp.status_code >= 400:
            raise TTSEngineError(
                f"Sarvam API {resp.status_code}: {_error_message(resp)}",
                retryable=resp.status_code not in _PERMANENT,  # 429 quota/rate limit, 5xx
            )

        try:
            audios = resp.json()["audios"]
            wav = b"".join(base64.b64decode(chunk, validate=True) for chunk in audios)
        except (ValueError, KeyError, TypeError, binascii.Error) as exc:
            raise TTSEngineError(f"Unexpected Sarvam response: {resp.text[:200]}") from exc
        if not wav:
            raise TTSEngineError("Sarvam returned no audio")
        return wav

    def close(self) -> None:
        self.client.close()


def _error_message(resp: httpx.Response) -> str:
    try:
        err = resp.json().get("error") or {}
        return f"{err.get('code', 'error')}: {err.get('message', '')}"[:300]
    except ValueError:
        return resp.text[:300]
