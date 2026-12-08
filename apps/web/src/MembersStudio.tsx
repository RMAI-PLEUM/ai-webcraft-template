import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { AdminLearningView } from '@lms/contracts';
import { LearnerHeader } from './LearnerHeader';
import { loadAdminClassroom, type AdminClassroomCourse } from './admin-classroom';
import {
  memberRequest,
  MemberApiError,
  type MemberList,
  type SharedInvitation,
} from './member-api';

const states: Record<string, string> = {
  ACTIVE: 'พร้อมเรียน',
  PENDING_ACTIVATION: 'รอเปิดใช้งาน',
  DISABLED: 'ปิดใช้งาน',
  CLOSED: 'ปิดบัญชี',
  SECURITY_BLOCKED: 'ระงับเพื่อความปลอดภัย',
};
export function MembersStudio({ embedded = false }: { embedded?: boolean } = {}) {
  const [list, setList] = useState<MemberList | null>(null);
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [courses, setCourses] = useState<AdminClassroomCourse[]>([]);
  const [courseId, setCourseId] = useState('');
  const [showInvite, setShowInvite] = useState(false);
  const [mode, setMode] = useState<'email' | 'link'>('email');
  const [email, setEmail] = useState('');
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const emailIntent = useRef<Record<string, string> | null>(null);
  const [shared, setShared] = useState<{ id: string; url: string; expiresAt: string } | null>(null);
  const [invitations, setInvitations] = useState<SharedInvitation[]>([]);
  const [locked, setLocked] = useState(false);
  const [inviteResult, setInviteResult] = useState<'idle' | 'success' | 'uncertain'>('idle');
  const [inviteMessage, setInviteMessage] = useState('');
  const inviteResultRef = useRef<HTMLDivElement>(null);
  const inviteRef = useRef<HTMLHeadingElement>(null);
  const [expandedMemberId, setExpandedMemberId] = useState<string | null>(null);
  const [learningByMember, setLearningByMember] = useState<
    Record<string, { status: 'loading' | 'ready' | 'error'; data: AdminLearningView | null }>
  >({});
  useEffect(() => {
    const controller = new AbortController();
    void memberRequest<MemberList>(
      `/api/admin/members?q=${encodeURIComponent(search)}&page=${page}`,
      undefined,
      'GET',
      controller.signal,
    )
      .then((result) => {
        if (!controller.signal.aborted) setList(result);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError('โหลดนักเรียนไม่ได้ กรุณาตรวจบัญชี Admin และลองใหม่');
      });
    return () => controller.abort();
  }, [search, page, reload]);
  useEffect(() => {
    const controller = new AbortController();
    void loadAdminClassroom(controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setCourses(items.filter((c) => c.status === 'PUBLISHED'));
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('โหลดคอร์สสำหรับ Invite ไม่ได้ กรุณาลองใหม่');
      });
    void memberRequest<{ invitations: SharedInvitation[] }>(
      '/api/admin/members/invitations',
      undefined,
      'GET',
      controller.signal,
    )
      .then((result) => {
        if (!controller.signal.aborted) setInvitations(result.invitations);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('โหลดรายการลิงก์เชิญไม่ได้ กรุณาลองใหม่');
      });
    return () => controller.abort();
  }, [reload]);
  useEffect(() => {
    if (showInvite) inviteRef.current?.focus();
  }, [showInvite]);
  useEffect(() => {
    if (inviteResult !== 'idle' && !pending) inviteResultRef.current?.focus();
  }, [inviteResult, pending]);
  async function loadLearning(userId: string) {
    setLearningByMember((current) => ({
      ...current,
      [userId]: { status: 'loading', data: null },
    }));
    try {
      const data = await memberRequest<AdminLearningView>(
        `/api/admin/users/${encodeURIComponent(userId)}/learning`,
      );
      setLearningByMember((current) => ({
        ...current,
        [userId]: { status: 'ready', data },
      }));
    } catch {
      setLearningByMember((current) => ({
        ...current,
        [userId]: { status: 'error', data: null },
      }));
    }
  }
  function toggleLearning(userId: string) {
    if (expandedMemberId === userId) {
      setExpandedMemberId(null);
      return;
    }
    setExpandedMemberId(userId);
    if (learningByMember[userId]?.status !== 'ready') void loadLearning(userId);
  }
  async function invite(event?: FormEvent, retryEmail = false) {
    event?.preventDefault();
    if (
      inFlight.current ||
      !courseId ||
      (locked && !retryEmail) ||
      (retryEmail && (mode !== 'email' || !emailIntent.current || inviteResult !== 'uncertain'))
    )
      return;
    inFlight.current = true;
    setPending(true);
    setError('');
    setNotice('');
    try {
      if (mode === 'link') {
        const result = await memberRequest<{ id: string; url: string; expiresAt: string }>(
          '/api/admin/members/invitations',
          { courseId },
        );
        setShared(result);
        setInviteMessage(
          'สร้างลิงก์ Invite แบบสั้นแล้ว · ใช้ได้ 7 วัน สูงสุด 100 ผู้เรียน คอร์สที่เลือกจะเปิดให้เมื่อสมัครและยืนยันอีเมล',
        );
      } else {
        emailIntent.current ??= {
          email: email.trim(),
          firstName: first.trim(),
          lastName: last.trim(),
          courseId,
          requestId: crypto.randomUUID(),
        };
        await memberRequest('/api/admin/members/invite-email', emailIntent.current);
        setInviteMessage(
          'เตรียมอีเมลเชิญและสิทธิ์คอร์สแล้ว ผู้เรียนใหม่ตั้งรหัสผ่านเองผ่านอีเมล ผู้เรียนเดิมใช้บัญชีเดิม',
        );
      }
      setInviteResult('success');
      setLocked(true);
      setReload((n) => n + 1);
    } catch (cause) {
      setLocked(true);
      setInviteResult('uncertain');
      const reason =
        cause instanceof MemberApiError && cause.status === 401
          ? 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่'
          : cause instanceof MemberApiError && cause.status === 403
            ? 'บัญชีนี้ไม่มีสิทธิ์ส่งคำเชิญ กรุณาตรวจบัญชีผู้ดูแล'
            : cause instanceof MemberApiError && cause.status === 429
              ? 'ส่งคำขอถี่เกินไป กรุณารอสักครู่'
              : cause instanceof MemberApiError && cause.status === 409
                ? 'คำเชิญขัดกับสถานะบัญชีหรือคำขอเดิม กรุณาตรวจรายการก่อนเริ่มคำเชิญใหม่'
                : 'ยังยืนยันผลคำเชิญไม่ได้ กรุณาตรวจการเชื่อมต่อและรายการคำเชิญ';
      setInviteMessage(
        `${reason} ${mode === 'email' ? 'ปุ่มลองอีกครั้งจะใช้คำเชิญและรหัสคำขอเดิม ไม่สร้างคำขอใหม่' : 'อย่าเพิ่งสร้างลิงก์ซ้ำ ให้ตรวจรายการลิงก์เชิญก่อน'}`,
      );
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  async function revoke(id: string) {
    if (
      inFlight.current ||
      !window.confirm('ปิดลิงก์เชิญนี้? คนใหม่จะใช้ไม่ได้ แต่ไม่ถอนสิทธิ์ของผู้ที่รับเชิญแล้ว')
    )
      return;
    inFlight.current = true;
    setPending(true);
    try {
      await memberRequest(`/api/admin/members/invitations/${encodeURIComponent(id)}/revoke`, {});
      if (shared?.id === id) setShared(null);
      setNotice('ปิดลิงก์เชิญแล้ว สิทธิ์เดิมไม่เปลี่ยน');
      setReload((n) => n + 1);
    } catch {
      setError('ยังยืนยันการปิดลิงก์ไม่ได้ กรุณาตรวจรายการแล้วลองใหม่');
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  return (
    <main className="dashboard-shell member-shell">
      {!embedded && <LearnerHeader onBack={() => window.location.assign('/classroom')} />}
      <section className="members-content">
        <div className="classroom-heading">
          <div>
            <h1>นักเรียน</h1>
            <p>
              {search ? 'นักเรียนที่ตรงกับคำค้น' : 'สมาชิกผู้เรียนทั้งหมด'} {list?.total ?? '…'} คน
            </p>
          </div>
          <button
            className="primary-button"
            disabled={pending || !list}
            onClick={() => setShowInvite((v) => !v)}
            aria-expanded={showInvite}
          >
            Invite
          </button>
        </div>
        {error && (
          <p role="alert" className="member-notice">
            {error}
            <button
              className="secondary-button"
              disabled={pending}
              onClick={() => {
                setError('');
                setList(null);
                setReload((n) => n + 1);
              }}
            >
              ตรวจรายการอีกครั้ง
            </button>
          </p>
        )}
        {notice && (
          <p role="status" className="member-notice">
            {notice}
          </p>
        )}
        {showInvite && (
          <section className="member-invite-panel">
            <h2 ref={inviteRef} tabIndex={-1}>
              เชิญนักเรียน
            </h2>
            <div className="member-invite-tabs">
              <button
                className="secondary-button"
                disabled={pending || locked}
                aria-pressed={mode === 'email'}
                onClick={() => setMode('email')}
              >
                Invite ด้วย Email
              </button>
              <button
                className="secondary-button"
                disabled={pending || locked}
                aria-pressed={mode === 'link'}
                onClick={() => setMode('link')}
              >
                Invite ด้วยลิงก์
              </button>
            </div>
            <form className="stack-form" onSubmit={(e) => void invite(e)} aria-busy={pending}>
              <label>
                คอร์สที่เปิดให้เรียน
                <select
                  required
                  disabled={pending || locked}
                  value={courseId}
                  onChange={(e) => setCourseId(e.target.value)}
                >
                  <option value="">เลือกคอร์ส</option>
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </label>
              {mode === 'email' && (
                <>
                  <label>
                    อีเมล
                    <input
                      type="email"
                      required
                      maxLength={254}
                      autoComplete="off"
                      value={email}
                      disabled={pending || locked}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </label>
                  <label>
                    ชื่อ (ถ้าทราบ)
                    <input
                      maxLength={60}
                      value={first}
                      disabled={pending || locked}
                      onChange={(e) => setFirst(e.target.value)}
                    />
                  </label>
                  <label>
                    นามสกุล
                    <input
                      maxLength={60}
                      value={last}
                      disabled={pending || locked}
                      onChange={(e) => setLast(e.target.value)}
                    />
                  </label>
                </>
              )}
              <p>
                เปิดให้เฉพาะคอร์สที่เลือก ไม่สร้าง Payment และไม่ให้สิทธิ์ Admin
                ลิงก์แชร์เหมาะสำหรับคนที่คุณต้องการให้เข้าเรียนจริง
              </p>
              {!courseId && <p role="status">เลือกคอร์สก่อนส่งคำเชิญ</p>}
              {inviteResult !== 'idle' && (
                <div
                  className="member-notice member-invite-result"
                  ref={inviteResultRef}
                  role={inviteResult === 'uncertain' ? 'alert' : 'status'}
                  tabIndex={-1}
                >
                  <strong>
                    {inviteResult === 'success' ? 'เตรียมคำเชิญแล้ว' : 'คำเชิญยังไม่ยืนยันผล'}
                  </strong>
                  <p>{inviteMessage}</p>
                  {inviteResult === 'uncertain' && mode === 'email' && (
                    <button
                      type="button"
                      className="primary-button"
                      disabled={pending}
                      onClick={() => void invite(undefined, true)}
                    >
                      {pending ? 'กำลังตรวจคำเชิญเดิม…' : 'ลองคำเชิญเดิมอีกครั้ง'}
                    </button>
                  )}
                </div>
              )}
              <button
                type="submit"
                className="primary-button"
                disabled={pending || locked || !courseId}
              >
                {pending
                  ? 'กำลังเตรียมคำเชิญ…'
                  : mode === 'email'
                    ? 'ส่ง Invite'
                    : 'สร้างลิงก์ Invite'}
              </button>
              {locked && (
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => {
                    emailIntent.current = null;
                    setLocked(false);
                    setEmail('');
                    setFirst('');
                    setLast('');
                    setShared(null);
                    setError('');
                    setNotice('');
                    setInviteResult('idle');
                    setInviteMessage('');
                  }}
                >
                  {inviteResult === 'success'
                    ? 'เชิญนักเรียนคนถัดไป'
                    : 'ตรวจรายการแล้ว เริ่มคำเชิญใหม่'}
                </button>
              )}
            </form>
            {shared && (
              <div className="member-share">
                <label>
                  ลิงก์ Invite แบบสั้น (คัดลอกแล้วส่งให้ผู้เรียน)
                  <input readOnly value={shared.url} onFocus={(e) => e.target.select()} />
                </label>
                <button
                  className="secondary-button"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(shared.url)
                      .then(() => setNotice('คัดลอกลิงก์แล้ว'))
                      .catch(() => setError('คัดลอกไม่ได้ กรุณาเลือกข้อความในช่องและคัดลอกเอง'));
                  }}
                >
                  คัดลอกลิงก์
                </button>
              </div>
            )}
          </section>
        )}
        <form
          className="member-search"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            setError('');
            setList(null);
            setPage(1);
            setSearch(q.trim());
            setReload((n) => n + 1);
          }}
        >
          <label>
            ค้นหานักเรียน
            <input
              type="search"
              maxLength={120}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="ชื่อหรืออีเมล"
            />
          </label>
          <button className="secondary-button">ค้นหา</button>
        </form>
        {!list && !error && <p role="status">กำลังโหลดนักเรียน…</p>}
        {list && (
          <>
            <div className="member-list">
              {list.members.map((member) => (
                <article className="member-row member-progress-row" key={member.id}>
                  <div className="member-row-summary">
                    <span className="member-avatar small" aria-hidden="true">
                      {member.avatar ? (
                        <img src={member.avatar} alt="" width="48" height="48" />
                      ) : (
                        Array.from(member.displayName).slice(0, 2).join('')
                      )}
                    </span>
                    <div className="member-row-identity">
                      <h2>{member.displayName}</h2>
                      {member.username && <p className="member-handle">@{member.username}</p>}
                      <p>{member.email}</p>
                      <p>
                        {states[member.status] ?? member.status} · เข้าร่วม{' '}
                        {new Date(member.joinedAt).toLocaleDateString('th-TH')}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="secondary-button member-progress-toggle"
                      aria-expanded={expandedMemberId === member.id}
                      aria-controls={`member-progress-${member.id}`}
                      onClick={() => toggleLearning(member.id)}
                    >
                      {expandedMemberId === member.id ? 'ซ่อนความคืบหน้า' : 'ดูความคืบหน้า'}
                    </button>
                  </div>
                  {expandedMemberId === member.id && (
                    <section
                      className="member-progress-panel"
                      id={`member-progress-${member.id}`}
                      aria-label={`ความคืบหน้าของ ${member.displayName}`}
                    >
                      {learningByMember[member.id]?.status === 'loading' && (
                        <p role="status">กำลังโหลดความคืบหน้า…</p>
                      )}
                      {learningByMember[member.id]?.status === 'error' && (
                        <div role="alert" className="member-progress-error">
                          <p>โหลดความคืบหน้าไม่ได้ กรุณาลองใหม่</p>
                          <button
                            type="button"
                            className="secondary-button"
                            onClick={() => void loadLearning(member.id)}
                          >
                            ลองใหม่
                          </button>
                        </div>
                      )}
                      {learningByMember[member.id]?.status === 'ready' &&
                        learningByMember[member.id]?.data?.courses.length === 0 && (
                          <p className="member-progress-empty">นักเรียนยังไม่ได้เริ่มเรียน</p>
                        )}
                      {learningByMember[member.id]?.status === 'ready' &&
                        learningByMember[member.id]?.data?.courses.map((course) => (
                          <article className="member-course-progress" key={course.courseId}>
                            <div className="member-course-progress-heading">
                              <div>
                                <h3>{course.title}</h3>
                                <p>
                                  เรียนจบบทบังคับ {course.completedRequiredLessons}/
                                  {course.requiredLessons} บท
                                </p>
                              </div>
                              <strong>{course.percent}%</strong>
                            </div>
                            <div
                              className="member-course-progress-track"
                              role="progressbar"
                              aria-label={`ความคืบหน้า ${course.title}`}
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-valuenow={course.percent}
                            >
                              <span style={{ width: `${course.percent}%` }} />
                            </div>
                            <div className="member-course-progress-meta">
                              <span>
                                {course.lastViewedAt
                                  ? `ล่าสุด ${new Date(course.lastViewedAt).toLocaleString(
                                      'th-TH',
                                      {
                                        dateStyle: 'medium',
                                        timeStyle: 'short',
                                      },
                                    )}`
                                  : 'ยังไม่ได้เปิดบทเรียน'}
                              </span>
                              {course.lastViewedLessonTitle && (
                                <span>บทล่าสุด: {course.lastViewedLessonTitle}</span>
                              )}
                            </div>
                          </article>
                        ))}
                      <p className="member-progress-note">
                        เปอร์เซ็นต์คำนวณจากบทบังคับที่นักเรียนกด “เรียนจบแล้ว”
                      </p>
                    </section>
                  )}
                </article>
              ))}
            </div>
            {!list.members.length && (
              <p>
                {search
                  ? 'ไม่พบนักเรียนตามคำค้น ลองเปลี่ยนชื่อหรืออีเมล'
                  : 'ยังไม่มีนักเรียน กด Invite เพื่อเชิญคนแรก'}
              </p>
            )}
            <nav className="member-pagination" aria-label="หน้ารายชื่อนักเรียน">
              <button
                className="secondary-button"
                disabled={page <= 1}
                onClick={() => {
                  setError('');
                  setList(null);
                  setPage((n) => n - 1);
                }}
              >
                ก่อนหน้า
              </button>
              <span>หน้า {page}</span>
              <button
                className="secondary-button"
                disabled={page * 20 >= list.total}
                onClick={() => {
                  setError('');
                  setList(null);
                  setPage((n) => n + 1);
                }}
              >
                ถัดไป
              </button>
            </nav>
          </>
        )}
        <section className="member-invitation-history">
          <h2>ลิงก์ Invite</h2>
          <p>ลิงก์แสดงครั้งเดียวตอนสร้าง ปิดลิงก์ได้โดยไม่ถอนสิทธิ์เดิม</p>
          {invitations.map((i) => (
            <article className="member-row" key={i.id}>
              <div>
                <strong>{i.courseTitle}</strong>
                <p>
                  {i.uses}/{i.maxUses} คน · หมดอายุ{' '}
                  {new Date(i.expiresAt).toLocaleDateString('th-TH')}
                </p>
              </div>
              <button
                className="secondary-button"
                disabled={pending || !!i.revokedAt}
                onClick={() => void revoke(i.id)}
              >
                {i.revokedAt ? 'ปิดแล้ว' : 'ปิดลิงก์'}
              </button>
            </article>
          ))}
        </section>
      </section>
    </main>
  );
}
