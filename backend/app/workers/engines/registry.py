"""Builds (and caches) the engine for a voice."""

from collections.abc import Callable

from app.core.config import Settings
from app.services.voices import Voice, get_voice
from app.workers.engines.base import TTSEngine, TTSEngineError


def _espeak(voice: Voice, settings: Settings) -> TTSEngine:
    from app.workers.engines.espeak import EspeakEngine

    return EspeakEngine(voice=voice.options.get("voice", "te"), speed_wpm=settings.espeak_speed_wpm)


def _http(voice: Voice, settings: Settings) -> TTSEngine:
    from app.workers.engines.http_engine import HttpTTSEngine

    if not settings.tts_http_url:
        raise TTSEngineError("TTS_HTTP_URL is not configured", retryable=False)
    return HttpTTSEngine(
        settings.tts_http_url,
        model=voice.options["model"],
        voice=voice.options["voice"],
        api_key=settings.tts_http_api_key,
        timeout=settings.tts_http_timeout_seconds,
    )


def _sarvam(voice: Voice, settings: Settings) -> TTSEngine:
    from app.workers.engines.sarvam import SarvamTTSEngine

    if not settings.sarvam_api_key:
        raise TTSEngineError("SARVAM_API_KEY is not configured", retryable=False)
    return SarvamTTSEngine(
        settings.sarvam_api_key,
        model=voice.options["model"],  # SARVAM_TTS_MODEL
        speaker=voice.options.get("speaker") or None,  # SARVAM_TTS_SPEAKER
        pace=settings.sarvam_pace,
        sample_rate=settings.sarvam_sample_rate,
        temperature=settings.sarvam_temperature,
        url=settings.sarvam_api_url,
        timeout=settings.sarvam_timeout_seconds,
        phrase_pauses=settings.sarvam_phrase_pauses,
    )


ENGINE_FACTORIES: dict[str, Callable[[Voice, Settings], TTSEngine]] = {
    "espeak": _espeak,
    "http": _http,
    "sarvam": _sarvam,
}


class EngineRegistry:
    def __init__(self, settings: Settings):
        self.settings = settings
        self._engines: dict[str, TTSEngine] = {}

    def for_voice(self, voice_id: str) -> TTSEngine:
        if voice_id not in self._engines:
            voice = get_voice(self.settings, voice_id)
            if voice is None:
                raise TTSEngineError(f"Voice {voice_id!r} is not enabled", retryable=False)
            factory = ENGINE_FACTORIES.get(voice.engine)
            if factory is None:
                raise TTSEngineError(f"No engine registered as {voice.engine!r}", retryable=False)
            self._engines[voice_id] = factory(voice, self.settings)
        return self._engines[voice_id]

    def close(self) -> None:
        for engine in self._engines.values():
            engine.close()
        self._engines.clear()
