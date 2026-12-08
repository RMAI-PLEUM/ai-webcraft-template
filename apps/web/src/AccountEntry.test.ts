import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { shop } from '@lms/shop';

import { AccountEntry } from './AccountEntry';

const onboardingStyles = readFileSync(new URL('./onboarding.css', import.meta.url), 'utf8');

afterEach(() => vi.unstubAllGlobals());

describe('account entry password guidance', () => {
  it('starts paid activation with one welcome action and keeps profile setup in the component', () => {
    vi.stubGlobal('window', { location: { search: '?token=activation-test-token' } });
    const html = renderToStaticMarkup(createElement(AccountEntry, { mode: 'activate' }));
    expect(html).toContain('กำลังเตรียมบัญชีของคุณ');
    expect(html).not.toContain('ตรวจอีเมล');

    const source = readFileSync(new URL('./AccountEntry.tsx', import.meta.url), 'utf8');
    expect(source).toContain('ยินดีต้อนรับสู่คลาสเรียน');
    expect(source).toContain('เข้าสู่คลาสเรียน');
    expect(source).toContain('ตั้งรหัสผ่านและเริ่มเรียน');
    expect(source).toContain('Add your profile picture');
    expect(source).toContain("const avatarInputId = 'activation-avatar-input'");
    expect(source).toContain('htmlFor={avatarInputId}');
    expect(source).toContain('id={avatarInputId}');
    expect(source).toContain('accept="image/jpeg,image/png,image/webp"');
    expect(source).toContain('ขอลิงก์ใหม่เพื่อเพิ่มรูป');
    expect(source).toContain('avatar,');
    expect(source).toContain('ชื่อที่แสดงในคลาส');
    expect(source).toContain('minLength');
    expect(source).not.toContain('12 ตัวอักษร');
    expect(source).not.toContain('ตรวจอีเมลล่าสุด');
    expect(source).not.toContain('ยังไม่พบอีเมล');
  });

  it('centers only the activation welcome content inside the full-height mobile card', () => {
    expect(onboardingStyles).toMatch(
      /\.activation-welcome\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*justify-content:\s*center;/s,
    );
    expect(onboardingStyles).toMatch(
      /@media \(max-width: 520px\)[\s\S]*?\.enrollment-card\s*\{[^}]*min-height:\s*100dvh;/,
    );
    expect(onboardingStyles).not.toMatch(/\.enrollment-card\s*\{[^}]*justify-content:\s*center;/s);
  });

  it('keeps login guidance separate from password creation', () => {
    vi.stubGlobal('window', {
      location: { href: 'https://learn.example.test/login', search: '' },
    });
    const html = renderToStaticMarkup(createElement(AccountEntry, { mode: 'login' }));
    expect(html).toContain('autoComplete="current-password"');
    expect(html).toContain('login-page');
    expect(html).toContain(shop.shopName);
    expect(html).toContain('เข้าเรียนครั้งแรก?');
    expect(html).not.toContain('ตั้งรหัสผ่าน');
  });

  it('preserves a safe classroom destination for an existing learner', () => {
    vi.stubGlobal('window', {
      location: {
        href: 'https://learn.example.test/login?next=%2Fclassroom',
        search: '?next=%2Fclassroom',
      },
    });
    const html = renderToStaticMarkup(createElement(AccountEntry, { mode: 'login' }));
    expect(html).toContain('เข้าสู่ระบบเรียน');
    const source = readFileSync(new URL('./AccountEntry.tsx', import.meta.url), 'utf8');
    expect(source).toContain('safeLearnerDestination(requested)');
    expect(source).toContain(
      'window.location.replace(invitation ? `/i#i=${invitation}` : nextPath)',
    );
  });

  it('explains that a signed-in existing learner will return to the same invitation', () => {
    vi.stubGlobal('window', {
      location: {
        href: `https://learn.example.test/login#i=${'r'.repeat(22)}`,
        search: '',
      },
    });
    const html = renderToStaticMarkup(createElement(AccountEntry, { mode: 'login' }));
    expect(html).toContain('พาคุณกลับไปรับคอร์สนี้ต่อโดยอัตโนมัติ');
  });
});
