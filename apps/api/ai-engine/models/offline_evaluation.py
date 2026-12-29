"""Deterministic binary classifier evaluation for held-out predictions."""
from __future__ import annotations

import math
import re
from itertools import groupby
from statistics import fmean, variance


def _log_loss(probability: float, label: int) -> float:
    safe = min(1 - 1e-15, max(1e-15, probability))
    return -(label * math.log(safe) + (1 - label) * math.log1p(-safe))


def _paired_interval(differences: list[float]) -> dict:
    mean = fmean(differences)
    if len(differences) < 2:
        return {"mean_delta": mean, "lower_95": None, "upper_95": None}
    margin = 1.96 * math.sqrt(variance(differences) / len(differences))
    return {"mean_delta": mean, "lower_95": mean - margin, "upper_95": mean + margin}


def _compare_paired(rows: list[dict]) -> dict:
    positives = sum(row["label"] for row in rows)
    negatives = len(rows) - positives
    brier = _paired_interval([(r["probability"] - r["label"]) ** 2 - (r["baseline"] - r["label"]) ** 2 for r in rows])
    loss = _paired_interval([_log_loss(r["probability"], r["label"]) - _log_loss(r["baseline"], r["label"]) for r in rows])
    tolerance = 0.005
    if len(rows) < 100 or min(positives, negatives) < 20:
        decision = "insufficient_data"
        reason = "At least 100 paired rows and 20 examples of each class are required."
    elif loss["lower_95"] > 0 or brier["lower_95"] > tolerance:
        decision = "prefer_baseline"
        reason = "The candidate shows a significant loss regression or exceeds the Brier tolerance."
    elif loss["upper_95"] < 0 and brier["upper_95"] <= tolerance:
        decision = "candidate_ready_for_review"
        reason = "Log loss improved and the Brier interval stays within the regression tolerance."
    else:
        decision = "inconclusive"
        reason = "The paired intervals do not establish the required improvement."
    return {"decision": decision, "reason": reason, "confidence_level": 0.95,
            "method": "paired_normal_approximation", "brier_tolerance": tolerance,
            "brier": brier, "log_loss": loss}


def evaluate_predictions(rows: list[dict], bins: int = 10, threshold: float = 0.5) -> dict:
    if (not rows or len(rows) > 10000 or type(bins) is not int or not 2 <= bins <= 50
            or type(threshold) not in (int, float) or not 0 <= threshold <= 1
            or any(not isinstance(row, dict) for row in rows)):
        raise ValueError("Invalid evaluation size, bins or threshold")
    has_baseline = [row.get("baseline") is not None for row in rows]
    if any(has_baseline) and not all(has_baseline):
        raise ValueError("Baseline predictions must be provided for every row or none")
    has_segment = [row.get("segment") is not None for row in rows]
    if any(has_segment) and not all(has_segment):
        raise ValueError("Segments must be provided for every row or none")
    groups = {}
    if all(has_segment):
        for row in rows:
            segment = row["segment"]
            if not isinstance(segment, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_. -]{0,63}", segment):
                raise ValueError("Invalid segment name")
            groups.setdefault(segment, []).append({key: value for key, value in row.items() if key != "segment"})
        if len(groups) > 20:
            raise ValueError("At most 20 segments are supported")
    for row in rows:
        if type(row.get("label")) is not int or row["label"] not in (0, 1):
            raise ValueError("Labels must be binary integers")
        for key in ("probability", "baseline") if all(has_baseline) else ("probability",):
            value = row.get(key)
            if type(value) not in (int, float) or not math.isfinite(value) or not 0 <= value <= 1:
                raise ValueError("Probabilities must be finite numbers between zero and one")

    def metrics(key: str) -> dict:
        n = len(rows)
        positives = sum(row["label"] for row in rows)
        negatives = n - positives
        buckets = [{"count": 0, "sum_p": 0.0, "sum_y": 0} for _ in range(bins)]
        brier = loss = 0.0
        tp = fp = tn = fn = 0
        for row in rows:
            p, y = float(row[key]), row["label"]
            brier += (p - y) ** 2
            loss += _log_loss(p, y)
            bucket = buckets[min(bins - 1, int(p * bins))]
            bucket["count"] += 1
            bucket["sum_p"] += p
            bucket["sum_y"] += y
            if p >= threshold:
                if y: tp += 1
                else: fp += 1
            elif y: fn += 1
            else: tn += 1
        # Count positive/negative pairs, awarding half credit to tied scores.
        wins = 0.0
        negatives_seen = 0
        for _, group in groupby(sorted(rows, key=lambda row: row[key]), key=lambda row: row[key]):
            labels = [row["label"] for row in group]
            group_pos = sum(labels)
            group_neg = len(labels) - group_pos
            wins += group_pos * (negatives_seen + group_neg / 2)
            negatives_seen += group_neg
        reliability = []
        ece = 0.0
        for index, bucket in enumerate(buckets):
            count = bucket["count"]
            mean_p = bucket["sum_p"] / count if count else None
            rate = bucket["sum_y"] / count if count else None
            if count:
                ece += count / n * abs(mean_p - rate)
            reliability.append({"lower": index / bins, "upper": (index + 1) / bins,
                                "count": count, "mean_probability": mean_p, "observed_rate": rate})
        return {"samples": n, "positives": positives, "brier": brier / n, "log_loss": loss / n,
                "roc_auc": wins / (positives * negatives) if positives and negatives else None,
                "expected_calibration_error": ece, "calibration": reliability,
                "confusion": {"tp": tp, "fp": fp, "tn": tn, "fn": fn},
                "precision": tp / (tp + fp) if tp + fp else None,
                "recall": tp / positives if positives else None}

    candidate = metrics("probability")
    baseline = metrics("baseline") if all(has_baseline) else None
    delta = ({key: candidate[key] - baseline[key]
              if candidate[key] is not None and baseline[key] is not None else None
              for key in ("brier", "log_loss", "roc_auc", "expected_calibration_error")}
             if baseline else None)
    segments = []
    for name, group in sorted(groups.items()):
        if len(group) < 20:
            segments.append({"segment": name, "samples": len(group), "status": "insufficient_data"})
            continue
        result = evaluate_predictions(group, bins, threshold)
        keys = ("samples", "positives", "brier", "log_loss", "roc_auc", "expected_calibration_error")
        segments.append({"segment": name, "samples": len(group), "status": "evaluated",
                         "candidate": {key: result["candidate"][key] for key in keys},
                         "baseline": {key: result["baseline"][key] for key in keys} if result["baseline"] else None,
                         "paired_comparison": result["paired_comparison"]})
    return {"threshold": threshold, "bins": bins, "candidate": candidate, "baseline": baseline,
            "candidate_minus_baseline": delta, "paired_comparison": _compare_paired(rows) if baseline else None,
            "segments": segments}
