'use strict';
// Real turns in a temporary directory. The UI, input and upload are simulated.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: pause } = require('node:timers/promises');
const { marker } = require('../desktop-turn.cjs');

const role = 'upload-example';
const host = { pid: 123, hwnd: '456' };
const picker = { pid: 123, hwnd: '781' };
const confirmation = { pid: 123, hwnd: '954' };

async function click(lock, dialog, button) {
  let foreground = dialog;
  const probe = async signal => {
    signal.throwIfAborted();
    return { ...foreground, idle: true };
  };
  const turn = await lock.wait(role);
  if (turn.acquired !== true || turn.owner !== role || !turn.id) throw Error(turn.code || 'No turn');
  let closed, response;
  try {
    if (turn.queueWarning) throw Error(turn.queueWarning);
    console.log(button + '  /  acquired a fresh turn');
    const check = await lock.guard(role, turn.id, dialog, { probe });
    if (check.ok !== true) throw Error(check.code);

    // A click starts the UI transition. Polling only observes it.
    console.log(button + '  /  clicked, waiting for the dialog to close');
    let state = 'pending';
    closed = setTimeout(() => {
      foreground = host;
      console.log(button + '  /  dialog closed, host still pending');
    }, 30);
    response = setTimeout(() => {
      state = 'accepted';
      console.log(button + '  /  accepted');
    }, 80);
    const result = await lock.settle(role, turn.id, host, {
      probe, fromWindow: dialog,
      readState: async signal => {
        signal?.throwIfAborted();
        return state;
      },
      timeoutMs: 2000, stableMs: 60, pollMs: 20
    });
    if (result.ok !== true) throw Error(result.code);
  } finally {
    clearTimeout(closed);
    clearTimeout(response);
    const end = lock.release(role, turn.id);
    if (end.released !== true) throw Error(end.code || 'Release unconfirmed');
    console.log(button + '  /  released');
  }
}

async function demo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-turn-upload-'));
  const lock = marker(root);
  try {
    console.log('desktop-turn  /  simulated upload');
    await click(lock, picker, 'Select file');
    // The app accepted the selection. Transfer time belongs outside the turn.
    if (lock.state().state !== 'free') throw Error('Expected a free desktop');
    console.log('Background upload  /  desktop free');
    await pause(100);
    console.log('Upload complete  /  a new in-app dialog appeared');
    await click(lock, confirmation, 'Dismiss dialog');
  } finally {
    const queue = path.join(root, 'desktop-queue');
    if (fs.existsSync(queue)) fs.rmdirSync(queue);
    fs.rmdirSync(root);
  }
}

demo().catch(err => { console.error(err.message); process.exitCode = 1; });
