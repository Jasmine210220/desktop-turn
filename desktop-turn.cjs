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
// Waiting tickets can time out. A desktop lock never expires.
const fs = require('node:fs');
const os = require('node:os');
const { execFile, spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');
const { createHash, randomBytes, randomUUID } = require('node:crypto');

const { setTimeout: sleep } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');
const VERSION = '0.3.0';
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
  QUEUE_BUSY: 'A queued caller has priority. Yield the desktop.',
  QUEUE_INVALID: 'Unexpected queue contents. Stop and check the queue directory.',
  WAIT_TIMEOUT: 'The waiting ticket expired without a turn.',
  WAIT_CANCELLED: 'The wait was cancelled.',
  IDLE_UNKNOWN: 'Unable to verify user inactivity. Leave the desktop alone.',
  USER_ACTIVE: 'Recent input detected. Stop and release your turn.',
  FOCUS_CHANGED: 'The foreground process or window changed. Stop and release.',
  PROBE_FAILED: 'Unable to verify the foreground window and user activity.',
  STATE_UNKNOWN: 'The application did not report a known handoff state.',
  CHECK_TIMEOUT: 'The foreground check timed out. Stop and release.',
  PICKER_CANCELLED: 'The selection was cancelled. Release without retrying.',
  MODAL_OPEN: 'A new dialog requires a separate authorized turn.',
  ALREADY_HELD: 'This role already holds the lock. Do not queue behind yourself.',
  LOCK_UNCONFIRMED: 'The lock may be changing or incomplete. Stop and check status later.',
  LOCK_CORRUPTED: 'Unexpected lock contents. Stop and inspect without deleting anything.',
  PERMISSION_DENIED: 'Access denied. Check permissions on the shared data directory.',
  IO_ERROR: 'Storage error. Stop desktop actions and check status.'
};

function failure(code, fields = {}) {
  return { ...fields, code, error: messages[code] };
}

