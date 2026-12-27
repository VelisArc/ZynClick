import {
    runOptimizerCalibration,
} from './optimizer.service';
import type { RealtimeModelCalibrationSummary } from './realtime-model.service';
import {
    drainOptimizerTrainingQueue,
    type OptimizerOfflineQueueSummary,
} from './optimizer-offline-queue.service';
import { triggerOfflineRetrainingWorker } from './optimizer-retraining-worker.service';

const OPTIMIZER_CALIBRATION_MIN_INTERVAL_MS = Math.max(
    Number.parseInt(process.env.OPTIMIZER_CALIBRATION_MIN_INTERVAL_MS || '1200000', 10) ||
        1200000,
    60000
);

// ── Model Health Thresholds ─────────────────────────────────────────
const HEALTH_SCORE_CRITICAL_THRESHOLD = 0.3;
const HEALTH_SCORE_WARNING_THRESHOLD = 0.6;
const AUTO_RETRAIN_ON_CRITICAL = String(
    process.env.OPTIMIZER_AUTO_RETRAIN_ON_CRITICAL || 'true'
).toLowerCase() === 'true';

export type ModelHealthScore = {
    overall: number;
    components: {
        calibration_freshness: number;
        prediction_accuracy: number;
        data_volume: number;
        model_convergence: number;
        shadow_agreement: number;
    };
    status: 'healthy' | 'warning' | 'critical';
    auto_actions: string[];
};

export type OptimizerMaintenanceSummary = {
    calibration: RealtimeModelCalibrationSummary;
    offline_training_queue: OptimizerOfflineQueueSummary;
    health: ModelHealthScore;
};

let inFlightCalibration: Promise<OptimizerMaintenanceSummary> | null = null;
let lastCalibrationStartedAt = 0;
let consecutiveCriticalCount = 0;

function computeModelHealth(
    calibration: RealtimeModelCalibrationSummary
): ModelHealthScore {
    const autoActions: string[] = [];

    // ── Calibration Freshness ───────────────────────────────────────
    const calibUpdatedAt = Date.parse(calibration.calibration.updated_at || '');
    const calibAgeHours = Number.isFinite(calibUpdatedAt)
        ? (Date.now() - calibUpdatedAt) / (60 * 60 * 1000)
        : 999;
    const calibrationFreshness = Math.max(0, Math.min(1, 1 - calibAgeHours / 48));

    // ── Prediction Accuracy (MAE-based) ─────────────────────────────
    const mae = calibration.calibration.mae || 0;
    const predictionAccuracy = Math.max(0, Math.min(1, 1 - mae * 12));

    // ── Data Volume ─────────────────────────────────────────────────
    const impressions = calibration.impression_sample_size || 0;
    const dataVolume = Math.max(0, Math.min(1,
        Math.log1p(impressions) / Math.log1p(5000)
    ));

    // ── Model Convergence (multiplier close to 1 = well calibrated) ─
    const multiplierDrift = Math.abs(1 - (calibration.calibration.multiplier || 1));
    const biasDrift = Math.abs(calibration.calibration.bias_offset || 0);
    const modelConvergence = Math.max(0, Math.min(1,
        1 - multiplierDrift * 2.5 - biasDrift * 0.6
    ));

    // ── Shadow Agreement (low divergence = stable) ──────────────────
    const divergenceRate = calibration.shadow_divergence_rate || 0;
    const shadowAgreement = Math.max(0, Math.min(1, 1 - divergenceRate * 2.5));

    // ── Overall Score (weighted blend) ──────────────────────────────
    const overall =
        calibrationFreshness * 0.15 +
        predictionAccuracy * 0.30 +
        dataVolume * 0.15 +
        modelConvergence * 0.25 +
        shadowAgreement * 0.15;

    const status: ModelHealthScore['status'] =
        overall < HEALTH_SCORE_CRITICAL_THRESHOLD ? 'critical' :
        overall < HEALTH_SCORE_WARNING_THRESHOLD ? 'warning' : 'healthy';

    // ── Auto Actions ────────────────────────────────────────────────
    if (status === 'critical') {
        consecutiveCriticalCount += 1;
        if (AUTO_RETRAIN_ON_CRITICAL && consecutiveCriticalCount >= 2) {
            autoActions.push('auto_retrain_triggered');
            // Fire-and-forget aggressive retraining
            triggerOfflineRetrainingWorker('manual').catch(() => {
                // Ignore auto-retrain failures
            });
        }
        if (predictionAccuracy < 0.3) {
            autoActions.push('prediction_accuracy_alert');
        }
        if (calibrationFreshness < 0.2) {
            autoActions.push('stale_calibration_alert');
        }
    } else {
        consecutiveCriticalCount = 0;
    }

    if (dataVolume < 0.2) {
        autoActions.push('low_data_volume_warning');
    }

    return {
        overall: Number.parseFloat(overall.toFixed(4)),
        components: {
            calibration_freshness: Number.parseFloat(calibrationFreshness.toFixed(4)),
            prediction_accuracy: Number.parseFloat(predictionAccuracy.toFixed(4)),
            data_volume: Number.parseFloat(dataVolume.toFixed(4)),
            model_convergence: Number.parseFloat(modelConvergence.toFixed(4)),
            shadow_agreement: Number.parseFloat(shadowAgreement.toFixed(4)),
        },
        status,
        auto_actions: autoActions,
    };
}

export function triggerOptimizerCalibrationMaintenance(options?: {
    force?: boolean;
    source?: 'startup' | 'interval' | 'manual';
    onError?: (error: unknown) => void;
}) {
    const now = Date.now();
    if (inFlightCalibration) {
        return inFlightCalibration;
    }

    if (!options?.force && now - lastCalibrationStartedAt < OPTIMIZER_CALIBRATION_MIN_INTERVAL_MS) {
        return null;
    }

    lastCalibrationStartedAt = now;
    inFlightCalibration = (async () => {
        const source = options?.source || 'interval';
        const offlineTrainingQueue = await drainOptimizerTrainingQueue({ source });
        const calibration = await runOptimizerCalibration(source);
        const health = computeModelHealth(calibration);
        return {
            calibration,
            offline_training_queue: offlineTrainingQueue,
            health,
        };
    })().finally(() => {
        inFlightCalibration = null;
    });

    if (options?.onError) {
        inFlightCalibration.catch(options.onError);
    }

    return inFlightCalibration;
}
