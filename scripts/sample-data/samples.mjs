/**
 * The sample shop, as SQL and files: 9 courses with titled covers, 226 lessons with pictures, 12
 * clips, course files, three learners and a few community posts. ./seed-local.mjs puts it in the
 * local shop and ../staging/samples.mjs in the test site. Nothing here talks to a database.
 */
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { courseFiles, lessonContent } from './lessons.mjs';
import { courseOutlines } from './outlines.mjs';

const here = dirname(fileURLToPath(import.meta.url));
/** The titled course art the web app also shows (shop.config.json `courses.<slug>.cover`). */
const courseArt = join(here, '..', '..', 'apps', 'web', 'public', 'sample', 'covers');

export const people = [
  { key: 'teacher', email: 'teacher@example.com', name: 'พิม ทำเป็น', role: 'super_admin' },
  { key: 'student', email: 'student@example.com', name: 'นักเรียนตัวอย่าง', role: 'student' },
  { key: 'memberA', email: 'member.a@example.com', name: 'สมาชิก เอ', role: 'student' },
  { key: 'memberB', email: 'member.b@example.com', name: 'สมาชิก บี', role: 'student' },
];

export const courses = [
  {
    id: 'c-photo',
    slug: 'phone-photo',
    title: 'ถ่ายภาพสินค้าด้วยมือถือ',
    subtitle: 'จากมือถือธรรมดา สู่ภาพขายของมืออาชีพ',
    description:
      'คอร์สสอนถ่ายภาพสินค้าด้วยมือถือ ตั้งแต่จัดแสง จัดองค์ประกอบ ไปจนถึงแต่งภาพให้พร้อมขายออนไลน์ เหมาะกับเจ้าของร้านที่อยากถ่ายรูปเองได้สวยโดยไม่ต้องซื้อกล้องใหม่',
    price: 1490,
  },
  {
    id: 'c-bread',
    slug: 'home-bakery',
    title: 'ทำขนมปังขายจากครัวที่บ้าน',
    subtitle: 'สูตรพื้นฐานที่ขายได้จริง',
    description:
      'เรียนสูตรขนมปังพื้นฐาน การคำนวณต้นทุน และการแพ็กส่ง สำหรับคนที่อยากเริ่มขายขนมจากครัวที่บ้าน',
    price: 990,
  },
  {
    id: 'c-voice',
    slug: 'voice-over',
    title: 'พากย์เสียงเบื้องต้น',
    subtitle: 'ฝึกเสียงให้ฟังสบายและน่าเชื่อถือ',
    description: 'ฝึกหายใจ ออกเสียง และอัดเสียงด้วยอุปกรณ์ง่าย ๆ ที่บ้าน',
    price: 790,
  },
  {
    id: 'c-coffee',
    slug: 'home-coffee',
    title: 'ชงกาแฟดริปที่บ้าน',
    subtitle: 'กาแฟแก้วโปรดที่ชงเองได้ทุกเช้า',
    description:
      'เรียนเลือกเมล็ด บดให้พอดี และชงดริปด้วยอุปกรณ์พื้นฐาน จนได้สูตรประจำตัวที่ชงซ้ำได้ทุกวัน',
    price: 690,
  },
  {
    id: 'c-video',
    slug: 'short-video',
    title: 'ตัดต่อคลิปสั้นด้วยมือถือ',
    subtitle: 'ถ่าย ตัด ใส่ซับ จบในมือถือเครื่องเดียว',
    description:
      'วางเรื่องก่อนถ่าย ถ่ายช็อตให้ตัดง่าย ตัดต่อ ใส่ซับ เพลง และปกคลิป สำหรับร้านค้าและครีเอเตอร์ที่อยากทำคลิปสั้นเอง',
    price: 1290,
  },
  {
    id: 'c-live',
    slug: 'live-selling',
    title: 'ไลฟ์ขายของให้คนดูอยู่จนจบ',
    subtitle: 'จัดมุม วางลำดับ และปิดการขายระหว่างไลฟ์',
    description:
      'จัดมุมไลฟ์และแสง เขียนลำดับการขาย เปิดห้านาทีแรกให้คนอยู่ต่อ และตอบคอมเมนต์จนปิดการขายได้',
    price: 1590,
  },
  {
    id: 'c-post',
    slug: 'social-post',
    title: 'ออกแบบโพสต์ขายของให้คนหยุดดู',
    subtitle: 'สี ตัวอักษร และโพสต์โปรที่ทำซ้ำได้',
    description:
      'เลือกสีประจำร้าน จัดตัวอักษรให้อ่านง่าย และทำแม่แบบโพสต์โปรโมชันที่เปลี่ยนแค่ภาพกับราคาก็ใช้ได้ทันที',
    price: 890,
  },
  {
    id: 'c-candle',
    slug: 'soy-candle',
    title: 'ทำเทียนหอมซอยแวกซ์',
    subtitle: 'เทียนหอมทำมือ ตั้งแต่ผสมกลิ่นถึงแพ็กขาย',
    description:
      'รู้จักแวกซ์และไส้เทียน ผสมกลิ่นให้หอมนาน เทเทียนให้ผิวเรียบ และแพ็กเป็นของขวัญพร้อมขาย',
    price: 1190,
  },
  {
    id: 'c-garden',
    slug: 'balcony-garden',
    title: 'ปลูกผักสวนครัวบนระเบียง',
    subtitle: 'ผักกินเองจากพื้นที่เล็ก ๆ ในคอนโด',
    description:
      'เลือกกระถางและดิน เพาะเมล็ดผักสวนครัว และดูแลรดน้ำใส่ปุ๋ยให้พอดี สำหรับคนที่มีแค่ระเบียงเล็ก ๆ',
    price: 590,
  },
];

