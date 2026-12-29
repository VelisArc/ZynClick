// Pages cannot proxy an external domain with a 200 _redirects rule.
// Point first-party ad tags at the configured API and allow that origin in CSP.
export function allowApiInCsp(policy, apiBase) {
  const origin = new URL(apiBase).origin;
  return policy.replace(/\b(script-src|connect-src)\s+([^;"\r\n]+)/gi, (match, directive, sources) => {
    if (sources.trim().split(/\s+/).includes(origin)) return match;
    return `${directive} ${sources.trimEnd()} ${origin}`;
  });
}

export function prepareHtml(html, apiBase) {
  const base = apiBase.replace(/\/+$/, '');
  return html
    .replace(/<script\b[^>]*>/gi, tag => tag.replace(
      /(\s+src\s*=\s*["'])\/(ad|ads|delivery|ads-sdk)\.js(?=[?"'#])/i,
      (_, prefix, name) => `${prefix}${base}/${name}.js`
    ))
    .replace(/<meta\b[^>]*http-equiv=["']Content-Security-Policy["'][^>]*>/gi,
      tag => allowApiInCsp(tag, base));
}
