import unittest
from unittest.mock import AsyncMock, patch

import grpc
import deepctr_pb2 as pb
import deepctr_pb2_grpc as rpc
import grpc_server
from models.realtime_ctr_model import ScoreResult


class GrpcAdapterTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.server = grpc.aio.server()
        rpc.add_CTRPredictorServicer_to_server(grpc_server.CTRPredictorServicer(), self.server)
        port = self.server.add_insecure_port("127.0.0.1:0")
        await self.server.start()
        self.channel = grpc.aio.insecure_channel(f"127.0.0.1:{port}")
        self.stub = rpc.CTRPredictorStub(self.channel)

    async def asyncTearDown(self):
        await self.channel.close()
        await self.server.stop(0)

    async def test_score_and_training(self):
        result = ScoreResult(3, 0.02, 50, 0.5, 10, 0.1)
        with patch.object(grpc_server, "score_campaign_batch", AsyncMock(return_value={"c1": result})), \
             patch.object(grpc_server, "train", AsyncMock(return_value=True)):
            scores = await self.stub.ScoreBatch(pb.ScoreBatchRequest(inputs=[pb.AdFeatureInput(campaign_id="c1")]))
            self.assertAlmostEqual(scores.scores["c1"].p_click, 0.02)
            training = await self.stub.SubmitTraining(pb.TrainingRequest(signals=[pb.TrainingSignal(campaign_id="c1", label=1)]))
            self.assertTrue(training.success)
            self.assertEqual(training.processed_count, 1)

    async def test_rejects_missing_id(self):
        with self.assertRaises(grpc.aio.AioRpcError) as error:
            await self.stub.ScoreBatch(pb.ScoreBatchRequest(inputs=[pb.AdFeatureInput()]))
        self.assertEqual(error.exception.code(), grpc.StatusCode.INVALID_ARGUMENT)
