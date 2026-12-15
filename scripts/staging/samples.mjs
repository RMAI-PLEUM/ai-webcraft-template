#!/usr/bin/env node
/**
 * `pnpm staging:samples`: the template's sample shop on the TEST site. `pnpm staging:setup` adds it
 * the first time, so a new owner sees a full shop instead of an empty page and then replaces it
 * with their own courses.
 *
 *   pnpm staging:samples                          say what is there (changes nothing)
 *   pnpm staging:samples add                      add the samples to a test site without courses
 *   pnpm staging:samples remove                   say what would be removed
 *   pnpm staging:samples remove --yes <address>   remove them
 *
 * Removing only takes what came from the template. A sample course the owner has changed is theirs
 * and stays. Test purchases do not keep a sample: the test site only takes Stripe test payments,
 * and a course bought there while trying the shop (chapter 8) must not stay next to the owner's
 * own courses. One that somebody was given by hand or invited to is only hidden, the same as the
 * delete button in the shop, until that access ends. The real shop never gets samples.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { buildSamples, courses, q, uploads } from '../sample-data/samples.mjs';
import { SetupError, cloudflareError } from './cloud.mjs';
import { STAGING, parseArguments } from './lib.mjs';
// Not `await import()`: setup.mjs imports this file too, and the two would wait for each other.
import { inspect } from './setup.mjs';
import * as project from './wrangler.mjs';

const list = (values) => values.map(q).join(',');
const COURSES = list(courses.map(({ id }) => id));

async function rows({ api, config }, sql) {
  const result = await api('POST', `/d1/database/${config.database_id}/query`, { sql });
  if (!result.ok) throw cloudflareError('อ่านฐานข้อมูลเว็บเดโม ', result);
  return result.payload.result?.[0]?.results ?? [];
}

/** Wrangler reads long SQL and upload lists from files, which are gone again afterwards. */
async function withFile(name, text, use) {
  const folder = mkdtempSync(join(tmpdir(), 'course-shop-sample-'));
  try {
    const file = join(folder, name);
    writeFileSync(file, text, 'utf8');
    return await use(file);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

async function execute({ config, run }, sql, tail) {
  const result = await withFile('samples.sql', sql, (file) =>
    run([
      'd1',
      'execute',
      config.database_name,
      '--remote',
      '--yes',
      '--env',
      STAGING.env,
      '--file',
      file,
    ]),
  );
  if (!result.ok)
    throw new SetupError(`เขียนฐานข้อมูลเว็บเดโมไม่สำเร็จ รันคำสั่งเดิมอีกครั้ง\n${tail(result)}`);
}

/** Put the sample shop on a test site that has no courses yet. Returns whether it was added. */
export async function addSamples(context, { log, project: { tail }, now = Date.now }) {
  const { config, run, address } = context;
  const [{ total } = { total: 0 }] = await rows(context, 'SELECT count(*) AS total FROM course');
  if (total) return false;
  const [owner] = await rows(context, `SELECT id FROM "user" WHERE role = 'super_admin' LIMIT 1`);
  if (!owner) throw new SetupError('ยังไม่มีบัญชีเจ้าของร้าน รัน pnpm staging:setup ก่อน');

  const { sql, objects, lessonIds } = buildSamples({
    // No sample members: the owner's list of learners only ever shows real accounts.
    ids: { teacher: owner.id },
    siteUrl: address,
    deliveryBucket: config.MEDIA_DELIVERY_BUCKET,
    filesBucket: config.MEDIA_FILES_BUCKET,
    now: now(),
    who: [],
  });
  log('· กำลังใส่ร้านตัวอย่าง (ประมาณ 1–3 นาที)');
  for (const { bucket, contentType, files } of uploads(objects)) {
    const result = await withFile('files.json', JSON.stringify(files), (file) =>
      run([
        'r2',
        'bulk',
        'put',
        bucket,
        '--remote',
        '--env',
        STAGING.env,
        '--filename',
        file,
        '--content-type',
        contentType,
      ]),
    );
    if (!result.ok)
      throw new SetupError(`อัปภาพตัวอย่างไม่สำเร็จ รันคำสั่งเดิมอีกครั้ง\n${tail(result)}`);
  }
  // One file, so an interrupted run never leaves half a shop: the next one starts over.
  await execute(context, sql, tail);
  const lessons = Object.values(lessonIds).flat().length;
  log(`✓ ใส่ร้านตัวอย่างแล้ว ${courses.length} คอร์ส ${lessons} บท`);
  return true;
}

/** The sample courses that are there: removed, hidden (somebody has them) or kept (changed). */
export async function readSamples(context) {
  const found = await rows(
    context,
    `SELECT c.id AS id, c.title AS title, c.status AS status,
      (c.updated_at <> c.created_at
        OR c.published_publication_id IS NOT c.id || '-pub1'
        OR EXISTS (SELECT 1 FROM course_module m WHERE m.course_id = c.id AND m.updated_at <> m.created_at)
        OR EXISTS (SELECT 1 FROM lesson l WHERE l.course_id = c.id AND l.updated_at <> l.created_at)
        OR EXISTS (SELECT 1 FROM course_editor_page p WHERE p.course_id = c.id)
        OR EXISTS (SELECT 1 FROM course_storefront s WHERE s.course_id = c.id AND s.updated_at <> c.created_at)
      ) AS changed,
      (EXISTS (SELECT 1 FROM entitlement e WHERE e.resource_type = 'COURSE' AND e.resource_id = c.id
          AND e.id NOT LIKE 'sample-%' AND e.source_type <> 'PURCHASE'
          AND e.status IN ('ACTIVE', 'SUSPENDED'))
        OR EXISTS (SELECT 1 FROM member_invitation v WHERE v.course_id = c.id)
      ) AS used
    FROM course c WHERE c.id IN (${COURSES}) ORDER BY c.sort_order`,
  );
  const deleted = ({ status }) => status === 'ARCHIVED';
  return {
    remove: found.filter((course) => !course.used && (deleted(course) || !course.changed)),
    hide: found.filter((course) => course.used && (deleted(course) || !course.changed)),
    keep: found.filter((course) => !deleted(course) && course.changed),
  };
}

/**
 * After a release: one line when sample courses that can go still sit next to the owner's own
 * published courses, so the branded shop does not keep the template's.
 */
export async function remindSamples(context, { log }) {
  const { remove } = await readSamples(context);
  if (!remove.length) return false;
  const [{ own = 0 } = {}] = await rows(
    context,
    `SELECT count(*) AS own FROM course WHERE id NOT IN (${COURSES}) AND status = 'PUBLISHED'`,
  );
  if (!own) return false;
  log(
    `· ยังมีคอร์สตัวอย่าง ${remove.length} คอร์สปนกับคอร์สของคุณ ลบด้วย pnpm staging:samples remove --yes ${context.address}`,
  );
  return true;
}

const removeCourses = (ids) => {
  const these = `(${list(ids)})`;
  const publications = `(SELECT id FROM course_publication WHERE course_id IN ${these})`;
  const revisions = `(SELECT id FROM course_revision WHERE course_id IN ${these})`;
  return [
    `UPDATE course SET published_publication_id = NULL, thumbnail_media_id = NULL WHERE id IN ${these};`,
    `DELETE FROM entitlement WHERE resource_type = 'COURSE' AND resource_id IN ${these};`,
    ...[
      'playback_session',
      'lesson_media_progress',
      'lesson_progress',
      'learning_domain_event',
      'course_completion_snapshot',
      'course_media_resource',
      'lesson_free_preview',
      'course_storefront',
    ].map((table) => `DELETE FROM ${table} WHERE course_id IN ${these};`),
    ...[
      'course_editor_published_page',
      'course_publication_lesson',
      'course_publication_module',
    ].map((table) => `DELETE FROM ${table} WHERE publication_id IN ${publications};`),
    `DELETE FROM course_revision_required_lesson WHERE course_revision_id IN ${revisions};`,
    ...[
      'course_publication',
      'course_revision',
      'lesson',
      'course_module',
      'course_editor_page',
      'course_editor_revision',
    ].map((table) => `DELETE FROM ${table} WHERE course_id IN ${these};`),
    `DELETE FROM course WHERE id IN ${these};`,
  ];
};

const hideCourses = (ids, at) => {
  const set = `SET status = 'ARCHIVED', archived_at = ${q(at)}, updated_at = ${q(at)}`;
  return [
    `UPDATE course ${set} WHERE id IN (${list(ids)});`,
    `UPDATE course_module ${set} WHERE course_id IN (${list(ids)}) AND status <> 'ARCHIVED';`,
    `UPDATE lesson ${set} WHERE course_id IN (${list(ids)}) AND status <> 'ARCHIVED';`,
  ];
};

const removePosts = [
  `DELETE FROM community_reply WHERE post_id LIKE 'sample-post-%';`,
  `DELETE FROM community_post WHERE id LIKE 'sample-post-%';`,
];

/** Sample pictures, clips and files that no course uses any more. */
const UNUSED_MEDIA = `SELECT m.id AS id, o.storage_bucket AS bucket, o.object_key AS key
  FROM media m JOIN media_version v ON v.media_id = m.id JOIN media_object o ON o.media_version_id = v.id
  WHERE o.object_key LIKE 'sample/%'
    AND m.id NOT IN (SELECT thumbnail_media_id FROM course WHERE thumbnail_media_id IS NOT NULL)
    AND m.id NOT IN (SELECT thumbnail_media_id FROM course_publication WHERE thumbnail_media_id IS NOT NULL)
    AND m.id NOT IN (SELECT video_media_id FROM lesson WHERE video_media_id IS NOT NULL)
    AND m.id NOT IN (SELECT video_media_id FROM course_publication_lesson WHERE video_media_id IS NOT NULL)
    AND m.id NOT IN (SELECT media_id FROM course_media_resource)
    AND NOT EXISTS (SELECT 1 FROM lesson l WHERE instr(l.content_json, m.id))
    AND NOT EXISTS (SELECT 1 FROM course_publication_lesson l WHERE instr(l.content_json, m.id))
    AND NOT EXISTS (SELECT 1 FROM course_editor_page p WHERE instr(p.content_json, m.id))`;

const removeMedia = (ids) => {
  const these = `(${list(ids)})`;
  const versions = `(SELECT id FROM media_version WHERE media_id IN ${these})`;
  return [
    `UPDATE media SET active_version_id = NULL WHERE id IN ${these};`,
    `DELETE FROM media_audit_event WHERE media_id IN ${these};`,
    `DELETE FROM media_upload_session WHERE media_id IN ${these};`,
    `DELETE FROM media_deletion_request WHERE media_object_id IN (SELECT id FROM media_object WHERE media_version_id IN ${versions});`,
    `DELETE FROM media_object WHERE media_version_id IN ${versions};`,
    `DELETE FROM media_version WHERE media_id IN ${these};`,
    `DELETE FROM media WHERE id IN ${these};`,
  ];
};

/** Remove what came from the template and leave everything else. */
export async function removeSamples(context, { log, project: { tail }, now = Date.now }) {
  const { api } = context;
  const { remove, hide, keep } = await readSamples(context);
  const ids = (found) => found.map(({ id }) => id);
  const shown = hide.filter(({ status }) => status !== 'ARCHIVED');
  await execute(
    context,
    [
      ...(remove.length ? removeCourses(ids(remove)) : []),
      ...(shown.length ? hideCourses(ids(shown), new Date(now()).toISOString()) : []),
      ...removePosts,
    ].join('\n'),
    tail,
  );

  // The files first: if this stops half way, their rows are still there for the next run.
  const unused = await rows(context, UNUSED_MEDIA);
  for (let i = 0; i < unused.length; i += 10)
    await Promise.all(
      unused.slice(i, i + 10).map(async ({ bucket, key }) => {
        const path = key.split('/').map(encodeURIComponent).join('/');
        const result = await api('DELETE', `/r2/buckets/${bucket}/objects/${path}`);
        if (!result.ok && result.status !== 404) throw cloudflareError('ลบภาพตัวอย่าง ', result);
      }),
    );
  if (unused.length) await execute(context, removeMedia(ids(unused)).join('\n'), tail);

  log(`✓ ลบคอร์สตัวอย่างแล้ว ${remove.length} คอร์ส`);
  report({ hide, keep }, log);
  return { remove, hide, keep };
}

function report({ hide, keep }, log) {
  const names = (found) => found.map(({ title }) => `  ${title}`).join('\n');
  if (hide.length)
    log(
      `· มีคนได้สิทธิ์จากหลังบ้านหรือคำเชิญ จึงซ่อนจากร้านแทนการลบ (ถอนสิทธิ์ในหลังบ้านแล้วรันคำสั่งเดิมอีกครั้งเพื่อลบ):\n${names(hide)}`,
    );
  if (keep.length)
    log(`· คุณแก้ไว้แล้ว จึงไม่แตะ (ไม่ใช้แล้วลบได้จากปุ่ม "ลบ" ในหลังบ้าน):\n${names(keep)}`);
}

/** @param {string[]} argv */
export async function runSamples(argv, overrides = {}) {
  const deps = { fetch: globalThis.fetch, log: console.log, now: Date.now, project, ...overrides };
  const { log } = deps;
  const [action = '', ...rest] = argv[0]?.startsWith('-') ? ['', ...argv] : argv;
  if (!['', 'add', 'remove'].includes(action))
    throw new SetupError('ใช้ได้แค่ pnpm staging:samples, add หรือ remove');
  const options = parseArguments(rest, { flags: [], values: ['yes', 'account'] });
  const context = await inspect({ ...deps, options }, STAGING);
  context.address = context.config.PUBLIC_APP_URL.replace(/\/$/, '');
  if (!context.workerExists || !context.address.startsWith('https://'))
    throw new SetupError('ยังไม่มีเว็บเดโม รัน pnpm staging:setup ก่อน');

  if (action === 'add') {
    if (!(await addSamples(context, deps)))
      throw new SetupError('เว็บเดโมมีคอร์สอยู่แล้ว จึงไม่ใส่ตัวอย่างทับ');
    log(`เปิดดูได้ที่ ${context.address}`);
    return;
  }
  const found = await readSamples(context);
  if (action === 'remove' && options.yes) {
    if (options.yes.replace(/\/$/, '') !== context.address)
      throw new SetupError(
        `ที่อยู่หลัง --yes ไม่ตรงกับเว็บเดโม (${context.address}) ยังไม่ได้ลบอะไร`,
      );
    await removeSamples(context, deps);
    return;
  }
  log(`เว็บเดโม ${context.address}`);
  log(
    found.remove.length
      ? `คอร์สตัวอย่างที่ลบได้ ${found.remove.length} คอร์ส:\n${found.remove.map(({ title }) => `  ${title}`).join('\n')}\nลบด้วย: pnpm staging:samples remove --yes ${context.address}`
      : 'ไม่มีคอร์สตัวอย่างที่ต้องลบ',
  );
  report(found, log);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await runSamples(process.argv.slice(2));
    process.exit(0);
  } catch (error) {
    console.error(
      error instanceof SetupError ? error.message : `จัดการร้านตัวอย่างไม่สำเร็จ: ${error.message}`,
    );
    process.exit(error.exit ?? 1);
  }
}
