import { test, expect } from '@playwright/test';
import { open } from './helpers.js';

/** Runs `check` with the strobes acknowledged, as after the first evening: until then a notice takes a row of Perform. */
async function acknowledged(request, check) {
  const { settings } = await (await request.get('/api/settings')).json();
  const before = !!settings.safety.photosensitivityAcknowledged;
  await request.post('/api/safety/acknowledge', { data: {} });
  try { await check(); } finally {
    await request.put('/api/settings', { data: { safety: { photosensitivityAcknowledged: before } } });
  }
}

test('portrait pads precede strobe, meters and colour libraries', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await open(page, 'perform');
  const pads = await page.locator('.perform-pads').boundingBox();
  for (const selector of ['.strobe-pad', '.perform-faders', '.perform-audio', '.palette-strip']) {
    expect((await page.locator(selector).boundingBox()).y).toBeGreaterThan(pads.y);
  }
});

for (const [width, height] of [[1280, 850], [1180, 820]]) {
  test(`what a show is run from fits one ${width}×${height} screen`, async ({ page, request }) => acknowledged(request, async () => {
    await page.setViewportSize({ width, height });
    await open(page, 'perform');
    // Read first, then played: armed, now and next, sync, the pads, and a row of palettes.
    for (const selector of ['.perform-arm', '.perform-now', '.perform-sync', '.perform-transport', '.strobe-pad',
      '.perform-utility', '.perform-pads', '.perform-faders', '.override-pad >> nth=1']) {
      const box = await page.locator(selector).boundingBox();
      expect(box.y + box.height, selector).toBeLessThanOrEqual(height);
      expect(box.x + box.width, selector).toBeLessThanOrEqual(width);
    }
  }));
}

test('a voice starting moves neither the pads nor the palettes', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await open(page, 'perform');
  const where = async () => [(await page.locator('.perform-pads').boundingBox()).y, (await page.locator('.palette-strip').boundingBox()).y];
  const before = await where();
  await request.post('/api/voices', { data: { preset: 'hd.auroraDrift', mode: 'latched' } });
  try {
    await expect(page.locator('.playing-voice').first()).toBeVisible();
    expect(await where()).toEqual(before);
  } finally { await request.delete('/api/voices'); }
});

test('a phone reads now and next below the pads', async ({ page, request }) => acknowledged(request, async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, 'perform');
  const pads = await page.locator('.perform-pads').boundingBox();
  expect(pads.y).toBeLessThan(844 / 2 + 60);
  expect((await page.locator('.perform-now').boundingBox()).y).toBeGreaterThan(pads.y);
}));

test('landscape blackout and tap fit on the first screen', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await open(page, 'perform');
  const utility = await page.locator('.perform-utility').boundingBox();
  expect(utility.y + utility.height).toBeLessThanOrEqual(768);
});

test('short landscape keeps blackout and tap in reach', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 400 });
  await open(page, 'perform');
  const utility = await page.locator('.perform-utility').boundingBox();
  expect(utility.y).toBeGreaterThanOrEqual(0);
  expect(utility.y + utility.height).toBeLessThanOrEqual(400);
});

test('catalogue tools leave the first favourite reachable', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await open(page, 'effects');
  const star = page.locator('.effects-deck .effect-star').first();
  await star.click({ trial: true });
});

test('view navigation stays above the scrolled catalogue', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await open(page, 'effects');
  await page.evaluate(() => { document.body.scrollTop = 600; });
  await expect.poll(async () => (await page.locator('.mode-nav').boundingBox()).y).toBeGreaterThanOrEqual(0);
  const nav = await page.locator('.mode-nav').boundingBox();
  expect((await page.locator('.effects-tools').boundingBox()).y).toBeGreaterThanOrEqual(nav.y + nav.height - 1);
});

test('phone controls leave the Matrix colours on the first screen', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 800 });
  await open(page, 'matrix');
  const cell = await page.locator('.matrix-cell').first().boundingBox();
  expect(cell.y + cell.height).toBeLessThan(800);
  await expect(page.locator('.command-bar')).toHaveCount(0);
});

test('phone transport stays within the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 800 });
  await open(page, 'perform');
  const transport = await page.locator('.perform-transport').boundingBox();
  expect(transport.x + transport.width).toBeLessThanOrEqual(400);
});


test('catalogue controls scroll clear of sticky tools', async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 820 });
  await open(page, 'effects');
  const group = page.locator('.effects-group summary').first();
  await group.evaluate((element) => element.scrollIntoView({ block: 'start' }));
  const tools = await page.locator('.effects-tools').boundingBox();
  const target = await group.boundingBox();
  expect(target.y).toBeGreaterThanOrEqual(tools.y + tools.height);
  await group.click();
  await expect(page.locator('.effects-group').first()).toHaveAttribute('open', '');
});
