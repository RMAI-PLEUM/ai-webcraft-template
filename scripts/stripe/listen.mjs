#!/usr/bin/env node
/**
 * Forwards Stripe test-mode webhooks to the LOCAL worker while `pnpm dev` runs, so a test payment
 * unlocks the course on this computer within seconds. `pnpm dev` starts it next to the worker and
 * the web app; `pnpm stripe:listen` runs it alone.
 *
 * Until the shop is connected (`pnpm stripe:connect`) it only says so and waits: the buy button then
 * opens the simulated checkout page instead. It never exits on its own, because `pnpm dev` stops
 * every part when one of them exits. Stripe secrets in the CLI's output are masked.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import {
  SECRET_KEY,
  WEBHOOK_EVENTS,
  WEBHOOK_PATH,
  WEBHOOK_SECRET,
  maskSecrets,
  readDevVar,
  stripeTestReady,
  upsertDevVars,
  workerDevPort,
} from './lib.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const devVarsPath = join(root, 'apps', 'worker', '.dev.vars');
const port =
  Number(process.env.STRIPE_FORWARD_PORT) || workerDevPort(readJson('apps/worker/package.json'));
const forwardTo = `http://127.0.0.1:${port}${WEBHOOK_PATH}`;
const RETRY_MS = 10_000;
const MAX_RESTARTS = 5;

function readJson(path) {
  try {
    return JSON.parse(readFileSync(join(root, path), 'utf8'));
  } catch {
    return null;
  }
}

function devVars() {
  return existsSync(devVarsPath) ? readFileSync(devVarsPath, 'utf8') : '';
}

let child = null;
let restarts = 0;
let keyRejected = false;
let saidWaiting = false;

function stop() {
  if (child) child.kill();
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

function cliInstalled() {
  const result = spawnSync('stripe', ['--version'], { encoding: 'utf8', windowsHide: true });
  return !result.error && result.status === 0;
}

/** The CLI prints its signing secret once at start: keep .dev.vars in step if it ever changes. */
function checkSecret(line) {
  const match = /(whsec_[A-Za-z0-9]+)/.exec(line);
  if (!match) return;
  const text = devVars();
  if (readDevVar(text, WEBHOOK_SECRET) === match[1]) return;
  const temporary = `${devVarsPath}.${process.pid}.tmp`;
  writeFileSync(temporary, upsertDevVars(text, { [WEBHOOK_SECRET]: match[1] }), {
    encoding: 'utf8',
    mode: 0o600,
  });
  renameSync(temporary, devVarsPath);
  console.log(
    'อัปเดตรหัส webhook ใน apps/worker/.dev.vars แล้ว ถ้าซื้อแล้วยังไม่ได้สิทธิ์เรียน ให้ปิด pnpm dev แล้วเปิดใหม่',
  );
}

function relay(stream, write) {
  createInterface({ input: stream }).on('line', (line) => {
    if (/Invalid API Key|status=401/.test(line)) keyRejected = true;
    checkSecret(line);
    write(maskSecrets(line));
  });
}

function startListener() {
  const key = readDevVar(devVars(), SECRET_KEY);
  console.log(`Stripe โหมดทดสอบ: ส่ง webhook เข้าร้านที่ ${forwardTo}`);
  child = spawn(
    'stripe',
    ['listen', '--forward-to', forwardTo, '--events', WEBHOOK_EVENTS.join(',')],
    {
      env: { ...process.env, STRIPE_API_KEY: key },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  relay(child.stdout, (line) => console.log(line));
  relay(child.stderr, (line) => console.log(line));
  child.on('exit', (code) => {
    child = null;
    if (keyRejected) {
      console.log(
        'Stripe ไม่รับคีย์ใน apps/worker/.dev.vars แล้ว (อาจถูกลบหรือเปลี่ยนใหม่) ให้เชื่อมใหม่ด้วย pnpm stripe:connect แล้วเปิด pnpm dev ใหม่',
      );
      return;
    }
    if (restarts >= MAX_RESTARTS) {
      console.log(
        `Stripe CLI หยุดทำงาน (รหัส ${code ?? '-'}) หลายครั้งแล้ว ซื้อแล้วจะยังไม่ได้สิทธิ์เรียนจนกว่าจะเปิด pnpm dev ใหม่`,
      );
      return;
    }
    restarts += 1;
    console.log(`Stripe CLI หยุดทำงาน (รหัส ${code ?? '-'}) จะลองใหม่ใน 10 วินาที`);
    setTimeout(startListener, RETRY_MS);
  });
}

function waitForConnection() {
  if (stripeTestReady(devVars())) {
    if (!cliInstalled()) {
      console.log(
        'เชื่อม Stripe แล้ว แต่ไม่พบ Stripe CLI ในเครื่องนี้ ซื้อแล้วจะยังไม่ได้สิทธิ์เรียน ติดตั้ง Stripe CLI แล้วเปิด pnpm dev ใหม่',
      );
      return;
    }
    startListener();
    return;
  }
  if (!saidWaiting) {
    console.log(
      'Stripe: ยังไม่ได้เชื่อม ปุ่มซื้อจะเปิดหน้าชำระเงินจำลอง (เชื่อมด้วย pnpm stripe:connect)',
    );
    saidWaiting = true;
  }
  setTimeout(waitForConnection, 5_000);
}

waitForConnection();
// Stay alive with the rest of `pnpm dev` even when there is nothing to forward.
setInterval(() => undefined, 60 * 60 * 1000);
