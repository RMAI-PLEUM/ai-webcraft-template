import type { Hono } from 'hono';
import { parseRuntimeConfig } from '@lms/config';
import { shop } from '@lms/shop';

import { AppError } from '../errors';
import type { AppEnvironment } from '../types';
import { brandedMailHtml, mailConfiguration } from './delivery';

export const TEST_MAIL_EVENT = 'MAIL_TEST_REQUESTED';
const CLAIM_EVENT = 'MAIL_TEST_CLAIMED';
const RESULT_EVENT = 'MAIL_TEST_RESULT';
const TEST_MAIL_ID = /^mail-test-[a-f0-9]{24}$/;
const TEST_MAIL_WINDOW_MS = 10 * 60_000;

export type TestMailResult =
  | { sent: true }
  | { sent: false; reason: 'mail-off' | 'no-test-recipient' | 'not-ready' | 'expired' | 'used' }
  | { sent: false; reason: 'provider'; status: number };

/**
 * `pnpm staging:test-mail`: one sample email from the test site to MAIL_TEST_RECIPIENT_EMAIL, so the
 * owner can see that mail reaches a real inbox without paying for anything.
 *
 * Only someone who can write to the shop's database can ask: the command first adds a request row
 * with a random id through the owner's own Cloudflare sign-in, and this route sends once per row,
 * within 10 minutes. It exists only on the test site and only mails the test recipient.
 */
export function registerTestMailRoute(app: Hono<AppEnvironment>) {
  app.post('/api/setup/test-mail', async (context) => {
    const env = context.env;
    const input =
      env.APP_ENV === 'staging'
        ? await context.req.json<{ requestId?: unknown }>().catch(() => null)
        : null;
    const id = typeof input?.requestId === 'string' ? input.requestId : '';
    if (!TEST_MAIL_ID.test(id)) throw new AppError('NOT_FOUND', 'Not found', 404, 'validation');
    const request = await env.DB.prepare(
      'SELECT occurred_at FROM security_audit_event WHERE id=? AND event_type=?',
    )
      .bind(id, TEST_MAIL_EVENT)
      .first<{ occurred_at: string }>();
    if (!request) throw new AppError('NOT_FOUND', 'Not found', 404, 'validation');
    context.header('Cache-Control', 'no-store');
    // The audit log is append-only: each step is a row of its own, keyed by the request id.
    const record = (suffix: string, event: string, outcome: 'SUCCESS' | 'FAILED', code: string) =>
      env.DB.prepare(
        `INSERT OR IGNORE INTO security_audit_event (id,event_type,outcome,reason_code,occurred_at)
        VALUES (?,?,?,?,?)`,
      )
        .bind(`${id}:${suffix}`, event, outcome, code, new Date().toISOString())
        .run();
    const finish = (outcome: 'SUCCESS' | 'FAILED', code: string) =>
      record('result', RESULT_EVENT, outcome, code);
    const answer = (result: TestMailResult) => context.json(result);

    const age = Date.now() - Date.parse(request.occurred_at);
    if (!(age >= -60_000 && age <= TEST_MAIL_WINDOW_MS))
      return answer({ sent: false, reason: 'expired' });
    // One email per request, also when two calls arrive together.
    const claimed = await record('claim', CLAIM_EVENT, 'SUCCESS', 'CLAIMED');
    if (claimed.meta.changes !== 1) return answer({ sent: false, reason: 'used' });

    const mail = mailConfiguration(env);
    if (!mail) {
      await finish('FAILED', 'MAIL_SEND_DISABLED');
      return answer({ sent: false, reason: 'mail-off' });
    }
    if (!mail.recipient) {
      await finish('FAILED', 'MAIL_TEST_RECIPIENT_MISSING');
      return answer({ sent: false, reason: 'no-test-recipient' });
    }
    if (!mail.ready) {
      await finish('FAILED', 'MAIL_PROVIDER_NOT_CONFIGURED');
      return answer({ sent: false, reason: 'not-ready' });
    }

    const config = parseRuntimeConfig(env);
    const origin = config.publicAppUrl.origin;
    const brand = shop.email.brandName;
    const subject = `[Staging] อีเมลทดสอบจาก ${brand}`;
    const body = {
      from: mail.from,
      to: [mail.recipient],
      subject,
      text: `อีเมลนี้มาจากเว็บเดโมของ ${brand} เพื่อเช็กว่าอีเมลจากร้านเข้ากล่องจดหมายจริง\nถ้าได้รับอีเมลนี้ แปลว่าอีเมลเปิดบัญชีและอีเมลคอร์สเปิดแล้วจะมาถึงลูกค้าเหมือนกัน\n${origin}\n\nนี่คืออีเมลทดสอบระบบ LMS staging ไม่ใช่การซื้อเงินจริง`,
      html: brandedMailHtml({
        origin,
        action: 'เปิดเว็บเดโม',
        badge: 'อีเมลทดสอบ',
        description:
          'ถ้าได้รับอีเมลนี้ แปลว่าอีเมลเปิดบัญชีและอีเมลคอร์สเปิดแล้วจะมาถึงลูกค้าเหมือนกัน',
        fallback: 'หากปุ่มกดไม่ได้ ให้คัดลอกลิงก์นี้ลงใน Browser',
        link: `${origin}/`,
        preheader: `อีเมลทดสอบจากเว็บเดโมของ ${brand}`,
        staging: true,
        subject,
        title: 'อีเมลจากร้านมาถึงแล้ว',
      }),
    };
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${mail.apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `${config.resourceNamespace}/mail-test/${id}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    if (!response?.ok) {
      const status = response?.status ?? 0;
      await finish('FAILED', `MAIL_PROVIDER_${status || 'UNREACHABLE'}`);
      return answer({ sent: false, reason: 'provider', status });
    }
    await finish('SUCCESS', 'SENT');
    return answer({ sent: true });
  });
}
