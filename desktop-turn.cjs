#!/usr/bin/env node
/*
MIT License

Copyright (c) 2026 Jasmine210220

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
'use strict';
// One cooperative lock per user. No service, expiry or automatic cleanup.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomBytes, randomUUID } = require('node:crypto');

const VERSION = '0.1.1';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const validId = id => typeof id === 'string' && uuid.test(id);
const validOwner = name => typeof name === 'string' && name.length <= 48 &&
  /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name);

const messages = {
  USAGE: 'Check the command and argument count with --help.',
  INVALID_ROOT: 'Use an absolute local data directory. Check DESKTOP_TURN_DIR.',
  INVALID_THREAD: 'Use a valid CODEX_THREAD_ID, a manual role or new-role.',
  INVALID_OWNER: 'Use 1-48 lowercase ASCII letters or digits with single hyphens between groups. Start with a letter.',
  INVALID_HANDLE: 'Use the exact id from this acquisition.',
  OWNER_MISMATCH: 'A different role holds the lock.',
  LOCK_FREE: 'There is no current lock to release.',
  LOCK_BUSY: 'Another acquisition exists. Yield the desktop.',
  LOCK_UNCONFIRMED: 'The lock may be changing or incomplete. Stop and check status later.',
  LOCK_CORRUPTED: 'Unexpected lock contents. Stop and inspect without deleting anything.',
  PERMISSION_DENIED: 'Access denied. Check permissions on the shared data directory.',
  IO_ERROR: 'Storage error. Stop desktop actions and check status.'
};

function failure(code, fields = {}) {
  return { ...fields, code, error: messages[code] };
}

function ioCode(err) {
  if (err.code === 'EACCES' || err.code === 'EPERM') return 'PERMISSION_DENIED';
  if (err.code === 'ENOENT') return 'LOCK_UNCONFIRMED';
  return 'IO_ERROR';
}

// A pending deletion can briefly deny opens on Windows. Give file handles
// time to close. Never retry EEXIST, remove contents or replay a whole turn.
function directoryOp(operation, transient) {
  for (let i = 0; ; i++) {
    try { return operation(); }
    catch (err) {
      if (process.platform !== 'win32' || !transient.includes(err.code) || i >= 2) throw err;
      pauseForClose(i);
    }
  }
}

function pauseForClose(attempt) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attempt === 0 ? 4 : 12);
}

function threadRole(raw) {
  const key = typeof raw === 'string' ? raw.toLowerCase() : '';
  if (!validId(key) || key === '00000000-0000-0000-0000-000000000000') {
    return failure('INVALID_THREAD');
  }
  const digest = createHash('sha256').update('codex-desktop-v1/' + key).digest('hex');
  return { role: 'win-' + digest.slice(0, 24), source: 'thread' };
}

function checkRoot(root) {
  // A drive-relative Windows path could point to a different disk in another shell.
  if (typeof root !== 'string' || !path.isAbsolute(root) || root.includes('\0') ||
      (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(root))) {
    throw new TypeError(messages.INVALID_ROOT);
  }
  return path.resolve(root);
}

function dataDir() {
  const env = process.env;
  if (env.DESKTOP_TURN_DIR !== undefined) return checkRoot(env.DESKTOP_TURN_DIR);
  if (process.platform === 'win32') return path.join(checkRoot(env.LOCALAPPDATA), 'desktop-turn');
  const base = process.platform === 'darwin' ? ['Library', 'Application Support'] : ['.local', 'state'];
  return path.join(checkRoot(os.homedir()), ...base, 'desktop-turn');
}

function marker(root) {
  root = checkRoot(root);
  const dir = path.join(root, 'desktop-in-use');
  const blocked = code => failure(code, { state: 'busy' });

  function readMarker() {
    try {
      if (!fs.lstatSync(root).isDirectory()) return blocked('INVALID_ROOT');
      if (!fs.lstatSync(dir).isDirectory()) return blocked('LOCK_CORRUPTED');
    } catch (err) {
      return err.code === 'ENOENT' ? { state: 'free' } : blocked(ioCode(err));
    }
    try {
      const list = fs.readdirSync(dir);
      if (!list.length) return blocked('LOCK_UNCONFIRMED');
      if (list.length !== 1) return blocked('LOCK_CORRUPTED');
      const name = list[0];
      const [owner, token] = name.slice(0, -5).split('--');
      if (!validOwner(owner) || !validId(token) || name !== owner + '--' + token + '.json') {
        return blocked('LOCK_CORRUPTED');
      }
      const file = path.join(dir, name);
      const info = fs.lstatSync(file);
      if (!info.isFile() || info.size > 1024) return blocked('LOCK_CORRUPTED');
      if (!info.size) return blocked('LOCK_UNCONFIRMED');
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      const since = record?.since;
      if (typeof since !== 'string' || !Number.isFinite(Date.parse(since)) ||
          new Date(since).toISOString() !== since) return blocked('LOCK_CORRUPTED');
      return { state: 'busy', owner, since, file };
    } catch (err) {
      // A writer may have paused before finishing its JSON or just released.
      return blocked(err instanceof SyntaxError ? 'LOCK_UNCONFIRMED' : ioCode(err));
    }
  }

  function inspect() {
    const first = readMarker();
    if (first.code === 'PERMISSION_DENIED') {
      // Read-only checks. Even if the marker disappears, never grant this turn.
      const windows = process.platform === 'win32';
      for (let i = 0; i < (windows ? 2 : 1); i++) {
        if (windows) pauseForClose(i);
        if (readMarker().code !== first.code) return blocked('LOCK_UNCONFIRMED');
      }
    }
    return first;
  }

  function state() {
    const { file, ...safe } = inspect();
    return safe;
  }

  function take(owner) {
    if (!validOwner(owner)) return failure('INVALID_OWNER', { acquired: false });
    try {
      if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      if (!fs.lstatSync(root).isDirectory()) return failure('INVALID_ROOT', { acquired: false });
      const id = randomUUID();
      try {
        // Only this non-recursive mkdir decides who gets the turn.
        directoryOp(() => fs.mkdirSync(dir, { mode: 0o700 }), ['EPERM', 'EACCES']);
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        const now = state();
        if (now.code) return { ...now, acquired: false };
        // The previous holder might have released between mkdir and inspect.
        return failure('LOCK_BUSY', { ...now, state: 'busy', acquired: false });
      }
      // Never erase a partial marker on error. A second caller must still stop.
      fs.writeFileSync(path.join(dir, owner + '--' + id + '.json'),
        JSON.stringify({ since: new Date().toISOString() }), { flag: 'wx', mode: 0o600 });
      return { state: 'acquired', owner, id, acquired: true };
    } catch (err) {
      return failure(ioCode(err), { state: 'busy', acquired: false });
    }
  }

  function release(owner, id) {
    const denied = code => failure(code, { state: 'unchanged', released: false });
    if (!validOwner(owner)) return denied('INVALID_OWNER');
    if (!validId(id)) return denied('INVALID_HANDLE');
    const actual = inspect();
    if (actual.code) return { ...actual, released: false };
    if (actual.state === 'free') return failure('LOCK_FREE', { state: 'free', released: false });
    if (actual.owner !== owner) return denied('OWNER_MISMATCH');
    const file = path.join(dir, owner + '--' + id + '.json');
    if (actual.file !== file) return denied('INVALID_HANDLE');
    try {
      fs.unlinkSync(file);
      // Only the caller that unlinked its matching record reaches this point.
      directoryOp(() => fs.rmdirSync(dir), ['ENOTEMPTY', 'EPERM', 'EACCES']);
      return { state: 'released', released: true };
    } catch (err) {
      return failure(ioCode(err), { state: 'busy', released: false });
    }
  }
  return { state, take, release };
}

// Diagnostics use the same redacted snapshot as status. No probes that write to disk.
function doctor() {
  const configSource = process.env.DESKTOP_TURN_DIR === undefined ? 'default' : 'DESKTOP_TURN_DIR';
  const report = { version: VERSION, platform: process.platform, configSource,
    directory: null, ageSeconds: null, recordValid: null };
  try { report.directory = dataDir(); }
  catch { return failure('INVALID_ROOT', { ...report, state: 'busy' }); }
  const snapshot = marker(report.directory).state();
  if (snapshot.since) {
    report.recordValid = true;
    const elapsed = Date.now() - Date.parse(snapshot.since);
    if (elapsed >= 0) report.ageSeconds = Math.floor(elapsed / 1000);
    else report.clockSkew = true;
  } else if (snapshot.code === 'LOCK_CORRUPTED') report.recordValid = false;
  return { ...report, ...snapshot };
}

const commands = {
  'role': 'Derive a stable role from CODEX_THREAD_ID',
  'new-role': 'Generate a random role to save for this session',
  'status': 'Check availability without reserving a turn',
  'doctor': 'Show the local directory and lock health (read-only)',
  'take <role>': 'Request one turn and keep the returned id',
  'release <role> <id>': 'Release only this turn with its matching id',
  '--version': 'Show the version'
};

function prettyHelp() {
  return [`desktop-turn v` + VERSION, 'A cooperative desktop lock for local agents.',
    '', 'Usage', '  node desktop-turn.cjs <command>', '', 'Commands',
    ...Object.entries(commands).map(([name, hint]) => '  ' + name.padEnd(23) + hint),
    '', 'First use', '  node desktop-turn.cjs doctor',
    '  node desktop-turn.cjs status',
    'Compare the directory in every agent. DESKTOP_TURN_DIR sets an absolute override.',
    'Only a successful take grants a turn. Release in finally. Locks never expire.',
    'Use --help for JSON or --help --pretty for this page.'].join('\n');
}

function main(args) {
  const [mode, owner, id] = args;
  if (mode === '--help' && owner === '--pretty' && args.length === 2) return prettyHelp();
  if (mode === '--help' && args.length === 1) {
    return { version: VERSION, commands: Object.keys(commands), directoryOverride: 'DESKTOP_TURN_DIR',
      humanHelp: '--help --pretty' };
  }
  if (mode === 'doctor' && args.length === 1) return doctor();
  if (mode === '--version' && args.length === 1) return { version: VERSION };
  if (mode === 'role' && args.length === 1) return threadRole(process.env.CODEX_THREAD_ID);
  if (mode === 'new-role' && args.length === 1) {
    return { role: 'win-' + randomBytes(12).toString('hex'), source: 'random' };
  }
  const count = { status: 1, take: 2, release: 3 };
  if (count[mode] !== args.length) return failure('USAGE');
  let lock;
  try { lock = marker(dataDir()); }
  catch { return failure('INVALID_ROOT', { state: 'busy' }); }
  if (mode === 'status') return lock.state();
  return mode === 'take' ? lock.take(owner) : lock.release(owner, id);
}

if (require.main === module) {
  const result = main(process.argv.slice(2));
  if (result.code) {
    if (process.argv[2] === 'take') result.acquired = false;
    if (process.argv[2] === 'release') result.released = false;
    process.exitCode = 2;
  }
  console.log(typeof result === 'string' ? result : JSON.stringify(result));
}

module.exports = { marker, threadRole, dataDir };
