import { useEffect, useRef, useState, type FormEvent } from 'react';
import { LearnerHeader } from './LearnerHeader';
import {
  activityCalendar,
  memberRequest,
  prepareAvatar,
  type MemberSelf,
  type PublicMemberProfile,
} from './member-api';
import { loadSelfAccount } from './account-security';
import { PasswordChangeForm } from './PasswordChangeForm';
import { ThemeToggle } from './Theme';

export function ActivityCalendar({
  activity,
  publicView = false,
}: {
  activity: MemberSelf['activity'];
  publicView?: boolean;
}) {
  const days = activityCalendar(activity);
  const active = days.filter((day) => day.count > 0 && !day.future);
  const months = days.filter(
    (day, index) =>
      index % 7 === 0 && (index === 0 || day.day.slice(0, 7) !== days[index - 7]!.day.slice(0, 7)),
  );
  return (
    <section className="member-activity" aria-labelledby="activity-title">
      <h2 id="activity-title">Activity</h2>
      <div className="activity-chart">
        <p>
          {publicView
            ? 'กิจกรรมการเรียนใน 26 สัปดาห์ที่ผ่านมา'
            : `กิจกรรมการเรียน · ${active.length} วันที่มีกิจกรรมใน 26 สัปดาห์ที่ผ่านมา`}
        </p>
        <div className="activity-months" aria-hidden="true">
          {months.map((day) => (
            <span key={day.day} style={{ gridColumn: Math.floor(days.indexOf(day) / 7) + 1 }}>
              {new Date(`${day.day}T00:00:00Z`).toLocaleDateString('en-US', {
                month: 'short',
                timeZone: 'UTC',
              })}
            </span>
          ))}
        </div>
        <div className="activity-calendar">
          <div className="activity-weekdays" aria-hidden="true">
            <span>Mon</span>
            <span>Wed</span>
            <span>Fri</span>
            <span>Sun</span>
          </div>
          <div
            className="activity-grid"
            role="img"
            aria-label={
              publicView
                ? 'กราฟแสดงวันที่มีกิจกรรมการเรียนในช่วง 26 สัปดาห์ที่ผ่านมา'
                : `กราฟกิจกรรมการเรียน ${active.length} วัน ดูวันที่และจำนวนจริงในรายละเอียดด้านล่าง`
            }
          >
            {days.map((day) => (
              <span
                key={day.day}
                className={`activity-cell activity-${day.level}${day.future ? ' future' : ''}`}
                title={
                  publicView
                    ? `${day.day}: ${day.count > 0 ? 'มีกิจกรรมการเรียน' : 'ไม่มีกิจกรรม'}`
                    : `${day.day}: ${day.count} กิจกรรม`
                }
              />
            ))}
          </div>
        </div>
        <div className="activity-legend">
          <span>น้อย</span>
          {[0, 1, 2, 3, 4].map((n) => (
            <span key={n} className={`activity-cell activity-${n}`} aria-hidden="true" />
          ))}
          <span>มาก</span>
        </div>
        {!publicView && (
          <details>
            <summary>Activity คืออะไร? / ดูรายละเอียด</summary>
            <p>
              นับการเริ่มคอร์ส การเรียนจบบท และการเรียนจบคอร์สที่ระบบบันทึกจริง ตามเวลาไทย
              ไม่ใช่จำนวนครั้งที่เปิดเว็บ
            </p>
            {active.length ? (
              <table>
                <caption>วันที่มีกิจกรรมการเรียน</caption>
                <thead>
                  <tr>
                    <th>วันที่</th>
                    <th>จำนวนกิจกรรม</th>
                  </tr>
                </thead>
                <tbody>
                  {active.map((day) => (
                    <tr key={day.day}>
                      <td>{day.day}</td>
                      <td>{day.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p>ยังไม่มีกิจกรรมการเรียนที่บันทึกไว้</p>
            )}
          </details>
        )}
      </div>
    </section>
  );
}

export function PublicMemberProfilePage({ userId }: { userId: string }) {
  const [member, setMember] = useState<PublicMemberProfile | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void memberRequest<PublicMemberProfile>(
      `/api/members/${encodeURIComponent(userId)}/public`,
      undefined,
      'GET',
      controller.signal,
    )
      .then((result) => {
        if (!controller.signal.aborted) {
          setMember(result);
          setError('');
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError('เปิดโปรไฟล์นี้ไม่ได้ กรุณาเข้าสู่ระบบหรือลองใหม่');
      });
    return () => controller.abort();
  }, [reload, userId]);

  const profile = member?.profile;
  const avatar =
    profile?.avatar && /^data:image\/(jpeg|png|webp);base64,/.test(profile.avatar)
      ? profile.avatar
      : null;
  return (
    <main className="dashboard-shell member-shell">
      <LearnerHeader onBack={() => window.location.assign('/courses')} backLabel="กลับคอร์สเรียน" />
      <div className="member-profile-layout public-member-profile-layout">
        {error && (
          <div role="alert" className="member-notice">
            {error}
            <div>
              <a href="/login">เข้าสู่ระบบ</a>
              <button className="secondary-button" onClick={() => setReload((value) => value + 1)}>
                ลองใหม่
              </button>
            </div>
          </div>
        )}
        {!member && !error && <p role="status">กำลังโหลดโปรไฟล์…</p>}
        {member && profile && (
          <>
            <section className="member-profile-card public-member-profile-card">
              <div className="member-avatar" aria-label={`รูปโปรไฟล์ ${profile.displayName}`}>
                {avatar ? (
                  <img src={avatar} alt={profile.displayName} width="112" height="112" />
                ) : (
                  <span aria-hidden="true">
                    {Array.from(profile.displayName).slice(0, 2).join('').toUpperCase()}
                  </span>
                )}
              </div>
              <h1>
                {profile.firstName
                  ? `${profile.firstName} ${profile.lastName ?? ''}`.trim()
                  : profile.displayName}
              </h1>
              {profile.username && <p className="member-username">@{profile.username}</p>}
              {profile.bio && <p className="member-bio">{profile.bio}</p>}
              <p className="member-joined">
                เข้าร่วม{' '}
                {new Date(profile.joinedAt).toLocaleDateString('th-TH', {
                  day: 'numeric',
                  month: 'short',
                  year: 'numeric',
                  timeZone: 'Asia/Bangkok',
                })}
              </p>
            </section>
            <ActivityCalendar activity={member.activity} publicView />
          </>
        )}
      </div>
    </main>
  );
}
export function ProfileCard({ self, onEdit }: { self: MemberSelf; onEdit: () => void }) {
  const p = self.profile;
  const avatar =
    p.avatar && /^data:image\/(jpeg|png|webp);base64,/.test(p.avatar) ? p.avatar : null;
  return (
    <>
      <section className="member-profile-card">
        <div className="member-avatar" aria-label={`รูปโปรไฟล์ ${p.displayName}`}>
          {avatar ? (
            <img src={avatar} alt={p.displayName} width="112" height="112" />
          ) : (
            <span aria-hidden="true">
              {Array.from(p.displayName).slice(0, 2).join('').toUpperCase()}
            </span>
          )}
        </div>
        <h1>{p.firstName ? `${p.firstName} ${p.lastName ?? ''}`.trim() : p.displayName}</h1>
        {p.username && <p className="member-username">@{p.username}</p>}
        {p.bio && <p className="member-bio">{p.bio}</p>}
        <button className="secondary-button member-edit-button" onClick={onEdit}>
          EDIT PROFILE
        </button>
        <p className="member-joined">
          เข้าร่วม{' '}
          {new Date(p.joinedAt).toLocaleDateString('th-TH', {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
            timeZone: 'Asia/Bangkok',
          })}
        </p>
        <div className="member-learning-stats">
          <div>
            <strong>{self.summary.started}</strong>
            <span>บทที่เริ่มเรียน</span>
          </div>
          <div>
            <strong>{self.summary.completed}</strong>
            <span>บทที่เรียนจบ</span>
          </div>
        </div>
      </section>
      <ActivityCalendar activity={self.activity} />
    </>
  );
}
export function MemberProfile({ settings = false }: { settings?: boolean }) {
  const [self, setSelf] = useState<MemberSelf | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState(settings);
  const [email, setEmail] = useState('');
  const [notice, setNotice] = useState('');
  const [passwordPending, setPasswordPending] = useState(false);
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [bio, setBio] = useState('');
  const [avatar, setAvatar] = useState<string | null | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [imagePending, setImagePending] = useState(false);
  const busy = useRef(false);
  const editorRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      memberRequest<MemberSelf>('/api/members/me', undefined, 'GET', controller.signal),
      settings ? loadSelfAccount(controller.signal) : Promise.resolve(null),
    ])
      .then(([result, account]) => {
        if (!controller.signal.aborted) {
          setSelf(result);
          setError('');
          if (settings) {
            const pieces = result.profile.displayName.split(' ');
            setFirst(result.profile.firstName ?? pieces[0] ?? '');
            setLast(result.profile.lastName ?? pieces.slice(1).join(' '));
            setBio(result.profile.bio ?? '');
            setEmail(account?.email ?? '');
          }
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('โหลดโปรไฟล์ไม่ได้ กรุณาเข้าสู่ระบบหรือลองใหม่');
      });
    return () => controller.abort();
  }, [reload, settings]);
  useEffect(() => {
    if (editing) editorRef.current?.focus();
  }, [editing, self]);
  function edit() {
    window.location.assign('/account/settings');
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy.current || imagePending || passwordPending) return;
    busy.current = true;
    setPending(true);
    setError('');
    try {
      await memberRequest(
        '/api/members/me',
        { firstName: first, lastName: last, bio, ...(avatar === undefined ? {} : { avatar }) },
        'PATCH',
      );
      const fresh = await memberRequest<MemberSelf>('/api/members/me');
      setSelf(fresh);
      setAvatar(undefined);
      setNotice('บันทึกโปรไฟล์แล้ว');
      if (!settings) setEditing(false);
    } catch {
      setError('ยังยืนยันการบันทึกไม่ได้ กรุณาตรวจข้อมูลและลองใหม่');
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return (
    <main className="dashboard-shell member-shell">
      {settings ? (
        <>
          <header className="member-settings-header">
            <div>
              <button
                aria-label="กลับโปรไฟล์"
                className="settings-close"
                disabled={pending || imagePending || passwordPending}
                onClick={() => window.location.assign('/account/profile')}
              >
                <svg aria-hidden="true" viewBox="0 0 24 24">
                  <path d="m6 6 12 12M18 6 6 18" />
                </svg>
              </button>
              <strong>Settings</strong>
              <ThemeToggle />
            </div>
          </header>
          <nav className="member-settings-tabs" aria-label="Settings">
            <a
              href="/account/settings"
              aria-current="page"
              aria-disabled={pending || imagePending || passwordPending}
              onClick={(event) => {
                if (pending || imagePending || passwordPending) event.preventDefault();
              }}
            >
              Profile
            </a>
          </nav>
        </>
      ) : (
        <LearnerHeader
          onBack={() => window.location.assign('/classroom')}
          backLabel="กลับ Classroom"
        />
      )}
      <div className={`member-profile-layout${settings ? ' member-settings-layout' : ''}`}>
        {error && (
          <div role="alert" className="member-notice">
            {error}
            <div>
              <a href="/login">เข้าสู่ระบบ</a>
              {(!editing || !self) && (
                <button className="secondary-button" onClick={() => setReload((n) => n + 1)}>
                  ลองใหม่
                </button>
              )}
            </div>
          </div>
        )}
        {!self && !error && <p role="status">กำลังโหลดโปรไฟล์…</p>}
        {self &&
          (editing ? (
            <section className="member-profile-card member-editor">
              <h1>Profile</h1>
              <form
                className="stack-form"
                onSubmit={(event) => void save(event)}
                aria-busy={pending || imagePending}
              >
                <div className="member-settings-photo">
                  <div className="member-avatar small" aria-hidden="true">
                    {(avatar === undefined ? self.profile.avatar : avatar) ? (
                      <img
                        src={(avatar === undefined ? self.profile.avatar : avatar)!}
                        alt=""
                        width="48"
                        height="48"
                      />
                    ) : (
                      Array.from(self.profile.displayName).slice(0, 2).join('')
                    )}
                  </div>
                  <label className="member-photo-action">
                    Change profile photo
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      disabled={pending || imagePending || passwordPending}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (!file) return;
                        setImagePending(true);
                        setError('');
                        void prepareAvatar(file)
                          .then(setAvatar)
                          .catch((cause: unknown) =>
                            setError(cause instanceof Error ? cause.message : 'เตรียมรูปไม่ได้'),
                          )
                          .finally(() => setImagePending(false));
                      }}
                    />
                  </label>
                </div>
                <div className="member-name-fields">
                  <label>
                    ชื่อ
                    <input
                      ref={editorRef}
                      autoComplete="given-name"
                      required
                      maxLength={60}
                      value={first}
                      disabled={pending || passwordPending}
                      onChange={(e) => setFirst(e.target.value)}
                    />
                  </label>
                  <label>
                    นามสกุล
                    <input
                      autoComplete="family-name"
                      maxLength={60}
                      value={last}
                      disabled={pending || passwordPending}
                      onChange={(e) => setLast(e.target.value)}
                    />
                  </label>
                </div>
                <label>
                  Email
                  <input
                    type="email"
                    readOnly
                    value={email}
                    autoComplete="email"
                    aria-describedby="settings-email-help"
                  />
                </label>
                <p id="settings-email-help" className="settings-note">
                  อีเมลที่ใช้เข้าสู่ระบบ
                </p>
                <label>
                  เกี่ยวกับฉัน
                  <textarea
                    maxLength={500}
                    value={bio}
                    disabled={pending || passwordPending}
                    onChange={(e) => setBio(e.target.value)}
                  />
                </label>
                <p>รูปจะถูกครอปตรงกลางเป็นวงกลม · JPEG, PNG, WebP ไม่เกิน 4 MB</p>
                {avatar && (
                  <img className="member-avatar-preview" src={avatar} alt="ตัวอย่างรูปใหม่" />
                )}
                <button
                  type="button"
                  className="secondary-button"
                  disabled={pending || imagePending || passwordPending}
                  onClick={() => setAvatar(null)}
                >
                  ลบรูปโปรไฟล์
                </button>
                {notice && <p role="status">{notice}</p>}
                <button
                  className="primary-button"
                  disabled={pending || imagePending || passwordPending}
                >
                  {pending ? 'กำลังบันทึก…' : 'UPDATE PROFILE'}
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={pending || imagePending || passwordPending}
                  onClick={() => {
                    window.location.assign('/account/profile');
                  }}
                >
                  ยกเลิก
                </button>
              </form>
              <PasswordChangeForm
                disabled={pending || imagePending}
                onPending={setPasswordPending}
              />
            </section>
          ) : (
            <ProfileCard self={self} onEdit={edit} />
          ))}
        {!settings && (
          <section className="member-profile-links">
            <a className="primary-button" href="/classroom">
              เข้า Classroom
            </a>
          </section>
        )}
      </div>
    </main>
  );
}
