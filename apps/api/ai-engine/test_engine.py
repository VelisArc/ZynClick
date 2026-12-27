import asyncio
import json
import logging
from pprint import pprint
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# Configure logging
logging.basicConfig(level=logging.INFO)

async def test_all():
    print("=== Testing ZynClick AI Engine Core ===")
    
    # 1. Test Math & Config
    import config as C
    from utils.math_utils import clamp, sigmoid, logit
    print(f"Config Load: Host={C.AI_ENGINE_HOST}, Port={C.AI_ENGINE_PORT}")
    print(f"Math check: sigmoid(0)={sigmoid(0)}, logit(0.5)={logit(0.5)}")

    # 2. Test Realtime CTR Model (Scoring & Training)
    print("\n--- Testing Realtime CTR Model ---")
    from models.realtime_ctr_model import score_campaign_batch, train, TrainingSignal, ScoreInput, get_diagnostics
    
    # Send some training signals
    sig1 = TrainingSignal(
        campaign_id="c123", campaign_category="FINANCE", ad_unit_category="FINANCE",
        interests=["crypto", "investing"], device_target="MOBILE", platform="WEB",
        creative_mode="IMAGE_WITH_LINK", label=1
    )
    sig2 = TrainingSignal(
        campaign_id="c124", campaign_category="GAMING", ad_unit_category="FINANCE",
        interests=["rpg"], device_target="DESKTOP", platform="APP",
        creative_mode="VIDEO", label=0
    )
    
    await train(sig1)
    await train(sig2)
    await train(sig1) # click again
    
    # Score the campaigns
    inputs = [
        ScoreInput("c123", "FINANCE", "FINANCE", ["investing"], "MOBILE", "WEB", "IMAGE_WITH_LINK", bid_amount=1.5),
        ScoreInput("c124", "GAMING", "FINANCE", ["rpg"], "DESKTOP", "APP", "VIDEO", bid_amount=2.0),
        ScoreInput("c999", "ECOM", "ECOM", ["shoes"], "MOBILE", "WEB", "IMAGE_WITH_LINK", bid_amount=0.5) # cold start
    ]
    
    scores = await score_campaign_batch(inputs)
    print("Scores:")
    for cid, res in scores.items():
        print(f"  {cid}: Score={res.score:.2f}, pCTR={res.predicted_ctr:.4f}, Trust={res.trust_score:.1f}, ExpBonus={res.exploration_bonus:.4f}")

    diag = await get_diagnostics()
    print(f"Model Events: {diag['events']}, Positives: {diag['positives']}")

    # 3. Test Campaign Variants (A/B Testing)
    print("\n--- Testing Campaign Variants ---")
    from models.campaign_variants import preview_variants
    base_campaign = {
        "id": "camp_abc",
        "title": "Crypto Trading App",
        "description": "Start trading crypto today with zero fees.",
        "category": "FINANCE",
        "bid_amount": 1.25,
        "budget": 5000,
    }
    variants = preview_variants(base_campaign)
    print(f"Generated {len(variants['variants'])} variants. Budget each: ${variants['recommended_budget_each']}")
    for v in variants['variants']:
        print(f"  [{v['slot']}] {v['strategy']}: {v['headline']} | {v['description']}")

    # 4. Test Model Health
    print("\n--- Testing Model Health ---")
    from models.model_health import compute_model_health
    from models.realtime_ctr_model import load_calibration
    cal = await load_calibration()
    health = compute_model_health({"calibration": cal.to_dict(), "impression_sample_size": 150})
    print(f"Health Status: {health['status']} (Score: {health['overall']})")

    # 5. Test Offline Queue
    print("\n--- Testing Offline Queue ---")
    from models.training_queue import enqueue_signal, drain_queue, get_queue_diagnostics
    enq_ok = await enqueue_signal(sig1)
    print(f"Enqueue success (needs Redis): {enq_ok}")
    queue_diag = await get_queue_diagnostics()
    print(f"Queue diagnostics: {queue_diag}")

    # 6. Test ViGenAiR Video Script Gen
    print("\n--- Testing ViGenAiR Video ---")
    from agents.vigenair_engine import generate_video_script, VideoGenerationRequest
    # (Won't actually hit Gemini unless API key is set, but tests the flow)
    vreq = VideoGenerationRequest(ad_text="ZynClick Network Platform", platform="tiktok", duration_seconds=15)
    vres = await generate_video_script(vreq)
    print(f"Video Script Status: {vres.status}")
    if vres.errors:
        print(f"  Errors: {vres.errors}")

    print("\n=== ALL TESTS COMPLETED ===")

if __name__ == "__main__":
    asyncio.run(test_all())
