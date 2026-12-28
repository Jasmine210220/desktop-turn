'use strict';
// Every window and picker observation is synthetic, including on Windows.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { marker } = require('./desktop-turn.cjs');

const target = { pid: 123, hwnd: '456' };
const quiet = { ...target, idle: true };
const probe = async () => quiet;
const timing = { timeoutMs: 3000, stableMs: 100, pollMs: 25 };

async function withTurn(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-turn-handoff-'));
  const lock = marker(root);
  let turn = lock.take('picker');
  function release() {
    assert.equal(lock.release(turn.owner, turn.id).released, true);
  }
  function replace(role = 'picker') {
    release();
    turn = marker(root).take(role);
    assert.equal(turn.acquired, true);
    return turn.id;
  }
  try {
    assert.equal(turn.acquired, true);
    await run({ lock, id: turn.id, replace, other: marker(root) });
  } finally {
    release();
    fs.rmdirSync(root);
  }
}

function denied(result, code) {
  assert.equal(result.ok, false);
  assert.equal(result.code, code);
}

// Stop inside a read so a test can interleave another caller without racing a timer.
function pausedRead() {
  let enter, resume;
  const started = new Promise(resolve => { enter = resolve; });
  const result = new Promise(resolve => { resume = resolve; });
  return { started, resume, read: async () => { enter(); return result; } };
}

test('guard requires an idle user and both parts of the expected window identity', () =>
  withTurn(async ({ lock, id }) => {
    const guard = probe => lock.guard('picker', id, target, { probe });
    assert.equal((await guard(probe)).ok, true);
    denied(await guard(async () => ({ ...quiet, idle: false })), 'USER_ACTIVE');
    denied(await guard(async () => ({ ...quiet, hwnd: '457' })), 'FOCUS_CHANGED');
    denied(await guard(async () => ({ ...quiet, pid: 124 })), 'FOCUS_CHANGED');
    denied(await guard(async () => null), 'PROBE_FAILED');
    denied(await guard(async () => { throw Error('unavailable'); }), 'PROBE_FAILED');
    denied(await lock.guard('picker', id, {}, { probe }), 'USAGE');
  }));

test('window handles keep every bit and an invalid target never runs a probe', () =>
  withTurn(async ({ lock, id }) => {
    const expected = { pid: 123, hwnd: '9007199254740992' };
    let count = 0;
    const probe = async () => { count++; return { ...quiet, hwnd: '9007199254740993' }; };
    for (const hwnd of [456, '0', '18446744073709551616']) {
      denied(await lock.guard('picker', id, { ...target, hwnd }, { probe }), 'USAGE');
    }
    assert.equal(count, 0);
    denied(await lock.guard('picker', id, expected, { probe }), 'FOCUS_CHANGED');
  }));

test('a stale id or incorrect owner stops the check before any observation', () =>
  withTurn(async ({ lock, id, replace }) => {
    const current = replace();
    let calls = 0;
    const count = async () => { calls++; return quiet; };
    denied(await lock.guard('picker', id, target, { probe: count }), 'INVALID_HANDLE');
    denied(await lock.settle('other', current, target, { probe: count, readState: count }), 'OWNER_MISMATCH');
    assert.equal(calls, 0);
  }));

test('reacquiring under the same role invalidates a probe already in flight', () =>
  withTurn(async ({ lock, id, replace }) => {
    const gate = pausedRead();
    const checking = lock.guard('picker', id, target, { probe: gate.read });
    await gate.started;
    replace();
    gate.resume(quiet);
    denied(await checking, 'INVALID_HANDLE');
  }));

test('a delayed picker result cannot hide new user input or a change of window', () =>
  withTurn(async ({ lock, id }) => {
    for (const [change, code] of [[{ idle: false }, 'USER_ACTIVE'], [{ hwnd: '457' }, 'FOCUS_CHANGED']]) {
      const gate = pausedRead();
      let current = quiet;
      const checking = lock.settle('picker', id, target, {
        ...timing, probe: async () => current, readState: gate.read
      });
      await gate.started;
      current = { ...quiet, ...change };
      gate.resume('accepted');
      denied(await checking, code);
    }
  }));

test('cancellation, an unexpected result or a second dialog prevents handoff', () =>
  withTurn(async ({ lock, id }) => {
    for (const [state, code] of [
      ['cancelled', 'PICKER_CANCELLED'], ['modal', 'MODAL_OPEN'], ['unrecognized', 'STATE_UNKNOWN']
    ]) {
      let first = true;
      const readState = async () => {
        if (!first) return state;
        first = false;
        return 'accepted';
      };
      denied(await lock.settle('picker', id, target, { ...timing, probe, readState }), code);
    }
  }));

