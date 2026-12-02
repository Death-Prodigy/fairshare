import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { serveSites } from '../tests/support/serve-sites.mjs';

test('signed-out visitors can read the hosted privacy notice and start Google sign-in', { timeout: 80_000 }, async t => {
  let origin;
  if (process.env.TARGET_URL) {
    origin = new URL(process.env.TARGET_URL).origin;
    const health = await fetch(origin + '/healthz');
    if (health.headers.get('x-fairshare-runtime') !== 'sites-worker') {
      origin = (await readFile('dist/sites-target-' + new URL(origin).port, 'utf8')).trim();
    }
  } else {
    const directory = await mkdtemp(join(tmpdir(), 'fairshare-privacy-'));
    let server;
    t.after(async () => {
      await server?.close();
      await rm(directory, { recursive: true, force: true });
    });
    server = await serveSites(directory);
    origin = server.origin;
  }

  const health = await fetch(origin + '/healthz');
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('x-fairshare-runtime'), 'sites-worker');
  assert.equal(health.headers.get('x-fairshare-commit'), sha);

  const browser = await chromium.launch({ executablePath: process.env.FAIRSHARE_CHROMIUM });
  t.after(() => browser.close());
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ baseURL: origin, viewport: { width, height: 844 }, ignoreHTTPSErrors: true });
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    const notice = page.getByRole('main');
    const heading = notice.getByRole('heading', { name: 'Privacy notice' });
    const response = await page.goto('/privacy');
    assert.equal(response.status(), 200, 'public privacy route');
    assert.equal(new URL(page.url()).pathname, '/privacy');
    await heading.waitFor({ state: 'visible' });
    assert.ok(await fits(), 'notice fits viewport ' + width);
    for (const disclosure of [
      /Fairshare uses your Google account ID, email address and name to sign you in/i,
      /UPI ID is required/i,
      /phone number is optional/i,
      /members of your group can see its expenses and attached receipts/i,
      /account and group records in D1/i,
      /receipt images in R2/i,
      /under the Fairshare owner’s ChatGPT Sites account/i,
      /group members manually confirm UPI repayments/i,
      /to request a correction or deletion/i
    ]) {
      await notice.getByText(disclosure).waitFor({ state: 'visible' });
    }
    const contact = notice.getByRole('link', { name: 'shiv04539@gmail.com', exact: true });
    assert.equal(await contact.getAttribute('href'), 'mailto:shiv04539@gmail.com');
    await contact.waitFor({ state: 'visible' });

    await page.goto('/');
    const google = page.getByRole('link', { name: 'Continue with Google', exact: true });
    await google.waitFor({ state: 'visible' });
    assert.ok(await fits(), 'sign-in fits viewport ' + width);
    const privacy = page.locator('footer').getByRole('link', { name: 'Privacy notice', exact: true });
    await privacy.waitFor({ state: 'visible' });
    await privacy.click();
    await heading.waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).pathname, '/privacy');

    await page.goBack();
    await google.waitFor({ state: 'visible' });
    const authorization = await page.request.get(await google.getAttribute('href'), { maxRedirects: 0 });
    assert.equal(authorization.status(), 302);
    const destination = new URL(authorization.headers().location);
    assert.equal(destination.origin, 'https://accounts.google.com');
    assert.equal(destination.searchParams.get('scope'), 'openid email profile');

    const callback = new URL(destination.searchParams.get('redirect_uri'));
    callback.search = new URLSearchParams({ state: destination.searchParams.get('state'), error: 'access_denied' });
    const canceled = await page.request.get(callback.pathname + callback.search, {
      headers: { cookie: authorization.headers()['set-cookie'].split(';')[0] },
      maxRedirects: 0
    });
    assert.equal(canceled.status(), 303);
    await page.goto(canceled.headers().location);
    await page.getByText('Google sign-in was canceled.').waitFor({ state: 'visible' });
    await google.waitFor({ state: 'visible' });
    await privacy.waitFor({ state: 'visible' });
    await page.close();
  }
});
