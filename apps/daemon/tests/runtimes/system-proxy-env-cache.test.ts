// INC-1023: resolveSystemProxyEnv shells out synchronously (three `reg query` on Windows, measured 79 ms median / 946 ms max per
// call on KA-PC). spawnEnvForAgent called it for every agent probe and spawn, so one detectAgents pass blocked the event loop
// once per installed CLI. The OS proxy setting must be read at most once per TTL window, not once per spawn.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const resolveSystemProxyEnv = vi.fn(() => ({ HTTPS_PROXY: 'http://proxy.example:8080' }));

vi.mock('@open-design/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@open-design/platform')>()),
  resolveSystemProxyEnv: () => resolveSystemProxyEnv(),
}));

const { resetSystemProxyEnvCacheForTests, spawnEnvForAgent, SYSTEM_PROXY_ENV_TTL_MS } = await import(
  '../../src/runtimes/env.js'
);

describe('system proxy env cache', () => {
  beforeEach(() => {
    resolveSystemProxyEnv.mockClear();
    resetSystemProxyEnvCacheForTests();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-08T09:32:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the OS proxy setting once for a burst of agent spawns', () => {
    for (let i = 0; i < 20; i += 1) {
      const env = spawnEnvForAgent('claude', { PATH: process.env.PATH ?? '' }, {});
      expect(env.HTTPS_PROXY ?? env.https_proxy).toBe('http://proxy.example:8080');
    }
    expect(resolveSystemProxyEnv).toHaveBeenCalledTimes(1);
  });

  it('re-reads the OS proxy setting after the TTL so a changed proxy is picked up', () => {
    spawnEnvForAgent('claude', {}, {});
    vi.setSystemTime(Date.now() + SYSTEM_PROXY_ENV_TTL_MS - 1);
    spawnEnvForAgent('claude', {}, {});
    expect(resolveSystemProxyEnv).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 2);
    spawnEnvForAgent('claude', {}, {});
    expect(resolveSystemProxyEnv).toHaveBeenCalledTimes(2);
  });

  it('keeps an explicit systemProxyEnv argument authoritative and does not shell out for it', () => {
    const env = spawnEnvForAgent('claude', {}, {}, { HTTPS_PROXY: 'http://explicit:1' });
    expect(env.HTTPS_PROXY ?? env.https_proxy).toBe('http://explicit:1');
    expect(resolveSystemProxyEnv).not.toHaveBeenCalled();
  });
});
