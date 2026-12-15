import { parseRuntimeConfig, type RuntimeConfig } from '@lms/config';
import { activeTheme, shop } from '@lms/shop';

import { openCommunicationPayload, sha256 } from '../auth/security';
import { recordIdSchema } from '../ids';
import type { Bindings } from '../types';
import { MAX_MAIL_ATTEMPTS, MAIL_RETRY_WINDOW_MS } from './operations';
import { activationFailure, fixturePurchaseSql, reservedRecipientSql } from './diagnostics';

type MailJob = {
  id: string;
  kind: string;
  logical_key: string | null;
  recipient_email: string;
  recipient_user_id: string | null;
  /** 'super_admin' for the shop owner, whose sign-up email has its own words. */
  recipient_role?: string | null;
  payload_ciphertext: string | null;
  attempt_count: number;
  first_provider_attempt_at: string | null;
  provider_request_hash: string | null;
};
type MailBody = {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html?: string;
  attachments?: {
    filename: string;
    content: string;
    content_id: string;
    content_type: string;
  }[];
};
type CommunicationCourse = { id: string; title: string };
type CourseMailContext = { courses: CommunicationCourse[]; link: string };
const MAX_RETRY_AGE_MS = MAIL_RETRY_WINDOW_MS; // Provider dedup expires at 24h; do not resend blindly past it.
const BRAND = shop.email.brandName;

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!,
  );
}

function parseCourses(value: unknown): CommunicationCourse[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20) return null;
  const courses: CommunicationCourse[] = [];
  for (const entry of value) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !('id' in entry) ||
      !('title' in entry) ||
      typeof entry.id !== 'string' ||
      !recordIdSchema.safeParse(entry.id).success ||
      typeof entry.title !== 'string' ||
      !entry.title.replace(/\s+/g, ' ').trim() ||
      entry.title.replace(/\s+/g, ' ').trim().length > 200
    )
      return null;
    courses.push({ id: entry.id, title: entry.title.replace(/\s+/g, ' ').trim() });
  }
  if (new Set(courses.map((course) => course.id)).size !== courses.length) return null;
  return courses;
}

function courseLabel(courses: CommunicationCourse[]): string {
  if (courses.length === 1) return courses[0]!.title;
  return `${courses[0]!.title} และอีก ${courses.length - 1} คอร์ส`;
}

