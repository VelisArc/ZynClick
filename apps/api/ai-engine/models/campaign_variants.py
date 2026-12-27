"""
Campaign Creative Variant Engine — Generates A/B/C variants for ad testing.
"""
from __future__ import annotations
import time, re

VARIANT_STRATEGIES = [
    {"slot": "A", "label": "Performance Angle", "prefix": "Scale",
     "secondary": "Performance-led delivery", "lead": "Sharper reach for",
     "cta": "See Strategy", "theme": "ocean"},
    {"slot": "B", "label": "Trust Angle", "prefix": "Trusted",
     "secondary": "Signal-led quality", "lead": "Built for safer inventory fit",
     "cta": "Review Proof", "theme": "graphite"},
    {"slot": "C", "label": "Conversion Angle", "prefix": "Move Faster With",
     "secondary": "Outcome-focused message", "lead": "Launch a higher-conviction offer path",
     "cta": "Open Offer", "theme": "forest"},
]

def _norm(v) -> str: return re.sub(r"\s+", " ", str(v or "")).strip()
def _title(v: str) -> str: return v.lower().replace("_", " ").title()
def _cat_angle(cat: str) -> str: return "premium demand" if cat.upper() == "GENERAL" else f"{_title(cat).lower()} demand"
def _rnd(v: float) -> float: return round(v, 2) if v == v else 0.0

def _variant_budget(bid: float, budget: float, count: int) -> float:
    return _rnd(max(120, min(max(budget * 0.08, max(bid * 18, 120)), max(360, budget * 0.18)) / max(count, 1)))

def preview_variants(campaign: dict, count: int = 3) -> dict:
    p = campaign.get("creative_payload") or {}
    if not isinstance(p, dict): p = {}

    h1, desc, h2, cta, theme = _norm(p.get("headline") or campaign.get("title")), _norm(p.get("description") or campaign.get("description")), _norm(p.get("secondary_title")), _norm(p.get("cta_label")), _norm(p.get("preview_theme")) or "ocean"
    cat, cid = campaign.get("category", "GENERAL"), campaign.get("id", "unknown")
    grp = f"ab_{cid[-6:]}_{int(time.time()):x}"
    strats = VARIANT_STRATEGIES[:max(1, min(count, 3))]
    b_ea = _variant_budget(campaign.get("bid_amount", 0), campaign.get("budget", 0), len(strats))

    vars = []
    for i, s in enumerate(strats):
        vh1 = h1[:200] if s["slot"] == "A" else f"{s['prefix']} {h1}"[:200]
        vld = f"Sharper reach for {_cat_angle(cat)}" if "reach for" in s["lead"] else s["lead"]
        vdsc = f"{vld}. {desc}"[:500] if desc else f"{vld}{'' if cat.upper() == 'GENERAL' else f' for {_title(cat)} teams'}. Premium creative, stronger relevance, and cleaner delivery control."[:500]
        vh2, vcta, vth = h2 or s["secondary"][:200], (cta or s["cta"])[:40], theme if i == 0 else s["theme"]
        
        vp = {**p, "sponsor_label": "Sponsored", "headline": vh1, "secondary_title": vh2, "description": vdsc, "cta_label": vcta, "preview_theme": vth, "variant_group_id": grp, "variant_slot": s["slot"], "variant_label": s["label"], "variant_strategy": s["label"], "variant_origin_campaign_id": cid, "variant_generator": "optimizer_ab_v1"}
        vars.append({"slot": s["slot"], "label": s["label"], "strategy": s["label"], "title": f"{campaign.get('title', '')} | Variant {s['slot']}", "headline": vh1, "secondary_title": vh2, "description": vdsc, "cta_label": vcta, "preview_theme": vth, "target_url": campaign.get("target_url", ""), "image_url": campaign.get("image_url", ""), "creative_payload": vp})

    return {"source_campaign_id": cid, "source_campaign_title": campaign.get("title", ""), "variant_group_id": grp, "recommended_budget_each": b_ea, "recommended_total_budget": _rnd(b_ea * len(vars)), "variants": vars}
