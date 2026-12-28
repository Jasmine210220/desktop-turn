'use strict';
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-turn-usage-'));
  const dir = path.join(root, 'usage');
  const env = { SystemRoot: process.env.SystemRoot || '', HOME: root,
    USERPROFILE: root, LOCALAPPDATA: root, DESKTOP_TURN_DIR: root };
  function cli(args, expected = 0) {
    const proc = spawnSync(process.execPath, [path.join(__dirname, 'desktop-turn.cjs'), ...args], {
      cwd: root, env, windowsHide: true, encoding: 'utf8', timeout: 15000
    });
    if (proc.error) throw proc.error;
    assert.equal(proc.status, expected, args[0] + ' returned unexpected status ' + proc.stderr);
    assert.equal(proc.stderr, '');
    return JSON.parse(proc.stdout);
  }
  t.after(() => {
    if (fs.existsSync(dir)) {
      if (fs.lstatSync(dir).isDirectory()) {
        for (const file of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, file));
        fs.rmdirSync(dir);
      } else fs.unlinkSync(dir);
    }
    const line = path.join(root, 'desktop-queue');
    if (fs.existsSync(line)) fs.rmdirSync(line);
    fs.rmdirSync(root); // A forgotten lock fails the test.
  });
  return { dir, cli, env };
}

function dayFile(dir, date) {
  const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(n => String(n).padStart(2, '0')).join('-');
  return path.join(dir, 'turn-' + day + '.jsonl');
}

test('local history omits credentials and stats distinguish waiting from contention', t => {
  const { dir, cli } = fixture(t);
  const turn = cli(['wait', 'constructor', '5']);
  const wrong = randomUUID();
  assert.equal(cli(['take', 'reader-7'], 2).code, 'LOCK_BUSY');
  assert.equal(cli(['wait', 'reader-7', '1'], 2).code, 'WAIT_TIMEOUT');
  assert.equal(cli(['release', 'constructor', wrong], 2).code, 'INVALID_HANDLE');
  assert.equal(cli(['release', 'constructor', turn.id]).released, true);
  const stats = cli(['stats']);
  const holder = stats.roles.find(r => r.role === 'constructor');
  assert.equal(holder.waitCalls, 1);
  assert.equal(holder.queued, 0);
  assert.equal(holder.hold.count, 1);
  assert.equal(holder.releaseErrors, 1);
  const reader = stats.roles.find(r => r.role === 'reader-7');
  assert.equal(reader.requests, 2);
  assert.equal(reader.queued, 1);
  assert.equal(reader.blockedBy.constructor, 2);
  assert.equal(reader.timeouts, 1);
  const history = cli(['history', '2']);
  assert.deepEqual(history.events.map(e => e.result), ['released', 'INVALID_HANDLE']);
  const raw = fs.readdirSync(dir).map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('');
  assert.equal(raw.trim().split('\n').length, 5);
  for (const secret of [turn.id, wrong]) {
    assert.ok(!raw.includes(secret));
    assert.ok(!JSON.stringify([stats, history]).includes(secret));
  }
});

test('reports filter untrusted fields and skip bad lines, and rotation preserves unrelated files', t => {
  const { dir, cli } = fixture(t);
  fs.mkdirSync(dir);
  const old = new Date(), recent = new Date();
  old.setDate(old.getDate() - 14);
  recent.setDate(recent.getDate() - 7);
  const expired = dayFile(dir, old), keep = dayFile(dir, recent);
  const row = { at: recent.getTime(), role: 'reader', action: 'foreground', result: 'acquired',
    waitedForIdle: true, waitMs: 250, id: randomUUID(), note: 'private' };
  fs.writeFileSync(expired, '');
  fs.writeFileSync(expired + '.bak', 'unrelated');
  fs.writeFileSync(keep, 'broken\n' + JSON.stringify(row) + '\n');
  const report = cli(['history']);
  assert.equal(report.skipped, 1);
  assert.equal(report.events.length, 1);
  assert.ok(!('id' in report.events[0]) && !('note' in report.events[0]));
  assert.equal(cli(['stats']).roles[0].idleWaits, 1);
  assert.equal(fs.existsSync(expired), true);
  const turn = cli(['take', 'editor']);
  assert.equal(cli(['release', 'editor', turn.id]).released, true);
  assert.equal(fs.existsSync(expired), false);
  assert.equal(fs.existsSync(keep), true);
  assert.equal(fs.readFileSync(expired + '.bak', 'utf8'), 'unrelated');
});

test('reports are read-only and logging can be disabled', t => {
  const { dir, cli, env } = fixture(t);
  assert.deepEqual(cli(['history']).events, []);
  assert.deepEqual(cli(['stats']).roles, []);
  assert.equal(cli(['stats', '15'], 2).code, 'USAGE');
  assert.equal(cli(['history', '101'], 2).code, 'USAGE');
  env.DESKTOP_TURN_LOG = '0';
  const turn = cli(['take', 'reader']);
  assert.equal(cli(['release', 'reader', turn.id]).released, true);
  assert.equal(fs.existsSync(dir), false);
});

test('a failed log write cannot invalidate a grant or release', t => {
  const { dir, cli } = fixture(t);
  fs.writeFileSync(dir, 'occupied');
  const turn = cli(['take', 'reader']);
  assert.equal(turn.acquired, true);
  assert.equal(cli(['release', 'reader', turn.id]).released, true);
  assert.equal(fs.readFileSync(dir, 'utf8'), 'occupied');
});
