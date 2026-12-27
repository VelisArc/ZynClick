"""
Optimizer — shadow ranking, diagnostics, calibration, warm-start seeding.
"""
from __future__ import annotations
import logging
from datetime import datetime, timezone
from models.realtime_ctr_model import (
    get_diagnostics as get_rt_diagnostics, TrainingSignal, train,
    load_state, load_calibration, persist_calibration, CalibrationProfile,
)
import config as C

logger = logging.getLogger(__name__)


def get_shadow_ranking_config() -> dict:
    return {
        "enabled": C.SHADOW_RANKING_ENABLED,
        "ucb_alpha_multiplier": C.SHADOW_UCB_ALPHA_MULTIPLIER,
        "empirical_blend_offset": C.SHADOW_EMPIRICAL_BLEND_OFFSET,
        "bid_lift_multiplier": C.SHADOW_BID_LIFT_MULTIPLIER,
        "score_weight_multiplier": C.SHADOW_SCORE_WEIGHT_MULTIPLIER,
        "cold_start_multiplier": C.SHADOW_COLD_START_MULTIPLIER,
    }


async def get_optimizer_diagnostics() -> dict:
    from models.training_queue import get_queue_diagnostics
    from models.retraining_worker import get_retraining_diagnostics
    return {
        "realtime_model": await get_rt_diagnostics(),
        "shadow_ranking": get_shadow_ranking_config(),
        "offline_queue": await get_queue_diagnostics(),
        "retraining": get_retraining_diagnostics(),
    }


async def run_optimizer_calibration(source: str = "manual") -> dict:
    cal = await load_calibration()
    cal.source = source
    cal.updated_at = datetime.now(timezone.utc).isoformat()
    persisted = await persist_calibration(cal)
    return {
        "source": source,
        "calibration": persisted.to_dict(),
        "diagnostics": await get_rt_diagnostics(),
    }


async def warm_start_seed() -> dict:
    """Bootstrap model with synthetic training data for cold-start."""
    campaigns = ["warm-enterprise", "warm-growth", "warm-demand"]
    trained = 0
    for i in range(180):
        sig = TrainingSignal(
            campaign_id=campaigns[i % 3],
            campaign_category="GENERAL", ad_unit_category="GENERAL",
            interests=[], device_target="MOBILE" if i % 3 == 0 else "DESKTOP",
            platform="WEB", creative_mode="IMAGE_WITH_LINK",
            label=1 if (i % 9 == 0 or i % 11 == 0) else 0)
        await train(sig, lr_mult=0.5)
        trained += 1
    return {"seeded": True, "trained": trained, "calibration": await run_optimizer_calibration("warm_start")}
