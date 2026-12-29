// Cloudflare Pages advanced mode. The build supplies the fixed backend origin.
export function createApiHandler(apiOrigin, fetchUpstream = fetch) {
  const upstream = new URL(apiOrigin);
  if (upstream.protocol !== 'https:' || upstream.username || upstream.password || upstream.pathname !== '/' || upstream.search || upstream.hash) {
    throw new Error('API origin must be an HTTPS origin.');
  }
  return async function handleApiRequest(request) {
    const incoming = new URL(request.url);
    if (!incoming.pathname.startsWith('/api/') && !(incoming.pathname === '/health' && ['GET', 'HEAD'].includes(request.method))) return new Response('Not found', { status: 404 });
    const safeMethod = ['GET', 'HEAD', 'OPTIONS'].includes(request.method);
    const origin = request.headers.get('Origin');
    const fetchSite = request.headers.get('Sec-Fetch-Site');
    if (!safeMethod && ((origin && origin !== incoming.origin) || (!origin && fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none'))) {
      return Response.json({ success: false, message: 'Cross-origin request rejected' }, { status: 403 });
    }
    const target = new URL(upstream.origin);
    target.pathname = incoming.pathname;
    target.search = incoming.search;
    const headers = new Headers(request.headers);
    headers.delete('Host');
    const init = { method: request.method, headers, redirect: 'manual' };
    if (!['GET', 'HEAD'].includes(request.method)) {
      init.body = request.body;
      init.duplex = 'half';
    }
    try {
      const response = await fetchUpstream(new Request(target, init));
      const outgoing = new Headers(response.headers);
      outgoing.set('Cache-Control', 'no-store');
      const cookies = typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : (response.headers.get('Set-Cookie') ? [response.headers.get('Set-Cookie')] : []);
      if (cookies.length) {
        outgoing.delete('Set-Cookie');
        for (const cookie of cookies) outgoing.append('Set-Cookie', cookie.replace(/;\s*Domain=[^;]*/gi, ''));
      }
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers: outgoing });
    } catch {
      return Response.json({ success: false, message: 'API temporarily unavailable' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
    }
  };
}

const handleApi = createApiHandler('https://api-placeholder.invalid');
export default {
  fetch(request, env) {
    const pathname = new URL(request.url).pathname;
    return pathname.startsWith('/api/') || pathname === '/health'
      ? handleApi(request)
      : env.ASSETS.fetch(request);
  }
};
