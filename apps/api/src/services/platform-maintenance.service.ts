import { settleExpiredCampaigns } from './campaign.service';
import { expireStalePendingDepositOrders } from './payment-maintenance.service';
import { cleanupInactiveUploadAssets } from './upload-asset-lifecycle.service';

const PLATFORM_MAINTENANCE_MIN_INTERVAL_MS = Math.max(
    Number.parseInt(process.env.PLATFORM_MAINTENANCE_MIN_INTERVAL_MS || '60000', 10) || 60000,
    10000
);

type MaintenanceSummary = {
    pending_deposits: Awaited<ReturnType<typeof expireStalePendingDepositOrders>>;
    elapsed_campaigns: Awaited<ReturnType<typeof settleExpiredCampaigns>>;
    upload_assets: Awaited<ReturnType<typeof cleanupInactiveUploadAssets>>;
    ran_at: string;
};

let inFlightMaintenance: Promise<MaintenanceSummary> | null = null;
let lastMaintenanceStartedAt = 0;

export function triggerPlatformLifecycleMaintenance(options?: {
    force?: boolean;
    onError?: (error: unknown) => void;
}) {
    const now = Date.now();
    if (inFlightMaintenance) {
        return inFlightMaintenance;
    }

    if (!options?.force && now - lastMaintenanceStartedAt < PLATFORM_MAINTENANCE_MIN_INTERVAL_MS) {
        return null;
    }

    lastMaintenanceStartedAt = now;
    inFlightMaintenance = Promise.all([
        expireStalePendingDepositOrders(),
        settleExpiredCampaigns(),
        cleanupInactiveUploadAssets(),
    ])
        .then(([pendingDeposits, elapsedCampaigns, uploadAssets]) => ({
            pending_deposits: pendingDeposits,
            elapsed_campaigns: elapsedCampaigns,
            upload_assets: uploadAssets,
            ran_at: new Date().toISOString(),
        }))
        .finally(() => {
            inFlightMaintenance = null;
        });

    if (options?.onError) {
        inFlightMaintenance.catch(options.onError);
    }

    return inFlightMaintenance;
}