function ioCode(err) {
  if (err.code === 'QUEUE_INVALID' || err.code === 'INVALID_ROOT') return err.code;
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

function marker(root, usage = {}) {
  root = checkRoot(root);
  const dir = path.join(root, 'desktop-in-use');
  const line = path.join(root, 'desktop-queue');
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
      // On Windows, lstat can finish just after the holder unlinks the record.
      // Reject this observation without treating a handoff as persistent damage.
      if (info.nlink === 0) return blocked('LOCK_UNCONFIRMED');
      if (info.nlink !== 1) return blocked('LOCK_CORRUPTED');
      if (!info.size) return blocked('LOCK_UNCONFIRMED');
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      const since = record?.since;
      if (typeof since !== 'string' || !Number.isFinite(Date.parse(since)) ||
          new Date(since).toISOString() !== since) return blocked('LOCK_CORRUPTED');
      return { state: 'busy', owner, since, file, modified: info.mtimeMs };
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

  function state(diagnostics = false) {
    const { file, modified, ...safe } = inspect();
    if (diagnostics === true && Number.isFinite(modified)) {
      safe.lastSignalAt = new Date(modified).toISOString();
      const age = Date.now() - modified;
      safe.signalAgeSeconds = age >= 0 ? Math.floor(age / 1000) : null;
    }
    return safe;
  }

  // Publish a complete ticket by exclusively creating one empty file. Its
  // unique name is never reused, even when the line starts again at one.
  function tickets(prune = false) {
    const invalid = () => { throw Object.assign(Error(), { code: 'QUEUE_INVALID' }); };
    try {
      if (!fs.lstatSync(root).isDirectory()) throw Object.assign(Error(), { code: 'INVALID_ROOT' });
      if (!fs.lstatSync(line).isDirectory()) invalid();
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    const list = [];
    for (const name of fs.readdirSync(line)) {
      const parts = name.split('--');
      const [n, owner, until, token] = parts;
      if (parts.length !== 4 || !/^[1-9]\d{0,14}$/.test(n) || !validOwner(owner) ||
          !/^\d{13}$/.test(until) || !validId(token)) invalid();
      const file = path.join(line, name);
      try {
        const info = fs.lstatSync(file);
        if (!info.isFile() || info.size !== 0) invalid();
        if (Number(until) <= Date.now()) {
          if (prune) fs.unlinkSync(file);
          continue;
        }
      } catch (err) {
        if (err.code === 'ENOENT') continue; // A waiter left during the scan.
        throw err;
      }
      list.push({ number: Number(n), owner, token, file });
    }
    // Concurrent registrations can see the same tail. Resolve ties identically.
    return list.sort((a, b) => a.number - b.number || (a.token < b.token ? -1 : 1));
  }

  function queue() {
    try { return { waiting: tickets().map(({ owner }) => owner) }; }
    catch (err) { return failure(ioCode(err)); }
  }

  function take(owner) {
    if (!validOwner(owner)) return failure('INVALID_OWNER', { acquired: false });
    try {
      const first = tickets(true)[0];
      if (first) return failure('QUEUE_BUSY', { state: 'busy', acquired: false, next: first.owner });
    } catch (err) { return failure(ioCode(err), { acquired: false }); }
    return acquire(owner);
  }

  async function wait(owner, { timeoutMs = 60000, signal, quietDelay } = {}) {
    const denied = code => failure(code, { acquired: false });
    if (!validOwner(owner)) return denied('INVALID_OWNER');
    if (quietDelay !== undefined && typeof quietDelay !== 'function') return denied('IDLE_UNKNOWN');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000) return denied('USAGE');
    if (signal?.aborted) return denied('WAIT_CANCELLED');
    const end = performance.now() + timeoutMs;
    const expires = Date.now() + timeoutMs;
    const expired = () => performance.now() >= end || Date.now() >= expires;
    let mine, result;
    try {
      const initial = state();
      if (initial.code && initial.code !== 'LOCK_UNCONFIRMED') return denied(initial.code);
      if (initial.owner === owner) return denied('ALREADY_HELD');
      if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      if (!fs.lstatSync(root).isDirectory()) return denied('INVALID_ROOT');
      try { fs.mkdirSync(line, { mode: 0o700 }); }
      catch (err) { if (err.code !== 'EEXIST') throw err; }
      const tail = tickets(true).at(-1);
      const number = (tail?.number || 0) + 1;
      if (number >= 1e15) return denied('QUEUE_INVALID');
      const file = path.join(line, [number, owner, expires, randomUUID()].join('--'));
      fs.writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
      mine = file;
      let uncertain = 0;
      for (;;) {
        if (signal?.aborted) { result = denied('WAIT_CANCELLED'); break; }
        if (expired()) { result = denied('WAIT_TIMEOUT'); break; }
        const pending = tickets(true);
        if (!pending.some(ticket => ticket.file === mine)) {
          result = denied(expired() ? 'WAIT_TIMEOUT' : 'QUEUE_INVALID');
          break;
        }
        if (pending[0].file !== mine) {
          usage.blockedBy ||= pending[0].owner;
        } else {
          const current = state();
          if (current.owner === owner) { result = denied('ALREADY_HELD'); break; }
          if (current.code === 'LOCK_UNCONFIRMED' && ++uncertain <= 2) {
            // Allow two read-only rechecks during a handoff.
          } else if (current.code) { result = denied(current.code); break; }
          else if (current.state === 'free') {
            if (quietDelay !== undefined) {
              // Only the head samples user activity. Keep its place, not the desktop.
              const budget = Math.ceil(end - performance.now());
              if (budget <= 0) { result = denied('WAIT_TIMEOUT'); break; }
              let delay;
              try { delay = await quietDelay(signal, Math.min(5000, budget)); }
              catch { delay = null; }
              if (signal?.aborted) { result = denied('WAIT_CANCELLED'); break; }
              if (expired()) { result = denied('WAIT_TIMEOUT'); break; }
              if (!Number.isInteger(delay) || delay < 0 || delay > 10000) {
                result = denied('IDLE_UNKNOWN'); break;
              }
              if (delay > 0) {
                usage.waitedForIdle = true;
                await sleep(Math.min(Math.max(1, end - performance.now()), delay), undefined, { signal });
                continue;
              }
              // The probe is asynchronous. Recheck our ticket and the marker.
              const live = tickets(true);
              if (!live.some(ticket => ticket.file === mine)) {
                result = denied(expired() ? 'WAIT_TIMEOUT' : 'QUEUE_INVALID'); break;
              }
              if (live[0].file !== mine || state().state !== 'free') continue;
            }
            if (expired()) { result = denied('WAIT_TIMEOUT'); break; }
            result = acquire(owner);
            if (result.acquired || result.code !== 'LOCK_BUSY') break;
          } else {
            uncertain = 0;
            usage.blockedBy ||= current.owner;
          }
          if (result?.code === 'LOCK_BUSY') usage.blockedBy ||= result.owner;
        }
        await sleep(Math.min(200, Math.max(1, end - performance.now())), undefined, { signal });
      }
    } catch (err) {
      result = denied(err.name === 'AbortError' ? 'WAIT_CANCELLED' : ioCode(err));
    } finally {
      if (mine) {
        try { fs.unlinkSync(mine); }
        catch (err) {
          // Never lose the only release credential because ticket cleanup failed.
          if (err.code !== 'ENOENT' && result) result.queueWarning = ioCode(err);
        }
      }
    }
    return result;
  }

  function acquire(owner) {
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

  // Always compare the acquisition ID as well as the role. A role can be reused.
  function ownership(owner, id) {
    if (!validOwner(owner)) return 'INVALID_OWNER';
    if (!validId(id)) return 'INVALID_HANDLE';
    const actual = inspect();
    if (actual.code) return actual.code;
    if (actual.state === 'free') return 'LOCK_FREE';
    if (actual.owner !== owner) return 'OWNER_MISMATCH';
    if (actual.file !== path.join(dir, owner + '--' + id + '.json')) return 'INVALID_HANDLE';
    return actual;
  }

  // A heartbeat only updates metadata on this turn's existing file. No expiry.
  function heartbeat(owner, id) {
    const denied = code => failure(code, { ok: false });
    const actual = ownership(owner, id);
    if (typeof actual === 'string') return denied(actual);
    try {
      const fd = fs.openSync(actual.file, fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW || 0));
      try {
        const info = fs.fstatSync(fd);
        const current = fs.lstatSync(actual.file);
        if (!current.isFile() || info.nlink !== 1 || info.dev !== current.dev || info.ino !== current.ino)
          return denied('LOCK_UNCONFIRMED');
        fs.futimesSync(fd, info.atime, new Date());
      } finally { fs.closeSync(fd); }
      const latest = ownership(owner, id);
      return typeof latest === 'string' ? denied(latest) : { ok: true };
    } catch (err) { return denied(ioCode(err)); }
  }

  function guard(owner, id, target, options) {
    return observe(() => ownership(owner, id), target, options, false);
  }

  function settle(owner, id, target, options) {
    return observe(() => ownership(owner, id), target, options, true);
  }

  function release(owner, id) {
    const actual = ownership(owner, id);
    if (typeof actual === 'string') {
      const state = actual === 'LOCK_FREE' ? 'free' :
        ['INVALID_OWNER', 'INVALID_HANDLE', 'OWNER_MISMATCH'].includes(actual) ? 'unchanged' : 'busy';
      return failure(actual, { state, released: false });
    }
    try {
      fs.unlinkSync(actual.file);
      // Only the caller that unlinked its matching record reaches this point.
      directoryOp(() => fs.rmdirSync(dir), ['ENOTEMPTY', 'EPERM', 'EACCES']);
      const elapsed = Date.now() - Date.parse(actual.since);
      if (elapsed >= 0) usage.heldMs = elapsed;
      return { state: 'released', released: true };
    } catch (err) {
      return failure(ioCode(err), { state: 'busy', released: false });
    }
  }
  return { state, take, release, wait, queue, guard, settle, heartbeat };
}

// Diagnostics use the same redacted snapshot as status. No probes that write to disk.
function doctor() {
  const configSource = process.env.DESKTOP_TURN_DIR === undefined ? 'default' : 'DESKTOP_TURN_DIR';
  const report = { version: VERSION, platform: process.platform, configSource,
    directory: null, ageSeconds: null, recordValid: null };
  try { report.directory = dataDir(); }
  catch { return failure('INVALID_ROOT', { ...report, state: 'busy' }); }
  const snapshot = marker(report.directory).state(true);
  if (snapshot.since) {
    report.recordValid = true;
    const elapsed = Date.now() - Date.parse(snapshot.since);
    if (elapsed >= 0) report.ageSeconds = Math.floor(elapsed / 1000);
    else report.clockSkew = true;
  } else if (snapshot.code === 'LOCK_CORRUPTED') report.recordValid = false;
  return { ...report, ...snapshot };
}

// A target is supplied by the caller's automation adapter, never inferred
// from whichever window happens to be on top. Keep HWNDs lossless as strings.
function validTarget(t) {
  return Number.isInteger(t?.pid) && t.pid > 0 && t.pid <= 0xffffffff &&
    typeof t.hwnd === 'string' && /^[1-9]\d{0,19}$/.test(t.hwnd) &&
    BigInt(t.hwnd) <= 0xffffffffffffffffn;
}

// Both callbacks are observations only. The caller owns the entire turn,
// including cleanup on error, cancellation, a new modal or a user takeover.
async function observe(ownership, target, options = {}, settling) {
  const denied = code => failure(code, { ok: false });
  if (!validTarget(target) || !options || typeof options !== 'object') return denied('USAGE');
  const { pid, hwnd } = target;
  if (options.fromWindow !== undefined && (!settling || !validTarget(options.fromWindow)))
    return denied('USAGE');
  let closing = options.fromWindow && { pid: options.fromWindow.pid, hwnd: options.fromWindow.hwnd };
  let closingUntil;
  const { readState, signal, timeoutMs = 5000, stableMs = settling ? 250 : 0, pollMs = 75 } = options;
  let { probe } = options;
  if ((settling && typeof readState !== 'function') ||
      (probe !== undefined && typeof probe !== 'function') ||
      (signal !== undefined && !(signal instanceof AbortSignal)) ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000 ||
      !Number.isInteger(pollMs) || pollMs < 10 || pollMs > 500 ||
      !Number.isInteger(stableMs) || stableMs < (settling ? 1 : 0) || stableMs > 2000)
    return denied('USAGE');

  const controller = new AbortController();
  const end = performance.now() + timeoutMs;
  const stop = () => controller.abort();
  const timer = setTimeout(stop, timeoutMs);
  const interrupted = new Promise(resolve =>
    controller.signal.addEventListener('abort', () => resolve(null), { once: true }));
  signal?.addEventListener('abort', stop, { once: true });

  function checkpoint() {
    if (signal?.aborted) throw 'WAIT_CANCELLED';
    if (controller.signal.aborted || performance.now() >= end) throw 'CHECK_TIMEOUT';
    const current = ownership();
    if (typeof current === 'string') throw current;
    if (performance.now() >= end) throw 'CHECK_TIMEOUT';
  }

  async function read(fn, error) {
    checkpoint();
    let value;
    try { value = await Promise.race([fn(controller.signal), interrupted]); }
    catch { checkpoint(); throw error; }
    checkpoint();
    return value;
  }

  async function checkWindow(state = 'pending') {
    const current = await read(probe, 'PROBE_FAILED');
    if (current?.idle === false) throw 'USER_ACTIVE';
    if (current?.idle !== true || !validTarget(current)) throw 'PROBE_FAILED';
    if (current.pid === pid && current.hwnd === hwnd) {
      closing = null; // Returning to the old picker would be a new focus change.
      return;
    }
    if (closing && state === 'pending' && closing.pid === current.pid && closing.hwnd === current.hwnd) {
      closingUntil ??= performance.now() + 500;
      if (performance.now() < closingUntil) return;
    }
    throw 'FOCUS_CHANGED';
  }

  // A slow app must not prevent us from noticing a user takeover. Keep
  // at most one read in flight, and never repeat the original UI action.
  async function checkApp() {
    const pending = read(readState, 'STATE_UNKNOWN');
    const tick = Symbol();
    for (;;) {
      const state = await Promise.race([pending, sleep(pollMs, tick, { signal: controller.signal })]);
      if (state !== tick) return state;
      await checkWindow();
    }
  }

  try {
    checkpoint();
    if (!probe) probe = windowsProbe(controller.signal);
    if (!probe) return denied('PROBE_FAILED');
    if (settling) await checkWindow();
    let stableSince;
    for (;;) {
      const state = settling ? await checkApp() : 'accepted';
      if (state === 'cancelled') return denied('PICKER_CANCELLED');
      if (state === 'modal') return denied('MODAL_OPEN');
      if (state !== 'accepted' && state !== 'pending') return denied('STATE_UNKNOWN');
      // A delayed app response may have outlived the original target.
      await checkWindow(state);
      checkpoint();
      const now = performance.now();
      if (now >= end) return denied('CHECK_TIMEOUT');
      if (state === 'pending') stableSince = undefined;
      else {
        stableSince ??= now;
        if (now - stableSince >= stableMs) return { ok: true };
      }
      await sleep(pollMs, undefined, { signal: controller.signal });
    }
  } catch (err) {
    if (signal?.aborted) return denied('WAIT_CANCELLED');
    if (controller.signal.aborted || performance.now() >= end) return denied('CHECK_TIMEOUT');
    return denied(typeof err === 'string' && Object.hasOwn(messages, err) ? err : 'PROBE_FAILED');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    stop();
  }
}

// Only Windows interactive sessions have a built-in probe. No titles, keys,
// pointer positions or clipboard data leave the OS.
const windowsQuery = String.raw`
$ErrorActionPreference = 'Stop'
if (-not [Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) { exit 2 }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TurnIdle {
  [StructLayout(LayoutKind.Sequential)] struct LastInput { public uint cbSize, time; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  public static string Sample() {
    var w = GetForegroundWindow();
    uint pid;
    if (w == IntPtr.Zero || GetWindowThreadProcessId(w, out pid) == 0 || pid == 0)
      throw new InvalidOperationException();
    uint delay = Remaining();
    if (w != GetForegroundWindow()) throw new InvalidOperationException();
    return pid + " " + w.ToInt64() + " " + delay;
  }
  public static uint Remaining() {
    var info = new LastInput { cbSize = (uint)Marshal.SizeOf(typeof(LastInput)) };
    if (!GetLastInputInfo(ref info)) throw new InvalidOperationException();
    uint age = unchecked((uint)Environment.TickCount - info.time);
    if (age >= 0x80000000) throw new InvalidOperationException();
    return age >= 10000 ? 0U : 10000U - age;
  }
}
'@
`;

function windowsShell() {
  if (process.platform !== 'win32' || !process.env.SystemRoot || !path.isAbsolute(process.env.SystemRoot))
    return null;
  return path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
}

function windowsQuietDelay(signal, timeout = 5000) {
  const exe = windowsShell();
  if (!exe) return null;
  const query = windowsQuery + '[TurnIdle]::Remaining()';
  return new Promise(resolve => {
    execFile(exe, ['-NoProfile', '-NonInteractive', '-Command', query], {
      windowsHide: true, encoding: 'utf8', signal, timeout
    }, (err, output) => {
      const value = output?.trim();
      resolve(!err && /^\d{1,5}$/.test(value) && Number(value) <= 10000 ? Number(value) : null);
    });
  });
}

// One short-lived child per check, even when settling needs several samples.
// Each line requests a fresh observation. No cached foreground data.
function windowsProbe(signal) {
  const exe = windowsShell();
  if (!exe) return null;
  const query = windowsQuery +
    "while ([Console]::ReadLine() -eq 'sample') { [Console]::WriteLine([TurnIdle]::Sample()) }";
  const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-Command', query], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
  });
  const lines = createInterface({ input: child.stdout });
  let pending, closed = false;
  function close() {
    if (closed) return;
    closed = true;
    pending?.(null);
    lines.close();
    child.stdin.destroy();
    child.kill();
  }
  signal.addEventListener('abort', close, { once: true });
  for (const stream of [child, child.stdin, lines]) stream.on('error', close);
  child.on('close', close);
  lines.on('line', line => {
    const match = /^(\d{1,10}) (\d{1,20}) (\d{1,5})$/.exec(line);
    if (!pending || !match || Number(match[3]) > 10000) return close();
    pending({ pid: Number(match[1]), hwnd: match[2], idle: match[3] === '0' });
    pending = null;
  });
  return () => new Promise(resolve => {
    if (closed || pending) return resolve(null);
    pending = resolve;
    child.stdin.write('sample\n');
  });
}

