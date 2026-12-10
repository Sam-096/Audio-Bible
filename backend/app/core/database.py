"""SQLAlchemy engine/session management (sync, psycopg 3)."""

from collections.abc import Iterator
from functools import lru_cache

from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import NullPool

from app.core.config import Settings, get_settings


def engine_options(settings: Settings) -> dict:
    if settings.database_url.startswith("sqlite"):
        return {"pool_pre_ping": True}
    if settings.serverless:
        # Each function instance may be frozen or discarded at any time: don't hold connections,
        # and disable server-side prepared statements (incompatible with transaction poolers).
        return {"poolclass": NullPool, "connect_args": {"prepare_threshold": None, "connect_timeout": 10}}
    return {
        "pool_pre_ping": True,
        "pool_size": settings.database_pool_size,
        "max_overflow": settings.database_max_overflow,
    }


@lru_cache
def get_engine() -> Engine:
    settings = get_settings()
    return create_engine(settings.database_url, **engine_options(settings))


@lru_cache
def get_session_factory() -> sessionmaker[Session]:
    return sessionmaker(bind=get_engine(), autoflush=False, expire_on_commit=False)


def get_db() -> Iterator[Session]:
    """FastAPI dependency yielding a request-scoped session."""
    session = get_session_factory()()
    try:
        yield session
    finally:
        session.close()
