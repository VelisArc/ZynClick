import sys
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException
import main
from models.realtime_ctr_model import ScoreResult


class AiEndpointTests(unittest.IsolatedAsyncioTestCase):
    async def test_evaluation_endpoint_preserves_segments(self):
        request = main.EvaluationRequest(rows=[
            {"label": 0, "probability": 0.1, "baseline": 0.5, "segment": "mobile"},
            {"label": 1, "probability": 0.9, "baseline": 0.5, "segment": "desktop"},
        ])
        result = await main.api_evaluate(request)
        self.assertEqual([row["segment"] for row in result["segments"]], ["desktop", "mobile"])
        self.assertEqual(result["paired_comparison"]["decision"], "insufficient_data")

    async def test_evaluation_endpoint_compares_predictions(self):
        request = main.EvaluationRequest(rows=[
            {"label": 0, "probability": 0.1, "baseline": 0.5},
            {"label": 1, "probability": 0.9, "baseline": 0.5},
        ])
        result = await main.api_evaluate(request)
        self.assertEqual(result["candidate"]["roc_auc"], 1)
        self.assertEqual(result["baseline"]["roc_auc"], 0.5)

    async def test_evaluation_rejects_partial_baseline(self):
        request = main.EvaluationRequest(rows=[
            {"label": 0, "probability": 0.1, "baseline": 0.5},
            {"label": 1, "probability": 0.9},
        ])
        with self.assertRaises(HTTPException) as error:
            await main.api_evaluate(request)
        self.assertEqual(error.exception.status_code, 422)

    async def test_fallback_score_has_compatible_fields(self):
        result = ScoreResult(3, 0.02, 50, 0.5, 10, 0.1)
        with patch.dict(sys.modules, {"models.advanced_deepctr_model": None}), \
             patch.object(main, "score_campaign_batch", AsyncMock(return_value={"c1": result})):
            response = await main.api_score(main.ScoreBatchReq(inputs=[{"campaign_id": "c1"}]))
        self.assertEqual(response["scores"]["c1"]["p_click"], 0.02)
        self.assertEqual(response["scores"]["c1"]["ucb_bonus"], 0.1)

    async def test_missing_campaign_id_is_rejected(self):
        with self.assertRaises(HTTPException) as error:
            await main.api_score(main.ScoreBatchReq(inputs=[{}]))
        self.assertEqual(error.exception.status_code, 422)
