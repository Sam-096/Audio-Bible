"""Whole-chapter audio: MP3 joining, the stored manifest, and chunked serving."""

import pytest
from sqlalchemy import select

from app.api.routes import audio as audio_routes
from app.models import AudioAsset
from app.services import chapter_audio
from app.services.chapter_audio import id3_manifest_tag, read_manifest_tag
from app.services.mp3_concat import Mp3FormatError, audio_frames, concat_verses
from tests.test_api import _mark_ready

# MPEG-2 Layer III, 64 kbps, 24 kHz, mono, no CRC: 192-byte frames of 576 samples (24 ms).
HEADER = bytes([0xFF, 0xF3, 0x84, 0xC0])
FRAME_LEN = 192


def frame(fill: int) -> bytes:
    return HEADER + bytes([fill]) * (FRAME_LEN - 4)


def info_frame() -> bytes:
    body = bytearray(FRAME_LEN - 4)
    body[9:13] = b"Info"  # after the 9-byte MPEG-2 mono side info
    return HEADER + bytes(body)


def id3v2(payload_len: int = 20) -> bytes:
    return b"ID3\x04\x00\x00" + bytes([0, 0, 0, payload_len]) + b"x" * payload_len


def verse_mp3(n_frames: int, fill: int) -> bytes:
    return id3v2() + info_frame() + b"".join(frame(fill) for _ in range(n_frames)) + b"TAG" + bytes(125)


def test_audio_frames_strips_tags_and_info_frame() -> None:
    frames = audio_frames(verse_mp3(10, 7))
    assert len(frames) == 10
    assert all(f.sample_rate == 24000 and f.samples == 576 and f.mono for f in frames)


def test_audio_frames_resyncs_over_junk_and_drops_truncated_tail() -> None:
    data = frame(1) + b"junk" + frame(2) + frame(3)[:50]
    assert len(audio_frames(data)) == 2


def test_audio_frames_rejects_non_mp3() -> None:
    try:
        audio_frames(b"not audio at all" * 20)
    except Mp3FormatError:
        return
    raise AssertionError("expected Mp3FormatError")


def test_concat_joins_with_silence_and_exact_timings() -> None:
    joined = concat_verses([(1, verse_mp3(50, 1)), (2, verse_mp3(25, 2)), (3, verse_mp3(10, 3))], gap_ms=720)
    gap = 30  # 720 ms / 24 ms per frame
    assert len(joined.data) == (50 + 25 + 10 + 2 * gap) * FRAME_LEN
    assert [(t.verse, t.start_ms, t.duration_ms) for t in joined.verses] == [
        (1, 0, 1200),
        (2, 1200 + 720, 600),
        (3, 1200 + 720 + 600 + 720, 240),
    ]
    assert joined.duration_ms == (50 + 25 + 10 + 2 * gap) * 24
    # No tags or info frames survive, and the gap frames are silent (zeroed body).
    assert b"ID3" not in joined.data and b"TAG" not in joined.data and b"Info" not in joined.data
    gap_start = 50 * FRAME_LEN
    assert joined.data[gap_start : gap_start + 4] == HEADER
    assert set(joined.data[gap_start + 4 : gap_start + FRAME_LEN]) == {0}


def test_concat_refuses_mixed_formats() -> None:
    other = bytes([0xFF, 0xF3, 0x88, 0xC0])  # 22.05 kHz
    odd = other + bytes(205)
    try:
        concat_verses([(1, verse_mp3(5, 1)), (2, odd * 3)])
    except Mp3FormatError:
        return
    raise AssertionError("expected Mp3FormatError")


def _ready_chapter(client, session_factory, storage, frames_per_verse: int = 20) -> None:
    client.get("/api/v1/audio/PSA/23")
    with session_factory() as db:
        for asset in db.scalars(select(AudioAsset)):
            _mark_ready(db, asset)
            storage.objects[asset.minio_object_key] = verse_mp3(frames_per_verse, asset.verse)
        db.commit()


