'use strict';
// Every writer uses a fresh temporary directory, including child processes.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync, execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { marker, threadRole } = require('./desktop-turn.cjs');

if (!isMainThread) {
  const { root, signal, count, who } = workerData;
  const ready = new Int32Array(signal);
  if (Atomics.add(ready, 0, 1) + 1 === count) {
    Atomics.store(ready, 1, 1);
    Atomics.notify(ready, 1, count);
  }
  assert.notEqual(Atomics.wait(ready, 1, 0, 15000), 'timed-out');
  parentPort.postMessage(marker(root).take(who));
} else {
  runTests();
}

function runTests() {
  const source = path.join(__dirname, 'desktop-turn.cjs');
  const roles = Array.from({ length: 8 }, (_, i) => 'worker-' + i);

  function fixture(t) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-turn-test-'));
    const root = path.join(home, 'shared state');
    const dir = path.join(root, 'desktop-in-use');
    const env = { SystemRoot: process.env.SystemRoot || '', HOME: home,
      USERPROFILE: home, LOCALAPPDATA: home, DESKTOP_TURN_DIR: root, DESKTOP_TURN_LOG: '0' };
    function cli(args, expected = 0, overrides = {}) {
      const proc = spawnSync(process.execPath, [source, ...args], {
        cwd: home, windowsHide: true, encoding: 'utf8', timeout: 15000,
        env: { ...env, ...overrides }
      });
      if (proc.error) throw proc.error;
      assert.equal(proc.status, expected, args[0] + ' returned unexpected status ' + proc.stderr);
      assert.equal(proc.stderr, '');
      return JSON.parse(proc.stdout);
    }
    t.after(() => {
      // No recursive cleanup. A forgotten lock must fail the test.
      if (fs.existsSync(root)) fs.rmdirSync(root);
      assert.deepEqual(fs.readdirSync(home), []);
      fs.rmdirSync(home);
    });
    return { home, root, dir, env, cli, lock: marker(root) };
  }

  test('version, JSON help and independent identity sources', t => {
    const { cli } = fixture(t);
    assert.equal(cli(['--version']).version, require('./package.json').version);
    assert.ok(cli(['--help']).commands.includes('take <role>'));
    const key = randomUUID();
    const stable = cli(['role'], 0, { CODEX_THREAD_ID: key });
    assert.match(stable.role, /^win-[a-f0-9]{24}$/);
    assert.deepEqual(cli(['role'], 0, { CODEX_THREAD_ID: key.toUpperCase() }), stable);
    assert.equal(threadRole(key).role, stable.role);
    assert.ok(!JSON.stringify(stable).includes(key));
    assert.equal(cli(['role'], 2).code, 'INVALID_THREAD');
    assert.equal(threadRole('00000000-0000-0000-0000-000000000000').code, 'INVALID_THREAD');
    assert.equal(threadRole('../bad').code, 'INVALID_THREAD');
    const random = cli(['new-role']);
    assert.match(random.role, /^win-[a-f0-9]{24}$/);
    assert.notEqual(random.role, cli(['new-role']).role);
    const turn = cli(['take', random.role]);
    assert.equal(cli(['release', random.role, turn.id]).released, true);
  });

  test('read-only status, strict arguments and no fallback to another root', t => {
    const { cli, lock, root, home } = fixture(t);
    assert.deepEqual(cli(['status']), { state: 'free' });
    assert.equal(cli(['take'], 2).code, 'USAGE');
    assert.equal(cli(['release', 'agent'], 2).released, false);
    assert.equal(cli(['take', 'a', 'extra'], 2).acquired, false);
    assert.equal(cli(['take', '../abc'], 2).code, 'INVALID_OWNER');
    assert.equal(cli(['take', 'review'], 2, { DESKTOP_TURN_DIR: 'relative' }).code, 'INVALID_ROOT');
    assert.throws(() => marker('relative'), TypeError);
    for (const bad of [undefined, '', '1', 'a--b', 'a-', 'CAPS', 'a'.repeat(49),
      'a' + '\n', '../role', '..\\role', 'a:b', 'space here', '中文']) {
      assert.equal(lock.take(bad).code, 'INVALID_OWNER');
      assert.equal(lock.release(bad, randomUUID()).code, 'INVALID_OWNER');
    }
    assert.equal(fs.existsSync(root), false);
    const file = path.join(home, 'file');
    fs.writeFileSync(file, 'untouched');
    assert.equal(cli(['take', 'a'], 2, { DESKTOP_TURN_DIR: file }).code, 'INVALID_ROOT');
    assert.equal(fs.readFileSync(file, 'utf8'), 'untouched');
    fs.unlinkSync(file);
  });

  test('pretty help is opt-in and all other command output stays JSON', t => {
    const { cli, env, root } = fixture(t);
    assert.ok(cli(['--help']).commands.includes('doctor'));
    const p = spawnSync(process.execPath, [source, '--help', '--pretty'],
      { env, windowsHide: true, encoding: 'utf8', timeout: 15000 });
    assert.equal(p.status, 0);
    assert.match(p.stdout, /Usage[\s\S]+doctor[\s\S]+release <role> <id>/);
    assert.equal(cli(['--help', '--pretty', 'extra'], 2).code, 'USAGE');
    assert.equal(cli(['doctor', 'extra'], 2).code, 'USAGE');
    assert.equal(cli(['take', '--pretty'], 2).acquired, false);
    assert.equal(fs.existsSync(root), false);
  });

  test('doctor reports the chosen location without creating it or disclosing handles', t => {
    const { cli, root, dir, lock } = fixture(t);
    const report = cli(['doctor']);
    assert.deepEqual(report, { version: require('./package.json').version,
      platform: process.platform, configSource: 'DESKTOP_TURN_DIR', directory: root,
      state: 'free', ageSeconds: null, recordValid: null });
    const invalid = cli(['doctor'], 2, { DESKTOP_TURN_DIR: 'relative' });
    assert.equal(invalid.code, 'INVALID_ROOT');
    assert.equal(invalid.directory, null);
    assert.equal(invalid.state, 'busy');
    assert.equal(fs.existsSync(root), false);
    const h = lock.take('reader');
    const file = path.join(dir, 'reader--' + h.id + '.json');
    const stamp = fs.statSync(file).mtimeMs;
    const busy = cli(['doctor']);
    assert.equal(busy.owner, 'reader');
    assert.equal(busy.recordValid, true);
    assert.ok(Number.isInteger(busy.ageSeconds) && busy.ageSeconds >= 0);
    assert.equal(busy.since, lock.state().since);
    assert.ok(!JSON.stringify(busy).includes(h.id));
    assert.equal(fs.statSync(file).mtimeMs, stamp);
    fs.writeFileSync(file, '{"since":"2999-01-01T00:00:00.000Z"}');
    const future = cli(['doctor']);
    assert.equal(future.clockSkew, true);
    assert.equal(future.ageSeconds, null);
    assert.equal(future.state, 'busy');
    assert.equal(lock.release('reader', h.id).released, true);
  });

  test('doctor preserves incomplete and damaged markers', t => {
    const { cli, dir } = fixture(t);
    fs.mkdirSync(dir, { recursive: true });
    const empty = cli(['doctor'], 2);
    assert.equal(empty.code, 'LOCK_UNCONFIRMED');
    assert.equal(empty.recordValid, null);
    const file = path.join(dir, 'unexpected');
    fs.writeFileSync(file, 'private');
    const damaged = cli(['doctor'], 2);
    assert.equal(damaged.code, 'LOCK_CORRUPTED');
    assert.equal(damaged.recordValid, false);
    assert.equal(damaged.state, 'busy');
    assert.equal(fs.readFileSync(file, 'utf8'), 'private');
    fs.unlinkSync(file);
    fs.rmdirSync(dir);
  });

  test('8 simultaneous workers yield exactly one holder and 7 refusals', async t => {
    const { root, lock } = fixture(t);
    const signal = new SharedArrayBuffer(8);
    const runs = await Promise.all(roles.map(who => new Promise((resolve, reject) => {
      const w = new Worker(__filename, { workerData: { root, signal, count: roles.length, who } });
      let message;
      w.once('message', m => { message = m; });
      w.once('error', reject);
      w.once('exit', code => code === 0 && message ? resolve(message) : reject(Error('worker failed')));
    })));
    const success = runs.filter(x => x.acquired === true);
    assert.equal(success.length, 1);
    assert.equal(runs.filter(x => x.acquired === false && !x.id).length, roles.length - 1);
    const { owner, id } = success[0];
    assert.equal(lock.state().owner, owner);
    assert.equal(lock.take(owner).code, 'LOCK_BUSY');
    assert.equal(lock.release(owner, id).released, true);
  });

  test('two independent installs, one default directory and eight CLI processes', async t => {
    const { home, env } = fixture(t);
    delete env.DESKTOP_TURN_DIR;
    const expected = path.join(home, ...(process.platform === 'win32' ? [] :
      process.platform === 'darwin' ? ['Library', 'Application Support'] : ['.local', 'state']), 'desktop-turn');
    const scripts = ['project one', 'project two'].map(name => {
      const cwd = path.join(home, name);
      fs.mkdirSync(cwd);
      const script = path.join(cwd, 'desktop-turn.cjs');
      fs.copyFileSync(source, script, fs.constants.COPYFILE_EXCL);
      // Verify the child resolves a disposable path before letting it take anything.
      const probe = spawnSync(process.execPath, [script, 'doctor'],
        { env, cwd, windowsHide: true, encoding: 'utf8', timeout: 15000 });
      assert.equal(probe.status, 0);
      const report = JSON.parse(probe.stdout);
      assert.equal(report.directory, expected);
      assert.equal(report.configSource, 'default');
      assert.equal(fs.existsSync(expected), false);
      return script;
    });
    const results = await Promise.all(roles.map((role, i) => new Promise((resolve, reject) => {
      const script = scripts[i % 2];
      execFile(process.execPath, [script, 'take', role], {
        cwd: path.dirname(script), env, windowsHide: true, timeout: 15000
      }, (err, stdout) => {
        if (err && err.code !== 2) return reject(err);
        try {
          const result = JSON.parse(stdout);
          assert.equal(result.acquired, !err);
          if (!result.acquired) assert.equal(result.id, undefined);
          resolve(result);
        } catch (error) { reject(error); }
      });
    })));
    const wins = results.filter(r => r.acquired);
    assert.equal(wins.length, 1);
    const { owner, id } = wins[0];
    const other = scripts[1 - roles.indexOf(owner) % 2];
    const release = spawnSync(process.execPath, [other, 'release', owner, id],
      { env, cwd: path.dirname(other), windowsHide: true, encoding: 'utf8', timeout: 15000 });
    assert.equal(release.status, 0);
    assert.equal(JSON.parse(release.stdout).released, true);
    for (const file of scripts) {
      fs.unlinkSync(file);
      fs.rmdirSync(path.dirname(file));
    }
    for (let current = expected; current !== home; current = path.dirname(current)) {
      assert.equal(path.relative(home, current).startsWith('..'), false);
      fs.rmdirSync(current);
    }
  });

  test('56 cross-owner attempts, private handles and reuse of a role', t => {
    const { dir, lock } = fixture(t);
    let checks = 0;
    for (const who of roles) {
      const h = lock.take(who);
      assert.equal(h.acquired, true);
      const file = path.join(dir, who + '--' + h.id + '.json');
      assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))), ['since']);
      for (const stranger of roles.filter(r => r !== who)) {
        const busy = lock.take(stranger);
        assert.equal(busy.code, 'LOCK_BUSY');
        assert.equal(busy.owner, who);
        assert.equal(lock.release(stranger, h.id).code, 'OWNER_MISMATCH');
        assert.equal(lock.state().owner, who);
        assert.ok(!JSON.stringify([busy, lock.state()]).includes(h.id));
        checks++;
      }
      assert.equal(lock.release(who, h.id).released, true);
      const again = lock.take(who);
      assert.notEqual(again.id, h.id);
      assert.equal(lock.release(who, h.id).code, 'INVALID_HANDLE');
      assert.equal(lock.release(who, again.id).released, true);
      assert.equal(lock.release(who, again.id).code, 'LOCK_FREE');
    }
    assert.equal(checks, 56);
  });

  test('CLI honors old timestamps, rejects foreign, invalid and stale handles', t => {
    const { cli, dir } = fixture(t);
    const id = randomUUID();
    fs.mkdirSync(dir, { recursive: true });
    const name = path.join(dir, 'reader--' + id + '.json');
    fs.writeFileSync(name, JSON.stringify({ since: '2024-01-01T00:00:00.000Z' }));
    assert.equal(cli(['status']).owner, 'reader');
    assert.equal(cli(['take', 'writer'], 2).code, 'LOCK_BUSY');
    assert.equal(cli(['release', 'writer', id], 2).code, 'OWNER_MISMATCH');
    assert.equal(cli(['release', 'reader', '../'], 2).code, 'INVALID_HANDLE');
    assert.equal(cli(['release', 'reader', id]).released, true);
    const h = cli(['take', 'reader']);
    assert.equal(cli(['release', 'reader', id], 2).code, 'INVALID_HANDLE');
    assert.equal(cli(['release', 'reader', h.id]).released, true);
    assert.equal(cli(['status']).state, 'free');
  });

  test('unlink in progress blocks a turn without hiding a hard-linked record', t => {
    const { lock, dir } = fixture(t);
    const grant = lock.take('writer');
    assert.equal(grant.acquired, true);
    const stat = fs.lstatSync;
    let links = 0;
    const observation = t.mock.method(fs, 'lstatSync', (file, ...args) => {
      const info = stat(file, ...args);
      if (path.dirname(file) === dir && info?.isFile()) info.nlink = links;
      return info;
    });
    try {
      for (const [count, code] of [[0, 'LOCK_UNCONFIRMED'], [2, 'LOCK_CORRUPTED']]) {
        links = count;
        const state = lock.state();
        assert.equal(state.state, 'busy');
        assert.equal(state.code, code);
        const other = lock.take('reader');
        assert.equal(other.acquired, false);
        assert.equal(other.id, undefined);
        assert.equal(other.code, code);
        assert.equal(lock.release('writer', grant.id).released, false);
      }
    } finally {
      observation.mock.restore();
      assert.equal(lock.release('writer', grant.id).released, true);
    }
  });

  test('transient read denial stays busy and persistent denial stays visible', t => {
    const { lock } = fixture(t);
    const h = lock.take('writer');
    const deny = () => { throw Object.assign(Error('busy file'), { code: 'EPERM' }); };
    const temporary = t.mock.method(fs, 'readFileSync', deny, { times: 1 });
    const denied = lock.take('reader');
    assert.equal(denied.acquired, false);
    assert.equal(denied.code, 'LOCK_UNCONFIRMED');
    assert.equal(denied.id, undefined);
    temporary.mock.restore();
    const persistent = t.mock.method(fs, 'readFileSync', deny);
    assert.equal(lock.state().code, 'PERMISSION_DENIED');
    assert.equal(lock.release('writer', h.id).released, false);
    persistent.mock.restore();
    assert.equal(lock.release('writer', h.id).released, true);
  });

  test('Windows handoff retries only transient directory errors', { skip: process.platform !== 'win32' }, t => {
    const { root, dir, lock } = fixture(t);
    fs.mkdirSync(root);
    const fail = code => { throw Object.assign(Error('simulated handoff'), { code }); };
    const mkdir = fs.mkdirSync;
    let attempts = 0;
    const create = t.mock.method(fs, 'mkdirSync', (target, options) => {
      if (++attempts < 3) fail('EPERM');
      return mkdir(target, options);
    });
    const h = lock.take('writer');
    assert.equal(h.acquired, true);
    assert.equal(attempts, 3);
    assert.equal(lock.take('reader').code, 'LOCK_BUSY');
    assert.equal(attempts, 4); // EEXIST must never trigger a retry.
    create.mock.restore();

    const remove = t.mock.method(fs, 'rmdirSync', () => fail('ENOTEMPTY'), { times: 1 });
    assert.equal(lock.release('writer', h.id).released, true);
    remove.mock.restore();
    assert.equal(fs.existsSync(dir), false);
    const denied = t.mock.method(fs, 'mkdirSync', () => fail('EACCES'));
    assert.equal(lock.take('reader').code, 'PERMISSION_DENIED');
    assert.equal(denied.mock.callCount(), 3);
    denied.mock.restore();
    assert.equal(fs.existsSync(dir), false);
  });

  test('a foreign entry appearing during release is never removed', t => {
    const { dir, lock } = fixture(t);
    const h = lock.take('writer');
    const extra = path.join(dir, 'unexpected');
    const unlink = fs.unlinkSync;
    const race = t.mock.method(fs, 'unlinkSync', file => {
      unlink(file);
      fs.writeFileSync(extra, 'untouched');
    });
    assert.equal(lock.release('writer', h.id).released, false);
    race.mock.restore();
    assert.equal(fs.readFileSync(extra, 'utf8'), 'untouched');
    assert.equal(lock.take('reader').acquired, false);
    fs.unlinkSync(extra);
    fs.rmdirSync(dir);
  });

  test('interrupted writes and denied access fail closed', t => {
    const { lock, dir } = fixture(t);
    const write = t.mock.method(fs, 'writeFileSync', () => {
      throw Object.assign(new Error('private path'), { code: 'EACCES' });
    });
    const result = lock.take('alpha');
    write.mock.restore();
    assert.equal(result.code, 'PERMISSION_DENIED');
    assert.equal(result.acquired, false);
    assert.ok(!JSON.stringify(result).includes('private path'));
    assert.equal(lock.state().code, 'LOCK_UNCONFIRMED');
    assert.equal(lock.take('beta').acquired, false);
    assert.deepEqual(fs.readdirSync(dir), []);
    fs.rmdirSync(dir);
  });

  test('interrupted release leaves an empty marker and blocks new callers', t => {
    const { lock, dir } = fixture(t);
    const turn = lock.take('writer');
    assert.equal(turn.acquired, true);
    const remove = t.mock.method(fs, 'rmdirSync', () => {
      throw Object.assign(new Error('directory in use'), { code: 'EBUSY' });
    });
    const result = lock.release('writer', turn.id);
    remove.mock.restore();
    assert.equal(result.released, false);
    assert.equal(result.code, 'IO_ERROR');
    assert.equal(lock.state().code, 'LOCK_UNCONFIRMED');
    assert.equal(lock.take('reader').acquired, false);
    assert.deepEqual(fs.readdirSync(dir), []);
    fs.rmdirSync(dir);
  });

  test('incomplete and malformed markers block callers without cleanup', t => {
    const { dir, cli, lock } = fixture(t);
    fs.mkdirSync(dir, { recursive: true });
    const junk = path.join(dir, 'fixture');
    const token = randomUUID();
    const name = path.join(dir, 'sample--' + token + '.json');
    const deny = () => {
      assert.equal(lock.state().state, 'busy');
      assert.equal(lock.take('other').acquired, false);
      assert.equal(lock.release('sample', token).released, false);
    };
    deny();
    assert.equal(cli(['status'], 2).code, 'LOCK_UNCONFIRMED');
    fs.writeFileSync(junk, 'unknown');
    deny();
    fs.writeFileSync(name, JSON.stringify({ since: new Date().toISOString() }));
    deny();
    assert.equal(fs.readFileSync(junk, 'utf8'), 'unknown');
    fs.unlinkSync(junk);
    for (const data of ['', '{', '{}', '{"since":"unknown"}', 'a'.repeat(1025)]) {
      fs.writeFileSync(name, data);
      deny();
      assert.equal(fs.readFileSync(name, 'utf8'), data);
    }
    fs.unlinkSync(name);
    fs.rmdirSync(dir);
    fs.writeFileSync(dir, 'not a directory');
    deny();
    assert.equal(cli(['take', 'review'], 2).code, 'LOCK_CORRUPTED');
    fs.unlinkSync(dir);
    assert.equal(lock.state().state, 'free');
  });
}
