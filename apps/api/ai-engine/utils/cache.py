"""
Redis cache abstraction for the AI Engine.
Mirrors the Node.js backend getCache / setCache pattern.
"""

from __future__ import annotations
import json
import logging
from typing import Any

import redis.asyncio as aioredis

from config import REDIS_URL

logger = logging.getLogger(__name__)

_pool: aioredis.Redis | None = None


async def get_redis() -> aioredis.Redis:
    """Return a shared async Redis connection."""
    global _pool
    if _pool is None:
        _pool = aioredis.from_url(REDIS_URL, decode_responses=True, socket_connect_timeout=2, socket_timeout=2)
    return _pool


async def close_redis() -> None:
    global _pool
    if _pool is not None:
        await _pool.aclose()
        _pool = None


async def get_cache(key: str) -> Any | None:
    """Read and JSON-parse a value from Redis."""
    try:
        r = await get_redis()
        raw = await r.get(key)
        if raw is None:
            return None
        return json.loads(raw)
    except Exception as exc:
        logger.warning("cache get %s failed: %s", key, exc)
        return None


async def set_cache(key: str, value: Any, ttl_seconds: int = 86400) -> bool:
    """Serialize *value* as JSON and store in Redis with TTL."""
    try:
        r = await get_redis()
        await r.set(key, json.dumps(value, default=str), ex=ttl_seconds)
        return True
    except Exception as exc:
        logger.warning("cache set %s failed: %s", key, exc)
        return False


async def redis_rpush(key: str, value: str) -> bool:
    """Append a raw string to a Redis list."""
    try:
        r = await get_redis()
        await r.rpush(key, value)
        return True
    except Exception:
        return False


async def redis_ltrim(key: str, start: int, stop: int) -> None:
    """Trim a Redis list."""
    try:
        r = await get_redis()
        await r.ltrim(key, start, stop)
    except Exception:
        pass


async def redis_lpop(key: str) -> str | None:
    """Pop the first element of a Redis list."""
    try:
        r = await get_redis()
        return await r.lpop(key)
    except Exception:
        return None


async def redis_llen(key: str) -> int:
    """Return length of a Redis list."""
    try:
        r = await get_redis()
        return await r.llen(key)
    except Exception:
        return 0


async def is_redis_ready() -> bool:
    """Check whether we can talk to Redis."""
    try:
        r = await get_redis()
        await r.ping()
        return True
    except Exception:
        return False
