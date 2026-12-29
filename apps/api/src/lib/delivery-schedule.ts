import { z } from 'zod';

const DAY = 1440;
const WEEK = DAY * 7;
const windowSchema = z.object({
    day: z.number().int().min(1).max(7),
    start: z.number().int().min(0).max(1439),
    end: z.number().int().min(0).max(1440),
}).strict();

function validZone(zone: string) {
    if (!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(zone)) return false;
    try { new Intl.DateTimeFormat('en-GB', { timeZone: zone }); return true; }
    catch { return false; }
}

export const deliveryScheduleSchema = z.object({
    timezone: z.string().min(1).max(80).refine(validZone, 'Invalid IANA timezone'),
    windows: z.array(windowSchema).min(1).max(28),
}).strict().superRefine((schedule, ctx) => {
    const segments: { start: number; end: number }[] = [];
    schedule.windows.forEach((window, index) => {
        if (window.start === window.end) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['windows', index], message: 'Start and end must differ' });
            return;
        }
        const start = (window.day - 1) * DAY + window.start;
        const end = (window.day - 1) * DAY + window.end + (window.end < window.start ? DAY : 0);
        const parts = end > WEEK ? [{ start, end: WEEK }, { start: 0, end: end - WEEK }] : [{ start, end }];
        for (const part of parts) {
            if (segments.some(other => part.start < other.end && other.start < part.end)) {
                ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['windows', index], message: 'Delivery windows overlap' });
            }
            segments.push(part);
        }
    });
});

export type DeliverySchedule = z.infer<typeof deliveryScheduleSchema>;
const weekdays: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
const formatters = new Map<string, Intl.DateTimeFormat>();
const parsed = new Map<string, DeliverySchedule | null>();

function parseSchedule(value: string): DeliverySchedule | null {
    if (parsed.has(value)) return parsed.get(value)!;
    let schedule: DeliverySchedule | null = null;
    try { schedule = deliveryScheduleSchema.parse(JSON.parse(value)); } catch { /* Invalid stored schedules fail closed. */ }
    if (parsed.size >= 1000) parsed.clear();
    parsed.set(value, schedule);
    return schedule;
}

/** ISO weekdays, local wall-clock minutes, inclusive start and exclusive end. */
function scheduleFormatter(timezone: string) {
    let formatter = formatters.get(timezone);
    if (!formatter) {
        if (formatters.size >= 100) formatters.clear();
        formatter = new Intl.DateTimeFormat('en-GB', { timeZone: timezone,
            weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
        formatters.set(timezone, formatter);
    }
    return formatter;
}

function localWeekMinute(formatter: Intl.DateTimeFormat, now: Date) {
    const parts = Object.fromEntries(formatter.formatToParts(now).map(part => [part.type, part.value]));
    return weekdays[parts.weekday] * DAY + Number(parts.hour) * 60 + Number(parts.minute);
}

function matchesWeeklyMinute(schedule: DeliverySchedule, minute: number) {
    return schedule.windows.some(window => {
        const start = (window.day - 1) * DAY + window.start;
        const end = (window.day - 1) * DAY + window.end + (window.end < window.start ? DAY : 0);
        return (minute >= start && minute < end) || (end > WEEK && minute < end - WEEK);
    });
}

export function isWithinDeliverySchedule(value: string | null | undefined, now: Date): boolean {
    if (value == null) return true;
    const schedule = parseSchedule(value);
    if (!schedule || !Number.isFinite(now.getTime())) return false;
    return matchesWeeklyMinute(schedule, localWeekMinute(scheduleFormatter(schedule.timezone), now));
}

/** Preview actual UTC intervals for a bounded wall-clock schedule, including DST changes. */
export function previewDeliverySchedule(schedule: DeliverySchedule, from: Date, days: number) {
    const validated = deliveryScheduleSchema.parse(schedule);
    if (!Number.isFinite(from.getTime()) || !Number.isInteger(days) || days < 1 || days > 14) {
        throw new RangeError('Invalid schedule preview range');
    }
    const end = from.getTime() + days * DAY * 60000;
    if (!Number.isFinite(new Date(end).getTime())) throw new RangeError('Invalid schedule preview range');
    const windows: { start: string; end: string }[] = [];
    let open: number | null = null;
    let eligibleMs = 0;
    const formatter = scheduleFormatter(validated.timezone);
    let blockEnd = 0;
    let blockStart = 0;
    let blockMinute = 0;
    let linear = false;
    for (let at = from.getTime(); at < end;) {
        const next = Math.min(end, (Math.floor(at / 60000) + 1) * 60000);
        if (at >= blockEnd) {
            blockStart = Math.floor(at / 60000) * 60000;
            blockEnd = Math.min(end, (Math.floor(at / 3600000) + 1) * 3600000);
            blockMinute = localWeekMinute(formatter, new Date(blockStart));
            const lastMinute = Math.floor((blockEnd - 1) / 60000) * 60000;
            const expected = (blockMinute + (lastMinute - blockStart) / 60000) % WEEK;
            // Recheck each minute in hours containing a timezone transition.
            linear = localWeekMinute(formatter, new Date(lastMinute)) === expected;
        }
        const minute = linear ? (blockMinute + Math.floor((at - blockStart) / 60000)) % WEEK
            : localWeekMinute(formatter, new Date(at));
        if (matchesWeeklyMinute(validated, minute)) {
            if (open === null) open = at;
            eligibleMs += next - at;
        } else if (open !== null) {
            windows.push({ start: new Date(open).toISOString(), end: new Date(at).toISOString() });
            open = null;
        }
        at = next;
    }
    if (open !== null) windows.push({ start: new Date(open).toISOString(), end: new Date(end).toISOString() });
    return { timezone: validated.timezone, from: from.toISOString(), until: new Date(end).toISOString(),
        eligible_minutes: eligibleMs / 60000, windows };
}
