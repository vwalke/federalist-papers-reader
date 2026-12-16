import { readFile, readdir, stat } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

const ANTIFEDERALIST = ['brutus-1', 'brutus-2', 'brutus-4', 'brutus-6', 'brutus-10', 'brutus-12', 'brutus-15', 'cato-4'];

const ESSAYS = [
  ...Array.from({ length: 85 }, (_, i) => ({ page: `papers/${i + 1}`, pdf: `federalist-${i + 1}` })),
  ...ANTIFEDERALIST.map((slug) => ({ page: `antifederalist/${slug}`, pdf: slug }))
];

async function readPage(path: string): Promise<string> {
  return readFile(new URL(`../dist/${path}/index.html`, import.meta.url), 'utf8');
}

describe('newspaper PDFs', () => {
  it('ships one committed sheet per essay and nothing else', async () => {
    const files = (await readdir(new URL('../public/pdf/', import.meta.url))).sort();
    expect(files).toEqual(ESSAYS.map((e) => `${e.pdf}.pdf`).sort());
  });

  it.each(ESSAYS)('$page offers its sheet as a download', async ({ page, pdf }) => {
    const html = await readPage(page);
    const link = html.match(/<a class="essay-share__action"[^>]*>\s*Download PDF\s*<\/a>/)?.[0];
    expect(link, 'Download PDF link').toBeDefined();
    expect(link).toContain(`href="/pdf/${pdf}.pdf"`);
    expect(link).toContain(`download="${pdf}.pdf"`);

    const file = new URL(`../public/pdf/${pdf}.pdf`, import.meta.url);
    const header = (await readFile(file)).subarray(0, 5).toString('latin1');
    expect(header).toBe('%PDF-');
    expect((await stat(file)).size).toBeLessThan(600 * 1024);
  });

  it('keeps the copy-link action on Federalist pages only', async () => {
    // The shared script names the selector on both pages; only the button counts.
    const copyButton = /<button[^>]*data-share-copy/;
    expect(await readPage('papers/16')).toMatch(copyButton);
    const brutus = await readPage('antifederalist/brutus-1');
    expect(brutus).not.toMatch(copyButton);
    expect(brutus).toContain('Keep this essay');
  });
});
