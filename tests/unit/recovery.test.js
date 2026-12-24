// After a crash mid-show the outputs are armed again by themselves
// (src/server/recovery.ts): when, and never otherwise. The last test crashes a
// real server under a real supervisor.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { shouldRearm, noteRecovery, recovery, MAX_CRASHES } from '../../src/server/recovery.ts';

const crash = (over = {}) => ({
  supervised: true, restarts: 1, recovering: true,
  lastExit: { code: 1, signal: null, reason: 'crashed with exit code 1', at: '2026-01-01T22:00:00.000Z', asked: false, inARow: 1, ...over },
});
const midShow = { wasArmed: true, lookBack: true };

test('armed again after a crash or a hang mid-show', () => {
  assert.equal(shouldRearm(crash(), midShow), true);
  assert.equal(shouldRearm(crash({ code: null, signal: 'SIGKILL', reason: 'stopped responding for 15 s', inARow: 2 }), midShow), true);
});

test('left disarmed in every other case', () => {
  const no = (supervised, show, why) => assert.equal(shouldRearm(supervised, show), false, why);
  no({ supervised: false, restarts: 0, recovering: false, lastExit: null }, midShow, 'a normal start');
  no(crash({ asked: true }), midShow, 'a restart somebody asked for');
  no(crash(), { ...midShow, wasArmed: false }, 'it was not armed');
  no(crash(), { ...midShow, lookBack: false }, 'the look, a blackout included, did not come back');
  no(crash({ inARow: MAX_CRASHES }), midShow, 'crashing over and over');
  no(crash({ inARow: undefined }), midShow, 'a supervisor that does not say how often');
});

test('the pages are told of a crash, not of a restart asked for', () => {
  noteRecovery(crash(), true);
  assert.deepEqual(recovery(), { at: '2026-01-01T22:00:00.000Z', reason: 'crashed with exit code 1', rearmed: true });
  noteRecovery(crash({ asked: true }), false);
  assert.equal(recovery(), null);
});

test('a server killed mid-show comes back armed, and in blackout if it was', { skip: process.platform === 'win32' && 'kills by signal' }, async (t) => {
  const port = await new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recovery-'));
  // Armed is only a flag here: no output is configured, so nothing is sent.
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
    server: { host: '127.0.0.1', port, token: '' }, artnet: { enabled: false }, sacn: { enabled: false },
    outputs: { armed: true }, sources: { prolink: false, smtc: false },
  }));
  const env = { ...process.env, LIGHTSHOW_CONFIG_DIR: dir, LIGHTSHOW_CACHE_DIR: path.join(dir, 'cache'), LIGHTSHOW_LOG_DIR: path.join(dir, 'logs') };
  delete env.LIGHTSHOW_SUPERVISOR;
  const supervisor = spawn(process.execPath, [path.join(import.meta.dirname, '..', '..', 'server.js')], { env, stdio: 'ignore' });
  const ended = new Promise((resolve) => supervisor.on('exit', resolve));
  t.after(async () => { supervisor.kill('SIGTERM'); await ended; fs.rmSync(dir, { recursive: true, force: true }); });

  const call = async (method, route) => (await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined })).json();
  const until = async (what, check) => {
    for (let i = 0; i < 200; i++) {
      try { const got = await call('GET', '/api/state'); if (check(got)) return got; } catch (_) { /* not up */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`never: ${what}`);
  };
  const first = await until('up', () => true);
  assert.equal(first.armed, false, 'a normal start is disarmed, whatever was stored');
  assert.equal(first.recovery, null);
  await call('POST', '/api/outputs/arm');
  await call('POST', '/api/blackout/on');
  // At once: the look is otherwise saved every two seconds.
  const { pid } = await call('GET', '/api/health');
  process.kill(pid, 'SIGKILL');
  const back = await until('back', (s) => s.recovery);
  assert.equal(back.recovery.rearmed, true);
  assert.equal(back.armed, true);
  assert.equal(back.masterBlackout, true, 'the blackout pressed just before it');
});