test('only continuous acceptance counts and the next caller must wait for release', () =>
  withTurn(async ({ lock, id, other, replace }) => {
    const gate = pausedRead();
    let reads = 0;
    const readState = async () => {
      if (++reads === 1) return 'pending';
      if (reads === 3) {
        await delay(timing.stableMs + 25); // The earlier accepted sample is now stale.
        return 'pending';
      }
      if (reads === 4) return gate.read();
      return 'accepted';
    };
    const checking = lock.settle('picker', id, target, { ...timing, probe, readState });
    await gate.started;
    assert.equal(other.take('next').code, 'LOCK_BUSY');
    gate.resume('accepted');
    assert.equal((await checking).ok, true);
    assert.ok(reads >= 5);
    assert.equal(other.take('next').code, 'LOCK_BUSY');
    replace('next');
    assert.equal(other.state().owner, 'next');
  }));

test('only an identified, closing picker can precede the host during pending', () =>
  withTurn(async ({ lock, id }) => {
    const picker = { pid: 456, hwnd: '789' };
    const dialog = { ...picker, idle: true };
    let current = dialog, reads = 0;
    const result = await lock.settle('picker', id, target, {
      ...timing, fromWindow: picker, probe: async () => current,
      readState: async () => {
        if (++reads < 3) return 'pending';
        current = quiet;
        return 'accepted';
      }
    });
    assert.equal(result.ok, true);
    for (const [first, second, state] of [
      [dialog, dialog, 'accepted'], // The host hasn't actually regained focus.
      [dialog, { ...dialog, hwnd: '790' }, 'pending'], // A different dialog.
      [quiet, dialog, 'pending'] // No transition back to the closing window.
    ]) {
      current = first;
      denied(await lock.settle('picker', id, target, {
        ...timing, fromWindow: picker, probe: async () => current,
        readState: async () => { current = second; return state; }
      }), 'FOCUS_CHANGED');
    }
    denied(await lock.settle('picker', id, target, {
      ...timing, fromWindow: picker, probe: async () => dialog, readState: async () => 'pending'
    }), 'FOCUS_CHANGED');
  }));

test('an upload still pending at the deadline is never reported as accepted', () =>
  withTurn(async ({ lock, id }) => {
    denied(await lock.settle('picker', id, target, {
      ...timing, timeoutMs: 180, probe, readState: () => 'pending'
    }), 'CHECK_TIMEOUT');
    denied(await lock.settle('picker', id, target, {
      ...timing, probe, readState: async () => { throw Error('app unavailable'); }
    }), 'STATE_UNKNOWN');
    denied(await lock.settle('picker', id, target, { probe }), 'USAGE');
    denied(await lock.settle('picker', id, target, {
      probe, stableMs: 0, readState: () => 'accepted'
    }), 'USAGE');
  }));

test('a stalled application cannot hide user takeover or trigger more app reads', () =>
  withTurn(async ({ lock, id }) => {
    let reads = 0;
    const result = await lock.settle('picker', id, target, {
      ...timing,
      probe: async () => ({ ...target, idle: reads === 0 }),
      readState: async () => { reads++; return new Promise(() => {}); }
    });
    denied(result, 'USER_ACTIVE');
    assert.equal(reads, 1);
  }));

test('aborting an in-flight read overrides a successful sample', () =>
  withTurn(async ({ lock, id }) => {
    const controller = new AbortController();
    const gate = pausedRead();
    let observed;
    const checking = lock.settle('picker', id, target, {
      ...timing, signal: controller.signal, probe,
      readState: async signal => { observed = signal; return gate.read(); }
    });
    await gate.started;
    controller.abort();
    assert.equal(observed.aborted, true);
    gate.resume('accepted');
    denied(await checking, 'WAIT_CANCELLED');
    denied(await lock.guard('picker', id, target, {
      probe, signal: controller.signal
    }), 'WAIT_CANCELLED');
  }));

test('the deadline also bounds callbacks that ignore cancellation', { timeout: 10000 }, () =>
  withTurn(async ({ lock, id }) => {
    const signals = [];
    const stuck = async signal => { signals.push(signal); return new Promise(() => {}); };
    const timeoutMs = 750;
    denied(await lock.guard('picker', id, target, { probe: stuck, timeoutMs }), 'CHECK_TIMEOUT');
    denied(await lock.settle('picker', id, target, {
      ...timing, timeoutMs, probe, readState: stuck
    }), 'CHECK_TIMEOUT');
    assert.equal(signals.length, 2);
    assert.ok(signals.every(signal => signal.aborted));
  }));
