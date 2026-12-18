"""Sarvam AI speech-to-text (Saaras) for short voice-navigation requests.

API: ``POST https://api.sarvam.ai/speech-to-text`` (multipart: ``file``, ``model``, ``mode``,
``language_code``), header ``api-subscription-key``. Synchronous endpoint: audio under 30 s.
Response: ``{"request_id", "transcript", "language_code"}``.
Docs: https://docs.sarvam.ai/api-reference-docs/speech-to-text/transcribe

Uploads from phones arrive as WebM/Opus (Android WebView) or MP4/AAC (iOS). Sarvam accepts both,
but we transcode to 16 kHz mono WAV (Sarvam's recommended rate) and cap the length at 29 s with
ffmpeg when it's available, which makes every client's audio look the same to the API.
"""

import logging
import shutil
import subprocess
from dataclasses import dataclass
from functools import lru_cache
from typing import Protocol

import httpx

from app.core.config import Settings, get_settings
from app.core.errors import AppError

logger = logging.getLogger(__name__)

MAX_SECONDS = 29


class SpeechToTextError(AppError):
    status_code = 502
    code = "speech_service_error"

    def __init__(self, message: str, *, status_code: int = 502):
        code = "speech_not_configured" if status_code == 503 and "SARVAM_API_KEY" in message else None
        super().__init__(message, code=code, status_code=status_code)


@dataclass(frozen=True)
class Transcription:
    transcript: str
    language_code: str | None


class SpeechToText(Protocol):
    def transcribe(self, audio: bytes, filename: str, content_type: str) -> Transcription: ...


# Sarvam matches the multipart part's Content-Type exactly, so "audio/webm;codecs=opus" (what
# browsers' MediaRecorder reports) is rejected while "audio/webm" is fine. Strip parameters and
# normalise aliases; fall back on the file extension when the client sent nothing useful.
_MIME_ALIASES = {
    "audio/x-m4a": "audio/mp4",
    "audio/m4a": "audio/mp4",
    "video/webm": "audio/webm",
    "video/mp4": "audio/mp4",
    "audio/opus": "audio/ogg",
}
_EXT_MIME = {
    "webm": "audio/webm", "ogg": "audio/ogg", "oga": "audio/ogg", "opus": "audio/ogg",
    "m4a": "audio/mp4", "mp4": "audio/mp4", "aac": "audio/aac", "mp3": "audio/mpeg",
    "wav": "audio/wav", "flac": "audio/flac", "amr": "audio/amr",
}  # fmt: skip


def normalize_content_type(content_type: str | None, filename: str | None) -> str:
    base = (content_type or "").split(";", 1)[0].strip().lower()
    base = _MIME_ALIASES.get(base, base)
    if not base or base == "application/octet-stream":
        ext = (filename or "").rsplit(".", 1)[-1].lower() if "." in (filename or "") else ""
        base = _EXT_MIME.get(ext, "application/octet-stream")
    return base


def to_wav_16k(audio: bytes) -> bytes | None:
    """Best-effort transcode to 16 kHz mono WAV (<= 29 s). None if ffmpeg is missing or fails."""
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        return None
    try:
        proc = subprocess.run(
            [ffmpeg, "-hide_banner", "-loglevel", "error", "-i", "pipe:0",
             "-t", str(MAX_SECONDS), "-ac", "1", "-ar", "16000", "-f", "wav", "pipe:1"],
            input=audio, capture_output=True, timeout=30, check=False,
        )  # fmt: skip
    except (OSError, subprocess.TimeoutExpired):
        return None
    if proc.returncode != 0 or len(proc.stdout) <= 44:  # 44 = bare WAV header
        logger.info("ffmpeg could not decode voice upload: %s", proc.stderr.decode(errors="replace")[:200])
        return None
    return proc.stdout


class SarvamSpeechToText:
    def __init__(self, settings: Settings, client: httpx.Client | None = None):
        if not settings.sarvam_api_key:
            raise SpeechToTextError("Voice navigation needs SARVAM_API_KEY on the server", status_code=503)
        self.settings = settings
        self.client = client or httpx.Client(timeout=settings.sarvam_stt_timeout_seconds)
        self._headers = {"api-subscription-key": settings.sarvam_api_key}

    def transcribe(self, audio: bytes, filename: str, content_type: str) -> Transcription:
        wav = to_wav_16k(audio)
        if wav is not None:
            audio, filename, content_type = wav, "request.wav", "audio/wav"
        else:
            content_type = normalize_content_type(content_type, filename)
        data = {"model": self.settings.sarvam_stt_model, "language_code": self.settings.sarvam_stt_language}
        if self.settings.sarvam_stt_model.startswith("saaras"):
            data["mode"] = "transcribe"  # native script, not translated to English
        try:
            resp = self.client.post(
                self.settings.sarvam_stt_url,
                headers=self._headers,
                data=data,
                files={"file": (filename, audio, content_type)},
            )
        except httpx.HTTPError as exc:
            raise SpeechToTextError(f"Speech service unreachable: {exc}", status_code=502) from exc
        if resp.status_code >= 400:
            try:
                detail = resp.json().get("error", {}).get("message", "")
            except ValueError:
                detail = resp.text[:200]
            logger.warning("Sarvam STT %s: %s", resp.status_code, detail)
            status = 503 if resp.status_code in (401, 403, 429) else 502
            raise SpeechToTextError(f"Speech service error ({resp.status_code}): {detail}"[:300], status_code=status)
        try:
            body = resp.json()
            return Transcription(transcript=str(body["transcript"]).strip(), language_code=body.get("language_code"))
        except (ValueError, KeyError) as exc:
            raise SpeechToTextError("Unexpected speech service response") from exc


@lru_cache
def _cached_stt(api_key: str) -> SarvamSpeechToText:
    return SarvamSpeechToText(get_settings())


def get_speech_to_text() -> SpeechToText:
    """FastAPI dependency (overridden in tests)."""
    settings = get_settings()
    if not settings.sarvam_api_key:
        raise SpeechToTextError("Voice navigation needs SARVAM_API_KEY on the server", status_code=503)
    return _cached_stt(settings.sarvam_api_key)
