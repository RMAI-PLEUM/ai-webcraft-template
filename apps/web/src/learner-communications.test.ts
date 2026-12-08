import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { LearnerCommunications } from './LearnerCommunications';

describe('communication status screen semantics', () => {
  it('does not claim inbox delivery or expose a send button before metadata is loaded', () => {
    const markup = renderToStaticMarkup(
      createElement(LearnerCommunications, { userId: 'fixture-student' }),
    );
    expect(markup).toContain('ผู้ให้บริการรับคำขอไม่ได้แปลว่าเข้า Inbox แล้ว');
    expect(markup).toContain('การส่งเมลล้มเหลวไม่ถอนสิทธิ์เรียน');
    expect(markup).toContain('โหลดสถานะอีเมล');
    expect(markup).not.toContain('นำคำขอเดิมเข้าคิว');
    expect(markup).not.toContain('fixture-student');
    expect(markup).toContain('aria-labelledby="mail-status-title"');
  });
});
