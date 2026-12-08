import type { LessonContentBlock, MediaLibraryItem } from '@lms/contracts';

export function replaceContentBlock(
  content: LessonContentBlock[],
  index: number,
  block: LessonContentBlock,
): LessonContentBlock[] {
  return content.map((current, position) => (position === index ? block : current));
}

export function LessonContentEditor({
  content,
  onChange,
  images = [],
}: {
  content: LessonContentBlock[];
  onChange: (content: LessonContentBlock[]) => void;
  images?: MediaLibraryItem[];
}) {
  function move(index: number, offset: number) {
    const target = index + offset;
    if (target < 0 || target >= content.length) return;
    const next = [...content];
    [next[index], next[target]] = [next[target]!, next[index]!];
    onChange(next);
  }
  return (
    <fieldset className="lesson-content-editor full-field">
      <legend>เนื้อหาบทเรียน</legend>
      <p>แก้ทีละบล็อกโดยไม่เปลี่ยนหัวข้อ รายการ หรือลิงก์อื่น</p>
      {content.map((block, index) => (
        <section className="content-editor-block" key={index}>
          <div className="content-block-toolbar">
            <strong>
              บล็อก {index + 1} ·{' '}
              {block.type === 'image'
                ? 'รูปภาพ'
                : block.type === 'heading'
                  ? 'หัวข้อ'
                  : block.type === 'list'
                    ? 'รายการ'
                    : block.type === 'link'
                      ? 'ลิงก์'
                      : 'ข้อความ'}
            </strong>
            <div className="compact-actions">
              <button
                type="button"
                aria-label={`เลื่อนบล็อก ${index + 1} ขึ้น`}
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                aria-label={`เลื่อนบล็อก ${index + 1} ลง`}
                disabled={index === content.length - 1}
                onClick={() => move(index, 1)}
              >
                ↓
              </button>
              <button
                type="button"
                onClick={() => onChange(content.filter((_, position) => position !== index))}
              >
                เอาบล็อกออก
              </button>
            </div>
          </div>
          {block.type === 'image' ? (
            <>
              <label>
                รูปภาพจาก Media Library
                <select
                  value={block.mediaId}
                  onChange={(event) =>
                    onChange(
                      replaceContentBlock(content, index, {
                        ...block,
                        mediaId: event.target.value,
                      }),
                    )
                  }
                >
                  <option value="">เลือกรูปภาพที่เปิดใช้แล้ว</option>
                  {images
                    .filter((image) => image.mediaType === 'IMAGE' && image.status === 'ACTIVE')
                    .map((image) => (
                      <option key={image.id} value={image.id}>
                        {image.displayName}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                คำอธิบายรูปภาพ
                <input
                  value={block.alt}
                  onChange={(event) =>
                    onChange(
                      replaceContentBlock(content, index, { ...block, alt: event.target.value }),
                    )
                  }
                />
              </label>
            </>
          ) : block.type === 'list' ? (
            <>
              <label>
                รูปแบบรายการ
                <select
                  value={block.style}
                  onChange={(event) =>
                    onChange(
                      replaceContentBlock(content, index, {
                        ...block,
                        style: event.target.value as 'ordered' | 'unordered',
                      }),
                    )
                  }
                >
                  <option value="unordered">รายการหัวข้อ</option>
                  <option value="ordered">รายการเลขลำดับ</option>
                </select>
              </label>
              <label>
                ข้อความรายการ (หนึ่งรายการต่อบรรทัด)
                <textarea
                  rows={4}
                  value={block.items.join('\n')}
                  onChange={(event) =>
                    onChange(
                      replaceContentBlock(content, index, {
                        ...block,
                        items: event.target.value.split('\n'),
                      }),
                    )
                  }
                />
              </label>
            </>
          ) : (
            <>
              {block.type === 'heading' && (
                <label>
                  ระดับหัวข้อ
                  <select
                    value={block.level}
                    onChange={(event) =>
                      onChange(
                        replaceContentBlock(content, index, {
                          ...block,
                          level: Number(event.target.value) as 2 | 3,
                        }),
                      )
                    }
                  >
                    <option value="2">หัวข้อหลัก</option>
                    <option value="3">หัวข้อย่อย</option>
                  </select>
                </label>
              )}
              <label>
                {block.type === 'link' ? 'ข้อความลิงก์' : 'ข้อความ'}
                <textarea
                  rows={block.type === 'paragraph' ? 4 : 2}
                  value={block.text}
                  onChange={(event) =>
                    onChange(
                      replaceContentBlock(content, index, { ...block, text: event.target.value }),
                    )
                  }
                />
              </label>
              {block.type === 'link' && (
                <label>
                  ที่อยู่ลิงก์
                  <input
                    type="url"
                    value={block.url}
                    onChange={(event) =>
                      onChange(
                        replaceContentBlock(content, index, { ...block, url: event.target.value }),
                      )
                    }
                  />
                </label>
              )}
            </>
          )}
        </section>
      ))}
      <div className="content-block-add">
        <button
          type="button"
          className="secondary-button"
          onClick={() => onChange([...content, { type: 'image', alt: '', mediaId: '' }])}
        >
          + รูปภาพ
        </button>
        <button
          type="button"
          className="secondary-button"
          onClick={() => onChange([...content, { type: 'paragraph', text: '' }])}
        >
          + ข้อความ
        </button>
        <button
          type="button"
          className="secondary-button"
          onClick={() => onChange([...content, { type: 'heading', level: 2, text: '' }])}
        >
          + หัวข้อ
        </button>
        <button
          type="button"
          className="secondary-button"
          onClick={() => onChange([...content, { type: 'list', style: 'unordered', items: [''] }])}
        >
          + รายการ
        </button>
        <button
          type="button"
          className="secondary-button"
          onClick={() => onChange([...content, { type: 'link', text: '', url: '' }])}
        >
          + ลิงก์
        </button>
      </div>
      <small>ยังเป็นฉบับร่างจนกด Save draft และตรวจสอบก่อนเผยแพร่ ไม่รองรับ HTML ดิบ</small>
    </fieldset>
  );
}
