// Release-port ledger for od-local.mjs: which KA commits on the ka/* release branches are not in a target release branch yet.
//
// Why (INC-1023): ka/v0.24.1 carried three KA fixes (a08f276bd2, 5a8b130973, 155154a620) that did not travel to ka/v0.27.2 when
// the checkout moved there; the daemon then ran for weeks without the cold-hydration bound and the process-listing fixes. Moving
// to a prepared release branch never compared it with the branch it replaced. This module makes that comparison a gate: every
// KA commit (a commit after the upstream release tag a ka/* branch is built on) must be in the target, patch-equivalent to a
// target commit, or explicitly marked as ported or dropped with a reason in the ledger file.
//
// No side effects at import. Every git call goes through an injected runner `(args: string[]) => string` (trimmed stdout, throws
// on a non-zero exit), so tests drive it against this repository's real history.

export const RELEASE_TAG_GLOB = 'open-design-v*';
export const LEDGER_FILE = 'ka/release-ports.json';
const MARK_STATUSES = new Set(['ported', 'dropped']);

/** Upstream release tag `ref` is built on, or null when no release tag is reachable from it. */
export function releaseBaseTag(git, ref) {
  try {
    return git(['describe', '--tags', '--abbrev=0', '--match', RELEASE_TAG_GLOB, ref]) || null;
  } catch {
    return null;
  }
}

/** `git cherry -v <upstream> <head> [<limit>]` parsed into { mark: '+'|'-', sha, subject }. Merges are skipped by git cherry. */
export function cherry(git, upstream, head, limit) {
  const out = git(['cherry', '-v', upstream, head, ...(limit ? [limit] : [])]);
  return out.split('\n').filter(Boolean).map((line) => {
    const m = /^([+-]) ([0-9a-f]{40})(?: (.*))?$/.exec(line.trim());
    if (!m) throw new Error(`unexpected git cherry line: ${line}`);
    return { mark: m[1], sha: m[2], subject: m[3] ?? '' };
  });
}

/**
 * The changed lines of a commit, without hunk positions or context. Two commits with the same changed lines are the same fix
 * re-applied on a different base, even when `git cherry` calls them different because the surrounding context moved.
 */
export function changedLines(git, sha) {
  return git(['show', '--format=', '--no-color', '--no-ext-diff', '-U0', sha])
    .split('\n')
    .filter((l) => (l.startsWith('+') || l.startsWith('-')))
    .join('\n');
}

/**
 * Parses and validates the ledger: `{ "ports": { "<sha or >=7-char prefix>": { "status": "ported"|"dropped", "reason": "..." } } }`.
 * Returns { marks: [{ key, status, reason }], errors: string[] }. A mark without a reason is an error, not a pass.
 */
export function parseLedger(text) {
  const errors = [];
  if (text == null || text.trim() === '') return { marks: [], errors };
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    return { marks: [], errors: [`${LEDGER_FILE} is not valid JSON: ${err.message}`] };
  }
  const ports = data?.ports;
  if (ports == null || typeof ports !== 'object' || Array.isArray(ports)) {
    return { marks: [], errors: [`${LEDGER_FILE} must be an object with a "ports" object`] };
  }
  const marks = [];
  for (const [key, value] of Object.entries(ports)) {
    if (!/^[0-9a-f]{7,40}$/.test(key)) {
      errors.push(`${key}: key must be a commit sha (7-40 lowercase hex chars)`);
      continue;
    }
    if (!MARK_STATUSES.has(value?.status)) {
      errors.push(`${key}: status must be "ported" or "dropped"`);
      continue;
    }
    if (typeof value.reason !== 'string' || value.reason.trim() === '') {
      errors.push(`${key}: reason is required`);
      continue;
    }
    marks.push({ key, status: value.status, reason: value.reason.trim() });
  }
  return { marks, errors };
}

/**
 * Every KA commit on `sources` checked against `target`.
 * Each entry: { sha, subject, source, state, by?, reason? } where state is
 *   'in-target'  – git cherry finds a patch-equivalent commit in the target (or the commit itself),
 *   'equivalent' – a target KA commit with the same subject changes exactly the same lines (`by` names it),
 *   'ported' / 'dropped' – marked in the ledger (`reason` from the ledger),
 *   'missing'    – none of the above: the target would lose this fix.
 * Sources without a reachable release tag are reported in `unknownSources` and count as blocking: their KA commits cannot be told
 * apart from upstream history.
 */
export function releasePortLedger({ git, target, sources, ledgerText }) {
  const { marks, errors } = parseLedger(ledgerText);
  const targetBase = releaseBaseTag(git, target);
  const targetCommits = targetBase ? cherry(git, targetBase, target).map((c) => c.sha) : [];
  const subjectOf = new Map(targetCommits.map((sha) => [sha, git(['log', '-1', '--format=%s', sha])]));
  const linesCache = new Map();
  const linesOf = (sha) => {
    if (!linesCache.has(sha)) linesCache.set(sha, changedLines(git, sha));
    return linesCache.get(sha);
  };

  const entries = [];
  const unknownSources = [];
  const seen = new Set();
  for (const source of sources) {
    const base = releaseBaseTag(git, source);
    if (!base) {
      unknownSources.push(source);
      continue;
    }
    for (const c of cherry(git, target, source, base)) {
      if (seen.has(c.sha)) continue;
      seen.add(c.sha);
      const entry = { sha: c.sha, subject: c.subject, source };
      if (c.mark === '-') {
        entry.state = 'in-target';
      } else {
        const lines = linesOf(c.sha);
        const by = lines && targetCommits.find((t) => subjectOf.get(t) === c.subject && linesOf(t) === lines);
        const mark = marks.find((m) => c.sha.startsWith(m.key));
        if (by) {
          entry.state = 'equivalent';
          entry.by = by;
        } else if (mark) {
          entry.state = mark.status;
          entry.reason = mark.reason;
        } else {
          entry.state = 'missing';
        }
      }
      entries.push(entry);
    }
  }
  const missing = entries.filter((e) => e.state === 'missing');
  return {
    target,
    targetBase,
    entries,
    missing,
    unknownSources,
    ledgerErrors: errors,
    ok: missing.length === 0 && unknownSources.length === 0 && errors.length === 0,
  };
}
