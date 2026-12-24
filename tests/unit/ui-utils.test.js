// The tempo read-out and the badge beside it, as the browser shows them.

import test from 'node:test';
import assert from 'node:assert/strict';
// An ES module like the server, so it is imported as it is; it reads a
// fixture's channels through src/shared/placement.ts.
import * as utils from '../../public-src/utils.js';

test('a whole tempo reads whole, anything else to a tenth', () => {
  assert.equal(utils.formatBpm(128), '128');
  assert.equal(utils.formatBpm(123.7), '123.7');
  assert.equal(utils.formatBpm(123.74), '123.7');
  assert.equal(utils.formatBpm(127.96), '128', 'rounds to the tenth before deciding');
  assert.equal(utils.formatBpm(null), '—');
  assert.equal(utils.formatBpm(undefined), '—');
  assert.equal(utils.formatBpm('junk'), '—');
});

test('the clock badge names every source, and anything else as the free clock', () => {
  assert.deepEqual(['auto', 'cdj', 'track', 'tap'].map((id) => utils.clockSource(id).label), ['Auto', 'CDJ', 'Track', 'Tap']);
  assert.equal(utils.clockSource('track').locked, true);
  assert.equal(utils.clockSource('tap').locked, false);
  assert.equal(utils.clockSource(undefined).id, 'tap');
  assert.equal(utils.clockSource('toString').id, 'tap', 'not a prototype key');
});

// ── LED bars in the browser ─────────────────────────────────────────────────

const barState = (snapshot, extra = {}) => ({
  masterDimmer: 255,
  masterBlackout: false,
  profiles: {
    bar: {
      channelMap: { dimmer: 0 },
      cells: [
        { channelMap: { red: 1, green: 2, blue: 3 } },
        { channelMap: { red: 4, green: 5, blue: 6 } },
      ],
    },
    par: { channelMap: { dimmer: 0, red: 1, green: 2, blue: 3 } },
  },
  dmxSnapshot: { 0: snapshot },
  ...extra,
});

test('a bar\'s cells are read out of the snapshot through their own channels', () => {
  const state = barState([128, 255, 0, 0, 0, 0, 255]);
  const fix = { profileId: 'bar', address: 1, universe: 0 };
  const lights = utils.fixtureCellLights(fix, state);
  assert.deepEqual(lights.map((l) => [l.r, l.g, l.b]), [[128, 0, 0], [0, 0, 128]], 'through the bar\'s dimmer');
  assert.deepEqual(utils.fixtureStripColors(fix, state), ['rgb(128,0,0)', 'rgb(0,0,128)']);
  assert.equal(utils.fixtureOutputColor(fix, state), 'rgb(64,0,64)', 'its swatch is the mean');
  assert.equal(utils.fixtureStripColors({ profileId: 'par', address: 1, universe: 0 }, state), null, 'a par is one light');
});

test('a pinned or blacked-out bar shows the same on every cell', () => {
  const fix = {
    profileId: 'bar', address: 1, universe: 0,
    override: { enabled: true, r: 200, g: 0, b: 0, w: 0, a: 0, uv: 0, dim: 255, blackout: false },
  };
  assert.deepEqual(utils.fixtureStripColors(fix, barState([])), ['rgb(200,0,0)', 'rgb(200,0,0)']);
  assert.deepEqual(utils.fixtureStripColors(fix, barState([], { masterBlackout: true })), ['rgb(0,0,0)', 'rgb(0,0,0)']);
});

test('a panel\'s strip is a colour a column, and a long bar\'s is no more than 64', () => {
  const cell = (c) => ({ channelMap: { red: c } });
  const profiles = {
    panel: { channelMap: {}, cells: [0, 1, 2, 3].map(cell), grid: { columns: 2, rows: 2 } },
    snake: { channelMap: {}, cells: [0, 1, 2, 3].map((c) => ({ ...cell(c), at: { x: [0, 1, 1, 0][c], y: c >> 1 } })), grid: { columns: 2, rows: 2 } },
    strip: { channelMap: {}, cells: Array.from({ length: 200 }, (_, c) => cell(c)) },
  };
  const state = { masterDimmer: 255, masterBlackout: false, profiles, dmxSnapshot: { 0: [100, 0, 200, 40] } };
  const strip = (profileId) => utils.fixtureStripColors({ profileId, address: 1, universe: 0 }, state);
  assert.deepEqual(strip('panel'), ['rgb(150,0,0)', 'rgb(20,0,0)'], 'the mean of each column');
  assert.deepEqual(strip('snake'), ['rgb(70,0,0)', 'rgb(100,0,0)'], 'where its cells say they are, not in wiring order');
  assert.equal(strip('strip').length, 64);
});

test('a par reads exactly as it always did', () => {
  const state = barState([128, 200, 100, 50]);
  assert.equal(utils.fixtureOutputColor({ profileId: 'par', address: 1, universe: 0 }, state), 'rgb(100,50,25)');
});
