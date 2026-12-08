// Pure policy for od-local.mjs (the KA-PC launcher/watchdog of the source-checkout OpenDesign). No side effects at import, so
// node:test can load it under any Node major; od-local.mjs re-execs itself under Node 24 and must not be imported by tests.
//
// INC-1023 (07-08/12/2026): the daemon died 11 times, each within a second of an agent-core daemon restart, with exit code
// 0xC000013A, and every watchdog restart then failed with `entities/decode does not provide fromCodePoint`. Three causes, one
// helper each:
//   1. The watchdog runs as an agent-core resident inside a KILL_ON_JOB_CLOSE Job. ProcDump, spawned by the watchdog and attached
//      to the daemon as a debugger, died with that Job, and a debugger that dies takes its debuggee with it (0xC000013A). A
//      daemon the watchdog started itself sat in the same Job. -> launch both through WMI ({@link wmiCreateScript}).
//   2. agent-core's CLI loads `--import=…/no-symlink.ts` and puts it in NODE_OPTIONS; its machine jobs inherit it. That hook
//      resolves a bare specifier to the newest copy in the importer's pnpm store, so htmlparser2 got entities@8 (no
//      `fromCodePoint`) instead of its entities@7. -> {@link sanitizeNodeOptions} drops preload/loader flags.
//   3. After three failed restarts in 15 min the watchdog paused 30 min. -> {@link restartDelayMs}: capped backoff, never pauses
//      longer than the cap, retries forever; {@link describeDaemonExit} names the reason logged with every attempt.

/** NODE_OPTIONS flags that load code into every node process (module hooks, preloads). They take a value. */
const PRELOAD_FLAGS = new Set(['--import', '--require', '-r', '--loader', '--experimental-loader']);

/** Splits NODE_OPTIONS the way node does: whitespace separated, double quotes group (no escapes needed for our inputs). */
export function splitNodeOptions(value) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(value ?? '')) !== null) out.push(m[1] ?? m[2]);
  return out;
}

const quoteToken = (t) => (/\s/.test(t) ? `"${t}"` : t);

/**
 * NODE_OPTIONS without preload/loader flags, plus what was dropped. A launcher that spawns the daemon must not hand it a module
 * resolver hook that belongs to whoever called the launcher (INC-1023 cause 2). Other flags (heap size, warnings) are kept.
 */
export function sanitizeNodeOptions(value) {
  const tokens = splitNodeOptions(value);
  const kept = [];
  const stripped = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    const eq = t.indexOf('=');
    const flag = eq > 0 ? t.slice(0, eq) : t;
    if (!PRELOAD_FLAGS.has(flag)) {
      kept.push(t);
      continue;
    }
    if (eq > 0) {
      stripped.push(t);
    } else {
      stripped.push(tokens[i + 1] === undefined ? t : `${t} ${tokens[i + 1]}`);
      i += 1;
    }
  }
  return { value: kept.map(quoteToken).join(' '), stripped };
}

/** Delays between consecutive failed restarts: short at first, then capped. Never a pause longer than the cap. */
export const RESTART_DELAYS_MS = [15_000, 30_000, 60_000, 120_000, 300_000];
export const RESTART_DELAY_CAP_MS = RESTART_DELAYS_MS[RESTART_DELAYS_MS.length - 1];
/** A daemon that stayed up this long resets the backoff. */
export const RESTART_HEALTHY_RESET_MS = 10 * 60_000;

/** How long to wait before restart attempt number `failures + 1` (failures = consecutive failed attempts so far). */
export function restartDelayMs(failures) {
  const n = Math.max(0, Math.floor(Number(failures) || 0));
  return n === 0 ? 0 : RESTART_DELAYS_MS[Math.min(n, RESTART_DELAYS_MS.length) - 1];
}

const EXIT_NAMES = new Map([
  [3221226324, 'STATUS_CONTROL_C_EXIT (0xC000013A): killed with its debugger/Job or by a console Ctrl+C'],
  [3221226505, 'STATUS_STACK_BUFFER_OVERRUN (0xC0000409): native fail-fast'],
  [3221225477, 'STATUS_ACCESS_VIOLATION (0xC0000005)'],
  [134, 'V8 fatal error / abort'],
  [143, 'SIGTERM'],
]);

/**
 * The reason of the last daemon exit, read from the tail of tools-dev's daemon log: the supervisor's `exited code=` line plus
 * the first error line printed by that launch (an ESM SyntaxError, EADDRINUSE…). Null fields when the log says nothing.
 */
