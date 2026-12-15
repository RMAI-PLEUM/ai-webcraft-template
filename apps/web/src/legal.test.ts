import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { shop } from '@lms/shop';
import { LegalPage } from './LegalPage';
import {
  buildLegalDocuments,
  legalDocuments,
  legalPublicKind,
  legalSampleNotice,
  legalSampleNoticeShown,
} from './legal';

describe('shop legal pages', () => {
  it('routes only the exact public legal paths', () => {
    expect(legalPublicKind('/privacy')).toBe('privacy');
    expect(legalPublicKind('/terms')).toBe('terms');
    expect(legalPublicKind('/preview/privacy')).toBeNull();
    expect(legalPublicKind('/checkout/success')).toBeNull();
    expect(legalPublicKind('/api/privacy')).toBeNull();
  });

  it.each(['privacy', 'terms'] as const)('renders %s from the shop config', (kind) => {
    const html = renderToStaticMarkup(createElement(LegalPage, { kind }));
    expect(html).toContain(shop.legal.businessName);
    expect(html).toContain(shop.legal.contactEmail);
    expect(html).toContain(legalSampleNotice);
    expect(html).toContain(`aria-current="page">${kind === 'privacy' ? 'Privacy' : 'Terms'}`);
    for (const section of legalDocuments[kind].sections) {
      expect(html).toContain(`id="${section.id}"`);
      expect(html).toContain(`href="#${section.id}"`);
    }
  });

  it('points to the contact page when the shop has no email yet', () => {
    const legal = { ...shop.legal, contactEmail: '', address: '' };
    const text = JSON.stringify(buildLegalDocuments({ legal }));
    expect(text).toContain('ช่องทางในหน้าติดต่อเรา');
    expect(text).not.toContain('อีเมล ,');
    expect(text).not.toContain('@');
  });

  it('drops the sample notice only once the owner marks the pages as reviewed', () => {
    const legal = { ...shop.legal, reviewed: undefined };
    expect(legalSampleNoticeShown({ legal })).toBe(true);
    expect(legalSampleNoticeShown({ legal: { ...legal, reviewed: false } })).toBe(true);
    expect(legalSampleNoticeShown({ legal: { ...legal, reviewed: true } })).toBe(false);
    const html = renderToStaticMarkup(
      createElement(LegalPage, { kind: 'terms', showSampleNotice: false }),
    );
    expect(html).not.toContain('legal-draft-note');
    expect(html).toContain(shop.legal.businessName);
  });

  it('fills business details and includes the address only when one is configured', () => {
    const legal = {
      businessName: 'ร้านทดสอบ',
      contactEmail: 'help@example.test',
      address: '',
      lastUpdated: '2026-01-01',
    };
    const withoutAddress = JSON.stringify(buildLegalDocuments({ legal }));
    expect(withoutAddress).toContain('ร้านทดสอบ');
    expect(withoutAddress).toContain('help@example.test');
    expect(withoutAddress).not.toContain('หรือที่อยู่');
    const withAddress = JSON.stringify(
      buildLegalDocuments({ legal: { ...legal, address: '1 ถนนตัวอย่าง' } }),
    );
    expect(withAddress).toContain('หรือที่อยู่ 1 ถนนตัวอย่าง');
  });

  it('keeps paid course access tied to a paid order', () => {
    const terms = JSON.stringify(legalDocuments.terms);
    expect(terms).toContain('คอร์สเสียเงินและบทเรียนที่ถูกล็อกจะเข้าเรียนไม่ได้');
    expect(terms).toContain('ไม่กระทบสิทธิ์คอร์สที่คุณซื้อไว้แล้ว');
  });
});
