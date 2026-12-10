"""Tiny Redis-list job queue for TTS work.

The database row (audio_assets.status) is the source of truth; the queue only carries
"please look at asset N". Lost messages are harmless because the worker periodically
re-enqueues stale pending rows.
"""

import json
from functools import lru_cache
from typing import Protocol

import redis

from app.core.config import get_settings


class JobQueue(Protocol):
    def enqueue(self, asset_ids: list[int]) -> None: ...

    def ping(self) -> None: ...


class RedisJobQueue:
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
    return redis.Redis.from_url(get_settings().redis_url, decode_responses=True, health_check_interval=30)


def get_job_queue() -> RedisJobQueue:
    return RedisJobQueue(get_redis(), get_settings().tts_queue_name)
