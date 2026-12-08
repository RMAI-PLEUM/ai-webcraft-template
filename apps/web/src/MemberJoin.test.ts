import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MemberJoin } from './MemberJoin';

afterEach(() => vi.unstubAllGlobals());

describe('invited student enrollment', () => {
  it('starts with email only and explains the course-bound flow', () => {
    const token = 'r'.repeat(22);
    vi.stubGlobal('window', {
      location: { href: `https://learn.example.test/i#i=${token}`, pathname: '/i' },
      history: { replaceState: vi.fn() },
    });

    const html = renderToStaticMarkup(createElement(MemberJoin));

    expect(html).toContain('เริ่มต้นบัญชีเรียนของคุณ');
    expect(html).toContain('อีเมลสำหรับเข้าเรียน');
    expect(html).toContain('เฉพาะคอร์สที่ได้รับเชิญ');
    expect(html).toContain('ขั้นตอนสมัครเรียน');
    expect(html).toContain('โปรไฟล์และรหัสผ่าน');
    expect(html).toContain('เริ่มเรียน');
    expect(html).toContain('type="email"');
    expect(html).not.toContain('given-name');
    expect(html).not.toContain('family-name');
    expect(html).not.toContain('type="password"');
  });

  it('does not render an enrollment form without a valid course invitation', () => {
    vi.stubGlobal('window', {
      location: { href: 'https://learn.example.test/i', pathname: '/i' },
      history: { replaceState: vi.fn() },
    });

    const html = renderToStaticMarkup(createElement(MemberJoin));

    expect(html).toContain('ลิงก์สมัครเรียนไม่ครบ');
    expect(html).not.toContain('id="enrollment-email"');
  });
});
