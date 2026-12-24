// The stage preview: a panel's cells drawn on one canvas as the rig lights
// them, and fixtures placed by dragging and by the arrow keys. Puts the patch
// back as it was.

import { test, expect } from '@playwright/test';
import { open, reset, set, state, until } from './helpers.js';

const PANEL = {
  id: 'e2e-panel', name: 'E2E panel', manufacturer: 'Test', modeName: 'pixels', channelCount: 384, channelMap: {},
  cells: Array.from({ length: 128 }, (_, c) => ({ channelMap: { red: 3 * c, green: 3 * c + 1, blue: 3 * c + 2 } })),
  grid: { columns: 16, rows: 8 },
};

/** How many of the canvas's pixels are lit, and how many are drawn at all. */
const pixels = (page) => page.locator('.stage-panel .stage-cells').evaluate((canvas) => {
  const px = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  let lit = 0;
  let drawn = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] > 200) drawn++;
    if (px[i + 3] > 200 && Math.max(px[i], px[i + 1], px[i + 2]) > 60) lit++;
  }
  return { lit, drawn };
});

test.describe('the stage preview', () => {
  let added;

  test.beforeEach(async ({ request }) => {
    await reset(request);
    await set(request, { pattern: 'solid' });
    expect((await request.post('/api/profiles', { data: PANEL })).ok()).toBeTruthy();
    const add = await (await request.post('/api/fixtures', { data: { profileId: PANEL.id, count: 1, universe: 7, address: 1, label: 'Wall' } })).json();
    expect(add.ok, JSON.stringify(add)).toBeTruthy();
    [added] = add.fixtures;
  });

  test.afterEach(async ({ request }) => {
    await request.delete(`/api/fixtures/${added}`);
    await request.delete(`/api/profiles/${PANEL.id}`);
    await reset(request);
  });

  test('a panel is one canvas, lit by the feed and dark in a blackout', async ({ page, request }) => {
    await open(page, 'effects');
    await expect(page.locator('.stage-panel .stage-cells')).toHaveCount(1);
    await expect.poll(async () => (await pixels(page)).lit).toBeGreaterThan(500);
    await set(request, { masterBlackout: true });
    await expect.poll(async () => (await pixels(page)).lit).toBe(0);
    expect((await pixels(page)).drawn, 'dark cells are still drawn').toBeGreaterThan(500);
  });

  test('a panel is moved by the arrow keys and by dragging it', async ({ page, request }) => {
    await open(page, 'effects');
    await page.getByRole('button', { name: 'Position fixtures' }).click();
    const wall = page.locator('.stage-panel').getByRole('button', { name: /^Wall, a panel of 16 × 8 cells/ });
    const placed = async () => (await state(request)).fixtures.find((f) => f.id === added).position;
    await wall.focus();
    await page.keyboard.press('Shift+ArrowLeft');
    await until(request, (s) => s.fixtures.find((f) => f.id === added).position);
    const before = await placed();
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => Math.round((await placed()).x - before.x)).toBe(2);

    const surface = await page.locator('.stage-panel .stage-surface').boundingBox();
    const box = await wall.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(surface.x + surface.width * 0.25, surface.y + surface.height * 0.5, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => Math.abs((await placed()).y - 50)).toBeLessThan(3);
    expect((await placed()).x).toBeLessThan(30);
    await page.getByRole('button', { name: 'Done positioning' }).click();
  });
});
