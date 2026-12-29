import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { publicHomeCss } from './prepare-shared.mjs';
import { policyHomeCss } from './prepare-policy.mjs';

export async function compileDesignSystem(source, homeCss) {
  const read = name => readFile(path.join(source, name), 'utf8');
  const layers = [
    ['Base', await read('styles.css')],
    ['Home', homeCss],
    ['Public pages', publicHomeCss(homeCss).replaceAll('body.landing-page', 'body.landing-page:not([data-page="home"]):not([data-page="policy"])')],
    ['Policy pages', policyHomeCss(homeCss)],
    ...await Promise.all(['policy.css','experience.css','workspace-theme.css','workspace-boot.css','presentation.css','ui-system.css'].map(async name => [name, await read(name)]))
  ];
  // The base contains the font import, which must remain first in the stylesheet.
  const css = layers.map(([name, content]) => '/* ' + name + ' */\n' + content).join('\n');
  const version = createHash('sha256').update(css).digest('hex').slice(0, 12);
  return { css, version };
}

export function consolidateStyles(html, version) {
  const cleaned = html.replace(/<link\b[^>]*>/gi, tag => {
    const href = /\bhref=["']([^"']+)["']/i.exec(tag)?.[1];
    const rel = /\brel=["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
    if (!href || /^(?:https?:|\/\/|data:)/i.test(href)) return tag;
    if ((rel === 'stylesheet' || rel === 'preload') && /\.css(?:[?#]|$)/i.test(href)) return '';
    return tag;
  });
  return cleaned.replace(/<\/head>/i, '<link rel="stylesheet" href="/app.css?v=' + version + '">\n</head>');
}

export async function consolidateWorkflowPages(directory, version) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) await consolidateWorkflowPages(file, version);
    else if (entry.isFile() && entry.name.endsWith('.html')) {
      await writeFile(file, consolidateStyles(await readFile(file, 'utf8'), version));
    }
  }
}
