import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';

import { expect, test, type Page } from '@playwright/test';

/* Browser print sets the essay as one wide column, so justif's screen lines
   must not survive into it: the print stylesheet hands every paragraph back
   to native justification. These tests print the real page to PDF and read
   it back with poppler's pdftotext, the way a reader would see the sheet. */

const hasPdftotext = (() => {
  try {
    execFileSync('pdftotext', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const MARGIN_PT = 0.4 * 72;

interface Word {
  text: string;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

interface Line {
  page: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  words: Word[];
}

/* Chrome can ligate "ff" across two of justif's spans and then credit the
   glyph to one "f" in the PDF's text layer ("aford"); the print is right. */
const normalize = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/ff/g, 'f')
    .replace(/[­​⁠]/g, '')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"');

/** Dashes join words without spaces, so a line may legitimately break at
 * either side of one; splitting on them keeps those breaks comparable. */
const tokenize = (text: string) => normalize(text).split(/[\s–—]+/).filter(Boolean);

const unescapeXml = (text: string) =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

function readPdf(path: string): { pageWidth: number; lines: Line[] } {
  const xml = execFileSync('pdftotext', ['-bbox-layout', path, '-'], { encoding: 'utf8' });
  const box = (attrs: string) => {
    const [xMin, yMin, xMax, yMax] = ['xMin', 'yMin', 'xMax', 'yMax'].map((key) =>
      Number(new RegExp(`${key}="([\\d.]+)"`).exec(attrs)?.[1])
    );
    return { xMin, yMin, xMax, yMax };
  };
  let pageWidth = 0;
  const lines: Line[] = [];
  [...xml.matchAll(/<page width="([\d.]+)"[^>]*>([\s\S]*?)<\/page>/g)].forEach(([, width, body], page) => {
    pageWidth = Number(width);
    for (const [, attrs, inner] of body.matchAll(/<line ([^>]*)>([\s\S]*?)<\/line>/g)) {
      const words = [...inner.matchAll(/<word ([^>]*)>([^<]*)<\/word>/g)].map(([, wordAttrs, text]) => ({
        text: unescapeXml(text),
        ...box(wordAttrs)
      }));
      lines.push({ page, ...box(attrs), words });
    }
  });
  return { pageWidth, lines };
}

async function printToPdf(page: Page, path: string): Promise<void> {
  const pdf = await page.pdf({
    format: 'Letter',
    margin: { top: '0.4in', right: '0.4in', bottom: '0.4in', left: '0.4in' }
  });
  await writeFile(path, pdf);
}

const pages = [
  '/papers/16/',
  '/papers/1/',
  '/papers/85/',
  '/antifederalist/brutus-1/',
  '/antifederalist/cato-4/'
];

const cases = [
  ...pages.flatMap((path) => [390, 1280].map((width) => ({ path, width, mode: 'gazette', rejustified: false }))),
  // A browser may run scripts in print mode, so justif re-sets the essay at
  // print width (its own inline hangs included) before the page is printed.
  { path: '/papers/16/', width: 390, mode: 'gazette', rejustified: true },
  { path: '/antifederalist/brutus-1/', width: 1280, mode: 'gazette', rejustified: true },
  { path: '/papers/16/', width: 1280, mode: 'reader', rejustified: false }
];

for (const { path, width, mode, rejustified } of cases) {
  const title = `${path} prints cleanly from a ${width}px ${mode} screen${rejustified ? ' after justif re-runs for print' : ''}`;
  test(title, async ({ page, browserName }, testInfo) => {
    test.skip(browserName !== 'chromium', 'page.pdf() is Chromium-only');
    test.skip(!hasPdftotext, 'needs poppler’s pdftotext (apt install poppler-utils / brew install poppler)');

    await page.addInitScript((readingMode) => {
      localStorage.setItem('publius:reading-mode', readingMode);
    }, mode);
    await page.setViewportSize({ width, height: 900 });
    await page.goto(path);
    await page.evaluate(() => document.fonts.ready);
    if (mode === 'gazette') {
      // Print must undo the screen's justif lines, so they have to be there first.
      await expect(page.locator('.essay-body p[data-justif] .justif-seg').first()).toBeAttached();
    } else {
      await expect(page.locator('html')).toHaveAttribute('data-reading-mode', 'reader');
    }
    await page.waitForTimeout(500);
    if (rejustified) {
      const firstLine = () => page.locator('.essay-body p[data-justif] .justif-seg').first().textContent();
      const screenLine = await firstLine();
      await page.emulateMedia({ media: 'print' });
      await expect.poll(firstLine).not.toBe(screenLine);
      await page.waitForTimeout(500);
    }

    // textContent never includes justif's generated hyphens or breaks.
    const paragraphs = (
      await page.$$eval('.essay-body > p:not(.essay-signature)', (ps) => ps.map((p) => p.textContent ?? ''))
    ).map(tokenize);
    const source = paragraphs.flat();
    const known = new Set(source);

    const file = testInfo.outputPath('print.pdf');
    await printToPdf(page, file);
    const { pageWidth, lines } = readPdf(file);

    // The drop cap prints as one word some four lines tall (titles reach two).
    const heights = lines.flatMap((line) => line.words.map((word) => word.yMax - word.yMin)).sort((a, b) => a - b);
    const typical = heights[Math.floor(heights.length / 2)];
    const isCap = (word: Word) => word.yMax - word.yMin > typical * 3;
    const caps = lines.flatMap((line) => line.words.filter(isCap).map((word) => ({ word, page: line.page })));

    // A word split at a line end prints as "con-" / "tinue"; rejoin it.
    const stream: { text: string; line: number; endLine: number }[] = [];
    lines.forEach((line, index) => {
      const tokens = line.words.filter((word) => !isCap(word)).flatMap((word) => tokenize(word.text));
      tokens.forEach((text, position) => {
        const previous = stream.at(-1);
        if (position === 0 && previous && previous.line < index && previous.text.endsWith('-') && !known.has(previous.text)) {
          const joined = [previous.text.slice(0, -1) + text, previous.text + text].find((word) => known.has(word));
          if (joined) {
            previous.text = joined;
            previous.endLine = index;
            return;
          }
        }
        stream.push({ text, line: index, endLine: index });
      });
    });

    const find = (sequence: string[]) =>
      stream.findIndex((_, i) => sequence.every((token, k) => stream[i + k]?.text === token));
    // The opening word is half drop cap, so the essay is found from its second word.
    const opening = source.slice(1, 7);
    const closing = source.slice(-6);
    const start = find(opening);
    const end = find(closing) + closing.length;
    expect(start, `printed text should contain the opening “${opening.join(' ')}”`).toBeGreaterThanOrEqual(0);
    expect(end, `printed text should contain the closing “${closing.join(' ')}”`).toBeGreaterThan(start);
    const printed = stream.slice(start, end);

    // No glued words ("leagues,as") and no stray hyphens ("con-tinue") mid-line.
    expect(printed.filter(({ text }) => !known.has(text)).map(({ text }) => text)).toEqual([]);
    // Nothing lost or clipped: every source word after the drop cap prints once.
    expect(printed.map(({ text }) => text)).toEqual(source.slice(1));

    // Nothing crosses the printable area at either edge.
    for (const line of lines) {
      expect(line.xMin, `“${line.words.map((w) => w.text).join(' ')}”`).toBeGreaterThanOrEqual(MARGIN_PT - 1.5);
      expect(line.xMax, `“${line.words.map((w) => w.text).join(' ')}”`).toBeLessThanOrEqual(pageWidth - MARGIN_PT + 1.5);
    }

    // Reader mode keeps its ragged right in print, as on screen.
    if (mode === 'gazette') {
      const essayLines = [...new Set(printed.map(({ line }) => line))].map((index) => lines[index]);
      const rightEdge = Math.max(...essayLines.map((line) => line.xMax));
      // One column fills the printed measure.
      expect(rightEdge).toBeGreaterThan(pageWidth - MARGIN_PT - 4);

      // Justified: every line but a paragraph's last reaches the right margin.
      const paragraphEnds = new Set<number>();
      let offset = -2; // printed[0] is the source’s second word
      for (const paragraph of paragraphs) {
        offset += paragraph.length;
        paragraphEnds.add(printed[offset].endLine);
      }
      const short = [...new Set(printed.flatMap(({ line, endLine }) => [line, endLine]))]
        .filter((index) => !paragraphEnds.has(index) && lines[index].xMax < rightEdge - 1.5)
        .map((index) => lines[index].words.map((word) => word.text).join(' '));
      expect(short).toEqual([]);
    }

    // The drop cap is intact: one large initial with the opening lines set beside it.
    expect(caps.map(({ word }) => word.text)).toEqual([source[0][0]]);
    const [{ word: cap, page: capPage }] = caps;
    const beside = lines.filter(
      (line) =>
        line.page === capPage &&
        !line.words.some(isCap) &&
        (line.yMin + line.yMax) / 2 > cap.yMin &&
        (line.yMin + line.yMax) / 2 < cap.yMax
    );
    expect(beside.length).toBeGreaterThanOrEqual(2);
    for (const line of beside) expect(line.xMin).toBeGreaterThan(cap.xMax);
  });
}