export function brandedMailHtml(input: {
  /** Absolute origin of the shop, used for the logo image. */
  origin: string;
  action: string;
  badge: string;
  description: string;
  fallback: string;
  link: string;
  preheader: string;
  staging: boolean;
  subject: string;
  subtitle?: string;
  title: string;
}) {
  const safe = {
    action: escapeHtml(input.action),
    badge: escapeHtml(input.badge),
    description: escapeHtml(input.description),
    fallback: escapeHtml(input.fallback),
    link: escapeHtml(input.link),
    preheader: escapeHtml(input.preheader),
    subject: escapeHtml(input.subject),
    subtitle: input.subtitle ? escapeHtml(input.subtitle) : '',
    title: escapeHtml(input.title),
  };
  // Email clients ignore CSS variables: use the theme's light colours inline.
  const colors = activeTheme().tokens.light;
  const accent = {
    accent: colors.accent,
    accentInk: colors.accentInk,
    soft: colors.soft,
    ink: colors.ink,
  };
  const stagingNotice = input.staging
    ? `<tr><td style="padding:0 32px 24px"><div style="border:1px solid #e6b85c;background:#fff7df;color:#654711;border-radius:10px;padding:12px 14px;font-size:13px;line-height:1.55">อีเมลทดสอบระบบ LMS staging — ไม่ใช่การซื้อเงินจริง</div></td></tr>`
    : '';
  const subtitle = safe.subtitle
    ? `<p style="margin:0;color:#5e605f;font-size:17px;line-height:1.7">${safe.subtitle}</p>`
    : '';
  return `<!doctype html>
<html lang="th">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light only">
  <meta name="supported-color-schemes" content="light">
  <title>${safe.subject}</title>
</head>
<body style="margin:0;padding:0;background:#f4f3ef;color:#202124;font-family:Arial,'Noto Sans Thai',Tahoma,sans-serif;-webkit-text-size-adjust:100%">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${safe.preheader}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;background:#f4f3ef">
    <tr><td align="center" style="padding:24px 12px">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:620px;background:#ffffff;border:1px solid #dededb;border-radius:18px;overflow:hidden;box-shadow:0 12px 32px rgba(24,24,24,.08)">
        <tr><td style="padding:26px 32px 22px;border-bottom:1px solid #ececea">
          <table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr>
            <td width="48" align="center" style="width:48px"><img src="${escapeHtml(new URL(shop.logo.emailMark, input.origin).href)}" width="48" height="48" alt="" style="display:block;width:48px;height:48px;border:0;border-radius:10px"></td>
            <td style="padding-left:12px"><div style="font-size:22px;font-weight:800;line-height:1.3;color:#202124">${escapeHtml(BRAND)}</div></td>
          </tr></table>
        </td></tr>
        <tr><td style="padding:38px 32px 12px">
          <div style="display:inline-block;border-radius:999px;background:${accent.soft};color:${accent.ink};padding:8px 13px;font-size:12px;font-weight:800;letter-spacing:.4px">${safe.badge}</div>
          <h1 style="margin:20px 0 10px;color:#202124;font-size:30px;line-height:1.3;letter-spacing:-.4px;font-weight:800">${safe.title}</h1>
          ${subtitle}
        </td></tr>
        <tr><td style="padding:12px 32px 4px">
          <p style="margin:0;color:#3f4140;font-size:16px;line-height:1.8">${safe.description}</p>
        </td></tr>
        <tr><td style="padding:26px 32px 28px">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr>
            <td align="center" bgcolor="${accent.accent}" style="border-radius:11px;background:${accent.accent}">
              <a href="${safe.link}" style="display:block;border:1px solid ${accent.accent};border-radius:11px;padding:16px 20px;color:${accent.accentInk};text-decoration:none;text-align:center;font-size:16px;font-weight:800;line-height:1.25">${safe.action}</a>
            </td>
          </tr></table>
        </td></tr>
        <tr><td style="padding:0 32px 30px">
          <div style="border-top:1px solid #ececea;padding-top:22px">
            <p style="margin:0 0 11px;color:#686a68;font-size:13px;line-height:1.65">${safe.fallback}</p>
            <p style="margin:0;padding:13px 14px;border:1px solid #dededb;border-radius:9px;background:#f8f8f6;font-size:13px;line-height:1.65;overflow-wrap:anywhere;word-break:break-word"><a href="${safe.link}" style="color:#202124;text-decoration:underline">${safe.link}</a></p>
          </div>
        </td></tr>
        ${stagingNotice}
        <tr><td style="padding:22px 32px;background:#f8f8f6;border-top:1px solid #ececea;color:#747674;font-size:12px;line-height:1.7">อีเมลนี้ส่งโดย ${escapeHtml(BRAND)} หากคุณไม่ได้เป็นผู้ดำเนินการ กรุณาละเว้นอีเมลนี้ ${escapeHtml(shop.email.footer)}</td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

export function activationMailContext(plaintext: string, origin: string): CourseMailContext {
  let url: URL;
  let courses: CommunicationCourse[] = [];
  try {
    const payload = JSON.parse(plaintext) as {
      version?: unknown;
      url?: unknown;
      courses?: unknown;
    };
    if (payload.version !== 2 || typeof payload.url !== 'string')
      throw new Error('MAIL_PAYLOAD_INVALID');
    const parsedCourses = parseCourses(payload.courses);
    if (!parsedCourses) throw new Error('MAIL_PAYLOAD_INVALID');
    courses = parsedCourses;
    url = new URL(payload.url);
  } catch (error) {
    if (error instanceof SyntaxError) url = new URL(plaintext);
    else throw error;
  }
  if (
    url.origin !== origin ||
    url.pathname !== '/activate' ||
    !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get('token') ?? '') ||
    [...url.searchParams.keys()].some((key) => key !== 'token')
  )
    throw new Error('MAIL_PAYLOAD_INVALID');
  return { courses, link: url.href };
}

function courseAccessMail(input: {
  origin: string;
  courses: CommunicationCourse[];
  footer: string;
  from: string;
  link: string;
  recipient: string;
  requiresActivation: boolean;
  staging: boolean;
}): MailBody {
  const label = courseLabel(input.courses);
  const brand = BRAND;
  const subject = `${input.staging ? '[Staging] ' : ''}เข้าสู่ระบบ ${brand} เพื่อเรียนคลาส ${label}`;
  const action = input.requiresActivation ? 'ตั้งรหัสผ่านและเข้าเรียน' : 'เข้าเรียนได้เลย';
  const intro = input.requiresActivation
    ? `คลาสถูกเพิ่มไว้ในบัญชี ${brand} ของคุณแล้ว ตั้งรหัสผ่านเพื่อเปิดใช้งานบัญชีและเริ่มเรียนได้เลย`
    : `คลาสถูกเพิ่มไว้ในบัญชี ${brand} ของคุณแล้ว กดปุ่มด้านล่างเพื่อเข้าเรียนได้เลย หากยังไม่ได้เข้าสู่ระบบ ให้ใช้อีเมลเดิมที่ชำระเงิน`;
  const expiry = input.requiresActivation ? ' ลิงก์นี้ใช้ตั้งรหัสผ่านได้ภายใน 24 ชั่วโมง' : '';
  const text = `เข้าสู่ระบบ ${brand}\nเพื่อใช้เรียนคลาส ${label}\n\n${intro}\n\n${action}:\n${input.link}\n\nหากปุ่มกดไม่ได้ ให้คัดลอกลิงก์ด้านบนไปวางใน Browser${expiry}${input.footer}`;
  const html = brandedMailHtml({
    origin: input.origin,
    action,
    badge: 'คลาสพร้อมเรียน',
    description: intro,
    fallback: `หากปุ่มด้านบนกดไม่ได้ ให้คัดลอกลิงก์นี้แล้ววางใน Browser${input.requiresActivation ? ' ภายใน 24 ชั่วโมง' : ''}`,
    link: input.link,
    preheader: `คลาส ${label} พร้อมเรียนแล้ว`,
    staging: input.staging,
    subject,
    subtitle: `เพื่อใช้เรียนคลาส ${label}`,
    title: `เข้าสู่ระบบ ${brand}`,
  });
  return { from: input.from, to: [input.recipient], subject, text, html };
}

export function passwordResetPayload(
  plaintext: string,
  origin: string,
): { token: string; link: string } {
  const payload = JSON.parse(plaintext) as { token?: unknown; url?: unknown } | null;
  if (
    !payload ||
    typeof payload.token !== 'string' ||
    !/^[a-zA-Z0-9]{24}$/.test(payload.token) ||
    typeof payload.url !== 'string'
  )
    throw new Error('MAIL_PAYLOAD_INVALID');
  const url = new URL(payload.url);
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.hash ||
    url.pathname !== `/api/auth/reset-password/${payload.token}` ||
    url.searchParams.get('callbackURL') !== new URL('/reset-password', origin).href ||
    [...url.searchParams.keys()].some((key) => key !== 'callbackURL')
  )
    throw new Error('MAIL_PAYLOAD_INVALID');
  // Fragment keeps the bearer token out of HTTP paths, access logs and referrer headers.
  const link = new URL('/reset-password', origin);
  link.hash = new URLSearchParams({ token: payload.token }).toString();
  return { token: payload.token, link: link.href };
}

/**
 * Email is sent only when MAIL_SEND_ENABLED=true outside local development.
 * With MAIL_TEST_RECIPIENT_EMAIL set, only that address can receive mail (safe for staging).
 * Provider API acceptance is not an inbox/delivery claim.
 */
export function mailConfiguration(env: Partial<Bindings>) {
  if (env.APP_ENV === 'local' || env.MAIL_SEND_ENABLED !== 'true') return null;
  const recipient = (env.MAIL_TEST_RECIPIENT_EMAIL ?? '').trim().toLowerCase();
  const validRecipient = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient) && recipient.length <= 254;
  if (recipient && !validRecipient) return null;
  const from = env.MAIL_FROM?.trim() ?? '';
  const apiKey = env.RESEND_API_KEY ?? '';
  return {
    recipient: validRecipient ? recipient : null,
    from,
    apiKey,
    ready:
      /^re_[a-zA-Z0-9_-]+$/.test(apiKey) && /^[^\r\n]+@[^\r\n]+$/.test(from) && from.length < 256,
  };
}

async function renderCommunicationMailBody(
  job: MailJob,
  config: RuntimeConfig,
  from: string,
): Promise<MailBody> {
  const brand = BRAND;
  const origin = config.publicAppUrl.origin;
  if (!job.payload_ciphertext) throw new Error('MAIL_PAYLOAD_INVALID');
  const plaintext = await openCommunicationPayload(job.payload_ciphertext, config.betterAuthSecret);
  const staging = config.environment === 'staging';
  const prefix = staging ? '[Staging] ' : '';
  const footer = staging
    ? '\n\nนี่คืออีเมลทดสอบระบบ LMS staging ไม่ใช่การซื้อเงินจริง'
    : `\n\n${shop.email.footer}`;
  if (job.kind === 'ACCOUNT_ACTIVATION') {
    const activation = activationMailContext(plaintext, config.publicAppUrl.origin);
    if (job.logical_key?.startsWith('free-registration:')) {
      return {
        from,
        to: [job.recipient_email],
        subject: `${prefix}ยืนยันอีเมลเพื่อสมัครสมาชิก ${brand}`,
        text: `สมัครสมาชิกฟรีเพื่อดูคอร์สและเนื้อหาใน ${brand}\nกดลิงก์เพื่อตั้งรหัสผ่านและยืนยันอีเมลภายใน 24 ชั่วโมง:\n${activation.link}\nคอร์สที่มีค่าใช้จ่ายยังต้องสมัครเรียนแยกต่างหาก${footer}`,
        html: brandedMailHtml({
          origin,
          action: 'ยืนยันอีเมลและสมัครสมาชิก',
          badge: 'สมัครสมาชิกฟรี',
          description:
            'ยืนยันอีเมลและตั้งรหัสผ่านเพื่อดูคอร์สและเนื้อหาได้ คอร์สที่มีค่าใช้จ่ายยังต้องสมัครเรียนแยกต่างหาก',
          fallback: 'หากปุ่มกดไม่ได้ ให้คัดลอกลิงก์นี้ลงใน Browser ภายใน 24 ชั่วโมง',
          link: activation.link,
          preheader: `ยืนยันอีเมลเพื่อเปิดบัญชี ${brand} ฟรี`,
          staging,
          subject: `${prefix}ยืนยันอีเมลเพื่อสมัครสมาชิก ${brand}`,
          subtitle: 'ดูคอร์สและเนื้อหาในที่เดียว',
          title: `ยินดีต้อนรับสู่ ${brand}`,
        }),
      };
    }
    if (activation.courses.length)
      return courseAccessMail({
        origin,
        courses: activation.courses,
        footer,
        from,
        link: activation.link,
        recipient: job.recipient_email,
        requiresActivation: true,
        staging,
      });
    if (job.recipient_role === 'super_admin') {
      const subject = `${prefix}ตั้งรหัสผ่านเจ้าของร้าน ${brand}`;
      return {
        from,
        to: [job.recipient_email],
        subject,
        text: `ร้าน ${brand} พร้อมแล้ว\nตั้งรหัสผ่านเจ้าของร้านผ่านลิงก์นี้ (ภายใน 24 ชั่วโมง) แล้วเข้าหลังบ้านไปจัดการคอร์สได้เลย:\n${activation.link}${footer}`,
        html: brandedMailHtml({
          origin,
          action: 'ตั้งรหัสผ่านและเข้าหลังบ้าน',
          badge: 'บัญชีเจ้าของร้าน',
          description:
            'ร้านของคุณพร้อมแล้ว ตั้งรหัสผ่านเจ้าของร้าน แล้วเข้าหลังบ้านไปเพิ่มและจัดการคอร์สได้เลย',
          fallback: 'หากปุ่มด้านบนกดไม่ได้ ให้คัดลอกลิงก์นี้แล้ววางใน Browser ภายใน 24 ชั่วโมง',
          link: activation.link,
          preheader: `ตั้งรหัสผ่านเจ้าของร้าน ${brand} แล้วเข้าหลังบ้านได้เลย`,
          staging,
          subject,
          subtitle: 'ใช้บัญชีนี้จัดการคอร์ส นักเรียน และออร์เดอร์',
          title: 'ตั้งรหัสผ่านเจ้าของร้าน',
        }),
      };
    }
    return {
      from,
      to: [job.recipient_email],
      subject: `${prefix}เปิดใช้งานบัญชีเรียน ${brand}`,
      text: `บัญชีเรียนของคุณพร้อมแล้ว\nตั้งรหัสผ่านเพื่อเปิดใช้งานบัญชีผ่านลิงก์นี้ (ภายใน 24 ชั่วโมง):\n${activation.link}${footer}`,
      html: brandedMailHtml({
        origin,
        action: 'ตั้งรหัสผ่านและเข้าเรียน',
        badge: 'บัญชีพร้อมใช้งาน',
        description:
          'บัญชีเรียนของคุณพร้อมแล้ว ตั้งรหัสผ่านเพื่อเปิดใช้งานบัญชีและเริ่มเรียนได้เลย',
        fallback: 'หากปุ่มด้านบนกดไม่ได้ ให้คัดลอกลิงก์นี้แล้ววางใน Browser ภายใน 24 ชั่วโมง',
        link: activation.link,
        preheader: `เปิดใช้งานบัญชี ${brand} และเริ่มเรียนได้เลย`,
        staging,
        subject: `${prefix}เปิดใช้งานบัญชีเรียน ${brand}`,
        subtitle: 'ตั้งรหัสผ่านสำหรับบัญชีเรียนของคุณ',
        title: 'เปิดใช้งานบัญชีเรียน',
      }),
    };
  }
  if (job.kind === 'COURSE_UNLOCKED') {
    const payload = JSON.parse(plaintext) as {
      version?: unknown;
      courseIds?: unknown;
      courses?: unknown;
    };
    if (
      !payload ||
      !Array.isArray(payload.courseIds) ||
      payload.courseIds.length < 1 ||
      !payload.courseIds.every((id) => recordIdSchema.safeParse(id).success)
    )
      throw new Error('MAIL_PAYLOAD_INVALID');
    if (payload.version === 2) {
      const courseIds = payload.courseIds as string[];
      const courses = parseCourses(payload.courses);
      if (
        !courses ||
        courses.length !== courseIds.length ||
        courses.some((course, index) => course.id !== courseIds[index])
      )
        throw new Error('MAIL_PAYLOAD_INVALID');
      return courseAccessMail({
        origin,
        courses,
        footer,
        from,
        link: new URL('/login', config.publicAppUrl).href,
        recipient: job.recipient_email,
        requiresActivation: false,
        staging,
      });
    }
    if (payload.version !== undefined) throw new Error('MAIL_PAYLOAD_INVALID');
    return {
      from,
      to: [job.recipient_email],
      subject: `${prefix}คอร์สใหม่พร้อมเรียนแล้ว — ${brand}`,
      text: `คอร์สถูกเพิ่มในบัญชีเรียนเดิมของคุณแล้ว\nเข้าสู่ระบบเพื่อเริ่มเรียน:\n${new URL('/login', config.publicAppUrl).href}${footer}`,
      html: brandedMailHtml({
        origin,
        action: 'เข้าสู่ระบบเรียน',
        badge: 'คอร์สพร้อมเรียน',
        description: `คอร์สใหม่ถูกเพิ่มไว้ในบัญชี ${brand} ของคุณแล้ว ใช้อีเมลและรหัสผ่านเดิมเพื่อเริ่มเรียนได้ทันที`,
        fallback: 'หากปุ่มด้านบนกดไม่ได้ ให้คัดลอกลิงก์นี้แล้ววางใน Browser',
        link: new URL('/login', config.publicAppUrl).href,
        preheader: 'คอร์สใหม่ถูกเพิ่มในบัญชีเรียนของคุณแล้ว',
        staging,
        subject: `${prefix}คอร์สใหม่พร้อมเรียนแล้ว — ${brand}`,
        subtitle: 'คอร์สใหม่อยู่ในบัญชีเดิมของคุณแล้ว',
        title: 'คอร์สใหม่พร้อมเรียน',
      }),
    };
  }
  if (job.kind === 'PASSWORD_RESET') {
    const { link } = passwordResetPayload(plaintext, config.publicAppUrl.origin);
    return {
      from,
      to: [job.recipient_email],
      subject: `${prefix}ตั้งรหัสผ่านใหม่ — ${brand}`,
      text: `คุณขอตั้งรหัสผ่านใหม่\nเปิดลิงก์นี้ภายใน 1 ชั่วโมง:\n${link}\nหากคุณไม่ได้ขอเปลี่ยนรหัสผ่าน ให้ละเว้นอีเมลนี้ รหัสผ่านและสิทธิ์เรียนยังไม่เปลี่ยน${footer}`,
      html: brandedMailHtml({
        origin,
        action: 'ตั้งรหัสผ่านใหม่',
        badge: 'ความปลอดภัยบัญชี',
        description:
          'เราได้รับคำขอตั้งรหัสผ่านใหม่สำหรับบัญชีของคุณ ลิงก์นี้จะใช้งานได้ภายใน 1 ชั่วโมง หากคุณไม่ได้เป็นผู้ขอ รหัสผ่านและสิทธิ์เรียนจะยังไม่เปลี่ยน',
        fallback: 'หากปุ่มด้านบนกดไม่ได้ ให้คัดลอกลิงก์นี้แล้ววางใน Browser ภายใน 1 ชั่วโมง',
        link,
        preheader: `ตั้งรหัสผ่านใหม่สำหรับบัญชี ${brand}`,
        staging,
        subject: `${prefix}ตั้งรหัสผ่านใหม่ — ${brand}`,
        subtitle: 'ใช้ลิงก์ที่ปลอดภัยเพื่อกลับเข้าสู่บัญชีของคุณ',
        title: 'ตั้งรหัสผ่านใหม่',
      }),
    };
  }
  throw new Error('MAIL_KIND_NOT_ENABLED');
}

export async function communicationMailBody(
  job: MailJob,
  config: RuntimeConfig,
  from: string,
): Promise<MailBody> {
  // A retry must match its persisted provider hash; deliverCommunications fails closed otherwise.
  return renderCommunicationMailBody(job, config, from);
}

// This processor never writes entitlements, credentials, sessions or payment state.
export async function deliverCommunications(
  env: Bindings,
  input: {
    fetcher?: typeof fetch;
    now?: () => number;
    leaseOwner?: string;
    purchaseId?: string;
    passwordResetJobId?: string;
    /** The logical key of one activation email. */
    activationKey?: string;
  } = {},
) {
  const mail = mailConfiguration(env);
  if (!mail) return { accepted: 0, failed: 0, blocked: 0 };
  const now = input.now ?? Date.now;
  const iso = () => new Date(now()).toISOString();
  const owner = input.leaseOwner ?? crypto.randomUUID();
  const config = parseRuntimeConfig(env);
  let candidatePolicy: string;
  const candidateBindings: string[] = [];
  if (input.purchaseId) {
    candidatePolicy = `(kind IN ('ACCOUNT_ACTIVATION','COURSE_UNLOCKED') AND EXISTS (
      SELECT 1 FROM purchase_provisioning pp
      WHERE pp.purchase_id=?
        AND pp.status='COMPLETED'
        AND pp.recipient_email=communication_job.recipient_email
        AND (
          communication_job.logical_key='purchase:'||pp.purchase_id||':activation:communication'
          OR communication_job.logical_key='purchase:'||pp.purchase_id||':course-unlocked'
        )
    ))`;
    candidateBindings.push(input.purchaseId);
  } else {
    candidatePolicy = "kind IN ('ACCOUNT_ACTIVATION','COURSE_UNLOCKED','PASSWORD_RESET')";
  }
  // A test recipient narrows every policy to that one address.
  if (mail.recipient) {
    candidatePolicy = `(${candidatePolicy}) AND recipient_email=?`;
    candidateBindings.push(mail.recipient);
  }
  // Narrow the existing environment/recipient policy, never replace it. A
  // request-triggered wake-up cannot drain unrelated recovery or purchase mail.
  if (input.passwordResetJobId !== undefined) {
    candidatePolicy = `(${candidatePolicy}) AND kind='PASSWORD_RESET' AND id=?`;
    candidateBindings.push(input.passwordResetJobId);
  }
  if (input.activationKey !== undefined) {
    candidatePolicy = `(${candidatePolicy}) AND kind='ACCOUNT_ACTIVATION' AND logical_key=?`;
    candidateBindings.push(input.activationKey);
  }
  // Completed provisioning can also originate from synthetic fixtures. Apply the
  // same exclusion to scheduled, test-recipient and immediate staging sends.
  // Do not mutate/claim these rows or let them consume the three-job batch limit.
  if (config.environment === 'staging') {
    candidatePolicy = `(${candidatePolicy}) AND NOT ${reservedRecipientSql('communication_job')}
      AND NOT ${fixturePurchaseSql('communication_job')}`;
  }
  const candidateOrder = input.purchaseId ? 'created_at DESC' : 'created_at';
  const candidates = await env.DB.prepare(
    `SELECT id FROM communication_job
    WHERE ${candidatePolicy} AND status IN ('PENDING','FAILED','BLOCKED_PROVIDER_CONFIG')
    AND delivery_review_required=0 AND available_at<=? AND (lease_expires_at IS NULL OR lease_expires_at<=?)
    ORDER BY ${candidateOrder} LIMIT 3`,
  )
    .bind(...candidateBindings, iso(), iso())
    .all<{ id: string }>();
  const counts = { accepted: 0, failed: 0, blocked: 0 };
  for (const candidate of candidates.results) {
    if (!mail.ready) {
      await env.DB.prepare(
        `UPDATE communication_job SET status='BLOCKED_PROVIDER_CONFIG', last_error_code='MAIL_PROVIDER_NOT_CONFIGURED'
        WHERE id=? AND status<>'SENT' AND (lease_expires_at IS NULL OR lease_expires_at<=?)`,
      )
        .bind(candidate.id, iso())
        .run();
      counts.blocked += 1;
      continue;
    }
    const claimed = await env.DB.prepare(
      `UPDATE communication_job SET lease_owner=?, lease_expires_at=?
      WHERE id=? AND status<>'SENT' AND delivery_review_required=0 AND available_at<=?
      AND (lease_expires_at IS NULL OR lease_expires_at<=?)`,
    )
      .bind(owner, new Date(now() + 120_000).toISOString(), candidate.id, iso(), iso())
      .run();
    if (claimed.meta.changes !== 1) continue;
    const job = await env.DB.prepare(
      `SELECT communication_job.*,
        (SELECT role FROM "user" WHERE id=communication_job.recipient_user_id) AS recipient_role
      FROM communication_job WHERE id=? AND lease_owner=?`,
    )
      .bind(candidate.id, owner)
      .first<MailJob>();
    if (!job) continue;
    let review = false;
    let errorCode = 'MAIL_PROVIDER_RETRYABLE';
    try {
      if (job.attempt_count >= MAX_MAIL_ATTEMPTS) {
        review = true;
        throw new Error('MAIL_RETRY_BUDGET_EXHAUSTED');
      }
      if (
        job.first_provider_attempt_at &&
        (!Number.isFinite(Date.parse(job.first_provider_attempt_at)) ||
          now() - Date.parse(job.first_provider_attempt_at) >= MAX_RETRY_AGE_MS)
      ) {
        review = true;
        throw new Error('MAIL_IDEMPOTENCY_WINDOW_EXPIRED');
      }
      let body: MailBody;
      try {
        body = await communicationMailBody(job, config, mail.from);
      } catch {
        review = true;
        throw new Error('MAIL_PAYLOAD_REQUIRES_REVIEW');
      }
      if (job.kind === 'ACCOUNT_ACTIVATION') {
        const token = new URL(
          activationMailContext(
            await openCommunicationPayload(job.payload_ciphertext!, config.betterAuthSecret),
            config.publicAppUrl.origin,
          ).link,
        ).searchParams.get('token')!;
        const activation = await env.DB.prepare(
          `SELECT t.expires_at,t.used_at,t.invalidated_at FROM activation_token t JOIN "user" u ON u.id=t.user_id
          WHERE t.token_hash=? AND t.user_id=? AND u.email=?`,
        )
          .bind(await sha256(token), job.recipient_user_id, job.recipient_email)
          .first<{ expires_at: string; used_at: string | null; invalidated_at: string | null }>();
        const activationError = activationFailure(activation, now());
        if (activationError) {
          review = true;
          throw new Error(activationError);
        }
      }
      if (job.kind === 'PASSWORD_RESET') {
        const { token } = passwordResetPayload(
          await openCommunicationPayload(job.payload_ciphertext!, config.betterAuthSecret),
          config.publicAppUrl.origin,
        );
        const recovery = await env.DB.prepare(
          `SELECT v.expiresAt FROM verification v
          JOIN app_account aa ON aa.user_id=v.value JOIN "user" u ON u.id=aa.user_id
            WHERE v.identifier=? AND v.value=? AND aa.status='ACTIVE' AND u.email=?`,
        )
          .bind(`reset-password:${token}`, job.recipient_user_id, job.recipient_email)
          .first<{ expiresAt: string | number }>();
        const expiresAt = recovery ? new Date(recovery.expiresAt).getTime() : NaN;
        if (!Number.isFinite(expiresAt) || expiresAt <= now()) {
          review = true;
          throw new Error('MAIL_RECOVERY_STALE');
        }
      }
      const rawBody = JSON.stringify(body);
      const requestHash = await sha256(rawBody);
      if (job.provider_request_hash && job.provider_request_hash !== requestHash) {
        review = true;
        throw new Error('MAIL_REQUEST_CHANGED_REQUIRES_REVIEW');
      }
      const recorded = await env.DB.prepare(
        `UPDATE communication_job SET attempt_count=attempt_count+1,
        first_provider_attempt_at=COALESCE(first_provider_attempt_at,?),provider_request_hash=COALESCE(provider_request_hash,?)
        WHERE id=? AND lease_owner=? AND lease_expires_at>?`,
      )
        .bind(iso(), requestHash, job.id, owner, iso())
        .run();
      if (recorded.meta.changes !== 1) continue;
      const response = await (input.fetcher ?? fetch)('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${mail.apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `${config.resourceNamespace}/communication/${job.id}`,
        },
        body: rawBody,
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) {
        const providerError: unknown = [409, 422].includes(response.status)
          ? await response.json().catch(() => null)
          : null;
        review =
          response.status >= 400 &&
          response.status < 500 &&
          ![408, 409, 429].includes(response.status);
        if (response.status === 409) {
          // Resend also uses 409 for a changed request under an existing key.
          // Retry only documented transient conflicts; never store raw provider detail.
          const transientConflict =
            providerError !== null &&
            typeof providerError === 'object' &&
            'name' in providerError &&
            (providerError.name === 'concurrent_idempotent_requests' ||
              providerError.name === 'resource_locked');
          review = !transientConflict;
        }
        // Persist only an allowlisted diagnosis, never provider text (which can contain PII).
        if (
          response.status === 422 &&
          providerError &&
          typeof providerError === 'object' &&
          'name' in providerError &&
          providerError.name === 'validation_error' &&
          'message' in providerError &&
          typeof providerError.message === 'string' &&
          providerError.message.startsWith('Invalid `to` field.')
        ) {
          throw new Error('MAIL_PROVIDER_RECIPIENT_INVALID_REQUIRES_REVIEW');
        }
        throw new Error(
          review ? `MAIL_PROVIDER_${response.status}_REQUIRES_REVIEW` : 'MAIL_PROVIDER_RETRYABLE',
        );
      }
      const acknowledgment = (await response.json()) as { id?: unknown };
      if (
        typeof acknowledgment?.id !== 'string' ||
        !/^[a-zA-Z0-9_-]{10,100}$/.test(acknowledgment.id)
      )
        throw new Error('MAIL_PROVIDER_RETRYABLE');
      const saved = await env.DB.prepare(
        `UPDATE communication_job SET status='SENT',sent_at=?,provider_message_id=?,provider_accepted_at=?,
        lease_owner=NULL,lease_expires_at=NULL,last_error_code=NULL WHERE id=? AND lease_owner=? AND lease_expires_at>?`,
      )
        .bind(iso(), acknowledgment.id, iso(), job.id, owner, iso())
        .run();
      if (saved.meta.changes === 1) counts.accepted += 1;
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (
        /^MAIL_(RETRY_BUDGET_EXHAUSTED|IDEMPOTENCY_WINDOW_EXPIRED|PAYLOAD_REQUIRES_REVIEW|ACTIVATION_(STALE|EXPIRED|USED|SUPERSEDED)|RECOVERY_STALE|REQUEST_CHANGED_REQUIRES_REVIEW|PROVIDER_RECIPIENT_INVALID_REQUIRES_REVIEW|PROVIDER_\d{3}_REQUIRES_REVIEW)$/.test(
          code,
        )
      )
        errorCode = code;
      await env.DB.prepare(
        `UPDATE communication_job SET status='FAILED',last_error_code=?,delivery_review_required=?,available_at=?,
        lease_owner=NULL,lease_expires_at=NULL WHERE id=? AND lease_owner=? AND lease_expires_at>?`,
      )
        .bind(
          errorCode,
          review ? 1 : 0,
          new Date(
            now() + Math.min(600_000, 60_000 * 2 ** Math.min(job.attempt_count, 4)),
          ).toISOString(),
          job.id,
          owner,
          iso(),
        )
        .run();
      counts.failed += 1;
    }
  }
  return counts;
}
