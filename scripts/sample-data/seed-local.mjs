#!/usr/bin/env node
/**
 * Fills the LOCAL database with sample data so every layout (A–F) has something to show:
 * 9 courses with titled covers, 226 lessons (ten sections of two or three lessons per course, see
 * ./outlines.mjs; each lesson with its own content and picture, 12 also with a sample clip; the
 * first section and one lesson of the second free to watch), course files (small PDFs), a
 * teacher, a student with progress, and a few community posts. ./samples.mjs builds all of it;
 * `pnpm staging:samples` puts the same sample shop in your test site.
 *
 *   1. pnpm db:migrate:local
 *   2. pnpm dev                      (the worker must be running on http://127.0.0.1:8787)
 *   3. pnpm seed:sample              (in another terminal)
 *
 * Local only: it uses the local dev-provision endpoint and `wrangler --local`. It never touches
 * staging or production. The covers (apps/web/public/sample/covers), the lesson pictures
 * (./lessons) and the clips (./clips) are AI images; the person in them does not exist. Replace
 * them with your own before you go live.
 * Lesson links point at this shop's own pages under SAMPLE_SITE_URL (default
 * http://localhost:5173); set it to your shop's address when you seed another environment.
 *
 * `pnpm seed:demo` (this script with --demo) fills the public read-only demo instead: the
 * remote D1 database and R2 buckets of the wrangler `demo` environment. It needs no running
 * worker and creates the sample accounts without any password, because nobody signs in to the
 * demo with a password: every visitor is the sample student (see README, "Public demo").
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { accountsWithoutPassword, buildSamples, courses, people, q, uploads } from './samples.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const workerDir = resolve(here, '../../apps/worker');
const API = process.env.SAMPLE_API_URL ?? 'http://127.0.0.1:8787';
const PROVISION_KEY = process.env.DEV_PROVISION_KEY ?? 'local-only-provision-key-change-me';
const DEMO = process.argv.includes('--demo');
/** Where the rows and files go: the local dev stack, or the remote demo (wrangler.jsonc env.demo). */
const target = DEMO
  ? {
      database: 'lms-template-demo-staging',
      env: 'demo',
      location: '--remote',
      deliveryBucket: 'lms-template-demo-staging-media-delivery',
      filesBucket: 'lms-template-demo-staging-media-files',
      // Your demo's workers.dev address: required, set SAMPLE_SITE_URL (see the check below).
      siteUrl: null,
    }
  : {
      database: 'course-shop-local',
      env: 'local',
      location: '--local',
      deliveryBucket: 'course-shop-local-media-delivery',
      filesBucket: 'course-shop-local-media-files',
      siteUrl: 'http://localhost:5173',
    };
if (DEMO && !process.env.SAMPLE_SITE_URL) {
  console.error(
    'seed:demo needs SAMPLE_SITE_URL, your demo address, e.g.\n' +
      '  SAMPLE_SITE_URL=https://lms-template-demo-staging.<your-subdomain>.workers.dev pnpm seed:demo',
  );
  process.exit(1);
}
const SITE_URL = (process.env.SAMPLE_SITE_URL ?? target.siteUrl).replace(/\/+$/, '');
const password = process.env.SAMPLE_PASSWORD ?? `Sample-${randomBytes(9).toString('base64url')}`;

