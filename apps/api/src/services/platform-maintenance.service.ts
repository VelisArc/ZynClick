import { settleExpiredCampaigns } from './campaign.service';
import { expireStalePendingDepositOrders } from './payment-maintenance.service';
import { cleanupInactiveUploadAssets } from './upload-asset-lifecycle.service';
import { reconcileCashfreePayouts } from './cashfree-payout.service';
import { runWithJobLease } from '../lib/job-lease';
import { deliverConversionWebhooks } from './conversion-webhook.service';
import { evaluateCampaignAlerts } from './campaign-alerts.service';

function intervalMs(value: string | undefined, fallback: number): number {
    const parsed = Number(value);
    return value && Number.isSafeInteger(parsed) && parsed >= 10000 ? parsed : fallback;
}

export const MAINTENANCE_JOBS = ['pending_deposits', 'cashfree_payouts', 'elapsed_campaigns', 'upload_assets', 'conversion_webhooks', 'campaign_alerts'] as const;
export type JobName = typeof MAINTENANCE_JOBS[number];
type JobState = {
    running: boolean;
    last_started_at: string | null;
    last_finished_at: string | null;
    last_success_at: string | null;
    consecutive_failures: number;
    lease_skips: number;
    last_outcome: 'never' | 'success' | 'failed';
};
type Job = {
    interval: number;
    run: () => Promise<unknown>;
    state: JobState;
    inFlight: Promise<void> | null;
    startedAt: number;
};

const sweepInterval = intervalMs(process.env.PLATFORM_MAINTENANCE_MIN_INTERVAL_MS, 60000);
const uploadInterval = intervalMs(process.env.UPLOAD_CLEANUP_INTERVAL_MS, 900000);
const distributedLeases = String(process.env.MAINTENANCE_DISTRIBUTED_LEASES ??
    (process.env.REDIS_URL ? 'true' : 'false')).toLowerCase() === 'true';
const configuredNamespace = process.env.MAINTENANCE_LEASE_NAMESPACE || 'zynclick';
if (!/^[a-zA-Z0-9:_-]{1,100}$/.test(configuredNamespace)) {
    throw new Error('Invalid MAINTENANCE_LEASE_NAMESPACE');
}
const makeJob = (interval: number, run: Job['run']): Job => ({
    interval, run, inFlight: null, startedAt: 0,
    state: {
        running: false, last_started_at: null, last_finished_at: null,
        last_success_at: null, consecutive_failures: 0, lease_skips: 0, last_outcome: 'never',
    },
});
const jobs: Record<JobName, Job> = {
    pending_deposits: makeJob(sweepInterval, () => expireStalePendingDepositOrders()),
    cashfree_payouts: makeJob(sweepInterval, async () => {
        const result = await reconcileCashfreePayouts();
        if (result.errors) throw new Error(`${result.errors} Cashfree payout reconciliation errors`);
    }),
    elapsed_campaigns: makeJob(sweepInterval, () => settleExpiredCampaigns()),
    upload_assets: makeJob(uploadInterval, () => cleanupInactiveUploadAssets()),
    campaign_alerts: makeJob(sweepInterval, () => evaluateCampaignAlerts()),
    conversion_webhooks: makeJob(sweepInterval, () =>
        process.env.WEBHOOK_DELIVERY_ENABLED?.trim().toLowerCase() === 'false'
            ? Promise.resolve({ disabled: true }) : deliverConversionWebhooks()),
};

/** Run each due task independently. A failed task never prevents another task from finishing. */
export async function triggerPlatformLifecycleMaintenance(options?: {
    force?: boolean;
    only?: JobName;
    onError?: (error: unknown, job: JobName) => void;
}): Promise<void> {
    const now = Date.now();
    await Promise.all((Object.entries(jobs) as [JobName, Job][]).map(([name, job]) => {
        if (options?.only && options.only !== name) return Promise.resolve();
        if (job.inFlight) return job.inFlight;
        if (!options?.force && now - job.startedAt < job.interval) return Promise.resolve();
        job.startedAt = now;
        job.state.running = true;
        job.state.last_started_at = new Date(now).toISOString();
        job.inFlight = Promise.resolve().then(async () => {
            if (distributedLeases) {
                const result = await runWithJobLease(`${configuredNamespace}:maintenance:${name}`, job.run);
                if (!result.acquired) {
                    job.state.lease_skips += 1;
                    return false;
                }
            } else {
                await job.run();
            }
            return true;
        }).then((executed) => {
            if (!executed) return;
            job.state.last_outcome = 'success';
            job.state.last_success_at = new Date().toISOString();
            job.state.consecutive_failures = 0;
        }).catch((error: unknown) => {
            job.state.last_outcome = 'failed';
            job.state.consecutive_failures += 1;
            options?.onError?.(error, name);
        }).finally(() => {
            job.state.running = false;
            job.state.last_finished_at = new Date().toISOString();
            job.inFlight = null;
        });
        return job.inFlight;
    }));
}

export function getPlatformMaintenanceDiagnostics() {
    return Object.fromEntries(Object.entries(jobs).map(([name, job]) => [
        name, { interval_ms: job.interval, coordination: distributedLeases ? 'redis_lease' : 'process', ...job.state },
    ]));
}

export async function drainPlatformMaintenance(): Promise<void> {
    await Promise.all(Object.values(jobs).map((job) => job.inFlight));
}

export function getPlatformMaintenanceTickMs(): number {
    return Math.min(sweepInterval, uploadInterval, 60000);
}
