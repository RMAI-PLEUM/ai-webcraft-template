import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bindings } from './types';

const jobs = vi.hoisted(() => ({
  ownerBootstrap: vi.fn(),
  delivery: vi.fn(),
  communication: vi.fn(),
  cleanup: vi.fn(),
  provisioning: vi.fn(),
}));
vi.mock('./app', () => ({ app: { fetch: vi.fn() } }));
vi.mock('./auth/owner-bootstrap', () => ({ bootstrapOwner: jobs.ownerBootstrap }));
vi.mock('./communication/delivery', () => ({ deliverCommunications: jobs.delivery }));
vi.mock('./communication/operations', () => ({ detectCommunicationIssues: jobs.communication }));
vi.mock('./media/domain-routes', () => ({ cleanupExpiredMediaUploads: jobs.cleanup }));
vi.mock('./provisioning/repository', () => ({ detectProvisioningIssues: jobs.provisioning }));

import worker from './index';

beforeEach(() => {
  vi.resetAllMocks();
  jobs.ownerBootstrap.mockResolvedValue(undefined);
  jobs.delivery.mockResolvedValue({ accepted: 0, failed: 0 });
  jobs.communication.mockResolvedValue({ newAttentionJobs: 0, openedCases: 0 });
  jobs.cleanup.mockResolvedValue({ aborted: 0, failed: 0 });
  jobs.provisioning.mockResolvedValue({ openedCases: 0 });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

async function run(cron = '15 */6 * * *', env = { DB: {} } as Bindings) {
  const tasks: Promise<unknown>[] = [];
  const context = {
    waitUntil: (task: Promise<unknown>) => tasks.push(task),
  } as unknown as ExecutionContext;
  worker.scheduled({ cron } as ScheduledController, env, context);
  await Promise.all(tasks);
}

describe('scheduled work isolation and safe failure evidence', () => {
  it('sends email after the owner account exists, in the same tick', async () => {
    const order: string[] = [];
    jobs.ownerBootstrap.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push('owner');
    });
    jobs.delivery.mockImplementation(async () => {
      order.push('delivery');
      return { accepted: 1, failed: 0 };
    });
    await run('*/5 * * * *');
    expect(order).toEqual(['owner', 'delivery']);
  });

  it('runs cleanup only on its six-hour schedule without misleading zero cleanup logs', async () => {
    await run('*/5 * * * *');
    expect(jobs.cleanup).not.toHaveBeenCalled();
    expect(jobs.provisioning).toHaveBeenCalledTimes(1);
    expect(console.log).not.toHaveBeenCalledWith(expect.stringContaining('media.orphan_cleanup'));
  });

  it.each([
    ['cleanup', 'media.orphan_cleanup.failed'],
    ['provisioning', 'provisioning.reconciliation.failed'],
    ['communication', 'communication.reconciliation.failed'],
    ['delivery', 'communication.delivery.failed'],
    ['ownerBootstrap', 'owner_bootstrap.failed'],
  ] as const)(
    'bounds %s failure without losing other jobs or leaking the raw error',
    async (key, event) => {
      jobs[key].mockRejectedValue(
        new Error('unsafe provider diagnostic containing credential fixture'),
      );
      await expect(run()).resolves.toBeUndefined();
      for (const job of Object.values(jobs)) expect(job).toHaveBeenCalledTimes(1);
      expect(console.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(event));
      expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('unsafe provider');
      if (key === 'cleanup')
        expect(console.log).toHaveBeenCalledWith(
          expect.stringContaining('provisioning.reconciliation.completed'),
        );
      if (key === 'provisioning')
        expect(console.log).toHaveBeenCalledWith(
          expect.stringContaining('media.orphan_cleanup.completed'),
        );
    },
  );

  it('emits bounded attention evidence only for newly opened mail cases', async () => {
    jobs.communication.mockResolvedValue({ newAttentionJobs: 3, openedCases: 2 });
    await run();
    expect(console.warn).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({ event: 'communication.attention.required', openedCases: 2 }),
    );
  });
});

describe('private learner entry routes', () => {
  it.each(['/classroom', '/community', '/i', '/join'])(
    'serves %s through private Worker-first assets',
    async (path) => {
      const fetchAsset = vi.fn(async () => new Response('<!doctype html>'));
      const response = await worker.fetch(
        new Request(`https://learn.example.test${path}`) as unknown as Parameters<
          typeof worker.fetch
        >[0],
        { ASSETS: { fetch: fetchAsset } } as unknown as Bindings,
        {} as ExecutionContext,
      );
      expect(fetchAsset).toHaveBeenCalledTimes(1);
      expect(response.headers.get('cache-control')).toBe('no-store, private');
      expect(response.headers.get('referrer-policy')).toBe('no-referrer');
      expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    },
  );
});
