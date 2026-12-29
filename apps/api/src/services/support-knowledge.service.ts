import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import { targetedQuery } from '../lib/targeted-query';

export class KnowledgeError extends Error {
    constructor(public statusCode: number, message: string) { super(message); }
}
export type ArticleStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
export type ArticleInput = { title: string; category: string; body: string };
const d1 = () => process.env.DATABASE_PROVIDER?.trim().toLowerCase() === 'd1';

// Target individual rows on D1 instead of copying the entire feedback table into a snapshot.
async function write<T>(sql: Prisma.Sql): Promise<T[]> {
    if (!d1()) return prisma.$queryRaw<T[]>(sql);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const runtime = require(path.resolve(__dirname, '../../../../deploy/d1/runtime.cjs')) as {
        createTransport: (config: { accountId?: string; databaseId?: string; token?: string }) =>
            (batch: Array<{ sql: string; params: unknown[] }>) => Promise<Array<Array<Record<string, unknown>>>>;
    };
    const batch = runtime.createTransport({ accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
        databaseId: process.env.CLOUDFLARE_DATABASE_ID, token: process.env.CLOUDFLARE_D1_TOKEN });
    const [rows] = await batch([{ sql: sql.sql, params: sql.values.map(v =>
        v instanceof Date ? v.toISOString() : typeof v === 'boolean' ? Number(v) : v) }]);
    return rows as T[];
}
const escapeLike = (s: string) => s.replace(/[!%_]/g, c => '!' + c);

async function assertHistoryInstalled() {
    const rows = d1()
        ? await targetedQuery<{ name: string }>(Prisma.sql`SELECT name FROM sqlite_master WHERE type = 'trigger'
            AND tbl_name = 'support_articles' AND name IN ('support_article_revision_created', 'support_article_revision_updated')`)
        : await prisma.$queryRaw<Array<{ name: string }>>`SELECT tgname::text AS name FROM pg_trigger
            WHERE tgname = 'support_article_revision_capture' AND tgrelid = 'support_articles'::regclass AND tgenabled IN ('O', 'A')`;
    if (rows.length !== (d1() ? 2 : 1)) throw new KnowledgeError(503, 'Article history migration is not installed');
}

