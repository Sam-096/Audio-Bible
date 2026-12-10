"""Catalogue of voices. A voice binds a public ``voice_id`` to a TTS engine + engine options."""

from dataclasses import dataclass, field

from app.core.config import Settings


@dataclass(frozen=True)
class Voice:
    voice_id: str
    name: str
    engine: str  # key into app.workers.engines.registry
    language: str = "te"
    description: str = ""
    options: dict[str, str] = field(default_factory=dict)


def available_voices(settings: Settings) -> list[Voice]:
    voices = [
        Voice(
            voice_id="te-espeak",
            name="eSpeak NG (Telugu)",
            engine="espeak",
            description="Fully offline formant synthesiser. Robotic, but zero setup — good for demos.",
            options={"voice": "te"},
        )
    ]
    if settings.tts_http_url:
        voices.append(
            Voice(
                voice_id="te-neural",
                name=f"Neural Telugu ({settings.tts_http_model})",
                engine="http",
                description="Self-hosted open-source neural TTS behind an OpenAI-compatible endpoint.",
                options={"model": settings.tts_http_model, "voice": settings.tts_http_voice},
            )
        )
    return voices


def get_voice(settings: Settings, voice_id: str) -> Voice | None:
    return next((v for v in available_voices(settings) if v.voice_id == voice_id), None)
