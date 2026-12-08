// node --test ka/od-local-policy.test.mjs — INC-1023 regression cases for od-local.mjs (KA-PC launcher/watchdog).
// Each integration case first proves its red side is real on this machine (the old launch path fails), then that the new one holds.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  describeDaemonExit, parseWmiCreateOutput, RESTART_DELAY_CAP_MS, restartDelayMs, sanitizeNodeOptions, windowsCommandLine,
  wmiCreateScript,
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
