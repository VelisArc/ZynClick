"""
Realtime CTR Prediction Model — Online logistic regression with SGD+Momentum+AdaGrad,
cross-feature interactions, multi-resolution time decay, and UCB exploration.
"""
from __future__ import annotations
import math, time, logging, json
from datetime import datetime, timezone
from dataclasses import dataclass, field
from utils.math_utils import clamp, sigmoid, logit, clip_gradient, normalize_interest_list, cross_feature_hash, triple_feature_hash
from utils.cache import get_cache, set_cache, get_redis
import config as C

logger = logging.getLogger(__name__)

MODEL_CACHE_KEY, MODEL_CALIBRATION_KEY, MODEL_STATE_VERSION = "realtime_ctr_model_v2", "realtime_ctr_calibration_v2", 3
MODEL_TTL, CALIB_TTL = 60*60*24*30, 60*60*24*14
NumMap = dict[str, float]

def _rw(m: NumMap, k: str) -> float: return v if math.isfinite(v := m.get(k, 0.0)) else 0.0
def _rc(m: NumMap, k: str) -> float: return v if (math.isfinite(v := m.get(k, 0.0)) and v > 0) else 0.0

def _uw(m: NumMap, k: str, grad: float, lr: float):
    m[k] = clamp(_rw(m, k) + lr * (grad - C.L2_REGULARIZATION * _rw(m, k)), -C.MAX_WEIGHT, C.MAX_WEIGHT)

def _uw_momentum(w: NumMap, mo: NumMap, ac: NumMap|None, k: str, r_grad: float, b_lr: float):
    cur, prev_v = _rw(w, k), _rw(mo, k)
    grad = clip_gradient(r_grad) - C.L2_REGULARIZATION * cur - (C.L1_REGULARIZATION * math.copysign(1, cur) if cur != 0 else 0)
    vel = mo[k] = clamp(C.MOMENTUM_BETA * prev_v + (1 - C.MOMENTUM_BETA) * grad, -C.MAX_WEIGHT, C.MAX_WEIGHT)
    alr = b_lr
    if ac is not None:
        na = ac[k] = ac.get(k, C.ADAGRAD_INITIAL_ACCUMULATOR) + grad * grad
        alr = b_lr / (math.sqrt(na) + C.ADAGRAD_EPSILON)
    w[k] = clamp(cur + alr * vel, -C.MAX_WEIGHT, C.MAX_WEIGHT)

def _prune(m: NumMap, th: float = C.STALE_WEIGHT_THRESHOLD):
    for k in [k for k, v in m.items() if not math.isfinite(v) or abs(v) <= th]: del m[k]

def _prune_limit(m: NumMap, mx: int):
    if len(m) > mx:
        for k, _ in sorted(m.items(), key=lambda x: abs(x[1]))[:-mx]: del m[k]

def _decay(m: NumMap, f: float, prune_th: float = C.STALE_WEIGHT_THRESHOLD):
    if 0 < f < 1:
        for k in m: m[k] *= f
        _prune(m, prune_th)

@dataclass
class ModelState:
    version: int = MODEL_STATE_VERSION
    bias: float = -2.4
    campaign_weights: NumMap = field(default_factory=dict)
    category_weights: NumMap = field(default_factory=dict)
    interest_weights: NumMap = field(default_factory=dict)
    device_weights: NumMap = field(default_factory=dict)
    platform_weights: NumMap = field(default_factory=dict)
    category_pair_weights: NumMap = field(default_factory=dict)
    interest_category_weights: NumMap = field(default_factory=dict)
    cross_feature_weights: NumMap = field(default_factory=dict)
    geo_weights: NumMap = field(default_factory=dict)
    hour_weights: NumMap = field(default_factory=dict)
    device_platform_weights: NumMap = field(default_factory=dict)
    momentum_bias: float = 0.0
    momentum_campaign: NumMap = field(default_factory=dict)
    momentum_category: NumMap = field(default_factory=dict)
    momentum_interest: NumMap = field(default_factory=dict)
    momentum_device: NumMap = field(default_factory=dict)
    momentum_platform: NumMap = field(default_factory=dict)
    adagrad_campaign: NumMap = field(default_factory=dict)
    adagrad_category: NumMap = field(default_factory=dict)
    adagrad_interest: NumMap = field(default_factory=dict)
    campaign_impressions: NumMap = field(default_factory=dict)
    campaign_clicks: NumMap = field(default_factory=dict)
    campaign_last_seen: NumMap = field(default_factory=dict)
    events: float = 0
    positives: float = 0
    training_loss_ema: float = 0
    updated_at: str = ""
    last_decay_at: str = ""

    def to_dict(self) -> dict: return {k: (dict(v) if isinstance(v, dict) else v) for k, v in self.__dict__.items()}

    @classmethod
    def from_dict(cls, d: dict) -> "ModelState":
        s = cls()
        for k, v in d.items():
            if hasattr(s, k):
                if isinstance(getattr(s, k), dict): setattr(s, k, {kk: float(vv) for kk, vv in v.items() if (lambda x: math.isfinite(float(x)) if type(x) in (int, float, str) else False)(vv)})
                elif isinstance(getattr(s, k), (float, int)): setattr(s, k, type(getattr(s, k))(v) if (lambda x: math.isfinite(float(x)) if type(x) in (int, float, str) else False)(v) else getattr(s, k))
                elif isinstance(getattr(s, k), str): setattr(s, k, str(v) if v else getattr(s, k))
        s.version = MODEL_STATE_VERSION
        return s

