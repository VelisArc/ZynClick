"""
Offline Training Queue — Redis-backed queue for deferred model training.
"""
from __future__ import annotations
import json, logging
from datetime import datetime, timezone
from utils.cache import is_redis_ready, redis_rpush, redis_ltrim, redis_lpop, redis_llen, get_cache, set_cache
from models.realtime_ctr_model import TrainingSignal, train
import config as C

logger = logging.getLogger(__name__)

async def enqueue_signal(sig: TrainingSignal, source: str = "request", metadata: dict | None = None) -> bool:
    if not await is_redis_ready(): return False
    payload = {"campaign_id": sig.campaign_id, "campaign_category": sig.campaign_category, "ad_unit_category": sig.ad_unit_category, "interests": sig.interests, "device_target": sig.device_target, "platform": sig.platform, "creative_mode": sig.creative_mode, "label": sig.label, "source": source, "enqueued_at": datetime.now(timezone.utc).isoformat(), "metadata": metadata}
    if await redis_rpush(C.OFFLINE_QUEUE_KEY, json.dumps(payload)):
        await redis_ltrim(C.OFFLINE_QUEUE_KEY, -C.OFFLINE_QUEUE_MAX_ITEMS, -1)
        return True
    return False

async def drain_queue(batch_size: int | None = None, source: str = "interval") -> dict:
    bs = min(batch_size or C.OFFLINE_QUEUE_BATCH_SIZE, C.OFFLINE_QUEUE_BATCH_SIZE)
    if not await is_redis_ready(): return {"source": source, "processed": 0, "failed": 0, "queue_depth": 0, "batch_size": bs, "drained_at": datetime.now(timezone.utc).isoformat()}
    
    processed, failed = 0, 0
    for _ in range(bs):
        if not (raw := await redis_lpop(C.OFFLINE_QUEUE_KEY)): break
        try:
            d = json.loads(raw)
            if not (isinstance(d.get("campaign_id"), str) and isinstance(d.get("interests"), list) and d.get("label") in (0, 1)):
                failed += 1; continue
            await train(TrainingSignal(campaign_id=d["campaign_id"], campaign_category=d["campaign_category"], ad_unit_category=d["ad_unit_category"], interests=d["interests"], device_target=d["device_target"], platform=d["platform"], creative_mode=d["creative_mode"], label=d["label"]), lr_mult=C.OFFLINE_QUEUE_REPLAY_LEARNING_MULTIPLIER)
            processed += 1
        except Exception: failed += 1

    summary = {"source": source, "processed": processed, "failed": failed, "queue_depth": await redis_llen(C.OFFLINE_QUEUE_KEY), "batch_size": bs, "drained_at": datetime.now(timezone.utc).isoformat()}
    await set_cache(C.OFFLINE_QUEUE_SUMMARY_KEY, summary, C.OFFLINE_QUEUE_SUMMARY_TTL_SECONDS)
    return summary

async def get_queue_diagnostics() -> dict:
    if not await is_redis_ready(): return {"queue_depth": 0, "max_items": C.OFFLINE_QUEUE_MAX_ITEMS, "batch_size": C.OFFLINE_QUEUE_BATCH_SIZE, "last_drain": None}
    return {"queue_depth": await redis_llen(C.OFFLINE_QUEUE_KEY), "max_items": C.OFFLINE_QUEUE_MAX_ITEMS, "batch_size": C.OFFLINE_QUEUE_BATCH_SIZE, "last_drain": await get_cache(C.OFFLINE_QUEUE_SUMMARY_KEY)}
