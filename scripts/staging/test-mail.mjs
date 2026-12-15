#!/usr/bin/env node
/**
 * `pnpm staging:test-mail`: the test site sends one sample email to MAIL_TEST_RECIPIENT_EMAIL, so the
 * owner sees that mail from the shop reaches a real inbox, without buying anything.
 *
 * It adds a request with a random id to the test site's database through the owner's own Cloudflare
 * sign-in (nothing else can write there), then asks the site to send. The site sends once per
 * request, within 10 minutes, and only to the test recipient. A site that is older than this
 * command answers 404: `pnpm staging:setup` brings it up to date.
 */
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

import { SetupError, cloudflareError } from './cloud.mjs';
import { STAGING, isPlaceholder } from './lib.mjs';
import { inspect } from './setup.mjs';
import * as project from './wrangler.mjs';

/** `o***@shop.example`: enough to recognise the address, not to copy it. */
export function maskEmail(email) {
  const [name = '', domain = ''] = email.trim().split('@');
  return `${name.slice(0, 1)}***@${domain}`;
}

const REASONS = {
  'mail-off':
    'เว็บเดโมปิดการส่งอีเมลอยู่ (MAIL_SEND_ENABLED ไม่ใช่ "true" ในส่วน staging ของ wrangler.jsonc) แก้แล้วรัน pnpm staging:setup',
  'no-test-recipient':
    'ยังไม่ได้ใส่ MAIL_TEST_RECIPIENT_EMAIL ในส่วน staging ของ wrangler.jsonc ใส่อีเมลที่ใช้สมัคร Resend แล้วรัน pnpm staging:setup',
  'not-ready':
    'เว็บเดโมยังไม่มีคีย์ Resend หรือผู้ส่ง (MAIL_FROM) ตั้งตามบท 6 แล้วรันคำสั่งนี้อีกครั้ง',
  expired: 'คำขอหมดอายุก่อนเว็บตอบ รันคำสั่งเดิมอีกครั้ง',
  used: 'คำขอนี้ส่งไปแล้ว รันคำสั่งเดิมอีกครั้งเพื่อส่งใหม่',
};

/** @returns {Promise<boolean>} whether Resend took the email */
export async function sendTestMail(context, { fetch, log, now = Date.now }) {
  const { api, config } = context;
  const address = config.PUBLIC_APP_URL.replace(/\/$/, '');
  const recipient = config.MAIL_TEST_RECIPIENT_EMAIL ?? '';
  if (isPlaceholder(recipient)) throw new SetupError(REASONS['no-test-recipient']);
  const requestId = `mail-test-${randomBytes(12).toString('hex')}`;
  const added = await api('POST', `/d1/database/${config.database_id}/query`, {
    sql: `INSERT INTO security_audit_event (id,event_type,outcome,reason_code,occurred_at)
      VALUES (?, 'MAIL_TEST_REQUESTED', 'SUCCESS', 'REQUESTED', ?)`,
    params: [requestId, new Date(now()).toISOString()],
  });
  if (!added.ok) throw cloudflareError('บันทึกคำขอส่งอีเมลทดสอบ ', added);

  const response = await fetch(`${address}/api/setup/test-mail`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId }),
    signal: AbortSignal.timeout(30_000),
  }).catch(() => null);
  if (!response) throw new SetupError(`เปิด ${address} จากเครื่องนี้ไม่ได้ ลองอีกครั้งใน 1–2 นาที`);
  if (response.status === 404)
    throw new SetupError(
      'เว็บเดโมยังเป็นรุ่นก่อนคำสั่งนี้ รัน pnpm staging:setup เพื่อขึ้นเว็บรุ่นล่าสุด แล้วรันคำสั่งนี้อีกครั้ง',
    );
  const result = await response.json().catch(() => null);
  if (result?.sent === true) {
    log(`✓ เว็บเดโมส่งอีเมลทดสอบไปที่ ${maskEmail(recipient)} แล้ว`);
    log(
      '  ดูในกล่องจดหมายและโฟลเดอร์สแปม หัวเรื่อง "[Staging] อีเมลทดสอบจาก ..." ปกติมาถึงใน 1–2 นาที',
    );
    return true;
  }
  if (result?.reason === 'provider')
    throw new SetupError(
      result.status === 403
        ? 'Resend ไม่รับ (403): ผู้ส่งทดสอบส่งได้แค่อีเมลที่ใช้สมัคร Resend เช็กว่า MAIL_TEST_RECIPIENT_EMAIL ตรงกับอีเมลนั้น'
        : `Resend ไม่รับอีเมลนี้ (สถานะ ${result.status || 'ติดต่อไม่ได้'}) ลองอีกครั้งใน 2–3 นาที`,
    );
  throw new SetupError(
    REASONS[result?.reason] ?? `เว็บเดโมตอบไม่ถูกต้อง (สถานะ ${response.status})`,
  );
}

export async function runTestMail(argv, overrides = {}) {
  if (argv.length) throw new SetupError('คำสั่งนี้ไม่ต้องใส่อะไรต่อท้าย: pnpm staging:test-mail');
  const deps = { fetch: globalThis.fetch, log: console.log, now: Date.now, project, ...overrides };
  const context = await inspect({ ...deps, options: {} }, STAGING);
  if (!context.workerExists || !context.config.PUBLIC_APP_URL.startsWith('https://'))
    throw new SetupError('ยังไม่มีเว็บเดโม รัน pnpm staging:setup ก่อน');
  return sendTestMail(context, deps);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await runTestMail(process.argv.slice(2));
    process.exit(0);
  } catch (error) {
    console.error(
      error instanceof SetupError ? error.message : `ส่งอีเมลทดสอบไม่สำเร็จ: ${error.message}`,
    );
    process.exit(error.exit ?? 1);
  }
}
