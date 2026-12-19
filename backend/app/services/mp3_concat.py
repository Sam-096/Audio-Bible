"""Join verse MP3s into one continuous chapter MP3, in pure Python (no ffmpeg on serverless).

Every verse file is encoded by ``encode_mp3`` with the same settings (mono, 24 kHz, 64 kbps CBR),
so their MPEG frames can be laid end to end. Per file we drop the ID3 tags and the LAME
Xing/Info header frame (it describes that one file: a player would trust its frame count and
stop early), then join the audio frames with a short run of silent frames between verses,
because each verse's trailing silence was trimmed at encode time.

Timings come from counting frames (each frame is a fixed number of samples), so verse start
times are exact for seeking and highlighting, with no drift across a long chapter.
"""

from dataclasses import dataclass

# MPEG version bits -> (sample rates by index, samples per Layer III frame)
_SAMPLE_RATES = {
    0b11: (44100, 48000, 32000),  # MPEG-1
    0b10: (22050, 24000, 16000),  # MPEG-2
    0b00: (11025, 12000, 8000),  # MPEG-2.5
}
_L3_BITRATES_V1 = (0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320)
_L3_BITRATES_V2 = (0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160)


class Mp3FormatError(ValueError):
    pass


@dataclass(frozen=True)
class _Frame:
    offset: int
    length: int
    header: bytes
    sample_rate: int
    samples: int
    mono: bool
    version: int


@dataclass(frozen=True)
class VerseTiming:
    verse: int
    start_ms: int
    duration_ms: int


@dataclass(frozen=True)
class ChapterMp3:
    data: bytes
    duration_ms: int
    verses: list[VerseTiming]


def _parse_header(buf: bytes, i: int) -> _Frame | None:
    if i + 4 > len(buf) or buf[i] != 0xFF or (buf[i + 1] & 0xE0) != 0xE0:
        return None
    version = (buf[i + 1] >> 3) & 0b11
    layer = (buf[i + 1] >> 1) & 0b11
    bitrate_idx = buf[i + 2] >> 4
    sr_idx = (buf[i + 2] >> 2) & 0b11
    padding = (buf[i + 2] >> 1) & 1
    mono = (buf[i + 3] >> 6) == 0b11
    if version == 0b01 or layer != 0b01 or bitrate_idx in (0, 15) or sr_idx == 3:
        return None  # reserved values, not Layer III, or free-format
    sample_rate = _SAMPLE_RATES[version][sr_idx]
    if version == 0b11:
        bitrate = _L3_BITRATES_V1[bitrate_idx] * 1000
        samples, coeff = 1152, 144
    else:
        bitrate = _L3_BITRATES_V2[bitrate_idx] * 1000
        samples, coeff = 576, 72
    length = coeff * bitrate // sample_rate + padding
    return _Frame(i, length, bytes(buf[i : i + 4]), sample_rate, samples, mono, version)


def _is_info_frame(buf: bytes, f: _Frame) -> bool:
    """LAME/Xing ("Xing"/"Info") or Fraunhofer ("VBRI") header frame: metadata, not audio."""
    side = (17 if f.mono else 32) if f.version == 0b11 else (9 if f.mono else 17)
    tag = buf[f.offset + 4 + side : f.offset + 8 + side]
    return tag in (b"Xing", b"Info") or buf[f.offset + 36 : f.offset + 40] == b"VBRI"


def _skip_id3v2(buf: bytes) -> int:
    i = 0
    while buf[i : i + 3] == b"ID3" and len(buf) >= i + 10:
        size = (buf[i + 6] << 21) | (buf[i + 7] << 14) | (buf[i + 8] << 7) | buf[i + 9]
        footer = 10 if buf[i + 5] & 0x10 else 0
        i += 10 + size + footer
    return i


def audio_frames(buf: bytes) -> list[_Frame]:
    """Audio frames of one MP3 file, tags and the info frame removed."""
    end = len(buf)
    if end >= 128 and buf[end - 128 : end - 125] == b"TAG":
        end -= 128  # ID3v1
    view = buf[:end]
    i = _skip_id3v2(view)
    frames: list[_Frame] = []
    while i + 4 <= end:
        f = _parse_header(view, i)
        if f is None or f.offset + f.length > end:
            if frames and f is not None:
                break  # truncated last frame: drop it
            i += 1  # junk between frames: resynchronise
            continue
        frames.append(f)
        i += f.length
    if frames and _is_info_frame(view, frames[0]):
        frames = frames[1:]
    if not frames:
        raise Mp3FormatError("no MP3 audio frames found")
    return frames


def _silent_frame(template: _Frame) -> bytes:
    """A frame of digital silence with the same format: zeroed side info decodes to all zeros."""
    header = bytearray(template.header)
    header[1] |= 0x01  # no CRC
    header[2] &= ~0x02 & 0xFF  # no padding
    unpadded = template.length - ((template.header[2] >> 1) & 1)
    return bytes(header) + bytes(unpadded - 4)


def concat_verses(verses: list[tuple[int, bytes]], *, gap_ms: int = 700) -> ChapterMp3:
    """Join ``(verse_number, mp3_bytes)`` in order, with ``gap_ms`` of silence between verses."""
    if not verses:
        raise Mp3FormatError("no verses to join")
    parsed = [(n, data, audio_frames(data)) for n, data in verses]
    first = parsed[0][2][0]
    fmt = (first.sample_rate, first.mono, first.version)
    for n, _, frames in parsed:
        f = frames[0]
        if (f.sample_rate, f.mono, f.version) != fmt:
            raise Mp3FormatError(f"verse {n} has a different audio format; cannot join")

    sr, spf = first.sample_rate, first.samples
    silence = _silent_frame(first)
    gap_frames = round(gap_ms / 1000 * sr / spf) if len(parsed) > 1 else 0

    out = bytearray()
    timings: list[VerseTiming] = []
    samples = 0
    for idx, (n, data, frames) in enumerate(parsed):
        if idx and gap_frames:
            out += silence * gap_frames
            samples += gap_frames * spf
        start = samples
        for f in frames:
            out += data[f.offset : f.offset + f.length]
        samples += len(frames) * spf
        timings.append(VerseTiming(verse=n, start_ms=start * 1000 // sr, duration_ms=(samples - start) * 1000 // sr))
    return ChapterMp3(data=bytes(out), duration_ms=samples * 1000 // sr, verses=timings)
