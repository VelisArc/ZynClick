"""
Model Health — composite health scoring with auto-retrain triggers.
"""
from __future__ import annotations
import math, time, logging, asyncio
from datetime import datetime, timezone
from utils.math_utils import clamp
import config as C

logger = logging.getLogger(__name__)

_in_flight = None
_last_started = 0
_consecutive_critical = 0


def compute_model_health(calibration: dict) -> dict:
    global _consecutive_critical
    cal = calibration.get("calibration", {})

    # Freshness
    try:
        updated = datetime.fromisoformat(cal.get("updated_at", "").replace("Z", "+00:00"))
        if updated.tzinfo is None:
            updated = updated.replace(tzinfo=timezone.utc)
        age_h = max(0, (time.time() - updated.timestamp()) / 3600)
    except Exception:
        age_h = 999
    cal_fresh = clamp(1 - age_h / 48, 0, 1)

    # Accuracy
    pred_acc = clamp(1 - (cal.get("mae", 0) or 0) * 12, 0, 1)

    # Volume
    data_vol = clamp(math.log1p(calibration.get("impression_sample_size", 0) or 0) / math.log1p(5000), 0, 1)

    # Convergence
    convergence = clamp(1 - abs(1 - (cal.get("multiplier", 1) or 1)) * 2.5 - abs(cal.get("bias_offset", 0) or 0) * 0.6, 0, 1)

    # Shadow agreement
    shadow_agree = clamp(1 - (calibration.get("shadow_divergence_rate", 0) or 0) * 2.5, 0, 1)

    overall = cal_fresh * 0.15 + pred_acc * 0.30 + data_vol * 0.15 + convergence * 0.25 + shadow_agree * 0.15

    if overall < C.HEALTH_SCORE_CRITICAL_THRESHOLD:
        status = "critical"
    elif overall < C.HEALTH_SCORE_WARNING_THRESHOLD:
        status = "warning"
    else:
        status = "healthy"

    actions = []
    if status == "critical":
        _consecutive_critical += 1
        if C.AUTO_RETRAIN_ON_CRITICAL and _consecutive_critical >= 2:
            actions.append("auto_retrain_triggered")
            from models.retraining_worker import trigger_retraining
            asyncio.ensure_future(trigger_retraining("auto_health"))
    else:
        _consecutive_critical = 0

    return {
        "overall": round(overall, 4),
        "components": {"freshness": round(cal_fresh, 4), "accuracy": round(pred_acc, 4),
                       "volume": round(data_vol, 4), "convergence": round(convergence, 4),
                       "shadow_agreement": round(shadow_agree, 4)},
        "status": status, "auto_actions": actions}


async def trigger_maintenance(force: bool = False, source: str = "interval") -> dict | None:
    global _in_flight, _last_started

    if _in_flight is not None:
        return await _in_flight

    now = time.time() * 1000
    if not force and (now - _last_started) < C.OPTIMIZER_CALIBRATION_MIN_INTERVAL_MS:
        return None
    _last_started = now

    async def _run():
        global _in_flight
        try:
            from models.training_queue import drain_queue
            from models.optimizer import run_optimizer_calibration
            oq = await drain_queue(source=source)
            cal = await run_optimizer_calibration(source)
            return {"calibration": cal, "queue": oq, "health": compute_model_health(cal)}
        finally:
            _in_flight = None

    _in_flight = asyncio.ensure_future(_run())
    return await _in_flight
