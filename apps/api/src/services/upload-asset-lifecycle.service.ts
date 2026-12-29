import { CampaignStatus } from '@prisma/client';
import { readdir, lstat, unlink } from 'fs/promises';
import { resolve, sep } from 'path';
import prisma from '../lib/prisma';

const INTERNAL_UPLOAD_ROUTE_PREFIX = '/uploads/';
const UPLOAD_DIR = process.env.UPLOAD_DIR
    ? resolve(process.env.UPLOAD_DIR)
    : resolve(process.cwd(), 'uploads');

const LIVE_CAMPAIGN_STATUSES = new Set<CampaignStatus>([
    CampaignStatus.DRAFT,
    CampaignStatus.PENDING,
    CampaignStatus.ACTIVE,
    CampaignStatus.PAUSED,
]);

const TERMINAL_CAMPAIGN_STATUSES = new Set<CampaignStatus>([
    CampaignStatus.COMPLETED,
    CampaignStatus.REJECTED,
]);

function parseEnvHours(value: string | undefined, fallbackHours: number, minimumHours = 0): number {
    const parsed = Number.parseFloat(String(value || '').trim());
    const safeHours = Number.isFinite(parsed) ? parsed : fallbackHours;
    return Math.max(minimumHours, safeHours) * 60 * 60 * 1000;
}

const COMPLETED_CAMPAIGN_UPLOAD_RETENTION_MS = parseEnvHours(
    process.env.COMPLETED_CAMPAIGN_UPLOAD_RETENTION_HOURS,
    24,
    0
);
const ORPHAN_UPLOAD_RETENTION_MS = parseEnvHours(
    process.env.ORPHAN_UPLOAD_RETENTION_HOURS,
    24,
    0.25
);
const UPLOAD_CLEANUP_FILE_LIMIT = Math.max(
    Number.parseInt(process.env.UPLOAD_CLEANUP_FILE_LIMIT || '500', 10) || 500,
    25
);
let lastScannedFilename = '';

type ProtectionReason = 'live_campaign' | 'terminal_campaign_grace' | 'support_attachment';

type ProtectedUploadEntry = {
    until: number;
    reason: ProtectionReason;
};

function resolveInternalUploadFile(rawUrl: string | null | undefined) {
    const raw = String(rawUrl || '').trim();
    if (!raw) {
        return null;
    }

    try {
        const parsed = raw.startsWith('/')
            ? new URL(raw, 'https://zynclick.invalid')
            : new URL(raw);
        const pathname = String(parsed.pathname || '');
        if (!pathname.startsWith(INTERNAL_UPLOAD_ROUTE_PREFIX)) {
            return null;
        }

        const filename = decodeURIComponent(pathname.slice(INTERNAL_UPLOAD_ROUTE_PREFIX.length)).replace(
            /[\\/]+/g,
            ''
        );
        if (!filename) {
            return null;
        }

        const target = resolve(UPLOAD_DIR, filename);
        const normalizedUploadDir = `${UPLOAD_DIR}${sep}`;
        if (target !== UPLOAD_DIR && !target.startsWith(normalizedUploadDir)) {
            return null;
        }

        return {
            filename,
            path: target,
        };
    } catch {
        return null;
    }
}

function recordProtection(
    map: Map<string, ProtectedUploadEntry>,
    filename: string,
    next: ProtectedUploadEntry
) {
    const existing = map.get(filename);
    if (!existing || next.until > existing.until) {
        map.set(filename, next);
    }
}

/** Creative payloads can reference video, poster and alternate assets as nested JSON. */
function collectUploadFiles(value: unknown): string[] {
    const pending: unknown[] = [value];
    const files = new Set<string>();
    while (pending.length) {
        const item = pending.pop();
        if (typeof item === 'string') {
            const upload = resolveInternalUploadFile(item);
            if (upload) files.add(upload.filename);
        } else if (Array.isArray(item)) {
            pending.push(...item);
        } else if (item && typeof item === 'object') {
            pending.push(...Object.values(item));
        }
    }
    return [...files];
}

