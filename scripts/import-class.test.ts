import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// @ts-expect-error plain JavaScript module
import { buildClass, confirmedSite } from './import-class.mjs';
import { PRODUCTION, STAGING } from './staging/lib.mjs';

const migrations = new URL('../packages/db/migrations/', import.meta.url);
let folder: string;
let db: DatabaseSync;

/** Just enough of a JPEG and an MP4 for the script to read their sizes. */
function jpeg(width: number, height: number) {
  const bytes = Buffer.alloc(24);
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8]);
  bytes.writeUInt16BE(height, 7);
  bytes.writeUInt16BE(width, 9);
  return bytes;
}
function mp4(seconds: number) {
  const bytes = Buffer.alloc(200);
  bytes.write('mvhd', 4);
  bytes.writeUInt32BE(1000, 20);
  bytes.writeUInt32BE(seconds * 1000, 24);
  bytes.write('tkhd', 40);
  bytes.writeUInt32BE(1280 * 65536, 120);
  bytes.writeUInt32BE(720 * 65536, 124);
  bytes.write('avc1', 180);
  return bytes;
}

function writeClass(title: string) {
  const files: Record<string, string | Buffer> = {
    'cover.jpg': jpeg(1280, 853),
    'lesson.jpg': jpeg(800, 600),
    'clip.mp4': mp4(42),
    'sheet.pdf': '%PDF-1.4',
    '01 ข้อมูลคลาส/ข้อมูลทั้งคลาส.json': JSON.stringify({
      course: {
        title,
        short: "It's short",
        description: ['หนึ่ง', 'สอง'],
        priceTHB: 1290,
        outcomes: ['ทำได้'],
        outcomeChapters: [1],
        cover: 'cover.jpg',
      },
      chapters: [
        {
          chapter: 1,
          title: 'บทแรก',
          intro: 'เริ่มจากตรงนี้',
          lessons: [
            {
              order: 0,
              kind: 'lesson',
              id: '1-1',
              title: 'ตอนแรก',
              teaches: ['หัวข้อ'],
              freePreview: true,
              video: 'clip.mp4',
              image: 'lesson.jpg',
              imageCaption: 'ภาพ',
              paragraphs: ['ย่อหน้าแรก', 'ย่อหน้าสอง'],
              steps: ['ลอง'],
              remember: 'จำ',
            },
            {
              order: 1,
              kind: 'workshop',
              title: 'ลงมือ',
              goal: 'ได้งาน',
              time: '2 ชั่วโมง',
              image: 'lesson.jpg',
              steps: ['ทำ'],
              check: ['ครบ'],
              downloads: [{ button: 'โหลดใบงาน', file: 'sheet.pdf' }],
            },
          ],
        },
      ],
    }),
  };
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), content);
  }
}

const build = () =>
  buildClass({
    folder,
    slug: 'my-class',
    owner: 'owner',
    siteUrl: 'https://shop.example',
    deliveryBucket: 'delivery',
    filesBucket: 'files',
  });
const one = (sql: string) => db.prepare(sql).get() as Record<string, unknown>;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'import-class-test-'));
  db = new DatabaseSync(':memory:');
  for (const name of readdirSync(migrations).sort())
    if (name.endsWith('.sql')) db.exec(readFileSync(new URL(name, migrations), 'utf8'));
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt,role)
    VALUES ('owner','Owner','owner@example.com',1,'2026-01-01','2026-01-01','super_admin')`);
});
afterEach(() => {
  db.close();
  rmSync(folder, { recursive: true, force: true });
});

describe('importing a ready-made class', () => {
  it('adds the published class with its clip, files, free lesson and price', () => {
    writeClass('คลาสแรก');
    const { sql, objects, count } = build();
    db.exec(sql);
    expect(count).toEqual({ lessons: 1, workshops: 1, clips: 1, files: 1, free: 1 });
    expect(objects.map(({ bucket }: { bucket: string }) => bucket)).toContain('files');
    expect(one('SELECT title, subtitle, status FROM course')).toMatchObject({
      title: 'คลาสแรก',
      subtitle: "It's short",
      status: 'PUBLISHED',
    });
    expect(one('SELECT price FROM course_storefront')).toEqual({ price: 1290 });
    expect(one(`SELECT estimated_minutes m FROM lesson WHERE sort_order = 1`)).toEqual({ m: 120 });
    expect(
      one('SELECT duration_seconds s FROM media_version WHERE video_codec IS NOT NULL'),
    ).toEqual({ s: 42 });
    const page = JSON.parse(String(one('SELECT content_json c FROM course_editor_page').c));
    expect(page.benefits[0].description).toBe('บท 1 บทแรก: เริ่มจากตรงนี้');
    const resource = String(
      one(`SELECT content_json c FROM course_publication_lesson WHERE sort_order = 1`).c,
    );
    expect(resource).toMatch(
      /https:\/\/shop\.example\/api\/learning\/courses\/my-class\/resources\/[0-9a-f-]+\/download/,
    );
  });

  it('updates the same class when run again', () => {
    writeClass('คลาสแรก');
    db.exec(build().sql);
    writeClass('ชื่อใหม่');
    db.exec(build().sql);
    expect(one('SELECT count(*) n, max(title) title FROM course')).toEqual({
      n: 1,
      title: 'ชื่อใหม่',
    });
    expect(one('SELECT count(*) n FROM lesson')).toEqual({ n: 2 });
    expect(one('SELECT title FROM course_publication')).toEqual({ title: 'ชื่อใหม่' });
  });

  it('says which file it cannot use', () => {
    writeClass('คลาสแรก');
    const path = join(folder, '01 ข้อมูลคลาส/ข้อมูลทั้งคลาส.json');
    writeFileSync(path, readFileSync(path, 'utf8').replace('sheet.pdf', 'sheet.docx'));
    expect(() => build()).toThrow('sheet.docx');
  });
});

describe('which shop gets the class', () => {
  const site = (url: string, workerExists = true) => ({
    config: { PUBLIC_APP_URL: url },
    workerExists,
  });

  it('fills the real shop only at the address in wrangler.jsonc', () => {
    expect(
      confirmedSite(site('https://shop.example.com'), 'https://shop.example.com/', PRODUCTION),
    ).toBe('https://shop.example.com');
    expect(() =>
      confirmedSite(site('https://shop.example.com'), 'https://demo.example.com', PRODUCTION),
    ).toThrow('The real shop is https://shop.example.com; nothing was changed.');
    expect(() => confirmedSite(site('https://shop.example.com'), undefined, PRODUCTION)).toThrow(
      'nothing was changed',
    );
  });

  it('refuses a real shop or test site that is not online yet', () => {
    expect(() =>
      confirmedSite(site('https://REPLACE_WITH_DOMAIN'), 'https://REPLACE_WITH_DOMAIN', PRODUCTION),
    ).toThrow('The real shop is not online yet (pnpm production:setup)');
    expect(() =>
      confirmedSite(site('https://demo.example.com', false), 'https://demo.example.com', STAGING),
    ).toThrow('The test site is not online yet (pnpm staging:setup)');
  });
});
