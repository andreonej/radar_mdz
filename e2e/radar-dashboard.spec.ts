import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const fixturePath = fileURLToPath(new URL('../src/tests/fixtures/radar/20261208_235200_dbz.png', import.meta.url));
const fixture = await readFile(fixturePath);

test.beforeEach(async ({ page }) => {
  await page.route('**/tile.openstreetmap.org/**', (route) => route.abort());
  await page.route('**/api/radar/**/*.png', (route) => route.fulfill({
    status: 200,
    contentType: 'image/png',
    headers: { 'Last-Modified': 'Tue, 08 Dec 2026 23:52:07 GMT' },
    body: fixture,
  }));
});

test('ingesta un fixture real y muestra el pipeline de celdas y proyección', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Reflectividad dBZ' })).toBeVisible();
  await expect(page.locator('.radar-map')).toBeVisible();
  await expect(page.locator('.status-pill')).toContainText('En vivo', { timeout: 30_000 });
  await expect(page.locator('.cell-row').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.projection-row')).toBeVisible();
  await expect(page.locator('.projection-row')).toContainText('+15 min');
  await expect(page.locator('.projection-row')).toContainText('+45 min');

  const dimensions = await page.locator('.radar-map').evaluate((el) => ({
    width: el.getBoundingClientRect().width,
    height: el.getBoundingClientRect().height,
  }));
  expect(dimensions.width).toBeGreaterThan(500);
  expect(dimensions.height).toBeGreaterThan(350);
});

test('el dashboard se adapta a una pantalla mobile sin desbordar horizontalmente', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Reflectividad dBZ' })).toBeVisible();
  await expect(page.locator('.radar-map')).toBeVisible();
  const sizes = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, page: document.documentElement.scrollWidth }));
  expect(sizes.page).toBeLessThanOrEqual(sizes.viewport);
});
