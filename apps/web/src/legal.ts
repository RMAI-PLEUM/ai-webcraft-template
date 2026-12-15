import { shop, type ShopConfig } from '@lms/shop';

export type LegalDocumentKind = 'privacy' | 'terms';
export type LegalSection = {
  id: string;
  title: string;
  paragraphs: string[];
  items?: string[];
};
export type LegalDocument = {
  title: string;
  english: string;
  intro: string;
  sections: LegalSection[];
};

/** Shown above every legal page until the shop owner replaces the sample text. */
export const legalSampleNotice =
  'ข้อความในหน้านี้เป็นตัวอย่างทั่วไปจากเทมเพลต เจ้าของร้านต้องตรวจทานและแก้ไขให้ตรงกับธุรกิจของตนเอง และควรปรึกษาผู้เชี่ยวชาญด้านกฎหมายก่อนใช้งานจริง';

/** The sample notice stays until the owner sets `legal.reviewed` to true in shop.config.json. */
export function legalSampleNoticeShown(config: Pick<ShopConfig, 'legal'> = shop): boolean {
  return config.legal.reviewed !== true;
}

export function legalPublicKind(path: string): LegalDocumentKind | null {
  if (path === '/privacy') return 'privacy';
  if (path === '/terms') return 'terms';
  return null;
}

