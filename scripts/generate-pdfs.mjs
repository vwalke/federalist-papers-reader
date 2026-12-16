/**
 * Renders a downloadable three-column newspaper PDF for every essay on the
 * site, into public/pdf/: federalist-<n>.pdf and <series>-<n>.pdf.
 *
 * The essay text comes from the built site (dist/), so the sheet carries
 * exactly what the essay page does — the period spellings, the signature,
 * the printed notes. Build first, or run `pnpm generate:pdfs`, which does.
 *
 * Each essay is set in scripts/pdf/newspaper.css, justified by justif at
 * the printed column width, and printed by headless Chrome. Chrome comes
 * from CHROME_PATH, then /usr/bin/google-chrome, then Playwright's own.
 *
 *   node scripts/generate-pdfs.mjs                     all essays
 *   node scripts/generate-pdfs.mjs federalist-16 brutus-1   just these
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';
import { JSDOM } from 'jsdom';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(root, 'dist');
const outDir = join(root, 'public', 'pdf');
const assetDir = join(root, 'scripts', 'pdf');

const MASTHEADS = {
  'independent-journal': join(root, 'public', 'masthead-independent-journal.svg'),
  'new-york-journal': join(root, 'public', 'masthead-new-york-journal.svg')
};

/* Static routes the sheet loads: its stylesheet, justif, and the Fell
   fonts, each straight from the package that ships it. */
const STATIC_ROUTES = [
  ['/sheet/', assetDir],
  ['/justif/', join(root, 'node_modules', 'justif', 'dist')],
  ['/fonts/', join(root, 'node_modules', '@fontsource')]
];

const MIME = {
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.woff2': 'font/woff2',
  '.html': 'text/html; charset=utf-8'
};

/* A final page holding less than a quarter of its three columns reads as
   nearly blank (balanced, each column would be a short stub). The estimate
   runs a few points optimistic against Chrome's pagination, hence 0.28. */
const MIN_LAST_PAGE_FILL = 0.28;

/* The house setting, and how far a sheet may be reset from it to avoid a
   nearly blank last page: leading by up to a pixel either way, the space
   between paragraphs from none to eight pixels. Candidates are tried
   nearest the house setting first; the type size and measure stay. */
const HOUSE = { size: 12.6, paragraphGap: 3, leading: 16.4 };

function nearestFirst(settings) {
  const distance = (s) =>
    Math.abs(s.size - HOUSE.size) / 0.1 +
    Math.abs(s.leading - HOUSE.leading) / 0.2 +
    Math.abs(s.paragraphGap - HOUSE.paragraphGap) / 1.5;
  return settings.sort((x, y) => distance(x) - distance(y));
}

const SETTINGS = (() => {
  const settings = [];
  for (let leading = 15.4; leading <= 17.41; leading += 0.2) {
    for (const paragraphGap of [0, 1, 2, 3, 4, 5, 6, 8]) {
      settings.push({ size: HOUSE.size, paragraphGap, leading: Math.round(leading * 10) / 10 });
    }
  }
  return nearestFirst(settings);
})();

/* The last resort, for an essay that spills a few lines past a page no
   leading can pull back (No. 50): type up to about six per cent smaller
   on proportionally closer leading, accepted only if it brings the essay
   onto whole pages. Still the same face; never below 8.9pt. */
const SMALLER_SETTINGS = (() => {
  const settings = [];
  for (const size of [12.4, 12.2, 12, 11.8]) {
    for (const ratio of [1.3, 1.28, 1.26]) {
      for (const paragraphGap of [0, 1, 2, 3]) {
        settings.push({ size, paragraphGap, leading: Math.round(size * ratio * 10) / 10 });
      }
    }
  }
  return nearestFirst(settings);
})();

