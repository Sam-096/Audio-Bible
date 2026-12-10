"""eSpeak NG engine — open source, fully offline, ships a Telugu voice (``-v te``)."""

import subprocess

from app.workers.engines.audio_utils import encode_mp3, require_binary
from app.workers.engines.base import SynthesisResult, TTSEngine, TTSEngineError


class EspeakEngine(TTSEngine):
    engine_id = "espeak"

    def __init__(self, voice: str = "te", speed_wpm: int = 140):
        self.voice = voice
        self.speed_wpm = speed_wpm
        self.binary = require_binary("espeak-ng")

    def synthesize(self, text: str) -> SynthesisResult:
        proc = subprocess.run(
            [self.binary, "-v", self.voice, "-s", str(self.speed_wpm), "--stdin", "--stdout"],
            input=text.encode("utf-8"),
            capture_output=True,
            timeout=120,
            check=False,
        )
        if proc.returncode != 0 or not proc.stdout:
            raise TTSEngineError(f"espeak-ng failed: {proc.stderr.decode(errors='replace')[:500]}")
        mp3, duration_ms = encode_mp3(proc.stdout)
        return SynthesisResult(audio=mp3, duration_ms=duration_ms)
