export const policyFiles = [
  'terms-of-service.html', 'privacy-policy.html', 'cookie-policy.html',
  'publisher-policy.html', 'advertiser-policy.html', 'anti-fraud-policy.html',
  'payment-policy.html', 'policy-center.html'
];

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function plain(value) {
  return value.replace(/<[^>]*>/g, ' ').replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, key) => {
    if (key[0] !== '#') return entities[key.toLowerCase()] ?? all;
    const n = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
  }).replace(/\s+/g, ' ').trim();
}
function escape(value) {
  return String(value).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
}
function mainRange(html) {
  const start = html.search(/<main\b[^>]*>/i);
  const end = html.search(/<\/main>/i);
  return start >= 0 && end > start ? [start, end] : [0, 0];
}

export function annotatePolicyHeadings(html) {
  const [start, end] = mainRange(html);
  const directory = /<section\b[^>]*\bid="policy-library"[^>]*>[\s\S]*?<\/section>/i.exec(html);
  const used = new Set([...html.matchAll(/\bid="([^"]+)"/gi)].map(m => m[1]));
  const sections = [];
  const result = html.replace(/<h([2-4])\b([^>]*)>([\s\S]*?)<\/h\1>/gi, (all, level, attrs, inner, offset) => {
    if (offset < start || offset >= end || (directory && offset >= directory.index && offset < directory.index + directory[0].length)) return all;
    const title = plain(inner);
    if (!title) return all;
    let id = /\bid="([^"]+)"/i.exec(attrs)?.[1];
    if (!id) {
      const slug = title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'section';
      const base = `policy-section-${slug}`;
      id = base;
      for (let i = 2; used.has(id); i++) id = `${base}-${i}`;
      used.add(id);
      attrs += ` id="${id}"`;
    }
    sections.push({ id, title, level: Number(level) });
    return `<h${level}${attrs}>${inner}</h${level}>`;
  });
  return { html: result, sections };
}

export function policyInstructions(html) {
  const [start, end] = mainRange(html);
  const main = html.slice(start, end).replace(/<section\b[^>]*\bid="policy-library"[^>]*>[\s\S]*?<\/section>/gi, '');
  const groups = [];
  let group = null;
  for (const match of main.matchAll(/<h([23])\b[^>]*>([\s\S]*?)<\/h\1>|<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
    if (match[1]) {
      group = { title: plain(match[2]), items: [] };
      groups.push(group);
    } else if (group && !/<a\b/i.test(match[3])) {
      const item = plain(match[3]);
      if (item) group.items.push(item);
    }
  }
  return groups.filter(g => g.items.length);
}

export function prepareHomePolicyDirectory(html, pages) {
  const cards = pages.map(({ file, title, sections }) => {
    const links = sections.map(s => `<li><a href="${escape(file)}#${escape(s.id)}">${escape(s.title)}</a></li>`).join('');
    return `<article class="resource-card policy-directory-card"><h3><a href="${escape(file)}">${escape(title)}</a></h3>${links ? `<details><summary>Browse sections (${sections.length})</summary><ul>${links}</ul></details>` : ''}</article>`;
  }).join('');
  const groups = pages.filter(p => p.instructions?.length).map(p =>
    `<section><h3><a href="${escape(p.file)}">${escape(p.title)}</a></h3>${p.instructions.map(g =>
      `<div><h4>${escape(g.title)}</h4><ul>${g.items.map(i => `<li>${escape(i)}</li>`).join('')}</ul></div>`).join('')}</section>`
  ).join('');
  const section = `<section class="landing-section policy-directory" id="policy-library"><div class="container"><div class="section-head"><p class="eyebrow">Policy Library</p><h2>Policies and standards</h2><p class="section-lead">Browse policy documents, sections and operating instructions.</p></div><div class="lp-grid resource-grid">${cards}</div>${groups ? `<details class="policy-instructions"><summary>Operational policy instructions</summary><div>${groups}</div></details>` : ''}</div></section>`;
  return html.replace(/<section\b[^>]*\bid="policy-library"[^>]*>[\s\S]*?<\/section>/i, section);
}

export function cleanWorkspaceDashboard(html, file) {
  if (!['publisher-dashboard.html', 'admin-dashboard.html'].includes(file)) return html;
  return html.replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, link => {
    const label = plain(link).toLowerCase();
    if (['open setup playbooks', 'open fix assistant', 'review compliance', 'open workflow playbooks', 'open error resolution center', 'open tickets'].includes(label)) return '';
    return link;
  });
}
