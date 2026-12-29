"""
ZynClick AI Engine — Configuration
Single source of truth for all hyperparameters & env vars.
"""
import os
import math
from dotenv import load_dotenv

load_dotenv()

def _float(key: str, default: float) -> float:
    try:
        value = float(os.getenv(key, str(default)))
        return value if math.isfinite(value) else default
    except (ValueError, TypeError):
        return default

def _int(key: str, default: int) -> int:
    try: return int(os.getenv(key, str(default)))
    except (ValueError, TypeError): return default

def _bool(key: str, default: bool = True) -> bool:
    return os.getenv(key, str(default)).lower() in ("true", "1", "yes")

def _clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


# ── Server ───────────────────────────────────────────────────────
AI_ENGINE_HOST = os.getenv("AI_ENGINE_HOST", "0.0.0.0")
AI_ENGINE_PORT = _int("AI_ENGINE_PORT", 8100)
REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379")
BACKEND_BASE_URL = os.getenv("BACKEND_BASE_URL", "http://localhost:3000")
AI_INTERNAL_API_KEY = os.getenv("AI_INTERNAL_API_KEY", "").strip()
AI_ENGINE_REQUIRE_AUTH = _bool("AI_ENGINE_REQUIRE_AUTH", False)
AI_REQUIRE_REDIS = _bool("AI_REQUIRE_REDIS", True)
AI_REQUIRE_BACKEND = _bool("AI_REQUIRE_BACKEND", True)

# ── CTR Model Hyperparameters ────────────────────────────────────
BASE_LEARNING_RATE = 0.062
POSITIVE_WEIGHT = 8.5
NEGATIVE_WEIGHT = 0.32
L2_REGULARIZATION = 0.001
L1_REGULARIZATION = 0.00008
MAX_WEIGHT = 8.0
GRADIENT_CLIP_THRESHOLD = 2.5
MOMENTUM_BETA = 0.92
ADAGRAD_EPSILON = 1e-7
ADAGRAD_INITIAL_ACCUMULATOR = 0.1

# Decay
DECAY_SHORT_HALF_LIFE_HOURS = 36
DECAY_MEDIUM_HALF_LIFE_HOURS = 168
DECAY_LONG_HALF_LIFE_HOURS = 720
DECAY_SHORT_WEIGHT = 0.45
DECAY_MEDIUM_WEIGHT = 0.35
DECAY_LONG_WEIGHT = 0.20

# Feature Interaction
CROSS_FEATURE_HASH_BUCKETS = 2048
QUADRATIC_INTERACTION_SCALE = 0.72
CUBIC_INTERACTION_SCALE = 0.34
INTEREST_INTERACTION_DEPTH = 2

# Confidence & Exploration
BOOTSTRAP_LOOKBACK_DAYS = _clamp(_int("AD_MODEL_BOOTSTRAP_LOOKBACK_DAYS", 30), 7, 120)
MODEL_DECAY_HALF_LIFE_HOURS = _clamp(_float("AD_MODEL_DECAY_HALF_LIFE_HOURS", 120), 24, 1080)
MODEL_MIN_CONFIDENCE_EVENTS = _clamp(_int("AD_MODEL_MIN_CONFIDENCE_EVENTS", 30), 8, 500)
MODEL_UCB_ALPHA = _clamp(_float("AD_MODEL_UCB_ALPHA", 1.35), 0.1, 4)
MODEL_MIN_DECAY_STEP_MINUTES = _clamp(_int("AD_MODEL_MIN_DECAY_STEP_MINUTES", 10), 2, 240)
MODEL_MAX_INTERESTS = _clamp(_int("AD_MODEL_MAX_INTERESTS", 8), 1, 12)
MODEL_REFRESH_INTERVAL_SECONDS = _clamp(_int("AD_MODEL_REFRESH_INTERVAL_SECONDS", 15), 5, 600)
MODEL_MIN_CTR = _clamp(_float("AD_MODEL_MIN_CTR", 0.0003), 0.0001, 0.05)
MODEL_MAX_CTR = _clamp(_float("AD_MODEL_MAX_CTR", 0.28), 0.02, 0.6)
EMPIRICAL_PRIOR_ALPHA = 2.2
EMPIRICAL_PRIOR_BETA = 48

# Calibration
CALIBRATION_LOOKBACK_HOURS = 24

# Anti-Stale
STALE_WEIGHT_THRESHOLD = 5e-6
STALE_COUNTER_THRESHOLD = 0.005
MAX_WEIGHT_MAP_SIZE = 50000

