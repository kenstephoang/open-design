/* ============================================================
   od-local — tiện ích chạy OpenDesign từ chính source checkout này.

   Bản cài đóng gói đã gỡ (2026-09-15), nên đây là bản DUY NHẤT trên
   máy. Nó không cài vào hệ thống nên không có shortcut sẵn — mấy file
   .cmd cạnh file này là lối vào để ghim vào Start.

   Dữ liệu sống ở .od\ ngay trong thư mục này, không phải AppData.

   Vòng đời (chốt 2026-09-15): **server sống độc lập với cửa sổ desktop**.
   Đóng cửa sổ Electron chỉ tắt cửa sổ — daemon và web vẫn chạy để còn
   code và mở trên browser. Chỉ `stop` mới tắt server. Mở desktop thì
   dùng lại server đang chạy, chỉ khởi server khi chưa có.

   Lệnh:
     node od-local.mjs status            dang chay gi, cong nao, co bo nao trung khong
     node od-local.mjs daemon            chi khoi daemon (thu MCP can); da chay thi chi in URL
     node od-local.mjs server            khoi daemon + web; da chay thi chi in URL
     node od-local.mjs desktop           dung lai server dang chay + mo cua so Electron
     node od-local.mjs stop              tat ca server lan cua so (tu choi khi con run dang chay; --force de ep)
     node od-local.mjs stop desktop      chi dong cua so, server van chay
     node od-local.mjs update            xem co ban PHAT HANH moi khong (tag open-design-v*)
     node od-local.mjs update --apply    xep commit rieng len tag moi + chuyen nhanh ka/v<x.y.z> + cai lai + build lai (ca web)
     node od-local.mjs ports             commit KA tren cac nhanh ka/* chua co trong HEAD (--target <ref>, --source <ref>, --json)
     node od-local.mjs build-web        build lai web ban production (web phai dang tat)
     node od-local.mjs watch             watchdog: daemon/web chet khong sach thi khoi lai

   Cong ghim: daemon 7456 (MCP `open-design` tro vao day), web 7457.
   Co --takeover: cong ghim dang bi tien trinh la giu thi thu hoi roi khoi lai.

   Web chay ban build production (`tools-dev --prod`) khi da co apps/web/.next
   (chot 2026-10-03): ban dev bien dich theo yeu cau nen lan mo dau rat cham.
   Ep ve dev: OD_LOCAL_WEB_DEV=1.

   Watchdog (chot 2026-10-03, sau lan daemon chet 16:58 nam im mot gio, UI hien
   "khong co project"): supervisor cua tac gia khong khoi lai daemon khi no chet.
   `daemon`/`server`/`desktop` tu bat watchdog; Run key HKCU `ka-opendesign-watchdog`
   (restore-agent-env.ps1) bat no luc logon. Watchdog giu "trang thai muon" o
   .tmp\od-local\desired.json: `stop` ghi tat, lenh khoi ghi bat. Daemon chi duoc
   khoi lai khi chet KHONG sach (daemon-health.json khac clean_shutdown) — `tools-dev
   stop` thang van duoc ton trong. Moi lan chet ghi bang chung vao .tmp\od-local\deaths\.
   Tat watchdog: OD_LOCAL_NO_WATCHDOG=1 khi chay lenh khoi, va xoa Run key.

   Bo nho (chot 2026-10-04): watchdog doc daemon-health.json moi vong, ghi "CANH BAO bo nho" vao watchdog.log khi
   heap vuot 70% / 85% tran V8 hoac nhay >= 512 MB giua hai mau; `status` in heap/rss hien tai. File chet nay giu ca
   chuoi mau bo nho, node report (daemon xoa no luc khoi lai) va 200 dong log cuoi — trong do dong
   "[sidecar-supervisor] daemon target ... exited code=" la ma thoat that cua daemon.
   Commit may (chot 2026-10-10, sau 7 lan daemon chet native 0xC0000409 tu 04/10, nghi may can commit memory): watchdog
   lay mau commit toan may moi 30 s, ghi "CANH BAO commit may gan tran" khi >= 95%; file chet them commitSamples +
   topPrivate (10 tien trinh giu private bytes lon nhat); `status` in dong commit.

   INC-1023 (chot 2026-12-08, 11 lan daemon chet 07-08/12, moi lan trong vong 1 s sau mot lan agent-core restart):
   - Watchdog chay nhu resident cua agent-core, trong Job KILL_ON_JOB_CLOSE. ProcDump (con cua watchdog) gan debugger vao
     daemon; Job chet -> procdump chet -> debuggee chet 0xC000013A. Daemon do watchdog khoi lai cung nam trong Job do.
     => Tren Windows daemon/web khoi qua WMI (`launch-detached`, ngoai moi Job, an cua so); ProcDump TAT mac dinh
     (OD_LOCAL_PROCDUMP=1 de bat, cung qua WMI).
   - CLI agent-core nap `--import=.../no-symlink.ts` vao NODE_OPTIONS; machine job ke thua, hook do giai `entities/decode`
     ra entities@8 (thieu fromCodePoint) => moi lan watchdog khoi lai deu SyntaxError. => NODE_OPTIONS truyen cho tools-dev
     bo moi co nap ma (--import/--require/--loader), ghi log phan da bo.
   - Watchdog khong con "tam dung 30 phut": backoff 15 s -> 5 phut roi thu mai, moi lan ghi ly do (ma thoat + loi khoi dong).
   - `node od-local.mjs ports`: commit KA tren ka/* chua vao nhanh dich; `update --apply` tu choi chuyen nhanh khi con thieu
     (port bang cherry-pick -x hoac ghi ka/release-ports.json kem reason). Test: node --test ka/release-ports.test.mjs.
   - `node od-local.mjs doctor`: hang rao kiem song (PASS/FAIL tung dong). Chinh sach thuan: ka/od-local-policy.mjs (test: node --test ka/od-local-policy.test.mjs).
   ============================================================ */
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync,
  writeFileSync,
} from 'node:fs';
import { connect, createServer } from 'node:net';
import { uptime as osUptime } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  describeDaemonExit, parseWmiCreateOutput, RESTART_DELAY_CAP_MS, RESTART_HEALTHY_RESET_MS, restartDelayMs, sanitizeNodeOptions,
  wmiCreateScript, isStaleStampRefusal, carriesStamp, staleStampAction, STALE_STAMP_MIN_AGE_MS,
} from './ka/od-local-policy.mjs';
import { LEDGER_FILE, releasePortLedger } from './ka/release-ports.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));

