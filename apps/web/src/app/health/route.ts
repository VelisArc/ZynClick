export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const base = process.env.API_UPSTREAM_URL || process.env.API_INTERNAL_URL;
    if (!base) throw new Error('Missing upstream');
    const url = new URL(base);
    if (url.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) throw new Error('HTTPS required');
    url.pathname = url.pathname.replace(/\/$/, '') + '/health';
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10000), redirect: 'error' });
    return new Response(await response.text(), { status: response.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ status: 'unavailable' }, { status: 503 });
  }
}
