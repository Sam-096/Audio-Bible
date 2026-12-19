"""ffmpeg helpers: normalise any engine output to mono MP3 and measure its exact duration."""

import shutil
import subprocess

from app.workers.engines.base import TTSEngineError

MP3_BITRATE = "64k"
SAMPLE_RATE = 24000
_BYTES_PER_SAMPLE = 2  # s16le mono


def require_binary(name: str) -> str:
    path = shutil.which(name)
    if path is None:
        raise TTSEngineError(f"'{name}' is not installed or not on PATH", retryable=False)
    return path


def _ffmpeg(args: list[str], data: bytes) -> bytes:
    proc = subprocess.run(
        [require_binary("ffmpeg"), "-hide_banner", "-loglevel", "error", *args],
        input=data,
        capture_output=True,
        timeout=120,
        check=False,
    )
    if proc.returncode != 0 or not proc.stdout:
        raise TTSEngineError(f"ffmpeg failed: {proc.stderr.decode(errors='replace')[:500]}")
    return proc.stdout


_TRIM_END = "areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse"
_TRIM_BOTH = "silenceremove=start_periods=1:start_threshold=-50dB," + _TRIM_END


def _to_pcm(audio: bytes, trim: str) -> bytes:
    return _ffmpeg(
        ["-i", "pipe:0", "-af", trim, "-ac", "1", "-ar", str(SAMPLE_RATE), "-f", "s16le", "pipe:1"],
        audio,
    )


def silence_pcm(ms: int) -> bytes:
    return bytes(round(SAMPLE_RATE * ms / 1000) * _BYTES_PER_SAMPLE)


def encode_mp3(audio: bytes) -> tuple[bytes, int]:
    """Transcode any ffmpeg-readable audio to mono MP3, trimming trailing silence.

    Decodes to raw PCM first, which gives an exact duration (MP3 streamed through a
    pipe has no reliable duration metadata), then encodes that PCM to MP3.
    Returns ``(mp3_bytes, duration_ms)``.
    """
    return _pcm_to_mp3(_to_pcm(audio, _TRIM_END))


def encode_phrases(parts: list[tuple[bytes, int]]) -> tuple[bytes, int]:
    """Join separately synthesised phrases into one MP3: ``(audio, pause_ms_after)`` each.

    Each phrase's own leading/trailing silence is trimmed so the pauses are exactly what the
    punctuation asks for, not whatever the TTS model happened to leave.
    """
    pcm = b"".join(_to_pcm(audio, _TRIM_BOTH) + silence_pcm(pause) for audio, pause in parts)
    return _pcm_to_mp3(pcm)


def _pcm_to_mp3(pcm: bytes) -> tuple[bytes, int]:
    duration_ms = round(len(pcm) / (_BYTES_PER_SAMPLE * SAMPLE_RATE) * 1000)
    mp3 = _ffmpeg(
        [
            "-f", "s16le", "-ac", "1", "-ar", str(SAMPLE_RATE), "-i", "pipe:0",
            "-codec:a", "libmp3lame", "-b:a", MP3_BITRATE, "-f", "mp3", "pipe:1",
        ],
        pcm,
    )  # fmt: skip
    return mp3, duration_ms
