import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as F from '../lib/frontdesk.js';
import { renderChatMessage as render, formatFrontDeskReply } from '../lib/chat-format.js';

const EXE = [process.env.BROWSER_EXECUTABLE, '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => { try { return p && fs.existsSync(p); } catch { return false; } });
let pw = null; try { pw = await import('playwright'); } catch { /* not installed */ }

function extract(file) {
  const html = fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  const a = html.indexOf('function renderChatMessage(');
  const b = html.indexOf('\nfunction ', a + 10);
  assert.ok(a >= 0 && b > a, file + ' has the chat renderer');
  return html.slice(a, b).trim();
}

test('chat renderer escapes HTML before adding formatting', () => {
  const html = render('<img src=x onerror="alert(1)">\n\n- **<script>alert(2)<\/script>**\n- Tom & Jerry \'quoted\'');
  assert.equal(html, '<p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</p><ul><li><strong>&lt;script&gt;alert(2)&lt;/script&gt;</strong></li><li>Tom &amp; Jerry &#39;quoted&#39;</li></ul>');
  assert.equal(render('&lt;b&gt; &amp;'), '<p>&amp;lt;b&amp;gt; &amp;amp;</p>');
  assert.equal(render(null), '');
  assert.equal(render('**unfinished'), '<p>**unfinished</p>');
  assert.equal(render('empty **** here'), '<p>empty **** here</p>');
});

test('chat renderer shows line breaks, paragraphs and bullet lists', () => {
  assert.equal(render('First line\nSecond line\n\nNext paragraph'), '<p>First line<br>Second line</p><p>Next paragraph</p>');
  assert.equal(render('One\r\n\r\nTwo\rThree'), '<p>One</p><p>Two<br>Three</p>');
  assert.equal(render('We offer:\n- **CRM**\n- Chat\n- Funnels\n\nWhich one helps?'), '<p>We offer:</p><ul><li><strong>CRM</strong></li><li>Chat</li><li>Funnels</li></ul><p>Which one helps?</p>');
  assert.equal(render('Monday-Friday, -5 and -not a bullet'), '<p>Monday-Friday, -5 and -not a bullet</p>');
});

test('chat renderer links only HTTP and HTTPS URLs', () => {
  const html = render('Sign up:\nhttps://app.aidentify.site/signup?a=1&b=2.');
  assert.equal(html, '<p>Sign up:<br><a href="https://app.aidentify.site/signup?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">https://app.aidentify.site/signup?a=1&amp;b=2</a>.</p>');
  assert.match(render('- **https://example.com/a**'), /<li><strong><a href="https:\/\/example.com\/a"/);
  assert.match(render('(https://en.wikipedia.org/wiki/Foo_(bar))'), /href="https:\/\/en.wikipedia.org\/wiki\/Foo_\(bar\)"/);
  const bad = render('javascript:alert(1) data:text/html,hi ftp://example.com [click](javascript:alert(1)) https://');
  assert.doesNotMatch(bad, /<a /);
  const injected = render('https://example.com/"onmouseover="alert(1)><script>alert(2)<\/script>');
  assert.doesNotMatch(injected, /<script|onmouseover="alert/);
  assert.equal((injected.match(/<a /g) || []).length, 1);
});

test('Chief workplace and dashboard use the same safe renderer', () => {
  for (const file of ['index.html', 'clinic.html']) {
    assert.equal(extract(file), render.toString(), file + ' renderer matches the shared renderer');
  }
  const tick = '\x60';
  const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const md = new Function(index.match(/function renderChatMessage\([\s\S]*?\nfunction md\(t\)\{[\s\S]*?\n\}/)[0] + '\nreturn md;')();
  const html = md('#### Plan\nFirst\nsecond\n\n- **CRM**\n\n3. Third\n4. Fourth\n\n*Italic* and ' + tick + 'https://example.com/code' + tick + '\n\nhttps://app.aidentify.site/signup <img src=x>');
  assert.match(html, /^<h4>Plan<\/h4><p>First<br>second<\/p><ul><li><strong>CRM<\/strong><\/li><\/ul><ol start="3"><li>Third<\/li><li>Fourth<\/li><\/ol>/);
  assert.match(html, /<i>Italic<\/i> and <code>https:\/\/example.com\/code<\/code>/);
  assert.match(html, /<a href="https:\/\/app.aidentify.site\/signup"/);
  assert.match(html, /&lt;img src=x&gt;/);

  const clinic = fs.readFileSync(new URL('../clinic.html', import.meta.url), 'utf8');
  const a = clinic.indexOf('function renderChatMessage(');
  const end = clinic.indexOf('\nconst inr =', a);
  const chatMd = new Function(clinic.slice(a, end) + '\nreturn chatMd;')();
  assert.equal(chatMd('Hello\nthere\n\n- One\n- Two'), '<p>Hello<br>there</p><ul><li>One</li><li>Two</li></ul>');
  assert.match(chatMd('See https://example.com'), /^See <a href="https:\/\/example.com\/"/);
});

test('Front Desk prompt asks for short paragraphs and lists', () => {
  const system = F.frontDeskSystem();
  assert.match(system, /1 to 3 short paragraphs of 1 to 2 sentences each, separated by a blank line/);
  assert.ok(system.includes('Use "- " bullets for 3 or more features'));
  assert.match(system, /sign-up link on its own line/);
  assert.match(system, /No walls of text/);
  assert.match(system, /Do not use em dashes/);
  assert.doesNotMatch(system, /\u2014/);
});

test('website chat replies that arrive as dense text are split without changing their words', () => {
  assert.equal(formatFrontDeskReply('We capture leads. We draft replies. You approve each one. What do you need?'),
    'We capture leads. We draft replies.\n\nYou approve each one. What do you need?');
  assert.equal(formatFrontDeskReply('Start free at https://app.aidentify.site/signup. What kind of business do you run?'),
    'Start free at\n\nhttps://app.aidentify.site/signup\n\nWhat kind of business do you run?');
  const formatted = 'Here is what we offer:\n\n- CRM\n- Chat\n- Funnels\n\nhttps://app.aidentify.site/signup';
  assert.equal(formatFrontDeskReply(formatted), formatted);
  assert.equal(formatFrontDeskReply('We open at 9.30 am. Book here: https://example.com/book'), ['We open at 9.30 am. Book here:', 'https://example.com/book'].join('\n\n'));
});

test('the mobile chat widget displays formatted replies safely', { skip: (!EXE || !pw) && 'no browser', timeout: 60000 }, async () => {
  const token = 'b'.repeat(32);
  const long = 'https://app.aidentify.site/signup?source=' + 'x'.repeat(160) + '&campaign=chat';
  const messages = [
    { id: '1', dir: 'out', body: '**Welcome** to AIdentify.\nHow can we help?\n\nWe offer:\n- CRM\n- **Chat**\n- Funnels\n\n' + long },
    { id: '2', dir: 'in', body: '<svg onload="window.__xss=1"></svg>\n**my message**' },
  ];
  const browser = await pw.chromium.launch({ executablePath: EXE });
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 740 }, colorScheme: 'dark' });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.hostname !== 'widgets.example.test') return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><script src="/c/' + token + '.js"><\/script></body></html>' });
      if (url.pathname === '/c/' + token + '.js') return route.fulfill({ contentType: 'application/javascript', body: F.widgetScript(token, 'https://widgets.example.test', { name: 'AIdentify' }) });
      if (url.pathname === '/c/' + token + '/messages') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ messages: [], waiting: false }) });
      return route.abort();
    });
    await page.addInitScript(([token, messages]) => {
      localStorage.setItem('aidc-h-' + token, JSON.stringify(messages));
    }, [token, messages]);
    await page.goto('https://widgets.example.test/');
    await page.getByRole('button', { name: 'Open chat' }).click();
    const bubbles = page.locator('[data-aidentify-chat] .m');
    await bubbles.nth(1).waitFor({ state: 'visible' });
    const got = await bubbles.evaluateAll((els) => els.map((e) => {
      const cs = getComputedStyle(e);
      const p = e.querySelector('p');
      const a = e.querySelector('a');
      return {
        p: [...e.querySelectorAll('p')].map((x) => x.textContent),
        br: e.querySelectorAll('br').length,
        li: [...e.querySelectorAll('li')].map((x) => x.textContent),
        strong: [...e.querySelectorAll('strong')].map((x) => x.textContent),
        unsafe: e.querySelectorAll('svg,script,img').length,
        line: parseFloat(cs.lineHeight) / parseFloat(cs.fontSize),
        padding: parseFloat(cs.paddingTop),
        gap: p ? parseFloat(getComputedStyle(p).marginBottom) : 0,
        href: a && a.getAttribute('href'),
        listStyle: e.querySelector('ul') ? getComputedStyle(e.querySelector('ul')).listStyleType : null,
        width: e.clientWidth,
        scroll: e.scrollWidth,
        linkRight: a ? a.getBoundingClientRect().right : 0,
        right: e.getBoundingClientRect().right,
      };
    }));
    assert.deepEqual(got[0].li, ['CRM', 'Chat', 'Funnels']);
    assert.deepEqual(got[0].strong, ['Welcome', 'Chat']);
    assert.equal(got[0].br, 1);
    assert.equal(got[0].p.length, 3);
    assert.equal(got[0].listStyle, 'disc');
    assert.ok(got[0].line >= 1.49);
    assert.ok(got[0].padding >= 10);
    assert.ok(got[0].gap >= 8);
    assert.equal(got[0].href, long);
    assert.ok(got[0].scroll <= got[0].width, 'long URL stays inside the bubble');
    assert.ok(got[0].linkRight <= got[0].right);
    assert.equal(got[1].unsafe, 0);
    assert.equal(await bubbles.nth(1).locator('p').evaluate((p) => p.firstChild.textContent), '<svg onload="window.__xss=1"></svg>');
    assert.equal(await page.evaluate(() => window.__xss), undefined);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
