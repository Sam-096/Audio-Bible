"""FastAPI dependency providers (overridable in tests)."""

from typing import Annotated

from fastapi import Depends
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.services.audio_service import AudioService
from app.services.job_queue import JobQueue, get_job_queue
from app.services.storage import StorageService, get_storage

DbSession = Annotated[Session, Depends(get_db)]
AppSettings = Annotated[Settings, Depends(get_settings)]
Storage = Annotated[StorageService, Depends(get_storage)]
Queue = Annotated[JobQueue, Depends(get_job_queue)]


def get_audio_service(db: DbSession, storage: Storage, queue: Queue, settings: AppSettings) -> AudioService:
    return AudioService(db, storage, queue, settings)


AudioSvc = Annotated[AudioService, Depends(get_audio_service)]