// The repo requires Node 24 (mise.toml, tools-dev refuses other majors and better-sqlite3 is built per ABI).
// When the PATH node is another major (KA-PC: winget LTS rolled to 26), re-run this script under a Node 24
// found via KA_OD_NODE or D:/work/.agent-runtime/node-versions, with it first on PATH for every child.
const NODE_MAJOR = 24;
if (Number(process.versions.node.split('.')[0]) !== NODE_MAJOR && process.env.KA_OD_NODE_REEXEC !== '1') {
  const candidates = [];
  if (process.env.KA_OD_NODE) candidates.push(process.env.KA_OD_NODE);
  const versionsDir = join(ROOT, '..', '..', '.agent-runtime', 'node-versions');
  try {
    for (const d of readdirSync(versionsDir).filter((n) => n.startsWith(`node-v${NODE_MAJOR}.`)).sort().reverse()) {
      candidates.push(join(versionsDir, d, process.platform === 'win32' ? 'node.exe' : join('bin', 'node')));
    }
  } catch { /* no local node versions */ }
  const nodeExe = candidates.find((p) => existsSync(p));
  if (!nodeExe) {
    console.error(`od-local can Node ${NODE_MAJOR}, dang chay ${process.version}; dat KA_OD_NODE hoac giai node-v${NODE_MAJOR}.x vao ${versionsDir}`);
    process.exit(1);
  }
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const env = { ...process.env, KA_OD_NODE_REEXEC: '1', [pathKey]: `${dirname(nodeExe)}${process.platform === 'win32' ? ';' : ':'}${process.env[pathKey] ?? ''}` };
  const r = spawnSync(nodeExe, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit', env, windowsHide: true });
  process.exit(r.status ?? 1);
}

const TOOLS_DEV = join(ROOT, 'tools', 'dev', 'dist', 'index.mjs');
// Rehearsal only: a lane checkout shares the live sidecar IPC endpoint unless it runs in its own tools-dev namespace.
const TOOLS_DEV_NAMESPACE = process.env.OD_LOCAL_NAMESPACE || '';
const toolsDevArgv = (args) => [TOOLS_DEV, ...args, ...(TOOLS_DEV_NAMESPACE && !args.includes('--namespace') ? ['--namespace', TOOLS_DEV_NAMESPACE] : [])];
// Hai cong nay ghim cung. Daemon 7456 la cong MCP `open-design` trong
// ~/.claude.json tro toi, doi la Claude Code mat duong sua design. Web 7457
// ghim de bookmark duoc; khong ghim thi moi lan khoi lanh Next lay mot cong
// ngau nhien.
// Overrides exist only so a lane checkout can rehearse the launcher on spare ports next to the live pair.
const DAEMON_PORT = process.env.OD_LOCAL_DAEMON_PORT || '7456';
const WEB_PORT = process.env.OD_LOCAL_WEB_PORT || '7457';

const STATE_DIR = join(ROOT, '.tmp', 'od-local');
const DESIRED_FILE = join(STATE_DIR, 'desired.json');
const WATCH_LOG = join(STATE_DIR, 'watchdog.log');
const DEATHS_DIR = join(STATE_DIR, 'deaths');
const HEALTH_FILE = join(ROOT, '.od', 'diagnostics', 'daemon-health.json');
const DAEMON_LOG = join(ROOT, '.tmp', 'tools-dev', TOOLS_DEV_NAMESPACE || 'default', 'logs', 'daemon', 'latest.log');
const WEB_BUILD_ID = join(ROOT, 'apps', 'web', '.next', 'BUILD_ID');
const WATCH_PIPE = `\\\\.\\pipe\\od-local-watchdog${TOOLS_DEV_NAMESPACE ? `-${TOOLS_DEV_NAMESPACE}` : ''}`;
const WATCH_INTERVAL_MS = 15_000;
const FATAL_REPORTS_DIR = join(ROOT, '.od', 'diagnostics', 'fatal-reports');
// Nguong canh bao bo nho cua watchdog: ty le heap dang dung / tran V8, va mot cu nhay giua hai mau lien tiep.
const HEAP_WARN_RATIOS = [0.7, 0.85];
const HEAP_JUMP_WARN_MB = 512;
// Commit memory cua CA MAY (khong phai heap daemon): watchdog lay mau moi 30 s, giu 40 mau gan nhat de file chet co
// chuoi commit truoc luc chet. Canh bao khi vuot 95%, toi da mot lan / 10 phut.
const COMMIT_SAMPLE_MS = 30_000;
const COMMIT_RING = 40;
const COMMIT_WARN_PCT = 95;
const COMMIT_WARN_EVERY_MS = 10 * 60_000;
const COMMIT_COUNTERS = ['\\Memory\\Committed Bytes', '\\Memory\\Commit Limit'];
// Khoi lai phong ngua (chot 2026-10-10): 9 lan daemon chet 0xC0000409 trong 04–10/10 deu o RSS 0,6–4,3 GB, 5 lan dang co
// run nen run bi cat ngang. Khi RSS vuot nguong MA khong con run nao, watchdog khoi lai daemon chu dong (web giu nguyen),
// toi da mot lan moi gio, daemon phai song >= 30 phut. Khong phai thuoc chua — chi doi cho chet giua run thanh khoi lai
// luc ranh. Tat: OD_LOCAL_RSS_RESTART_MB=0.
const RSS_RESTART_MB = Number(process.env.OD_LOCAL_RSS_RESTART_MB ?? 2500);
const RSS_RESTART_MIN_UPTIME_MS = 30 * 60_000;
const RSS_RESTART_EVERY_MS = 60 * 60_000;
// ProcDump gac daemon (chot 2026-10-10): daemon chet 0xC0000409 (fail-fast native) ma Node KHONG goi WER — 9 lan chet, 0 Event Log,
// LocalDumps vo dung. Chi debugger gan san moi bat duoc dump: watchdog gan `procdump64 -e -ma` vao moi daemon pid moi, dump ghi
// vao PROCDUMP_DUMP_DIR. Spawn detached de watchdog khoi lai khong keo chet daemon (debugger chet -> debuggee chet).
// Tat: OD_LOCAL_PROCDUMP=0. Thieu procdump64.exe thi bo qua, ghi log mot lan.
const PROCDUMP_EXE = process.env.OD_LOCAL_PROCDUMP_EXE ?? 'D:/work/.agent-runtime/diag/procdump/procdump64.exe';
const PROCDUMP_DUMP_DIR = process.env.OD_LOCAL_PROCDUMP_DIR ?? 'D:/work/.agent-runtime/diag/dumps';
// INC-1023: procdump giet daemon khi chinh no chet theo Job cua watchdog -> mac dinh TAT, chi bat khi can bat dump native.
const PROCDUMP_ON = process.platform === 'win32' && process.env.OD_LOCAL_PROCDUMP === '1';
// Ghi vao dong "watchdog bat"; `doctor` doi chieu de biet watchdog dang chay ban da sua (khong phai ban cu con song).
const WATCH_POLICY = 'inc1023-backoff-wmi';

const C = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  ok: (s) => `\x1b[32m${s}\x1b[0m`,
  warn: (s) => `\x1b[33m${s}\x1b[0m`,
  err: (s) => `\x1b[31m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
};

// Effort cho runtime `claude`: daemon truyen env cua chinh no xuong child, nen
// ghim o day la ghim cho moi run chay bang Claude Code CLI cuc bo. Runtime `amr`
// khong co num effort nen bien nay vo nghia voi no. Chi an sau khi khoi lai
// server (`od-local.mjs stop` roi `server`).
// Tran heap V8 cua daemon (va cac tien trinh node no sinh ra — bien moi truong di theo). Do 2026-10-04: mac dinh
// tren may nay da ~4.3 GB va hai lan daemon chet deu o ~38% tran, nen nang tran KHONG chua nguyen nhan chet; no chi
// la khoang tho cho mot cu nhay bat thuong. Chu he da tu dat --max-old-space-size thi giu nguyen. Tat: OD_LOCAL_DAEMON_HEAP_MB=0.
const DAEMON_HEAP_MB = Number(process.env.OD_LOCAL_DAEMON_HEAP_MB ?? 8192);
function nodeOptionsWithHeap(current) {
  const base = current ?? '';
  if (!(DAEMON_HEAP_MB > 0) || /--max-old-space-size/.test(base)) return base;
  return `${base} --max-old-space-size=${DAEMON_HEAP_MB}`.trim();
}

// NODE_OPTIONS of the caller minus code-loading flags (INC-1023: agent-core's no-symlink.ts resolver hook made every watchdog
// restart load entities@8 into htmlparser2). What was dropped is logged with each launch.
const SANITIZED_NODE_OPTIONS = sanitizeNodeOptions(process.env.NODE_OPTIONS);
const CLAUDE_EFFORT_ENV = {
  ...process.env,
  CLAUDE_CODE_EFFORT_LEVEL: process.env.CLAUDE_CODE_EFFORT_LEVEL ?? 'high',
  NODE_OPTIONS: nodeOptionsWithHeap(SANITIZED_NODE_OPTIONS.value),
};

function toolsDev(args, { capture = false } = {}) {
  if (!existsSync(TOOLS_DEV)) {
    throw new Error(
      'Chua build tools-dev. Chay: pnpm --filter @open-design/tools-dev build',
    );
  }
  if (capture) {
    return execFileSync(process.execPath, toolsDevArgv(args), {
      cwd: ROOT,
      encoding: 'utf8',
      env: CLAUDE_EFFORT_ENV,
      windowsHide: true,
    });
  }
  const r = spawnSync(process.execPath, toolsDevArgv(args), {
    cwd: ROOT,
    stdio: 'inherit',
    env: CLAUDE_EFFORT_ENV,
    windowsHide: true,
  });
  return r.status === 0;
}

/*
 * Khoi app ngoai moi Job (INC-1023 nguyen nhan 1). Lenh khoi bi goi tu watchdog (resident agent-core, trong Job
 * KILL_ON_JOB_CLOSE) hay tu lane agent; tools-dev spawn sidecar `detached` nhung tien trinh con van thuoc Job cua cha, nen
 * Job chet la daemon chet. WMI (Win32_Process.Create) tao tien trinh khong thuoc Job nao va khong nam trong cay cha, an cua so
 * (ShowWindow 0). Tien trinh do chay `od-local.mjs launch-detached <token>`: doc env + args tu file token (xoa ngay), chay
 * `tools-dev <args>`, ghi log + ket qua; ben goi cho ket qua roi in log. Tat: OD_LOCAL_WMI_LAUNCH=0.
 */
const WMI_LAUNCH = process.platform === 'win32' && process.env.OD_LOCAL_WMI_LAUNCH !== '0';
const LAUNCH_DIR = join(STATE_DIR, 'launch');
const LAUNCH_TIMEOUT_MS = 8 * 60_000;

function runPowerShell(script, timeout = 60_000) {
  return execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', timeout, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** Tao `argv` (mang, hoac dong lenh tho) qua WMI; tra pid hoac null (ly do in ra console). */
function wmiCreate(argv) {
  try {
    const pid = parseWmiCreateOutput(runPowerShell(wmiCreateScript(argv, ROOT)));
    if (pid == null) console.error(C.err('WMI Win32_Process.Create khong tra pid.'));
    return pid;
  } catch (e) {
    console.error(C.err(`WMI Win32_Process.Create loi: ${String(e?.stderr || e?.message || e).trim().split('\n')[0]}`));
    return null;
  }
}

/** tools-dev output of the last WMI launch (read by healStaleStamp); empty on the in-place fallback. */
let lastLaunchOutput = '';

/** `tools-dev start …` — qua WMI tren Windows (ngoai Job cua ben goi), lui ve spawn tai cho khi WMI hong. */
async function toolsDevStart(args) {
  lastLaunchOutput = '';
  if (!WMI_LAUNCH) return toolsDev(args);
  mkdirSync(LAUNCH_DIR, { recursive: true });
  const token = `${Date.now()}-${process.pid}`;
  const envFile = join(LAUNCH_DIR, `${token}.env.json`);
  const resultFile = join(LAUNCH_DIR, `${token}.result.json`);
  const logFile = join(LAUNCH_DIR, `${token}.log`);
  writeFileSync(envFile, JSON.stringify({ args, argv: toolsDevArgv(args), env: { ...CLAUDE_EFFORT_ENV, KA_OD_NODE_REEXEC: '1' } }));
  if (SANITIZED_NODE_OPTIONS.stripped.length) {
    console.log(C.dim(`NODE_OPTIONS: bo co nap ma cua ben goi: ${SANITIZED_NODE_OPTIONS.stripped.join(' ; ')}`));
  }
  const pid = wmiCreate([process.execPath, join(ROOT, 'od-local.mjs'), 'launch-detached', token]);
  if (pid == null) {
    rmSync(envFile, { force: true });
    console.error(C.warn('Lui ve khoi tai cho (tien trinh se thuoc Job cua ben goi, co the chet theo Job).'));
    return toolsDev(args);
  }
  console.log(C.dim(`tools-dev ${args.join(' ')} — chay ngoai Job qua WMI (pid ${pid}), log ${logFile}`));
  const t0 = Date.now();
  while (!existsSync(resultFile) && Date.now() - t0 < LAUNCH_TIMEOUT_MS) {
    await new Promise((r) => setTimeout(r, 1000));
  }
  rmSync(envFile, { force: true });
  try { lastLaunchOutput = readFileSync(logFile, 'utf8'); process.stdout.write(lastLaunchOutput); } catch { /* chua co log */ }
  if (!existsSync(resultFile)) {
    console.error(C.err(`tools-dev ${args.join(' ')} khong xong sau ${LAUNCH_TIMEOUT_MS / 60_000} phut (pid ${pid}).`));
    return false;
  }
  try {
    const result = JSON.parse(readFileSync(resultFile, 'utf8'));
    return result.ok === true;
  } catch {
    return false;
  } finally {
    rmSync(resultFile, { force: true });
    rmSync(logFile, { force: true });
  }
}

/** Dau ben kia cua toolsDevStart: chay trong tien trinh WMI tao. */
function cmdLaunchDetached(token) {
  if (!/^\d+-\d+$/.test(token ?? '')) throw new Error('launch-detached can token');
  const envFile = join(LAUNCH_DIR, `${token}.env.json`);
  const { args, argv, env } = JSON.parse(readFileSync(envFile, 'utf8'));
  rmSync(envFile, { force: true }); // env co the chua secret: khong de lai tren dia
  const logFd = openSync(join(LAUNCH_DIR, `${token}.log`), 'a');
  let ok = false;
  try {
    // argv comes from the caller: namespace and port overrides live in its env, not in this WMI-created process.
    const r = spawnSync(process.execPath, argv, {
      cwd: ROOT, env, stdio: ['ignore', logFd, logFd], windowsHide: true,
    });
    ok = r.status === 0;
    recordLaunchProvenance(args, ok);
  } finally {
    closeSync(logFd);
    writeFileSync(join(LAUNCH_DIR, `${token}.result.json`), JSON.stringify({ ok, at: new Date().toISOString() }));
  }
}

/*
 * Which pid the WMI launcher left listening, per app. `doctor` compares it with the live listener: IsProcessInJob cannot
 * tell this apart, because libuv puts every node process that spawns a non-detached child into its own job, so the
 * supervisor/tsx/daemon chain always reports "in a job" even when no outside job holds it.
 */
const provenanceFile = (app) => join(LAUNCH_DIR, `provenance-${app}.json`);

function recordLaunchProvenance(args, ok) {
  const app = args[0] === 'start' ? args[1] : null;
  const flag = app === 'daemon' ? '--daemon-port' : app === 'web' ? '--web-port' : null;
  const port = flag && args.includes(flag) ? args[args.indexOf(flag) + 1] : null;
  if (!ok || port == null) return;
  writeFileSync(provenanceFile(app), JSON.stringify({
    app, port, pid: listeningPid(port), via: 'wmi', launcherPid: process.pid, at: new Date().toISOString(),
  }));
}

function readLaunchProvenance(app) {
  try { return JSON.parse(readFileSync(provenanceFile(app), 'utf8')); } catch { return null; }
}

function statusOf(app) {
  try {
    return JSON.parse(toolsDev(['status', app, '--json'], { capture: true }));
  } catch {
    return { state: 'idle' };
  }
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true }).trim();
}

/* ---------------------------------------------------------------- */

/**
 * Web chay che do dev: Next.js bien dich theo yeu cau, nen neu khong ai
 * goi trang thi lan mo dau tien treo rat lau — va cua so Electron cung
 * nam an cho mount. Goi truoc mot phat cho no bien dich xong.
 */
async function warmWeb(url) {
  if (!url) return;
  process.stdout.write(C.dim(`   ham nong ${url} ...`));
  const t0 = Date.now();
  try {
    await fetch(url, { signal: AbortSignal.timeout(180_000) });
    console.log(C.dim(` xong (${((Date.now() - t0) / 1000).toFixed(1)}s)`));
  } catch (e) {
    console.log(C.warn(` chua phan hoi: ${e.message}`));
  }
}

/** PID dang listen cong nay; null khi khong tra ra duoc. */
function listeningPid(port) {
  try {
    const out = execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8', windowsHide: true });
    for (const line of out.split('\n')) {
      const m = line.trim().match(/^TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)$/i);
      if (m && m[1] === String(port)) return Number(m[2]);
    }
  } catch { /* khong doc duoc netstat thi coi nhu khong biet */ }
  return null;
}

/**
 * Cong co ai giu khong — ke ca tien trinh KHONG do tools-dev quan ly, vi du
 * daemon mo thang bang `node apps\daemon\dist\cli.js`. `tools-dev status` chi
 * thay sidecar cua chinh no, nen neu chi soi status thi luc khoi se dam thang
 * vao EADDRINUSE va bao "khoi that bai" ma khong noi vi sao.
 */
async function portBusy(port) {
  if (listeningPid(port) != null) return true;
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) });
    return true;
  } catch {
    return false;
  }
}

function killTree(pid) {
  spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
}

/**
 * Cac bo tools-dev o namespace khac ma con song. Moi namespace la mot bo
 * daemon + web + desktop RIENG (cong rieng, Next dev rieng) — chay song song
 * hai bo la an gap doi RAM ma chi dung mot. tools-dev khong tu canh bao
 * chuyen do vi no coi namespace la tinh nang co lap, nen canh bao o day.
 */
function otherNamespaces() {
  let names;
  try {
    names = readdirSync(join(ROOT, '.tmp', 'tools-dev'), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }

  const out = [];
  for (const ns of names) {
    if (ns === 'default' || ns === 'updates') continue;
    let apps;
    try {
      apps = JSON.parse(toolsDev(['status', '--namespace', ns, '--json'], { capture: true })).apps;
    } catch {
      continue;
    }
    const live = Object.entries(apps ?? {})
      .filter(([, v]) => v?.state === 'running')
      .map(([app]) => app);
    if (live.length > 0) out.push({ ns, live });
  }
  return out;
}

function warnOtherNamespaces() {
  const others = otherNamespaces();
  if (others.length === 0) return;
  console.log('');
  console.log(C.warn('Con bo OpenDesign khac dang chay song song (moi bo an RAM rieng):'));
  for (const o of others) console.log(`  namespace ${C.bold(o.ns)}: ${o.live.join(', ')}`);
  console.log(C.dim('Tat: node tools\\dev\\dist\\index.mjs stop --namespace <ten>'));
}

/**
 * Cong ghim co san sang cho tools-dev khong. False khi mot tien trinh ngoai
 * tools-dev dang giu no va chu he chua cho phep thu hoi (--takeover).
 */
async function clearPort(port, label, { takeover = false } = {}) {
  if (!await portBusy(port)) return true;

  const pid = listeningPid(port);
  const who = pid == null ? '' : ` (pid ${pid})`;
  if (!takeover || pid == null) {
    console.error(C.err(`Cong ${port} (${label}) dang do mot tien trinh khac giu${who}.`));
    if (port === DAEMON_PORT) {
      console.error('Thuong la daemon mo thang ngoai tools-dev — tools-dev khong quan ly duoc no,');
      console.error('nen web/desktop khong bam vao no duoc.');
    }
    console.error('Cach xu ly: chay stop-open-design.cmd roi mo lai, hoac chay lai voi --takeover.');
    return false;
  }

  console.log(C.warn(`Thu hoi cong ${port} tu pid ${pid}...`));
  killTree(pid);
  for (let i = 0; i < 10 && await portBusy(port); i += 1) {
    await new Promise((r) => setTimeout(r, 500));
  }
  if (await portBusy(port)) {
    console.error(C.err(`Van con tien trinh giu cong ${port} — dung lai.`));
    return false;
  }
  return true;
}

const STALE_STAMP_MIN_AGE = Number(process.env.OD_LOCAL_STALE_STAMP_MIN_AGE_MS ?? STALE_STAMP_MIN_AGE_MS);
/** Last orphaned-stamp decision, for the watchdog log. */
let lastStaleStamp = null;

/** Processes of this checkout carrying the app's tools-dev stamp, with their age. */
function stampedProcesses(app) {
  if (process.platform !== 'win32') return [];
  const ns = TOOLS_DEV_NAMESPACE || 'default';
  const out = runPowerShell("Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; created = $_.CreationDate.ToUniversalTime().ToString('o'); cmd = $_.CommandLine } } | ConvertTo-Json -Compress");
  const rows = out.trim() ? JSON.parse(out) : [];
  const root = ROOT.replace(/\//g, '\\').toLowerCase();
  return (Array.isArray(rows) ? rows : [rows])
    .filter((r) => carriesStamp(r.cmd, app, ns) && String(r.cmd ?? '').toLowerCase().includes(root))
    .map((r) => ({ pid: r.pid, ageMs: Date.now() - Date.parse(r.created) }));
}

/**
 * After a refused start: if tools-dev refused because of an orphaned stamp and nothing serves the port, run
 * `tools-dev stop <app>` (no listener means no daemon, so no run to cut) and report true so the caller retries once.
 */
function healStaleStamp(app, port) {
  if (!isStaleStampRefusal(lastLaunchOutput)) return false;
  let decision;
  try {
    decision = staleStampAction({ portListening: listeningPid(port) != null, stamped: stampedProcesses(app), minAgeMs: STALE_STAMP_MIN_AGE });
  } catch (e) {
    decision = { action: 'wait', reason: `cannot list stamped processes: ${String(e?.message ?? e).split('\n')[0]}` };
  }
  lastStaleStamp = { app, ...decision, at: new Date().toISOString() };
  console.log(C.warn(`${app}: stamp mo coi — ${decision.action === 'stop' ? 'tools-dev stop roi khoi lai' : 'chua dung'} (${decision.reason})`));
  if (decision.action !== 'stop') return false;
  toolsDev(['stop', app]);
  return true;
}

/**
 * Bao dam co daemon. Dang chay thi DUNG LAI, khong khoi lai — day la ca cai
 * hop dong: cua so desktop den roi di, server o lai cho toi khi goi `stop`.
 * Tra ve null khi khong the khoi (ly do da in ra man hinh).
 */
async function ensureDaemon(options = {}) {
  const daemon = statusOf('daemon');
  if (daemon.state === 'running') return daemon;
  if (!await clearPort(DAEMON_PORT, 'daemon', options)) return null;

  console.log('Dang khoi daemon...');
  const start = ['start', 'daemon', '--daemon-port', DAEMON_PORT];
  if (!await toolsDevStart(start) && !(healStaleStamp('daemon', DAEMON_PORT) && await toolsDevStart(start))) {
    console.error(C.err('Khoi daemon that bai. Log: .tmp\\tools-dev\\default\\logs\\daemon\\'));
    return null;
  }
  return statusOf('daemon');
}

/** Daemon + web. Phan nao dang chay thi giu nguyen phan do. */
async function ensureServer(options) {
  const daemon = await ensureDaemon(options);
  if (daemon == null) return null;

  const running = statusOf('web');
  if (daemon.state === 'running' && running.state === 'running') {
    console.log(C.ok('Server da chay san — dung lai, khong khoi lai.'));
    console.log(`  daemon : ${C.bold(daemon.url)}`);
    console.log(`  web    : ${C.bold(running.url)}`);
    return { daemon, web: running };
  }

  console.log('Dang khoi web...');
  if (!await clearPort(WEB_PORT, 'web', options)) return null;
  const start = ['start', 'web', '--daemon-port', DAEMON_PORT, '--web-port', WEB_PORT, ...prodWebArgs()];
  if (!await toolsDevStart(start) && !(healStaleStamp('web', WEB_PORT) && await toolsDevStart(start))) {
    console.error(C.err('Khoi web that bai. Log: .tmp\\tools-dev\\default\\logs\\web\\'));
    return null;
  }

  const d = statusOf('daemon');
  const w = statusOf('web');
  await warmWeb(w.url);
  console.log(C.ok('Server san sang.'));
  console.log(`  daemon : ${C.bold(d.url ?? '?')}`);
  console.log(`  web    : ${C.bold(w.url ?? '?')}`);
  return { daemon: d, web: w };
}

/**
 * Chi daemon — day la thu MCP `open-design` can. Khoi qua tools-dev de sau do
 * web/desktop con bam vao duoc; daemon mo thang bang `node apps/daemon/dist/cli.js`
 * thi tools-dev khong thay, va lan mo desktop sau se dam EADDRINUSE.
 */
async function cmdDaemon(options) {
  setDesired({ daemon: true });
  const daemon = await ensureDaemon(options);
  if (daemon == null) {
    process.exitCode = 1;
    return;
  }
  console.log(C.ok(`Daemon san sang: ${C.bold(daemon.url ?? '?')}`));
  await ensureWatchdog();
}

/** Soi nhanh: dang chay gi, o cong nao, co bo nao chay trung khong. */
async function cmdStatus() {
  const daemon = statusOf('daemon');
  const web = statusOf('web');
  const desktop = statusOf('desktop');
  console.log(`daemon  : ${daemon.state} ${C.bold(daemon.url ?? '')}`);
  console.log(`web     : ${web.state} ${C.bold(web.url ?? '')}`);
  console.log(`desktop : ${desktop.state}${desktop.windowVisible ? ' (cua so dang hien)' : ''}`);

  if (daemon.state === 'running' && web.state === 'running'
      && web.url != null && !web.url.endsWith(`:${WEB_PORT}`)) {
    console.log(C.warn(`Web dang o cong ${web.url} chu khong phai ${WEB_PORT} — bo nay khoi truoc khi ghim cong.`));
    console.log(C.dim('Muon ve dung cong ghim: stop-open-design.cmd roi mo lai.'));
  }
  for (const [port, label] of [[DAEMON_PORT, 'daemon'], [WEB_PORT, 'web']]) {
    const managed = label === 'daemon' ? daemon : web;
    if (managed.state !== 'running' && await portBusy(port)) {
      const pid = listeningPid(port);
      console.log(C.warn(`Cong ${port} (${label}) dang bi tien trinh ngoai tools-dev giu${pid == null ? '' : ` (pid ${pid})`}.`));
    }
  }
  warnOtherNamespaces();

  const desired = readDesired();
  const watching = await watchdogRunning();
  console.log(`watchdog: ${watching ? C.ok('dang gac') : C.warn('KHONG gac')}`
    + C.dim(` · muon: daemon=${desired.daemon ? 'bat' : 'tat'} web=${desired.web ? 'bat' : 'tat'}`));
  const mem = readHealth();
  if (daemon.state === 'running' && mem?.heapUsedMB != null) {
    const line = `bo nho  : heap ${mem.heapUsedMB}/${mem.heapLimitMB} MB (${Math.round(mem.heapRatio * 100)}%) · rss ${mem.rssMB} MB`;
    console.log(mem.heapRatio >= HEAP_WARN_RATIOS[0] ? C.warn(line) : C.dim(line));
  }
  const commit = sampleCommitSync();
  if (commit) {
    const line = `commit  : ${commit.committedGB}/${commit.limitGB} GB (${commit.pct}%) · toan may`;
    console.log(commit.pct >= COMMIT_WARN_PCT ? C.warn(line) : C.dim(line));
  }
  const active = daemon.state === 'running' ? activeRuns() : [];
  if (active.length) console.log(C.dim(`run dang chay: ${active.map((r) => `${r.projectId} (${r.id.slice(0, 8)})`).join(', ')}`));
  const lastDeath = latestDeath();
  if (lastDeath) console.log(C.dim(`lan chet gan nhat: ${lastDeath}`));
}

async function cmdServer(options) {
  setDesired({ daemon: true, web: true });
  const server = await ensureServer(options);
  if (server == null) {
    process.exitCode = 1;
    return;
  }
  console.log(C.dim('Server chay doc lap voi cua so desktop; tat han bang stop-open-design.cmd.'));
  warnOtherNamespaces();
  await ensureWatchdog();
  notifyIfBehind();
}

async function cmdDesktop(options) {
  setDesired({ daemon: true, web: true });
  await ensureWatchdog();
  const before = statusOf('desktop');
  if (before.state === 'running') {
    // Ke ca khi status bao cua so dang an: tien trinh con song thi `start
    // desktop` chi tra ve "already running" chu khong dung len mot cua so moi,
    // nen phai tu dua cua so ra truoc o day.
    raiseWindow(before.pid);
    const after = statusOf('desktop');
    if (after.windowVisible) {
      console.log(C.ok('Cua so desktop dang mo san — da dua ra truoc.'));
      console.log(`  ${C.bold(after.url ?? before.url)}`);
      notifyIfBehind();
      return;
    }
    console.log(C.warn('Desktop dang chay nhung cua so khong hien len duoc — mo lai cua so.'));
    toolsDev(['stop', 'desktop']);
  }

  const daemon = statusOf('daemon');
  const web = statusOf('web');
  if (daemon.state === 'running' && web.state === 'running') {
    console.log(C.ok('Server da chay san — dung lai, chi mo them cua so.'));
    console.log(`  daemon : ${C.bold(daemon.url)}`);
    console.log(`  web    : ${C.bold(web.url)}`);
    if (daemon.desktopAuthGateActive === false) {
      // Server khoi kieu chi-server chua bat gate; tools-dev bat buoc phai bat
      // truoc khi co desktop nen no se khoi lai daemon + web dung mot lan.
      console.log(C.warn('Daemon nay chua bat gate desktop-auth — tools-dev se khoi lai daemon + web mot lan.'));
    }
    // Khong truyen --daemon-port: de tools-dev bam vao cong dang chay. Ep cong
    // o day chi tao co hoi bao "dang chay o cong khac" mot cach vo ich.
    if (!toolsDev(['start', 'desktop'])) {
      console.error(C.err('Mo desktop that bai. Log: .tmp\\tools-dev\\default\\logs\\desktop\\'));
      process.exitCode = 1;
      return;
    }
  } else {
    // Chi soi cong khi tools-dev chua co daemon — daemon cua chinh no cung tra
    // loi /api/health, khong duoc coi la "daemon la".
    if (daemon.state !== 'running' && !await clearPort(DAEMON_PORT, 'daemon', options)) {
      process.exitCode = 1;
      return;
    }
    // Khoi ca ba trong MOT lenh, khong start daemon roi start desktop: khoi
    // roi rac thi daemon len ma chua bat gate desktop-auth, va lenh
    // `start desktop` sau do se restart lai daemon + web de bat gate
    // (tools/dev/src/desktop-auth-gate.ts) — dung server dang chay.
    if (web.state !== 'running' && !await clearPort(WEB_PORT, 'web', options)) {
      process.exitCode = 1;
      return;
    }
    console.log('Dang khoi daemon + web + desktop...');
    if (!toolsDev(['start', '--daemon-port', DAEMON_PORT, '--web-port', WEB_PORT, ...prodWebArgs()])) {
      console.error(C.err('Khoi that bai. Log: .tmp\\tools-dev\\default\\logs\\'));
      process.exitCode = 1;
      return;
    }
  }

  // Cua so chi hien sau khi trang dau mount, va web dev bien dich theo yeu cau
  // — ham nong sau khi da phat lenh mo, de doi cung luc Electron doi.
  await warmWeb(statusOf('web').url);

  for (let i = 0; i < 10; i += 1) {
    const s = statusOf('desktop');
    if (s.windowVisible) {
      raiseWindow(s.pid);
      console.log(C.ok('Cua so desktop da hien.'));
      console.log(C.dim('Dong cua so KHONG tat server — van code va mo browser duoc.'));
      warnOtherNamespaces();
      notifyIfBehind();
      return;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  console.log(C.warn('Cua so chua hien. Xem: .tmp\\tools-dev\\default\\logs\\desktop\\latest.log'));
}

/**
 * Dua cua so ra truoc. Electron mo len nhung khong tu gianh focus, va
 * lan truoc chu he tuong app "mat" chi vi no nam duoi cac cua so khac.
 * Loi o day khong bao gio duoc lam hong lan mo app.
 */
function raiseWindow(pid) {
  if (!pid || process.platform !== 'win32') return;
  const ps = `
Add-Type @'
using System; using System.Runtime.InteropServices;
public class W {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
}
'@
$p = Get-Process -Id ${pid} -EA SilentlyContinue
if ($p -and $p.MainWindowHandle -ne 0) {
  [W]::ShowWindow($p.MainWindowHandle, 9) | Out-Null
  [W]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
}`;
  spawnSync('powershell', ['-NoProfile', '-Command', ps], {
    stdio: 'ignore',
    timeout: 15_000,
    windowsHide: true,
  });
}

/**
 * `stop` la loi thoat duy nhat cua server. `stop desktop` chi dong cua so —
 * dung khi chi muon tra man hinh ve ma van giu server cho browser.
 */
async function cmdStop(target, { force = false } = {}) {
  if (target === 'desktop') {
    toolsDev(['stop', 'desktop']);
    const web = statusOf('web');
    console.log(C.ok('Da dong cua so desktop. Server van chay.'));
    if (web.url) console.log(`  web: ${C.bold(web.url)}`);
    return true;
  }

  // Tat daemon la cat ngang moi run dang chay, ke ca run cua phien khac ("Run interrupted because the daemon
  // restarted"). Hang rao nam o day vi moi harness deu di qua lenh nay; hook cua Claude khong phu Codex.
  const active = !force && await portBusy(DAEMON_PORT) ? activeRuns() : [];
  if (active.length) {
    console.error(C.err(`Con ${active.length} run dang chay — KHONG tat (tat la cat ngang chung):`));
    for (const r of active) {
      console.error(`  ${r.projectId} · run ${r.id} · cap nhat ${Math.round(r.idleMs / 1000)}s truoc`);
    }
    console.error('Doi run xong (node od-local.mjs status) hoac, khi chu cac run da dong y, them --force.');
    process.exitCode = 1;
    return false;
  }

  // Ghi "muon tat" TRUOC khi dung, de watchdog khong khoi lai trong luc dang tat.
  setDesired({ daemon: false, web: false });
  toolsDev(['stop']);
  // Daemon mo ngoai tools-dev (start-open-design.cmd cho MCP) khong nam trong
  // pham vi `tools-dev stop`, nhung voi chu he no van la "server".
  if (await portBusy(DAEMON_PORT)) {
    const pid = listeningPid(DAEMON_PORT);
    if (pid == null) {
      console.log(C.warn(`Cong ${DAEMON_PORT} van co tien trinh tra loi nhung khong tra ra pid.`));
    } else {
      console.log(C.warn(`Con daemon ngoai tools-dev giu cong ${DAEMON_PORT} (pid ${pid}) — dang dung.`));
      killTree(pid);
    }
  }
  console.log(C.ok('Da tat server.'));
  return true;
}

const RUNS_DIR = join(ROOT, '.od', 'runs');
const RUN_TERMINAL = new Set(['succeeded', 'failed', 'canceled']);
const RUN_ACTIVE_WINDOW_MS = 30 * 60_000;

/**
 * Run chua ket thuc va con ghi trong 30 phut gan day. Loc theo mtime truoc khi doc: state.json moi run ~180 KB va
 * co hang tram run. Run "running" im lau hon cua so la xac cua mot lan daemon chet, khong phai run song.
 */
function activeRuns() {
  const out = [];
  let ids;
  try { ids = readdirSync(RUNS_DIR); } catch { return out; }
  const now = Date.now();
  for (const id of ids) {
    try {
      const statePath = join(RUNS_DIR, id, 'state.json');
      let touched = statSync(statePath).mtimeMs;
      try { touched = Math.max(touched, statSync(join(RUNS_DIR, id, 'events.jsonl')).mtimeMs); } catch { /* chua co event */ }
      if (now - touched > RUN_ACTIVE_WINDOW_MS) continue;
      const state = JSON.parse(readFileSync(statePath, 'utf8'));
      if (RUN_TERMINAL.has(state.status)) continue;
      out.push({ id, projectId: state.projectId ?? '?', status: state.status, idleMs: now - touched });
    } catch { /* thu muc khong phai run hoac dang ghi do */ }
  }
  return out;
}

/* ---------------------------------------------------------------- */

/*
 * Cap nhat theo BAN PHAT HANH (chot 2026-10-10): checkout chay tren nhanh
 * `ka/v<x.y.z>` = tag phat hanh upstream `open-design-v<x.y.z>` + cac commit
 * rieng cua may nay xep len tren. `update` so tag goc cua HEAD voi tag phat
 * hanh moi nhat tren origin; `--apply` xep lai cac commit rieng len tag moi
 * trong mot worktree tam (loi xung dot thi checkout chinh khong bi dong toi),
 * roi moi dung server, chuyen nhanh va build lai.
 *
 * Day la shallow clone, nen tag luon lay kem `--depth` du sau de cherry-pick.
 */
const RELEASE_PREFIX = 'open-design-v';
const RELEASE_RE = /^open-design-v(\d+)\.(\d+)\.(\d+)$/; // bo qua tag tien phat hanh (-beta, -rc...)
const RELEASE_WT_DIR = join(ROOT, '..', '..', '_wt', 'open-design', 'review');

function releaseVersion(tag) {
  const m = RELEASE_RE.exec(tag);
  return m ? m.slice(1).map(Number) : null;
}

function compareRelease(a, b) {
  const va = releaseVersion(a);
  const vb = releaseVersion(b);
  for (let i = 0; i < 3; i += 1) if (va[i] !== vb[i]) return va[i] - vb[i];
  return 0;
}

/** Tag phat hanh moi nhat tren origin, hoac null khi khong hoi duoc. */
function latestReleaseTag({ timeout = 30_000 } = {}) {
  const r = spawnSync('git', ['ls-remote', '--tags', '--refs', 'origin', `${RELEASE_PREFIX}*`], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
  if (r.status !== 0) return null;
  const tags = r.stdout.split('\n')
    .map((l) => l.split('\t')[1]?.replace('refs/tags/', '').trim())
    .filter((t) => t && releaseVersion(t));
  return tags.sort(compareRelease).at(-1) ?? null;
}

/** Tag phat hanh ma HEAD dang dung len tren, hoac null. */
function currentReleaseTag() {
  try {
    return git(['describe', '--tags', '--abbrev=0', '--match', `${RELEASE_PREFIX}*`, 'HEAD']);
  } catch {
    return null;
  }
}

/** Bao mot dong neu co ban phat hanh moi — nuot moi loi, khong chan luong mo app. */
function notifyIfBehind() {
  try {
    const current = currentReleaseTag();
    const latest = latestReleaseTag({ timeout: 20_000 });
    if (!current || !latest || !releaseVersion(current) || compareRelease(latest, current) <= 0) return;
    console.log('');
    console.log(C.warn(`Co ban phat hanh moi: ${current} -> ${latest}. Cap nhat: check-open-design-update.cmd --apply`));
  } catch { /* khong bao gio chan luong mo app */ }
}

async function cmdUpdate(apply, { force = false } = {}) {
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  const current = currentReleaseTag();
  console.log(C.dim(`nhanh: ${branch} · ban goc: ${current ?? '(khong xac dinh)'} · dang hoi origin...`));

  const latest = latestReleaseTag();
  if (!latest) {
    console.error(C.err('Khong lay duoc danh sach tag phat hanh tu origin (mang hoac remote).'));
    process.exitCode = 1;
    return;
  }
  // A machine that never ran a release branch (fresh clone on main) can still adopt a prepared ka/v<latest>.
  const preparedForLatest = spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/ka/v${latest.slice(RELEASE_PREFIX.length)}`], {
    cwd: ROOT, encoding: 'utf8', windowsHide: true,
  }).stdout.trim();
  if ((!current || !releaseVersion(current)) && apply && preparedForLatest) {
    console.log(C.warn(`HEAD khong nam tren tag phat hanh nao; dung nhanh da xep san ka/v${latest.slice(RELEASE_PREFIX.length)}.`));
    return applyRelease({ branch, latest, patches: [], force });
  }
  if (!current || !releaseVersion(current)) {
    console.error(C.err(`HEAD khong nam tren tag phat hanh nao (${RELEASE_PREFIX}x.y.z) — khong tu cap nhat.`));
    console.error(C.dim(`Chuyen tay: git fetch --depth=300 origin tag ${latest}; git switch -c ka/${latest.slice(RELEASE_PREFIX.length - 1)} ${latest}; roi cherry-pick commit rieng.`));
    process.exitCode = 1;
    return;
  }

  const patches = git(['rev-list', '--reverse', `${current}..HEAD`]).split('\n').filter(Boolean);
  const patchList = () => patches.forEach((c) => console.log('  ' + git(['log', '-1', '--format=%h %s', c])));

  if (compareRelease(latest, current) <= 0) {
    console.log(C.ok(`Da la ban phat hanh moi nhat (${latest}) · ${patches.length} commit rieng.`));
    return;
  }

  console.log(C.warn(`Co ban phat hanh moi: ${current} -> ${latest}`));
  if (patches.length) {
    console.log(C.dim(`Se xep lai ${patches.length} commit rieng len ${latest}:`));
    patchList();
  }

  if (!apply) {
    console.log('');
    console.log('Cap nhat bang:  check-open-design-update.cmd --apply');
    console.log(C.dim('(xep lai commit rieng trong worktree tam, dung server, chuyen nhanh, cai lai dependency, build lai ca web)'));
    return;
  }

  return applyRelease({ branch, latest, patches, force });
}

async function applyRelease({ branch, latest, patches, force }) {
  // File chua theo doi (probe, .cmd trong .git/info/exclude) khong chan; chi thay doi da theo doi moi chan.
  const dirty = git(['status', '--porcelain', '--untracked-files=no']);
  if (dirty) {
    console.error(C.err('Cay lam viec con thay doi chua commit — dung lai:'));
    console.error(dirty);
    process.exitCode = 1;
    return;
  }

  const ver = latest.slice(RELEASE_PREFIX.length);
  const newBranch = `ka/v${ver}`;
  console.log(C.bold(`\n> git fetch --depth=300 origin tag ${latest}`));
  const f = spawnSync('git', ['fetch', '--quiet', '--depth=300', 'origin', 'tag', latest], {
    cwd: ROOT, stdio: 'inherit', windowsHide: true,
  });
  if (f.status !== 0) {
    console.error(C.err('Khong lay duoc tag — dung lai, chua dong gi.'));
    process.exitCode = 1;
    return;
  }

  // Nhanh ka/v<ver> da xep san (xep tay sau xung dot, hoac lay tu fork cua may khac):
  // dung thang neu no dung tren tag moi, khong cherry-pick lai.
  const prepared = spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${newBranch}`], {
    cwd: ROOT, encoding: 'utf8', windowsHide: true,
  }).stdout.trim();
  const preparedOk = Boolean(prepared) && spawnSync('git', ['merge-base', '--is-ancestor', latest, prepared], {
    cwd: ROOT, stdio: 'ignore', windowsHide: true,
  }).status === 0;
  if (prepared && !preparedOk) {
    console.error(C.err(`Nhanh ${newBranch} da co nhung khong nam tren ${latest} — dung lai, chua dong gi.`));
    process.exitCode = 1;
    return;
  }
  let newHead = prepared;
  if (preparedOk) {
    console.log(C.ok(`Dung nhanh da xep san ${newBranch} (${prepared.slice(0, 7)}), bo qua cherry-pick.`));
  } else {
  // Xep commit rieng trong worktree tam: xung dot thi checkout chinh va server van nguyen.
  const wt = join(RELEASE_WT_DIR, `od-release-${ver}-${Date.now()}`);
  const dropWorktree = () => {
    try { rmSync(wt, { recursive: true, force: true }); } catch { /* prune ben duoi van don ban ghi */ }
    spawnSync('git', ['worktree', 'prune'], { cwd: ROOT, stdio: 'ignore', windowsHide: true });
  };
  mkdirSync(RELEASE_WT_DIR, { recursive: true });
  if (spawnSync('git', ['worktree', 'add', '--quiet', '--detach', wt, latest], {
    cwd: ROOT, stdio: 'inherit', windowsHide: true,
  }).status !== 0) {
    console.error(C.err('Khong tao duoc worktree tam — dung lai, chua dong gi.'));
    dropWorktree();
    process.exitCode = 1;
    return;
  }
  for (const c of patches) {
    // --empty=drop: commit da duoc upstream nhan vao ban moi thi bo qua, khong bao loi.
    const r = spawnSync('git', ['cherry-pick', '-x', '--empty=drop', c], {
      cwd: wt, stdio: 'ignore', windowsHide: true,
    });
    if (r.status !== 0) {
      console.error(C.err(`\nXung dot khi xep ${git(['log', '-1', '--format=%h %s', c])} len ${latest}.`));
      console.error(C.dim('Checkout chinh va server chua bi dong toi. Xep tay trong mot worktree roi chuyen nhanh.'));
      spawnSync('git', ['cherry-pick', '--abort'], { cwd: wt, stdio: 'ignore', windowsHide: true });
      dropWorktree();
      process.exitCode = 1;
      return;
    }
  }
  newHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: wt, encoding: 'utf8', windowsHide: true }).trim();
  dropWorktree();
  const kept = git(['rev-list', '--count', `${latest}..${newHead}`]);
  console.log(C.ok(`Da xep ${kept}/${patches.length} commit rieng len ${latest} (${newHead.slice(0, 7)}).`));
  }

  // INC-1023: moving to a release branch that lacks a KA fix lost three of them. Refuse until each is in, equivalent or marked.
  const ports = releasePortGate(newHead, [branch === 'HEAD' ? git(['rev-parse', 'HEAD']) : branch]);
  if (!ports.ok) {
    printPortLedger(ports);
    console.error(C.err(`\nNhanh moi thieu commit KA — chua dung server, chua chuyen nhanh. Port (cherry-pick -x) vao ${newBranch} hoac ghi ${LEDGER_FILE} (status ported|dropped + reason).`));
    process.exitCode = 1;
    return;
  }

  // Dung ca daemon ngoai tools-dev: build se ghi de apps/daemon/dist, ma
  // tien trinh dang chay khoa file do tren Windows.
  console.log('\nDong cac tien trinh dang chay...');
  // A checkout that was never built has no tools-dev and nothing running to stop.
  if (existsSync(TOOLS_DEV) && !await cmdStop(undefined, { force })) return;

  const steps = [
    // -C: chay lai --apply sau mot lan build hong thi ghi de nhanh cung ten.
    ['git', ['switch', '-C', newBranch, newHead]],
    ['pnpm', ['install']],
    ['pnpm', ['--filter', '@open-design/tools-dev', 'build']],
    ['pnpm', ['--filter', '@open-design/daemon', 'build']],
    ['pnpm', ['--filter', '@open-design/desktop', 'build']],
    // Web chay ban production: source moi ma khong build lai thi UI cu noi voi daemon moi.
    ['pnpm', ['--filter', '@open-design/web', 'build'], WEB_BUILD_ENV],
  ];
  for (const [cmd, args, extraEnv] of steps) {
    console.log(C.bold(`\n> ${cmd} ${args.join(' ')}`));
    const r = spawnSync(cmd, args, {
      cwd: ROOT,
      stdio: 'inherit',
      shell: true,
      windowsHide: true,
      env: extraEnv == null ? process.env : { ...process.env, ...extraEnv },
    });
    if (r.status !== 0) {
      console.error(C.err(`\nBuoc "${cmd} ${args.join(' ')}" that bai — dung lai.`));
      console.error(C.dim(`Lui ve ban cu: git switch ${branch}, roi chay lai cac buoc pnpm o tren.`));
      process.exitCode = 1;
      return;
    }
  }

  console.log(C.ok(`\nDa cap nhat len ${latest} (nhanh ${newBranch}, ${git(['rev-parse', '--short', 'HEAD'])}). Nhanh cu ${branch} van giu.`));
  console.log('Mo lai bang: start-open-design-desktop.cmd');
}

