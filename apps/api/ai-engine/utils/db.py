"""
Database proxy — calls the Node.js backend REST API for Prisma operations.
This avoids duplicating the Prisma schema in Python; the Node backend remains
the single source of truth for database access.
"""

from __future__ import annotations
import logging
from typing import Any

import httpx

from config import BACKEND_BASE_URL, AI_INTERNAL_API_KEY

logger = logging.getLogger(__name__)
_client: httpx.AsyncClient | None = None


def _get_client() -> httpx.AsyncClient:
    global _client
    if len(AI_INTERNAL_API_KEY) < 32:
        raise RuntimeError("AI_INTERNAL_API_KEY must contain at least 32 characters")
    if _client is None:
        _client = httpx.AsyncClient(
            base_url=BACKEND_BASE_URL, timeout=15.0, follow_redirects=False,
            headers={"X-ZynClick-Internal-Key": AI_INTERNAL_API_KEY},
            limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
        )
    return _client


async def proxy_request(
    method: str, path: str, *, json_body: dict | None = None
) -> Any:
    """Send an HTTP request to the Node.js backend and return parsed JSON."""
    try:
        client = _get_client()
        resp = await client.request(method, path, json=json_body)
        resp.raise_for_status()
        return resp.json()
    except Exception as exc:
        logger.warning("DB proxy %s %s failed: %s", method, path, exc)
        return None


async def check_backend() -> bool:
    if len(AI_INTERNAL_API_KEY) < 32:
        return False
    result = await proxy_request("GET", "/api/internal/ai/health")
    return isinstance(result, dict) and result.get("ready") is True


async def close_client() -> None:
    global _client
    if _client is not None:
        await _client.aclose()
        _client = None


async def get_impression_stats(since_iso: str) -> dict:
    """Fetch aggregated impression/click stats from the backend."""
    return await proxy_request(
        "POST",
        "/api/internal/ai/impression-stats",
        json_body={"since": since_iso},
    ) or {}


async def get_campaign_details(campaign_ids: list[str]) -> list[dict]:
    """Fetch campaign details from the backend."""
    if not campaign_ids:
        return []
    return await proxy_request(
        "POST",
        "/api/internal/ai/campaigns",
        json_body={"ids": campaign_ids},
    ) or []


async def get_feedback_events(
    since_iso: str, limit: int = 400
) -> list[dict]:
    """Fetch optimizer feedback events."""
    return await proxy_request(
        "POST",
        "/api/internal/ai/feedback-events",
        json_body={"since": since_iso, "limit": limit},
    ) or []


async def save_optimizer_decision(data: dict) -> None:
    """Log an optimizer decision event."""
    await proxy_request(
        "POST", "/api/internal/ai/optimizer-decision", json_body=data
    )


async def save_optimizer_feedback(data: dict) -> None:
    """Log an optimizer feedback event."""
    await proxy_request(
        "POST", "/api/internal/ai/optimizer-feedback", json_body=data
    )


async def save_model_snapshot(data: dict) -> dict | None:
    """Persist a model snapshot via the backend."""
    return await proxy_request(
        "POST", "/api/internal/ai/model-snapshot", json_body=data
    )
