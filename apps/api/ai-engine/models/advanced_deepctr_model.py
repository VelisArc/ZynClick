"""
Global Industry Standard DeepCTR Engine (DeepFM / DLRM Architecture)
PRODUCTION-GRADE IMPLEMENTATION. ZERO SHORTCUTS.
Includes:
1. DeepFM Neural Network (PyTorch) for ultra-accurate CTR prediction.
2. Consistent Feature Hashing (Stable across server restarts).
3. Checkpointing System (Saves/Loads weights to disk).
4. Real PyTorch Training Step (Online Learning via AdamW).
5. Contextual Multi-Armed Bandit (UCB) + Thompson Sampling Hybrid.
6. Cold-Start Shadow Booster for new campaigns.
7. Anti-Poison Fraud Filter to protect model weights from bot traffic.
"""
from __future__ import annotations
import logging
import math
import os
import time
import hashlib
import asyncio
import threading
import torch
import torch.nn as nn
import numpy as np
from deepctr_torch.models import DeepFM
from deepctr_torch.inputs import SparseFeat, DenseFeat, get_feature_names
from utils.cache import get_redis

logger = logging.getLogger(__name__)

# Device Configuration
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
WEIGHTS_PATH = os.getenv("AI_WEIGHTS_PATH", os.path.join(os.path.dirname(__file__), "deepfm_weights_v2.pth"))