/* ---------------------------------------------------------------- */
/* Release-port gate (INC-1023)                                      */

/** Local ka/* branches plus `extra` refs. */
function kaReleaseSources(extra = []) {
  const heads = git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/ka/']).split('\n').filter(Boolean);
  return [...new Set([...extra, ...heads])].filter((ref) => ref && ref !== 'HEAD');
}

function releasePortGate(target, extraSources = [], { sources } = {}) {
  const ledgerPath = join(ROOT, LEDGER_FILE);
  return releasePortLedger({
    git,
    target,
    sources: sources ?? kaReleaseSources(extraSources),
    ledgerText: existsSync(ledgerPath) ? readFileSync(ledgerPath, 'utf8') : '',
  });
}

function printPortLedger(r) {
  const short = (sha) => sha.slice(0, 10);
  console.log(C.dim(`dich: ${r.target} · goc phat hanh: ${r.targetBase ?? '(khong xac dinh)'}`));
  for (const e of r.entries) {
    const why = e.state === 'equivalent' ? ` = ${short(e.by)}` : e.reason ? ` — ${e.reason}` : '';
    const line = `${e.state.padEnd(10)} ${short(e.sha)} ${e.subject} [${e.source}]${why}`;
    console.log(e.state === 'missing' ? C.err(line) : line);
  }
  for (const s of r.unknownSources) console.log(C.err(`unknown    ${s}: khong co tag open-design-v* nao — khong tach duoc commit KA`));
  for (const err of r.ledgerErrors) console.log(C.err(`ledger     ${err}`));
}