function escapeHtml(text) {
  return text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

/** A CSS string literal for @page margin-box content. */
function cssString(text) {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function withPeriod(text) {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** Strips the site's attributes and wrappers down to the text the sheet
 * needs: period-spelling spans become their Gazette text. */
function cleanFragment(element) {
  for (const span of element.querySelectorAll('.period-spelling')) {
    span.replaceWith(span.ownerDocument.createTextNode(span.textContent));
  }
  for (const node of [element, ...element.querySelectorAll('*')]) {
    for (const attr of [...node.attributes]) {
      if (attr.name.startsWith('data-astro-cid')) node.removeAttribute(attr.name);
    }
  }
  return element;
}

/** Reads one built essay page into the parts the sheet is made of. */
async function readEssay(htmlPath, meta) {
  const { document } = new JSDOM(await readFile(htmlPath, 'utf8')).window;
  const heading = document.querySelector('.essay-heading');
  const body = document.querySelector('.essay-body');
  const dateline = document.querySelector('.gazette-masthead__dateline')?.textContent.trim();
  if (!heading || !body || !dateline) throw new Error(`${htmlPath}: essay markup not found`);

  cleanFragment(heading);
  cleanFragment(body);

  const title = heading.querySelector('.essay-heading__title').textContent.replace(/\s+/g, ' ').trim();
  const topic = heading.querySelector('.essay-heading__topic').textContent.trim();
  const recipient = heading.querySelector('.essay-heading__recipient').textContent.trim();

  // The drop cap is a real element rather than ::first-letter: Chrome
  // writes a broken text layer for a ligature right after a first-letter
  // float (Brutus II's "I flatter" copied as "I fatter").
  const opener = body.querySelector(':scope > p');
  const walker = document.createTreeWalker(opener, 4 /* NodeFilter.SHOW_TEXT */);
  let firstText = walker.nextNode();
  while (firstText && !firstText.data.trim()) firstText = walker.nextNode();
  const lead = firstText.data.trimStart();
  if (!/^\p{L}/u.test(lead)) throw new Error(`${htmlPath}: essay does not open on a letter`);
  const dropCap = document.createElement('span');
  dropCap.className = 'drop-cap';
  dropCap.textContent = lead[0];
  firstText.data = lead.slice(1);
  opener.insertBefore(dropCap, opener.firstChild);

  // Everything after the signature is the essay's printed notes.
  const children = [...body.children];
  const signatureIndex = children.findIndex((el) => el.classList.contains('essay-signature'));
  if (signatureIndex < 0) throw new Error(`${htmlPath}: no signature paragraph`);
  const text = children.slice(0, signatureIndex + 1).map((el) => el.outerHTML).join('\n');
  const notes = children.slice(signatureIndex + 1).map((el) => el.outerHTML).join('\n');

  return { ...meta, title, topic, recipient, dateline: withPeriod(dateline), text, notes };
}

async function listEssays() {
  const essays = [];
  const papersDir = join(distDir, 'papers');
  for (const entry of await readdir(papersDir)) {
    if (!/^\d+$/.test(entry)) continue;
    essays.push({
      id: `federalist-${entry}`,
      order: Number(entry),
      sheet: 'independent-journal',
      path: join(papersDir, entry, 'index.html')
    });
  }
  const antiDir = join(distDir, 'antifederalist');
  for (const entry of await readdir(antiDir)) {
    if (!/^[a-z]+-\d+$/.test(entry)) continue;
    essays.push({
      id: entry,
      order: 100 + essays.length,
      sheet: 'new-york-journal',
      path: join(antiDir, entry, 'index.html')
    });
  }
  return essays.sort((a, b) => a.order - b.order);
}

function sheetHtml(essay, masthead, setting) {
  // The running head on later pages: the essay's heading and its date.
  const runningTitle = essay.title
    .replace(/^THE FŒDERALIST\./, 'The Fœderalist.')
    .replace(/^(BRUTUS|CATO)\./, (series) => series[0] + series.slice(1).toLowerCase());
  const issueRule =
    essay.sheet === 'new-york-journal'
      ? '<span class="masthead__rule"></span>'
      : '<span class="masthead__double-rule"></span>';
  return `<!doctype html>
<html lang="en-US">
<head>
<meta charset="utf-8">
<title>${escapeHtml(`${runningTitle} ${essay.topic}`)} — Federalist Reader</title>
<link rel="stylesheet" href="/sheet/newspaper.css">
<style>
  :root { --body-size: ${setting.size}px; --paragraph-gap: ${setting.paragraphGap}px; --body-leading: ${setting.leading}px; }
  @page {
    @top-left { content: ${cssString(runningTitle)}; }
    @top-right { content: ${cssString(essay.dateline)}; }
  }
  /* Page one carries the masthead instead. */
  @page :first {
    @top-left { content: none; }
    @top-right { content: none; }
  }
</style>
<script type="module" src="/sheet/justify-sheet.js"></script>
</head>
<body>
<article class="sheet sheet--${essay.sheet}">
  <header class="masthead">
    <div class="masthead__art" role="img" aria-label="${essay.sheet === 'new-york-journal' ? 'The New-York Journal, and Weekly Register' : 'The Independent Journal: or, the General Advertiser'}">${masthead}</div>
    <div class="masthead__issue">
      ${issueRule}
      <p class="masthead__dateline">${escapeHtml(essay.dateline)}</p>
      <span class="masthead__double-rule"></span>
    </div>
  </header>
  <header class="essay-heading">
    <h1 class="essay-heading__title">${escapeHtml(essay.title)}</h1>
    <p class="essay-heading__topic">${escapeHtml(essay.topic)}</p>
    <p class="essay-heading__recipient">${escapeHtml(essay.recipient)}</p>
  </header>
  <div class="essay-body">
${essay.text}
${essay.notes ? `<div class="essay-notes">\n${essay.notes}\n</div>` : ''}
  </div>
</article>
</body>
</html>`;
}

const OUTLINE_SCALE = 100;

/**
 * Rewrites one absolute M/L/Q/Z outline in integer hundredths of a unit,
 * with its quadratics raised to cubics here rather than by Skia. Skia
 * prints every coordinate as a float32 (100.949997) and the nameplate
 * alone would weigh over 100 KB per PDF; integers keep it compact, and a
 * hundredth of a unit is far below anything a printer can resolve.
 */
function compactOutline(d) {
  const tokens = d.match(/[MLQZ]|-?\d*\.?\d+/g);
  const r = (n) => Math.round(n * OUTLINE_SCALE);
  const out = [];
  let x = 0;
  let y = 0;
  let i = 0;
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    const command = tokens[i++];
    if (command === 'M' || command === 'L') {
      const nx = num();
      const ny = num();
      if (command === 'L' && r(nx) === r(x) && r(ny) === r(y)) continue;
      out.push(`${command}${r(nx)} ${r(ny)}`);
      [x, y] = [nx, ny];
    } else if (command === 'Q') {
      const [qx, qy, nx, ny] = [num(), num(), num(), num()];
      const c1x = x + (2 / 3) * (qx - x);
      const c1y = y + (2 / 3) * (qy - y);
      const c2x = nx + (2 / 3) * (qx - nx);
      const c2y = ny + (2 / 3) * (qy - ny);
      out.push(`C${r(c1x)} ${r(c1y)} ${r(c2x)} ${r(c2y)} ${r(nx)} ${r(ny)}`);
      [x, y] = [nx, ny];
    } else if (command === 'Z') {
      out.push('Z');
    } else {
      return null;
    }
  }
  return out.join('');
}

/**
 * The site's nameplate art, inlined. The glyph outlines are compacted (see
 * compactOutline) and lose the art's 0.2-unit hairline stroke, which is
 * invisible at this size but would write every outline twice; the stroked
 * rules and ornaments of the subtitle line keep theirs.
 */
async function loadMasthead(path) {
  const svg = await readFile(path, 'utf8');
  return svg
    .replace(/<\?xml[^>]*>\s*/, '')
    .replace(/<svg /, '<svg aria-hidden="true" ')
    .replace(/<g([^>]*) stroke="[^"]*" stroke-width="0\.\d+"/g, '<g$1')
    .replace(/<path d="([^"]*)"/g, (whole, d) => {
      const compact = /^[MLQZ\d\s.-]+$/.test(d) ? compactOutline(d) : null;
      return compact ? `<path transform="scale(${1 / OUTLINE_SCALE})" d="${compact}"` : whole;
    });
}

