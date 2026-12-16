import { expect, test } from '@playwright/test';

for (const { path, region, file } of [
  { path: '/papers/16/', region: 'Share this paper', file: 'federalist-16.pdf' },
  { path: '/antifederalist/brutus-1/', region: 'Keep this essay', file: 'brutus-1.pdf' }
]) {
  test(`${path} downloads its newspaper sheet as ${file}`, async ({ page }) => {
    await page.goto(path);
    const link = page.getByRole('complementary', { name: region }).getByRole('link', { name: 'Download PDF' });
    await expect(link).toBeVisible();

    const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
    expect(download.suggestedFilename()).toBe(file);
    const stream = await download.createReadStream();
    const head = await new Promise<string>((resolve) =>
      stream.once('data', (chunk) => resolve(chunk.subarray(0, 5).toString('latin1')))
    );
    expect(head).toBe('%PDF-');
  });
}
