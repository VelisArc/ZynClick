"""Offline training using the shared Redis lease protocol."""
import asyncio
import json
import logging
from contextlib import suppress
from datetime import datetime, timezone

import config as C
from models.realtime_ctr_model import TrainingSignal, train
from utils import work_queue as work
from utils.cache import get_cache, is_redis_ready, redis_llen, set_cache, get_redis

logger = logging.getLogger(__name__)


def _payload(sig: TrainingSignal, source: str, metadata: dict | None) -> dict:
    return {
        "campaignId": sig.campaign_id, "campaignCategory": sig.campaign_category,
        "adUnitCategory": sig.ad_unit_category, "interests": sig.interests,
        "deviceTarget": sig.device_target, "platform": sig.platform,
        "creativeMode": sig.creative_mode, "label": sig.label, "source": source,
        "enqueued_at": datetime.now(timezone.utc).isoformat(), "metadata": metadata,
    }


def _signal(raw: str) -> TrainingSignal:
    data = json.loads(work.unwrap(raw))
    if not isinstance(data, dict):
        raise ValueError("Invalid optimizer signal")
    def field(camel: str, snake: str):
        return data.get(camel, data.get(snake))
    values = {
        "campaign_id": field("campaignId", "campaign_id"),
        "campaign_category": field("campaignCategory", "campaign_category"),
        "ad_unit_category": field("adUnitCategory", "ad_unit_category"),
        "interests": data.get("interests"),
        "device_target": field("deviceTarget", "device_target"),
        "platform": data.get("platform"),
        "creative_mode": field("creativeMode", "creative_mode"),
        "label": data.get("label"),
    }
    if (not all(isinstance(values[k], str) and values[k] for k in
                ("campaign_id", "campaign_category", "ad_unit_category", "device_target", "platform", "creative_mode"))
            or not isinstance(values["interests"], list)
            or not all(isinstance(x, str) for x in values["interests"])
            or type(values["label"]) is not int or values["label"] not in (0, 1)):
        raise ValueError("Invalid optimizer signal")
    return TrainingSignal(**values)


async def enqueue_signal(sig: TrainingSignal, source: str = "request", metadata: dict | None = None) -> bool:
    try:
        await work.enqueue(json.dumps(_payload(sig, source, metadata)), C.OFFLINE_QUEUE_MAX_ITEMS)
        return True
    except Exception as exc:
        logger.warning("Optimizer enqueue failed: %s", exc)
        return False


async def _renew(token: str) -> None:
    while True:
        await asyncio.sleep(60)
        if not await work.renew(token):
            return


async def drain_queue(batch_size: int | None = None, source: str = "interval") -> dict:
    bs = max(1, min(batch_size or C.OFFLINE_QUEUE_BATCH_SIZE, C.OFFLINE_QUEUE_BATCH_SIZE))
    summary = {"source": source, "processed": 0, "failed": 0, "recovered": 0,
               "retried": 0, "dead_lettered": 0, "queue_depth": 0, "batch_size": bs,
               "drained_at": datetime.now(timezone.utc).isoformat()}
    if not await is_redis_ready():
        return summary
    summary["recovered"] = await work.recover()
    for _ in range(bs):
        claim = await work.claim()
        if not claim:
            break
        token, raw = claim
        renewal = asyncio.create_task(_renew(token))
        try:
            try:
                signal = _signal(raw)
                if not await train(signal, lr_mult=C.OFFLINE_QUEUE_REPLAY_LEARNING_MULTIPLIER):
                    raise RuntimeError("Model update was not persisted")
            except Exception as exc:
                logger.warning("Optimizer replay failed: %s", exc)
                summary["failed"] += 1
                outcome, payload = work.next_attempt(raw)
                if await work.finish(token, outcome, payload):
                    summary["retried" if outcome == "retry" else "dead_lettered"] += 1
            else:
                if await work.finish(token, "ack"):
                    summary["processed"] += 1
        finally:
            renewal.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await renewal
    summary["queue_depth"] = await redis_llen(work.QUEUE)
    await set_cache(C.OFFLINE_QUEUE_SUMMARY_KEY, summary, C.OFFLINE_QUEUE_SUMMARY_TTL_SECONDS)
    return summary


async def get_queue_diagnostics() -> dict:
    result = {"queue_depth": 0, "pending_claims": 0, "dead_letter_depth": 0,
              "max_items": C.OFFLINE_QUEUE_MAX_ITEMS, "batch_size": C.OFFLINE_QUEUE_BATCH_SIZE,
              "last_drain": None}
    if not await is_redis_ready():
        return result
    redis = await get_redis()
    async with redis.pipeline(transaction=False) as pipe:
        pipe.llen(work.QUEUE)
        pipe.hlen(work.CLAIMS)
        pipe.llen(work.DEAD)
        depth, claims, dead = await pipe.execute()
    result.update(queue_depth=depth, pending_claims=claims, dead_letter_depth=dead,
                  last_drain=await get_cache(C.OFFLINE_QUEUE_SUMMARY_KEY))
    return result