export async function listKnowledge(options: {
    admin: boolean; search?: string; category?: string; after?: string; limit: number;
}) {
    const { admin, after, limit } = options;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new KnowledgeError(400, 'Invalid page size');
    const term = (options.search || '').trim().toLowerCase();
    const pattern = '%' + escapeLike(term) + '%';
    const rows = await prisma.$queryRaw<Array<{ id: string; slug: string; title: string; category: string;
        status: ArticleStatus; version: number; excerpt: string; updated_at: Date | string }>>(Prisma.sql`
        SELECT id, slug, title, category, status, version, substr(body, 1, 220) AS excerpt, updated_at
        FROM support_articles WHERE ${admin ? Prisma.sql`1 = 1` : Prisma.sql`status = 'PUBLISHED'`}
        ${after ? Prisma.sql`AND id > ${after}` : Prisma.empty}
        ${options.category ? Prisma.sql`AND category = ${options.category}` : Prisma.empty}
        ${term ? Prisma.sql`AND (LOWER(title) LIKE ${pattern} ESCAPE '!' OR LOWER(body) LIKE ${pattern} ESCAPE '!'
            OR LOWER(category) LIKE ${pattern} ESCAPE '!')` : Prisma.empty}
        ORDER BY id ASC LIMIT ${limit + 1}`);
    const items = rows.slice(0, limit);
    return { items, next_cursor: rows.length > limit ? items[items.length - 1].id : null };
}
export async function getKnowledgeArticle(id: string, userId: string, admin = false) {
    const article = await prisma.supportArticle.findFirst({ where: { id, ...(admin ? {} : { status: 'PUBLISHED' }) } });
    if (!article) throw new KnowledgeError(404, 'Article not found');
    const [helpful, total, mine] = await Promise.all([
        prisma.supportArticleFeedback.count({ where: { article_id: id, helpful: true } }),
        prisma.supportArticleFeedback.count({ where: { article_id: id } }),
        prisma.supportArticleFeedback.findUnique({ where: { article_id_user_id: { article_id: id, user_id: userId } },
            select: { helpful: true } }),
    ]);
    return { ...article, feedback: { helpful, total, mine: mine?.helpful ?? null } };
}
export async function createKnowledgeArticle(adminId: string, input: ArticleInput & { slug: string }) {
    await assertHistoryInstalled();
    const id = randomUUID(), now = new Date();
    const rows = await write<{ id: string }>(Prisma.sql`INSERT INTO support_articles
        (id, slug, title, category, body, status, version, updated_by, created_at, updated_at)
        VALUES (${id}, ${input.slug}, ${input.title}, ${input.category}, ${input.body}, 'DRAFT', 1, ${adminId}, ${now}, ${now})
        ON CONFLICT(slug) DO NOTHING RETURNING id`);
    if (!rows.length) throw new KnowledgeError(409, 'Article slug already exists');
    return getKnowledgeArticle(id, adminId, true);
}
export async function updateKnowledgeArticle(adminId: string, id: string,
    input: ArticleInput & { status: ArticleStatus; version: number }) {
    await assertHistoryInstalled();
    const now = new Date();
    const rows = await write<{ id: string }>(Prisma.sql`UPDATE support_articles SET title = ${input.title},
        category = ${input.category}, body = ${input.body}, status = ${input.status}, version = version + 1,
        updated_by = ${adminId}, updated_at = ${now},
        published_at = ${input.status === 'PUBLISHED' ? Prisma.sql`COALESCE(published_at, ${now})` : Prisma.sql`published_at`}
        WHERE id = ${id} AND version = ${input.version} RETURNING id`);
    if (!rows.length) {
        if (!await prisma.supportArticle.findUnique({ where: { id }, select: { id: true } })) throw new KnowledgeError(404, 'Article not found');
        throw new KnowledgeError(409, 'Article changed. Reload before saving.');
    }
    return getKnowledgeArticle(id, adminId, true);
}
export async function listKnowledgeHistory(id: string, before?: number) {
    if (!await prisma.supportArticle.findUnique({ where: { id }, select: { id: true } })) throw new KnowledgeError(404, 'Article not found');
    const rows = await prisma.supportArticleRevision.findMany({
        where: { article_id: id, ...(before ? { version: { lt: before } } : {}) },
        orderBy: { version: 'desc' }, take: 21,
        select: { version: true, title: true, status: true, updated_by: true, created_at: true },
    });
    return { items: rows.slice(0, 20), next_before: rows.length > 20 ? rows[19].version : null };
}
export async function restoreKnowledgeVersion(adminId: string, id: string, version: number, expectedVersion: number) {
    const [current, revision] = await Promise.all([
        prisma.supportArticle.findUnique({ where: { id }, select: { status: true, version: true } }),
        prisma.supportArticleRevision.findUnique({ where: { article_id_version: { article_id: id, version } } }),
    ]);
    if (!current || !revision) throw new KnowledgeError(404, 'Article revision not found');
    if (current.version !== expectedVersion) throw new KnowledgeError(409, 'Article changed. Reload before restoring.');
    return updateKnowledgeArticle(adminId, id, { title: revision.title, category: revision.category, body: revision.body,
        status: current.status as ArticleStatus, version: expectedVersion });
}
export async function rateKnowledgeArticle(userId: string, id: string, helpful: boolean) {
    const now = new Date();
    const rows = await write<{ id: string }>(Prisma.sql`INSERT INTO support_article_feedback
        (id, article_id, user_id, helpful, updated_at)
        SELECT ${randomUUID()}, id, ${userId}, ${helpful}, ${now} FROM support_articles
        WHERE id = ${id} AND status = 'PUBLISHED'
        ON CONFLICT(article_id, user_id) DO UPDATE SET helpful = excluded.helpful, updated_at = excluded.updated_at
        RETURNING id`);
    if (!rows.length) throw new KnowledgeError(404, 'Article not found');
    return { helpful };
}
