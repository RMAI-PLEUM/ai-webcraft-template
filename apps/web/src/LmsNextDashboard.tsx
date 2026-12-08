import { useEffect, useRef, useState } from 'react';
import { shop } from '@lms/shop';
import type { AdminLearningView, CourseTree } from '@lms/contracts';
import { nextAdminRequest } from './next-admin-api';
import { loadSelfAccount, type SelfAccount } from './account-security';
import type { MemberList, MemberRow } from './member-api';
import { MembersStudio } from './MembersStudio';
import { AccessStudio } from './AccessStudio';
import { ProvisioningStudio } from './ProvisioningStudio';
import { RecentAuthPanel } from './RecentAuthPanel';

type Section = 'overview' | 'members' | 'invitations' | 'provisioning';
type MemberDetail = {
  member: MemberRow & {
    role: string;
    tier: string;
    bio: string | null;
    lastActiveAt: string | null;
  };
  access: {
    resources: { id: string; title: string; access: { allowed: boolean; reason: string } }[];
    entitlements: { resourceId: string; status: string; expiresAt: string | null }[];
  };
};
const labels: Record<Section, string> = {
  overview: 'ภาพรวม',
  members: 'สมาชิก',
  invitations: 'คำเชิญและสิทธิ์',
  provisioning: 'สถานะรับสิทธิ์เรียน',
};
function sectionFromUrl(): Section {
  const value = new URLSearchParams(window.location.search).get('section') ?? 'overview';
  return value in labels ? (value as Section) : 'overview';
}
const date = (value: string | null) =>
  value ? new Date(value).toLocaleString('th-TH') : 'ยังไม่มีข้อมูล';

