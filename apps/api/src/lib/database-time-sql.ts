import { Prisma } from '@prisma/client';

// D1 contains both millisecond timestamps and ISO date strings.
function d1Numeric(column: Prisma.Sql) {
    return Prisma.sql`(typeof(${column}) IN ('integer', 'real') OR
        (typeof(${column}) = 'text' AND ${column} NOT GLOB '*[^0-9eE.+-]*'
        AND CAST(${column} AS REAL) BETWEEN 100000000000 AND 999999999999999))`;
}

/** Milliseconds since the Unix epoch for supported database timestamp formats. */
export function epochMilliseconds(column: Prisma.Sql, d1: boolean) {
    return d1
        ? Prisma.sql`CASE WHEN ${d1Numeric(column)} THEN CAST(ROUND(CAST(${column} AS REAL)) AS INTEGER)
            ELSE CAST(ROUND((julianday(${column}) - 2440587.5) * 86400000.0) AS INTEGER) END`
        : Prisma.sql`CAST(ROUND(EXTRACT(EPOCH FROM ${column}) * 1000) AS BIGINT)`;
}

export function dayExpression(column: Prisma.Sql, d1: boolean) {
    return d1
        ? Prisma.sql`CASE WHEN ${d1Numeric(column)} THEN date(CAST(${column} AS REAL) / 1000.0, 'unixepoch') ELSE date(${column}) END`
        : Prisma.sql`to_char(${column}, 'YYYY-MM-DD')`;
}

export function timeRange(column: Prisma.Sql, start: Date | null, end: Date, d1: boolean) {
    if (!d1) return start
        ? Prisma.sql`(${column} >= ${start} AND ${column} < ${end})`
        : Prisma.sql`(${column} < ${end})`;
    const numeric = start
        ? Prisma.sql`CAST(${column} AS REAL) >= ${start.getTime()} AND CAST(${column} AS REAL) < ${end.getTime()}`
        : Prisma.sql`CAST(${column} AS REAL) < ${end.getTime()}`;
    const iso = start
        ? Prisma.sql`julianday(${column}) >= julianday(${start.toISOString()}) AND julianday(${column}) < julianday(${end.toISOString()})`
        : Prisma.sql`julianday(${column}) < julianday(${end.toISOString()})`;
    return Prisma.sql`((${d1Numeric(column)} AND ${numeric}) OR (NOT ${d1Numeric(column)} AND ${iso}))`;
}
