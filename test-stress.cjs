'use strict';
// Eight independent processes compete in one disposable directory.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { setTimeout: pause } = require('node:timers/promises');
const assert = require('node:assert/strict');
const { marker } = require('./desktop-turn.cjs');

const count = 8;
const rounds = 100;

async function compete({ root, role }) {
  const lock = marker(root);
  const witness = path.join(root, 'active');
  let wins = 0, busy = 0, changing = 0;
  for (let n = 0; n < rounds; n++) {
    const turn = lock.take(role);
    if (turn.acquired) {
      assert.equal(turn.owner, role);
      try {
        // Independent tripwire. If two sections overlap, the second write fails.
        fs.writeFileSync(witness, role, { flag: 'wx' });
        try {
          await pause(2);
          assert.equal(lock.state().owner, role);
          assert.equal(fs.readFileSync(witness, 'utf8'), role);
          wins++;
        } finally {
          fs.unlinkSync(witness);
        }
      } finally {
        const end = lock.release(role, turn.id);
        assert.equal(end.released, true, end.code);
      }
    } else {
      assert.equal(turn.acquired, false);
      assert.equal(turn.id, undefined);
      if (turn.code === 'LOCK_BUSY') busy++;
      else {
        assert.equal(turn.code, 'LOCK_UNCONFIRMED');
        changing++;
      }
    }
    await pause(1 + Math.floor(Math.random() * 5));
  }
  process.send({ wins, busy, changing });
}

async function stress() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-turn-stress-'));
  const children = [];
  let ready = 0;
  const results = await Promise.all(Array.from({ length: count }, () => new Promise((resolve, reject) => {
    const child = fork(__filename, ['--worker'], { cwd: root, windowsHide: true, timeout: 45000,
      env: { SystemRoot: process.env.SystemRoot || '', DESKTOP_TURN_DIR: root } });
    children.push(child);
    let summary;
    child.on('message', msg => {
      if (msg !== 'ready') { summary = msg; return; }
      if (++ready === count) children.forEach((p, i) => p.send({ root, role: 'worker-' + i }));
    });
    child.once('error', reject);
    child.once('exit', code => {
      if (code === 0 && summary) resolve(summary);
      else reject(Error('Stress worker failed. Inspect the isolated test directory: ' + root));
    });
  })));
  const wins = results.map(r => r.wins);
  const sum = field => results.reduce((total, row) => total + row[field], 0);
  const acquired = sum('wins'), busy = sum('busy'), changing = sum('changing');
  assert.equal(acquired + busy + changing, count * rounds);
  assert.ok(acquired > 1 && busy + changing > 0);
  assert.equal(marker(root).state().state, 'free');
  assert.deepEqual(fs.readdirSync(root), []);
  fs.rmdirSync(root);
  console.log(JSON.stringify({ processes: count, attempts: count * rounds, acquired,
    busy, changing, wins, withoutTurn: wins.filter(n => !n).length, overlaps: 0, clean: true }));
}

if (process.argv[2] === '--worker' && process.send) {
  process.once('message', data => compete(data).catch(err => { console.error(err); process.exitCode = 1; }));
  process.send('ready');
} else {
  stress().catch(err => { console.error(err); process.exitCode = 1; });
}