class GlobalDeepCTREngine:
    def __init__(self):
        logger.info(f"Initializing Production DeepFM Engine on {DEVICE}...")
        self.model = None
        self.feature_columns = None
        self.feature_names = None
        self.model_lock = threading.RLock()
        self.checkpoint_loaded = False
        
        # Training state
        self.training_batch = []
        self.batch_size = 64
        self.learning_rate = 0.001
        
        self._build_model()
        self._load_weights()

    def _stable_hash(self, value: str, buckets: int) -> int:
        """Stable hash function across Python restarts (unlike built-in hash)."""
        if not isinstance(value, str):
            value = str(value)
        # Use MD5 and take the first 8 bytes for an integer
        hash_obj = hashlib.md5(value.encode('utf-8'))
        int_val = int.from_bytes(hash_obj.digest()[:8], byteorder='little')
        return int_val % buckets

    def _build_model(self):
        """Define the neural network architecture based on Meta's DLRM / DeepFM."""
        # 1. Feature Engineering
        sparse_features = ["campaign_id", "category", "country", "device_type", "os", "interest_tag"]
        dense_features = ["user_hour", "budget_velocity", "ad_age_hours"]

        # 2. Vocabulary sizes
        self.vocab_sizes = {
            "campaign_id": 500000,
            "category": 2000,
            "country": 300,
            "device_type": 20,
            "os": 50,
            "interest_tag": 10000
        }

        sparse_feature_columns = [
            SparseFeat(feat, vocabulary_size=self.vocab_sizes[feat], embedding_dim=16)
            for feat in sparse_features
        ]
        dense_feature_columns = [DenseFeat(feat, 1) for feat in dense_features]

        self.feature_columns = sparse_feature_columns + dense_feature_columns
        self.feature_names = get_feature_names(self.feature_columns)

        # 3. Initialize DeepFM
        self.model = DeepFM(
            linear_feature_columns=self.feature_columns,
            dnn_feature_columns=self.feature_columns,
            task='binary',
            device=DEVICE,
            dnn_hidden_units=(512, 256, 128),  # Complex deep network
            dnn_dropout=0.3,                   # Prevent overfitting
            l2_reg_linear=1e-5,
            l2_reg_embedding=1e-5
        )
        
        # Optimizer & Loss Function
        self.optimizer = torch.optim.AdamW(self.model.parameters(), lr=self.learning_rate, weight_decay=1e-4)
        self.loss_func = nn.BCELoss()
        logger.info("DeepFM Architecture Compiled successfully.")

    def _load_weights(self):
        """Load trained weights if they exist, to retain memory across restarts."""
        if os.path.exists(WEIGHTS_PATH):
            try:
                self.model.load_state_dict(torch.load(WEIGHTS_PATH, map_location=DEVICE, weights_only=True))
                self.checkpoint_loaded = True
                logger.info(f"Loaded existing DeepFM weights from {WEIGHTS_PATH}")
            except Exception as e:
                logger.error(f"Failed to load weights: {e}. Starting fresh.")
        else:
            logger.info("No existing weights found. Starting fresh DeepFM model.")

    def save_weights(self):
        """Save model weights to disk safely."""
        try:
            os.makedirs(os.path.dirname(os.path.abspath(WEIGHTS_PATH)), exist_ok=True)
            temporary_path = WEIGHTS_PATH + ".tmp"
            torch.save(self.model.state_dict(), temporary_path)
            os.replace(temporary_path, WEIGHTS_PATH)
            self.checkpoint_loaded = True
            logger.info(f"DeepFM weights saved to {WEIGHTS_PATH}")
        except Exception as e:
            logger.error(f"Failed to save weights: {e}")

    async def _anti_poison_filter(self, signal: dict) -> bool:
        """
        [WEAPON 4] Anti-Poison Fraud Filter.
        Returns False if the signal is fake/bot.
        """
        ip = signal.get("ip", "unknown")
        user_agent = signal.get("user_agent", "").lower()
        dwell_time_ms = signal.get("dwell_time_ms", 500)
        is_click = bool(signal.get("label", 0))

        # 1. Fast Click Bot Detection
        if is_click and dwell_time_ms < 150:
            return False
            
        # 2. Crawler Detection
        suspicious_agents = ["spider", "bot", "crawler", "headless", "puppet", "selenium"]
        if any(bot in user_agent for bot in suspicious_agents):
            return False
            
        # 3. IP Click Capping (Strict 3 clicks per min)
        if is_click and ip != "unknown":
            redis = await get_redis()
            key = f"anti_fraud:ip_clicks:{ip}"
            clicks_last_minute = await redis.incr(key)
            if clicks_last_minute == 1:
                await redis.expire(key, 60)
            if clicks_last_minute > 3:
                return False
                
        return True

    def _prepare_tensors(self, candidates: list[dict]):
        """Convert a list of dictionaries into PyTorch tensors for the model."""
        model_input = {name: [] for name in self.feature_names}
        
        current_time = time.time()
        
        for cand in candidates:
            model_input["campaign_id"].append(self._stable_hash(cand.get("campaign_id", "0"), self.vocab_sizes["campaign_id"]))
            category = "|".join(str(cand.get(key, "GENERAL")) for key in
                                ("campaign_category", "ad_unit_category", "platform", "creative_mode"))
            interests = cand.get("interests") or []
            model_input["category"].append(self._stable_hash(category, self.vocab_sizes["category"]))
            model_input["country"].append(self._stable_hash(cand.get("country", "US"), self.vocab_sizes["country"]))
            model_input["device_type"].append(self._stable_hash(cand.get("device_target", "ALL"), self.vocab_sizes["device_type"]))
            model_input["os"].append(self._stable_hash(cand.get("platform", "WEB"), self.vocab_sizes["os"]))
            model_input["interest_tag"].append(self._stable_hash("|".join(sorted(interests)) or "none", self.vocab_sizes["interest_tag"]))
            
            # Continuous dense features
            model_input["user_hour"].append(float(time.gmtime().tm_hour / 24.0))
            model_input["budget_velocity"].append(float(cand.get("budget_velocity", 1.0)))
            
            # Ad Age (Freshness)
            created_at = cand.get("created_at", current_time - 86400)
            age_hours = (current_time - created_at) / 3600.0
            model_input["ad_age_hours"].append(float(age_hours / 720.0)) # Normalize to 1 month

        # DeepCTR's PyTorch forward method expects a feature matrix in feature-index order.
        return torch.stack([
            torch.tensor(model_input[name], dtype=torch.float32, device=DEVICE)
            for name in self.feature_names
        ], dim=1)

    async def predict_ctr(self, candidates: list[dict]) -> list[float]:
        """Run inference off the event loop using the same lock as training."""
        def predict():
            with self.model_lock, torch.no_grad():
                if not self.checkpoint_loaded:
                    raise RuntimeError("No valid DeepFM checkpoint loaded")
                self.model.eval()
                values = self.model(self._prepare_tensors(candidates))
                return values.cpu().reshape(-1).tolist()
        return await asyncio.to_thread(predict)

    async def predict_with_aggressive_mab(self, candidates: list[dict], ucb_alpha: float = 1.25) -> list[dict]:
        """
        Production Inference with Hybrid Bandit (UCB + Thompson) and Shadow Booster.
        """
        if not candidates:
            return []

        # Convert to Tensors
        tensor_inputs = self._prepare_tensors(candidates)

        # 1. Base Prediction (Fast Inference Mode)
        self.model.eval()
        with torch.no_grad():
            raw_predictions = self.model(tensor_inputs).cpu().numpy().flatten()

        results = []
        redis = await get_redis()
        global_views_bytes = await redis.get("ctr_stats:global_views")
        total_views = int(global_views_bytes) if global_views_bytes else 1000

        # PERFORMANCE UPGRADE: Batch Redis MGET to eliminate sequential network I/O
        redis_keys = []
        for cand in candidates:
            camp_id = cand["campaign_id"]
            redis_keys.append(f"ctr_stats:views:{camp_id}")
            redis_keys.append(f"ctr_stats:clicks:{camp_id}")
        
        mget_results = await redis.mget(redis_keys) if redis_keys else []
        
        for i, cand in enumerate(candidates):
            camp_id = cand["campaign_id"]
            base_ctr = max(0.0001, float(raw_predictions[i]))
            
            # Extract from mget results
            views_bytes = mget_results[i * 2]
            clicks_bytes = mget_results[(i * 2) + 1]
            
            ad_views = int(views_bytes) if views_bytes else 0
            ad_clicks = int(clicks_bytes) if clicks_bytes else 0

            # [WEAPON 2] Shadow Booster (Cold-Start Penalty Nullification)
            if ad_views < 500:
                boost_multiplier = (500 - ad_views) / 500.0
                shadow_bonus = 0.02 * boost_multiplier # Up to 2% fake CTR
                base_ctr += shadow_bonus

            # [WEAPON 1] Hybrid Contextual MAB
            # UCB for exploration
            exploration_bonus = 0.0
            if total_views > 0 and ad_views > 0:
                exploration_bonus = ucb_alpha * math.sqrt(math.log(total_views + 1) / (ad_views + 1))
            elif ad_views == 0:
                exploration_bonus = 999.0  # Force showing brand new ads at least once

            # Thompson Sampling randomness for variation
            # Using Beta distribution properties estimated by alpha=clicks, beta=views-clicks
            alpha_b = ad_clicks + 1
            beta_b = max(1, ad_views - ad_clicks) + 1
            thompson_score = np.random.beta(alpha_b, beta_b)

            # Blend DeepFM + UCB + Thompson
            final_score = (base_ctr * 0.6) + (exploration_bonus * 0.3) + (thompson_score * 0.1)
            
            results.append({
                "campaign_id": camp_id,
                "base_prediction": float(base_ctr),
                "exploration_bonus": float(exploration_bonus),
                "final_score": float(final_score)
            })

        results.sort(key=lambda x: x["final_score"], reverse=True)
        return results

    async def train_realtime(self, signal: dict):
        """
        Production Online Learning. Accumulates batches and backpropagates.
        """
        # Block Fraud
        if not await self._anti_poison_filter(signal):
            return {"status": "dropped_fraud"}

        camp_id = signal.get("campaign_id")
        is_click = 1.0 if signal.get("label") else 0.0

        # Update real-time stats
        redis = await get_redis()
        await redis.incr("ctr_stats:global_views")
        await redis.incr(f"ctr_stats:views:{camp_id}")
        if is_click > 0:
            await redis.incr(f"ctr_stats:clicks:{camp_id}")

        # Add to training batch
        self.training_batch.append((signal, is_click))

        # Perform actual PyTorch Training when batch is full
        if len(self.training_batch) >= self.batch_size:
            # We copy the batch to prevent race conditions during async execution
            batch_to_train = self.training_batch[:]
            self.training_batch = []
            
            loop = asyncio.get_event_loop()
            # Run the heavy PyTorch backward pass in a background thread
            loop.run_in_executor(None, self._execute_training_step, batch_to_train)

        return {"status": "trained_or_queued", "campaign_id": camp_id}

    def _execute_training_step(self, batch_to_train: list):
        with self.model_lock:
            self._execute_training_step_locked(batch_to_train)

    def _execute_training_step_locked(self, batch_to_train: list):
        """Run the PyTorch Forward & Backward pass."""
        try:
            self.model.train()
            
            signals = [item[0] for item in batch_to_train]
            labels = [item[1] for item in batch_to_train]
            
            tensor_inputs = self._prepare_tensors(signals)
            tensor_labels = torch.tensor(labels, dtype=torch.float32).to(DEVICE)
            
            self.optimizer.zero_grad()
            
            # Forward pass
            predictions = self.model(tensor_inputs).squeeze()
            
            # Loss calculation
            loss = self.loss_func(predictions, tensor_labels)
            
            # Backward pass (Learning)
            loss.backward()
            
            # Gradient clipping to prevent explosion
            torch.nn.utils.clip_grad_norm_(self.model.parameters(), max_norm=2.0)
            
            self.optimizer.step()
            
            logger.info(f"DeepFM Batch Trained. Loss: {loss.item():.4f}")
            
            # Save weights periodically
            self.save_weights()
            
        except Exception as e:
            logger.error(f"Training step failed: {e}")

# Singleton instance
deepctr_engine = GlobalDeepCTREngine()
