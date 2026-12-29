FROM python:3.11-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# CPU wheels keep the default backend image suitable for CPU-only hosts.
# Override this index when building a GPU image.
ARG TORCH_INDEX_URL=https://download.pytorch.org/whl/cpu
COPY requirements.txt .
RUN pip install --no-cache-dir torch==2.5.1 --index-url "$TORCH_INDEX_URL" \
    && pip install --no-cache-dir -r requirements.txt \
    && python -c "from deepctr_torch.models import DeepFM"


COPY . .

RUN mkdir -p /var/lib/zynclick/ai && chown 10001:10001 /var/lib/zynclick/ai
ENV AI_ENGINE_REQUIRE_AUTH=true AI_REQUIRE_REDIS=true AI_REQUIRE_BACKEND=true \
    AI_WEIGHTS_PATH=/var/lib/zynclick/ai/deepfm.pth PYTHONDONTWRITEBYTECODE=1 HOME=/tmp
USER 10001:10001

EXPOSE 8100

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8100"]