@dataclass
class CalibrationProfile:
    version: int = 1
    model_key: str = MODEL_CACHE_KEY
    multiplier: float = 1.0
    bias_offset: float = 0.0
    empirical_blend_bonus: float = 0.0
    sample_size: int = 0
    campaign_sample_size: int = 0
    average_predicted_ctr: float = 0.0
    observed_ctr: float = 0.0
    mae: float = 0.0
    shadow_divergence_rate: float = 0.0
    updated_at: str = ""
    source: str = "bootstrap"

    def to_dict(self) -> dict: return dict(self.__dict__)

    @classmethod
    def from_dict(cls, d: dict) -> "CalibrationProfile":
        c = cls()
        for k, v in d.items():
            if hasattr(c, k) and v is not None:
                try: setattr(c, k, type(getattr(c, k))(v))
                except: pass
        c.multiplier, c.bias_offset, c.empirical_blend_bonus = clamp(c.multiplier, 0.6, 1.5), clamp(c.bias_offset, -1.4, 1.4), clamp(c.empirical_blend_bonus, 0, 0.24)
        return c

@dataclass
class ScoreInput:
    campaign_id: str
    campaign_category: str
    ad_unit_category: str
    interests: list[str]
    device_target: str
    platform: str
    creative_mode: str
    bid_amount: float = 0.0

@dataclass
class TrainingSignal:
    campaign_id: str
    campaign_category: str
    ad_unit_category: str
    interests: list[str]
    device_target: str
    platform: str
    creative_mode: str
    label: int

@dataclass
class ScoreResult:
    score: float
    predicted_ctr: float
    trust_score: float
    confidence: float
    sample_size: float
    exploration_bonus: float

_state: ModelState | None = None
_calib: CalibrationProfile | None = None
_state_loaded_at: float = 0
_calib_loaded_at: float = 0

def _apply_time_decay(st: ModelState) -> bool:
    try: src = datetime.fromisoformat(st.last_decay_at or st.updated_at).replace(tzinfo=timezone.utc).timestamp() * 1000
    except: st.last_decay_at = datetime.now(timezone.utc).isoformat(); return True
    if (elapsed := time.time() * 1000 - src) < C.MODEL_MIN_DECAY_STEP_MINUTES * 60000: return False
    hr = elapsed / 3600000
    wf = C.DECAY_SHORT_WEIGHT * (0.5 ** (hr / C.DECAY_SHORT_HALF_LIFE_HOURS)) + C.DECAY_MEDIUM_WEIGHT * (0.5 ** (hr / C.DECAY_MEDIUM_HALF_LIFE_HOURS)) + C.DECAY_LONG_WEIGHT * (0.5 ** (hr / C.DECAY_LONG_HALF_LIFE_HOURS))
    cf, mf = 0.5 ** (hr / (C.DECAY_MEDIUM_HALF_LIFE_HOURS * 2.4)), 0.5 ** (hr / C.DECAY_MEDIUM_HALF_LIFE_HOURS)
    if not (0 < wf < 1): st.last_decay_at = datetime.now(timezone.utc).isoformat(); return False

    st.bias, st.momentum_bias = clamp(st.bias * wf, -C.MAX_WEIGHT, C.MAX_WEIGHT), clamp(st.momentum_bias * mf, -C.MAX_WEIGHT, C.MAX_WEIGHT)
    for m in [st.campaign_weights, st.category_weights, st.interest_weights, st.device_weights, st.platform_weights, st.category_pair_weights, st.interest_category_weights, st.cross_feature_weights, st.geo_weights, st.hour_weights, st.device_platform_weights]: _decay(m, wf)
    for m in [st.momentum_campaign, st.momentum_category, st.momentum_interest, st.momentum_device, st.momentum_platform]: _decay(m, mf)
    for m in [st.campaign_impressions, st.campaign_clicks]: _decay(m, cf, C.STALE_COUNTER_THRESHOLD)
    st.events, st.positives = max(st.events * cf, 0), max(st.positives * cf, 0)
    _prune_limit(st.campaign_weights, C.MAX_WEIGHT_MAP_SIZE); _prune_limit(st.interest_category_weights, C.MAX_WEIGHT_MAP_SIZE); _prune_limit(st.cross_feature_weights, C.CROSS_FEATURE_HASH_BUCKETS)
    st.last_decay_at = datetime.now(timezone.utc).isoformat()
    return True

