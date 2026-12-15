import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';

import { addSamples, readSamples, remindSamples, removeSamples } from './samples.mjs';
import { replaceFile } from './wrangler.mjs';

const migrations = new URL('../../packages/db/migrations/', import.meta.url);

/** The shop's real tables in memory, with Wrangler and the Cloudflare API in front of them. */
function testSite() {
  const db = new DatabaseSync(':memory:');
  for (const name of readdirSync(migrations).sort())
    if (name.endsWith('.sql')) db.exec(readFileSync(new URL(name, migrations), 'utf8'));
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt,role)
    VALUES ('owner','Owner','owner@example.com',1,'2026-01-01','2026-01-01','super_admin')`);
  const files = new Map<string, string>();
  const logs: string[] = [];
  const context = {
    address: 'https://mali-cake.sample-shop.workers.dev',
    config: {
      database_id: 'db',
      database_name: 'course-shop-staging',
      MEDIA_DELIVERY_BUCKET: 'delivery',
      MEDIA_FILES_BUCKET: 'files',
    },
    async api(method: string, path: string, body?: { sql: string }) {
      if (method === 'DELETE') {
        const [, bucket, key] = /^\/r2\/buckets\/([^/]+)\/objects\/(.+)$/.exec(path)!;
        return { ok: files.delete(`${bucket}/${key}`), status: 200, payload: {} };
      }
      return {
        ok: true,
        status: 200,
        payload: { result: [{ results: db.prepare(body!.sql).all() }] },
      };
    },
    async run(args: string[]) {
      const value = (flag: string) => args[args.indexOf(flag) + 1]!;
      expect(value('--env')).toBe('staging');
      if (args[0] === 'r2')
        for (const { key, file } of JSON.parse(readFileSync(value('--filename'), 'utf8')))
          files.set(`${args[3]}/${key}`, file);
      else db.exec(`BEGIN; ${readFileSync(value('--file'), 'utf8')} COMMIT;`);
      return { ok: true, stdout: '', stderr: '' };
    },
  };
  const deps = { log: (line: string) => logs.push(line), project: { tail: () => '' } };
  const count = (table: string) =>
    (db.prepare(`SELECT count(*) AS n FROM "${table}"`).get() as { n: number }).n;
  return { context, count, db, deps, files, logs };
}

describe('the sample shop on the test site', () => {
  it('fills an empty shop and signs the courses with the real owner', async () => {
    const { context, count, db, deps, files } = testSite();
    expect(await addSamples(context, deps)).toBe(true);
    expect([count('course'), count('lesson')]).toEqual([9, 226]);
    // Every lesson and course has its picture.
    expect(count('media_object')).toBe(files.size);
    expect([...files.keys()].filter((key) => key.includes('/lessons/'))).toHaveLength(226);
    const owners = db.prepare('SELECT DISTINCT created_by_user_id AS id FROM media').all();
    expect(owners).toEqual([{ id: 'owner' }]);
    // The owner keeps their own name, and there are no made-up members.
    expect(db.prepare('SELECT name FROM "user"').all()).toEqual([{ name: 'Owner' }]);
    expect([count('community_post'), count('entitlement')]).toEqual([1, 0]);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('leaves a shop that already has a course alone', async () => {
    const { context, count, db, deps, files } = testSite();
    db.exec(`INSERT INTO course (id,slug,title,description,status,visibility,sort_order,created_at,updated_at)
      VALUES ('mine','mine','Mine','','DRAFT','LISTED',1,'2026-01-01','2026-01-01')`);
    expect(await addSamples(context, deps)).toBe(false);
    expect([count('course'), files.size]).toEqual([1, 0]);
  });

  it('removes every trace of the samples and nothing else', async () => {
    const { context, count, db, deps, files } = testSite();
    await addSamples(context, deps);
    db.exec(`INSERT INTO course (id,slug,title,description,status,visibility,sort_order,created_at,updated_at)
      VALUES ('mine','mine','Mine','','DRAFT','LISTED',1,'2026-01-01','2026-01-02');
      INSERT INTO community_post (id,author_user_id,body,pinned,created_at,updated_at)
      VALUES ('my-post','owner','Hello',0,'2026-01-01','2026-01-01')`);
    const result = await removeSamples(context, deps);
    expect(result.remove).toHaveLength(9);
    expect(db.prepare('SELECT id FROM course').all()).toEqual([{ id: 'mine' }]);
    expect(db.prepare('SELECT id FROM community_post').all()).toEqual([{ id: 'my-post' }]);
    expect(db.prepare('SELECT id FROM "user"').all()).toEqual([{ id: 'owner' }]);
    for (const table of ['lesson', 'media', 'media_object', 'entitlement', 'course_publication'])
      expect(count(table)).toBe(0);
    expect(files.size).toBe(0);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    // Running it again finds nothing to do.
    expect((await removeSamples(context, deps)).remove).toEqual([]);
  });

  it('keeps a sample the owner changed, with its pictures, and hides one somebody has', async () => {
    const { context, db, deps, files } = testSite();
    await addSamples(context, deps);
    db.exec(`UPDATE lesson SET title = 'My lesson', updated_at = '2030-01-01' WHERE id = 'c-bread-l1';
      UPDATE course SET status = 'ARCHIVED', updated_at = '2030-01-01' WHERE id = 'c-garden';
      INSERT INTO entitlement (id,user_id,resource_type,resource_id,source_type,source_id,status,starts_at,granted_at,created_at,updated_at)
      VALUES ('bought','owner','COURSE','c-photo','MANUAL','order','ACTIVE','2030-01-01','2030-01-01','2030-01-01','2030-01-01')`);
    const found = await readSamples(context);
    expect(found.keep.map(({ id }) => id)).toEqual(['c-bread']);
    expect(found.hide.map(({ id }) => id)).toEqual(['c-photo']);
    expect(found.remove.map(({ id }) => id)).toContain('c-garden');

    await removeSamples(context, deps);
    expect(db.prepare('SELECT id, status FROM course ORDER BY id').all()).toEqual([
      { id: 'c-bread', status: 'PUBLISHED' },
      { id: 'c-photo', status: 'ARCHIVED' },
    ]);
    const left = [...files.keys()];
    expect(left.filter((key) => key.includes('c-bread'))).not.toEqual([]);
    expect(left.some((key) => key.includes('c-coffee'))).toBe(false);
    expect(db.prepare(`SELECT id FROM entitlement WHERE id = 'bought'`).all()).toHaveLength(1);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('reminds the owner after a release only when samples sit next to their own course', async () => {
    const { context, db, deps, logs } = testSite();
    await addSamples(context, deps);
    expect(await remindSamples(context, deps)).toBe(false);
    db.exec(`INSERT INTO course (id,slug,title,status,visibility,created_at,updated_at)
      SELECT 'mine','mine','My class','PUBLISHED',visibility,created_at,updated_at FROM course WHERE id = 'c-photo'`);
    expect(await remindSamples(context, deps)).toBe(true);
    expect(logs.at(-1)).toContain(`pnpm staging:samples remove --yes ${context.address}`);
    await removeSamples(context, deps);
    expect(await remindSamples(context, deps)).toBe(false);
  });

  it('removes samples bought while testing, also one an older version only hid', async () => {
    const { context, db, deps } = testSite();
    await addSamples(context, deps);
    const right = (id: string, course: string, source: string, status: string) =>
      `INSERT INTO entitlement (id,user_id,resource_type,resource_id,source_type,source_id,status,starts_at,granted_at,created_at,updated_at)
      VALUES ('${id}','owner','COURSE','${course}','${source}','${id}-src','${status}','2030-01-01','2030-01-01','2030-01-01','2030-01-01');`;
    db.exec(`${right('paid', 'c-voice', 'PURCHASE', 'ACTIVE')}
      ${right('refunded', 'c-photo', 'PURCHASE', 'REVOKED')}
      UPDATE course SET status = 'ARCHIVED', updated_at = '2030-01-01' WHERE id = 'c-photo';
      ${right('given', 'c-coffee', 'MANUAL', 'ACTIVE')}
      UPDATE course SET status = 'ARCHIVED', updated_at = '2030-01-01' WHERE id = 'c-coffee';`);
    const found = await readSamples(context);
    expect(found.remove.map(({ id }) => id)).toEqual(
      expect.arrayContaining(['c-voice', 'c-photo']),
    );
    expect(found.hide.map(({ id }) => id)).toEqual(['c-coffee']);

    await removeSamples(context, deps);
    expect(db.prepare('SELECT id, status FROM course').all()).toEqual([
      { id: 'c-coffee', status: 'ARCHIVED' },
    ]);
    expect(db.prepare('SELECT id FROM entitlement').all()).toEqual([{ id: 'given' }]);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);

    db.exec(`UPDATE entitlement SET status = 'REVOKED' WHERE id = 'given'`);
    await removeSamples(context, deps);
    expect(db.prepare('SELECT id FROM course').all()).toEqual([]);
  });
});

/**
 * The commands as the owner runs them: a process of their own, because two scripts that wait for
 * each other while loading only hang there. The copy has a Wrangler that is signed out, so nothing
 * reaches Cloudflare.
 */
describe('the commands in a terminal', () => {
  const start = (command: string) => {
    const [script = '', ...args] = command.split(' ');
    const folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'shop-commands-')));
    try {
      const scripts = fileURLToPath(new URL('../', import.meta.url));
      cpSync(scripts, join(folder, 'scripts'), {
        recursive: true,
        filter: (path) => statSync(path).isDirectory() || path.endsWith('.mjs'),
      });
      const wrangler = join(folder, 'apps', 'worker', 'node_modules', 'wrangler');
      mkdirSync(join(wrangler, 'bin'), { recursive: true });
      writeFileSync(join(wrangler, 'package.json'), '{"name":"wrangler"}');
      writeFileSync(
        join(wrangler, 'bin', 'wrangler.js'),
        `console.log(JSON.stringify({ loggedIn: false }));`,
      );
      const site = { name: 'mali-cake', vars: { APP_NAME: 'mali-cake' } };
      writeFileSync(
        join(folder, 'apps', 'worker', 'wrangler.jsonc'),
        JSON.stringify({ env: { staging: site, production: site } }),
      );
      return spawnSync(process.execPath, [join(folder, 'scripts', 'staging', script), ...args], {
        encoding: 'utf8',
        timeout: 20_000,
      });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  };

  it.each([
    'samples.mjs',
    'samples.mjs add',
    'samples.mjs remove',
    'samples.mjs remove --yes https://mali-cake.sample-shop.workers.dev',
    'setup.mjs',
  ])('%s gets as far as asking for the Cloudflare sign-in', (command) => {
    const { status, stderr } = start(command);
    expect(stderr).toContain('ยังไม่ได้ล็อกอิน Cloudflare');
    expect(status).toBe(3);
  });
});

describe('saving wrangler.jsonc on Windows', () => {
  const inFolder = (use: (folder: string) => void) => {
    const folder = mkdtempSync(join(tmpdir(), 'replace-file-'));
    try {
      use(folder);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  };
  const busy = () => Object.assign(new Error('busy'), { code: 'EPERM' });

  it('tries again while `pnpm dev` holds the file', () =>
    inFolder((folder) => {
      let refusals = 3;
      let target = '';
      replaceFile(join(folder, 'wrangler.jsonc'), 'new', {
        pause: () => undefined,
        rename: (_from: string, to: string) => {
          if ((refusals -= 1) >= 0) throw busy();
          target = to;
        },
      });
      expect(target).toBe(join(folder, 'wrangler.jsonc'));
    }));

  it('cleans up and says what to close when the file stays busy', () =>
    inFolder((folder) => {
      const save = () =>
        replaceFile(join(folder, 'wrangler.jsonc'), 'new', {
          pause: () => undefined,
          rename: () => {
            throw busy();
          },
        });
      expect(save).toThrow(/pnpm dev/);
      expect(readdirSync(folder)).toEqual([]);
    }));
});
