export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function proxy(request: Request, context: { params: Promise<{ path: string[] }> }) {
  const configured = process.env.API_UPSTREAM_URL || process.env.API_INTERNAL_URL;
  if (!configured) return Response.json({ success: false, message: 'API upstream is not configured.' }, { status: 503 });
  let upstream: URL;
  try {
    upstream = new URL(configured);
    if (upstream.protocol !== 'https:' &&
        !(process.env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1'].includes(upstream.hostname) && upstream.protocol === 'http:')) {
      throw new Error('HTTPS required');
    }
  } catch {
    return Response.json({ success: false, message: 'API upstream must be a valid HTTPS URL.' }, { status: 503 });
  }
  const { path } = await context.params;
  const incoming = new URL(request.url);
  upstream.pathname = upstream.pathname.replace(/\/$/, '') + '/api/' + path.map(encodeURIComponent).join('/');
  upstream.search = incoming.search;
  const headers = new Headers(request.headers);
  for (const key of ['host', 'connection', 'content-length', 'transfer-encoding', 'accept-encoding']) headers.delete(key);
  headers.set('x-forwarded-proto', incoming.protocol.replace(':', ''));
  try {
    const options: RequestInit & { duplex?: 'half' } = {
      method: request.method, headers, cache: 'no-store', redirect: 'manual',
    };
    if (!['GET', 'HEAD'].includes(request.method) && request.body) {
      options.body = request.body;
      options.duplex = 'half';
    }
    const response = await fetch(upstream, options);
    const out = new Headers(response.headers);
    for (const key of ['connection', 'content-length', 'content-encoding', 'transfer-encoding', 'set-cookie']) out.delete(key);
    for (const cookie of response.headers.getSetCookie()) out.append('set-cookie', cookie.replace(/;\s*Domain=[^;]*/gi, ''));
    out.set('cache-control', 'private, no-store');
    return new Response(response.body, { status: response.status, headers: out });
  } catch {
    return Response.json({ success: false, message: 'API service is unavailable.' }, { status: 502 });
  }
}

export { proxy as GET, proxy as HEAD, proxy as POST, proxy as PUT, proxy as PATCH, proxy as DELETE, proxy as OPTIONS };