def _predict(st: ModelState, ctx: ScoreInput | TrainingSignal) -> float:
    lin = st.bias + _rw(st.campaign_weights, ctx.campaign_id) + _rw(st.category_weights, ctx.campaign_category) + _rw(st.device_weights, ctx.device_target) + _rw(st.platform_weights, ctx.platform) + _rw(st.category_pair_weights, f"{ctx.campaign_category}|{ctx.ad_unit_category}") * 0.88 + _rw(st.device_platform_weights, f"{ctx.device_target}|{ctx.platform}") * 0.65 + (0.34 if ctx.campaign_category == ctx.ad_unit_category else 0) + (0.06 if ctx.creative_mode == "IMAGE_ONLY" else 0)
    ints = normalize_interest_list(ctx.interests, C.MODEL_MAX_INTERESTS)
    for i in ints: lin += _rw(st.interest_weights, i) * 0.62 + _rw(st.interest_category_weights, f"{i}|{ctx.campaign_category}") * 0.38
    if len(ints) >= C.INTEREST_INTERACTION_DEPTH:
        for a in range(min(len(ints), 4)):
            for b in range(a+1, min(len(ints), 4)): lin += _rw(st.cross_feature_weights, cross_feature_hash(ints[a], ints[b])) * 0.24
    lin += _rw(st.cross_feature_weights, cross_feature_hash(ctx.campaign_id, ctx.campaign_category)) * C.QUADRATIC_INTERACTION_SCALE + _rw(st.cross_feature_weights, cross_feature_hash(ctx.device_target, ctx.campaign_id)) * C.QUADRATIC_INTERACTION_SCALE * 0.6 + _rw(st.cross_feature_weights, cross_feature_hash(ctx.campaign_category, ctx.platform)) * C.QUADRATIC_INTERACTION_SCALE * 0.55 + _rw(st.cross_feature_weights, triple_feature_hash(ctx.campaign_id, ctx.campaign_category, ctx.platform)) * C.CUBIC_INTERACTION_SCALE + _rw(st.hour_weights, f"h_{datetime.now(timezone.utc).hour // 4}") * 0.28
    return clamp(sigmoid(lin), C.MODEL_MIN_CTR, C.MODEL_MAX_CTR)

