import math
import unittest

from models.offline_evaluation import evaluate_predictions


class OfflineEvaluationTests(unittest.TestCase):
    def test_paired_metrics_and_calibration(self):
        result = evaluate_predictions([
            {"label": 0, "probability": 0.1, "baseline": 0.5},
            {"label": 1, "probability": 0.9, "baseline": 0.5},
        ])
        candidate = result["candidate"]
        self.assertEqual(candidate["roc_auc"], 1)
        self.assertAlmostEqual(candidate["brier"], 0.01)
        self.assertEqual(candidate["confusion"], {"tp": 1, "fp": 0, "tn": 1, "fn": 0})
        self.assertEqual(result["baseline"]["roc_auc"], 0.5)
        self.assertLess(result["candidate_minus_baseline"]["log_loss"], 0)
        self.assertEqual(sum(bucket["count"] for bucket in candidate["calibration"]), 2)

    def test_single_class_and_extreme_probabilities(self):
        result = evaluate_predictions([{"label": 0, "probability": 1.0}])
        self.assertIsNone(result["candidate"]["roc_auc"])
        self.assertIsNone(result["candidate"]["recall"])
        self.assertTrue(math.isfinite(result["candidate"]["log_loss"]))

    def test_invalid_inputs(self):
        for rows in ([], [{"label": 2, "probability": 0.5}],
                     [{"label": 1, "probability": float("nan")}],
                     [{"label": 1, "probability": 0.5, "baseline": 0.5},
                      {"label": 0, "probability": 0.1}]):
            with self.assertRaises(ValueError):
                evaluate_predictions(rows)

    def test_paired_review_gate_and_regression(self):
        rows = [{"label": i % 2, "probability": 0.9 if i % 2 else 0.1, "baseline": 0.5}
                for i in range(100)]
        comparison = evaluate_predictions(rows)["paired_comparison"]
        self.assertEqual(comparison["decision"], "candidate_ready_for_review")
        self.assertLess(comparison["log_loss"]["upper_95"], 0)
        reversed_rows = [{**row, "probability": row["baseline"], "baseline": row["probability"]} for row in rows]
        self.assertEqual(evaluate_predictions(reversed_rows)["paired_comparison"]["decision"], "prefer_baseline")

    def test_paired_gate_requires_data_and_evidence(self):
        row = {"label": 1, "probability": 0.5, "baseline": 0.5}
        self.assertEqual(evaluate_predictions([row])["paired_comparison"]["decision"], "insufficient_data")
        rows = [{**row, "label": i % 2} for i in range(100)]
        comparison = evaluate_predictions(rows)["paired_comparison"]
        self.assertEqual(comparison["decision"], "inconclusive")
        self.assertEqual(comparison["brier"]["lower_95"], 0)
        self.assertIsNone(evaluate_predictions([{"label": 0, "probability": 0.2}])["paired_comparison"])

    def test_segment_evaluation_and_limits(self):
        rows = [{"label": i % 2, "probability": 0.8, "baseline": 0.5, "segment": "mobile"}
                for i in range(20)]
        rows.append({"label": 0, "probability": 0.1, "baseline": 0.5, "segment": "desktop"})
        result = evaluate_predictions(rows)
        self.assertEqual(result["segments"][0]["status"], "insufficient_data")
        self.assertEqual(result["segments"][1]["candidate"]["samples"], 20)
        self.assertEqual(result["segments"][1]["paired_comparison"]["decision"], "insufficient_data")
        with self.assertRaises(ValueError):
            evaluate_predictions(rows + [{"label": 0, "probability": 0.2, "baseline": 0.5}])
        with self.assertRaises(ValueError):
            evaluate_predictions([{**rows[0], "segment": str(i)} for i in range(21)])
        with self.assertRaises(ValueError):
            evaluate_predictions([{**rows[0], "segment": "invalid/name"}])


if __name__ == "__main__":
    unittest.main()