function cmdPorts(args) {
  const values = (flag) => args.flatMap((a, i) => (a === flag && args[i + 1] ? [args[i + 1]] : []));
  const target = values('--target').at(-1) ?? 'HEAD';
  const explicit = values('--source');
  const r = releasePortGate(target, [], explicit.length ? { sources: explicit } : {});
  if (args.includes('--json')) {
    console.log(JSON.stringify(r, null, 2));
  } else {
    printPortLedger(r);
    console.log(r.ok
      ? `PASS ports (${r.entries.length} commit KA)`
      : `FAIL ports (${r.missing.length} thieu, ${r.unknownSources.length} nguon khong ro, ${r.ledgerErrors.length} loi ledger)`);
  }
  process.exitCode = r.ok ? 0 : 1;
}

/* ---------------------------------------------------------------- */
/* Web production build                                              */

// `tools-dev --prod` doc apps/web/.next voi OD_WEB_OUTPUT_MODE=server; build
// thieu bien nay thi Next xuat static export, sidecar khong chay duoc.
const WEB_BUILD_ENV = { NODE_ENV: 'production', OD_WEB_OUTPUT_MODE: 'server', OD_WEB_PROD: '1', OD_PORT: DAEMON_PORT };

/** Co `--prod` cho lenh khoi web khong. Chua co ban build thi lui ve dev va noi ro. */
function prodWebArgs() {
  if (process.env.OD_LOCAL_WEB_DEV === '1') return [];
  if (!existsSync(WEB_BUILD_ID)) {
    console.log(C.warn('Chua co ban build web — chay ban dev (lan mo dau cham). Build: node od-local.mjs build-web'));
    return [];
  }
  try {
    const builtAt = statSync(WEB_BUILD_ID).mtimeMs;
    const headAt = Number(git(['log', '-1', '--format=%ct'])) * 1000;
    if (headAt > builtAt) {
      console.log(C.warn('Ban build web cu hon source dang checkout — chay: node od-local.mjs build-web (khi web tat).'));
    }
  } catch { /* khong doc duoc git thi bo qua canh bao */ }
  return ['--prod'];
}

