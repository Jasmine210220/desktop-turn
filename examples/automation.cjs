'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { marker } = require('../desktop-turn.cjs');

// Supply a shared lock and an already authorized action when integrating.
// Any background work and user-idle checks belong to the caller.
async function withTurn(lock, role, action) {
  const h = await lock.wait(role);
  if (h.acquired !== true || h.owner !== role || !h.id) throw Error(h.code || 'Missing handle');
  try {
    // Await the entire action. A detached child could outlive the lock.
    return await action();
  } finally {
    const end = lock.release(role, h.id);
    if (end.released !== true) throw Error(end.code || 'Release unconfirmed');
  }
}

async function demo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-turn-node-'));
  const lock = marker(root);
  try {
    await withTurn(lock, 'node-example', async () => {
      // Recheck user priority here before a real action. This demo only prints.
      console.log('Acquired a temporary turn.');
      if (process.argv.includes('--fail')) throw Error('Simulated action failure');
    });
  } finally {
    if (lock.state().state !== 'free') throw Error('Stop and inspect the test directory');
    const line = path.join(root, 'desktop-queue');
    if (fs.existsSync(line)) fs.rmdirSync(line);
    fs.rmdirSync(root);
    console.log('Temporary turn released.');
  }
}

if (require.main === module) {
  demo().catch(err => { console.error(err.message); process.exitCode = 1; });
}
module.exports = { withTurn };
