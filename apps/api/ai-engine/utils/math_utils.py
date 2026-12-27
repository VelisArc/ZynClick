"""Math helpers used across the ML model pipeline."""

from __future__ import annotations
import math
import re


def clamp(value: float, lo: float, hi: float) -> float:
    """Clamp *value* between *lo* and *hi*."""
    return max(lo, min(hi, value))


def sigmoid(x: float) -> float:
    """Numerically stable sigmoid."""
    if x > 20:
        return 1.0
    if x < -20:
        return 0.0
    return 1.0 / (1.0 + math.exp(-x))


def logit(p: float) -> float:
    """Inverse sigmoid (log-odds)."""
    bounded = clamp(p, 1e-6, 1 - 1e-6)
    return math.log(bounded / (1 - bounded))


def clip_gradient(gradient: float, threshold: float = 2.5) -> float:
    """Clip gradient to [-threshold, threshold]."""
    return clamp(gradient, -threshold, threshold)


def safe_float(value, default: float = 0.0) -> float:
    """Parse *value* to float, returning *default* on failure."""
    try:
        parsed = float(value)
        return parsed if math.isfinite(parsed) else default
    except (TypeError, ValueError):
        return default


def safe_int(value, default: int = 0) -> int:
    """Parse *value* to int, returning *default* on failure."""
    try:
        parsed = int(value)
        return parsed if math.isfinite(float(parsed)) else default
    except (TypeError, ValueError):
        return default


def normalize_interest(value: str) -> str | None:
    """Normalize an interest tag to uppercase, or None if invalid."""
    normalized = value.strip().upper()
    if re.match(r"^[A-Z_]{2,30}$", normalized):
        return normalized
    return None


def normalize_interest_list(values: list[str], max_items: int = 8) -> list[str]:
    """Normalize and deduplicate an interest list."""
    seen: set[str] = set()
    result: list[str] = []
    for v in values:
        n = normalize_interest(v)
        if n and n not in seen:
            seen.add(n)
            result.append(n)
        if len(result) >= max_items:
            break
    return result


def cross_feature_hash(a: str, b: str, buckets: int = 2048) -> str:
    """DJB2-style hash for two features → bucket key."""
    combined = f"{a}|x|{b}"
    h = 0
    for ch in combined:
        h = ((h << 5) - h + ord(ch)) & 0xFFFFFFFF
    return f"xf_{h % buckets}"


def triple_feature_hash(a: str, b: str, c: str, buckets: int = 2048) -> str:
    """DJB2-style hash for three features → bucket key."""
    combined = f"{a}|x|{b}|x|{c}"
    h = 0
    for ch in combined:
        h = ((h << 5) - h + ord(ch)) & 0xFFFFFFFF
    return f"xf3_{h % buckets}"
