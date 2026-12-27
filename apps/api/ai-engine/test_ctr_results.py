import json
import unittest
from unittest.mock import AsyncMock, patch

from models import realtime_ctr_model as model


class ScoreTests(unittest.IsolatedAsyncioTestCase):
    async def test_scores_are_serializable(self):
        with patch.object(model, "load_state", AsyncMock(return_value=model.ModelState())), \
             patch.object(model, "load_calibration", AsyncMock(return_value=model.CalibrationProfile())):
            scores = await model.score_campaign_batch([
                model.ScoreInput("campaign", "GENERAL", "GENERAL", [], "ALL", "WEB", "IMAGE_WITH_LINK", 1)
            ])
        payload = json.loads(json.dumps(scores["campaign"].__dict__))
        self.assertGreater(payload["predicted_ctr"], 0)
        self.assertIn("exploration_bonus", payload)

    async def test_empty_batch(self):
        self.assertEqual(await model.score_campaign_batch([]), {})


if __name__ == "__main__":
    unittest.main()
