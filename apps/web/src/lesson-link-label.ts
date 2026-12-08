import type { LessonContentBlock } from '@lms/contracts';

export function lessonLinkLabel(
  block: Extract<LessonContentBlock, { type: 'link' }>,
  before: string,
  lessonTitle: string,
): string {
  const authored = block.text.trim();
  // Keep meaningful Owner-authored labels. Only URL-only text needs a human label.
  if (authored && !/^(?:https?:\/\/|www\.)/i.test(authored) && authored !== block.url)
    return authored;
  let url: URL;
  try {
    url = new URL(block.url);
  } catch {
    return 'เปิดลิงก์ประกอบบทเรียน';
  }
  const host = url.hostname.replace(/^www\./, '');
  if (host === 'line.me' || host === 'lin.ee') return 'เพิ่มเพื่อน LINE เพื่อรับ Support';
  if (host === 'livinginsider.com') return 'เปิดเว็บไซต์ Living Insider';
  if (host === 'propertyhub.in.th') return 'เปิดเว็บไซต์ PropertyHub';
  if (host === 'docs.google.com') {
    if (url.pathname.startsWith('/spreadsheets/')) {
      if (/Listing Generator|Linsting Generator/i.test(before))
        return 'กดเพื่อโหลด Listing Generator';
      if (/database/i.test(lessonTitle)) return 'กดเพื่อโหลด Database';
      if (/CRM|Customer Relation Management/i.test(before + lessonTitle)) return 'กดเพื่อโหลด CRM';
      if (/ภาษี/.test(lessonTitle)) return 'กดเพื่อโหลดเครื่องมือคำนวณภาษี';
    }
    const lastLine = before
      .trim()
      .split(/\r?\n/)
      .at(-1)
      ?.trim()
      .replace(/[:：]\s*$/, '');
    if (lastLine && lastLine.length <= 70 && !/https?:\/\//.test(lastLine))
      return `กดเพื่อโหลด${lastLine}`;
    return url.pathname.startsWith('/spreadsheets/')
      ? 'กดเพื่อเปิด Sheet ประกอบบทเรียน'
      : 'กดเพื่อเปิดเอกสารประกอบบทเรียน';
  }
  if (/\.(?:pdf|docx?|xlsx?|pptx?|zip)(?:$)/i.test(url.pathname))
    return 'กดเพื่อโหลดไฟล์ประกอบบทเรียน';
  return `เปิดเว็บไซต์ ${host}`;
}
