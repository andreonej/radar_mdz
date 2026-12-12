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

test('conserva el zoom al cambiar de frame', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.cell-row').first()).toBeVisible({ timeout: 30_000 });
  const map = page.locator('.radar-map');
  const zoomBefore = Number(await map.getAttribute('data-map-zoom'));
  await page.locator('.leaflet-control-zoom-in').click();
  await expect.poll(async () => Number(await map.getAttribute('data-map-zoom'))).toBe(zoomBefore + 1);
  const frameSlider = page.getByRole('slider', { name: 'Seleccionar imagen de radar' });
  await frameSlider.focus();
  await frameSlider.press('Home');
  await expect(map).toHaveAttribute('data-map-zoom', String(zoomBefore + 1));
});

test('con el permiso ya concedido se ubica sola al abrir y muestra la ubicación en el panel', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: -34.1, longitude: -68.8, accuracy: 35 });
  await page.goto('/');
  await expect(page.locator('.location-details')).toContainText('GPS');
  await expect(page.locator('.location-details')).toContainText('±35 m');
  await expect(page.locator('.situation')).not.toContainText('Activa tu ubicación');
});

test('sin recordar la ubicación no consulta la geolocalización hasta que el usuario lo pide', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: -34.1, longitude: -68.8, accuracy: 35 });
  await page.addInitScript(() => { localStorage.setItem('mendoza-radar:remember-location:v1', '0'); });
  await page.goto('/');
  await expect(page.locator('.location-details')).toHaveCount(0);
  await page.getByRole('button', { name: /Ubicarme/ }).click();
  await expect(page.locator('.location-details')).toContainText('GPS');
});

test('recuerda el punto elegido en el mapa al recargar y permite quitarlo', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Marcar en mapa' }).click();
  await page.locator('.radar-map').click({ position: { x: 30, y: 30 } });
  await expect(page.locator('.location-details')).toContainText('Punto manual');
  await page.reload();
  await expect(page.locator('.location-details')).toContainText('Punto manual');
  await page.getByRole('button', { name: 'Quitar ubicación' }).click();
  await page.reload();
  await expect(page.locator('.location-details')).toHaveCount(0);
});

test('permite fijar la ubicación manualmente desde el mapa', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Marcar en mapa' }).click();
  await expect(page.locator('.pick-hint')).toBeVisible();
  await page.locator('.radar-map').click({ position: { x: 30, y: 30 } });
  await expect(page.locator('.location-details')).toContainText('Punto manual');
});

test('anima el historial y pausa automáticamente las alertas de audio del tiempo real', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.cell-row').first()).toBeVisible({ timeout: 30_000 });
  const frameSlider = page.getByRole('slider', { name: 'Seleccionar imagen de radar' });
  const latest = await frameSlider.inputValue();
  await page.getByRole('button', { name: /Reproducir/ }).click();
  await expect(page.locator('.timeline-label')).toContainText('REPRODUCIENDO HISTORIAL');
  await expect(page.getByText('Estás viendo historial. Las alertas sonoras están pausadas.')).toBeVisible();
  await expect.poll(async () => Number(await frameSlider.inputValue())).not.toBe(Number(latest));
  await page.getByRole('button', { name: /Pausar/ }).click();
  await expect(page.locator('.timeline-label')).toContainText('HISTÓRICO');
});
