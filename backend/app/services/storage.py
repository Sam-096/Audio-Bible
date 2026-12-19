"""S3-compatible object storage (MinIO in self-hosted setups)."""

import logging
import re
from functools import lru_cache

import boto3
from botocore.client import Config
from botocore.exceptions import ClientError

from app.core.config import Settings, get_settings

logger = logging.getLogger(__name__)

KEY_PREFIX = "telugu-bible"
_BOOK_RE = re.compile(r"^[1-3]?[A-Z]{2,3}$")
_VOICE_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,62}$")


def build_object_key(book_code: str, chapter: int, verse: int, voice_id: str) -> str:
    """Deterministic key: ``telugu-bible/{book}/{chapter}/{verse}_{voice}.mp3``.

    Inputs are validated so a key can never escape its prefix or collide across voices.
    """
    if not _BOOK_RE.match(book_code):
        raise ValueError(f"invalid book code: {book_code!r}")
    if not _VOICE_RE.match(voice_id):
        raise ValueError(f"invalid voice id: {voice_id!r}")
    if chapter < 1 or verse < 1:
        raise ValueError("chapter and verse must be >= 1")
    return f"{KEY_PREFIX}/{book_code}/{chapter}/{verse}_{voice_id}.mp3"


def _client(endpoint_url: str, settings: Settings):
    return boto3.client(
        "s3",
        endpoint_url=endpoint_url,
        aws_access_key_id=settings.s3_access_key,
        aws_secret_access_key=settings.s3_secret_key,
        region_name=settings.s3_region,
        config=Config(
            signature_version="s3v4",
            s3={"addressing_style": "path"},
            retries={"max_attempts": 3, "mode": "standard"},
            connect_timeout=5,
            read_timeout=30,
        ),
    )


class StorageService:
    def __init__(self, settings: Settings):
        self.bucket = settings.s3_bucket
        self.default_ttl = settings.presigned_url_ttl_seconds
        self._client = _client(settings.s3_endpoint_url, settings)
        # Presigning is offline (no network call), but the signature covers the Host header,
        # so URLs must be signed against the endpoint the client will actually request.
        public = settings.s3_public_endpoint_url
        self._presign_client = _client(public, settings) if public else self._client

    def ensure_bucket(self) -> None:
        try:
            self._client.head_bucket(Bucket=self.bucket)
        except ClientError:
            logger.info("Creating bucket %s", self.bucket)
            self._client.create_bucket(Bucket=self.bucket)

    def ping(self) -> None:
        self._client.head_bucket(Bucket=self.bucket)

    def upload_bytes(
        self,
        key: str,
        data: bytes,
        *,
        content_type: str = "audio/mpeg",
        metadata: dict[str, str] | None = None,
    ) -> None:
        self._client.put_object(
            Bucket=self.bucket,
            Key=key,
            Body=data,
            ContentType=content_type,
            CacheControl="public, max-age=31536000, immutable",
            Metadata=metadata or {},
        )

    def object_exists(self, key: str) -> bool:
        try:
            self._client.head_object(Bucket=self.bucket, Key=key)
            return True
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") in {"404", "NoSuchKey", "NotFound"}:
                return False
            raise

    def get_bytes(self, key: str) -> bytes | None:
        """Whole object, or None when it does not exist. Verse MP3s are small (tens of KB)."""
        try:
            return self._client.get_object(Bucket=self.bucket, Key=key)["Body"].read()
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") in {"404", "NoSuchKey", "NotFound"}:
                return None
            raise

    def get_range(self, key: str, start: int, end: int) -> tuple[bytes, int] | None:
        """Bytes ``start..end`` (inclusive) and the object's total size, or None if it is missing."""
        try:
            obj = self._client.get_object(Bucket=self.bucket, Key=key, Range=f"bytes={start}-{end}")
        except ClientError as exc:
            code = exc.response.get("Error", {}).get("Code")
            if code in {"404", "NoSuchKey", "NotFound"}:
                return None
            if code == "InvalidRange":
                return b"", self.size_of(key) or 0
            raise
        total = obj.get("ContentRange", "").rpartition("/")[2]
        data = obj["Body"].read()
        return data, int(total) if total.isdigit() else len(data)

    def size_of(self, key: str) -> int | None:
        try:
            return int(self._client.head_object(Bucket=self.bucket, Key=key)["ContentLength"])
        except ClientError as exc:
            if exc.response.get("Error", {}).get("Code") in {"404", "NoSuchKey", "NotFound"}:
                return None
            raise

    def presigned_get_url(self, key: str, expires_in: int | None = None) -> str:
        return self._presign_client.generate_presigned_url(
            "get_object",
            Params={"Bucket": self.bucket, "Key": key},
            ExpiresIn=expires_in or self.default_ttl,
        )


@lru_cache
def get_storage() -> StorageService:
    return StorageService(get_settings())