// CLI diagnostics are scoped to the same private directory as the lock.
function usageLog(root) {
  const dir = path.join(root, 'usage');
  const retain = 14;
  const cap = 2 * 1024 * 1024;
  const outcomes = new Set(['acquired', 'released', 'LOCK_BUSY', 'QUEUE_BUSY', 'WAIT_TIMEOUT',
    'WAIT_CANCELLED', 'IDLE_UNKNOWN', 'ALREADY_HELD', 'LOCK_UNCONFIRMED', 'LOCK_CORRUPTED', 'LOCK_FREE',
    'QUEUE_INVALID', 'OWNER_MISMATCH', 'INVALID_HANDLE', 'INVALID_ROOT', 'IO_ERROR', 'PERMISSION_DENIED']);
  const day = (time, back = 0) => {
    const d = new Date(time);
    d.setDate(d.getDate() - back);
    return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
  };
  const fileFor = date => path.join(dir, 'turn-' + date + '.jsonl');
  const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
  const safeFile = info => info?.isFile() && info.nlink === 1;
  const duration = x => Number.isSafeInteger(x) && x >= 0;

  // Allow-list fields on both write and read. No arguments, tokens or free text.
  function select(row) {
    if (!row || !duration(row.at) || row.at > 8640000000000000 ||
        !validOwner(row.role) ||
        !['take', 'wait', 'foreground', 'release'].includes(row.action) || !outcomes.has(row.result)) return null;
    const event = { at: row.at, role: row.role, action: row.action, result: row.result };
    if ((row.action === 'wait' || row.action === 'foreground') && duration(row.waitMs)) event.waitMs = row.waitMs;
    if (row.action === 'foreground' && row.waitedForIdle === true) event.waitedForIdle = true;
    if (row.result === 'released' && duration(row.heldMs)) event.heldMs = row.heldMs;
    if (validOwner(row.blockedBy)) event.blockedBy = row.blockedBy;
    if (outcomes.has(row.queueWarning)) event.queueWarning = row.queueWarning;
    return event;
  }

  function record(row) {
    const event = select(row);
    if (!event || !stat(root)?.isDirectory()) return;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!stat(dir)?.isDirectory()) return;
    const file = fileFor(day(event.at));
    const before = stat(file);
    if (before && (!safeFile(before) || before.size >= cap)) return;
    const fd = fs.openSync(file, 'a', 0o600);
    try {
      const info = fs.fstatSync(fd);
      if (!safeFile(info) || info.size >= cap) return;
      // One append per completed command. Never rewrite a file during handoff.
      fs.writeSync(fd, JSON.stringify(event) + '\n');
    } finally { fs.closeSync(fd); }
    if (!before) {
      const oldest = day(event.at, retain - 1);
      for (const name of fs.readdirSync(dir)) {
        const match = /^turn-(\d{4}-\d\d-\d\d)\.jsonl$/.exec(name);
        if (!match || match[1] >= oldest) continue;
        const expired = fileFor(match[1]);
        if (safeFile(stat(expired))) fs.unlinkSync(expired);
      }
    }
  }

  function add(row, e) {
    if (e.action === 'release') {
      if (e.result === 'released') row.released++;
      else row.releaseErrors++;
    } else {
      row.requests++;
      if (e.result === 'acquired') row.acquired++;
      if (e.action === 'wait' || e.action === 'foreground') {
        if (e.action === 'foreground') row.foregroundCalls++;
        if (e.waitedForIdle) row.idleWaits++;
        row.waitCalls++;
        if (e.blockedBy) row.queued++;
      }
      if (e.blockedBy) {
        row.conflicts++;
        row.blockedBy[e.blockedBy] = (row.blockedBy[e.blockedBy] || 0) + 1;
      }
      if (e.result === 'WAIT_TIMEOUT') row.timeouts++;
      if (e.result === 'WAIT_CANCELLED') row.cancelled++;
    }
    if (e.queueWarning) row.queueWarnings++;
    if (e.result !== 'released' && e.result !== 'acquired')
      row.failures[e.result] = (row.failures[e.result] || 0) + 1;
    for (const [field, key] of [['heldMs', 'hold'], ['waitMs', 'wait']]) {
      if (!duration(e[field])) continue;
      const sample = row[key];
      sample.count++;
      sample.totalMs += e[field];
      sample.maxMs = Math.max(sample.maxMs, e[field]);
      sample.avgMs = Math.round(sample.totalMs / sample.count);
    }
  }

  function report(mode, size) {
    const now = Date.now(), days = mode === 'stats' ? size : retain;
    const bounds = { from: day(now, days - 1), through: day(now), retentionDays: retain,
      skipped: 0, cappedDays: [], unavailableDays: [] };
    const byRole = new Map(), recent = [];
    const parent = stat(root);
    if (parent && !parent.isDirectory()) throw Error('Invalid usage root');
    const info = stat(dir);
    if (info && !info.isDirectory()) throw Error('Invalid usage directory');
    for (let back = 0; info && back < days; back++) {
      const date = day(now, back), file = fileFor(date);
      let lines;
      try {
        const meta = stat(file);
        if (!meta) continue;
        if (!safeFile(meta) || meta.size > cap + 65536) throw Error('Invalid usage file');
        if (meta.size >= cap) bounds.cappedDays.push(date);
        lines = fs.readFileSync(file, 'utf8').split('\n');
      } catch { bounds.unavailableDays.push(date); continue; }
      for (const line of lines) {
        if (!line) continue;
        let event;
        try { event = select(JSON.parse(line)); } catch {}
        if (!event || day(event.at) !== date) { bounds.skipped++; continue; }
        if (mode === 'history') { recent.push(event); continue; }
        if (!byRole.has(event.role)) byRole.set(event.role, {
          role: event.role, requests: 0, acquired: 0, waitCalls: 0, foregroundCalls: 0, idleWaits: 0, queued: 0, conflicts: 0,
          timeouts: 0, cancelled: 0, released: 0, releaseErrors: 0, queueWarnings: 0,
          wait: { count: 0, totalMs: 0, maxMs: 0, avgMs: null },
          hold: { count: 0, totalMs: 0, maxMs: 0, avgMs: null },
          blockedBy: Object.create(null), failures: Object.create(null)
        });
        add(byRole.get(event.role), event);
      }
      if (mode === 'history' && recent.length >= size) break;
    }
    if (mode === 'history') {
      const events = recent.reverse().sort((a, b) => b.at - a.at).slice(0, size);
      return { ...bounds, events: events.map(e => ({ ...e, at: new Date(e.at).toISOString() })) };
    }
    return { ...bounds, roles: [...byRole.values()].sort((a, b) => b.requests - a.requests) };
  }
  return { record, report };
}

