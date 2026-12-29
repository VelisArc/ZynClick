import json
import unittest
from unittest.mock import AsyncMock, patch

from models import realtime_ctr_model as model, training_queue
from utils import work_queue


class FakeRedis:
    def __init__(self):
        self.raw = json.dumps(model.ModelState(events=5).to_dict())
        self.attempts = 0

    async def get(self, key):
        return self.raw

    async def eval(self, script, count, key, expected, updated, ttl):
        self.attempts += 1
        if self.attempts == 1:
            concurrent = json.loads(self.raw)
            concurrent["events"] += 10
            self.raw = json.dumps(concurrent)
            return 0
        if self.raw != expected:
            return 0
        self.raw = updated
        return 1


class SharedOptimizerTests(unittest.IsolatedAsyncioTestCase):
    async def test_training_retries_against_the_latest_state(self):
        redis = FakeRedis()
        signal = model.TrainingSignal("campaign", "GENERAL", "GENERAL", [], "ALL", "WEB", "IMAGE_WITH_LINK", 1)
        with patch.object(model, "get_redis", AsyncMock(return_value=redis)):
            self.assertTrue(await model.train(signal))
        self.assertEqual(redis.attempts, 2)
        self.assertEqual(json.loads(redis.raw)["events"], 16)

    async def test_training_reports_persistence_failure(self):
        signal = model.TrainingSignal("campaign", "GENERAL", "GENERAL", [], "ALL", "WEB", "IMAGE_WITH_LINK", 0)
        with patch.object(model, "get_redis", AsyncMock(side_effect=ConnectionError("offline"))):
            self.assertFalse(await model.train(signal))

    async def test_queue_reads_both_producers_and_retry_envelopes(self):
        legacy = {"campaign_id": "c", "campaign_category": "GENERAL", "ad_unit_category": "GENERAL",
                  "interests": [], "device_target": "ALL", "platform": "WEB",
                  "creative_mode": "IMAGE_WITH_LINK", "label": 1}
        signal = training_queue._signal(json.dumps(legacy))
        canonical = json.dumps(training_queue._payload(signal, "test", None))
        outcome, wrapped = work_queue.next_attempt(canonical)
        self.assertEqual(outcome, "retry")
        self.assertEqual(training_queue._signal(wrapped), signal)
        _, wrapped = work_queue.next_attempt(wrapped)
        self.assertEqual(work_queue.next_attempt(wrapped)[0], "dead")


if __name__ == "__main__":
    unittest.main()
