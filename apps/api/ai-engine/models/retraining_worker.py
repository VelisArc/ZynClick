"""
Retraining Worker — Multi-pass experience replay with curriculum learning.
"""
from __future__ import annotations
import time, logging, asyncio
from datetime import datetime, timezone
from models.realtime_ctr_model import TrainingSignal, train
from models.training_queue import drain_queue
from utils.db import get_feedback_events, get_campaign_details
import config as C

logger = logging.getLogger(__name__)

_in_flight = None
_last_summary: dict | None = None

def _norm(v, fb): return str(v or fb).strip().upper() or fb
def _parse_ints(v): return list({s.strip().upper() for s in (str(x) for x in v) if s.strip()})[:8] if isinstance(v, list) else []

def _skipped(src: str, rsn: str) -> dict:
    return {"enabled": C.OFFLINE_RETRAIN_ENABLED, "source": src,
            "queue_processed": 0, "replayed_events": 0, "skipped_reason": rsn,
            "ran_at": datetime.now(timezone.utc).isoformat(), "duration_ms": 0}

async def trigger_retraining(source: str = "manual") -> dict:
    global _in_flight, _last_summary

    if not C.OFFLINE_RETRAIN_ENABLED:
        _last_summary = _skipped(source, "disabled"); return _last_summary
    if _in_flight is not None:
        return await _in_flight

    async def _run():
        global _in_flight, _last_summary
        try:
            t0 = time.time()
            qs = await drain_queue(source=f"{source}:queue-replay")
            since = datetime.fromtimestamp(t0 - C.OFFLINE_RETRAIN_LOOKBACK_HOURS * 3600, tz=timezone.utc).isoformat()
            events = await get_feedback_events(since, C.OFFLINE_RETRAIN_REPLAY_LIMIT)

            if not events:
                _last_summary = {**_skipped(source, "no_recent_feedback"), "queue_processed": qs.get("processed", 0), "duration_ms": int((time.time()-t0)*1000)}
                return _last_summary

            campaigns = await get_campaign_details(list({str(e.get("campaign_id","")).strip() for e in events if e.get("campaign_id")}))
            cmap = {c["id"]: c for c in campaigns} if campaigns else {}

            replayable = []
            for ev in events:
                cid = str(ev.get("campaign_id","")).strip()
                if not cid: continue
                camp = cmap.get(cid) or {}
                is_click = str(ev.get("event_type","")).strip().lower() == "click"
                sig = TrainingSignal(
                    campaign_id=cid, campaign_category=_norm(camp.get("category"), "GENERAL"),
                    ad_unit_category=_norm(camp.get("category"), "GENERAL"),
                    interests=_parse_ints(ev.get("metadata", {}).get("interests") if isinstance(ev.get("metadata"), dict) else []),
                    device_target=_norm(ev.get("device_target") or camp.get("device_target"), "ALL"),
                    platform=_norm(ev.get("platform") or camp.get("platform"), "WEB"),
                    creative_mode="IMAGE_WITH_LINK", label=1 if is_click else 0)
                replayable.append((sig, C.OFFLINE_RETRAIN_CLICK_PRIORITY if is_click else 1.0, is_click))

            replayable.sort(key=lambda x: x[1], reverse=True)
            successful = set()
            failed_updates = 0
            passes = min(C.OFFLINE_RETRAIN_PASSES, len(C.OFFLINE_RETRAIN_PASS_DECAY))
            for p in range(passes):
                for index, (sig, _, _) in enumerate(replayable):
                    if await train(sig, lr_mult=C.OFFLINE_RETRAIN_LEARNING_MULTIPLIER * C.OFFLINE_RETRAIN_PASS_DECAY[p]):
                        successful.add(index)
                    else:
                        failed_updates += 1
            clicks = sum(1 for index in successful if replayable[index][2])
            _last_summary = {"enabled": True, "source": source, "queue_processed": qs.get("processed", 0),
                             "replayed_events": len(successful), "replayed_clicks": clicks,
                             "replayed_impressions": len(successful) - clicks, "failed_updates": failed_updates,
                             "skipped_reason": None if successful else "no_successful_updates",
                             "ran_at": datetime.now(timezone.utc).isoformat(), "duration_ms": int((time.time()-t0)*1000)}
            return _last_summary
        finally:
            _in_flight = None

    _in_flight = asyncio.ensure_future(_run())
    return await _in_flight

def get_retraining_diagnostics() -> dict:
    return {"enabled": C.OFFLINE_RETRAIN_ENABLED, "in_flight": _in_flight is not None, "last_run": _last_summary}
