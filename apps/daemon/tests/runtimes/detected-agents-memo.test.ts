// INC-1023: every run's analytics and default-agent lookup ran a full detectAgents pass (a version-probe spawn per installed
// CLI plus a PATH walk per agent, on the event loop under Windows). Hot-path callers must share one pass per window.
import { describe, expect, it, vi } from 'vitest';

import { createDetectedAgentsMemo, DETECTED_AGENTS_REUSE_MS } from '../../src/runtimes/detection.js';

const agent = (id: string) => ({ id, available: true }) as never;

describe('detected agents memo', () => {
  it('shares one detection pass between concurrent and repeated callers within the window', async () => {
    let t = 1_000;
    const fresh = vi.fn(async () => [agent('claude')]);
    const memo = createDetectedAgentsMemo(fresh, { now: () => t });
    const burst = await Promise.all(Array.from({ length: 10 }, () => memo.get({})));
    expect(burst.every((r) => r[0]?.id === 'claude')).toBe(true);
    t += DETECTED_AGENTS_REUSE_MS - 1;
    await memo.get({});
    expect(fresh).toHaveBeenCalledTimes(1);
    t += 2;
    await memo.get({});
    expect(fresh).toHaveBeenCalledTimes(2);
  });

  it('keys by configured env, drops a failed pass, and lets a fresh UI pass refresh it', async () => {
    let t = 0;
    let fail = true;
    const fresh = vi.fn(async (env: Record<string, Record<string, string>>) => {
      if (fail) throw new Error('probe failed');
      return [agent(Object.keys(env)[0] ?? 'none')];
    });
    const memo = createDetectedAgentsMemo(fresh, { now: () => t });
    await expect(memo.get({})).rejects.toThrow('probe failed');
    fail = false;
    expect((await memo.get({}))[0]?.id).toBe('none');
    expect((await memo.get({ codex: { CODEX_BIN: 'x' } }))[0]?.id).toBe('codex');
    expect(fresh).toHaveBeenCalledTimes(3);
    memo.remember({}, [agent('from-ui')]);
    t += 10;
    expect((await memo.get({}))[0]?.id).toBe('from-ui');
    expect(fresh).toHaveBeenCalledTimes(3);
  });
});