export const q = (value) => `'${String(value).replaceAll("'", "''")}'`;

/** A stable UUID for a sample media row, so re-running the seed finds the same rows. */
export function sampleUuid(name) {
  const hex = createHash('sha1').update(`course-shop-sample:${name}`).digest('hex');
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** One active media row with one object, as the media pipeline would leave it. */
export function mediaRows({ sql, objects }, owner, at, media) {
  const version = `${media.id}-v1`;
  sql.push(
    `INSERT OR IGNORE INTO media (id,media_type,provider,status,active_version_id,display_name,original_filename,created_by_user_id,created_at,updated_at) VALUES (${q(media.id)},${q(media.type)},'R2','ACTIVE',NULL,${q(media.name)},${q(media.filename)},${q(owner)},${q(at)},${q(at)});`,
    `INSERT OR IGNORE INTO media_version (id,media_id,version_number,provider,status,duration_seconds,width,height,video_codec,created_by_user_id,created_at,ready_at,activated_at) VALUES (${q(version)},${q(media.id)},1,'R2','ACTIVE',${media.seconds ?? 'NULL'},${media.width ?? 'NULL'},${media.height ?? 'NULL'},${media.type === 'VIDEO' ? "'h264'" : 'NULL'},${q(owner)},${q(at)},${q(at)},${q(at)});`,
    `INSERT OR IGNORE INTO media_object (id,media_version_id,purpose,provider,storage_bucket,object_key,content_type,size_bytes,status,created_at,updated_at) VALUES (${q(`${media.id}-o1`)},${q(version)},${q(media.purpose)},'R2',${q(media.bucket)},${q(media.key)},${q(media.contentType)},${statSync(media.file).size},'ACTIVE',${q(at)},${q(at)});`,
    // A reseed over an older sample keeps these rows in step with the file it uploads now.
    `UPDATE media_version SET width = ${media.width ?? 'NULL'}, height = ${media.height ?? 'NULL'} WHERE id = ${q(version)};`,
    `UPDATE media_object SET content_type = ${q(media.contentType)}, size_bytes = ${statSync(media.file).size} WHERE id = ${q(`${media.id}-o1`)};`,
    `UPDATE media SET active_version_id = ${q(version)}, original_filename = ${q(media.filename)} WHERE id = ${q(media.id)};`,
  );
  objects.push({
    bucket: media.bucket,
    key: media.key,
    file: media.file,
    contentType: media.contentType,
  });
}

/** Heading, topic paragraphs, picture (when there is one), ordered steps and links. */
function lessonBlocks(lessonId, imageId, siteUrl) {
  const lesson = lessonContent[lessonId];
  if (!lesson) throw new Error(`No sample content for ${lessonId}`);
  return [
    { type: 'heading', level: 2, text: lesson.heading },
    ...lesson.paragraphs.map((text) => ({ type: 'paragraph', text })),
    ...(imageId ? [{ type: 'image', alt: lesson.alt, mediaId: imageId }] : []),
    { type: 'heading', level: 3, text: 'ลงมือทำ' },
    { type: 'list', style: 'ordered', items: lesson.steps },
    ...lesson.links.map((link) => ({
      type: 'link',
      text: link.text,
      url: `${siteUrl}${link.path}`,
    })),
  ];
}

export function plainText(blocks) {
  return blocks
    .flatMap((block) => {
      if (block.type === 'list') return block.items;
      if (block.type === 'image') return [block.alt];
      if (block.type === 'link') return [block.text, block.url];
      return [block.text];
    })
    .join('\n');
}

/**
 * Sample accounts nobody signs in to: active and verified, with a profile, but no password or other sign-in
 * method. (The public demo signs every visitor in as the student through its own route.)
 */
export function accountsWithoutPassword(who) {
  const at = new Date().toISOString();
  const sql = who.flatMap((person) => {
    const id = sampleUuid(`user-${person.email}`);
    const [firstName, ...rest] = person.name.split(' ');
    return [
      `INSERT OR IGNORE INTO "user" (id,name,email,emailVerified,createdAt,updatedAt,role) VALUES (${q(id)},${q(person.name)},${q(person.email)},1,${q(at)},${q(at)},${q(person.role)});`,
      `INSERT OR IGNORE INTO app_account (user_id,status,activated_at,created_at,updated_at) VALUES (${q(id)},'ACTIVE',${q(at)},${q(at)},${q(at)});`,
      `INSERT OR IGNORE INTO profile (user_id,display_name,bio,joined_at,updated_at,first_name,last_name) VALUES (${q(id)},${q(person.name)},'',${q(at)},${q(at)},${q(firstName)},${q(rest.join(' ') || 'ตัวอย่าง')});`,
    ];
  });
  return `${sql.join('\n')}\n`;
}

/**
 * Everything the sample shop needs. `ids` are user ids by the keys of `people`; `teacher` made the
 * courses. Without the three learners there are no sample members, progress or posts of theirs.
 * `who` are the accounts that get their sample name: leave out a real owner.
 */
export function buildSamples({
  ids,
  siteUrl,
  deliveryBucket,
  filesBucket,
  now = Date.now(),
  who = people,
}) {
  const at = new Date(now - 7 * 86_400_000).toISOString();
  const ago = (hours) => new Date(now - hours * 3_600_000).toISOString();
  const sql = [];
  const objects = [];
  const out = { sql, objects };
  const lessonIds = {};

  for (const [order, course] of courses.entries()) {
    const media = `${course.id}-cover`;
    mediaRows(out, ids.teacher, at, {
      id: media,
      type: 'IMAGE',
      name: `ปก ${course.title}`,
      // The same titled art a teacher would upload: the course title is designed into it.
      filename: `${course.slug}-landscape.webp`,
      file: join(courseArt, `${course.slug}-landscape.webp`),
      width: 1280,
      height: 853,
      purpose: 'DELIVERY',
      bucket: deliveryBucket,
      key: `sample/covers/${course.slug}.webp`,
      contentType: 'image/webp',
    });

    const revision = `${course.id}-rev1`;
    const publication = `${course.id}-pub1`;
    sql.push(
      `INSERT OR IGNORE INTO course (id,slug,title,subtitle,description,thumbnail_media_id,status,visibility,sort_order,created_at,updated_at) VALUES (${q(course.id)},${q(course.slug)},${q(course.title)},${q(course.subtitle)},${q(course.description)},${q(media)},'PUBLISHED','LISTED',${order + 1},${q(at)},${q(at)});`,
      `INSERT OR IGNORE INTO course_revision (id,course_id,revision_number,structure_json,reason,created_by_user_id,published_at) VALUES (${q(revision)},${q(course.id)},1,'[]','Sample data',${q(ids.teacher)},${q(at)});`,
      `INSERT OR IGNORE INTO course_publication (id,course_id,course_revision_id,publication_number,slug,title,subtitle,description,thumbnail_media_id,visibility,reason,published_by_user_id,published_at) VALUES (${q(publication)},${q(course.id)},${q(revision)},1,${q(course.slug)},${q(course.title)},${q(course.subtitle)},${q(course.description)},${q(media)},'LISTED','Sample data',${q(ids.teacher)},${q(at)});`,
    );
    // `number` is the lesson's place in the outline; `key` is its stable id, so a lesson keeps
    // its picture, clip, progress and links when the outline around it changes.
    let number = 0;
    lessonIds[course.id] = [];
    const outline = courseOutlines[course.id];
    for (const [moduleIndex, [moduleTitle, lessons]] of outline.modules.entries()) {
      const module = `${course.id}-m${moduleIndex + 1}`;
      sql.push(
        `INSERT OR IGNORE INTO course_module (id,course_id,title,description,sort_order,status,created_at,updated_at) VALUES (${q(module)},${q(course.id)},${q(moduleTitle)},'',${moduleIndex},'PUBLISHED',${q(at)},${q(at)});`,
        `INSERT OR IGNORE INTO course_publication_module (id,publication_id,source_module_id,title,description,sort_order) VALUES (${q(`${module}-p`)},${q(publication)},${q(module)},${q(moduleTitle)},'',${moduleIndex});`,
        `UPDATE course_module SET title = ${q(moduleTitle)}, sort_order = ${moduleIndex} WHERE id = ${q(module)};`,
        `UPDATE course_publication_module SET title = ${q(moduleTitle)}, sort_order = ${moduleIndex} WHERE id = ${q(`${module}-p`)};`,
      );
      for (const [key, lessonTitle, minutes] of lessons) {
        number += 1;
        const lesson = `${course.id}-l${key}`;
        lessonIds[course.id].push(lesson);
        const summary = `บทที่ ${number} ของคอร์ส${course.title}`;
        // A text lesson takes the minutes set in the outline; a lesson with a clip shows its length.
        const estimated = minutes ? String(minutes) : 'NULL';
        // Text-only sample lessons have no picture or clip files.
        const picture = join(here, 'lessons', `${lesson}.webp`);
        const clip = join(here, 'clips', `${lesson}.mp4`);
        const imageId = existsSync(picture) ? sampleUuid(`${lesson}-picture`) : null;
        const videoId = existsSync(clip) ? sampleUuid(`${lesson}-clip`) : null;
        if (imageId)
          mediaRows(out, ids.teacher, at, {
            id: imageId,
            type: 'IMAGE',
            name: `ภาพประกอบ ${lessonTitle}`,
            filename: `${lesson}.webp`,
            file: picture,
            width: 1200,
            height: 800,
            purpose: 'DELIVERY',
            bucket: deliveryBucket,
            key: `sample/lessons/${lesson}.webp`,
            contentType: 'image/webp',
          });
        if (videoId)
          mediaRows(out, ids.teacher, at, {
            id: videoId,
            type: 'VIDEO',
            name: `คลิปตัวอย่าง ${lessonTitle}`,
            filename: `${lesson}.mp4`,
            file: clip,
            seconds: lessonContent[lesson].seconds,
            width: 1280,
            height: 720,
            purpose: 'DELIVERY',
            bucket: deliveryBucket,
            key: `sample/clips/${lesson}.mp4`,
            contentType: 'video/mp4',
          });
        const blocks = lessonBlocks(lesson, imageId, siteUrl);
        const content = JSON.stringify(blocks);
        const plain = plainText(blocks);
        sql.push(
          `INSERT OR IGNORE INTO lesson (id,course_id,module_id,slug,title,summary,content_json,content_plain_text,sort_order,required_for_completion,status,published_at,created_at,updated_at,estimated_minutes) VALUES (${q(lesson)},${q(course.id)},${q(module)},${q(`lesson-${key}`)},${q(lessonTitle)},${q(summary)},${q(content)},${q(plain)},${number},1,'PUBLISHED',${q(at)},${q(at)},${q(at)},${estimated});`,
          `INSERT OR IGNORE INTO course_revision_required_lesson (course_revision_id,lesson_id) VALUES (${q(revision)},${q(lesson)});`,
          `INSERT OR IGNORE INTO course_publication_lesson (id,publication_id,publication_module_id,source_lesson_id,slug,title,summary,content_json,content_plain_text,sort_order,required_for_completion,published_at,estimated_minutes) VALUES (${q(`${lesson}-p`)},${q(publication)},${q(`${module}-p`)},${q(lesson)},${q(`lesson-${key}`)},${q(lessonTitle)},${q(summary)},${q(content)},${q(plain)},${number},1,${q(at)},${estimated});`,
          // Earlier seeds wrote placeholder content or a shorter outline; bring existing rows up
          // to date, including the section and place each lesson has now.
          `UPDATE lesson SET module_id = ${q(module)}, title = ${q(lessonTitle)}, summary = ${q(summary)}, sort_order = ${number}, content_json = ${q(content)}, content_plain_text = ${q(plain)}, video_media_id = ${videoId ? q(videoId) : 'NULL'}, estimated_minutes = ${estimated} WHERE id = ${q(lesson)};`,
          `UPDATE course_publication_lesson SET publication_module_id = ${q(`${module}-p`)}, title = ${q(lessonTitle)}, summary = ${q(summary)}, sort_order = ${number}, content_json = ${q(content)}, content_plain_text = ${q(plain)}, video_media_id = ${videoId ? q(videoId) : 'NULL'}, estimated_minutes = ${estimated} WHERE id = ${q(`${lesson}-p`)};`,
        );
      }
    }
    // The outline's free lessons are open to watch before buying; the rest are locked.
    const free = outline.free.map((key) => `${course.id}-l${key}`);
    for (const lesson of free)
      sql.push(
        `INSERT OR IGNORE INTO lesson_free_preview (course_id,lesson_id,created_by_user_id,created_at) VALUES (${q(course.id)},${q(lesson)},${q(ids.teacher)},${q(at)});`,
      );
    sql.push(
      `DELETE FROM lesson_free_preview WHERE course_id = ${q(course.id)} AND lesson_id NOT IN (${free.map(q).join(',')});`,
    );
    for (const resource of courseFiles[course.id] ?? []) {
      const fileId = sampleUuid(`${course.id}-${resource.file}`);
      mediaRows(out, ids.teacher, at, {
        id: fileId,
        type: 'FILE',
        name: resource.name,
        filename: resource.file,
        file: join(here, 'files', resource.file),
        purpose: 'PROTECTED_FILE',
        bucket: filesBucket,
        key: `sample/files/${resource.file}`,
        contentType: 'application/pdf',
      });
      sql.push(
        `INSERT OR IGNORE INTO course_media_resource (id,course_id,media_id,display_name,status,created_by_user_id,created_at,updated_at) VALUES (${q(`${fileId}-r`)},${q(course.id)},${q(fileId)},${q(resource.name)},'ACTIVE',${q(ids.teacher)},${q(at)},${q(at)});`,
      );
    }
    sql.push(
      `UPDATE course SET published_publication_id = ${q(publication)}, published_at = ${q(at)}, thumbnail_media_id = ${q(media)} WHERE id = ${q(course.id)};`,
      `UPDATE course_publication SET thumbnail_media_id = ${q(media)} WHERE id = ${q(publication)};`,
      `INSERT OR IGNORE INTO course_storefront (course_id,price,coming_soon,updated_at) VALUES (${q(course.id)},${course.price},0,${q(at)});`,
    );
  }

  const grant = (id, user, course) =>
    sql.push(
      `INSERT OR IGNORE INTO entitlement (id,user_id,resource_type,resource_id,source_type,source_id,status,starts_at,granted_at,created_by_user_id,reason,created_at,updated_at) VALUES (${q(id)},${q(user)},'COURSE',${q(course)},'MANUAL',${q(`sample-${id}`)},'ACTIVE',${q(at)},${q(at)},${q(ids.teacher)},'Sample data',${q(at)},${q(at)});`,
    );
  if (ids.student) {
    grant('sample-e1', ids.student, 'c-photo');
    grant('sample-e2', ids.student, 'c-bread');
    grant('sample-e3', ids.memberA, 'c-photo');
    grant('sample-e4', ids.memberB, 'c-photo');
    grant('sample-e5', ids.student, 'c-coffee');

    for (const [index, lesson] of lessonIds['c-photo'].slice(0, 3).entries()) {
      const done = index < 2;
      sql.push(
        `INSERT OR IGNORE INTO lesson_progress (id,user_id,course_id,lesson_id,status,started_at,last_viewed_at,completed_at,created_at,updated_at) VALUES (${q(`sample-p${index}`)},${q(ids.student)},'c-photo',${q(lesson)},${done ? "'COMPLETED'" : "'IN_PROGRESS'"},${q(ago(72 - index * 24))},${q(ago(48 - index * 20))},${done ? q(ago(48 - index * 20)) : 'NULL'},${q(at)},${q(at)});`,
      );
    }

    const [firstCoffee] = lessonIds['c-coffee'];
    sql.push(
      `INSERT OR IGNORE INTO lesson_progress (id,user_id,course_id,lesson_id,status,started_at,last_viewed_at,completed_at,created_at,updated_at) VALUES ('sample-p-coffee',${q(ids.student)},'c-coffee',${q(firstCoffee)},'COMPLETED',${q(ago(30))},${q(ago(29))},${q(ago(29))},${q(at)},${q(at)});`,
    );
  }

  // Re-running the seed refreshes the sample names and posts, so wording changes reach a database
  // that was seeded before (the INSERT OR IGNORE rows above and below keep their first values).
  for (const person of who) {
    const [firstName, ...rest] = person.name.split(' ');
    sql.push(
      `UPDATE "user" SET name = ${q(person.name)} WHERE id = ${q(ids[person.key])};`,
      `UPDATE profile SET display_name = ${q(person.name)}, first_name = ${q(firstName)}, last_name = ${q(rest.join(' ') || 'ตัวอย่าง')} WHERE user_id = ${q(ids[person.key])};`,
    );
  }

  const posts = [
    [
      'sample-post-1',
      ids.teacher,
      1,
      ago(50),
      'ยินดีต้อนรับทุกคนเข้าสู่กลุ่มนะคะ 🎉\nสัปดาห์นี้ลองถ่ายสินค้าชิ้นแรกแล้วโพสต์ผลงานในนี้ได้เลย เราจะเข้ามาให้คอมเมนต์ทุกคน',
    ],
    [
      'sample-post-2',
      ids.memberA,
      0,
      ago(20),
      'ลองจัดแสงจากหน้าต่างตามบทที่ 2 แล้ว ภาพออกมาสว่างขึ้นเยอะเลยค่ะ ใครมีเทคนิคกันแสงสะท้อนบ้างคะ',
    ],
    [
      'sample-post-3',
      ids.memberB,
      0,
      ago(2),
      'เพิ่งเรียนจบบทแต่งภาพ ใช้เวลาแต่งรูปน้อยลงครึ่งหนึ่ง ขอบคุณครับ',
    ],
  ];
  for (const [id, author, pinned, time, body] of posts) {
    if (!author) continue;
    sql.push(
      `INSERT OR IGNORE INTO community_post (id,author_user_id,body,pinned,created_at,updated_at) VALUES (${q(id)},${q(author)},${q(body)},${pinned},${q(time)},${q(time)});`,
      `UPDATE community_post SET body = ${q(body)} WHERE id = ${q(id)};`,
    );
  }
  const replies = [
    [
      'sample-reply-1',
      'sample-post-2',
      ids.teacher,
      ago(19),
      'ลองใช้กระดาษขาวแผ่นใหญ่สะท้อนแสงด้านตรงข้ามหน้าต่างดูค่ะ',
    ],
    ['sample-reply-2', 'sample-post-2', ids.student, ago(18), 'ขอบคุณค่ะ จะลองบ้าง'],
  ];
  for (const [id, postId, author, time, body] of replies) {
    if (!ids.memberA || !author) continue;
    sql.push(
      `INSERT OR IGNORE INTO community_reply (id,post_id,author_user_id,body,created_at) VALUES (${q(id)},${q(postId)},${q(author)},${q(body)},${q(time)});`,
      `UPDATE community_reply SET body = ${q(body)} WHERE id = ${q(id)};`,
    );
  }
  return { sql: `${sql.join('\n')}\n`, objects, lessonIds };
}

/** Uploads for `wrangler r2 bulk put`: one list of files per bucket and content type. */
export function uploads(objects) {
  const groups = new Map();
  for (const { bucket, contentType, key, file } of objects) {
    const id = `${bucket} ${contentType}`;
    if (!groups.has(id)) groups.set(id, { bucket, contentType, files: [] });
    groups.get(id).files.push({ key, file });
  }
  return [...groups.values()];
}