/**
 * Build lai web. Doi web dang tat: Next production doc chunk trong .next theo
 * yeu cau, ghi de luc no dang chay la UI hong giua chung.
 */
function cmdBuildWeb() {
  if (statusOf('web').state === 'running') {
    console.error(C.err('Web dang chay — tat web truoc (node tools\\dev\\dist\\index.mjs stop web), build, roi node od-local.mjs server.'));
    process.exitCode = 1;
    return;
  }
  console.log(C.bold('> pnpm --filter @open-design/web build'));
  const r = spawnSync('pnpm', ['--filter', '@open-design/web', 'build'], {
    cwd: ROOT,
    stdio: 'inherit',
    shell: true,
    windowsHide: true,
    env: { ...process.env, ...WEB_BUILD_ENV },
  });
  if (r.status !== 0) {
    console.error(C.err('Build web that bai.'));
    process.exitCode = 1;
    return;
  }
  console.log(C.ok('Da build web. Khoi: node od-local.mjs server'));
}

/* ---------------------------------------------------------------- */
/* Watchdog                                                          */

function readDesired() {
  try {
    const d = JSON.parse(readFileSync(DESIRED_FILE, 'utf8'));
    return { daemon: d.daemon !== false, web: d.web !== false };
  } catch {
    // Chua co file: coi nhu muon bat — watchdog chi duoc bat boi lenh khoi.
    return { daemon: true, web: true };
  }
}