def test_playlist_carries_whole_chapter_once_complete(client, session_factory, storage) -> None:
    pending = client.get("/api/v1/audio/PSA/23").json()
    assert pending["chapter_file"] is None

    _ready_chapter(client, session_factory, storage)
    body = client.get("/api/v1/audio/PSA/23").json()
    ch = body["chapter_file"]
    assert ch is not None and body["complete"] is True
    assert [v["verse"] for v in ch["verses"]] == [1, 2, 3, 4, 5, 6]
    assert ch["verses"][0]["start_ms"] == 0
    assert all(
        b["start_ms"] > a["start_ms"] + a["duration_ms"] for a, b in zip(ch["verses"], ch["verses"][1:], strict=False)
    )
    assert ch["cache_key"].startswith("telugu-bible/PSA/23/chapter_te-espeak.mp3#")
    stored = storage.objects["telugu-bible/PSA/23/chapter_te-espeak.mp3"]
    assert len(stored) == ch["size"]
    manifest, tag_len = read_manifest_tag(stored)
    assert manifest["version"] == ch["cache_key"].split("#")[1]
    assert manifest["verses"] == ch["verses"]
    assert stored[tag_len : tag_len + 4] == HEADER  # audio frames follow the tag directly
    assert not any(k.endswith(".json") for k in storage.objects)  # bucket takes audio only


def test_chapter_is_built_once_and_rebuilt_when_audio_changes(client, session_factory, storage, monkeypatch) -> None:
    _ready_chapter(client, session_factory, storage)
    first = client.get("/api/v1/audio/PSA/23").json()["chapter_file"]
    key = "telugu-bible/PSA/23/chapter_te-espeak.mp3"
    marked = storage.objects[key] + b"untouched"
    storage.objects[key] = marked
    again = client.get("/api/v1/audio/PSA/23").json()["chapter_file"]
    assert again["cache_key"] == first["cache_key"] and again["verses"] == first["verses"]
    assert storage.objects[key] == marked  # manifest matched: not rebuilt

    # Any change to the version inputs (a verse's audio hash, the gap, the join revision) rebuilds.
    monkeypatch.setattr(chapter_audio, "CHAPTER_REVISION", "test-next")
    rebuilt = client.get("/api/v1/audio/PSA/23").json()["chapter_file"]
    assert rebuilt["cache_key"] != first["cache_key"]
    assert storage.objects[key] != marked


def test_missing_verse_file_means_no_chapter_but_verses_still_play(client, session_factory, storage) -> None:
    _ready_chapter(client, session_factory, storage)
    del storage.objects["telugu-bible/PSA/23/4_te-espeak.mp3"]
    body = client.get("/api/v1/audio/PSA/23").json()
    assert body["chapter_file"] is None
    assert body["complete"] is True and all(v["url"] for v in body["verses"])


def test_single_verse_endpoint_never_builds_a_chapter(client, session_factory, storage) -> None:
    _ready_chapter(client, session_factory, storage)
    assert client.get("/api/v1/audio/PSA/23/1").json()["chapter_file"] is None


def test_chapter_proxy_url_and_chunked_ranges(client, session_factory, storage, settings, monkeypatch) -> None:
    monkeypatch.setattr(settings, "audio_proxy", True)
    monkeypatch.setattr(audio_routes, "MAX_CHUNK_BYTES", 1000)
    _ready_chapter(client, session_factory, storage)
    ch = client.get("/api/v1/audio/PSA/23").json()["chapter_file"]
    assert ch["url"].startswith("http://testserver/api/v1/audio/files/PSA/23/chapter_te-espeak.mp3?v=")
    path = ch["url"].removeprefix("http://testserver")

    whole = client.get(path)  # larger than one chunk: a 206 with the first chunk
    assert whole.status_code == 206 and len(whole.content) == 1000
    assert whole.headers["content-range"] == f"bytes 0-999/{ch['size']}"

    got = b""
    while len(got) < ch["size"]:
        part = client.get(path, headers={"Range": f"bytes={len(got)}-"})
        assert part.status_code == 206
        got += part.content
    assert got == storage.objects["telugu-bible/PSA/23/chapter_te-espeak.mp3"]
    assert client.get(path, headers={"Range": f"bytes={ch['size']}-"}).status_code == 416


def test_complete_requires_every_verse_present(client, session_factory, settings, monkeypatch) -> None:
    client.get("/api/v1/audio/PSA/23/1")  # creates an audio row for verse 1 only
    with session_factory() as db:
        for asset in db.scalars(select(AudioAsset)):
            _mark_ready(db, asset)
        db.commit()
    body = client.get("/api/v1/audio/PSA/23", params={"generate": False}).json()
    assert len(body["verses"]) == 1
    assert body["complete"] is False and body["chapter_file"] is None


