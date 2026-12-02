import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { localApp } from './support/local-app.mjs';

test('unit:e2e-fairshare-mobile-redesign-pinned opens Group settings across a visibility refresh', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fairshare-settings-'));
  const app = await localApp(directory);
  let browser;
  try {
    await app.start();
    browser = await chromium.launch({ executablePath: process.env.FAIRSHARE_CHROMIUM });
    const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(app.url, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByLabel('Display name').fill('Avery');
    await page.getByLabel('Email').fill('avery@example.test');
    await page.getByLabel('Password').fill('Fairshare browser password');
    await page.getByLabel('UPI ID').fill('avery@fictional');
    await page.getByRole('button', { name: 'Register' }).click();
    await page.getByLabel('Group name').fill('Coastal weekend');
    await page.getByRole('button', { name: 'Create group' }).click();

    const settings = page.getByRole('link', { name: 'Group settings' });
    await settings.scrollIntoViewIfNeeded();
    const groupPath = new URL(page.url()).pathname;
    const renamed = await page.request.patch(app.url + '/api' + groupPath, {
      headers: { origin: app.url }, data: { name: 'Coastal weekend update' }
    });
    assert.equal(renamed.status(), 200, await renamed.text());
    const box = await settings.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.evaluate(async () => {
      // Exercise the real visibility handler between the two halves of a click.
      const fetchGroup = window.fetch;
      await new Promise<void>(resolve => {
        window.fetch = async (...args) => {
          window.fetch = fetchGroup;
          const response = await fetchGroup(...args);
          const decode = response.json.bind(response);
          response.json = async () => {
            const group = await decode();
            // Let the application's promise continuations consume the group first.
            requestAnimationFrame(() => resolve());
            return group;
          };
          return response;
        };
        document.dispatchEvent(new Event('visibilitychange'));
      });
    });
    assert.equal(await page.getByRole('heading', { level: 1 }).textContent(), 'Coastal weekend update');
    await page.mouse.up();
    await page.getByRole('heading', { name: 'Group settings', exact: true }).waitFor();
  } finally {
    await browser?.close();
    await app.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
