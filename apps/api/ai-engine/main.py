"""
ZynClick AI Engine — Unified FastAPI Server (v2.0)
All 9 components in one clean API.
"""
from __future__ import annotations
import asyncio, hashlib, hmac, logging, sys, os, math

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, ValidationError, model_validator
from contextlib import asynccontextmanager
from config import AI_ENGINE_HOST, AI_ENGINE_PORT
from utils.db import close_client, check_backend
from utils.cache import close_redis, is_redis_ready
import config as C

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(name)s] %(levelname)s: %(message)s")
logger = logging.getLogger("zynclick-ai")

# ── Lazy imports to avoid circular deps ──
from models.realtime_ctr_model import ScoreInput, TrainingSignal, score_campaign_batch, train as ctr_train, get_diagnostics as ctr_diagnostics
from models.optimizer import get_optimizer_diagnostics, run_optimizer_calibration, warm_start_seed, get_shadow_ranking_config
from models.model_health import trigger_maintenance
from models.training_queue import enqueue_signal, drain_queue as tq_drain, get_queue_diagnostics
from models.retraining_worker import trigger_retraining, get_retraining_diagnostics
from models.campaign_variants import preview_variants as cv_preview
from models.offline_evaluation import evaluate_predictions


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("🚀 ZynClick AI Engine v2.0 starting on :%d", AI_ENGINE_PORT)
    if (C.AI_ENGINE_REQUIRE_AUTH or C.AI_INTERNAL_API_KEY) and len(C.AI_INTERNAL_API_KEY) < 32:
        raise RuntimeError("AI_INTERNAL_API_KEY must contain at least 32 characters")
    grpc_server = None
    if os.getenv("AI_ENGINE_GRPC_ENABLED", "false").lower() == "true":
        from grpc_server import start_grpc
        grpc_server = await start_grpc()
    try:
        yield
    finally:
        await close_client()
        await close_redis()
        if grpc_server is not None:
            await grpc_server.stop(5)
        logger.info("🛑 ZynClick AI Engine shutting down")


app = FastAPI(title="ZynClick AI Engine", version="2.0.0", lifespan=lifespan)
ai_origins = [origin.strip() for origin in os.getenv("AI_CORS_ORIGINS", "").split(",") if origin.strip()]
if ai_origins:
    app.add_middleware(CORSMiddleware, allow_origins=ai_origins, allow_credentials=False,
                       allow_methods=["GET", "POST"], allow_headers=["Content-Type", "Authorization"])


@app.middleware("http")
async def authenticate_ai_requests(request: Request, call_next):
    key = C.AI_INTERNAL_API_KEY
    if request.method != "OPTIONS" and request.url.path.startswith("/api/ai/") and key:
        supplied = request.headers.get("X-ZynClick-Internal-Key", "")
        if not hmac.compare_digest(hashlib.sha256(key.encode()).digest(),
                                   hashlib.sha256(supplied.encode()).digest()):
            return JSONResponse(status_code=401, content={"error": "Unauthorized"})
    return await call_next(request)

COMPONENTS = ["ctr_model", "optimizer", "health", "queue", "retrain", "variants"]


# ── Request Models ───────────────────────────────────────────────

class ScoreBatchReq(BaseModel):
    inputs: list[dict] = Field(max_length=1000)
    variant: str = "live"
    ucb_alpha_multiplier: float = Field(default=1.0, allow_inf_nan=False)
    empirical_blend_offset: float = Field(default=0.0, allow_inf_nan=False)
    bid_lift_multiplier: float = Field(default=1.0, allow_inf_nan=False)
    score_weight_multiplier: float = Field(default=1.0, allow_inf_nan=False)
    cold_start_multiplier: float = Field(default=1.0, allow_inf_nan=False)

class FeatureRequest(BaseModel):
    @model_validator(mode="before")
    @classmethod
    def accept_legacy_features(cls, value):
        if not isinstance(value, dict):
            return value
        data = dict(value)
        if "campaign_category" not in data and "category" in data:
            data["campaign_category"] = data["category"]
        if "device_target" not in data and "device_type" in data:
            data["device_target"] = data["device_type"]
        if "interests" not in data and data.get("interest_tag") not in (None, "", "none"):
            data["interests"] = [data["interest_tag"]]
        if "platform" not in data and data.get("os") in ("WEB", "APP", "CTV"):
            data["platform"] = data["os"]
        return data

class ScoreCandidate(FeatureRequest):
    campaign_id: str = Field(min_length=1)
    campaign_category: str = "GENERAL"
    ad_unit_category: str = "GENERAL"
    interests: list[str] = Field(default_factory=list)
    device_target: str = "ALL"
    platform: str = "WEB"
    creative_mode: str = "IMAGE_WITH_LINK"
    bid_amount: float = Field(default=0, ge=0, allow_inf_nan=False)

class TrainReq(FeatureRequest):
    campaign_id: str
    campaign_category: str = "GENERAL"
    ad_unit_category: str = "GENERAL"
    interests: list[str] = Field(default_factory=list)
    device_target: str = "ALL"
    platform: str = "WEB"
    creative_mode: str = "IMAGE_WITH_LINK"
    label: int = Field(default=0, ge=0, le=1)
    lr_multiplier: float = Field(default=1.0, allow_inf_nan=False)
    baseline_already_applied: bool = False
    ip: str = "unknown"
    user_agent: str = ""
    dwell_time_ms: int = 500

