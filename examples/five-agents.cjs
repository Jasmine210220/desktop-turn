'use strict';
// Real tickets and handoffs in a disposable directory. User input is simulated.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: pause } = require('node:timers/promises');
const { marker } = require('../desktop-turn.cjs');

const roles = ['agent-a', 'agent-b', 'agent-c', 'agent-d', 'agent-e'];
const out = process.stdout;
const live = out.isTTY && out.columns >= 64 && process.env.TERM !== 'dumb' &&
  !process.env.CI && !process.env.NO_COLOR;

function display(message, holder, done) {
  if (!live) return console.log(message);
  const keys = roles.map(role => {
    const style = role === holder ? '30;103;1' : done.includes(role) ? '2;37' : '1;93';
    return '\x1b[' + style + 'm ' + role.at(-1).toUpperCase() + ' \x1b[0m';
  });
  out.write('\r\x1b[2K' + keys.join(' ') + '    ' + message);
}

async function demo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-turn-five-'));
  const lock = marker(root);
  const controller = new AbortController();
  const signal = controller.signal;
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const done = [];
  let active = null;
  let typing = true;
  async function quietDelay() {
    if (!typing) return 0;
    typing = false;
    return live ? 1000 : 80;
  }

  async function visit(role) {
    const turn = await lock.wait(role, { timeoutMs: 15000, signal, quietDelay });
    if (!turn.acquired || turn.owner !== role || !turn.id) throw Error(turn.code || 'No turn');
    try {
      assert.equal(active, null, 'Overlapping turns');
      active = role;
      assert.equal(role, roles[done.length], 'Out of order');
      assert.equal(lock.state().owner, role);
      display(role + ' acquired    ' + lock.queue().waiting.length + ' waiting', role, done);
      await pause(live ? 480 : 30, undefined, { signal });
    } finally {
      const result = lock.release(role, turn.id);
      if (!result.released) throw Error(result.code || 'Release unconfirmed');
      active = null;
      done.push(role);
      display(role + ' released', null, done);
    }
  }

  try {
    console.log('desktop-turn  /  5 agents  /  simulated input');
    // Start all five requests before awaiting any one of them.
    const pending = roles.map(visit);
    const initial = lock.queue().waiting;
    const unheld = lock.state().state;
    display('User typing    5 queued    lock free', null, done);
    const results = await Promise.allSettled(pending);
    const failed = results.find(r => r.status === 'rejected');
    if (failed) throw failed.reason;
    assert.equal(unheld, 'free');
    assert.deepEqual(initial, roles);
    assert.deepEqual(done, initial);
    assert.deepEqual(lock.queue().waiting, []);
    assert.equal(lock.state().state, 'free');
    display('5 released    0 overlaps    lock free', null, done);
  } finally {
    if (live) out.write('\n');
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    const queue = path.join(root, 'desktop-queue');
    if (fs.existsSync(queue)) fs.rmdirSync(queue);
    fs.rmdirSync(root);
  }
}

demo().catch(err => { console.error(err.message); process.exitCode = 1; });