function setDesired(patch) {
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    const next = { ...readDesired(), ...patch, updatedAt: new Date().toISOString() };
    writeFileSync(DESIRED_FILE, JSON.stringify(next, null, 2));
  } catch (e) {
    console.log(C.warn(`Khong ghi duoc ${DESIRED_FILE}: ${e.message}`));
  }
}

/** Watchdog co dang song khong — pipe ten co dinh la khoa mot-ban-chay. */
function watchdogRunning() {
  return new Promise((resolve) => {
    const s = connect(WATCH_PIPE);
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
  });
}

/**
 * Bat watchdog neu chua co. Spawn thang node detached: `conhost --headless`
 * bat kieu detached thoat ngay ma khong chay gi (do 2026-10-03), nen chi Run key
 * luc logon moi dung conhost. Bo bien ANTHROPIC_/CLAUDE/CODEX_ cua phien goi
 * lenh — watchdog song lau va se khoi lai daemon, khong duoc mang moi truong
 * cua mot phien agent vao do.
 */
async function ensureWatchdog() {
  if (process.platform !== 'win32' || process.env.OD_LOCAL_NO_WATCHDOG === '1') return;
  if (await watchdogRunning()) return;
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(ANTHROPIC_|CLAUDE|CODEX_)/i.test(k)) continue;
    env[k] = v;
  }
  const child = spawn(process.execPath, [join(ROOT, 'od-local.mjs'), 'watch'], {
    cwd: ROOT,
    env,
    detached: true, // console-ok: watchdog phai song qua lenh goi no; entry tu viet, moi spawn trong file nay co windowsHide
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  console.log(C.dim('watchdog: da bat (daemon/web chet khong sach se tu khoi lai)'));
}

function wlog(msg, data) {
  const line = `${new Date().toISOString()} ${msg}${data === undefined ? '' : ` ${JSON.stringify(data)}`}\n`;
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    try {
      if (statSync(WATCH_LOG).size > 1_000_000) renameSync(WATCH_LOG, `${WATCH_LOG}.1`);
    } catch { /* chua co log */ }
    appendFileSync(WATCH_LOG, line);
  } catch { /* log hong khong duoc lam chet watchdog */ }
}