export async function cleanupInactiveUploadAssets(params?: {
    now?: Date;
    fileLimit?: number;
}) {
    const now = params?.now || new Date();
    const nowMs = now.getTime();
    const protectedFiles = new Map<string, ProtectedUploadEntry>();

    const [campaigns, supportTickets] = await Promise.all([
        prisma.campaign.findMany({
            select: {
                image_url: true,
                creative_payload: true,
                status: true,
                updated_at: true,
                end_date: true,
            },
        }),
        prisma.supportTicket.findMany({
            where: {
                attachment_url: {
                    not: null,
                },
            },
            select: {
                attachment_url: true,
            },
        }),
    ]);

    for (const campaign of campaigns) {
        const filenames = collectUploadFiles([campaign.image_url, campaign.creative_payload]);

        if (LIVE_CAMPAIGN_STATUSES.has(campaign.status)) {
            for (const filename of filenames) recordProtection(protectedFiles, filename, {
                until: Number.MAX_SAFE_INTEGER, reason: 'live_campaign',
            });
            continue;
        }

        if (TERMINAL_CAMPAIGN_STATUSES.has(campaign.status)) {
            const referenceTime = Math.max(
                new Date(campaign.updated_at).getTime(),
                campaign.end_date ? new Date(campaign.end_date).getTime() : 0
            );
            for (const filename of filenames) recordProtection(protectedFiles, filename, {
                until: referenceTime + COMPLETED_CAMPAIGN_UPLOAD_RETENTION_MS,
                reason: 'terminal_campaign_grace',
            });
        }
    }

    for (const ticket of supportTickets) {
        const upload = resolveInternalUploadFile(ticket.attachment_url);
        if (!upload) {
            continue;
        }

        recordProtection(protectedFiles, upload.filename, {
            until: Number.MAX_SAFE_INTEGER,
            reason: 'support_attachment',
        });
    }

    let filenames: string[];
    try {
        const all = (await readdir(UPLOAD_DIR)).sort();
        const limit = Math.max(1, Math.min(params?.fileLimit || UPLOAD_CLEANUP_FILE_LIMIT, 10000));
        const next = all.findIndex((name) => name > lastScannedFilename);
        const start = next < 0 ? 0 : next;
        filenames = [...all.slice(start), ...all.slice(0, start)].slice(0, limit);
        lastScannedFilename = filenames[filenames.length - 1] || '';
    } catch {
        return {
            ran_at: now.toISOString(),
            upload_dir: UPLOAD_DIR,
            scanned_files: 0,
            protected_files: protectedFiles.size,
            protected_live_campaign_files: Array.from(protectedFiles.values()).filter(
                (item) => item.reason === 'live_campaign'
            ).length,
            protected_terminal_campaign_files: Array.from(protectedFiles.values()).filter(
                (item) => item.reason === 'terminal_campaign_grace'
            ).length,
            protected_support_files: Array.from(protectedFiles.values()).filter(
                (item) => item.reason === 'support_attachment'
            ).length,
            skipped_recent_orphans: 0,
            deleted_files: 0,
            deleted_bytes: 0,
            errors: 0,
        };
    }

    let deletedFiles = 0;
    let deletedBytes = 0;
    let skippedRecentOrphans = 0;
    let errors = 0;

    for (const filename of filenames) {
        const target = resolve(UPLOAD_DIR, filename);
        const normalizedUploadDir = `${UPLOAD_DIR}${sep}`;
        if (target !== UPLOAD_DIR && !target.startsWith(normalizedUploadDir)) {
            continue;
        }

        try {
            const fileStats = await lstat(target);
            if (!fileStats.isFile()) {
                continue;
            }

            const protection = protectedFiles.get(filename);
            if (protection && protection.until > nowMs) {
                continue;
            }

            const ageMs = Math.max(0, nowMs - fileStats.mtime.getTime());
            if (!protection && ageMs < ORPHAN_UPLOAD_RETENTION_MS) {
                skippedRecentOrphans += 1;
                continue;
            }

            await unlink(target);
            deletedFiles += 1;
            deletedBytes += fileStats.size;
        } catch {
            errors += 1;
        }
    }

    const protectedEntries = Array.from(protectedFiles.values());
    return {
        ran_at: now.toISOString(),
        upload_dir: UPLOAD_DIR,
        scanned_files: filenames.length,
        protected_files: protectedFiles.size,
        protected_live_campaign_files: protectedEntries.filter((item) => item.reason === 'live_campaign')
            .length,
        protected_terminal_campaign_files: protectedEntries.filter(
            (item) => item.reason === 'terminal_campaign_grace'
        ).length,
        protected_support_files: protectedEntries.filter((item) => item.reason === 'support_attachment')
            .length,
        completed_retention_hours: COMPLETED_CAMPAIGN_UPLOAD_RETENTION_MS / (60 * 60 * 1000),
        orphan_retention_hours: ORPHAN_UPLOAD_RETENTION_MS / (60 * 60 * 1000),
        skipped_recent_orphans: skippedRecentOrphans,
        deleted_files: deletedFiles,
        deleted_bytes: deletedBytes,
        errors,
    };
}
