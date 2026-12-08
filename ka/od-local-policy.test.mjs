// node --test ka/od-local-policy.test.mjs — INC-1023 regression cases for od-local.mjs (KA-PC launcher/watchdog).
// Each integration case first proves its red side is real on this machine (the old launch path fails), then that the new one holds.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  describeDaemonExit, parseWmiCreateOutput, RESTART_DELAY_CAP_MS, restartDelayMs, sanitizeNodeOptions, windowsCommandLine,
  wmiCreateScript, isStaleStampRefusal, carriesStamp, sidecarStampArgs, staleStampAction, STALE_STAMP_MIN_AGE_MS,
} from './od-local-policy.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const STORE = join(ROOT, 'node_modules', '.pnpm');
const isWin = process.platform === 'win32';

test('sanitizeNodeOptions drops preload and loader flags in both spellings and keeps the rest', () => {
  const r = sanitizeNodeOptions(
    '--import=file:///D:/work/ventures/agent-core/tools/cutover/no-symlink.ts --max-old-space-size=8192 '
    + '--require "C:/x y/pre.cjs" -r ./a.cjs --loader tsx --experimental-loader=ts-node/esm --no-warnings',
  );
  assert.equal(r.value, '--max-old-space-size=8192 --no-warnings');
  assert.deepEqual(r.stripped, [
    '--import=file:///D:/work/ventures/agent-core/tools/cutover/no-symlink.ts',
    '--require C:/x y/pre.cjs',
    '-r ./a.cjs',
    '--loader tsx',
    '--experimental-loader=ts-node/esm',
  ]);
  assert.deepEqual(sanitizeNodeOptions(undefined), { value: '', stripped: [] });
  assert.deepEqual(sanitizeNodeOptions('--max-old-space-size=4096'), { value: '--max-old-space-size=4096', stripped: [] });
});

test('restart backoff is capped and never gives up (old watchdog paused 30 min after 3 failures)', () => {
  assert.equal(restartDelayMs(0), 0);
  let total = 0;
  for (let failures = 1; failures <= 1000; failures += 1) {
    const d = restartDelayMs(failures);
    assert.ok(d > 0 && d <= RESTART_DELAY_CAP_MS, `failure ${failures}: delay ${d}`);
    if (failures <= 6) total += d;
  }
  assert.equal(RESTART_DELAY_CAP_MS, 5 * 60_000);
  // Six failed attempts in a row are retried within ~14 min; the old policy was silent for 30 min after the third.
  assert.ok(total < 15 * 60_000, `first six delays sum ${total}`);
});

test('describeDaemonExit names the exit code and the launch error from the real INC-1023 log shapes', () => {
  const killed = describeDaemonExit([
    '[od] workspace-resources (plugin) refresh error: Error: authoritative Team resource listing is unavailable',
    '[sidecar-supervisor] daemon target pid 94904 exited code=3221226324 signal=null at 2026-12-08T09:32:23.917Z',
  ].join('\n'));
  assert.equal(killed.exitCode, 3221226324);
  assert.match(killed.meaning, /0xC000013A/);
  const esm = describeDaemonExit([
    '[sidecar-supervisor] daemon target pid 94904 exited code=3221226324 signal=null at 2026-12-08T09:32:23.917Z',
    '',
    '[tools-dev] launching daemon at 2026-12-08T09:33:06.514Z',
    'D:\\work\\agents\\open-design\\node_modules\\.pnpm\\htmlparser2@10.1.0\\node_modules\\htmlparser2\\src\\Parser.ts:2',
    'import { fromCodePoint } from "entities/decode";',
    '         ^',
    "SyntaxError: The requested module 'entities/decode' does not provide an export named 'fromCodePoint'",
    '    at #asyncInstantiate (node:internal/modules/esm/module_job:455:21)',
    '[sidecar-supervisor] daemon target pid 11020 exited code=1 signal=null at 2026-12-08T09:33:45.647Z',
  ].join('\r\n'));
  assert.equal(esm.exitCode, 1);
  assert.match(esm.error, /^SyntaxError: The requested module 'entities\/decode'/);
  assert.deepEqual(describeDaemonExit('nothing here'), { exitCode: null, meaning: null, error: null });
});

