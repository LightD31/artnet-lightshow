// Analysing on another machine over SSH (src/remote-analyzer.ts): the command,
// the audio that follows a request, and this machine taking over whenever the
// other cannot. No SSH here: what it would run is a stand-in.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import AnalyzerWorker from '../../src/analyzer-worker.ts';
import { settings } from '../../src/server/settings.ts';
import { remoteTarget, workerCommand, probeCommand } from '../../src/remote-analyzer.ts';

const HELPERS = path.join(import.meta.dirname, '..', 'helpers');

/** A worker with a remote machine set; `modes` is how each connection behaves, the last one repeating. */
function setUp(t, modes, { probe = 0, remoteRetryMs = 60_000 } = {}) {
  const before = { ...settings._values.analysis };
  Object.assign(settings._values.analysis, { remoteHost: 'studio', remoteDir: 'artnet-lightshow' });
  process.env.FAKE_MODE = 'ok';
  const started = [];
  let connections = 0;
  const far = { probe };
  const start = (command, args, options) => {
    if (command !== 'ssh') { started.push('here'); return spawn(command, args, options); }
    if (/^test /.test(args.at(-1))) { started.push('probe'); return spawn(process.execPath, ['-e', `process.exit(${far.probe})`], options); }
    started.push('there');
    const mode = modes[Math.min(connections++, modes.length - 1)];
    return spawn(process.execPath, [path.join(HELPERS, 'fake-remote-analyzer.mjs')], { ...options, env: { ...options.env, FAKE_REMOTE: mode } });
  };
  const worker = new AnalyzerWorker(process.execPath, path.join(HELPERS, 'fake-analyzer.js'), { start, remoteRetryMs });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-'));
  const file = path.join(dir, 'My track.flac');
  fs.writeFileSync(file, 'line one\nline two\n{"id": 1}\n');
  t.after(() => { worker.shutdown(); settings._values.analysis = before; fs.rmSync(dir, { recursive: true, force: true }); });
  return { worker, started, file, far };
}

test('the file goes with the request, and only its name', async (t) => {
  const { worker, started, file } = setUp(t, ['ok']);
  const [a, b] = await Promise.all([worker.analyze(file, 200), worker.analyze(file, 200)]);
  assert.deepEqual(a, { where: 'remote', source: 'My track.flac', audio: 'line one\nline two\n{"id": 1}\n' });
  assert.deepEqual(b, a, 'and the next request is read from where the audio ended');
  assert.equal((await worker.analyze('https://example.com/a.mp3', null)).audio, '', 'a web address is fetched there');
  assert.deepEqual(started, ['there'], 'one worker for all of them');
});

for (const [mode, what] of [['refuse', 'cannot be reached'], ['drop', 'goes away mid-track'], ['fail', 'cannot analyse the track']]) {
  test(`a machine that ${what} loses the track to this one`, async (t) => {
    const { worker, started, file } = setUp(t, [mode]);
    const [first, second] = await Promise.all([worker.analyze(file, 200), worker.analyze(file, 200)]);
    assert.deepEqual([first.source, second.source], [file, file], 'both analysed here, from the file itself');
    assert.deepEqual(started, ['there', 'here'], 'and it is not asked again at once');
  });
}

test('a machine that comes back is used again, after a check that costs the worker here nothing', async (t) => {
  const { worker, started, file, far } = setUp(t, ['refuse', 'ok'], { probe: 255, remoteRetryMs: 20 });
  await worker.analyze(file, 200);
  const until = async (what, fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(fn(), what); };
  await new Promise((r) => setTimeout(r, 40));
  assert.equal((await worker.analyze(file, 200)).source, file, 'still down: analysed here');
  await until('the check ended', () => started.includes('probe') && !worker._probing);
  assert.deepEqual(started.filter((s) => s !== 'probe'), ['there', 'here'], 'by the same worker');
  far.probe = 0;
  await new Promise((r) => setTimeout(r, 40));
  await worker.analyze(file, 200);
  await until('it was found', () => started.filter((s) => s === 'there').length === 2);
  assert.equal((await worker.analyze(file, 200)).where, 'remote');
});

test('a file that cannot be read fails its own request only', async (t) => {
  const { worker, file } = setUp(t, ['ok']);
  const gone = worker.analyze(`${file}.gone`, 200);
  const next = worker.analyze(file, 200);
  await assert.rejects(gone, /ENOENT/);
  assert.equal((await next).where, 'remote');
});

test('without a machine set, everything stays here', async (t) => {
  const { worker, started, file } = setUp(t, ['ok']);
  settings._values.analysis.remoteHost = '';
  assert.equal(remoteTarget(), null);
  assert.equal((await worker.analyze(file, 200)).source, file);
  assert.deepEqual(started, ['here']);
});

test('ssh never asks, never waits long, and is told where its options end', () => {
  const target = { host: 'me@studio', dir: '~/artnet-lightshow' };
  const [command, args] = workerCommand(target, { ARTNET_GPU_MEMORY: 'auto' });
  assert.equal(command, 'ssh');
  assert.ok(args.includes('BatchMode=yes') && args.includes('ConnectTimeout=5'));
  assert.deepEqual(args.slice(-3), ['--', 'me@studio', 'cd ~/artnet-lightshow && exec env ARTNET_GPU_MEMORY=auto .venv/bin/python src/analyze.py --worker']);
  assert.deepEqual(probeCommand(target)[1].slice(-3), ['--', 'me@studio', 'test -x ~/artnet-lightshow/.venv/bin/python']);
});

test('a host or folder that would change the command is refused', (t) => {
  const before = { ...settings._values.analysis };
  t.after(() => { settings._values.analysis = before; });
  const refused = (analysis) => assert.throws(() => settings.update({ analysis }), (err) => /must be/.test(err.message), JSON.stringify(analysis));
  for (const remoteHost of ['-oProxyCommand=id', 'a b', 'host;id', '$(id)', '`id`', 'me@-host', 'host\nid', '@host']) refused({ remoteHost });
  for (const remoteDir of ['', '-x', 'a b', 'a;id', 'a&&id', '$(id)', '`id`', "a'b", '~root;id', 'a\nid']) refused({ remoteDir });
});