const wranglerBin = join(workerDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const work = mkdtempSync(join(tmpdir(), 'course-shop-sample-'));

function wrangler(args) {
  // Run the worker's own wrangler through Node: no shell, so arguments are passed as-is.
  const result = spawnSync(process.execPath, [wranglerBin, ...args], {
    cwd: workerDir,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(
      `wrangler ${args.slice(0, 3).join(' ')} failed:\n${result.stderr || result.stdout}`,
    );
  }
  return result.stdout;
}

function d1File(sql) {
  const file = join(work, `batch-${Date.now()}.sql`);
  writeFileSync(file, sql, 'utf8');
  return wrangler([
    'd1',
    'execute',
    target.database,
    target.location,
    '--env',
    target.env,
    '--config',
    'wrangler.jsonc',
    '--json',
    '--file',
    file,
  ]);
}

/** One short read; `--command` returns rows the same way locally and remotely. */
function d1Query(sql) {
  return wrangler([
    'd1',
    'execute',
    target.database,
    target.location,
    '--env',
    target.env,
    '--config',
    'wrangler.jsonc',
    '--json',
    '--command',
    sql,
  ]);
}

function putObjects({ bucket, contentType, files }) {
  const list = join(work, `files-${Date.now()}.json`);
  writeFileSync(list, JSON.stringify(files), 'utf8');
  wrangler([
    'r2',
    'bulk',
    'put',
    bucket,
    target.location,
    '--env',
    target.env,
    '--config',
    'wrangler.jsonc',
    '--filename',
    list,
    '--content-type',
    contentType,
  ]);
}

async function post(path, body, headers = {}) {
  const response = await fetch(API + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://localhost:5173', ...headers },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

/** The local accounts, created and activated through the local worker's dev-only routes. */
async function localAccounts() {
  try {
    await fetch(`${API}/health`);
  } catch {
    throw new Error(`The local worker is not running at ${API}. Start it with \`pnpm dev\` first.`);
  }

  const created = [];
  for (const person of people) {
    const provision = await post(
      '/api/auth/shop/dev-provision',
      { email: person.email, displayName: person.name, role: person.role },
      { 'x-dev-provision-key': PROVISION_KEY },
    );
    if (provision.status !== 200) continue; // Already exists from an earlier run.
    const [firstName, ...rest] = person.name.split(' ');
    const activation = await post('/api/auth/shop/activate', {
      token: provision.body.activationToken,
      password,
      profile: {
        bio: '',
        displayName: person.name,
        firstName,
        lastName: rest.join(' ') || 'ตัวอย่าง',
      },
    });
    if (activation.status !== 200) throw new Error(`Could not activate ${person.email}`);
    created.push(person.email);
  }
  return created;
}

async function main() {
  let created = [];
  if (DEMO) d1File(accountsWithoutPassword(people));
  else created = await localAccounts();

  const lookup = JSON.parse(
    d1Query(
      `SELECT id, email FROM "user" WHERE email IN (${people.map((p) => q(p.email)).join(',')});`,
    ),
  );
  const ids = Object.fromEntries(
    lookup[0].results.map((row) => [people.find((p) => p.email === row.email).key, row.id]),
  );
  for (const person of people) {
    if (!ids[person.key]) throw new Error(`Sample user ${person.email} is missing`);
  }

  const { sql, objects, lessonIds } = buildSamples({
    ids,
    siteUrl: SITE_URL,
    deliveryBucket: target.deliveryBucket,
    filesBucket: target.filesBucket,
  });
  for (const group of uploads(objects)) putObjects(group);
  d1File(sql);

  const lessonCount = Object.values(lessonIds).flat().length;
  const countWith = (folder, extension) =>
    Object.values(lessonIds)
      .flat()
      .filter((lesson) => existsSync(join(here, folder, `${lesson}.${extension}`))).length;
  console.log(
    `Sample data is ready: ${courses.length} courses, ${lessonCount} lessons (${countWith('lessons', 'webp')} with pictures, ${countWith('clips', 'mp4')} with clips),`,
  );
  console.log('course files, community posts and 4 accounts.');
  console.log('Accounts: teacher@example.com (owner), student@example.com (student),');
  console.log('          member.a@example.com, member.b@example.com');
  if (DEMO) {
    console.log('Demo accounts have no password: every visitor is the sample student.');
    console.log(`Open the demo with e.g. ${SITE_URL}/?theme=B4`);
    return;
  }
  if (created.length) console.log(`Local password for new sample accounts: ${password}`);
  else console.log('The sample accounts already existed; their passwords are unchanged.');
  console.log('Preview a layout with e.g. http://localhost:5173/?theme=B4');
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
