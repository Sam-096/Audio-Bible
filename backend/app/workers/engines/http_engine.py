"""Remote neural TTS over HTTP.

Targets the de-facto standard OpenAI-compatible ``POST /v1/audio/speech`` contract, which most
self-hosted open-source TTS servers expose. Run your Telugu model (e.g. Svara TTS) behind such a
server and point ``TTS_HTTP_URL`` at it — the worker stays model-agnostic and GPU-free.
"""

import httpx

from app.workers.engines.audio_utils import encode_mp3
from app.workers.engines.base import SynthesisResult, TTSEngine, TTSEngineError


class HttpTTSEngine(TTSEngine):
    engine_id = "http"

    def __init__(self, url: str, *, model: str, voice: str, api_key: str | None, timeout: float):
        headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        self.url = url
        self.model = model
        self.voice = voice
        self.client = httpx.Client(timeout=timeout, headers=headers)

    def synthesize(self, text: str) -> SynthesisResult:
        try:
            resp = self.client.post(
                self.url,
                json={"model": self.model, "input": text, "voice": self.voice, "response_format": "wav"},
            )
        except httpx.HTTPError as exc:
            raise TTSEngineError(f"TTS server unreachable: {exc}") from exc
        if resp.status_code >= 400:
            raise TTSEngineError(
                f"TTS server returned {resp.status_code}: {resp.text[:300]}",
                retryable=resp.status_code >= 500 or resp.status_code == 429,
            )
        mp3, duration_ms = encode_mp3(resp.content)
        return SynthesisResult(audio=mp3, duration_ms=duration_ms)

    def close(self) -> None:
        self.client.close()
