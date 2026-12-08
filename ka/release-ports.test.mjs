// node --test ka/release-ports.test.mjs — INC-1023 fence against losing KA commits when the checkout moves to a new release branch.
// The red case is the real loss: ka/v0.24.1 carried a08f276bd2, 5a8b130973 and 155154a620; a ka/v0.27.2 built on
// open-design-v0.27.2 without them must be refused. The green case is the branch after the ports (115bc4913c), where git cherry
// finds two of them and the third (5a8b130973, context moved) is matched by its changed lines.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseLedger, releasePortLedger } from './release-ports.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true }).trim();

const LOST = {
  fence: 'a08f276bd2c9d676609daaf11528ac87c3564f99',
  coldHydration: '5a8b1309739174e4617505e88d106f1e4ac9f4a7',
  controlChars: '155154a620e3c4ccd3700be6c618a35020ccc31a',
};
const AGENTS_MD = '7c5fd7aa32cd6c8f77fefdbbf408b78dabb83074';
const KA_V0242_UNPORTED = 'open-design-v0.27.2';
const KA_V0242_PORTED = '115bc4913c4def42dd55b85dc946c4b3ed7337bb';
const PORTED_COLD_HYDRATION = '9e42d6fa388ef045f0b240250bff67be757362b5';
const SOURCE = LOST.fence; // tip of the three on ka/v0.24.1

const hasHistory = (() => {
  try {
    for (const ref of [SOURCE, KA_V0242_PORTED, KA_V0242_UNPORTED]) git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    return true;
  } catch {
    return false;
  }
})();

test('the KA fork checkout has the INC-1023 history these cases replay', () => {
  assert.ok(hasHistory, `missing ${SOURCE}, ${KA_V0242_PORTED} or tag ${KA_V0242_UNPORTED}: fetch fork ka/v0.24.1 and ka/v0.27.2`);
});

test('red: a release branch without the three KA fixes is refused and names each of them', { skip: !hasHistory }, () => {
  const r = releasePortLedger({ git, target: KA_V0242_UNPORTED, sources: [SOURCE], ledgerText: '' });
  assert.equal(r.ok, false);
  const missing = r.missing.map((e) => e.sha);
  for (const sha of Object.values(LOST)) assert.ok(missing.includes(sha), `${sha} must be reported missing`);
  assert.ok(missing.includes(AGENTS_MD));
});

test('green: after the ports nothing is missing; the context-shifted port is matched by changed lines', { skip: !hasHistory }, () => {
  const r = releasePortLedger({ git, target: KA_V0242_PORTED, sources: [SOURCE], ledgerText: '' });
  assert.equal(r.ok, true, JSON.stringify(r.missing));
  const state = Object.fromEntries(r.entries.map((e) => [e.sha, e]));
  assert.equal(state[LOST.fence].state, 'in-target');
  assert.equal(state[LOST.controlChars].state, 'in-target');
  assert.equal(state[LOST.coldHydration].state, 'equivalent');
  assert.equal(state[LOST.coldHydration].by, PORTED_COLD_HYDRATION);
});

test('ledger marks with a reason release the gate; a mark without a reason does not', { skip: !hasHistory }, () => {
  const ports = {
    [LOST.fence.slice(0, 10)]: { status: 'dropped', reason: 'upstream fixed it' },
    [LOST.coldHydration]: { status: 'ported', reason: 'squashed into the release commit' },
    [LOST.controlChars.slice(0, 7)]: { status: 'dropped', reason: 'superseded' },
    [AGENTS_MD]: { status: 'dropped', reason: 'pointer file removed upstream' },
  };
  const ok = releasePortLedger({ git, target: KA_V0242_UNPORTED, sources: [SOURCE], ledgerText: JSON.stringify({ ports }) });
  assert.equal(ok.ok, true, JSON.stringify(ok.missing));
  assert.equal(ok.entries.find((e) => e.sha === LOST.coldHydration).state, 'ported');

  ports[AGENTS_MD] = { status: 'dropped', reason: '  ' };
  const bad = releasePortLedger({ git, target: KA_V0242_UNPORTED, sources: [SOURCE], ledgerText: JSON.stringify({ ports }) });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.missing.map((e) => e.sha), [AGENTS_MD]);
  assert.match(bad.ledgerErrors.join('\n'), /reason is required/);
});

test('parseLedger rejects malformed files instead of treating them as empty', () => {
  assert.match(parseLedger('{').errors[0], /not valid JSON/);
  assert.match(parseLedger('{"ports": []}').errors[0], /"ports" object/);
  assert.match(parseLedger('{"ports": {"zz": {"status": "dropped", "reason": "x"}}}').errors[0], /commit sha/);
  assert.match(parseLedger('{"ports": {"abcdef1": {"status": "skip", "reason": "x"}}}').errors[0], /status/);
  assert.deepEqual(parseLedger(''), { marks: [], errors: [] });
});

test('od-local ports exits 1 on the unported branch and 0 on the ported one', { skip: !hasHistory }, () => {
  // od-local re-execs itself under Node 24 (KA_OD_NODE or its node-versions lookup); running under 24 already skips that.
  const env = { ...process.env, ...(process.versions.node.startsWith('24.') ? { KA_OD_NODE: process.execPath } : {}) };
  const run = (target) => spawnSync(process.execPath, [join(ROOT, 'od-local.mjs'), 'ports', '--target', target, '--source', SOURCE], {
    cwd: ROOT, env, encoding: 'utf8', windowsHide: true, timeout: 60_000,
  });
  const red = run(KA_V0242_UNPORTED);
  assert.equal(red.status, 1, red.stdout + red.stderr);
  assert.match(red.stdout, /FAIL ports/);
  const green = run(KA_V0242_PORTED);
  assert.equal(green.status, 0, green.stdout + green.stderr);
  assert.match(green.stdout, /PASS ports/);
});
