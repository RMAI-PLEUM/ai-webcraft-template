import { describe, expect, it } from 'vitest';
import { catalogRefusalEndsSession } from './use-catalog';

const refused = (status: number, code: string) => Response.json({ error: { code } }, { status });

describe('a refused learner catalog', () => {
  it('keeps a signed-in owner signed in, so the page does not reload forever', async () => {
    expect(await catalogRefusalEndsSession(refused(403, 'STUDENT_ROUTE_REQUIRED'))).toBe(false);
  });

  it('still resets when the session ended or the account lost access', async () => {
    expect(await catalogRefusalEndsSession(refused(401, 'AUTHENTICATION_REQUIRED'))).toBe(true);
    expect(await catalogRefusalEndsSession(refused(403, 'FORBIDDEN'))).toBe(true);
    expect(await catalogRefusalEndsSession(new Response(null, { status: 403 }))).toBe(true);
  });

  it('does not reset for a server problem', async () => {
    expect(await catalogRefusalEndsSession(new Response(null, { status: 500 }))).toBe(false);
  });
});
