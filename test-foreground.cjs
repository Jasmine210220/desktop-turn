'use strict';
// All probes are simulated. No test samples the user's keyboard or mouse.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { marker } = require('./desktop-turn.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-turn-foreground-'));
  const line = path.join(root, 'desktop-queue');
  const lock = marker(root);
  t.after(() => {
    assert.equal(lock.state().state, 'free');
    assert.deepEqual(lock.queue().waiting, []);
    if (fs.existsSync(line)) fs.rmdirSync(line);
    fs.rmdirSync(root);
  });
  return { root, line, lock };
}

test('only the head checks for input and keeps its place without holding the desktop', async t => {
  const { root, lock } = fixture(t);
  const held = lock.take('writer');
  const probes = [], usage = {};
  const first = marker(root, usage).wait('editor', {
    timeoutMs: 10000,
    quietDelay: async () => {
      probes.push([lock.state().state, lock.queue().waiting, lock.take('late').code]);
      return probes.length === 1 ? 5 : 0;
    }
  });
  let secondChecks = 0;
  const second = lock.wait('picker', {
    timeoutMs: 10000, quietDelay: async () => { secondChecks++; return 0; }
  });
  assert.deepEqual(lock.queue().waiting, ['editor', 'picker']);
  assert.deepEqual(probes, []);
  assert.equal(lock.release('writer', held.id).released, true);
  const a = await first;
  assert.equal(a.acquired, true);
  const snapshot = ['free', ['editor', 'picker'], 'QUEUE_BUSY'];
  assert.deepEqual(probes, [snapshot, snapshot]);
  assert.equal(usage.waitedForIdle, true);
  assert.equal(usage.blockedBy, 'writer');
  assert.equal(secondChecks, 0);
  assert.equal(lock.release('editor', a.id).released, true);
  const b = await second;
  assert.equal(secondChecks, 1);
  assert.equal(b.acquired, true);
  assert.equal(lock.release('picker', b.id).released, true);
});

test('an invalid or unavailable input reading never grants a turn', async t => {
  const { lock } = fixture(t);
  const broken = async () => { throw Error('probe failed'); };
  const invalidReadings = [null, false, -1, 0.5, 10001].map(n => async () => n);
  for (const quietDelay of [broken, null, false, 0, ...invalidReadings]) {
    const result = await lock.wait('editor', { quietDelay });
    assert.equal(result.code, 'IDLE_UNKNOWN');
    assert.equal(result.acquired, false);
    assert.deepEqual(lock.queue().waiting, []);
  }
});

test('cancellation during a probe and a timeout during user activity leave no ticket', async t => {
  const { lock } = fixture(t);
  const controller = new AbortController();
  const pending = lock.wait('editor', { signal: controller.signal, quietDelay: async () => 0 });
  controller.abort();
  assert.equal((await pending).code, 'WAIT_CANCELLED');
  assert.deepEqual(lock.queue().waiting, []);
  const expired = await lock.wait('editor', { timeoutMs: 50, quietDelay: async () => 10000 });
  assert.equal(expired.code, 'WAIT_TIMEOUT');
});

test('a quiet reading cannot grant a turn if the ticket vanished during the probe', async t => {
  const { line, lock } = fixture(t);
  const pending = lock.wait('editor', { quietDelay: async () => 0 });
  const [ticket] = fs.readdirSync(line);
  fs.unlinkSync(path.join(line, ticket));
  assert.equal((await pending).code, 'QUEUE_INVALID');
});

test('foreground and idle fail closed without an available idle probe', t => {
  const { root } = fixture(t);
  const source = path.join(__dirname, 'desktop-turn.cjs');
  // Windows needs SystemRoot during Node startup. Hide it before loading the CLI
  // to make the probe unavailable without starting a real PowerShell process.
  const hideProbe = '--import=data:text/javascript,delete%20process.env.SystemRoot';
  for (const command of [['idle'], ['foreground', 'editor', '5']]) {
    const proc = spawnSync(process.execPath, [hideProbe, source, ...command], {
      cwd: root, windowsHide: true, encoding: 'utf8', timeout: 10000,
      env: { HOME: root, SystemRoot: process.env.SystemRoot || '',
        DESKTOP_TURN_DIR: root, DESKTOP_TURN_LOG: '0' }
    });
    assert.equal(proc.status, 2, proc.stderr);
    const result = JSON.parse(proc.stdout);
    assert.equal(result.code, 'IDLE_UNKNOWN');
    if (command[0] === 'idle') assert.equal(result.idle, null);
    else assert.equal(result.acquired, false);
  }
});
