const protectedPages = new Set([
  'admin-dashboard','admin-users','admin-publishers','admin-campaigns','admin-websites',
  'admin-ad-units','admin-account-deletions','admin-support-tickets','publisher-dashboard',
  'websites','inventory','ad-units','reports','payments','settings','workflow-center',
  'workflow-detail','error-center','help-feedback'
]);

export function prepareWorkspaceHtml(html) {
  const page = html.match(/<body\b[^>]*data-page="([^"]+)"/i)?.[1];
  if (!protectedPages.has(page)) return html;
  return html
    .replace(/<\/head>/i, '<link rel="stylesheet" href="/workspace-boot.css">\n<script src="/workspace-boot.js"></script>\n</head>')
    .replace(/<body\b([^>]*?)>/i, (_, attrs) => `<body${attrs.replace(/\sclass="([^"]*)"/i, '')} class="workspace-pending">\n    <div id="workspaceBootStatus" role="status" aria-live="polite">\n      <div class="workspace-boot-card"><div class="workspace-boot-brand"><img src="/zynclick-mark.png" alt="" width="34" height="34"><strong>ZynClick Network</strong></div><h1>Opening workspace</h1><p data-boot-message>Verifying your session…</p><div class="workspace-boot-progress" aria-hidden="true"></div><div class="workspace-boot-actions"><a href="">Reload</a><a href="/login.html">Go to login</a></div><noscript>JavaScript is required to open your workspace. <a href="/login.html">Go to login</a></noscript></div>\n    </div>`);
}

export function versionAssets(html, versions) {
  return html.replace(/(\b(?:href|src)=["'])(\/?)([\w.-]+\.(?:css|js))(?:\?[^"']*)?(["'])/gi,
    (match, prefix, slash, name, quote) => versions[name] ? `${prefix}${slash}${name}?v=${versions[name]}${quote}` : match);
}
