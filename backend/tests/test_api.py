import pytest
from sqlalchemy import func, select

from app.models import AudioAsset, AudioStatus, Book, Chapter, Verse


def _mark_ready(db, asset: AudioAsset) -> None:
    """What the worker does on success: ready + the verse hash the audio was made from."""
    verse = db.scalar(
        select(Verse)
        .join(Chapter, Verse.chapter_id == Chapter.id)
        .join(Book, Chapter.book_id == Book.id)
        .where(Book.code == asset.book_code, Chapter.number == asset.chapter, Verse.number == asset.verse)
    )
    asset.status = AudioStatus.READY.value
    asset.expected_text_hash = verse.text_sha256


def test_health_live(client) -> None:
    assert client.get("/health/live").json() == {"status": "ok"}


def test_list_books(client) -> None:
    books = client.get("/api/v1/books").json()
    assert len(books) == 66
    psalms = next(b for b in books if b["code"] == "PSA")
    assert psalms["name_te"] == "కీర్తనల గ్రంథము"
    assert psalms["chapter_count"] == 150
    assert psalms["available_chapters"] == [23]
    assert next(b for b in books if b["code"] == "GEN")["available_chapters"] == []


def test_get_chapter(client) -> None:
    resp = client.get("/api/v1/books/psa/chapters/23")
    assert resp.status_code == 200
    body = resp.json()
    assert body["book_code"] == "PSA"
    assert body["verse_count"] == 6
    assert body["verses"][0] == {"number": 1, "text": "యెహోవా నా కాపరి; నాకు లేమి కలుగదు."}
    assert body["previous"] == 22 and body["next"] == 24


def test_missing_chapter_is_404_envelope(client) -> None:
    resp = client.get("/api/v1/books/GEN/chapters/1")
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "not_found"


def test_chapter_audio_queues_then_serves_presigned(client, queue, session_factory) -> None:
    first = client.get("/api/v1/audio/PSA/23").json()
    assert first["complete"] is False
    assert [v["status"] for v in first["verses"]] == ["pending"] * 6
    assert len(queue.jobs) == 6

    # Polling again must not enqueue duplicates.
    client.get("/api/v1/audio/PSA/23")
    assert len(queue.jobs) == 6

    with session_factory() as db:
        for asset in db.scalars(select(AudioAsset)):
            _mark_ready(db, asset)
            asset.duration_ms = 3000
        db.commit()

    done = client.get("/api/v1/audio/PSA/23").json()
    assert done["complete"] is True
    v1 = done["verses"][0]
    assert v1["url"].startswith("http://phone-visible-host:9000/bucket/telugu-bible/PSA/23/1_te-espeak.mp3")
    assert v1["duration_ms"] == 3000
    assert v1["cache_key"].startswith("telugu-bible/PSA/23/1_te-espeak.mp3#")


def test_edited_verse_text_marks_audio_stale(client, queue, session_factory) -> None:
    client.get("/api/v1/audio/PSA/23/1")
    with session_factory() as db:
        _mark_ready(db, db.scalar(select(AudioAsset)))
        db.scalar(select(Verse).where(Verse.number == 1, Verse.text.like("యెహోవా నా కాపరి%"))).text = "క్రొత్త పాఠము"
        db.commit()
    queue.jobs.clear()

    # Without generation the old audio is never served for the new text.
    peek = client.get("/api/v1/audio/PSA/23/1", params={"generate": "false"}).json()
    assert peek["verses"][0]["status"] == "stale" and peek["verses"][0]["url"] is None
    assert queue.jobs == []

    body = client.get("/api/v1/audio/PSA/23/1").json()
    assert body["verses"][0]["status"] == "pending"
    assert len(queue.jobs) == 1


def test_verse_hash_follows_text(session_factory) -> None:
    import hashlib

    with session_factory() as db:
        verse = db.scalar(select(Verse).limit(1))
        verse.text = "క్రొత్త పాఠము"
        assert verse.text_sha256 == hashlib.sha256("క్రొత్త పాఠము".encode()).hexdigest()


INJECTION_PAYLOADS = [
    "PSA'; DROP TABLE books;--",
    "PSA' OR '1'='1",
    'PSA" OR 1=1 --',
    "1; SELECT pg_sleep(5)",
    "PSA%' UNION SELECT * FROM verses--",
    "../../etc/passwd",
]


@pytest.mark.parametrize("payload", INJECTION_PAYLOADS)
def test_sql_injection_in_path_and_query_is_rejected(client, session_factory, payload) -> None:
    # Path parameters are validated by regex/int bounds before any query runs.
    assert client.get(f"/api/v1/books/{payload}/chapters/1").status_code in (404, 422)
    assert client.get(f"/api/v1/books/PSA/chapters/{payload}").status_code in (404, 422)
    assert client.get(f"/api/v1/audio/{payload}/23").status_code in (404, 422)
    # Free-text query values are allow-listed (voice ids), never interpolated.
    resp = client.get("/api/v1/audio/PSA/23", params={"voice": payload})
    assert resp.status_code == 400 and resp.json()["error"]["code"] == "unknown_voice"
    with session_factory() as db:  # nothing was dropped or altered
        assert db.scalar(select(func.count()).select_from(Book)) == 66
        assert db.scalar(select(func.count()).select_from(AudioAsset)) == 0


def test_unknown_voice_is_rejected(client) -> None:
    resp = client.get("/api/v1/audio/PSA/23", params={"voice": "nope"})
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "unknown_voice"


def test_voices(client) -> None:
    voices = client.get("/api/v1/voices").json()
    assert voices[0]["voice_id"] == "te-espeak"
    assert voices[0]["is_default"] is True