function readHealth() {
  try {
    const h = JSON.parse(readFileSync(HEALTH_FILE, 'utf8'));
    const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
    const mb = (bytes) => (Number.isFinite(bytes) ? Math.round(bytes / 1048576) : null);
    const last = Array.isArray(h.samples) && h.samples.length ? h.samples[h.samples.length - 1] : null;
    return {
      state: h.state ?? null,
      pid: h.pid ?? null,
      bootId: h.bootId ?? null,
      exitCode: h.exitCode ?? null,
      startedAt: iso(h.startedAt),
      updatedAt: iso(h.updatedAt),
      rssPeakMB: h.peaks?.rss ? Math.round(h.peaks.rss / 1048576) : null,
      eventLoopMaxMs: h.peaks?.eventLoopDelayMaxMs ? Math.round(h.peaks.eventLoopDelayMaxMs) : null,
      sampledAt: iso(last?.at),
      heapUsedMB: mb(last?.heapUsed),
      heapLimitMB: mb(h.heapLimit),
      heapRatio: last?.heapUsed && h.heapLimit ? last.heapUsed / h.heapLimit : null,
      rssMB: mb(last?.rss),
      // Vai mau cuoi (moi phut mot mau) — cho thay bo nho leo dan hay nhay mot phat truoc khi chet.
      samples: Array.isArray(h.samples)
        ? h.samples.map((s) => ({ at: iso(s.at), heapUsedMB: mb(s.heapUsed), oldSpaceMB: mb(s.oldSpace), largeObjectMB: mb(s.largeObject), externalMB: mb(s.external), rssMB: mb(s.rss) }))
        : [],
      inflight: h.inflight ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * Node report cua lan chet (V8 fatal error). Daemon xoa thu muc nay ngay luc khoi lai, nen phai doc TRUOC khi
 * khoi lai. Chi giu phan chan doan: report goc chua bien moi truong va dong lenh.
 */
function readFatalReports() {
  try {
    return readdirSync(FATAL_REPORTS_DIR).filter((f) => f.endsWith('.json')).slice(-3).map((name) => {
      try {
        const r = JSON.parse(readFileSync(join(FATAL_REPORTS_DIR, name), 'utf8'));
        return {
          name,
          trigger: r.header?.trigger ?? null,
          event: r.header?.event ?? null,
          dumpEventTime: r.header?.dumpEventTime ?? null,
          javascriptStack: r.javascriptStack ?? null,
          nativeStack: Array.isArray(r.nativeStack) ? r.nativeStack.slice(0, 25) : null,
          javascriptHeap: r.javascriptHeap ?? null,
          resourceUsage: r.resourceUsage ?? null,
        };
      } catch (e) {
        return { name, unreadable: String(e?.message ?? e) };
      }
    });
  } catch {
    return [];
  }
}

function tailLines(file, n) {
  try {
    const text = readFileSync(file, 'utf8');
    return text.split('\n').slice(-n - 1).join('\n');
  } catch {
    return null;
  }
}

function latestDeath() {
  try {
    const files = readdirSync(DEATHS_DIR).filter((f) => f.endsWith('.json')).sort();
    return files.length ? join(DEATHS_DIR, files[files.length - 1]) : null;
  } catch {
    return null;
  }
}

async function httpOk(url, timeoutMs) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return r.ok;
  } catch {
    return false;
  }
}

/** Dong CSV cua typeperf -> { at, committedGB, limitGB, pct }; null khi khong doc duoc. */
function parseCommit(out) {
  const row = String(out).split(/\r?\n/).find((l) => /^"\d/.test(l));
  if (!row) return null;
  const [, committed, limit] = row.split('","').map((s) => Number(s.replace(/"/g, '')));
  if (!(committed > 0 && limit > 0)) return null;
  return {
    at: new Date().toISOString(),
    committedGB: Number((committed / 2 ** 30).toFixed(1)),
    limitGB: Number((limit / 2 ** 30).toFixed(1)),
    pct: Number(((100 * committed) / limit).toFixed(1)),
  };
}

function sampleCommit() {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('typeperf', [...COMMIT_COUNTERS, '-sc', '1'], { windowsHide: true, timeout: 10_000 },
      (err, stdout) => resolve(err ? null : parseCommit(stdout)));
  });
}

function sampleCommitSync() {
  if (process.platform !== 'win32') return null;
  try {
    return parseCommit(execFileSync('typeperf', [...COMMIT_COUNTERS, '-sc', '1'], {
      windowsHide: true, timeout: 10_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }));
  } catch {
    return null;
  }
}

/** 10 tien trinh giu private bytes lon nhat — ai dang an commit luc chet. */
function topPrivate() {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      "Get-Process | Sort-Object PrivateMemorySize64 -Descending | Select-Object -First 10 Id,ProcessName,"
      + "@{n='privMB';e={[int]($_.PrivateMemorySize64/1MB)}} | ConvertTo-Json -Compress"],
    { windowsHide: true, timeout: 15_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return JSON.parse(out);
  } catch {
    return null;
  }
}

/** Ghi bang chung lan chet de lan sau tim ra thu pham (lan 16:58 khong de lai gi). */
function recordDeath(kind, health, commitSamples = null) {
  try {
    mkdirSync(DEATHS_DIR, { recursive: true });
    const at = new Date().toISOString();
    const file = join(DEATHS_DIR, `${at.replace(/[:.]/g, '-')}-${kind}.json`);
    writeFileSync(file, JSON.stringify({
      kind,
      detectedAt: at,
      health,
      // Commit ca may truoc luc chet (mau moi 30 s) + mau ngay luc phat hien; crash 0xC0000409 04-10/10 nghi do may can commit.
      commitSamples: [...(commitSamples ?? []), sampleCommitSync()].filter(Boolean),
      topPrivate: topPrivate(),
      // exitCode null + state running: tien trinh bi ket lieu tu ngoai hoac crash native, khong di qua process.exit.
      // Dong "[sidecar-supervisor] daemon target ... exited code=" trong log la ma thoat that.
      fatalReports: kind.startsWith('daemon') ? readFatalReports() : null,
      activeRuns: kind.startsWith('daemon') ? activeRuns() : null,
      daemonLogTail: kind.startsWith('daemon') ? tailLines(DAEMON_LOG, 200) : null,
    }, null, 2));
    return file;
  } catch {
    return null;
  }
}

async function cmdWatch() {
  // Khoa mot-ban-chay: pipe ten co dinh. Ban thu hai thay EADDRINUSE thi thoat.
  const lock = createServer((s) => s.end());
  try {
    await new Promise((resolve, reject) => {
      lock.once('error', reject);
      lock.listen(WATCH_PIPE, resolve);
    });
  } catch (e) {
    if (e.code === 'EADDRINUSE') {
      console.log('watchdog da chay — khong bat them');
      return;
    }
    throw e;
  }
  wlog('watchdog bat', {
    pid: process.pid, intervalMs: WATCH_INTERVAL_MS, policy: WATCH_POLICY, wmiLaunch: WMI_LAUNCH, procdump: PROCDUMP_ON,
    restartDelayCapMs: RESTART_DELAY_CAP_MS, nodeOptionsStripped: SANITIZED_NODE_OPTIONS.stripped,
  });

  let daemonMiss = 0;
  let webMiss = 0;
  let hung = 0;
  let cleanNoted = false;
  // Backoff theo tung app: attempts = so lan khoi lai tu lan cuoi app song on dinh >= RESTART_HEALTHY_RESET_MS.
  const backoff = { daemon: { attempts: 0, nextAt: 0, healthySince: null }, web: { attempts: 0, nextAt: 0, healthySince: null } };
  function noteHealthy(kind, now) {
    const b = backoff[kind];
    if (b.healthySince == null) b.healthySince = now;
    if (b.attempts > 0 && now - b.healthySince >= RESTART_HEALTHY_RESET_MS) {
      wlog(`${kind} song on dinh — xoa backoff`, { attempts: b.attempts });
      b.attempts = 0;
      b.nextAt = 0;
    }
  }

  // Canh bao truoc khi cham tran: moi nguong mot lan cho moi lan khoi daemon, va moi cu nhay >= HEAP_JUMP_WARN_MB
  // giua hai mau lien tiep (daemon lay mau moi phut). Chi ghi log — watchdog khong tu khoi lai daemon vi bo nho,
  // khoi lai la cat ngang run.
  const memSeen = { bootId: null, level: 0, sampledAt: null, heapUsedMB: null };
  function warnMemory(health) {
    if (!health || health.heapUsedMB == null || health.sampledAt == null) return;
    if (memSeen.bootId !== health.bootId) Object.assign(memSeen, { bootId: health.bootId, level: 0, sampledAt: null, heapUsedMB: null });
    if (memSeen.sampledAt === health.sampledAt) return;
    const snapshot = {
      heapUsedMB: health.heapUsedMB, heapLimitMB: health.heapLimitMB, rssMB: health.rssMB,
      tyLe: health.heapRatio == null ? null : Number(health.heapRatio.toFixed(2)), mau: health.sampledAt,
    };
    if (memSeen.heapUsedMB != null && health.heapUsedMB - memSeen.heapUsedMB >= HEAP_JUMP_WARN_MB) {
      wlog('CANH BAO bo nho daemon nhay vot', { ...snapshot, truocDoMB: memSeen.heapUsedMB });
    }
    const level = HEAP_WARN_RATIOS.filter((ratio) => health.heapRatio != null && health.heapRatio >= ratio).length;
    if (level > memSeen.level) {
      wlog(`CANH BAO bo nho daemon vuot ${Math.round(HEAP_WARN_RATIOS[level - 1] * 100)}% tran heap`, snapshot);
      memSeen.level = level;
    }
    memSeen.sampledAt = health.sampledAt;
    memSeen.heapUsedMB = health.heapUsedMB;
  }

  const commitRing = [];
  let commitWarnedAt = 0;
  async function tickCommit() {
    const sample = await sampleCommit();
    if (!sample) return;
    commitRing.push(sample);
    if (commitRing.length > COMMIT_RING) commitRing.shift();
    if (sample.pct >= COMMIT_WARN_PCT && Date.now() - commitWarnedAt >= COMMIT_WARN_EVERY_MS) {
      commitWarnedAt = Date.now();
      wlog('CANH BAO commit may gan tran', sample);
    }
  }
  tickCommit();
  setInterval(tickCommit, COMMIT_SAMPLE_MS);

  // Khoi lai qua dung ham cua lenh tay (ensureDaemon/ensureServer). Khong bao gio bo cuoc (INC-1023: ban cu dung 30 phut
  // sau 3 lan that bai, daemon nam chet > 25 phut): giua hai lan thu cho restartDelayMs (15 s -> tran 5 phut), moi lan ghi
  // ly do — ma thoat + dong loi cua lan khoi truoc, doc tu log daemon.
  async function restart(kind, health) {
    const now = Date.now();
    const b = backoff[kind];
    b.healthySince = null;
    if (now < b.nextAt) return;
    b.attempts += 1;
    const attempt = b.attempts;
    const reason = kind === 'daemon' ? describeDaemonExit(tailLines(DAEMON_LOG, 400)) : null;
    // Health con "running" nhung may da khoi dong lai sau mau cuoi: khong phai chet, dung ghi file chet (10/10: reboot
    // nang Node bi dem thanh mot lan chet 0xC0000409 trong bang thong ke).
    const bootAt = now - osUptime() * 1000;
    const lastSeen = Date.parse(health?.updatedAt ?? '') || 0;
    if (kind === 'daemon' && health?.state === 'running' && lastSeen && lastSeen < bootAt) {
      wlog('daemon mat do may khoi dong lai — khoi lai, khong tinh la chet', { bootAt: new Date(bootAt).toISOString(), lastSeen: health.updatedAt });
      lastStaleStamp = null;
      const ok = await ensureDaemon();
      wlog(`daemon khoi lai ${ok ? 'xong' : 'THAT BAI'}`, { reason: ok ? null : describeDaemonExit(tailLines(DAEMON_LOG, 400)), staleStamp: lastStaleStamp });
      b.nextAt = Date.now() + restartDelayMs(attempt);
      return;
    }
    // File chet ~25 KB: ghi o lan dau cua chuoi va moi 12 lan sau do (tran 5 phut -> ~1 file/gio khi hong keo dai).
    const evidence = attempt === 1 || attempt % 12 === 0 ? recordDeath(kind, health, commitRing.slice()) : null;
    wlog(`${kind} chet — khoi lai (lan ${attempt})`, { reason, nodeOptionsStripped: SANITIZED_NODE_OPTIONS.stripped, health, evidence });
    lastStaleStamp = null;
    const ok = kind === 'daemon' ? await ensureDaemon() : await ensureServer();
    const delay = restartDelayMs(attempt);
    b.nextAt = Date.now() + delay;
    if (ok) {
      wlog(`${kind} khoi lai xong (lan ${attempt})`, lastStaleStamp ? { staleStamp: lastStaleStamp } : undefined);
    } else {
      const after = kind === 'daemon' ? describeDaemonExit(tailLines(DAEMON_LOG, 400)) : null;
      wlog(`${kind} khoi lai THAT BAI (lan ${attempt}) — thu lai sau ${Math.round(delay / 1000)} s`, { reason: after, staleStamp: lastStaleStamp });
    }
  }

  // Gan ProcDump vao daemon pid moi (xem PROCDUMP_EXE) — chi khi OD_LOCAL_PROCDUMP=1. Debugger chet thi debuggee chet
  // (0xC000013A): procdump con cua watchdog nam trong Job cua resident agent-core va da giet daemon o moi lan Core restart
  // (INC-1023). Nen procdump bat qua WMI (ngoai Job), stdout ghi ra file qua cmd.
  let procdumpPid = null;
  let procdumpMissingLogged = false;
  function ensureProcdump(health) {
    if (!PROCDUMP_ON) return;
    if (!health || health.state !== 'running' || !(health.pid > 0) || health.pid === procdumpPid) return;
    if (!existsSync(PROCDUMP_EXE)) {
      if (!procdumpMissingLogged) { procdumpMissingLogged = true; wlog('procdump khong co — khong gac dump', { exe: PROCDUMP_EXE }); }
      return;
    }
    try { mkdirSync(PROCDUMP_DUMP_DIR, { recursive: true }); } catch { /* ghi log o duoi */ }
    const logPath = join(PROCDUMP_DUMP_DIR, `procdump-${health.pid}.log`);
    const line = `""${PROCDUMP_EXE}" -accepteula -e -ma ${health.pid} "${PROCDUMP_DUMP_DIR}" >> "${logPath}" 2>&1"`;
    const pid = wmiCreate(`cmd.exe /d /s /c ${line}`);
    procdumpPid = health.pid;
    wlog(pid == null ? 'procdump KHONG gan duoc (WMI loi)' : 'procdump gac daemon (ngoai Job, qua WMI)',
      { daemonPid: health.pid, wrapperPid: pid, dumpDir: PROCDUMP_DUMP_DIR, log: logPath });
  }

  // Khoi lai phong ngua khi RSS cao va daemon ranh (xem RSS_RESTART_MB). Ghi file chung thu muc deaths voi kind
  // 'daemon-preventive' de doc duoc chuoi mau bo nho truoc luc khoi lai. Con run thi chi ghi log mot lan moi gio.
  let preventiveAt = 0;
  let preventiveWaitLoggedAt = 0;
  async function maybePreventiveRestart(health, desired) {
    if (!(RSS_RESTART_MB > 0) || !desired.daemon || !health || health.state !== 'running') return;
    if (health.rssMB == null || health.rssMB < RSS_RESTART_MB) return;
    const now = Date.now();
    if (now - preventiveAt < RSS_RESTART_EVERY_MS) return;
    const startedAt = Date.parse(health.startedAt ?? '') || 0;
    if (now - startedAt < RSS_RESTART_MIN_UPTIME_MS) return;
    const active = activeRuns();
    if (active.length) {
      if (now - preventiveWaitLoggedAt >= RSS_RESTART_EVERY_MS) {
        preventiveWaitLoggedAt = now;
        wlog('RSS vuot nguong nhung con run — cho run xong roi khoi lai phong ngua', {
          rssMB: health.rssMB, nguongMB: RSS_RESTART_MB, runs: active.map((r) => `${r.projectId}/${r.id.slice(0, 8)}`),
        });
      }
      return;
    }
    preventiveAt = now;
    const evidence = recordDeath('daemon-preventive', health, commitRing.slice());
    wlog('khoi lai phong ngua: RSS vuot nguong, khong con run', { rssMB: health.rssMB, nguongMB: RSS_RESTART_MB, evidence });
    // Khong dung `tools-dev restart daemon`: do 10/10 no bao "sidecar restart did not acquire endpoint ownership" roi de daemon
    // chet han. Dung stop + duong khoi quen thuoc (ensureDaemon) — daemon khong len thi vong gac ke coi la chet va khoi lai tiep.
    toolsDev(['stop', 'daemon']);
    await new Promise((r) => setTimeout(r, 3_000));
    const ok = await ensureDaemon();
    wlog(`khoi lai phong ngua ${ok ? 'xong' : 'THAT BAI'}`);
  }

  for (;;) {
    await new Promise((r) => setTimeout(r, WATCH_INTERVAL_MS));
    try {
      const desired = readDesired();

      const daemonUp = await httpOk(`http://127.0.0.1:${DAEMON_PORT}/api/health`, 5_000);
      if (daemonUp) {
        noteHealthy('daemon', Date.now());
        if (hung >= 4) wlog('daemon tra loi lai', { sauSoLanTreo: hung });
        daemonMiss = 0;
        hung = 0;
        cleanNoted = false;
        const health = readHealth();
        warnMemory(health);
        ensureProcdump(health);
        await maybePreventiveRestart(health, desired);
      } else if (desired.daemon) {
        if (listeningPid(DAEMON_PORT) != null) {
          // Con giu cong ma khong tra loi: treo, khong phai chet. Khong kill —
          // giet daemon treo la cat ngang run dang chay; chi ghi lai de do.
          hung += 1;
          if (hung === 4) wlog('daemon giu cong nhung khong tra loi /api/health ~1 phut', readHealth());
        } else {
          const health = readHealth();
          if (health?.state === 'clean_shutdown') {
            if (!cleanNoted) wlog('daemon tat sach (tools-dev stop) — ton trong, khong khoi lai');
            cleanNoted = true;
            daemonMiss = 0;
          } else if (++daemonMiss >= 2) {
            daemonMiss = 0;
            await restart('daemon', health);
          }
        }
      }

      const daemonNow = daemonUp || await httpOk(`http://127.0.0.1:${DAEMON_PORT}/api/health`, 5_000);
      if (desired.web && daemonNow && listeningPid(WEB_PORT) == null) {
        if (++webMiss >= 2) {
          webMiss = 0;
          await restart('web', null);
        }
      } else {
        webMiss = 0;
        if (desired.web && daemonNow) noteHealthy('web', Date.now());
      }
    } catch (e) {
      wlog('loi vong gac', { error: String(e?.stack ?? e) });
    }
  }
}

/* ---------------------------------------------------------------- */
/* Doctor — hang rao kiem song INC-1023                              */

/** Moi tien trinh: pid, cha, ten, dong lenh (mot lan goi CIM). */
function processTable() {
  const out = runPowerShell('Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress', 60_000);
  const rows = JSON.parse(out);
  return new Map((Array.isArray(rows) ? rows : [rows]).map((r) => [r.ProcessId, r]));
}

/** pid -> true (trong Job) | false | null (khong mo duoc). */
function inJob(pids) {
  const result = new Map();
  if (!pids.length) return result;
  const out = runPowerShell([
    "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class KaOdJob{[DllImport(\"kernel32.dll\",SetLastError=true)]public static extern IntPtr OpenProcess(uint a,bool b,int p);[DllImport(\"kernel32.dll\",SetLastError=true)]public static extern bool IsProcessInJob(IntPtr h,IntPtr j,out bool r);[DllImport(\"kernel32.dll\")]public static extern bool CloseHandle(IntPtr h);}'",
    `foreach ($p in @(${pids.join(',')})) { $h=[KaOdJob]::OpenProcess(0x1000,$false,$p); if ($h -eq [IntPtr]::Zero) { "$p=null"; continue }; $r=$false; [void][KaOdJob]::IsProcessInJob($h,[IntPtr]::Zero,[ref]$r); [void][KaOdJob]::CloseHandle($h); "$p=$r" }`,
  ].join('; '));
  for (const line of out.split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+)=(True|False|null)$/);
    if (m) result.set(Number(m[1]), m[2] === 'null' ? null : m[2] === 'True');
  }
  return result;
}

