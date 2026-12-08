import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { activityCalendar, memberRequest, readInvitation, type MemberSelf } from './member-api';
import { ActivityCalendar, ProfileCard } from './MemberProfile';
import { LearnerHeader } from './LearnerHeader';
afterEach(() => vi.unstubAllGlobals());
const self: MemberSelf = {
  profile: {
    displayName: 'Old Name',
    firstName: 'First',
    lastName: 'Last',
    username: null,
    bio: 'Biography',
    joinedAt: '2026-08-17T00:00:00Z',
    avatar: null,
  },
  summary: { started: 2, completed: 1 },
  activity: [],
  timeZone: 'Asia/Bangkok',
};
describe('member presentation and transport', () => {
  it('shows real name, editable circular avatar fallback and honest learning stats without social fiction', () => {
    const html = renderToStaticMarkup(
      createElement(ProfileCard, { self, onEdit: () => undefined }),
    );
    expect(html).toContain('First Last');
    expect(html).toContain('EDIT PROFILE');
    expect(html).toContain('Biography');
    expect(html).toContain('ยังไม่มีกิจกรรมการเรียนที่บันทึกไว้');
    expect(html).toContain('member-avatar');
    expect(html).not.toMatch(/Followers|Following|Level|Online now/);
    expect(html).toContain('ดูวันที่และจำนวนจริง');
  });
  it('keeps existing names intact when structured names have never been set', () => {
    const html = renderToStaticMarkup(
      createElement(ProfileCard, {
        self: { ...self, profile: { ...self.profile, firstName: null, lastName: null } },
        onEdit: () => undefined,
      }),
    );
    expect(html).toContain('Old Name');
  });
  it('header account menu and theme toggle stay available', () => {
    const html = renderToStaticMarkup(createElement(LearnerHeader));
    expect(html).toContain('aria-label="บัญชีของฉัน"');
    expect(html).toContain('เปลี่ยนเป็นโหมดมืด');
  });
  it('heatmap has 26 whole Monday-first weeks, future days inactive and Bangkok day boundary', () => {
    const cells = activityCalendar(
      [{ day: '2026-09-30', count: 3 }],
      new Date('2026-09-29T18:00:00Z'),
    );
    expect(cells).toHaveLength(182);
    expect(new Date(`${cells[0]!.day}T00:00:00Z`).getUTCDay()).toBe(1);
    expect(cells.find((c) => c.day === '2026-09-30')).toMatchObject({
      count: 3,
      future: false,
      level: 3,
    });
    expect(cells.find((c) => c.day === '2026-10-01')?.future).toBe(true);
  });
  it('keeps public activity visual while hiding exact private learning counts', () => {
    const html = renderToStaticMarkup(
      createElement(ActivityCalendar, {
        activity: [{ day: '2026-09-30', count: 3 }],
        publicView: true,
      }),
    );
    expect(html).toContain('กิจกรรมการเรียนใน 26 สัปดาห์ที่ผ่านมา');
    expect(html).toContain('activity-3');
    expect(html).not.toContain('3 กิจกรรม');
    expect(html).not.toContain('ดูรายละเอียด');
    expect(html).not.toContain('บทที่เรียนจบ');
  });
  it('only accepts fragment invitation keys, never path or query parameters', () => {
    const legacy = 'a'.repeat(43);
    const compact = 'b'.repeat(22);
    expect(readInvitation(new URL(`https://example.test/i#i=${compact}`))).toBe(compact);
    expect(readInvitation(new URL(`https://example.test/join#invite=${legacy}`))).toBe(legacy);
    expect(readInvitation(new URL(`https://example.test/i?i=${compact}`))).toBe('');
    expect(readInvitation(new URL(`https://example.test/join?invite=${legacy}`))).toBe('');
    expect(readInvitation(new URL('https://example.test/join#invite=short'))).toBe('');
    expect(readInvitation(new URL('https://example.test/i#i=short'))).toBe('');
  });
  it('uses cookie-owned no-store transport, rejects failures and malformed bodies', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(self)));
    vi.stubGlobal('fetch', fetch);
    expect(await memberRequest('/api/members/me')).toEqual(self);
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    fetch.mockResolvedValueOnce(new Response('{}', { status: 403 }));
    await expect(memberRequest('/api/admin/members')).rejects.toThrow();
    fetch.mockResolvedValueOnce(new Response('null'));
    await expect(memberRequest('/api/members/me')).rejects.toThrow();
  });
});
