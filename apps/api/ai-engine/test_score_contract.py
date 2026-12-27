import unittest
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException
import main
from models.realtime_ctr_model import ScoreResult


class ScoreContractTests(unittest.IsolatedAsyncioTestCase):
    def test_legacy_feature_names_are_normalized(self):
        signal = main.TrainReq(campaign_id="c1", category="SPORTS", device_type="MOBILE",
                               os="WEB", interest_tag="football", label=1)
        self.assertEqual(signal.campaign_category, "SPORTS")
        self.assertEqual(signal.device_target, "MOBILE")
        self.assertEqual(signal.platform, "WEB")
        self.assertEqual(signal.interests, ["football"])

    async def test_preserves_backend_features_and_score_options(self):
        result = ScoreResult(42, 0.02, 12, 0.2, 8, 0.3)
        scorer = AsyncMock(return_value={"c1": result})
        with patch.object(main, "score_campaign_batch", scorer), \
             patch.object(main.os.path, "isfile", return_value=False):
            response = await main.api_score(main.ScoreBatchReq(
                inputs=[{"campaign_id": "c1", "campaign_category": "SPORTS",
                         "ad_unit_category": "NEWS", "interests": ["football"],
                         "device_target": "MOBILE", "platform": "WEB",
                         "creative_mode": "IMAGE_ONLY", "bid_amount": 12}],
                bid_lift_multiplier=1.2, score_weight_multiplier=1.3))
        args = scorer.await_args.args
        candidate = args[0][0]
        self.assertEqual(candidate.campaign_category, "SPORTS")
        self.assertEqual(candidate.ad_unit_category, "NEWS")
        self.assertEqual(candidate.interests, ["football"])
        self.assertEqual(candidate.bid_amount, 12)
        self.assertEqual(args[4:6], (1.2, 1.3))
        self.assertEqual(response["scores"]["c1"]["p_click"], 0.02)
        self.assertEqual(response["scores"]["c1"]["sample_size"], 8)

    async def test_rejects_duplicate_or_invalid_candidates(self):
        for inputs in ([{"campaign_id": "c1"}, {"campaign_id": "c1"}],
                       [{"campaign_id": "c1", "bid_amount": -1}]):
            with self.assertRaises(HTTPException) as error:
                await main.api_score(main.ScoreBatchReq(inputs=inputs))
            self.assertEqual(error.exception.status_code, 422)


if __name__ == "__main__":
    unittest.main()
