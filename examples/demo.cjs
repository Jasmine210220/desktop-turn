'use strict';
// A local rehearsal. No desktop access and no use of the configured lock.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { marker } = require('../desktop-turn.cjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-turn-demo-'));
const a = marker(root);
const b = marker(root);
console.log('A status:', a.state().state);
console.log('B status:', b.state().state);

function withTurn(lock, role, action) {
  const h = lock.take(role);
  if (!h.acquired || h.owner !== role || !h.id) throw Error(h.code || 'Missing handle');
  console.log(role, 'acquired');
  try {
    action();
  } finally {
    const result = lock.release(role, h.id);
    if (!result.released) throw Error(result.code);
    console.log(role, 'released');
  }
}

withTurn(a, 'agent-a', () => {
  const denied = b.take('agent-b');
  console.log('agent-b:', denied.code);
  if (denied.code !== 'LOCK_BUSY') throw Error('Expected contention');
});
withTurn(b, 'agent-b', () => console.log('agent-b can now proceed'));
fs.rmdirSync(root);