test('windowsCommandLine and wmiCreateScript quote paths with spaces and force a hidden window', () => {
  assert.equal(windowsCommandLine(['C:/Program Files/nodejs/node.exe', 'a b', 'plain', 'q"x']),
    '"C:/Program Files/nodejs/node.exe" "a b" plain "q\\"x"');
  const ps = wmiCreateScript(['C:/n/node.exe', "D:/it's/od-local.mjs"], 'D:/work');
  assert.match(ps, /ShowWindow=\[uint16\]0/);
  assert.match(ps, /CommandLine='C:\/n\/node.exe D:\/it''s\/od-local.mjs'/);
  assert.equal(parseWmiCreateOutput('0 1234'), 1234);
  assert.equal(parseWmiCreateOutput('9 0'), null);
});

/** Newest entities copy in the store: what agent-core's no-symlink.ts hands a bare `entities/decode` import. */
function newestEntities() {
  const v = readdirSync(STORE).filter((e) => /^entities@\d/.test(e)).sort((a, b) => {
    const pa = a.slice(9).split('.').map(Number); const pb = b.slice(9).split('.').map(Number);
    return (pb[0] - pa[0]) || (pb[1] - pa[1]) || (pb[2] - pa[2]);
  })[0];
  return join(STORE, v, 'node_modules', 'entities');
}

const htmlparser2Dir = () => {
  const v = readdirSync(STORE).find((e) => e.startsWith('htmlparser2@10.'));
  return v ? join(STORE, v, 'node_modules', 'htmlparser2') : null;
};

