"""Optional internal gRPC adapter for the realtime CTR model.

Regenerate bindings from apps/api/proto/deepctr.proto with grpcio-tools 1.68.1.
"""
import asyncio
import hashlib
import hmac
import ipaddress
import logging
import os

import grpc
import deepctr_pb2 as pb
import deepctr_pb2_grpc as rpc
import config as C
from models.realtime_ctr_model import ScoreInput, TrainingSignal, score_campaign_batch, train

logger = logging.getLogger(__name__)


async def _authenticate(context):
    if not C.AI_INTERNAL_API_KEY:
        return
    supplied = dict(context.invocation_metadata()).get("x-zynclick-internal-key", "")
    expected = hashlib.sha256(C.AI_INTERNAL_API_KEY.encode()).digest()
    actual = hashlib.sha256(str(supplied).encode()).digest()
    if not hmac.compare_digest(expected, actual):
        await context.abort(grpc.StatusCode.UNAUTHENTICATED, "Unauthorized")


def _is_local_address(address: str) -> bool:
    if address.startswith("unix:"):
        return True
    host = address.rsplit(":", 1)[0].strip("[]")
    if host.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


class CTRPredictorServicer(rpc.CTRPredictorServicer):
    async def ScoreBatch(self, request, context):
        await _authenticate(context)
        if len(request.inputs) > 1000:
            await context.abort(grpc.StatusCode.INVALID_ARGUMENT, "At most 1000 inputs are allowed")
        if any(not item.campaign_id for item in request.inputs):
            await context.abort(grpc.StatusCode.INVALID_ARGUMENT, "campaign_id is required")
        inputs = [ScoreInput(
            campaign_id=item.campaign_id,
            campaign_category=item.category or "GENERAL",
            ad_unit_category=item.category or "GENERAL",
            interests=[item.interest_tag] if item.interest_tag else [],
            device_target=item.device_type or "ALL", platform="WEB",
            creative_mode="IMAGE_WITH_LINK", bid_amount=max(0, item.bid_amount),
        ) for item in request.inputs]
        results = await score_campaign_batch(inputs, request.variant or "live", request.ucb_alpha_multiplier or 1.0)
        response = pb.ScoreBatchResponse()
        for campaign_id, result in results.items():
            response.scores[campaign_id].CopyFrom(pb.AdScoreResult(
                score=result.score, p_click=result.predicted_ctr, ucb_bonus=result.exploration_bonus,
            ))
        return response

    async def SubmitTraining(self, request, context):
        await _authenticate(context)
        if len(request.signals) > 1000 or any(
            not item.campaign_id or item.label not in (0, 1) for item in request.signals
        ):
            await context.abort(grpc.StatusCode.INVALID_ARGUMENT, "Invalid training signals")
        processed = 0
        for item in request.signals:
            ok = await train(TrainingSignal(
                campaign_id=item.campaign_id, campaign_category=item.category or "GENERAL",
                ad_unit_category=item.category or "GENERAL",
                interests=[item.interest_tag] if item.interest_tag else [],
                device_target=item.device_type or "ALL", platform="WEB",
                creative_mode="IMAGE_WITH_LINK", label=item.label,
            ))
            if ok:
                processed += 1
        return pb.TrainingResponse(success=processed == len(request.signals), processed_count=processed)


async def start_grpc(address=None):
    server = grpc.aio.server()
    rpc.add_CTRPredictorServicer_to_server(CTRPredictorServicer(), server)
    address = address or os.getenv("AI_ENGINE_GRPC_BIND", "127.0.0.1:50051")
    cert_path = os.getenv("AI_GRPC_TLS_CERT", "")
    key_path = os.getenv("AI_GRPC_TLS_KEY", "")
    if bool(cert_path) != bool(key_path):
        raise RuntimeError("Both AI_GRPC_TLS_CERT and AI_GRPC_TLS_KEY are required")
    if (C.AI_ENGINE_REQUIRE_AUTH or C.AI_INTERNAL_API_KEY or not _is_local_address(address)) and len(C.AI_INTERNAL_API_KEY) < 32:
        raise RuntimeError("gRPC requires a configured internal API key")
    if not _is_local_address(address) and not cert_path:
        raise RuntimeError("Non-local gRPC requires TLS")
    if cert_path:
        with open(cert_path, "rb") as cert_file, open(key_path, "rb") as key_file:
            credentials = grpc.ssl_server_credentials(((key_file.read(), cert_file.read()),))
        bound = server.add_secure_port(address, credentials)
    else:
        bound = server.add_insecure_port(address)
    if not bound:
        raise RuntimeError(f"Unable to bind gRPC address {address}")
    await server.start()
    logger.info("gRPC server listening on %s", address)
    return server


async def serve_grpc():
    server = await start_grpc()
    try:
        await server.wait_for_termination()
    finally:
        await server.stop(5)


if __name__ == "__main__":
    asyncio.run(serve_grpc())
