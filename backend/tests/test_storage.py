import pytest

from app.core.config import Settings
from app.services.storage import StorageService, build_object_key


def test_object_key_is_deterministic() -> None:
    assert build_object_key("PSA", 23, 1, "te-espeak") == "telugu-bible/PSA/23/1_te-espeak.mp3"
    assert build_object_key("1JN", 4, 8, "te-neural") == "telugu-bible/1JN/4/8_te-neural.mp3"


@pytest.mark.parametrize(
    ("book", "chapter", "verse", "voice"),
    [("../x", 1, 1, "v"), ("PSA", 0, 1, "v"), ("PSA", 1, 1, "../../etc"), ("psa", 1, 1, "v"), ("PSA", 1, 1, "")],
)
def test_object_key_rejects_bad_input(book: str, chapter: int, verse: int, voice: str) -> None:
    with pytest.raises(ValueError):
        build_object_key(book, chapter, verse, voice)


def test_presigned_url_uses_public_endpoint() -> None:
    svc = StorageService(
        Settings(
            s3_endpoint_url="http://minio:9000",
            s3_public_endpoint_url="http://192.168.1.20:9000",
            s3_bucket="bible-audio-source",
        )
    )
    url = svc.presigned_get_url("telugu-bible/PSA/23/1_te-espeak.mp3", expires_in=120)
    assert url.startswith("http://192.168.1.20:9000/bible-audio-source/telugu-bible/PSA/23/1_te-espeak.mp3?")
    assert "X-Amz-Expires=120" in url
    assert "X-Amz-Signature=" in url