class VariantReq(BaseModel):
    campaign: dict
    count: int = 3

class EvaluationRow(BaseModel):
    label: int = Field(ge=0, le=1, strict=True)
    probability: float = Field(ge=0, le=1, allow_inf_nan=False)
    baseline: float | None = Field(default=None, ge=0, le=1, allow_inf_nan=False)
    segment: str | None = Field(default=None, min_length=1, max_length=64, pattern=r"^[A-Za-z0-9][A-Za-z0-9_. -]{0,63}$")

class EvaluationRequest(BaseModel):
    rows: list[EvaluationRow] = Field(min_length=1, max_length=10000)
    bins: int = Field(default=10, ge=2, le=50)
    threshold: float = Field(default=0.5, ge=0, le=1, allow_inf_nan=False)

@app.post("/api/ai/evaluate")
async def api_evaluate(req: EvaluationRequest):
    try:
        return await asyncio.to_thread(evaluate_predictions, [row.model_dump() for row in req.rows], req.bins, req.threshold)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


# ── Health ───────────────────────────────────────────────────────

@app.get("/")
async def root():
    return {"service": "ZynClick AI Engine", "version": "2.0.0", "status": "running", "components": COMPONENTS}

@app.get("/health")
async def health():
    return {"status": "healthy"}



@app.get("/ready")
async def readiness():
    try:
        redis_ok, backend_ok = await asyncio.wait_for(asyncio.gather(
            is_redis_ready() if C.AI_REQUIRE_REDIS else asyncio.sleep(0, result=True),
            check_backend() if C.AI_REQUIRE_BACKEND else asyncio.sleep(0, result=True),
        ), timeout=4)
    except Exception as exc:
        logger.warning("AI readiness probe failed: %s", exc)
        redis_ok, backend_ok = False, False
    ready = bool(redis_ok and backend_ok)
    return JSONResponse(status_code=200 if ready else 503,
                        content={"ready": ready, "redis": redis_ok, "backend": backend_ok})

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
    if len(req.inputs) > 1000 or any(not isinstance(item.get("campaign_id"), str) or not item["campaign_id"].strip() for item in req.inputs):
        raise HTTPException(status_code=422, detail="Provide at most 1000 inputs with campaign_id")
    try:
        candidates = [ScoreCandidate.model_validate(item).model_dump() for item in req.inputs]
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail="Invalid score input") from exc
    if len({item["campaign_id"] for item in candidates}) != len(candidates):
        raise HTTPException(status_code=422, detail="Duplicate campaign_id")
    # The baseline supplies calibrated scores and exploration for every candidate.
    results = await score_campaign_batch(
        [_to_score_input(i) for i in candidates], req.variant,
        req.ucb_alpha_multiplier, req.empirical_blend_offset,
        req.bid_lift_multiplier, req.score_weight_multiplier, req.cold_start_multiplier)
    # A newly initialized neural network has random weights. Use the trained
    # checkpoint only after one has been saved by the training worker.
    checkpoint = os.getenv("AI_WEIGHTS_PATH", os.path.join(os.path.dirname(__file__), "models", "deepfm_weights_v2.pth"))
    try:
        if os.path.isfile(checkpoint) and candidates:
            from models.advanced_deepctr_model import deepctr_engine
            predictions = await deepctr_engine.predict_ctr(candidates)
            for candidate, prediction in zip(candidates, predictions):
                result = results[candidate["campaign_id"]]
                if math.isfinite(prediction) and 0 <= prediction <= 1:
                    blended = min(C.MODEL_MAX_CTR, max(C.MODEL_MIN_CTR,
                        result.predicted_ctr * 0.75 + prediction * 0.25))
                    bid_lift = min(1.8, max(0.35, math.log1p(candidate["bid_amount"]) /
                        math.log(151) * min(1.5, max(0.5, req.bid_lift_multiplier))))
                    score_weight = min(1.6, max(0.5, req.score_weight_multiplier))
                    result.score = round(result.score + (blended - result.predicted_ctr) *
                        1250 * bid_lift * score_weight, 4)
                    result.predicted_ctr = round(blended, 6)
    except Exception as e:
        logger.warning("DeepFM inference unavailable; using baseline: %s", e)
    return {"scores": {
        k: {**vars(v), "p_click": v.predicted_ctr, "ucb_bonus": v.exploration_bonus}
        for k, v in results.items()
    }, "variant": req.variant}

@app.post("/api/ai/train")
async def api_train(req: TrainReq):
    # Node sends this flag after its own shared baseline update. The optional
    # DeepCTR model can still learn without applying the baseline twice.
    try:
        from models.advanced_deepctr_model import deepctr_engine
        result = await deepctr_engine.train_realtime(req.model_dump())
        if result.get("status") == "dropped_fraud":
            return {"trained": False, "reason": "fraud_filter_dropped"}
    except Exception as exc:
        logger.warning("DeepCTR training unavailable: %s", exc)
        if req.baseline_already_applied:
            return {"trained": False, "reason": "deepctr_unavailable"}
        trained = await ctr_train(_to_signal(req), lr_mult=req.lr_multiplier)
        return {"trained": bool(trained), "engine": "fallback"}
    if not req.baseline_already_applied:
        trained = await ctr_train(_to_signal(req), lr_mult=req.lr_multiplier)
        return {"trained": bool(trained), "engine": "deepctr_and_baseline"}
    return {"trained": True, "engine": "deepctr"}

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