# ── Shadow Ranking ───────────────────────────────────────────────
SHADOW_RANKING_ENABLED = _bool("AD_SHADOW_RANKING_ENABLED", True)
SHADOW_UCB_ALPHA_MULTIPLIER = _clamp(_float("AD_SHADOW_UCB_ALPHA_MULTIPLIER", 1.4), 0.5, 3)
SHADOW_EMPIRICAL_BLEND_OFFSET = _clamp(_float("AD_SHADOW_EMPIRICAL_BLEND_OFFSET", 0.1), -0.2, 0.35)
SHADOW_BID_LIFT_MULTIPLIER = _clamp(_float("AD_SHADOW_BID_LIFT_MULTIPLIER", 0.94), 0.6, 1.3)
SHADOW_SCORE_WEIGHT_MULTIPLIER = _clamp(_float("AD_SHADOW_SCORE_WEIGHT_MULTIPLIER", 1.05), 0.6, 1.5)
SHADOW_COLD_START_MULTIPLIER = _clamp(_float("AD_SHADOW_COLD_START_MULTIPLIER", 0.9), 0.2, 2)

# ── Maintenance ──────────────────────────────────────────────────
OPTIMIZER_CALIBRATION_MIN_INTERVAL_MS = max(_int("OPTIMIZER_CALIBRATION_MIN_INTERVAL_MS", 1_200_000), 60_000)
HEALTH_SCORE_CRITICAL_THRESHOLD = 0.3
HEALTH_SCORE_WARNING_THRESHOLD = 0.6
AUTO_RETRAIN_ON_CRITICAL = _bool("OPTIMIZER_AUTO_RETRAIN_ON_CRITICAL", True)

# ── Offline Queue ────────────────────────────────────────────────
OFFLINE_QUEUE_KEY = "optimizer:offline-training:queue:v2"
OFFLINE_QUEUE_SUMMARY_KEY = "optimizer:offline-training:summary:v2"
OFFLINE_QUEUE_MAX_ITEMS = max(_int("OPTIMIZER_OFFLINE_QUEUE_MAX_ITEMS", 8000), 200)
OFFLINE_QUEUE_BATCH_SIZE = max(_int("OPTIMIZER_OFFLINE_QUEUE_BATCH_SIZE", 200), 10)
OFFLINE_QUEUE_SUMMARY_TTL_SECONDS = max(_int("OPTIMIZER_OFFLINE_QUEUE_SUMMARY_TTL_SECONDS", 1_209_600), 3600)
OFFLINE_QUEUE_REPLAY_LEARNING_MULTIPLIER = _clamp(_float("OPTIMIZER_OFFLINE_REPLAY_LEARNING_MULTIPLIER", 0.35), 0.05, 1)

# ── Retraining Worker ────────────────────────────────────────────
OFFLINE_RETRAIN_ENABLED = _bool("OPTIMIZER_OFFLINE_RETRAIN_ENABLED", True)
OFFLINE_RETRAIN_LOOKBACK_HOURS = max(_int("OPTIMIZER_OFFLINE_RETRAIN_LOOKBACK_HOURS", 96), 1)
OFFLINE_RETRAIN_REPLAY_LIMIT = max(_int("OPTIMIZER_OFFLINE_RETRAIN_REPLAY_LIMIT", 400), 20)
OFFLINE_RETRAIN_LEARNING_MULTIPLIER = max(_float("OPTIMIZER_OFFLINE_RETRAIN_LEARNING_MULTIPLIER", 0.22), 0.01)
OFFLINE_RETRAIN_PASSES = max(_int("OPTIMIZER_OFFLINE_RETRAIN_PASSES", 3), 1)
OFFLINE_RETRAIN_PASS_DECAY = [1.0, 0.6, 0.35, 0.2, 0.12]
OFFLINE_RETRAIN_CLICK_PRIORITY = max(_float("OPTIMIZER_OFFLINE_RETRAIN_CLICK_PRIORITY", 3.0), 1)

# ── AI / Gemini ──────────────────────────────────────────────────
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")
CHROMA_PERSIST_DIR = os.getenv("CHROMA_PERSIST_DIR", "./chroma_db")

# ── Google Ads ───────────────────────────────────────────────────
GOOGLE_ADS_DEVELOPER_TOKEN = os.getenv("GOOGLE_ADS_DEVELOPER_TOKEN", "")
GOOGLE_ADS_LOGIN_CUSTOMER_ID = os.getenv("GOOGLE_ADS_LOGIN_CUSTOMER_ID")

# ── Video / GCS ──────────────────────────────────────────────────
GCS_BUCKET_NAME = os.getenv("GCS_BUCKET_NAME", "")
GCP_PROJECT_ID = os.getenv("GCP_PROJECT_ID", "")
GCP_REGION = os.getenv("GCP_REGION", "us-central1")
