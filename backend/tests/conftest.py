import json
import os
from pathlib import Path

import pytest

# Must be set before app modules read settings.
os.environ["DATABASE_URL"] = "sqlite+pysqlite:///:memory:"
os.environ["S3_PUBLIC_ENDPOINT_URL"] = "http://phone-visible-host:9000"

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.deps import get_job_queue, get_storage
from app.core.config import get_settings
from app.core.database import get_db
from app.main import create_app
from app.models import Base
from app.services.catalog_import import upsert_books, upsert_verses

DATA = Path(__file__).resolve().parents[1] / "scripts" / "data"


class FakeStorage:
    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}

    def upload_bytes(self, key: str, data: bytes, **_: object) -> None:
        self.objects[key] = data

    def get_bytes(self, key: str) -> bytes | None:
        return self.objects.get(key)

    def get_range(self, key: str, start: int, end: int) -> tuple[bytes, int] | None:
        data = self.objects.get(key)
        return None if data is None else (data[start : end + 1], len(data))

    def size_of(self, key: str) -> int | None:
        data = self.objects.get(key)
        return None if data is None else len(data)

    def presigned_get_url(self, key: str, expires_in: int | None = None) -> str:
        return f"http://phone-visible-host:9000/bucket/{key}?X-Amz-Signature=fake"

    def ping(self) -> None:
        pass


class FakeQueue:
    def __init__(self) -> None:
        self.jobs: list[int] = []

    def enqueue(self, asset_ids: list[int]) -> None:
        self.jobs.extend(asset_ids)

    def ping(self) -> None:
        pass


@pytest.fixture
def session_factory() -> sessionmaker[Session]:
    engine = create_engine(
        "sqlite+pysqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    with factory() as db:
        upsert_books(db, json.loads((DATA / "books.json").read_text(encoding="utf-8")))
        sample = json.loads((DATA / "sample_verses.json").read_text(encoding="utf-8"))
        for ch in sample["chapters"]:
            upsert_verses(db, ch["book"], ch["chapter"], {int(k): v for k, v in ch["verses"].items()})
        db.commit()
    return factory


@pytest.fixture
def storage() -> FakeStorage:
    return FakeStorage()


@pytest.fixture
def queue() -> FakeQueue:
    return FakeQueue()


@pytest.fixture
def client(session_factory, storage, queue) -> TestClient:
    app = create_app()

    def _db():
        with session_factory() as db:
            yield db

    app.dependency_overrides[get_db] = _db
    app.dependency_overrides[get_storage] = lambda: storage
    app.dependency_overrides[get_job_queue] = lambda: queue
    return TestClient(app)


@pytest.fixture
def settings():
    return get_settings()
