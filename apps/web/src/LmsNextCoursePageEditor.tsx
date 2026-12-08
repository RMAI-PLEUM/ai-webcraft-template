import type { CoursePageContent } from './course-page-content';

interface Props {
  content: CoursePageContent;
  onChange: (update: (current: CoursePageContent) => CoursePageContent) => void;
  runtimeCourseId?: string | null;
}

function TextListEditor({
  title,
  items,
  placeholder,
  onChange,
}: {
  title: string;
  items: string[];
  placeholder: string;
  onChange: (items: string[]) => void;
}) {
  return (
    <section className="next-admin-page-section">
      <header>
        <h3>{title}</h3>
        <button
          type="button"
          disabled={items.length >= 24}
          onClick={() => onChange([...items, ''])}
        >
          ＋ เพิ่มข้อ
        </button>
      </header>
      {items.length === 0 && (
        <p className="next-admin-page-empty">ยังไม่มีรายการ กด “เพิ่มข้อ” เพื่อเริ่มเขียน</p>
      )}
      <div className="next-admin-page-list">
        {items.map((item, index) => (
          <div className="next-admin-page-list-row" key={index}>
            <label>
              <span>
                {title} ข้อที่ {index + 1}
              </span>
              <textarea
                rows={2}
                value={item}
                placeholder={placeholder}
                onChange={(event) =>
                  onChange(
                    items.map((entry, itemIndex) =>
                      itemIndex === index ? event.target.value : entry,
                    ),
                  )
                }
              />
            </label>
            <button
              className="next-admin-danger-text"
              type="button"
              aria-label={`ลบ${title}ข้อที่ ${index + 1}`}
              onClick={() => onChange(items.filter((_, itemIndex) => itemIndex !== index))}
            >
              ลบ
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

export function LmsNextCoursePageEditor({ content, onChange, runtimeCourseId }: Props) {
  const runtime = runtimeCourseId !== undefined;
  const previewHref = runtime
    ? runtimeCourseId
      ? `/admin/next?view=course-preview&course=${encodeURIComponent(runtimeCourseId)}`
      : null
    : '/preview/course';
  return (
    <div className="next-admin-page-editor">
      <div className="next-admin-section-head">
        <div>
          <h2>เนื้อหาหน้ารายละเอียดคอร์ส</h2>
          <p>จัดข้อความให้เหมือนส่วนที่นักเรียนอ่านก่อนเปิดบทเรียน</p>
        </div>
        {previewHref && (
          <a href={previewHref} target="_blank" rel="noopener noreferrer">
            {runtime ? 'ดูตัวอย่างฉบับที่บันทึก ↗' : 'ดูหน้านักเรียน ↗'}
          </a>
        )}
      </div>
      <p className="next-admin-page-hint">
        {runtime
          ? 'กด “บันทึกฉบับร่าง” ก่อนเปิดตัวอย่าง หน้านี้แสดงข้อมูลที่บันทึกในระบบสำหรับผู้ดูแลเท่านั้น นักเรียนจะเห็นการเปลี่ยนแปลงหลังเผยแพร่'
          : 'กด “บันทึกตัวอย่าง” ด้านบนก่อน แล้วรีเฟรชหน้านักเรียนเพื่อดูข้อความล่าสุด ข้อมูลอยู่ในเบราว์เซอร์นี้เท่านั้น'}
      </p>
      <section className="next-admin-page-section">
        <header>
          <h3>ได้อะไรบ้าง</h3>
          <button
            type="button"
            disabled={content.benefits.length >= 24}
            onClick={() =>
              onChange((current) => ({
                ...current,
                benefits: [
                  ...current.benefits,
                  { id: crypto.randomUUID(), title: '', description: '' },
                ],
              }))
            }
          >
            ＋ เพิ่มสิ่งที่จะได้
          </button>
        </header>
        {content.benefits.length === 0 && <p className="next-admin-page-empty">ยังไม่มีรายการ</p>}
        <div className="next-admin-page-benefits">
          {content.benefits.map((item, index) => (
            <div className="next-admin-page-benefit" key={item.id}>
              <div className="next-admin-page-item-head">
                <strong>รายการ {index + 1}</strong>
                <button
                  className="next-admin-danger-text"
                  type="button"
                  aria-label={`ลบสิ่งที่จะได้ข้อที่ ${index + 1}`}
                  onClick={() =>
                    onChange((current) => ({
                      ...current,
                      benefits: current.benefits.filter((entry) => entry.id !== item.id),
                    }))
                  }
                >
                  ลบ
                </button>
              </div>
              <label>
                หัวข้อ
                <input
                  value={item.title}
                  placeholder="เช่น หาทรัพย์และจัดข้อมูลให้เป็นระบบ"
                  onChange={(event) =>
                    onChange((current) => ({
                      ...current,
                      benefits: current.benefits.map((entry) =>
                        entry.id === item.id ? { ...entry, title: event.target.value } : entry,
                      ),
                    }))
                  }
                />
              </label>
              <label>
                คำอธิบาย
                <textarea
                  rows={2}
                  value={item.description}
                  placeholder="อธิบายสิ่งที่นักเรียนจะได้เรียน"
                  onChange={(event) =>
                    onChange((current) => ({
                      ...current,
                      benefits: current.benefits.map((entry) =>
                        entry.id === item.id
                          ? { ...entry, description: event.target.value }
                          : entry,
                      ),
                    }))
                  }
                />
              </label>
            </div>
          ))}
        </div>
      </section>
      <div className="next-admin-page-two-column">
        <TextListEditor
          title="เหมาะกับใคร"
          items={content.audience}
          placeholder="เช่น คนที่อยากเริ่มงานนายหน้าปล่อยเช่า"
          onChange={(items) => onChange((current) => ({ ...current, audience: items }))}
        />
        <TextListEditor
          title="ไม่เหมาะกับใคร"
          items={content.notFor}
          placeholder="เช่น คนที่ไม่ต้องการลงมือฝึกทำจริง"
          onChange={(items) => onChange((current) => ({ ...current, notFor: items }))}
        />
      </div>
      <section className="next-admin-page-section">
        <header>
          <h3>คำถามที่พบบ่อย</h3>
          <button
            type="button"
            disabled={content.faq.length >= 24}
            onClick={() =>
              onChange((current) => ({
                ...current,
                faq: [...current.faq, { id: crypto.randomUUID(), question: '', answer: '' }],
              }))
            }
          >
            ＋ เพิ่มคำถาม
          </button>
        </header>
        {content.faq.length === 0 && <p className="next-admin-page-empty">ยังไม่มีคำถาม</p>}
        <div className="next-admin-page-faq-list">
          {content.faq.map((item, index) => (
            <div className="next-admin-page-faq-item" key={item.id}>
              <div className="next-admin-page-item-head">
                <strong>คำถาม {index + 1}</strong>
                <button
                  className="next-admin-danger-text"
                  type="button"
                  aria-label={`ลบคำถามข้อที่ ${index + 1}`}
                  onClick={() =>
                    onChange((current) => ({
                      ...current,
                      faq: current.faq.filter((entry) => entry.id !== item.id),
                    }))
                  }
                >
                  ลบ
                </button>
              </div>
              <label>
                คำถาม
                <input
                  value={item.question}
                  placeholder="นักเรียนมักสงสัยเรื่องอะไร"
                  onChange={(event) =>
                    onChange((current) => ({
                      ...current,
                      faq: current.faq.map((entry) =>
                        entry.id === item.id ? { ...entry, question: event.target.value } : entry,
                      ),
                    }))
                  }
                />
              </label>
              <label>
                คำตอบ
                <textarea
                  rows={3}
                  value={item.answer}
                  placeholder="ตอบด้วยข้อมูลที่ตรวจสอบแล้ว"
                  onChange={(event) =>
                    onChange((current) => ({
                      ...current,
                      faq: current.faq.map((entry) =>
                        entry.id === item.id ? { ...entry, answer: event.target.value } : entry,
                      ),
                    }))
                  }
                />
              </label>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
