"""SQLAlchemy engine/session management (sync, psycopg 3)."""

from collections.abc import Iterator
from functools import lru_cache

from sqlalchemy import Engine, create_engine, make_url
from sqlalchemy.exc import ArgumentError
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import NullPool

from app.core.config import Settings, get_settings

# Supabase's transaction pooler (Supavisor, port 6543) hands each transaction to any backend, so
# server-side prepared statements break. psycopg's ``prepare_threshold=None`` is the equivalent of
# asyncpg's ``statement_cache_size=0``.
_TRANSACTION_POOLER_PORT = 6543


def uses_transaction_pooler(url: str) -> bool:
    try:
        return make_url(url).port == _TRANSACTION_POOLER_PORT
    except ArgumentError:
        return False


def engine_options(settings: Settings) -> dict:
    if settings.database_url.startswith("sqlite"):
        return {"pool_pre_ping": True}
    connect_args: dict = {"connect_timeout": 10}
    if settings.serverless or uses_transaction_pooler(settings.database_url):
        connect_args["prepare_threshold"] = None
    if settings.serverless:
        # Each function instance may be frozen or discarded at any time: don't hold connections.
        return {"poolclass": NullPool, "connect_args": connect_args}
    return {
        "pool_pre_ping": True,
        "pool_size": settings.database_pool_size,
        "max_overflow": settings.database_max_overflow,
        "connect_args": connect_args,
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
