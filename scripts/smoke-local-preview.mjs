#!/usr/bin/env node
/** Browser + HTTP check of this exact extracted package, no mocked server responses. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { chromium } from '@playwright/test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-preview-check-'));
const ignoredHome = path.join(scratch, 'must-not-create');
let child, browser, previewHome;
let stderr = '';
try {
  child = spawn(process.execPath, [path.join(root, 'scripts/start-local.mjs')], {
    cwd: scratch,
    env: { ...process.env, VAULT_STUDIO_HOME: ignoredHome, VAULT_STUDIO_PORT: '1' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const link = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(`Preview startup timeout: ${stderr}`)), 30000);
    child.once('error', (err) => { clearTimeout(timer); reject(err); });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Preview exited ${code}: ${stderr}`)); });
    child.stderr.on('data', (data) => { stderr += data; });
    child.stdout.on('data', (data) => {
      output += data;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+/);
      const home = output.match(/Temporary empty state: ([^\r\n]+)/);
      if (match && home) { clearTimeout(timer); previewHome = home[1]; resolve(match[0]); }
    });
  });
  const base = new URL(link).origin;
  assert.equal((await fetch(`${base}/api/config`)).status, 401);
  browser = await chromium.launch({ headless: true, ...(process.platform === 'win32' ? { channel: 'msedge' } : {}) });
  const context = await browser.newContext({ viewport: { width: 1366, height: 850 } });
  const page = await context.newPage();
  const errors = [], external = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('request', (req) => { if (!req.url().startsWith(base + '/')) external.push(req.url()); });
  await page.goto(link);
  await page.locator('[data-testid="connections-view"]').waitFor();
  await page.locator('#preview-banner').waitFor();
  if (await page.getByTestId('setup-close').isVisible()) await page.getByTestId('setup-close').click();
  assert.equal(await page.getByText('Not checked', { exact: true }).count(), 4);
  const config = await (await context.request.get(`${base}/api/config`)).json();
  assert.deepEqual(config.providers, {});
  assert.deepEqual(config.workspaceRoots, [path.join(previewHome, "empty-workspace")]);
  assert.deepEqual(fs.readdirSync(config.workspaceRoots[0]), []);
  assert.equal(config.killSwitch, true);
  assert.equal((await context.request.get(`${base}/api/setup/status`)).status(), 200);
  for (const route of ['/api/cli', '/api/setup/status?cli=1', '/api/models', '/api/files/read?path=secret', '/api/health/status', '/api/plugins/example/summary', '/pair?code=anything', '/server/config.ts', '/assets/../../package.json']) {
    assert.equal((await context.request.get(base + route)).status(), 403, route);
  }
  for (const route of ['/api/config', '/api/files/upload', '/api/sessions', '/api/chat', '/api/capture/ingest', '/api/webhooks/anything', '/login']) {
    assert.equal((await context.request.post(base + route, { data: {} })).status(), 403, route);
  }
  assert.equal((await context.request.get(`${base}/api/config`, { headers: { Origin: 'https://example.invalid' } })).status(), 403);
  assert.equal((await context.request.get(`${base}/`, { headers: { Host: 'example.invalid' } })).status(), 403);
  await page.getByRole('link', { name: /^Home/ }).click();
  await page.getByTestId('home-view').waitFor();
  await page.getByText('Start with a real connection', { exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.ok(await page.evaluate(() => document.querySelector("#root").getBoundingClientRect().top >= document.querySelector("#preview-banner").getBoundingClientRect().bottom), "banner must not cover navigation");
  await page.getByRole('button', { name: 'Connect an agent', exact: true }).click();
  await page.getByTestId('connections-view').waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.ok(await page.evaluate(() => document.querySelector("#root").getBoundingClientRect().top >= document.querySelector("#preview-banner").getBoundingClientRect().bottom), "banner must not cover navigation");
  await page.evaluate(() => localStorage.setItem('vault-studio.theme', 'light'));
  await page.reload();
  await page.getByTestId('connections-view').waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  assert.equal(fs.existsSync(ignoredHome), false, 'must ignore existing data-home environment override');
  if (process.env.VS_PREVIEW_SCREENSHOT) await page.screenshot({ path: process.env.VS_PREVIEW_SCREENSHOT });
  console.log('PASS: real empty state; exact loopback host/origin; auth; 9 blocked read paths; 7 blocked write paths; desktop/mobile/light UI; no page errors or external page requests; data-home override ignored.');
  await browser.close(); browser = undefined;
  const stopped = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Preview shutdown timeout')), 10000);
    child.once('exit', (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`Shutdown exit ${code}`)); });
  });
  child.send('preview-stop');
  await stopped;
  assert.equal(fs.existsSync(previewHome), false);
  console.log('PASS: graceful shutdown removed temporary preview state.');
} finally {
  await browser?.close();
  if (child && child.exitCode === null) child.kill();
  if (previewHome && fs.existsSync(previewHome)) fs.rmSync(previewHome, { recursive: true, force: true });
  fs.rmSync(scratch, { recursive: true, force: true });
}