const commands = {
  'foreground <role> [seconds]': 'Queue until the user is idle for 10s (Windows, default 300s)',
  'guard <role> <id> <pid> <hwnd> [stable-ms]': 'Check ownership, input and expected window (Windows)',
  'heartbeat <role> <id>': 'Record a sign of activity for diagnostics only',
  'idle': 'Check user inactivity in this Windows session',
  'role': 'Derive a stable role from CODEX_THREAD_ID',
  'new-role': 'Generate a random role to save for this session',
  'status': 'Check availability without reserving a turn',
  'doctor': 'Show the local directory and lock health (read-only)',
  'take <role>': 'Try once without waiting or checking user input',
  'wait <role> [seconds]': 'Queue for a turn (default 60 seconds, maximum 300)',
  'queue': 'List waiting roles in order without reserving a turn',
  'stats [days]': 'Local usage by role for 1-14 calendar days (default 14)',
  'history [count]': 'Last 1-100 local events (default 10)',
  'release <role> <id>': 'Release only this turn with its matching id',
  '--version': 'Show the version'
};

function prettyHelp() {
  return [`desktop-turn v` + VERSION, 'A cooperative desktop lock for local agents.',
    '', 'Usage', '  node desktop-turn.cjs <command>', '', 'Commands',
    ...Object.entries(commands).map(([name, hint]) => '  ' + name.padEnd(43) + '  ' + hint),
    '', 'First use', '  node desktop-turn.cjs doctor',
    'Compare the directory in every agent. DESKTOP_TURN_DIR sets an absolute override.',
    'Use foreground on Windows. Elsewhere, supply your own user check with wait.',
    'Use guard before input. Supply a trusted decimal PID and HWND, never a guessed target.',
    'If a check fails, stop and release. Heartbeats cannot transfer ownership.',
    'Release in finally. Locks never expire. DESKTOP_TURN_LOG=0 disables usage writes.',
    'Use --help for JSON or --help --pretty for this page.'].join('\n');
}

