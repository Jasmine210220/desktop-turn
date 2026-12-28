'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFile, spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { marker } = require('./desktop-turn.cjs');

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'turn-queue-'));
  const line = path.join(root, 'desktop-queue');
  const script = path.join(__dirname, 'desktop-turn.cjs');
  const lock = marker(root);
  const options = { cwd: root, windowsHide: true, timeout: 18000, encoding: 'utf8',
    env: { SystemRoot: process.env.SystemRoot || '', DESKTOP_TURN_DIR: root, DESKTOP_TURN_LOG: '0' } };
  function cli(args, code = 0) {
    const p = spawnSync(process.execPath, [script, ...args], options);
    assert.equal(p.status, code, p.stderr);
    return JSON.parse(p.stdout);
  }
  function start(role, seconds = '12') {
    return new Promise(resolve => {
      const child = execFile(process.execPath, [script, 'wait', role, seconds], options,
        (err, stdout) => resolve({ code: err?.code || 0, stdout }));
      t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill(); });
    });
  }
  async function queued(n) {
    for (let i = 0; i < 300; i++) {
      const { waiting } = lock.queue();
      if (waiting?.length === n) return waiting;
      await sleep(20);
    }
    assert.fail('Expected ' + n + ' waiting processes');
  }
  t.after(() => {
    if (fs.existsSync(line)) fs.rmdirSync(line);
    fs.rmdirSync(root);
  });
  return { root, line, lock, cli, start, queued };
}

test('FIFO, queue inspection and no barging between release and the next poll', async t => {
  const { lock, cli } = setup(t);
  const a = lock.take('a');
  const b = lock.wait('b');
  const c = lock.wait('c');
  assert.deepEqual(cli(['queue']), { waiting: ['b', 'c'] });
  assert.equal(lock.release('a', a.id).released, true);
  assert.equal(lock.state().state, 'free');
  assert.equal(lock.take('d').code, 'QUEUE_BUSY');
  const first = await b;
  assert.equal(first.acquired, true);
  assert.equal(lock.state().owner, 'b');
  assert.equal(lock.release('b', a.id).released, false);
  assert.equal(lock.release('b', first.id).released, true);
  const second = await c;
  assert.equal(second.acquired, true);
  assert.equal(lock.state().owner, 'c');
  assert.equal(lock.release('c', second.id).released, true);
  assert.deepEqual(lock.queue(), { waiting: [] });
});

test('eight real CLI waiters follow the observed line, without exposing handles', async t => {
  const { lock, start, queued } = setup(t);
  const a = lock.take('a');
  const children = new Map(Array.from({ length: 8 }, (_, i) => ['w' + i, start('w' + i)]));
  const order = await queued(8);
  assert.equal(new Set(order).size, 8);
  assert.ok(!JSON.stringify(lock.queue()).includes(a.id));
  assert.equal(lock.release('a', a.id).released, true);
  for (const role of order) {
    const result = await children.get(role);
    assert.equal(result.code, 0, role + ' did not get its turn');
    const turn = JSON.parse(result.stdout);
    assert.equal(turn.owner, role);
    assert.equal(turn.acquired, true);
    assert.equal(lock.state().owner, role);
    assert.equal(lock.release(role, turn.id).released, true);
  }
  assert.deepEqual(lock.queue().waiting, []);
});

test('timeout and cancellation drop only waiting tickets, never the holder', async t => {
  const { lock, cli } = setup(t);
  const a = lock.take('a');
  assert.equal((await lock.wait('a')).code, 'ALREADY_HELD');
  const controller = new AbortController();
  const b = lock.wait('b', { signal: controller.signal });
  const c = lock.wait('c');
  controller.abort();
  assert.equal((await b).code, 'WAIT_CANCELLED');
  assert.deepEqual(lock.queue().waiting, ['c']);
  const timeout = cli(['wait', 'd', '1'], 2);
  assert.equal(timeout.code, 'WAIT_TIMEOUT');
  assert.equal(timeout.acquired, false);
  assert.equal(timeout.id, undefined);
  assert.equal(lock.state().owner, 'a');
  assert.deepEqual(lock.queue().waiting, ['c']);
  assert.equal(lock.release('a', a.id).released, true);
  const h = await c;
  assert.equal(lock.release('c', h.id).released, true);
});

test('invalid requests, orphaned tickets, corrupt queue and independent release', async t => {
  const { lock, cli, line } = setup(t);
  assert.deepEqual(cli(['queue']), { waiting: [] });
  for (const args of [['wait'], ['wait', 'b', '0'], ['wait', 'b', '301'], ['wait','b','2.5']]) {
    assert.equal(cli(args, 2).code, 'USAGE');
  }
  assert.equal((await lock.wait('../bad')).code, 'INVALID_OWNER');
  assert.equal(fs.existsSync(line), false);
  fs.mkdirSync(line);
  const orphan = path.join(line, '1--gone--' + (Date.now() - 5000) + '--' + randomUUID());
  fs.writeFileSync(orphan, '');
  assert.deepEqual(lock.queue().waiting, []);
  assert.equal(fs.existsSync(orphan), true);
  const a = cli(['wait', 'a']);
  assert.equal(a.acquired, true);
  assert.equal(fs.existsSync(orphan), false);
  const bad = path.join(line, 'fixture');
  fs.writeFileSync(bad, 'untouched');
  assert.equal(lock.take('b').code, 'QUEUE_INVALID');
  assert.equal((await lock.wait('b')).code, 'QUEUE_INVALID');
  assert.equal(lock.queue().code, 'QUEUE_INVALID');
  assert.equal(lock.release('a', a.id).released, true);
  assert.equal(fs.readFileSync(bad,'utf8'), 'untouched');
  fs.unlinkSync(bad);
});

test('a damaged lock cannot become a turn; loss of a pending ticket is not a grant', async t => {
  const { lock, root, line } = setup(t);
  const dir = path.join(root, 'desktop-in-use');
  fs.mkdirSync(dir);
  assert.equal((await lock.wait('a', { timeoutMs: 2000 })).code, 'LOCK_UNCONFIRMED');
  fs.rmdirSync(dir);
  const a = lock.take('a');
  const b = lock.wait('b');
  fs.unlinkSync(path.join(line, fs.readdirSync(line)[0]));
  assert.equal(lock.release('a', a.id).released, true);
  assert.equal((await b).code, 'QUEUE_INVALID');
  assert.equal(lock.state().state, 'free');
});