def _update(st: ModelState, sig: TrainingSignal, lr_mult: float):
    pred, err, imps, clicks = _predict(st, sig), sig.label - _predict(st, sig), _rc(st.campaign_impressions, sig.campaign_id), _rc(st.campaign_clicks, sig.campaign_id)
    conf = clamp(math.log1p(max(0, imps)) / math.log1p(max(C.MODEL_MIN_CONFIDENCE_EVENTS, 1)), 0, 1)
    lr = C.BASE_LEARNING_RATE * (C.POSITIVE_WEIGHT if sig.label == 1 else C.NEGATIVE_WEIGHT) * (1.0 / math.sqrt(1 + st.events / 1800)) * (1.35 if imps < C.MODEL_MIN_CONFIDENCE_EVENTS else 1.0) * clamp(1 - conf * 0.28, 0.62, 1.08) * clamp(lr_mult if math.isfinite(lr_mult) else 1.0, 0.05, 3.0) * clamp(1 + abs(err) * 0.8, 1, 2.2)
    st.momentum_bias = clamp(C.MOMENTUM_BETA * st.momentum_bias + (1-C.MOMENTUM_BETA) * clip_gradient(err), -C.MAX_WEIGHT, C.MAX_WEIGHT)
    st.bias = clamp(st.bias + lr * st.momentum_bias, -C.MAX_WEIGHT, C.MAX_WEIGHT)
    
    _uw_momentum(st.campaign_weights, st.momentum_campaign, st.adagrad_campaign, sig.campaign_id, err, lr); _uw_momentum(st.category_weights, st.momentum_category, st.adagrad_category, sig.campaign_category, err, lr); _uw_momentum(st.device_weights, st.momentum_device, None, sig.device_target, err*0.9, lr); _uw_momentum(st.platform_weights, st.momentum_platform, None, sig.platform, err*0.9, lr)
    _uw(st.category_pair_weights, f"{sig.campaign_category}|{sig.ad_unit_category}", err*0.95, lr); _uw(st.device_platform_weights, f"{sig.device_target}|{sig.platform}", err*0.65, lr)
    ints = normalize_interest_list(sig.interests, C.MODEL_MAX_INTERESTS)
    for i in ints:
        _uw_momentum(st.interest_weights, st.momentum_interest, st.adagrad_interest, i, err*0.72, lr); _uw(st.interest_category_weights, f"{i}|{sig.campaign_category}", err*0.55, lr)
    if len(ints) >= C.INTEREST_INTERACTION_DEPTH:
        for a in range(min(len(ints), 4)):
            for b in range(a+1, min(len(ints), 4)): _uw(st.cross_feature_weights, cross_feature_hash(ints[a], ints[b]), err*0.28, lr*0.7)
    _uw(st.cross_feature_weights, cross_feature_hash(sig.campaign_id, sig.campaign_category), err*C.QUADRATIC_INTERACTION_SCALE, lr*0.65); _uw(st.cross_feature_weights, cross_feature_hash(sig.device_target, sig.campaign_id), err*C.QUADRATIC_INTERACTION_SCALE*0.6, lr*0.5); _uw(st.cross_feature_weights, cross_feature_hash(sig.campaign_category, sig.platform), err*C.QUADRATIC_INTERACTION_SCALE*0.55, lr*0.5); _uw(st.cross_feature_weights, triple_feature_hash(sig.campaign_id, sig.campaign_category, sig.platform), err*C.CUBIC_INTERACTION_SCALE, lr*0.4); _uw(st.hour_weights, f"h_{datetime.now(timezone.utc).hour // 4}", err*0.3, lr*0.5)

    st.campaign_impressions[sig.campaign_id], st.campaign_last_seen[sig.campaign_id], st.events, st.positives = imps + 1, time.time() * 1000, st.events + 1, st.positives + sig.label
    if sig.label == 1: st.campaign_clicks[sig.campaign_id] = clicks + 1
    st.training_loss_ema = st.training_loss_ema * 0.995 + -(sig.label * math.log(max(pred, 1e-7)) + (1-sig.label) * math.log(max(1-pred, 1e-7))) * 0.005

async def load_state() -> ModelState:
    global _state, _state_loaded_at
    if _state and time.time() - _state_loaded_at < C.MODEL_REFRESH_INTERVAL_SECONDS: return _state
    if (c := await get_cache(MODEL_CACHE_KEY)): _state, _state_loaded_at = ModelState.from_dict(c), time.time(); return _state
    if _state: return _state
    _state, _state.updated_at, _state.last_decay_at, _state_loaded_at = ModelState(), datetime.now(timezone.utc).isoformat(), datetime.now(timezone.utc).isoformat(), time.time()
    return _state

async def load_calibration() -> CalibrationProfile:
    global _calib, _calib_loaded_at
    if _calib and time.time() - _calib_loaded_at < C.MODEL_REFRESH_INTERVAL_SECONDS: return _calib
    if (c := await get_cache(MODEL_CALIBRATION_KEY)): _calib, _calib_loaded_at = CalibrationProfile.from_dict(c), time.time(); return _calib
    if _calib: return _calib
    _calib, _calib.updated_at, _calib_loaded_at = CalibrationProfile(), datetime.now(timezone.utc).isoformat(), time.time()
    await set_cache(MODEL_CALIBRATION_KEY, _calib.to_dict(), CALIB_TTL)
    return _calib

async def persist_state(st: ModelState):
    global _state, _state_loaded_at
    st.version, st.updated_at = MODEL_STATE_VERSION, datetime.now(timezone.utc).isoformat()
    if not st.last_decay_at: st.last_decay_at = st.updated_at
    _state, _state_loaded_at = st, time.time()
    await set_cache(MODEL_CACHE_KEY, st.to_dict(), MODEL_TTL)

async def persist_calibration(p: CalibrationProfile) -> CalibrationProfile:
    global _calib, _calib_loaded_at
    p.updated_at = datetime.now(timezone.utc).isoformat()
    _calib, _calib_loaded_at = CalibrationProfile.from_dict(p.to_dict()), time.time()
    await set_cache(MODEL_CALIBRATION_KEY, _calib.to_dict(), CALIB_TTL)
    return _calib

