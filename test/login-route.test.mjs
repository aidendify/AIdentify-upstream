import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ROOT, startServer } from './helpers.mjs';
import { PACK_PATHS, packForPath } from '../lib/clinic-packs.js';

const EXE = [process.env.BROWSER_EXECUTABLE, '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => p && fs.existsSync(p));
let pw = null; try { pw = await import('playwright'); } catch { /* not installed */ }

test('/login serves sign-in, old /Aesthetic links redirect permanently, and the aesthetic clinic has its own page', async () => {
  const s = await startServer({ RATE_LIMIT: 'off', AI_PROVIDER: 'mock', AI_MOCK: 'on' });
  try {
    const get = (p) => fetch(s.base + p, { redirect: 'manual' });
    const login = await get('/login?utm_source=email');
    assert.equal(login.status, 200);
    assert.match(await login.text(), /<title>Sign in \| AIdentify<\/title>/);
    for (const p of ['/Aesthetic', '/aesthetic', '/Aesthetic/', '/Aesthetic.html']) {
      const r = await get(p + '?utm_source=email&next=a%20b');
      assert.equal(r.status, 301, p);
      assert.equal(r.headers.get('location'), '/login?utm_source=email&next=a%20b', p);
    }
    for (const [from, to] of [
      ['/login/', '/login'], ['/signin', '/login'], ['/start', '/login'],
      ['/forgot-password', '/login#forgot'], ['/reset-password', '/login#forgot'],
      ['/register', '/signup'],
    ]) {
      const r = await get(from);
      assert.equal(r.status, 302, from);
      assert.equal(r.headers.get('location'), to, from);
    }
    assert.equal((await get('/signup')).status, 200);
    assert.equal((await get('/demo/aesthetic')).status, 200);
    assert.equal(PACK_PATHS.aesthetic, '/demo/aesthetic');
    assert.equal(packForPath('/demo/aesthetic'), 'aesthetic');
    assert.equal(packForPath('/login'), '');

    const v = JSON.parse(fs.readFileSync(ROOT + '/vercel.json', 'utf8'));
    assert.ok(!v.redirects.some((r) => r.source === '/login'));
    assert.ok(v.rewrites.some((r) => r.source === '/login' && r.destination === '/login.html'));
    assert.ok(v.redirects.some((r) => r.source === '/Aesthetic' && r.destination === '/login' && r.statusCode === 301));

    for (const f of ['home.html','home.js','pricing.html','privacy.html','terms.html','data-deletion.html','index.html','clinic.html','lib/authx.js','lib/pwreset.js']) {
      assert.doesNotMatch(fs.readFileSync(ROOT + '/' + f, 'utf8'), /\/Aesthetic/i, f);
    }
  } finally { await s.stop(); }
});

test('browser: sign-in, signup, password recovery, legacy fragments and aesthetic clinic page', { skip: (!EXE || !pw) && 'no browser', timeout: 60000 }, async () => {
  const s = await startServer({ RATE_LIMIT: 'off', AI_PROVIDER: 'mock', AI_MOCK: 'on' });
  const browser = await pw.chromium.launch({ executablePath: EXE });
  try {
    const errors = [];
    async function open(p) {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(s.base + p);
      await page.locator('.landing form').first().waitFor();
      return page;
    }
    const login = await open('/login?utm_source=email');
    assert.equal(new URL(login.url()).pathname, '/login');
    assert.equal(new URL(login.url()).search, '?utm_source=email');
    assert.equal(await login.title(), 'Sign in | AIdentify');
    await login.locator('form[data-act="auth"]').waitFor();
    assert.equal(await login.locator('.landing .dom[href^="/demo/aesthetic"]').count(), 1);

    const signup = await open('/login#signup');
    await signup.waitForFunction(() => document.querySelector('form[data-act="auth"] h1')?.textContent === 'Create your account');
    assert.equal(new URL(signup.url()).pathname, '/login');

    const forgot = await open('/login#forgot');
    await forgot.locator('form[data-act="forgot"]').waitFor();
    assert.equal(new URL(forgot.url()).pathname, '/login');

    const generic = await open('/signup');
    await generic.locator('#signup-industry').waitFor();
    assert.equal(new URL(generic.url()).pathname, '/signup');

    const oldForgot = await open('/Aesthetic#forgot');
    await oldForgot.locator('form[data-act="forgot"]').waitFor();
    assert.equal(new URL(oldForgot.url()).pathname, '/login');

    const reset = await open('/Aesthetic#as_reset=example');
    await reset.waitForFunction(() => [...document.querySelectorAll('h1')].some((h) => h.textContent === 'Set a new password'));
    assert.equal(new URL(reset.url()).pathname, '/login');

    const demo = await open('/demo/aesthetic');
    assert.equal(new URL(demo.url()).pathname, '/demo/aesthetic');
    assert.match(await demo.locator('.landing').innerText(), /Skin, hair and aesthetic clinic/);
    assert.match(await demo.title(), /Skin, hair and aesthetic clinic/);

    await demo.goto(s.base + '/login');
    await demo.locator('form[data-act="auth"]').waitFor();
    assert.equal(new URL(demo.url()).pathname, '/login');
    assert.equal(await demo.title(), 'Sign in | AIdentify');
    assert.doesNotMatch(await demo.locator('.landing .brand').innerText(), /Skin, hair and aesthetic clinic/);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await s.stop(); }
});
