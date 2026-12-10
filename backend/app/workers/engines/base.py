"""Pluggable TTS engine interface.

To add an engine (e.g. an in-process Svara / Indic Parler-TTS / VITS model):
  1. subclass ``TTSEngine`` and implement ``synthesize`` returning MP3 bytes + duration,
  2. register a factory in ``app/workers/engines/registry.py``,
  3. expose a voice for it in ``app/services/voices.py``.
"""

from abc import ABC, abstractmethod
from dataclasses import dataclass


class TTSEngineError(RuntimeError):
    """Synthesis failed. ``retryable`` hints whether trying again may help."""

    def __init__(self, message: str, *, retryable: bool = True):
        super().__init__(message)
        self.retryable = retryable


@dataclass(frozen=True)
class SynthesisResult:
    audio: bytes  # MP3
    duration_ms: int
    content_type: str = "audio/mpeg"


class TTSEngine(ABC):
    engine_id: str = "base"

    @abstractmethod
    def synthesize(self, text: str) -> SynthesisResult:
        """Synthesize already-normalised Telugu text to MP3."""

    def close(self) -> None:  # noqa: B027 - optional hook
        """Release model weights / HTTP pools."""