/** Hook resolver cua agent-core (no-symlink.ts) tren may nay, neu co — chinh thu da lam hong cac lan khoi lai cua watchdog. */
function agentCoreResolverHook() {
  // Walk up from ROOT: the deployed checkout and lane worktrees sit at different depths under the machine root.
  let base = null;
  for (let dir = ROOT; ; dir = dirname(dir)) {
    const candidate = join(dir, '.agent-runtime', 'core-v2-selfhost');
    if (existsSync(candidate)) { base = candidate; break; }
    if (dirname(dir) === dir) return null;
  }
  try {
    for (const host of readdirSync(base)) {
      const builds = join(base, host, 'core', 'release', 'builds');
      let names = [];
      try { names = readdirSync(builds); } catch { continue; }
      const hit = names.map((b) => join(builds, b, 'tools', 'cutover', 'no-symlink.ts')).filter((f) => existsSync(f))
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
      if (hit) return hit;
    }
  } catch { /* khong co agent-core */ }
  return null;
}

/** htmlparser2 co nap duoc duoi NODE_OPTIONS nay khong (dung duong import cua daemon: dist esm trong store). */
function loadsHtmlparser2(nodeOptions) {
  const store = join(ROOT, 'node_modules', '.pnpm');
  const dir = readdirSync(store).find((e) => e.startsWith('htmlparser2@10.'));
  if (!dir) return { ok: false, detail: 'khong thay htmlparser2@10 trong store' };
  const entry = pathToFileURL(join(store, dir, 'node_modules', 'htmlparser2', 'dist', 'esm', 'index.js')).href;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(entry)}); console.log('loaded')`], {
    env: { ...process.env, NODE_OPTIONS: nodeOptions }, encoding: 'utf8', windowsHide: true, timeout: 60_000,
  });
  const err = String(r.stderr ?? '').split(/\r?\n/).find((l) => /Error/.test(l)) ?? '';
  return { ok: r.status === 0 && /loaded/.test(r.stdout), detail: r.status === 0 ? 'loaded' : err.trim().slice(0, 200) };
}

async function cmdDoctor(json) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });

  // 1. Watchdog song va dang chay ban da sua (khong bo cuoc, khoi qua WMI).
  const running = await watchdogRunning();
  const lastStart = (tailLines(WATCH_LOG, 3000) ?? '').split('\n').filter((l) => l.includes(' watchdog bat ')).pop() ?? '';
  add('watchdog-policy', running && lastStart.includes(`"policy":"${WATCH_POLICY}"`),
    !running ? 'watchdog KHONG chay' : lastStart ? lastStart.trim().slice(0, 240) : 'khong co dong "watchdog bat" trong watchdog.log');

  // 2. The listening daemon is the one the WMI launcher started (outside every caller job), not one a jobbed caller spawned.
  const desired = readDesired();
  const pid = listeningPid(DAEMON_PORT);
  if (process.platform !== 'win32') {
    add('daemon-launch', true, 'khong phai Windows');
  } else if (pid == null) {
    add('daemon-launch', !desired.daemon, desired.daemon ? `khong co tien trinh nghe ${DAEMON_PORT}` : 'daemon dang tat theo desired.json');
  } else {
    const rec = readLaunchProvenance('daemon');
    add('daemon-launch', rec?.via === 'wmi' && rec.pid === pid, rec
      ? `dang nghe pid ${pid}; ban ghi WMI: pid ${rec.pid} luc ${rec.at}${rec.pid === pid ? '' : ' — daemon nay KHONG do launcher WMI khoi'}`
      : `dang nghe pid ${pid}; khong co ban ghi launcher WMI — nguon goc khong ro (co the thuoc Job cua ben goi)`);
    const table = processTable();
    // 3. Khong debugger nao gan vao daemon ma lai nam trong Job (debugger chet -> daemon chet 0xC000013A).
    // procdump spawns no child, so IsProcessInJob is not polluted by libuv's self-join here.
    const dbg = [...table.values()].filter((p) => /procdump/i.test(p.Name ?? '') && new RegExp(`\\s${pid}(\\s|$)`).test(p.CommandLine ?? ''));
    const dbgJobs = inJob(dbg.map((p) => p.ProcessId));
    const badDbg = dbg.filter((p) => dbgJobs.get(p.ProcessId) !== false);
    add('daemon-debugger', badDbg.length === 0, dbg.length
      ? dbg.map((p) => `procdump ${p.ProcessId} ${dbgJobs.get(p.ProcessId) === false ? 'ngoai Job' : 'TRONG Job'}`).join(', ')
      : 'khong co procdump gan vao daemon');
  }

  // 4. Env khoi daemon nap duoc htmlparser2 ca khi ben goi mang hook resolver cua agent-core trong NODE_OPTIONS.
  const hook = agentCoreResolverHook();
  if (!hook) {
    add('launch-env', true, 'may khong co agent-core no-symlink.ts — khong co nguon gay loi nay');
  } else {
    const callerOptions = `--import=${pathToFileURL(hook).href} ${process.env.NODE_OPTIONS ?? ''}`.trim();
    const fixed = loadsHtmlparser2(nodeOptionsWithHeap(sanitizeNodeOptions(callerOptions).value));
    const raw = loadsHtmlparser2(callerOptions);
    add('launch-env', fixed.ok, `env da loc: ${fixed.detail}; env tho (do doi chung): ${raw.ok ? 'loaded' : raw.detail}`);
  }

  const failed = checks.filter((c) => !c.ok);
  if (json) {
    console.log(JSON.stringify({ ok: failed.length === 0, checks }, null, 2));
  } else {
    for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name} — ${c.detail}`);
    console.log(failed.length ? `FAIL doctor (${failed.length}/${checks.length})` : `PASS doctor (${checks.length} kiem)`);
  }
  process.exitCode = failed.length ? 1 : 0;
}

/* ---------------------------------------------------------------- */

const [sub, ...rest] = process.argv.slice(2);
const options = { takeover: rest.includes('--takeover'), force: rest.includes('--force') };
try {
  switch (sub) {
    case 'status': await cmdStatus(); break;
    case 'daemon': await cmdDaemon(options); break;
    case 'server': await cmdServer(options); break;
    case 'desktop': await cmdDesktop(options); break;
    case 'stop': await cmdStop(rest.find((a) => !a.startsWith('--')), options); break;
    case 'update': await cmdUpdate(rest.includes('--apply'), options); break;
    case 'build-web': cmdBuildWeb(); break;
    case 'ports': cmdPorts(rest); break;
    case 'watch': await cmdWatch(); break;
    case 'doctor': await cmdDoctor(rest.includes('--json')); break;
    case 'launch-detached': cmdLaunchDetached(rest[0]); break;
    default:
      console.log('Dung: node od-local.mjs <status|daemon|server|desktop|stop [desktop]|update [--apply]|ports [--target <ref>] [--source <ref>] [--json]|build-web|watch|doctor [--json]> [--takeover] [--force]');
      process.exitCode = 1;
  }
} catch (err) {
  console.error(C.err(err.message));
  process.exitCode = 1;
}