async def score_campaign_batch(inputs: list[ScoreInput], variant: str = "live", ucb_a_m: float = 1, eb_off: float = 0, bl_m: float = 1, sw_m: float = 1, cs_m: float = 1) -> dict:
    if not inputs: return {}
    st, cal = await load_state(), await load_calibration()
    _apply_time_decay(st)
    ev, ucb_a, blm, swm, csm = max(st.events, 1), C.MODEL_UCB_ALPHA * clamp(ucb_a_m, 0.25, 4), clamp(bl_m, 0.5, 1.5), clamp(sw_m, 0.5, 1.6), clamp(cs_m, 0.25, 2)
    res = {}
    for i in inputs:
        pctr, imps, clicks = _predict(st, i), _rc(st.campaign_impressions, i.campaign_id), _rc(st.campaign_clicks, i.campaign_id)
        conf = clamp(math.log1p(max(0, imps)) / math.log1p(max(C.MODEL_MIN_CONFIDENCE_EVENTS, 1)), 0, 1)
        ectr = clamp((C.EMPIRICAL_PRIOR_ALPHA + clicks) / max(C.EMPIRICAL_PRIOR_ALPHA + C.EMPIRICAL_PRIOR_BETA + imps, 1), C.MODEL_MIN_CTR, C.MODEL_MAX_CTR)
        ebw = clamp(0.18 + conf*0.62 + cal.empirical_blend_bonus + eb_off, 0.08, 0.96)
        cctr = clamp(sigmoid(logit(clamp(pctr*(1-ebw) + ectr*ebw, C.MODEL_MIN_CTR, C.MODEL_MAX_CTR)) + cal.bias_offset) * cal.multiplier, C.MODEL_MIN_CTR, C.MODEL_MAX_CTR)
        eb = ucb_a * math.sqrt(math.log(ev+2) / max(imps+1, 1))
        bl = clamp((math.log1p(max(i.bid_amount, 0)) / math.log(151)) * blm, 0.35, 1.8)
        ts = clamp(cctr*68 + conf*32 + (10 if imps >= C.MODEL_MIN_CONFIDENCE_EVENTS else 0) + (1.5 if variant=="shadow" else 0), 1, 100)
        res[i.campaign_id] = ScoreResult(
            score=round((cctr*1250 + eb*120 + (18 * csm if imps < 4 else 0)) * bl * swm, 4),
            predicted_ctr=round(cctr, 6), trust_score=round(ts, 2), confidence=round(conf, 4),
            sample_size=round(imps, 2), exploration_bonus=round(eb, 5))
    return res

async def train(sig: TrainingSignal, lr_mult: float = 1.0) -> bool:
    # Node and Python share this Redis key. Re-read on conflicts and publish
    # only a state derived from the exact version that was compared.
    global _state, _state_loaded_at
    compare_and_set = """
local current = redis.call('GET', KEYS[1]) or ''
if current ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
return 1
"""
    try:
        redis = await get_redis()
        for _ in range(5):
            raw = await redis.get(MODEL_CACHE_KEY)
            st = ModelState.from_dict(json.loads(raw)) if raw else ModelState()
            _apply_time_decay(st)
            _update(st, sig, lr_mult)
            st.version = MODEL_STATE_VERSION
            st.updated_at = datetime.now(timezone.utc).isoformat()
            if not st.last_decay_at:
                st.last_decay_at = st.updated_at
            encoded = json.dumps(st.to_dict(), separators=(",", ":"), allow_nan=False)
            if await redis.eval(compare_and_set, 1, MODEL_CACHE_KEY, raw or "", encoded, MODEL_TTL):
                _state, _state_loaded_at = st, time.time()
                return True
        logger.warning("Concurrent optimizer updates exceeded retry limit")
    except Exception as exc:
        logger.warning("Optimizer update was not persisted: %s", exc)
    return False

async def get_diagnostics() -> dict:
    st, cal = await load_state(), await load_calibration()
    _apply_time_decay(st)
    return {"model_key": MODEL_CACHE_KEY, "state_version": st.version, "events": round(st.events, 2), "positives": round(st.positives, 2), "empirical_ctr": round(st.positives / max(st.events, 1), 6), "bias": round(st.bias, 6), "updated_at": st.updated_at, "last_decay_at": st.last_decay_at, "weight_counts": {"total": sum(len(m) for m in [st.campaign_weights, st.category_weights, st.interest_weights, st.device_weights, st.platform_weights, st.category_pair_weights, st.interest_category_weights, st.cross_feature_weights, st.geo_weights, st.hour_weights, st.device_platform_weights])}, "calibration": cal.to_dict(), "training_loss_ema": round(st.training_loss_ema, 6)}