async function main(args, signal, usage, quietDelay) {
  const [mode, owner, id] = args;
  if (mode === 'idle' && args.length === 1) {
    let delay;
    try { delay = quietDelay && await quietDelay(signal); }
    catch { delay = null; }
    if (!Number.isInteger(delay) || delay < 0 || delay > 10000)
      return failure('IDLE_UNKNOWN', { idle: null });
    return { idle: delay === 0, thresholdSeconds: 10 };
  }
  if (mode === 'stats' || mode === 'history') {
    const limit = mode === 'stats' ? 14 : 100;
    if (args.length > 2 || (owner !== undefined &&
        (!/^[1-9]\d{0,2}$/.test(owner) || Number(owner) > limit))) return failure('USAGE');
    let root;
    try { root = dataDir(); } catch { return failure('INVALID_ROOT'); }
    try { return usageLog(root).report(mode, Number(owner || (mode === 'stats' ? 14 : 10))); }
    catch { return failure('IO_ERROR'); }
  }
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
  const count = { status: 1, queue: 1, take: 2, release: 3, heartbeat: 3 };
  if (mode === 'wait' || mode === 'foreground') {
    if (args.length !== 2 && !(args.length === 3 && /^[1-9]\d{0,2}$/.test(id) && Number(id) <= 300))
      return failure('USAGE');
  } else if (mode === 'guard') {
    if ((args.length !== 5 && args.length !== 6) || !/^[1-9]\d{0,9}$/.test(args[3]) ||
        (args.length === 6 && !/^(0|[1-9]\d{0,3})$/.test(args[5]))) return failure('USAGE');
  } else if (count[mode] !== args.length) return failure('USAGE');
  let lock;
  try { lock = marker(dataDir(), usage); }
  catch { return failure('INVALID_ROOT', { state: 'busy' }); }
  if (mode === 'status') return lock.state();
  if (mode === 'queue') return lock.queue();
  if (mode === 'heartbeat') return lock.heartbeat(owner, id);
  if (mode === 'guard') {
    return lock.guard(owner, id, { pid: Number(args[3]), hwnd: args[4] },
      { signal, stableMs: Number(args[5] || 0) });
  }
  if (mode === 'foreground') {
    if (!validOwner(owner)) return failure('INVALID_OWNER');
    if (typeof quietDelay !== 'function') return failure('IDLE_UNKNOWN');
    return lock.wait(owner, { timeoutMs: Number(id || 300) * 1000, signal, quietDelay });
  }
  if (mode === 'wait') return lock.wait(owner, { timeoutMs: Number(id || 60) * 1000, signal });
  return mode === 'take' ? lock.take(owner) : lock.release(owner, id);
}

