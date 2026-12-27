"""
ZynClick AI Engine — Unified FastAPI Server (v2.0)
All 9 components in one clean API.
"""
from __future__ import annotations
import logging, sys, os

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from contextlib import asynccontextmanager
from config import AI_ENGINE_HOST, AI_ENGINE_PORT

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(name)s] %(levelname)s: %(message)s")
logger = logging.getLogger("zynclick-ai")

# ── Lazy imports to avoid circular deps ──
from models.realtime_ctr_model import ScoreInput, TrainingSignal, score_campaign_batch, train as ctr_train, get_diagnostics as ctr_diagnostics
from models.optimizer import get_optimizer_diagnostics, run_optimizer_calibration, warm_start_seed, get_shadow_ranking_config
from models.model_health import trigger_maintenance
from models.training_queue import enqueue_signal, drain_queue as tq_drain, get_queue_diagnostics
from models.retraining_worker import trigger_retraining, get_retraining_diagnostics
from models.campaign_variants import preview_variants as cv_preview


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("🚀 ZynClick AI Engine v2.0 starting on :%d", AI_ENGINE_PORT)
    yield
    logger.info("🛑 ZynClick AI Engine shutting down")


app = FastAPI(title="ZynClick AI Engine", version="2.0.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_credentials=True, allow_methods=["*"], allow_headers=["*"])

COMPONENTS = ["ctr_model", "optimizer", "health", "queue", "retrain", "variants"]


# ── Request Models ───────────────────────────────────────────────

class ScoreBatchReq(BaseModel):
    inputs: list[dict]
    variant: str = "live"
    ucb_alpha_multiplier: float = 1.0
    empirical_blend_offset: float = 0.0
    bid_lift_multiplier: float = 1.0
    score_weight_multiplier: float = 1.0
    cold_start_multiplier: float = 1.0

class TrainReq(BaseModel):
    campaign_id: str
    campaign_category: str
    ad_unit_category: str
    interests: list[str] = []
    device_target: str = "ALL"
    platform: str = "WEB"
    creative_mode: str = "IMAGE_WITH_LINK"
    label: int = 0
    lr_multiplier: float = 1.0
    ip: str = "unknown"
    user_agent: str = ""
    dwell_time_ms: int = 500

class VariantReq(BaseModel):
    campaign: dict
    count: int = 3


# ── Health ───────────────────────────────────────────────────────

@app.get("/")
async def root():
    return {"service": "ZynClick AI Engine", "version": "2.0.0", "status": "running", "components": COMPONENTS}

@app.get("/health")
async def health():
    return {"status": "healthy"}


# ── CTR Model ────────────────────────────────────────────────────

def _to_score_input(d: dict) -> ScoreInput:
    return ScoreInput(
        campaign_id=d["campaign_id"], campaign_category=d.get("campaign_category", "GENERAL"),
        ad_unit_category=d.get("ad_unit_category", "GENERAL"), interests=d.get("interests", []),
        device_target=d.get("device_target", "ALL"), platform=d.get("platform", "WEB"),
        creative_mode=d.get("creative_mode", "IMAGE_WITH_LINK"), bid_amount=d.get("bid_amount", 0))

def _to_signal(r: TrainReq) -> TrainingSignal:
    return TrainingSignal(
        campaign_id=r.campaign_id, campaign_category=r.campaign_category,
        ad_unit_category=r.ad_unit_category, interests=r.interests,
        device_target=r.device_target, platform=r.platform,
        creative_mode=r.creative_mode, label=r.label)

@app.post("/api/ai/score")
async def api_score(req: ScoreBatchReq):
    try:
        # Global Industry Standard DeepCTR Engine
        from models.advanced_deepctr_model import deepctr_engine
        results = await deepctr_engine.predict_with_aggressive_mab(
            candidates=req.inputs,
            ucb_alpha=req.ucb_alpha_multiplier * 1.25
        )
        # Format for backend compatibility
        formatted = {
            res["campaign_id"]: {
                "score": res["final_score"],
                "p_click": res["base_prediction"],
                "ucb_bonus": res["exploration_bonus"]
            } for res in results
        }
        return {"scores": formatted, "variant": req.variant}
    except Exception as e:
        logger.error(f"DeepCTR failed, falling back to basic model: {e}")
        # Fallback to older Logistic Regression model
        res = await score_campaign_batch(
            [_to_score_input(i) for i in req.inputs], req.variant,
            req.ucb_alpha_multiplier, req.empirical_blend_offset,
            req.bid_lift_multiplier, req.score_weight_multiplier, req.cold_start_multiplier)
        return {"scores": {k: v.__dict__ for k, v in res.items()}, "variant": req.variant}

@app.post("/api/ai/train")
async def api_train(req: TrainReq):
    try:
        from models.advanced_deepctr_model import deepctr_engine
        signal = req.model_dump()
        result = await deepctr_engine.train_realtime(signal)
        if result.get("status") == "dropped_fraud":
            return {"trained": False, "reason": "fraud_filter_dropped"}
            
        # Also feed the old model for redundancy
        await ctr_train(_to_signal(req), lr_mult=req.lr_multiplier)
        return {"trained": True, "engine": "deepctr"}
    except Exception as e:
        logger.error(f"DeepCTR train failed: {e}")
        await ctr_train(_to_signal(req), lr_mult=req.lr_multiplier)
        return {"trained": True, "engine": "fallback"}

@app.get("/api/ai/diagnostics")
async def api_diagnostics():
    return await ctr_diagnostics()


# ── Optimizer ────────────────────────────────────────────────────

@app.get("/api/ai/optimizer/diagnostics")
async def api_optimizer_diag():
    return await get_optimizer_diagnostics()

@app.post("/api/ai/optimizer/calibrate")
async def api_calibrate(source: str = "manual"):
    return await run_optimizer_calibration(source)

@app.post("/api/ai/optimizer/warm-start")
async def api_warm_start():
    return await warm_start_seed()

@app.get("/api/ai/optimizer/shadow-config")
async def api_shadow():
    return get_shadow_ranking_config()


# ── Maintenance ──────────────────────────────────────────────────

@app.post("/api/ai/maintenance")
async def api_maintenance(force: bool = False, source: str = "manual"):
    result = await trigger_maintenance(force=force, source=source)
    return result or {"skipped": True, "reason": "throttled"}


# ── Training Queue ───────────────────────────────────────────────

@app.post("/api/ai/queue/enqueue")
async def api_enqueue(req: TrainReq):
    return {"enqueued": await enqueue_signal(_to_signal(req))}

@app.post("/api/ai/queue/drain")
async def api_drain(source: str = "manual"):
    return await tq_drain(source=source)

@app.get("/api/ai/queue/diagnostics")
async def api_queue_diag():
    return await get_queue_diagnostics()


# ── Retraining ───────────────────────────────────────────────────

@app.post("/api/ai/retrain")
async def api_retrain(source: str = "manual"):
    return await trigger_retraining(source)

@app.get("/api/ai/retrain/diagnostics")
async def api_retrain_diag():
    return get_retraining_diagnostics()


# ── Campaign Variants ────────────────────────────────────────────

@app.post("/api/ai/variants/preview")
async def api_variants(req: VariantReq):
    return cv_preview(req.campaign, req.count)


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host=AI_ENGINE_HOST, port=AI_ENGINE_PORT)
