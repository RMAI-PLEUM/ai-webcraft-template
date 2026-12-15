#!/usr/bin/env node
/**
 * Puts one ready-made class from a folder outside this project into the shop: sections, lessons
 * (clip on top, article and picture below), workshops with their download buttons, the free lesson
 * and the price. Pictures, clips and files go to the shop's storage, never into git.
 *
 *   node scripts/import-class.mjs <folder> <slug> --local
 *   node scripts/import-class.mjs <folder> <slug> --staging <test site address>
 *   node scripts/import-class.mjs <folder> <slug> --production <real shop address>
 *
 * <folder> holds `01 ข้อมูลคลาส/ข้อมูลทั้งคลาส.json`; every file it names is relative to <folder>.
 * Running it again updates the same class. The template's sample courses are only hidden from the
 * shop (set to unlisted), never deleted. A remote site is changed only when the address typed after
 * the flag is the one in wrangler.jsonc; the real shop must be online and have its owner account
 * (`pnpm production:setup`). Ask the owner before filling the real shop: customers see it at once.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  courses as sampleCourses,
  mediaRows,
  plainText,
  q,
  sampleUuid,
  uploads,
} from './sample-data/samples.mjs';
import { PRODUCTION, STAGING, isPlaceholder } from './staging/lib.mjs';
import { inspect } from './staging/setup.mjs';
import * as project from './staging/wrangler.mjs';

const TYPES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.csv': 'text/csv',
};

/** Width and height of a JPEG, from its frame header. */
function jpegSize(bytes) {
  let at = 2;
  while (at < bytes.length) {
    const marker = bytes[at + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  throw new Error('Not a JPEG with a frame header');
}

/** Length and picture size of an MP4, from its movie and video track headers (version 0). */
function mp4Info(bytes) {
  const movie = bytes.indexOf('mvhd');
  let width = 0;
  let height = 0;
  for (let at = bytes.indexOf('tkhd'); at > 0; at = bytes.indexOf('tkhd', at + 4)) {
    width ||= bytes.readUInt32BE(at + 80) / 65536;
    height ||= bytes.readUInt32BE(at + 84) / 65536;
  }
  if (movie < 0 || bytes[movie + 4] !== 0 || !width || !height || bytes.indexOf('avc1') < 0)
    throw new Error('Not an H.264 MP4 this script can read');
  return {
    seconds: bytes.readUInt32BE(movie + 20) / bytes.readUInt32BE(movie + 16),
    width,
    height,
  };
}

/** Whole minutes from "45 นาที" or "2 ชั่วโมง"; anything else is left to the shop's estimate. */
function minutes(time) {
  const [, amount, unit] = /^(\d+) (นาที|ชั่วโมง)$/.exec(time) ?? [];
  return amount ? Number(amount) * (unit === 'ชั่วโมง' ? 60 : 1) : null;
}

const articleBlocks = (lesson, imageId) => [
  { type: 'paragraph', text: lesson.paragraphs[0] },
  { type: 'image', alt: lesson.imageCaption, mediaId: imageId },
  { type: 'paragraph', text: lesson.imageCaption },
  ...lesson.paragraphs.slice(1).map((text) => ({ type: 'paragraph', text })),
  { type: 'heading', level: 2, text: 'ลองทำ' },
  { type: 'list', style: 'ordered', items: lesson.steps },
  { type: 'paragraph', text: `จำสั้น ๆ: ${lesson.remember}` },
];

const workshopBlocks = (workshop, chapter, imageId, fileUrls) => [
  { type: 'image', alt: `ใบงานของบท ${chapter.chapter}`, mediaId: imageId },
  { type: 'paragraph', text: `ใช้เวลา ${workshop.time}` },
  { type: 'paragraph', text: `ทำเสร็จแล้วได้: ${workshop.goal}` },
  { type: 'heading', level: 2, text: 'ขั้นตอน' },
  { type: 'list', style: 'ordered', items: workshop.steps },
  { type: 'heading', level: 2, text: 'เช็กตัวเอง' },
  { type: 'list', style: 'unordered', items: workshop.check },
  { type: 'heading', level: 2, text: 'ไฟล์ให้ดาวน์โหลด' },
  ...workshop.downloads.map(({ button }, index) => ({
    type: 'link',
    text: button,
    url: fileUrls[index],
  })),
];

export function buildClass({ folder, slug, owner, siteUrl, deliveryBucket, filesBucket }) {
  const data = JSON.parse(readFileSync(join(folder, '01 ข้อมูลคลาส/ข้อมูลทั้งคลาส.json'), 'utf8'));
  const { course } = data;
  const at = new Date().toISOString();
  const id = `class-${slug}`;
  const revision = `${id}-rev1`;
  const publication = `${id}-pub1`;
  const out = { sql: [], objects: [] };
  const { sql } = out;
  const count = { lessons: 0, workshops: 0, clips: 0, files: 0, free: 0 };

  /** Add one file of the class and return its media id. Storage names stay plain ASCII. */
  const media = (name, type, path, label, extra = {}) => {
    const mediaId = sampleUuid(`${id}-${name}`);
    const extension = extname(path).toLowerCase();
    if (!TYPES[extension]) throw new Error(`ไฟล์ชนิดนี้ยังไม่รองรับ: ${path}`);
    const isFile = type === 'FILE';
    mediaRows(out, owner, at, {
      id: mediaId,
      type,
      name: label,
      filename: path.split('/').at(-1),
      file: join(folder, path),
      purpose: isFile ? 'PROTECTED_FILE' : 'DELIVERY',
      bucket: isFile ? filesBucket : deliveryBucket,
      key: `classes/${slug}/${name}${extension}`,
      contentType: TYPES[extension],
      ...extra,
    });
    return mediaId;
  };
  const picture = (name, path, label) =>
    media(
      name,
      'IMAGE',
      path,
      label,
      /\.jpe?g$/i.test(path) ? jpegSize(readFileSync(join(folder, path))) : {},
    );

  const cover = picture('cover', course.cover, `ปก ${course.title}`);
  const description = course.description.join('\n\n');
  sql.push(
    `INSERT OR IGNORE INTO course (id,slug,title,subtitle,description,thumbnail_media_id,status,visibility,sort_order,created_at,updated_at) VALUES (${q(id)},${q(slug)},${q(course.title)},${q(course.short)},${q(description)},${q(cover)},'PUBLISHED','LISTED',0,${q(at)},${q(at)});`,
    `INSERT OR IGNORE INTO course_revision (id,course_id,revision_number,structure_json,reason,created_by_user_id,published_at) VALUES (${q(revision)},${q(id)},1,'[]','Class import',${q(owner)},${q(at)});`,
    `INSERT OR REPLACE INTO course_editor_page (course_id,content_json) VALUES (${q(id)},${q(JSON.stringify(coursePage(data)))});`,
    `INSERT OR IGNORE INTO course_publication (id,course_id,course_revision_id,publication_number,slug,title,subtitle,description,thumbnail_media_id,visibility,reason,published_by_user_id,published_at) VALUES (${q(publication)},${q(id)},${q(revision)},1,${q(slug)},${q(course.title)},${q(course.short)},${q(description)},${q(cover)},'LISTED','Class import',${q(owner)},${q(at)});`,
    ...['course', 'course_publication'].map(
      (table) =>
        `UPDATE ${table} SET title = ${q(course.title)}, subtitle = ${q(course.short)}, description = ${q(description)} WHERE id = ${q(table === 'course' ? id : publication)};`,
    ),
    `UPDATE course_editor_published_page SET content_json = ${q(JSON.stringify(coursePage(data)))} WHERE publication_id = ${q(publication)};`,
  );

  const free = [];
  for (const chapter of data.chapters) {
    const module = `${id}-m${chapter.chapter}`;
    const order = chapter.chapter - 1;
    sql.push(
      `INSERT OR IGNORE INTO course_module (id,course_id,title,description,sort_order,status,created_at,updated_at) VALUES (${q(module)},${q(id)},${q(chapter.title)},${q(chapter.intro)},${order},'PUBLISHED',${q(at)},${q(at)});`,
      ...[
        ['course_module', module],
        ['course_publication_module', `${module}-p`],
      ].map(
        ([table, rowId]) =>
          `UPDATE ${table} SET title = ${q(chapter.title)}, description = ${q(chapter.intro)} WHERE id = ${q(rowId)};`,
      ),
      `INSERT OR IGNORE INTO course_publication_module (id,publication_id,source_module_id,title,description,sort_order) VALUES (${q(`${module}-p`)},${q(publication)},${q(module)},${q(chapter.title)},${q(chapter.intro)},${order});`,
    );
    for (const item of chapter.lessons) {
      const workshop = item.kind === 'workshop';
      const key = workshop ? `${chapter.chapter}-workshop` : item.id;
      const lesson = `${id}-l${key}`;
      const title = workshop ? `เวิร์กช็อป: ${item.title}` : item.title;
      const summary = workshop ? item.goal : item.teaches.join(' · ');
      const imageId = picture(`lessons/${key}`, item.image, `ภาพประกอบ ${title}`);
      let videoId = null;
      let blocks;
      if (workshop) {
        count.workshops += 1;
        const urls = item.downloads.map(({ button, file }, index) => {
          count.files += 1;
          const fileId = media(`files/${key}-${index + 1}`, 'FILE', file, button);
          const label = file.split('/').at(-1);
          sql.push(
            `INSERT OR IGNORE INTO course_media_resource (id,course_id,media_id,display_name,status,created_by_user_id,created_at,updated_at) VALUES (${q(`${fileId}-r`)},${q(id)},${q(fileId)},${q(label)},'ACTIVE',${q(owner)},${q(at)},${q(at)});`,
          );
          return `${siteUrl}/api/learning/courses/${slug}/resources/${fileId}/download`;
        });
        blocks = workshopBlocks(item, chapter, imageId, urls);
      } else {
        count.lessons += 1;
        count.clips += 1;
        videoId = media(
          `clips/${key}`,
          'VIDEO',
          item.video,
          `คลิป ${title}`,
          mp4Info(readFileSync(join(folder, item.video))),
        );
        blocks = articleBlocks(item, imageId);
      }
      if (item.freePreview) free.push(lesson);
      const content = q(JSON.stringify(blocks));
      const plain = q(plainText(blocks));
      const video = videoId ? q(videoId) : 'NULL';
      const estimated = (workshop && minutes(item.time)) || 'NULL';
      const values = `title = ${q(title)}, summary = ${q(summary)}, sort_order = ${item.order}, content_json = ${content}, content_plain_text = ${plain}, video_media_id = ${video}, estimated_minutes = ${estimated}`;
      sql.push(
        `INSERT OR IGNORE INTO lesson (id,course_id,module_id,slug,title,summary,sort_order,required_for_completion,status,published_at,created_at,updated_at) VALUES (${q(lesson)},${q(id)},${q(module)},${q(`lesson-${key}`)},${q(title)},${q(summary)},${item.order},1,'PUBLISHED',${q(at)},${q(at)},${q(at)});`,
        `INSERT OR IGNORE INTO course_revision_required_lesson (course_revision_id,lesson_id) VALUES (${q(revision)},${q(lesson)});`,
        `INSERT OR IGNORE INTO course_publication_lesson (id,publication_id,publication_module_id,source_lesson_id,slug,title,summary,content_json,content_plain_text,sort_order,required_for_completion,published_at) VALUES (${q(`${lesson}-p`)},${q(publication)},${q(`${module}-p`)},${q(lesson)},${q(`lesson-${key}`)},${q(title)},${q(summary)},'[]','',${item.order},1,${q(at)});`,
        `UPDATE lesson SET ${values} WHERE id = ${q(lesson)};`,
        `UPDATE course_publication_lesson SET ${values} WHERE id = ${q(`${lesson}-p`)};`,
      );
    }
  }
  count.free = free.length;
  for (const lesson of free)
    sql.push(
      `INSERT OR IGNORE INTO lesson_free_preview (course_id,lesson_id,created_by_user_id,created_at) VALUES (${q(id)},${q(lesson)},${q(owner)},${q(at)});`,
    );
  const samples = sampleCourses.map((sample) => q(sample.id)).join(',');
  sql.push(
    `DELETE FROM lesson_free_preview WHERE course_id = ${q(id)} AND lesson_id NOT IN (${free.map(q).join(',')});`,
    `UPDATE course SET published_publication_id = ${q(publication)}, published_at = ${q(at)}, thumbnail_media_id = ${q(cover)} WHERE id = ${q(id)};`,
    `INSERT OR IGNORE INTO course_storefront (course_id,price,coming_soon,updated_at) VALUES (${q(id)},${course.priceTHB},0,${q(at)});`,
    `UPDATE course_storefront SET price = ${course.priceTHB}, updated_at = ${q(at)} WHERE course_id = ${q(id)};`,
    `UPDATE course_publication SET visibility = 'UNLISTED' WHERE course_id IN (${samples});`,
    `UPDATE course SET visibility = 'UNLISTED' WHERE id IN (${samples});`,
  );
  return { sql: `${sql.join('\n')}\n`, objects: out.objects, count };
}

/**
 * The class page. With `outcomeChapters` (the chapter that teaches each outcome, optional) every
 * "ได้อะไรบ้าง" card also gets that chapter's introduction, in the folder's own words.
 */
function coursePage({ course, chapters }) {
  return {
    benefits: course.outcomes.map((title, index) => {
      const chapter = chapters.find((item) => item.chapter === course.outcomeChapters?.[index]);
      return {
        id: `outcome-${index + 1}`,
        title,
        description: chapter
          ? `บท ${chapter.chapter} ${chapter.title}: ${chapter.intro}`
          : 'ดูหัวข้อในเนื้อหาคอร์สด้านล่าง',
      };
    }),
    audience: course.audience ?? [],
    notFor: course.notFor ?? [],
    faq: (course.faq ?? []).map(({ q: question, a: answer }, index) => ({
      id: `faq-${index + 1}`,
      question,
      answer,
    })),
  };
}

const LOCAL = {
  database: 'course-shop-local',
  env: 'local',
  flag: '--local',
  siteUrl: 'http://localhost:5173',
  deliveryBucket: 'course-shop-local-media-delivery',
  filesBucket: 'course-shop-local-media-files',
};

/** The site to fill: online, and the address typed after the flag is the one in wrangler.jsonc. */
export function confirmedSite({ config, workerExists }, address, place) {
  const siteUrl = isPlaceholder(config.PUBLIC_APP_URL)
    ? ''
    : config.PUBLIC_APP_URL.replace(/\/$/, '');
  const name = place.env === 'production' ? 'The real shop' : 'The test site';
  if (!siteUrl || !workerExists)
    throw new Error(`${name} is not online yet (${place.setup}); nothing was changed.`);
  if (siteUrl !== (address ?? '').replace(/\/$/, ''))
    throw new Error(`${name} is ${siteUrl}; nothing was changed.`);
  return siteUrl;
}

async function remoteTarget(address, place) {
  const context = await inspect(
    { fetch: globalThis.fetch, log: console.log, project, options: {} },
    place,
  );
  const siteUrl = confirmedSite(context, address, place);
  const { config, run } = context;
  return {
    run,
    database: config.database_name,
    env: place.env,
    flag: '--remote',
    siteUrl,
    deliveryBucket: config.MEDIA_DELIVERY_BUCKET,
    filesBucket: config.MEDIA_FILES_BUCKET,
  };
}

async function main([folder, slug, where, address]) {
  const places = { '--staging': STAGING, '--production': PRODUCTION };
  if (!folder || !/^[a-z0-9-]+$/.test(slug ?? '') || !(where === '--local' || places[where]))
    throw new Error(
      'Usage: import-class.mjs <folder> <slug> --local | --staging <address> | --production <address>',
    );
  const target =
    where === '--local'
      ? { ...LOCAL, run: project.wrangler }
      : await remoteTarget(address, places[where]);
  const work = mkdtempSync(join(tmpdir(), 'course-shop-class-'));
  const run = async (args) => {
    const result = await target.run([...args, target.flag, '--env', target.env]);
    if (!result.ok) throw new Error(`${args.slice(0, 3).join(' ')}\n${project.tail(result)}`);
    return result.stdout;
  };
  const d1 = (...rest) => run(['d1', 'execute', target.database, '--yes', '--json', ...rest]);
  try {
    const found = await d1('--command', `SELECT id FROM "user" WHERE role = 'super_admin' LIMIT 1`);
    const owner = JSON.parse(found)[0]?.results[0]?.id;
    if (!owner) throw new Error('The shop has no owner account yet.');
    const { sql, objects, count } = buildClass({ folder, slug, owner, ...target });
    for (const { bucket, contentType, files } of uploads(objects)) {
      const list = join(work, 'files.json');
      writeFileSync(list, JSON.stringify(files), 'utf8');
      await run(['r2', 'bulk', 'put', bucket, '--filename', list, '--content-type', contentType]);
      console.log(`✓ ${files.length} ${contentType}`);
    }
    const batch = join(work, 'class.sql');
    writeFileSync(batch, sql, 'utf8');
    await d1('--file', batch);
    console.log(`✓ ${target.siteUrl}/courses/${slug}`, count);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