function runCli() {
  const quietDelay = process.platform === 'win32' ? windowsQuietDelay : undefined;
  const controller = new AbortController();
  if (['foreground', 'wait', 'guard'].includes(process.argv[2])) {
    for (const event of ['SIGINT', 'SIGTERM']) process.once(event, () => controller.abort());
  }
  const usage = {};
  const start = performance.now();
  main(process.argv.slice(2), controller.signal, usage, quietDelay).then(result => {
    if (result.code) {
      if (['take', 'wait', 'foreground'].includes(process.argv[2])) result.acquired = false;
      if (process.argv[2] === 'release') result.released = false;
      if (['guard', 'heartbeat'].includes(process.argv[2])) result.ok = false;
      process.exitCode = 2;
    }
    const [action, role] = process.argv.slice(2, 4);
    const at = Date.now();
    const duration = Math.round(performance.now() - start);
    console.log(typeof result === 'string' ? result : JSON.stringify(result));
    // A diagnostic failure must never change a grant, release or exit status.
    if (process.env.DESKTOP_TURN_LOG === '0') return;
    if (!['take', 'wait', 'foreground', 'release'].includes(action) || !validOwner(role) || result.code === 'USAGE') return;
    try {
      const event = { at, role, action, result: result.code || result.state };
      if (action === 'wait' || action === 'foreground') event.waitMs = duration;
      if (usage.waitedForIdle) event.waitedForIdle = true;
      if (usage.heldMs !== undefined) event.heldMs = usage.heldMs;
      const other = usage.blockedBy || (result.code === 'QUEUE_BUSY' ? result.next :
        result.code === 'LOCK_BUSY' ? result.owner : undefined);
      if (validOwner(other)) event.blockedBy = other;
      if (result.queueWarning) event.queueWarning = result.queueWarning;
      usageLog(dataDir()).record(event);
    } catch { /* Best effort only. Never retry a desktop action. */ }
  });
}

if (require.main === module) runCli();
module.exports = { marker, threadRole, dataDir };