export function describeDaemonExit(logTail) {
  const lines = String(logTail ?? '').split(/\r?\n/);
  let exitIdx = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (/\[sidecar-supervisor\] daemon target pid \d+ exited code=/.test(lines[i])) { exitIdx = i; break; }
  }
  if (exitIdx < 0) return { exitCode: null, meaning: null, error: null };
  const m = lines[exitIdx].match(/exited code=(-?\d+|null)/);
  const exitCode = m && m[1] !== 'null' ? Number(m[1]) : null;
  let launchIdx = 0;
  for (let i = exitIdx - 1; i >= 0; i -= 1) {
    if (/\[tools-dev\] launching daemon at /.test(lines[i])) { launchIdx = i; break; }
  }
  const error = lines.slice(launchIdx, exitIdx)
    .find((l) => /^(\w*Error|Error \[\w+\]):|\bE(ADDRINUSE|ACCES|PERM)\b|ERR_[A-Z_]+/.test(l.trim())) ?? null;
  const unsigned = exitCode != null && exitCode < 0 ? exitCode + 2 ** 32 : exitCode;
  return { exitCode, meaning: EXIT_NAMES.get(unsigned) ?? null, error: error?.trim() ?? null };
}

const psSingleQuoted = (s) => `'${String(s).replace(/'/g, "''")}'`;

/** Windows command line for argv (CommandLineToArgvW rules: quote when needed, double the backslashes before a quote). */
export function windowsCommandLine(argv) {
  return argv.map((a) => {
    const s = String(a);
    if (s.length > 0 && !/[\s"]/.test(s)) return s;
    return `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
  }).join(' ');
}

/**
 * PowerShell that creates `argv` (an argv array, or a raw command line used verbatim, e.g. for `cmd /s /c`) through WMI
 * (Win32_Process.Create), hidden (ShowWindow 0, D-88), and prints
 * `<ReturnValue> <ProcessId>`. A process WMI creates belongs to no Job of the caller and is not in its ParentProcessId tree, so a
 * Job that kills the caller (an agent-core resident or lane) leaves it running (INC-1023 cause 1).
 */
export function wmiCreateScript(argv, cwd) {
  return [
    "$ErrorActionPreference = 'Stop'",
    '$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ShowWindow=[uint16]0}',
    `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=${psSingleQuoted(typeof argv === 'string' ? argv : windowsCommandLine(argv))}; CurrentDirectory=${psSingleQuoted(cwd)}; ProcessStartupInformation=$si}`,
    "[Console]::Out.Write(\"$($r.ReturnValue) $($r.ProcessId)\")",
  ].join('; ');
}

/** Parses the `<ReturnValue> <ProcessId>` line of {@link wmiCreateScript}; null unless WMI reported success. */
export function parseWmiCreateOutput(out) {
  const m = String(out ?? '').trim().match(/^(\d+) (\d+)$/);
  return m && m[1] === '0' && Number(m[2]) > 0 ? Number(m[2]) : null;
}

/*
 * Orphaned sidecar stamp (INC-1023, 08/12 after the 22:20 reboot): `tools-dev start` refuses to launch while a process
 * still carries the app's stamp but serves no IPC, and asks for `tools-dev stop <app>` first. The watchdog used to count
 * that as a failed restart forever. Stopping is safe only when nothing serves the port (no daemon, so no run to cut) and
 * every stamped process is old enough not to be a launch still in progress (startup has taken up to ~3 min).
 */
export const STALE_STAMP_MIN_AGE_MS = 5 * 60_000;

/** True when tools-dev output is the orphaned-stamp refusal. */
export function isStaleStampRefusal(output) {
  return /has active stamped processes but no reachable IPC status/.test(String(output ?? ''));
}

/** Stamp argv of a tools-dev sidecar; the five fields, in the order tools-dev writes them. */
export function sidecarStampArgs(app, namespace) {
  return [
    '--od-stamp-channel=local', `--od-stamp-namespace=${namespace}`, '--od-stamp-source=tools-dev',
    '--od-stamp-mode=dev', `--od-stamp-app=${app}`,
  ];
}

/** True when a process command line carries exactly this app/namespace stamp. */
export function carriesStamp(commandLine, app, namespace) {
  const tokens = new Set(String(commandLine ?? '').split(/\s+/));
  return sidecarStampArgs(app, namespace).every((arg) => tokens.has(arg));
}

/**
 * What to do about stamped processes after a refusal.
 * @param {{ portListening: boolean, stamped: Array<{ pid: number, ageMs: number }>, minAgeMs?: number }} input
 * @returns {{ action: 'stop' | 'wait', reason: string }}
 */
export function staleStampAction({ portListening, stamped, minAgeMs = STALE_STAMP_MIN_AGE_MS }) {
  if (portListening) return { action: 'wait', reason: 'port is served — a live sidecar, not an orphan' };
  if (!stamped.length) return { action: 'wait', reason: 'no stamped process left — retry will launch' };
  const young = stamped.filter((p) => !(p.ageMs >= minAgeMs));
  if (young.length) {
    return { action: 'wait', reason: `stamped pid ${young.map((p) => p.pid).join(',')} younger than ${Math.round(minAgeMs / 1000)} s — may be a launch in progress` };
  }
  return { action: 'stop', reason: `stamped pid ${stamped.map((p) => p.pid).join(',')} with no listener for >= ${Math.round(minAgeMs / 1000)} s` };
}