/** Formats the configured "last updated" date (YYYY-MM-DD) in the shop locale. */
export function legalEffectiveDate(config: Pick<ShopConfig, 'legal' | 'locale'> = shop): string {
  const date = new Date(`${config.legal.lastUpdated}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return config.legal.lastUpdated;
  return new Intl.DateTimeFormat(config.locale, {
    dateStyle: 'long',
    timeZone: 'UTC',
  }).format(date);
}

export function buildLegalDocuments(
  config: Pick<ShopConfig, 'legal'> = shop,
): Record<LegalDocumentKind, LegalDocument> {
  const { businessName, address } = config.legal;
  const email = config.legal.contactEmail.trim();
  // Without an email the pages point to the channels the shop lists on its contact page.
  const contactEmail = email || 'ช่องทางในหน้าติดต่อเรา';
  const where = [email && `อีเมล ${email}`, address.trim() && `ที่อยู่ ${address.trim()}`]
    .filter(Boolean)
    .join(' หรือ');
  const contact = where
    ? `ติดต่อ ${businessName} ได้ที่${where}`
    : `ติดต่อ ${businessName} ได้ทางช่องทางในหน้าติดต่อเรา`;
  return {
    privacy: {
      title: 'นโยบายความเป็นส่วนตัว',
      english: 'Privacy Policy',
      intro: `นโยบายนี้อธิบายว่า ${businessName} เก็บ ใช้ และดูแลข้อมูลส่วนบุคคลของผู้เรียนอย่างไร`,
      sections: [
        {
          id: 'operator',
          title: 'ผู้ควบคุมข้อมูลและขอบเขต',
          paragraphs: [
            `นโยบายนี้ใช้กับเว็บไซต์ ระบบสมาชิก และคอร์สเรียนออนไลน์ของ ${businessName} ซึ่งเป็นผู้ควบคุมข้อมูลส่วนบุคคล`,
            contact,
          ],
        },
        {
          id: 'information',
          title: 'ข้อมูลที่เราเก็บ',
          paragraphs: ['เราเก็บเฉพาะข้อมูลที่จำเป็นต่อการให้บริการคอร์สเรียน'],
          items: [
            'ข้อมูลบัญชี เช่น อีเมล ชื่อที่แสดง และรูปโปรไฟล์ที่คุณเลือกใส่',
            'ข้อมูลการเข้าสู่ระบบ เช่น รหัสผ่านที่เข้ารหัสแบบแฮช และข้อมูล session',
            'ข้อมูลการเรียน เช่น คอร์สที่มีสิทธิ์ บทเรียนที่เปิด และความคืบหน้า',
            'ข้อมูลคำสั่งซื้อ เช่น หมายเลขอ้างอิงและสถานะการชำระเงิน โดยระบบไม่เก็บข้อมูลบัตรชำระเงิน',
            'ข้อมูลทางเทคนิค เช่น IP address และข้อมูลเบราว์เซอร์ เพื่อความปลอดภัยของบัญชี',
          ],
        },
        {
          id: 'purposes',
          title: 'วัตถุประสงค์การใช้ข้อมูล',
          paragraphs: [
            'เราใช้ข้อมูลเพื่อสร้างและดูแลบัญชี ยืนยันตัวตน ให้สิทธิ์เข้าเรียนตามคำสั่งซื้อ บันทึกความคืบหน้า ส่งอีเมลที่เกี่ยวกับบัญชีและคำสั่งซื้อ และตอบคำถามของคุณ',
            'เราไม่ขายข้อมูลส่วนบุคคลของคุณให้บุคคลอื่น',
          ],
        },
        {
          id: 'providers',
          title: 'ผู้ให้บริการภายนอก',
          paragraphs: [
            'เราอาจใช้ผู้ให้บริการภายนอกที่จำเป็น เช่น ผู้ให้บริการชำระเงิน ผู้ให้บริการส่งอีเมล และผู้ให้บริการโครงสร้างพื้นฐานของเว็บไซต์ ซึ่งจะได้รับข้อมูลเท่าที่จำเป็นต่อการให้บริการนั้น',
          ],
        },
        {
          id: 'retention',
          title: 'ระยะเวลาเก็บรักษาและความปลอดภัย',
          paragraphs: [
            'เราเก็บข้อมูลไว้ตราบเท่าที่บัญชียังใช้งานอยู่ หรือเท่าที่กฎหมายกำหนด และใช้มาตรการที่เหมาะสมเพื่อป้องกันการเข้าถึงข้อมูลโดยไม่ได้รับอนุญาต',
          ],
        },
        {
          id: 'rights',
          title: 'สิทธิของคุณ',
          paragraphs: [
            'คุณมีสิทธิขอเข้าถึง แก้ไข ลบ หรือขอสำเนาข้อมูลส่วนบุคคลของคุณ รวมถึงคัดค้านหรือถอนความยินยอมตามที่กฎหมายคุ้มครองข้อมูลส่วนบุคคลกำหนด',
            `ส่งคำขอได้ที่ ${contactEmail}`,
          ],
        },
        {
          id: 'changes',
          title: 'การเปลี่ยนแปลงนโยบาย',
          paragraphs: [
            'เราอาจปรับปรุงนโยบายนี้เป็นครั้งคราว และจะแสดงวันที่มีผลล่าสุดไว้ที่ด้านบนของหน้านี้',
          ],
        },
      ],
    },
    terms: {
      title: 'ข้อกำหนดการใช้งาน',
      english: 'Terms of Service',
      intro: `ข้อกำหนดนี้ใช้กับการซื้อและการเรียนคอร์สออนไลน์ของ ${businessName}`,
      sections: [
        {
          id: 'service',
          title: 'บริการของเรา',
          paragraphs: [
            `${businessName} ให้บริการคอร์สเรียนออนไลน์ผ่านเว็บไซต์นี้ การสมัครสมาชิกหรือซื้อคอร์สถือว่าคุณยอมรับข้อกำหนดนี้`,
          ],
        },
        {
          id: 'account',
          title: 'บัญชีผู้ใช้',
          paragraphs: [
            'คุณต้องให้ข้อมูลที่ถูกต้องและดูแลรหัสผ่านของตนเอง บัญชีหนึ่งบัญชีใช้สำหรับผู้เรียนหนึ่งคน ห้ามแบ่งปันบัญชีให้ผู้อื่น',
          ],
        },
        {
          id: 'purchase',
          title: 'การซื้อและการเข้าถึงคอร์ส',
          paragraphs: [
            'ราคาคอร์สแสดงบนหน้าคอร์สก่อนชำระเงิน หลังชำระเงินสำเร็จ ระบบจะส่งอีเมลเพื่อเปิดใช้งานบัญชีและเพิ่มคอร์สเข้าบัญชีของคุณ',
            'คอร์สเสียเงินและบทเรียนที่ถูกล็อกจะเข้าเรียนไม่ได้จนกว่าจะมีสิทธิ์จากคำสั่งซื้อที่ชำระเงินแล้ว',
          ],
        },
        {
          id: 'refund',
          title: 'การคืนเงิน',
          paragraphs: [
            `เงื่อนไขการคืนเงินเป็นไปตามที่ร้านประกาศไว้ หากมีปัญหาเกี่ยวกับคำสั่งซื้อ โปรดติดต่อ ${contactEmail}`,
          ],
        },
        {
          id: 'content',
          title: 'ลิขสิทธิ์เนื้อหา',
          paragraphs: [
            'เนื้อหาคอร์ส วิดีโอ และเอกสารประกอบเป็นลิขสิทธิ์ของร้านหรือผู้สอน ใช้เพื่อการเรียนส่วนตัวเท่านั้น ห้ามคัดลอก ดาวน์โหลดเพื่อเผยแพร่ หรือขายต่อ',
          ],
        },
        {
          id: 'conduct',
          title: 'การใช้งานที่ไม่อนุญาต',
          paragraphs: [
            'ห้ามใช้ระบบในทางที่ผิดกฎหมาย พยายามเข้าถึงข้อมูลของผู้อื่น หรือรบกวนการทำงานของระบบ ร้านอาจระงับบัญชีที่ฝ่าฝืนข้อกำหนดนี้',
          ],
        },
        {
          id: 'changes',
          title: 'การเปลี่ยนแปลงข้อกำหนดและการติดต่อ',
          paragraphs: [
            'เราอาจปรับปรุงข้อกำหนดนี้เป็นครั้งคราว การเปลี่ยนแปลงไม่กระทบสิทธิ์คอร์สที่คุณซื้อไว้แล้ว',
            contact,
          ],
        },
      ],
    },
  };
}

export const legalDocuments = buildLegalDocuments();