test('INC-1023 cause 2: a caller preload that resolves to the newest store copy breaks htmlparser2; the sanitized env loads it',
  { skip: !existsSync(STORE) || !htmlparser2Dir() ? 'workspace not installed' : false }, () => {
    const entities = newestEntities();
    const decode = JSON.parse(readFileSync(join(entities, 'package.json'), 'utf8')).exports['./decode'];
    const decodeFile = join(entities, typeof decode === 'string' ? decode : (decode.import?.default ?? decode.default));
    if (/export \{[^}]*\bfromCodePoint\b/.test(readFileSync(decodeFile, 'utf8'))) {
      return; // newest entities still exports fromCodePoint: the failure mode cannot occur with this lockfile
    }
    const dir = mkdtempSync(join(tmpdir(), 'od-local-inc1023-'));
    try {
      // Same contract as agent-core tools/cutover/no-symlink.ts for this specifier: newest version in the importer's store.
      const hook = join(dir, 'newest-store-hook.mjs');
      writeFileSync(hook, [
        "import { registerHooks } from 'node:module';",
        `const target = ${JSON.stringify(pathToFileURL(decodeFile).href)};`,
        "registerHooks({ resolve(spec, ctx, next) { return spec === 'entities/decode' ? { url: target, shortCircuit: true } : next(spec, ctx); } });",
      ].join('\n'));
      const probe = join(dir, 'probe.mjs');
      writeFileSync(probe, `await import(${JSON.stringify(pathToFileURL(join(htmlparser2Dir(), 'dist', 'esm', 'index.js')).href)}); console.log('loaded');`);
      const callerNodeOptions = `--import=${pathToFileURL(hook).href} --max-old-space-size=8192`;
      const run = (nodeOptions) => {
        try {
          return execFileSync(process.execPath, [probe], { env: { ...process.env, NODE_OPTIONS: nodeOptions }, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
        } catch (e) {
          return String(e.stderr);
        }
      };
      // Red side, as the watchdog's restarts did on 07-08/12: the inherited preload is kept.
      assert.match(run(callerNodeOptions), /does not provide an export named 'fromCodePoint'/);
      // Fixed launch env.
      const clean = sanitizeNodeOptions(callerNodeOptions);
      assert.equal(clean.value, '--max-old-space-size=8192');
      assert.equal(run(clean.value), 'loaded');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

/** Newest agent-core no-symlink.ts on this machine: the real preload Core puts in NODE_OPTIONS of its machine jobs. */
function coreNoSymlinkHook() {
  for (let dir = ROOT; dirname(dir) !== dir; dir = dirname(dir)) {
    const base = join(dir, '.agent-runtime', 'core-v2-selfhost');
    if (!existsSync(base)) continue;
    const hits = [];
    for (const host of readdirSync(base)) {
      const builds = join(base, host, 'core', 'release', 'builds');
      if (!existsSync(builds)) continue;
      for (const b of readdirSync(builds)) {
        const f = join(builds, b, 'tools', 'cutover', 'no-symlink.ts');
        if (existsSync(f)) hits.push(f);
      }
    }
    // Newest by mtime = the build Core runs now (directory names are commit hashes, not ordered).
    return hits.sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs).pop() ?? null;
  }
  return null;
}
const tsxDist = () => {
  const v = existsSync(STORE) ? readdirSync(STORE).find((e) => /^tsx@4\./.test(e)) : null;
  return v ? join(STORE, v, 'node_modules', 'tsx', 'dist') : null;
};

test('INC-1023 cause 2 in the daemon\'s own load (tsx loader, 08/12 22:22): same resolve conditions either way; only the Core preload swaps entities for the newest copy',
  { skip: !htmlparser2Dir() || !tsxDist() || !coreNoSymlinkHook() ? 'needs workspace + tsx + agent-core no-symlink.ts' : false, timeout: 120_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'od-local-tsx-'));
    try {
      // In-thread logger, registered after any NODE_OPTIONS preload, so it sees the URL whichever hook decided it.
      const probe = join(dir, 'probe.mjs');
      writeFileSync(probe, [
        "import { registerHooks } from 'node:module';",
        'const seen = [];',
        "registerHooks({ resolve(s, c, n) { const r = n(s, c); if (s === 'entities/decode') seen.push({ parent: c.parentURL, conditions: c.conditions, url: r.url }); return r; } });",
        'let result = "loaded";',
        `try { await import(${JSON.stringify(pathToFileURL(join(htmlparser2Dir(), 'dist', 'esm', 'index.js')).href)}); } catch (e) { result = String(e.message).split('\\n')[0]; }`,
        'console.log(JSON.stringify({ result, seen }));',
      ].join('\n'));
      const tsx = tsxDist();
      const run = (nodeOptions) => JSON.parse(execFileSync(process.execPath,
        ['--require', join(tsx, 'preflight.cjs'), '--import', pathToFileURL(join(tsx, 'loader.mjs')).href, probe],
        { env: { ...process.env, NODE_OPTIONS: nodeOptions }, encoding: 'utf8', windowsHide: true }).trim().split('\n').pop());
      const callerNodeOptions = `--import=${pathToFileURL(coreNoSymlinkHook()).href}`;
      const raw = run(callerNodeOptions);
      const clean = run(sanitizeNodeOptions(callerNodeOptions).value);
      // Red side: the watchdog's env. "src/Parser.ts" in the daemon log is a source-map position; the module loaded is dist/esm.
      assert.match(raw.result, /does not provide an export named 'fromCodePoint'/);
      assert.ok(raw.seen.length > 0 && raw.seen.every((s) => /\/dist\/esm\/(Parser|Tokenizer)\.js$/.test(s.parent)), JSON.stringify(raw.seen));
      assert.ok(raw.seen.every((s) => s.url.includes(pathToFileURL(newestEntities()).href.replace(/\/$/, ''))), JSON.stringify(raw.seen));
      // No source/development export condition is involved: the conditions match the clean load exactly.
      for (const s of [...raw.seen, ...clean.seen]) {
        assert.ok(!s.conditions.includes('source') && !s.conditions.includes('development'), JSON.stringify(s.conditions));
      }
      assert.deepEqual(raw.seen.map((s) => s.conditions), clean.seen.map((s) => s.conditions));
      // Green side: sanitized env resolves the copy htmlparser2 links and loads.
      assert.equal(clean.result, 'loaded');
      assert.ok(clean.seen.every((s) => !s.url.includes(pathToFileURL(newestEntities()).href)), JSON.stringify(clean.seen));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

test('orphaned stamp policy: stop only when nothing serves the port and every stamped process is past the startup window', () => {
  const refusal = 'daemon has active stamped processes but no reachable IPC status; run tools-dev stop daemon first';
  assert.ok(isStaleStampRefusal(`[tools-dev] x\n${refusal}\n`));
  assert.ok(!isStaleStampRefusal("SyntaxError: The requested module 'entities/decode'"));
  const cmd = `node D:\\x\\packages\\sidecar\\dist\\supervisor.mjs ${sidecarStampArgs('daemon', 'default').join(' ')}`;
  assert.ok(carriesStamp(cmd, 'daemon', 'default'));
  assert.ok(!carriesStamp(cmd, 'web', 'default'));
  assert.ok(!carriesStamp(cmd, 'daemon', 'other'));
  const old = STALE_STAMP_MIN_AGE_MS + 1;
  assert.equal(staleStampAction({ portListening: false, stamped: [{ pid: 7, ageMs: old }] }).action, 'stop');
  assert.equal(staleStampAction({ portListening: true, stamped: [{ pid: 7, ageMs: old }] }).action, 'wait');
  assert.equal(staleStampAction({ portListening: false, stamped: [{ pid: 7, ageMs: old }, { pid: 8, ageMs: 1000 }] }).action, 'wait');
  assert.equal(staleStampAction({ portListening: false, stamped: [] }).action, 'wait');
});

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// Red-first run: OD_LOCAL_TEST_ENTRY=<copy of the previous od-local.mjs placed next to it> makes the heal case fail.
const OD_LOCAL_ENTRY = process.env.OD_LOCAL_TEST_ENTRY ?? 'od-local.mjs';
const portFree = (port) => !execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8', windowsHide: true })
  .split('\n').some((l) => new RegExp(`:${port}\\s+\\S+\\s+LISTENING`, 'i').test(l));

test('INC-1023 orphaned stamp after reboot (08/12 22:2x): tools-dev refuses to start; od-local stops the orphan and starts',
  { skip: !isWin || !existsSync(join(ROOT, 'tools', 'dev', 'dist', 'index.mjs')) ? 'needs Windows + built tools-dev' : false, timeout: 300_000 }, async () => {
    const ns = `inc1023-stamp-${process.pid}`;
    const [dport, wport] = ['17985', '17986'];
    assert.ok(portFree(dport) && portFree(wport), `ports ${dport}/${wport} busy`);
    // A process that carries the daemon stamp and serves no IPC, as the orphan did. Under ROOT so od-local counts it as this checkout's.
    const fakeDir = join(ROOT, '.tmp', 'od-local', 'test');
    mkdirSync(fakeDir, { recursive: true });
    const fake = join(fakeDir, 'fake-supervisor.mjs');
    writeFileSync(fake, 'setTimeout(() => {}, 240_000);\n');
    const orphan = spawn(process.execPath, [fake, ...sidecarStampArgs('daemon', ns)], { stdio: 'ignore', windowsHide: true });
    const env = { ...process.env, NODE_OPTIONS: '', OD_LOCAL_NAMESPACE: ns, OD_LOCAL_DAEMON_PORT: dport, OD_LOCAL_WEB_PORT: wport,
      OD_LOCAL_NO_WATCHDOG: '1', OD_LOCAL_STALE_STAMP_MIN_AGE_MS: '1000' };
    const odLocal = (args) => new Promise((resolve) => execFile(process.execPath, [join(ROOT, OD_LOCAL_ENTRY), ...args],
      { cwd: ROOT, env, encoding: 'utf8', windowsHide: true, timeout: 240_000 }, (e, out, err) => resolve({ code: e ? e.code ?? 1 : 0, out: `${out}${err}` })));
    try {
      await new Promise((r) => setTimeout(r, 2000));
      // Red side: what the owner's first manual start (and every watchdog retry) hit.
      const refused = await new Promise((resolve) => execFile(process.execPath,
        [join(ROOT, 'tools', 'dev', 'dist', 'index.mjs'), 'start', 'daemon', '--daemon-port', dport, '--namespace', ns],
        { cwd: ROOT, env, encoding: 'utf8', windowsHide: true, timeout: 120_000 }, (e, out, err) => resolve({ code: e ? 1 : 0, out: `${out}${err}` })));
      assert.equal(refused.code, 1);
      assert.ok(isStaleStampRefusal(refused.out), refused.out);
      // Fixed: od-local sees the refusal, nothing serves the port, the orphan is past the (test) window -> stop + start.
      const started = await odLocal(['daemon']);
      assert.match(started.out, /stamp mo coi — tools-dev stop/, started.out);
      assert.equal(started.code, 0, started.out);
      assert.ok(!portFree(dport), `daemon not listening on ${dport}:\n${started.out}`);
      assert.ok(!alive(orphan.pid), `orphan ${orphan.pid} still alive`);
    } finally {
      await odLocal(['stop', '--force']);
      if (orphan.exitCode === null) orphan.kill();
      rmSync(fakeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
  });

// agent-core's desktop-run: the host that runs a machine job (od-watch) inside a KILL_ON_JOB_CLOSE Job without breakaway.
function desktopRunEntry() {
  const builds = 'D:/work/.agent-runtime/core-v2-selfhost/ka-pc/core/release/builds';
  try {
    for (const b of readdirSync(builds)) {
      const f = join(builds, b, 'packages', 'lanehost', 'bin', 'desktop-run.ts');
      if (existsSync(f)) return f;
    }
  } catch { /* no agent-core on this machine */ }
  return null;
}
const NODE26 = 'C:/Program Files/nodejs/node.exe';

/** Runs `child` under desktop-run, waits for the pid it reports, kills the host as a Core restart does, returns how the pid ended. */
async function killHostAndWatch(dir, childSource) {
  const child = join(dir, `child-${Date.now()}.mjs`);
  const pidFile = `${child}.pid`;
  writeFileSync(child, childSource(pidFile));
  const host = spawn(NODE26, [desktopRunEntry(), '--', process.execPath, child], { stdio: 'pipe', windowsHide: true });
  try {
    const t0 = Date.now();
    while (!existsSync(pidFile) && Date.now() - t0 < 30_000) await new Promise((r) => setTimeout(r, 200));
    assert.ok(existsSync(pidFile), 'child under desktop-run never reported a pid');
    const pid = Number(readFileSync(pidFile, 'utf8'));
    const waiter = new Promise((resolve) => execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      `$p = Get-Process -Id ${pid}; $h = $p.Handle; if ($p.WaitForExit(15000)) { [Console]::Out.Write('exit=' + $p.ExitCode) } else { [Console]::Out.Write('alive') }`],
    { windowsHide: true, encoding: 'utf8' }, (e, out) => resolve((out ?? '').trim() || String(e))));
    await new Promise((r) => setTimeout(r, 2000));
    host.kill();
    const result = await waiter;
    if (result === 'alive') { try { process.kill(pid); } catch { /* gone */ } }
    return result;
  } finally {
    host.kill();
  }
}

test('INC-1023 cause 1: a daemon launched through WMI survives the death of the Job that launched it; a detached spawn does not',
  { skip: !isWin || !desktopRunEntry() || !existsSync(NODE26) ? 'needs Windows + agent-core desktop-run' : false, timeout: 120_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'od-local-job-'));
    try {
      const sleeper = join(dir, 'sleeper.mjs');
      writeFileSync(sleeper, 'setTimeout(() => {}, 60_000);');
      const policyUrl = pathToFileURL(join(ROOT, 'ka', 'od-local-policy.mjs')).href;
      // Red side: how tools-dev launched the daemon from inside the watchdog (detached + windowsHide).
      const detached = await killHostAndWatch(dir, (pidFile) => [
        "import { spawn } from 'node:child_process'; import { writeFileSync } from 'node:fs';",
        `const c = spawn(process.execPath, [${JSON.stringify(sleeper)}], { detached: true, stdio: 'ignore', windowsHide: true }); // console-ok: red case of the old launch`,
        `c.unref(); writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); setTimeout(() => {}, 60_000);`,
      ].join('\n'));
      assert.match(detached, /^exit=/, 'the old launch path should die with its Job');
      // Fixed launch path: od-local creates the launcher through WMI.
      const wmi = await killHostAndWatch(dir, (pidFile) => [
        "import { execFileSync } from 'node:child_process'; import { writeFileSync } from 'node:fs';",
        `import { wmiCreateScript, parseWmiCreateOutput } from ${JSON.stringify(policyUrl)};`,
        `const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', wmiCreateScript([process.execPath, ${JSON.stringify(sleeper)}], ${JSON.stringify(tmpdir())})], { encoding: 'utf8', windowsHide: true });`,
        `writeFileSync(${JSON.stringify(pidFile)}, String(parseWmiCreateOutput(out))); setTimeout(() => {}, 60_000);`,
      ].join('\n'));
      assert.equal(wmi, 'alive');
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
  });
