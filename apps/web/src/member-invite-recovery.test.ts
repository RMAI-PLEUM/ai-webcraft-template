import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./MembersStudio.tsx', import.meta.url), 'utf8');

describe('invitation result and retry safety', () => {
  it('puts the result and recovery action inside the invitation form', () => {
    const form = source.slice(
      source.indexOf('<form className="stack-form"'),
      source.indexOf('{shared &&'),
    );
    expect(form).toContain('member-invite-result');
    expect(form).toContain("role={inviteResult === 'uncertain' ? 'alert' : 'status'}");
    expect(form).toContain('ref={inviteResultRef}');
    expect(form).toContain('ลองคำเชิญเดิมอีกครั้ง');
    expect(form).toContain('เชิญนักเรียนคนถัดไป');
    expect(form).toContain('เลือกคอร์สก่อนส่งคำเชิญ');
  });
  it('only retries an existing email intent and keeps double-submit protection', () => {
    expect(source).toContain('inFlight.current ||');
    expect(source).toContain(
      "retryEmail && (mode !== 'email' || !emailIntent.current || inviteResult !== 'uncertain')",
    );
    expect(source).toContain('emailIntent.current ??=');
    expect(source).toContain(
      "memberRequest('/api/admin/members/invite-email', emailIntent.current)",
    );
    expect(source).toContain('onClick={() => void invite(undefined, true)}');
    expect(source).toContain('disabled={pending || locked}');
    expect(source).toContain('disabled={pending || locked || !courseId}');
  });
  it('keeps retries separate from starting a new invitation', () => {
    const handler = source.slice(
      source.indexOf('async function invite('),
      source.indexOf('async function revoke('),
    );
    expect(handler).not.toContain('emailIntent.current = null');
    expect(handler).toContain("setInviteResult('uncertain')");
    expect(handler).toContain("setInviteResult('success')");
    expect(handler).toContain('setLocked(true)');
    expect(source).toContain('inviteResultRef.current?.focus()');
  });
  it('does not offer automatic retry of non-idempotent shared links', () => {
    expect(source).toContain("inviteResult === 'uncertain' && mode === 'email'");
    expect(source).toContain('อย่าเพิ่งสร้างลิงก์ซ้ำ');
    expect(source).not.toContain('setInterval');
  });
});