function startServer(pages) {
  const server = createServer(async (req, res) => {
    const url = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (pages.has(url)) {
      res.writeHead(200, { 'content-type': MIME['.html'] });
      res.end(pages.get(url));
      return;
    }
    for (const [prefix, dir] of STATIC_ROUTES) {
      if (!url.startsWith(prefix)) continue;
      const file = normalize(join(dir, url.slice(prefix.length)));
      if (!file.startsWith(dir) || !existsSync(file)) break;
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
      res.end(await readFile(file));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  if (existsSync('/usr/bin/google-chrome')) return '/usr/bin/google-chrome';
  return undefined; // Playwright's bundled Chromium
}

async function layOut(browser, base, pages, essay, masthead, setting) {
  const path = `/essay/${essay.id}.html`;
  pages.set(path, sheetHtml(essay, masthead, setting));
  let page;
  // One retry: across a full run Chrome very occasionally stalls a load.
  for (let attempt = 1; ; attempt += 1) {
    page = await browser.newPage({ viewport: { width: 816, height: 1056 } });
    try {
      await page.goto(base + path, { waitUntil: 'load' });
      await page.waitForFunction(() => window.__sheet?.done === true, null, { timeout: 60_000 });
      break;
    } catch (error) {
      await page.close();
      if (attempt === 2) throw error;
    }
  }
  const layout = await page.evaluate(() => window.__sheet);
  if (layout.overflowing.length > 0) {
    await page.close();
    throw new Error(`${essay.id}: lines overrun their column: ${layout.overflowing.join(' | ')}`);
  }
  return { page, layout, setting };
}

/** Sets the essay at the nearest setting whose last page is decently
 * filled. If none manages it, slightly smaller type may take the whole
 * last page off; failing that the house setting stands, as a few points
 * of fill are not worth a visibly looser sheet. */
async function renderEssay(browser, base, pages, essay, masthead) {
  let best;
  let good = false;
  for (const setting of SETTINGS) {
    const candidate = await layOut(browser, base, pages, essay, masthead, setting);
    good = candidate.layout.pages === 1 || candidate.layout.lastPageFill >= MIN_LAST_PAGE_FILL;
    if (good || !best) {
      await best?.page.close();
      best = candidate;
    } else {
      await candidate.page.close();
    }
    if (good) break;
  }
  // Smaller type only to take a whole page off; otherwise the house stands.
  for (const setting of good ? [] : SMALLER_SETTINGS) {
    const candidate = await layOut(browser, base, pages, essay, masthead, setting);
    if (candidate.layout.pages < best.layout.pages && candidate.layout.lastPageFill >= 0.5) {
      await best.page.close();
      best = candidate;
      break;
    }
    await candidate.page.close();
  }
  const pdf = await best.page.pdf({ preferCSSPageSize: true, printBackground: true, tagged: true });
  await best.page.close();
  await writeFile(join(outDir, `${essay.id}.pdf`), pdf);
  return { ...best, pdf };
}

async function main() {
  if (!existsSync(join(distDir, 'papers'))) {
    throw new Error('dist/ has no built essays. Run `pnpm build` first (or `pnpm generate:pdfs`).');
  }
  const only = new Set(process.argv.slice(2));
  const essays = (await listEssays()).filter((e) => only.size === 0 || only.has(e.id));
  if (only.size > 0 && essays.length !== only.size) {
    throw new Error(`Unknown essay id in: ${[...only].join(', ')}`);
  }

  await mkdir(outDir, { recursive: true });
  const mastheads = {
    'independent-journal': await loadMasthead(MASTHEADS['independent-journal']),
    'new-york-journal': await loadMasthead(MASTHEADS['new-york-journal'])
  };
  const pages = new Map();
  const server = await startServer(pages);
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ executablePath: chromePath() });

  let total = 0;
  try {
    for (const meta of essays) {
      const essay = await readEssay(meta.path, meta);
      const { setting, layout, pdf } = await renderEssay(browser, base, pages, essay, mastheads[essay.sheet]);
      total += pdf.length;
      console.log(
        `${essay.id.padEnd(15)} ${String(layout.pages).padStart(2)} pp  last page ${Math.round(layout.lastPageFill * 100)
          .toString()
          .padStart(3)}%  size ${setting.size}px gap ${setting.paragraphGap}px leading ${setting.leading}px  ${(pdf.length / 1024).toFixed(0)} KB`
      );
    }
  } finally {
    await browser.close();
    server.close();
  }
  console.log(`${essays.length} PDFs, ${(total / 1024 / 1024).toFixed(2)} MB in public/pdf/`);
}

await main();
