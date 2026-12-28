'use strict';
// Isolated marker files only. The native bridge test substitutes synthetic readings.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { marker } = require('./desktop-turn.cjs');
const script = path.join(__dirname, 'desktop-turn.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'turn-signal-'));
  const lock = marker(root);
  const env = { HOME: root, LOCALAPPDATA: root, SystemRoot: process.env.SystemRoot || '',
    DESKTOP_TURN_DIR: root, DESKTOP_TURN_LOG: '0' };
  const config = { cwd: root, env, timeout: 15000, windowsHide: true, encoding: 'utf8' };
  function cli(args, exit = 0) {
    const p = spawnSync(process.execPath, [script, ...args], config);
    assert.equal(p.status, exit, p.stderr);
    assert.equal(p.stderr, '');
    return JSON.parse(p.stdout);
  }
  function file(h) { return path.join(root, 'desktop-in-use', h.owner + '--' + h.id + '.json'); }
  t.after(() => {
    assert.equal(lock.state().state, 'free');
    const line = path.join(root, 'desktop-queue');
    if (fs.existsSync(line)) fs.rmdirSync(line);
    fs.rmdirSync(root);
  });
  return { root, lock, cli, file, config };
}

test('only the current grant can signal, without changing since or logging the id', t => {
  const { lock, cli, file, config } = fixture(t);
  const h = lock.take('picker');
  try {
    const name = file(h);
    const bytes = fs.readFileSync(name);
    const old = new Date(Date.now() - 600000);
    fs.utimesSync(name, old, old);
    const before = fs.statSync(name).mtimeMs;
    const stale = cli(['doctor']);
    assert.ok(stale.signalAgeSeconds >= 599);
    assert.equal(cli(['heartbeat', h.owner, randomUUID()], 2).code, 'INVALID_HANDLE');
    assert.equal(cli(['heartbeat', 'other', h.id], 2).code, 'OWNER_MISMATCH');
    assert.equal(fs.statSync(name).mtimeMs, before);
    config.env.DESKTOP_TURN_LOG = '1';
    const ping = cli(['heartbeat', h.owner, h.id]);
    assert.deepEqual(ping, { ok: true });
    const report = cli(['doctor']);
    assert.equal(report.since, stale.since);
    assert.ok(report.signalAgeSeconds < 60);
    assert.ok(Date.parse(report.lastSignalAt) > before);
    assert.deepEqual(fs.readFileSync(name), bytes);
    assert.ok(!JSON.stringify([report, ping, lock.state()]).includes(h.id));
    assert.deepEqual(cli(['history']).events, []);
  } finally { assert.ok(lock.release(h.owner, h.id).released); }
  const next = lock.take(h.owner);
  assert.equal(lock.heartbeat(h.owner, h.id).code, 'INVALID_HANDLE');
  assert.ok(lock.release(next.owner, next.id).released);
});

test('a failed heartbeat leaves the lock intact and the holder can still release', t => {
  const { lock, file } = fixture(t);
  const h = lock.take('picker');
  try {
    const before = fs.statSync(file(h)).mtimeMs;
    const denied = t.mock.method(fs, 'futimesSync', () => {
      throw Object.assign(Error('cannot write'), { code: 'EACCES' });
    });
    const ping = lock.heartbeat(h.owner, h.id);
    denied.mock.restore();
    assert.equal(ping.ok, false);
    assert.equal(ping.code, 'PERMISSION_DENIED');
    assert.equal(fs.statSync(file(h)).mtimeMs, before);
    assert.equal(lock.take('next').code, 'LOCK_BUSY');
  } finally { assert.ok(lock.release(h.owner, h.id).released); }
});

test('a crashed holder and an old signal never permit takeover', async t => {
  const { config, lock, file, cli } = fixture(t);
  // The parent keeps the simulated grant in memory solely for fixture cleanup.
  const worker = spawnSync(process.execPath, ['-e', [
    "const h = require(process.argv[1]).marker(process.cwd()).take('worker');",
    "require('node:fs').writeSync(1, JSON.stringify(h));",
    'process.exit(23);'
  ].join('\n'), script], config);
  assert.equal(worker.status, 23, worker.stderr);
  const h = JSON.parse(worker.stdout);
  assert.equal(h.acquired, true);
  try {
    const old = new Date('2024-01-01T00:00:00Z');
    fs.utimesSync(file(h), old, old);
    assert.ok(cli(['doctor']).signalAgeSeconds > 86400);
    assert.equal(lock.take('next').code, 'LOCK_BUSY');
    assert.equal((await lock.wait('next', { timeoutMs: 60 })).code, 'WAIT_TIMEOUT');
    assert.equal(lock.state().owner, h.owner);
  } finally { assert.ok(lock.release(h.owner, h.id).released); }
});

test('guard rejects invalid targets, wrong IDs and missing probes without side effects', t => {
  const { cli, config, lock } = fixture(t);
  const h = lock.take('picker');
  try {
    for (const args of [['1', '0'], ['1', '1', '2001'], ['+1', '2'], ['1', '2', '-1'],
      ['1', '02'], ['1', '18446744073709551616'], ['4294967296', '1'], ['1']]) {
      const result = cli(['guard', h.owner, h.id, ...args], 2);
      assert.equal(result.ok, false);
      assert.equal(result.code, 'USAGE');
    }
    const stale = cli(['guard', h.owner, randomUUID(), '1', '2'], 2);
    assert.equal(stale.code, 'INVALID_HANDLE');
    const off = '--import=data:text/javascript,delete%20process.env.SystemRoot';
    const p = spawnSync(process.execPath, [off, script, 'guard', h.owner, h.id, '123', '456'], config);
    assert.equal(p.status, 2, p.stderr);
    const result = JSON.parse(p.stdout);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'PROBE_FAILED');
    assert.ok(!p.stdout.includes(h.id));
    assert.equal(lock.state().owner, h.owner);
  } finally { assert.ok(lock.release(h.owner, h.id).released); }
});

test('Windows bridge compiles and polls one child, using synthetic samples only',
  { skip: process.platform !== 'win32' }, t => {
    const { lock, root } = fixture(t);
    const h = lock.take('picker');
    try {
      // Use a fresh module with a stub at process creation. Never call user32.
      const program = [
        "const child = require('node:child_process');",
        "const launch = child.spawn;",
        "let calls = 0;",
        "child.spawn = (exe, args, opts) => {",
        "  calls++;",
        "  const input = args.at(-1);",
        "  if (!input.includes('[TurnIdle]::Sample()')) throw Error('Unexpected probe');",
        "  args[args.length-1] = input.replace(/^if .*SessionId.*$/m, '')",
        `    .replace('[TurnIdle]::Sample()', "'123 456 0'");`,
        "  return launch(exe, args, opts);",
        "};",
        "const lock = require(process.argv[1]).marker(process.cwd());",
        "lock.guard('picker', process.argv[2], {pid:123,hwnd:'456'}, {stableMs:120,timeoutMs:10000})",
        "  .then(result => console.log(JSON.stringify({result,calls})));"
      ].join('\n');
      const p = spawnSync(process.execPath, ['-e', program, script, h.id], {
        cwd: root, windowsHide: true, encoding: 'utf8', timeout: 16000
      });
      assert.equal(p.status, 0, p.stderr);
      assert.deepEqual(JSON.parse(p.stdout), { result: { ok: true }, calls: 1 });
    } finally { assert.ok(lock.release(h.owner, h.id).released); }
  });
