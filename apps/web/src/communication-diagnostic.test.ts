import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CommunicationDiagnostic } from './CommunicationDiagnostic';

describe('mail failure explanations', () => {
  it.each([
    ['MAIL_ACTIVATION_EXPIRED', 'หมดอายุ'],
    ['MAIL_ACTIVATION_SUPERSEDED', 'ถูกแทนที่'],
    ['MAIL_ACTIVATION_USED', 'ถูกใช้งานแล้ว'],
    ['MAIL_PROVIDER_RECIPIENT_INVALID_REQUIRES_REVIEW', 'รูปแบบผู้รับ'],
    ['MAIL_PROVIDER_422_REQUIRES_REVIEW', 'Resend'],
  ])('explains %s without claiming successful delivery', (reasonCode, label) => {
    const html = renderToStaticMarkup(
      createElement(CommunicationDiagnostic, {
        diagnostic: { jobId: 'job-fixture', category: 'STAGING_TEST_DATA', reasonCode },
      }),
    );
    expect(html).toContain(label);
    expect(html).toContain('ข้อมูลทดสอบ Staging');
    expect(html).toContain('ไม่ปิดแจ้งเตือนอัตโนมัติ');
    expect(html).not.toMatch(/<button|<a |เข้า Inbox แล้ว/);
  });
  it('renders unknown provider codes as escaped text, not raw HTML', () => {
    const html = renderToStaticMarkup(
      createElement(CommunicationDiagnostic, {
        diagnostic: {
          jobId: 'job',
          category: 'DELIVERY_ATTENTION',
          reasonCode: '<script>unknown</script>',
        },
      }),
    );
    expect(html).not.toContain('<script>');
    expect(html).toContain('ต้องตรวจสอบรหัสข้อผิดพลาด');
    expect(html).not.toContain('ข้อมูลทดสอบ Staging');
  });
});
