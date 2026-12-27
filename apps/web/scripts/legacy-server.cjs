const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../../legacy-frontend');
const api = new URL(process.env.API_INTERNAL_URL || 'http://127.0.0.1:3000');
const port = Number(process.env.PORT || 3001);
const aliases = {
  '/login': '/login.html',
  '/register': '/signup.html',
  '/dashboard': '/publisher-dashboard.html',
  '/dashboard/websites': '/websites.html',
  '/dashboard/ad-units': '/ad-units.html',
  '/dashboard/campaigns': '/ad-units.html',
  '/dashboard/billing': '/payments.html',
};
const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.gif': 'image/gif',
};

http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); }
  catch { res.writeHead(400).end(); return; }
  if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
    const upstream = http.request({
      hostname: api.hostname, port: api.port || 80, method: req.method,
      path: url.pathname + url.search, headers: { ...req.headers, host: api.host },
    }, response => { res.writeHead(response.statusCode, response.headers); response.pipe(res); });
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: 'Local API is unavailable.' }));
    });
    req.pipe(upstream);
    return;
  }
  if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405).end(); return; }
  const alias = aliases[url.pathname];
  if (alias) { res.writeHead(302, { Location: alias + url.search }).end(); return; }
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); }
  catch { res.writeHead(400).end(); return; }
  if (pathname === '/') pathname = '/index.html';
  const file = path.resolve(root, '.' + pathname);
  const relative = path.relative(root, file);
  const type = types[path.extname(file).toLowerCase()];
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !type ||
      relative.split(/[\\/]/).some(part => part.startsWith('.'))) {
    res.writeHead(404).end(); return;
  }
  fs.stat(file, (error, stat) => {
    if (error || !stat.isFile()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size, 'Cache-Control': 'no-cache' });
    if (req.method === 'HEAD') res.end();
    else fs.createReadStream(file).pipe(res);
  });
}).listen(port, '127.0.0.1', () => console.log(`ZynClick original UI listening at http://localhost:${port}`));
