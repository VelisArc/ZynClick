// Keep the original wordmark consistent across static pages and the app shell.
export function preparePresentationScript(script) {
  const start = script.indexOf('function workspaceBrandMarkup(){');
  const end = script.indexOf('function applyWorkspaceBrand(', start);
  if (start < 0 || end < 0) throw new Error('Workspace brand markup was not found.');
  return (script.slice(0, start) +
    "function workspaceBrandMarkup(){\n return '<span class=\"brand-text brand-wordmark\">ZynClick</span><span class=\"brand-context\">Network</span>';\n}\n" +
    script.slice(end)).replace(/^const BRAND_MARK_ASSET=.*;\s*$/m, '');
}

export function preparePresentationHtml(html) {
  if (/<body\b[^>]*data-page="login"/i.test(html)) {
    html = html.replace(/<header\b[\s\S]*?<\/header>/i, '<header class="auth-header"><a href="/" class="auth-wordmark" aria-label="ZynClick home">ZynClick</a></header>')
      .replace(/<div\b[^>]*id="scrollProgress"[^>]*><\/div>/i, '')
      .replace(/<div\b[^>]*id="homeNavScrim"[^>]*><\/div>/i, '')
      .replace(/<footer\b[\s\S]*?<\/footer>/gi, '');
  }
  return html
    .replace(/<span\b[^>]*class="[^"]*\bbrand-mark\b[^"]*"[^>]*>\s*<img\b[^>]*zynclick-mark\.(?:png|svg)[^>]*>\s*<\/span>/gi, '')
    .replace(/<img\b[^>]*zynclick-mark\.(?:png|svg)[^>]*>/gi, '')
    .replace(/(<div class="workspace-boot-brand">)\s*<strong>ZynClick Network<\/strong>/gi, '$1<strong>ZynClick</strong>')
    .replace(/<div class="workspace-boot-progress" aria-hidden="true"><\/div>/gi,
      '<div class="workspace-boot-progress" aria-hidden="true"><svg viewBox="0 0 48 48" fill="none" focusable="false"><circle class="boot-orbit-outer" cx="24" cy="24" r="19"/><circle class="boot-orbit-inner" cx="24" cy="24" r="12"/></svg></div>')
    .replace(/\/?zynclick-mark\.png(?:\?[^"'\s<>]*)?/gi, '/assets/brand/wordmark.png')
    .replace(/\/?zynclick-mark\.svg(?:\?[^"'\s<>]*)?/gi, '/assets/brand/wordmark.svg')
    .replace(/<\/head>/i, '<link rel="stylesheet" href="/presentation.css">\n</head>');
}