export function LmsNextDashboard({
  courses,
  onOpenCourses,
}: {
  courses: CourseTree[];
  onOpenCourses: () => void;
}) {
  const [section, setSection] = useState<Section>(sectionFromUrl);
  const [stats, setStats] = useState<{
    members: number;
    courses: number;
    pendingActivation: number;
  } | null>(null);
  const [list, setList] = useState<MemberList | null>(null);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [courseId] = useState(courses[0]?.id ?? '');
  const [selected, setSelected] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get('member'),
  );
  const [detail, setDetail] = useState<MemberDetail | null>(null);
  const [learning, setLearning] = useState<AdminLearningView | null>(null);
  const [tab, setTab] = useState<'membership' | 'courses'>('membership');
  const [accessEditor, setAccessEditor] = useState(false);
  const [account, setAccount] = useState<SelfAccount | null>(null);
  const [tier, setTier] = useState('');
  const [role, setRole] = useState('student');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      nextAdminRequest<typeof stats>(
        '/api/admin/next/overview',
        'GET',
        undefined,
        controller.signal,
      ),
      loadSelfAccount(controller.signal),
    ])
      .then(([value, self]) => {
        if (!controller.signal.aborted) {
          setStats(value);
          setAccount(self);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('โหลดภาพรวมไม่สำเร็จ');
      });
    return () => controller.abort();
  }, [reload]);
  useEffect(() => {
    const restore = () => {
      setDetail(null);
      setLearning(null);
      setList(null);
      setError('');
      setSection(sectionFromUrl());
      setSelected(new URLSearchParams(window.location.search).get('member'));
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);
  useEffect(() => {
    if (section !== 'members') return;
    const controller = new AbortController();
    void nextAdminRequest<MemberList>(
      `/api/admin/next/members?q=${encodeURIComponent(search)}&page=${page}`,
      'GET',
      undefined,
      controller.signal,
    )
      .then((value) => {
        if (!controller.signal.aborted) setList(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('โหลดรายชื่อไม่สำเร็จ');
      });
    return () => controller.abort();
  }, [section, search, page, reload]);
  useEffect(() => {
    if (!selected) {
      dialog.current?.close();
      return;
    }
    dialog.current?.showModal();
    const controller = new AbortController();
    void nextAdminRequest<MemberDetail>(
      `/api/admin/next/members/${encodeURIComponent(selected)}`,
      'GET',
      undefined,
      controller.signal,
    )
      .then((value) => {
        if (!controller.signal.aborted) {
          setDetail(value);
          setTier(value.member.tier);
          setRole(value.member.role);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('โหลดข้อมูลสมาชิกไม่สำเร็จ');
      });
    if (account?.role === 'super_admin')
      void nextAdminRequest<AdminLearningView>(
        `/api/admin/users/${encodeURIComponent(selected)}/learning`,
        'GET',
        undefined,
        controller.signal,
      )
        .then((value) => {
          if (!controller.signal.aborted) setLearning(value);
        })
        .catch(() => {
          if (!controller.signal.aborted) setError('โหลดความคืบหน้าการเรียนไม่สำเร็จ');
        });
    return () => controller.abort();
  }, [selected, reload, account?.role]);
  function navigate(next: Section, memberId?: string) {
    if (pending.current) return;
    setMessage('');
    setDetail(null);
    setLearning(null);
    if (section !== next) setList(null);
    setSection(next);
    setSelected(memberId ?? null);
    setAccessEditor(false);
    setError('');
    const params = new URLSearchParams({ view: 'dashboard', section: next });
    if (memberId) params.set('member', memberId);
    window.history.pushState(null, '', `/admin/next?${params}`);
  }
  async function action(path: string, body: unknown, success: string, method = 'POST') {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await nextAdminRequest(path, method, body);
      setReload((n) => n + 1);
      setMessage(success);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'ดำเนินการไม่สำเร็จ');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const member = detail?.member.id === selected ? detail.member : undefined;
  return (
    <div className="next-admin-container next-admin-dashboard-layout">
      <aside className="next-admin-dashboard-menu">
        <div className="next-admin-dashboard-menu-head">
          <strong>จัดการห้องเรียน</strong>
          <span>{shop.shopName}</span>
        </div>
        <nav aria-label="เมนู Dashboard">
          {(Object.keys(labels) as Section[]).map((key) => (
            <button
              key={key}
              className={section === key ? 'is-active' : ''}
              aria-current={section === key ? 'page' : undefined}
              onClick={() => navigate(key)}
            >
              <span>
                <strong>{labels[key]}</strong>
              </span>
            </button>
          ))}
          <button onClick={onOpenCourses}>จัดการคอร์ส</button>
        </nav>
      </aside>
      <div className="next-admin-dashboard-main">
        {error && !selected && (
          <p role="alert">
            {error}{' '}
            <button
              className="secondary-button"
              onClick={() => {
                setError('');
                setReload((n) => n + 1);
              }}
            >
              ลองอีกครั้ง
            </button>
          </p>
        )}
        {section === 'overview' && (
          <>
            <section className="next-admin-dashboard-hero">
              <h2>ภาพรวมของ {shop.shopName}</h2>
              <p>ติดตามสมาชิก คอร์ส และการเปิดบัญชี</p>
              <button onClick={() => navigate('members')}>ดูสมาชิก →</button>
            </section>
            <div className="next-admin-dashboard-stats">
              <article>
                <span>สมาชิกผู้เรียน</span>
                <strong>{stats?.members ?? '…'}</strong>
              </article>
              <article>
                <span>คอร์สทั้งหมด</span>
                <strong>{stats?.courses ?? '…'}</strong>
              </article>
              <article>
                <span>รอเปิดบัญชี</span>
                <strong>{stats?.pendingActivation ?? '…'}</strong>
              </article>
            </div>
          </>
        )}
        {section === 'members' && (
          <section className="next-admin-dashboard-panel">
            <h2>รายชื่อสมาชิก</h2>
            <form
              className="next-admin-member-filters"
              onSubmit={(event) => {
                event.preventDefault();
                setPage(1);
                setSearch(query);
              }}
            >
              <label>
                ค้นหาชื่อหรืออีเมล
                <input value={query} onChange={(event) => setQuery(event.target.value)} />
              </label>
              <button type="submit">ค้นหา</button>
            </form>
            {!list ? (
              <p role="status">กำลังโหลดรายชื่อ…</p>
            ) : (
              <>
                <p>{list.total} คน</p>
                <div className="next-admin-member-list">
                  {list.members.map((item) => (
                    <article className="next-admin-member-card" key={item.id}>
                      <span className="next-admin-member-avatar">
                        {item.avatar ? (
                          <img src={item.avatar} alt="" />
                        ) : (
                          item.displayName.slice(0, 1)
                        )}
                      </span>
                      <div className="next-admin-member-card-body">
                        <h3>{item.displayName}</h3>
                        <p>{item.username ? `@${item.username}` : item.email}</p>
                        <div className="next-admin-member-facts">
                          <span>สมัครเมื่อ {date(item.joinedAt)}</span>
                          <span>{item.status}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="next-admin-member-manage"
                        onClick={() => {
                          setTab('membership');
                          navigate('members', item.id);
                        }}
                      >
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 24 24"
                          width="20"
                          height="20"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                        >
                          <path d="m9 3-1 3-3 1-2 4 2 3 1 4 4 1 3 2 3-2 4-1 1-4 2-3-2-4-3-1-1-3Z" />
                          <circle cx="12" cy="12" r="3" />
                        </svg>{' '}
                        Manage
                      </button>
                    </article>
                  ))}
                </div>
                <div className="next-admin-pagination" aria-label="หน้ารายชื่อสมาชิก">
                  <button disabled={page === 1} onClick={() => setPage((n) => n - 1)}>
                    ก่อนหน้า
                  </button>
                  <span>หน้า {page}</span>
                  <button
                    disabled={page * list.pageSize >= list.total}
                    onClick={() => setPage((n) => n + 1)}
                  >
                    ถัดไป
                  </button>
                </div>
              </>
            )}
          </section>
        )}
        {section === 'invitations' && <MembersStudio embedded />}
        {section === 'provisioning' && (
          <ProvisioningStudio embedded onBack={() => navigate('overview')} />
        )}
      </div>
      <dialog
        ref={dialog}
        className="next-admin-member-dialog"
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
        onClose={() => {
          if (selected) navigate('members');
        }}
        aria-labelledby="next-live-member-title"
      >
        <div className="next-admin-member-dialog-shell">
          <header className="next-admin-member-dialog-head">
            <div>
              <h2 id="next-live-member-title">{member?.displayName ?? 'กำลังโหลดสมาชิก…'}</h2>
              <p>จัดการสมาชิก</p>
            </div>
            <button
              type="button"
              disabled={busy}
              aria-label="ปิดรายละเอียดสมาชิก"
              onClick={() => navigate('members')}
            >
              ×
            </button>
          </header>
          <div className="next-admin-member-dialog-content">
            <nav className="next-admin-member-dialog-tabs" aria-label="รายละเอียดสมาชิก">
              <button
                className={tab === 'membership' ? 'is-active' : ''}
                aria-current={tab === 'membership' ? 'page' : undefined}
                onClick={() => setTab('membership')}
              >
                Membership
              </button>
              <button
                className={tab === 'courses' ? 'is-active' : ''}
                aria-current={tab === 'courses' ? 'page' : undefined}
                onClick={() => setTab('courses')}
              >
                Courses
              </button>
            </nav>
            <section className="next-admin-member-dialog-panel" aria-busy={busy}>
              {error && <p role="alert">{error}</p>}
              {message && <p role="status">{message}</p>}
              {member && tab === 'membership' && (
                <>
                  <dl className="next-live-member-details">
                    <dt>Email</dt>
                    <dd>{member.email}</dd>
                    <dt>Role</dt>
                    <dd>{member.role}</dd>
                    <dt>Tier</dt>
                    <dd>{member.tier}</dd>
                    <dt>Joined</dt>
                    <dd>{date(member.joinedAt)}</dd>
                    <dt>เข้าใช้ล่าสุด</dt>
                    <dd>{date(member.lastActiveAt)}</dd>
                  </dl>
                  <label>
                    Tier
                    <input
                      value={tier}
                      maxLength={80}
                      onChange={(event) => setTier(event.target.value)}
                    />
                  </label>
                  <small>ป้ายจัดกลุ่มสมาชิก ไม่เปลี่ยนสิทธิ์คอร์ส</small>
                  <button
                    disabled={busy || !tier.trim()}
                    onClick={() =>
                      void action(
                        `/api/admin/next/members/${member.id}/tier`,
                        { tier },
                        'บันทึก Tier แล้ว',
                        'PATCH',
                      )
                    }
                  >
                    บันทึก Tier
                  </button>
                  {account?.role === 'super_admin' && account.id !== member.id && (
                    <>
                      <label>
                        เปลี่ยน Role
                        <select value={role} onChange={(event) => setRole(event.target.value)}>
                          <option value="student">Member</option>
                          <option value="admin">Admin</option>
                          <option value="super_admin">Owner</option>
                        </select>
                      </label>
                      <button
                        disabled={busy || role === member.role}
                        onClick={() => {
                          if (window.confirm(`เปลี่ยนสิทธิ์สมาชิกเป็น ${role}?`))
                            void action(
                              `/api/super-admin/accounts/${member.id}/role`,
                              {
                                role,
                                reason: 'Owner ตรวจและยืนยันเปลี่ยนบทบาทสมาชิก',
                                typedConfirmation: 'CHANGE ROLE',
                              },
                              'เปลี่ยน Role แล้ว',
                            );
                        }}
                      >
                        บันทึก Role
                      </button>
                    </>
                  )}
                  <RecentAuthPanel onVerified={() => setMessage('ยืนยันตัวตนแล้ว')} />
                  <button
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm('ส่งอีเมลตั้งรหัสผ่านใหม่ให้สมาชิกคนนี้?'))
                        void action(
                          `/api/admin/next/members/${member.id}/password-reset`,
                          {},
                          'ระบบรับคำขอส่งลิงก์ตั้งรหัสผ่านแล้ว',
                        );
                    }}
                  >
                    ส่งลิงก์เปลี่ยนรหัสผ่าน
                  </button>
                  {account?.role === 'super_admin' &&
                    member.role === 'student' &&
                    member.status !== 'CLOSED' && (
                      <button
                        className="next-admin-danger-text"
                        disabled={busy}
                        onClick={() => {
                          if (
                            window.prompt(
                              'ปิดบัญชีนี้และออกจากระบบทุกเครื่อง โดยเก็บประวัติการซื้อและการเรียนไว้? พิมพ์ CLOSE ACCOUNT เพื่อยืนยัน',
                            ) === 'CLOSE ACCOUNT'
                          )
                            void action(
                              `/api/admin/next/members/${member.id}/close`,
                              {
                                typedConfirmation: 'CLOSE ACCOUNT',
                                reason: 'Owner ตรวจและยืนยันปิดบัญชีสมาชิกจาก Dashboard',
                              },
                              'ปิดบัญชีแล้ว',
                            );
                        }}
                      >
                        ลบบัญชี / ปิดการใช้งาน
                      </button>
                    )}
                </>
              )}
              {member && tab === 'courses' && (
                <>
                  {accessEditor ? (
                    <AccessStudio
                      defaultUserId={member.id}
                      defaultCourseId={courseId}
                      onBack={() => {
                        setAccessEditor(false);
                        setReload((n) => n + 1);
                      }}
                    />
                  ) : (
                    <>
                      <h3>คอร์สที่เข้าถึง</h3>
                      {!detail?.access.resources.length && <p>ยังไม่มีสิทธิ์คอร์ส</p>}
                      {detail?.access.resources.map((resource) => (
                        <article className="next-admin-dashboard-panel" key={resource.id}>
                          <strong>{resource.title}</strong>
                          <p>{resource.access.allowed ? 'เข้าเรียนได้' : 'ยังเข้าเรียนไม่ได้'}</p>
                          {learning?.courses.find((c) => c.courseId === resource.id) && (
                            <p>
                              เรียนแล้ว{' '}
                              {learning.courses.find((c) => c.courseId === resource.id)!.percent}%
                            </p>
                          )}
                        </article>
                      ))}
                      <button onClick={() => setAccessEditor(true)}>จัดการสิทธิ์คอร์ส</button>
                    </>
                  )}
                </>
              )}
            </section>
          </div>
        </div>
      </dialog>
    </div>
  );
}
