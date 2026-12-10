"""Tiny Redis-list job queue for TTS work.

The database row (audio_assets.status) is the source of truth; the queue only carries
"please look at asset N". Lost messages are harmless because the worker periodically
re-enqueues stale pending rows.
"""

import json
import logging
from functools import lru_cache
from typing import Protocol

import redis

from app.core.config import get_settings

logger = logging.getLogger(__name__)


class JobQueue(Protocol):
    def enqueue(self, asset_ids: list[int]) -> None: ...

    def ping(self) -> None: ...


class DisabledJobQueue:
    """No Redis configured (serverless deploys): nothing is queued; audio comes from the batch job."""

    enabled = False

    def enqueue(self, asset_ids: list[int]) -> None:
        if asset_ids:
            logger.warning("Job queue disabled (REDIS_URL unset); not queueing %d verse(s)", len(asset_ids))

    def ping(self) -> None:
        pass


class RedisJobQueue:
    enabled = True

    def __init__(self, client: redis.Redis, name: str):
        self.client = client
        self.name = name

    def enqueue(self, asset_ids: list[int]) -> None:
        if asset_ids:
            self.client.rpush(self.name, *(json.dumps({"asset_id": i}) for i in asset_ids))

    def dequeue(self, timeout_seconds: int = 5) -> int | None:
        item = self.client.blpop([self.name], timeout=timeout_seconds)
        if item is None:
            return None
        _, raw = item
        return int(json.loads(raw)["asset_id"])

    def ping(self) -> None:
        self.client.ping()


@lru_cache
def get_redis() -> redis.Redis:
    url = get_settings().redis_url
    if not url:
        raise RuntimeError("REDIS_URL is not set")
    return redis.Redis.from_url(url, decode_responses=True, health_check_interval=30)


def get_job_queue() -> RedisJobQueue | DisabledJobQueue:
    settings = get_settings()
    if not settings.redis_url:
        return DisabledJobQueue()
    return RedisJobQueue(get_redis(), settings.tts_queue_name)
