/**
 * Runs this project's own Wrangler, with the owner's existing sign-in. Output is captured, not
 * echoed, because `auth token` and secrets pass through here: callers print their own summary.
 */
import { spawn } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { SetupError } from './cloud.mjs';
import { maskSecrets } from './lib.mjs';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const workerFolder = join(root, 'apps', 'worker');
const configPath = join(workerFolder, 'wrangler.jsonc');
const fromWorker = createRequire(join(workerFolder, 'package.json'));

function run(command, args, { input, cwd, shell = false, env = {} }) {
  return new Promise((done) => {
    const child = spawn(command, args, {
      cwd,
      shell,
      windowsHide: true,
      env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', () => done({ ok: false, stdout, stderr }));
    child.on('close', (status) => done({ ok: status === 0, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

/** Wrangler for one Cloudflare account. `input` goes to its stdin, never to its arguments. */
export function wrangler(args, { input, accountId } = {}) {
  let bin;
  try {
    bin = join(dirname(fromWorker.resolve('wrangler/package.json')), 'bin', 'wrangler.js');
  } catch {
    throw new SetupError('ร้านนี้ยังไม่ได้ติดตั้งให้ครบ รัน pnpm install ก่อน');
  }
  return run(process.execPath, [bin, ...args], {
    input,
    cwd: workerFolder,
    env: accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {},
  });
}

/** `pnpm build` for the whole shop. */
export const buildShop = () => run('pnpm build', [], { cwd: root, shell: true });

/** The last lines of a failed command, with anything secret hidden. */
export function tail(result, lines = 12) {
  return maskSecrets(`${result.stdout}\n${result.stderr}`)
    .trim()
    .split(/\r?\n/)
    .slice(-lines)
    .join('\n');
}

export const readConfig = () => readFileSync(configPath, 'utf8');

export function writeConfig(text) {
  const temporary = `${configPath}.${process.pid}.tmp`;
  writeFileSync(temporary, text, 'utf8');
  renameSync(temporary, configPath);
}

export const readCors = (environment = 'staging') =>
  JSON.parse(readFileSync(join(root, 'infra', 'r2-cors', `${environment}-media.json`), 'utf8'));

export async function awsClient() {
  const module = await import(pathToFileURL(fromWorker.resolve('aws4fetch')).href);
  return module.AwsClient ?? module.default.AwsClient;
}

/** Wrangler's sign-in token, refreshed by Wrangler itself and kept in memory for ten minutes. */
export function tokenSource(runWrangler) {
  let cached = null;
  return async () => {
    if (cached && cached.until > Date.now()) return cached.token;
    const result = await runWrangler(['auth', 'token', '--json']);
    let token;
    try {
      token = JSON.parse(result.stdout.slice(result.stdout.indexOf('{'))).token ?? '';
    } catch {
      token = '';
    }
    if (!token) throw new SetupError('ยังไม่ได้ล็อกอิน Cloudflare รัน wrangler login ก่อน', 3);
    cached = { token, until: Date.now() + 10 * 60_000 };
    return token;
  };
}
