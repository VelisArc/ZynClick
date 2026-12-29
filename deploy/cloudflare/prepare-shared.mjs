const publicFiles = new Set(['features.html','how-it-works.html','pricing.html','trust-safety.html','contact.html','integrations.html']);
const authFiles = new Set(['login.html','signup.html']);

export function publicHomeCss(homeCss) {
  return homeCss.replaceAll('body[data-page="home"]', 'body.landing-page');
}

export function prepareSharedHtml(html, homeHtml, filename) {
  if (filename === 'index.html' || /<body\b[^>]*data-page="policy"/i.test(html)) return html;
  const isLanding = publicFiles.has(filename) || authFiles.has(filename);
  // The old authentication and premium styles conflict with the shared theme.
  html = html.replace(/<link\b[^>]*href=["'][^"']*(?:auth-policy-styles|zynclick-premium)\.css[^"']*["'][^>]*>/gi, '');
  if (isLanding) {
    const header = homeHtml.match(/<header\b[\s\S]*?<\/header>/i)?.[0];
    const footer = homeHtml.match(/<footer\b[\s\S]*?<\/footer>/i)?.[0];
    if (!header || !footer) throw new Error('Missing homepage navigation or footer');
    const sharedHeader = header.replace(/href="#([^"]+)"/g, 'href="index.html#$1"').replace(/ aria-current="page"/g, '');
    const sharedFooter = footer.replace(/href="#([^"]+)"/g, 'href="index.html#$1"');
    html = html.replace(/<body\b([^>]*?)>/i, (_, attrs) => `<body${attrs.replace(/\sclass="[^"]*"/i, '')} class="landing-page">`)
      .replace(/<header\b[\s\S]*?<\/header>/i, `<div id="scrollProgress" class="scroll-progress" aria-hidden="true"></div>\n${sharedHeader}\n<div class="home-nav-scrim" id="homeNavScrim" aria-hidden="true"></div>`)
      .replace(/<footer\b[\s\S]*?<\/footer>/gi, '');
    if (publicFiles.has(filename)) html = html.replace(/<main\b[^>]*>/i, '<main class="container public-content">');
    html = html.replace(/<\/main>/i, `</main>\n${sharedFooter}`);
  }
  const links = `${isLanding ? '<link rel="stylesheet" href="/public-home.css">\n' : ''}<link rel="stylesheet" href="/workspace-theme.css">\n`;
  return html.replace(/<\/head>/i, links + '</head>');
}
