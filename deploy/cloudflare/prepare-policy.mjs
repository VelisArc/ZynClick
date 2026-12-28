export const policyGroups = [
  { title: 'Legal & Privacy', links: [
    ['Terms of Service', 'terms-of-service.html'],
    ['Privacy Policy', 'privacy-policy.html'],
    ['Cookie Policy', 'cookie-policy.html'],
  ] },
  { title: 'Marketplace', links: [
    ['Publisher Policy', 'publisher-policy.html'],
    ['Advertiser Policy', 'advertiser-policy.html'],
  ] },
  { title: 'Trust & Safety', links: [
    ['Anti-Fraud Policy', 'anti-fraud-policy.html'],
  ] },
  { title: 'Payments', links: [
    ['Payment Policy', 'payment-policy.html'],
  ] },
];

export function policyDirectory() {
  const cards = policyGroups.map(({ title, links }) =>
    `<article class="resource-card policy-directory-card"><h3>${title.replace(/&/g, '&amp;')}</h3><ul>${links.map(([label, href]) =>
      `<li><a href="${href}">${label}</a></li>`).join('')}</ul></article>`
  ).join('\n          ');
  return `<section class="landing-section policy-directory" id="policy-library">
      <div class="container">
        <div class="section-head">
          <p class="eyebrow">Policy Library</p>
          <h2>Policies and standards</h2>
          <p class="section-lead">Browse the policies for using and operating the ZynClick Network.</p>
        </div>
        <div class="lp-grid resource-grid">${cards}</div>
        <p class="policy-directory-more"><a href="policy-center.html">View the full Policy Center</a></p>
      </div>
    </section>`;
}

export function policyHomeCss(homeCss) {
  return homeCss.replaceAll('body[data-page="home"]', 'body[data-page="policy"]');
}

export function preparePolicyHtml(html, homeHtml) {
  if (!/<body\b[^>]*data-page="policy"/i.test(html)) return html;
  const header = homeHtml.match(/<header\b[\s\S]*?<\/header>/i)?.[0];
  const homeFooter = homeHtml.match(/<footer\b[\s\S]*?<\/footer>/i)?.[0];
  const footer = homeFooter?.replace(/href="#([^"]+)"/g, 'href="index.html#$1"');
  if (!header || !footer || !/<main\b[^>]*>[\s\S]*?<\/main>/i.test(html)) {
    throw new Error('Policy pages require the homepage header/footer and a main element.');
  }
  const policyHeader = header
    .replace(/href="#([^"]+)"/g, 'href="index.html#$1"')
    .replace(/ aria-current="page"/g, '');
  return html
    .replace(/<link\b[^>]*href=["'][^"']*auth-policy-styles\.css[^"']*["'][^>]*>/gi, '')
    .replace(/<\/head>/i, '  <link rel="stylesheet" href="/policy-home.css">\n  <link rel="stylesheet" href="/policy.css">\n  <link rel="preconnect" href="https://fonts.googleapis.com">\n  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&amp;family=Manrope:wght@400;500;600;700;800&amp;family=Outfit:wght@500;600;700;800&amp;display=swap" rel="stylesheet">\n</head>')
    .replace(/<body\b[^>]*data-page="policy"[^>]*>/i, '<body data-page="policy" class="landing-page policy-page">')
    .replace(/<header\b[\s\S]*?<\/header>/i, `<div id="scrollProgress" class="scroll-progress" aria-hidden="true"></div>\n  ${policyHeader}\n  <div class="home-nav-scrim" id="homeNavScrim" aria-hidden="true"></div>`)
    .replace(/<footer\b[\s\S]*?<\/footer>/gi, '')
    .replace(/<main\b[^>]*>/i, '<main class="container policy-content">\n    <nav class="policy-breadcrumb" aria-label="Breadcrumb"><a href="index.html">Home</a><span aria-hidden="true"> / </span><a href="policy-center.html">Policy Center</a></nav>')
    .replace(/<section class="panel">/i, '<section class="panel policy-intro">')
    .replace(/<\/main>/i, `</main>\n  ${footer}`);
}