def test_manifest_tag_round_trips_and_ignores_foreign_tags() -> None:
    manifest = {"version": "abc", "duration_ms": 10, "verses": [{"verse": 1, "start_ms": 0, "duration_ms": 10}]}
    tag = id3_manifest_tag(manifest)
    assert b"\xff" not in tag  # no false MPEG sync inside the tag
    assert read_manifest_tag(tag + frame(1)) == (manifest, len(tag))
    assert read_manifest_tag(id3v2() + frame(1))[0] is None
    assert read_manifest_tag(frame(1))[0] is None
    assert audio_frames(tag + frame(1) + frame(2)).__len__() == 2  # decoders skip the tag


# --- Human-read recordings -------------------------------------------------------------------


@pytest.fixture(autouse=True)
def _fresh_recorded_cache():
    chapter_audio._recorded_cache.clear()
    yield
    chapter_audio._recorded_cache.clear()


def _upload_recording(storage, verses: int, *, book: str = "PSA", chapter: int = 23) -> dict:
    manifest = {
        "version": "rec0123456789abc",
        "duration_ms": verses * 1000,
        "verses": [{"verse": n, "start_ms": (n - 1) * 1000, "duration_ms": 1000} for n in range(1, verses + 1)],
    }
    key = f"telugu-bible/{book}/{chapter}/chapter_pushpa.mp3"
    storage.objects[key] = id3_manifest_tag(manifest) + b"".join(frame(1) for _ in range(40))
    return manifest


def test_recording_is_offered_before_any_synthesis(client, storage, settings, monkeypatch) -> None:
    monkeypatch.setattr(settings, "audio_proxy", True)
    manifest = _upload_recording(storage, 6)
    body = client.get("/api/v1/audio/PSA/23").json()
    assert body["complete"] is False  # synthesized verses are still pending
    ch = body["chapter_file"]
    assert ch["url"] == "http://testserver/api/v1/audio/files/PSA/23/chapter_pushpa.mp3?v=rec0123456789abc"
    assert ch["cache_key"] == "telugu-bible/PSA/23/chapter_pushpa.mp3#rec0123456789abc"
    assert ch["verses"] == manifest["verses"]
    assert ch["size"] == len(storage.objects["telugu-bible/PSA/23/chapter_pushpa.mp3"])
    served = client.get(ch["url"].removeprefix("http://testserver"))
    assert served.status_code == 200 and served.content.startswith(b"ID3")


def test_recording_wins_over_synthesized_chapter(client, session_factory, storage) -> None:
    _ready_chapter(client, session_factory, storage)
    _upload_recording(storage, 6)
    chapter_audio._recorded_cache.clear()  # a miss is remembered for ten minutes
    ch = client.get("/api/v1/audio/PSA/23").json()["chapter_file"]
    assert ch["cache_key"].startswith("telugu-bible/PSA/23/chapter_pushpa.mp3#")


def test_recording_with_other_verse_count_is_ignored(client, session_factory, storage) -> None:
    _upload_recording(storage, 5)  # PSA 23 has 6 verses
    assert client.get("/api/v1/audio/PSA/23").json()["chapter_file"] is None
    _ready_chapter(client, session_factory, storage)
    ch = client.get("/api/v1/audio/PSA/23").json()["chapter_file"]
    assert ch["cache_key"].startswith("telugu-bible/PSA/23/chapter_te-espeak.mp3#")


def test_recordings_can_be_switched_off(client, storage, settings, monkeypatch) -> None:
    monkeypatch.setattr(settings, "recorded_voice", None)
    _upload_recording(storage, 6)
    assert client.get("/api/v1/audio/PSA/23").json()["chapter_file"] is None


def test_single_verse_endpoint_does_not_offer_the_recording(client, storage) -> None:
    _upload_recording(storage, 6)
    assert client.get("/api/v1/audio/PSA/23/1").json()["chapter_file"] is None


def test_recording_lookup_is_remembered(client, storage) -> None:
    calls = []
    real = storage.get_range
    storage.get_range = lambda *a: calls.append(a) or real(*a)
    _upload_recording(storage, 6)
    for _ in range(3):
        assert client.get("/api/v1/audio/PSA/23").json()["chapter_file"] is not None
    assert len([c for c in calls if "chapter_pushpa" in c[0]]) == 1
