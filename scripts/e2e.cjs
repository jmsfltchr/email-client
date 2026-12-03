const { _electron } = require('playwright');
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const SP = require('fs').mkdtempSync(path.join(require('os').tmpdir(), 'stillmail-e2e-'));
const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { console.log('FAIL', name, '\n   ', e.message.split('\n').slice(0, 6).join('\n    ')); process.exitCode = 1; } };
(async () => {
  const app = await _electron.launch({ executablePath: require(path.join(ROOT, 'node_modules/electron')), cwd: ROOT, args: ['.', '--demo', '--no-sandbox', '--no-pane-grow', `--user-data-dir=${SP}/ud`], colorScheme: process.env.DARK ? 'dark' : 'light' });
  const page = await app.firstWindow();
  const logs = [];
  // (the srcdoc message is Playwright's own probe of the sandboxed email frame, which correctly refuses scripts)
  page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !m.text().includes("'about:srcdoc' because the document's frame is sandboxed")) logs.push(`[${m.type()}] ${m.text()}`); });
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
  page.on('dialog', (d) => d.accept());
  await page.setViewportSize({ width: 1440, height: 920 });
  await page.waitForSelector('.section');
  console.log('screenshots in', SP);
  const shot = (n) => page.screenshot({ path: `${SP}/${n}${process.env.DARK ? '-dark' : ''}.png` });
  await page.screenshot({ path: `${SP}/home.png` });
  const topicLabels = () => page.$$eval('.topic > .row .path', (els) => els.map((e) => e.textContent));

  await step('People lists every conversation with a person, awaiting or not', async () => {
    const names = await page.$$eval('section[aria-label="People"] .who', (e) => e.map((x) => x.textContent));
    assert.deepStrictEqual(names, ['Priya Raman', 'Helen Rowan', 'Marcus Oyelaran', 'Tom Becker', 'Dana Whitfield', 'Jo Adeyemi', 'Sofia Lindqvist']);
    const mine = await page.$$eval('section[aria-label="People"] .who.mine', (e) => e.map((x) => x.textContent));
    assert.deepStrictEqual(mine, ['Tom Becker', 'Jo Adeyemi', 'Sofia Lindqvist'], 'where I wrote last');
    assert.match(await page.locator('section[aria-label="People"] .row', { hasText: 'Tom Becker' }).locator('.snip').textContent(), /^— You: /);
  });

  await step('unread dots: shown for unread mail, cleared by opening', async () => {
    const dots = (section) => page.locator(`section[aria-label="${section}"] .row:has(.unread) .who, section[aria-label="${section}"] .row:has(.unread) .subj`).allTextContents();
    assert.deepStrictEqual(await page.locator('section[aria-label="People"] .row:has(.unread) .who').allTextContents(), ['Priya Raman', 'Helen Rowan']);
    assert.equal(await page.locator('section[aria-label="Attention"] .row:has(.unread)').count(), 4);
    await page.screenshot({ path: `${SP}/unread.png` });
    await page.click('section[aria-label="People"] >> text=Helen Rowan');
    await page.waitForSelector('.reader iframe');
    assert.deepStrictEqual(await page.locator('section[aria-label="People"] .row:has(.unread) .who').allTextContents(), ['Priya Raman']);
    await page.keyboard.press('Escape');
  });

  await step('email images: protocol-relative, lazy and srcset-only pictures get a loadable address', async () => {
    const out = await page.evaluate(async () => {
      const { sanitizeEmailHtml } = await import('./util.mjs');
      const r = sanitizeEmailHtml('<img id="a" src="//cdn.example.com/a.png" loading="lazy"><img id="b" data-src="https://x.example/b.png"><img id="c" srcset="//x.example/c1.png 1x, https://x.example/c2.png 2x"><img id="d" src="data:image/png;base64,AAAA"><table background="//x.example/bg.png"></table>');
      const d = new DOMParser().parseFromString(r.html, 'text/html');
      return { remote: r.remoteImages, src: [...d.images].map((i) => i.getAttribute('src')), lazy: d.querySelector('[loading]') !== null, srcset: d.querySelector('[srcset]') !== null, bg: d.querySelector('table').getAttribute('background') };
    });
    assert.deepStrictEqual(out, { remote: true, src: ['https://cdn.example.com/a.png', 'https://x.example/b.png', 'https://x.example/c1.png', 'data:image/png;base64,AAAA'], lazy: false, srcset: false, bg: 'https://x.example/bg.png' });
  });

  await step('green arrow marks rows that new mail has moved up since you last looked', async () => {
    // (the demo starts as if you last looked six hours ago)
    const moved = (section) => page.locator(`section[aria-label="${section}"] .card > .row:has(.moved), section[aria-label="${section}"] .topic > .row:has(.moved)`);
    assert.deepStrictEqual(await moved('People').locator('.who').allTextContents(), ['Priya Raman'], 'her 5-hour-old message; not older ones, not ones I sent');
    assert.equal(await moved('Attention').count(), 2);
    const topics = await moved('Notifications').count();
    assert.ok(topics >= 2 && topics < await page.locator('.topic').count(), `${topics} topics moved`);
    // it sits beside the yellow flag dot
    const both = page.locator('.topic > .row', { hasText: 'Unusual activity on your card' });
    assert.deepStrictEqual([await both.locator('.flagdot').count(), await both.locator('.moved').count()], [1, 1]);
    // opening a row clears its arrow
    await page.click('section[aria-label="People"] >> text=Priya Raman');
    await page.waitForSelector('.reader iframe');
    assert.equal(await moved('People').count(), 0);
    await page.keyboard.press('Escape');
    // new mail arriving now marks its row; coming back after being away clears every mark
    const state = await page.evaluate(async () => {
      const { S, rebuild, notify } = await import('./store.mjs');
      const { advanceRank } = await import('../core/classify.mjs');
      const old = S.model.people.find((m) => m.peer.name === 'Dana Whitfield');
      const m = { ...old, id: 'fresh-dana', key: `${old.acct}:fresh-dana`, ts: Date.now() - 1000, subject: 'Re: Documents for signature', snippet: 'Any update?' };
      S.messages.set(m.key, m);
      rebuild();
      await new Promise((r) => setTimeout(r, 50));
      const after = [...document.querySelectorAll('section[aria-label="People"] .card > .row')].filter((r) => r.querySelector('.moved')).map((r) => r.querySelector('.who').textContent);
      const top = document.querySelector('section[aria-label="People"] .card > .row .who').textContent;
      S.messages.delete(m.key);
      S.user.rank = advanceRank(advanceRank(S.user.rank, 'leave', Date.now()), 'look', Date.now() + 6 * 60000);
      S.rankSeen = {};
      rebuild(); notify();
      await new Promise((r) => setTimeout(r, 50));
      return { after, top, cleared: document.querySelectorAll('.section .moved').length };
    });
    assert.deepStrictEqual(state, { after: ['Dana Whitfield'], top: 'Dana Whitfield', cleared: 0 });
  });

  await step('bump moves an item to the top and stops it fading; undo restores', async () => {
    const who = () => page.$$eval('section[aria-label="People"] .who', (e) => e.map((x) => x.textContent));
    const row = page.locator('section[aria-label="People"] .row', { hasText: 'Dana Whitfield' });
    assert.ok(await row.evaluate((el) => el.classList.contains('fading')));
    await row.hover(); await row.locator('text=Bump').click();
    assert.equal((await who())[0], 'Dana Whitfield');
    const top = page.locator('section[aria-label="People"] .row').first();
    assert.ok(await top.evaluate((el) => el.classList.contains('fresh')));
    assert.equal((await top.locator('.age.bumped').textContent()).trim(), '9d', 'bumped: the real age, as a pill, with no "waiting"');
    assert.equal(await top.locator('.age.bumped').evaluate((el) => getComputedStyle(el).color), 'rgb(185, 160, 255)');
    assert.equal(await top.locator('.moved').count(), 0, 'a bump is not a green arrow');
    assert.equal(await page.locator('.age', { hasText: 'waiting' }).count(), 0);
    await page.screenshot({ path: `${SP}/bump.png` });
    await page.click('.toast >> text=Undo');
    assert.equal((await who())[4], 'Dana Whitfield');
    const a = page.locator('section[aria-label="Attention"] .row').last();
    const subject = await a.locator('.subj').textContent();
    await a.hover(); await a.locator('text=Bump').click();
    assert.equal(await page.locator('section[aria-label="Attention"] .row').first().locator('.subj').textContent(), subject);
    await page.click('.toast >> text=Undo');
  });

  await step('open thread, body renders in sandboxed frame', async () => {
    await page.click('text=Marcus Oyelaran');
    await page.waitForSelector('.reader iframe');
    const frame = page.frameLocator('.reader iframe');
    await frame.locator('text=Wednesday 3pm works').waitFor();
    assert.equal(await page.locator('.reader .msg').count(), 3);
    assert.ok(await page.locator('.reader .att', { hasText: 'Brightwater-renewal-terms.pdf' }).count());
    await shot('reader');
  });

  await step('earlier messages are folded behind an ellipsis', async () => {
    const body = page.frameLocator('.reader iframe');
    const old = body.locator('text=Tuesday or Wednesday afternoon both work');
    assert.equal(await old.isVisible(), false, 'quoted history hidden');
    const height = () => page.locator('.reader iframe').evaluate((el) => el.getBoundingClientRect().height);
    const folded = await height();
    const overflow = () => page.locator('.reader iframe').evaluate((el) => { const r = el.contentDocument.documentElement; return r.scrollHeight - r.clientHeight; });
    assert.equal(await overflow(), 0, 'frame fits its content exactly when folded');
    await body.locator('.sm-quote-toggle').click();
    await old.waitFor({ state: 'visible' });
    await page.waitForFunction((h) => document.querySelector('.reader iframe').getBoundingClientRect().height > h + 80, folded);
    assert.equal(await overflow(), 0, 'and when unfolded');
    await body.locator('.sm-quote-toggle').click();
    assert.equal(await old.isVisible(), false);
    await page.waitForFunction((h) => Math.abs(document.querySelector('.reader iframe').getBoundingClientRect().height - h) < 2, folded);
    // the same for mail that pins its own page height
    const pinned = await page.locator('.reader iframe').evaluate(async (el, h) => {
      const d = el.contentDocument;
      d.documentElement.style.height = '100%'; d.body.style.height = '100%';
      d.querySelector('.sm-quote-toggle').click();
      const open = el.getBoundingClientRect().height;
      d.querySelector('.sm-quote-toggle').click();
      return [open > h + 80, Math.abs(el.getBoundingClientRect().height - h) < 2];
    }, folded);
    assert.deepStrictEqual(pinned, [true, true]);
    const inner = await page.locator('.reader iframe').evaluate((el) => {
      const root = el.contentDocument.documentElement;
      return [el.contentWindow.getComputedStyle(root).overflowY, root.scrollHeight <= root.clientHeight + 1];
    });
    assert.deepStrictEqual(inner, ['hidden', true], 'the message has no scrollbar of its own');
  });

  await step('ctrl/cmd+F finds text across the conversation', async () => {
    await page.locator('.reader-h h1').click();
    await page.keyboard.press('Control+f');
    await page.waitForSelector('.find input:focus');
    await page.keyboard.type('wednesday');
    await page.locator('.find-n', { hasText: '1 of 3' }).waitFor();
    assert.equal(await page.locator('.reader iframe').count(), 3, 'every message opened for searching');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.locator('.find-n', { hasText: '3 of 3' }).waitFor();
    const last = page.frameLocator('.reader iframe >> nth=2');
    await last.locator('text=Tuesday or Wednesday afternoon both work').waitFor({ state: 'visible' });
    const marks = await page.locator('.reader iframe >> nth=2').evaluate((el) => [el.contentWindow.CSS.highlights.get('find').size, el.contentWindow.CSS.highlights.get('find-current').size]);
    assert.deepStrictEqual(marks, [2, 1]);
    await page.screenshot({ path: `${SP}/find.png` });
    await page.fill('.find input', 'zzzz');
    await page.locator('.find-n', { hasText: 'No matches' }).waitFor();
    // the shortcut also works while the message itself has focus
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.find').count(), 0);
    assert.ok(await page.locator('.reader').isVisible());
    await last.locator('body').click();
    await page.keyboard.press('Meta+f');
    await page.waitForSelector('.find input');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.find').count(), 0);
    assert.ok(await page.locator('.reader').isVisible());
  });

  await step('light / dark reading theme, for plain and HTML mail', async () => {
    const bg = (n) => page.locator(`.reader iframe >> nth=${n}`).evaluate((el) => [getComputedStyle(el.contentDocument.body).backgroundColor, getComputedStyle(el.contentDocument.documentElement).filter]);
    assert.deepStrictEqual(await bg(2), ['rgb(30, 32, 36)', 'none']);
    await page.click('[aria-label="Reading theme"] >> text=Light');
    await page.waitForFunction(() => !document.querySelector('.paper.dark'));
    await page.waitForFunction(() => getComputedStyle(document.querySelectorAll('.reader iframe')[2].contentDocument.body).backgroundColor === 'rgb(255, 255, 255)');
    await page.click('[aria-label="Reading theme"] >> text=Dark');
    await page.waitForSelector('.paper.dark');
    // HTML mail: inverted page, folded quote
    await page.click('section[aria-label="People"] >> text=Priya Raman');
    const html = page.frameLocator('.reader iframe');
    await html.locator('text=staffing trade-off').waitFor();
    assert.equal(await html.locator('text=Draft roadmap attached').isVisible(), false);
    assert.match((await bg(0))[1], /invert\(1\)/);
    await page.screenshot({ path: `${SP}/dark-html.png` });
    await html.locator('.sm-quote-toggle').click();
    await html.locator('text=Draft roadmap attached').waitFor({ state: 'visible' });
    await page.click('section[aria-label="People"] >> text=Marcus Oyelaran');
    await page.waitForSelector('.reader iframe');
  });

  await step('reply all pre-fills recipients, subject, quote', async () => {
    await page.click('.reader-actions >> text=Reply all');
    await page.waitForSelector('.compose');
    assert.equal(await page.inputValue('.compose input[aria-label="To"]'), 'Marcus Oyelaran <marcus.oyelaran@brightwater.example>');
    assert.equal(await page.inputValue('.compose input[aria-label="Subject"]'), 'Re: Contract renewal terms');
    assert.match(await page.inputValue('.compose textarea'), /wrote:\n> Wednesday 3pm works/);
  });

  await step('cc/bcc, autocomplete, attachment, send with undo window', async () => {
    await page.click('.compose >> text=Cc Bcc');
    await page.fill('.compose input[aria-label="Cc"]', 'pri');
    await page.waitForSelector('.suggest');
    await page.keyboard.press('Enter');
    assert.match(await page.inputValue('.compose input[aria-label="Cc"]'), /Priya Raman <priya@fernhill.example>/);
    await page.fill('.compose input[aria-label="Bcc"]', 'archive@fernhill.example');
    await page.setInputFiles('.compose input[type=file]', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
    await page.waitForSelector('.compose .att >> text=notes.txt');
    await page.locator('.compose textarea').pressSequentially('Clause 4 is fine. ');
    await shot('compose');
    await page.click('.compose >> text=Send');
    await page.waitForSelector('.toast >> text=Sending');
    await page.waitForSelector('.toast >> text=Sent', { timeout: 9000 });
    const names = await page.$$eval('section[aria-label="People"] .who', (e) => e.map((x) => x.textContent));
    assert.equal(names[0], 'Marcus Oyelaran', 'the conversation moves to the top with my reply');
    assert.equal(await page.locator('section[aria-label="People"] .row').first().locator('.who.mine').count(), 1, 'and is no longer awaiting me');
    assert.equal(await page.locator('.reader .msg').count(), 4);
  });

  await step('forward carries attachments', async () => {
    await page.keyboard.press('Escape');
    await page.click('text=Dana Whitfield');
    await page.waitForSelector('.reader iframe');
    await page.click('.reader-actions >> text=Forward');
    await page.waitForSelector('.compose');
    assert.equal(await page.inputValue('.compose input[aria-label="Subject"]'), 'Fwd: Documents for signature');
    assert.equal(await page.locator('.compose .att').count(), 2);
    await page.click('.compose-h button');
  });

  await step('dismiss removes a conversation from People', async () => {
    await page.click('.reader-actions >> text=Dismiss');
    const names = await page.$$eval('section[aria-label="People"] .who', (e) => e.map((x) => x.textContent));
    assert.ok(!names.includes('Dana Whitfield'));
    await page.click('.reader-top >> [title^="Close"]');
  });

  await step('attention: dismiss + never flag topic + mark important', async () => {
    const before = await page.locator('section[aria-label="Attention"] .row').count();
    assert.equal(before, 8);
    const row = page.locator('section[aria-label="Attention"] .row', { hasText: 'Failed: fernhill/api#8911' });
    await row.hover(); await row.locator('text=Never flag topic').click();
    assert.equal(await page.locator('section[aria-label="Attention"] .row').count(), 6);
    const r2 = page.locator('section[aria-label="Attention"] .row', { hasText: 'Rachel Okafor' });
    await r2.hover(); await r2.locator('text=Person').click();
    const names = await page.$$eval('section[aria-label="People"] .who', (e) => e.map((x) => x.textContent));
    assert.ok(names.includes('Rachel Okafor'));
  });

  await step('People and Attention have their own time tabs', async () => {
    const who = () => page.$$eval('section[aria-label="People"] .who', (e) => e.map((x) => x.textContent));
    const attn = () => page.locator('section[aria-label="Attention"] .row').count();
    const before = [await who(), await attn()];
    await page.click('[aria-label="People period"] >> text=24h');
    assert.ok((await who()).length < before[0].length && (await who()).length > 0);
    assert.equal(await attn(), before[1], 'tabs are independent');
    // "Show older" moves the People tabs to the next longer period, one step at a time
    const tab = () => page.locator('[aria-label="People period"] button[aria-pressed="true"]').textContent();
    const more = page.locator('section[aria-label="People"] .more');
    const seen = [];
    for (let i = 0; i < 6 && await more.count(); i++) {
      const label = (await more.textContent()).trim();
      const n = (await who()).length;
      await more.click();
      seen.push(`${label} -> ${await tab()}`);
      assert.ok((await who()).length >= n);
    }
    assert.deepStrictEqual(seen, ['Show older: last 3d -> 3d', 'Show older: last 7d -> 7d', 'Show older: last 30d -> 30d', 'Show older: last 90d -> 90d']);
    assert.equal(await more.count(), 0, 'offered only while something older exists');
    assert.equal(await page.locator('[aria-label="People period"] button', { hasText: 'All' }).count(), 1, 'People can also be set to all time');
    assert.equal((await who()).length, before[0].length + 2, 'everything, including the two conversations older than 30 days');
    assert.equal(await page.locator('[aria-label="Attention period"] button', { hasText: 'All' }).count(), 0);
    await page.click('[aria-label="Attention period"] >> text=24h');
    const day = await attn();
    assert.ok(day > 0 && day < before[1], `${day} < ${before[1]}`);
    await page.screenshot({ path: `${SP}/tabs.png` });
    await page.click('[aria-label="People period"] >> text=30d');
    await page.click('[aria-label="Attention period"] >> text=30d');
    assert.match(await more.textContent(), /Show older: last 90d/);
    assert.deepStrictEqual([(await who()).length, await attn()], [before[0].length, before[1]]);
  });

  await step('period selector changes topic list', async () => {
    const n7 = (await topicLabels()).length;
    await page.click('section[aria-label="Notifications"] .seg >> text=24h');
    const n1 = (await topicLabels()).length;
    await page.click('section[aria-label="Notifications"] .seg >> text=30d');
    const n30 = (await topicLabels()).length;
    assert.ok(n1 < n7 && n7 < n30, `${n1} < ${n7} < ${n30}`);
    await page.click('section[aria-label="Notifications"] .seg >> text=7d');
  });

  await step('notifications are ordered by latest email; a topic can be bumped to the top', async () => {
    const ages = () => page.$$eval('.topic > .row .age', (els) => els.map((e) => e.title));
    const sorted = (list) => list.every((t, i) => i === 0 || new Date(list[i - 1]) >= new Date(t));
    assert.ok(sorted(await ages()), 'newest first');
    assert.equal(await page.locator('.handle').count(), 0, 'no drag handles');
    const before = await topicLabels();
    const row = page.locator('.topic').nth(5).locator('> .row');
    await row.hover(); await row.locator('text=Bump').click();
    let after = await topicLabels();
    assert.equal(after[0], before[5]);
    assert.deepStrictEqual(after.slice(1, 6), before.slice(0, 5), 'the rest keep their order');
    assert.equal(await page.locator('.topic').first().locator('.age.bumped').count(), 1);
    // it stays when the window shrinks past its mail, and Undo puts it back
    const top = after[0];
    await page.click('[aria-label="Notifications period"] >> text=24h');
    assert.equal((await topicLabels())[0], top);
    await page.click('[aria-label="Notifications period"] >> text=7d');
    await page.locator('.topic').first().locator('> .row').hover();
    await page.locator('.topic').first().locator('> .row >> text=Bump').click();
    await page.click('.toast >> text=Undo');
    after = await topicLabels();
    assert.equal(after[0], top, 'undo of a second bump keeps the first');
    // the same row component everywhere: every home row ends with Bump then its dismiss action
    const tails = await page.$$eval('.section .card > .row .row-actions, .section .card > .topic > .row .row-actions', (els) => els.map((el) => [...el.querySelectorAll('button')].slice(-2).map((b) => b.textContent)[0]));
    assert.ok(tails.length > 10 && tails.every((t) => t === 'Bump'), tails.join(','));
  });

  await step('expand topic shows messages; flag escalates to Attention', async () => {
    const t = page.locator('.topic', { hasText: 'Payout of' });
    await t.locator('> .row').click();
    const first = t.locator('.topic-body .row').first();
    await first.hover(); await first.locator('text=Flag').click();
    await page.locator('section[aria-label="Attention"] .reason', { hasText: 'Flagged by you' }).waitFor();
    await shot('home2');
  });

  await step('account tag filter', async () => {
    await page.click('.chips >> text=Personal');
    const dots = await page.$$eval('section[aria-label="People"] .who', (e) => e.map((x) => x.textContent));
    assert.deepStrictEqual(dots, ['Helen Rowan', 'Jo Adeyemi']);
    const labels = await topicLabels();
    assert.ok(labels.length > 0 && labels.every((l) => !/Github|Circleci|Stripe/.test(l)));
    await page.click('.chips >> text=Personal');
  });

  await step('hierarchical tag filter (org + topic multi-select)', async () => {
    await page.locator('.node', { hasText: 'Github' }).locator('input').check();
    let labels = await topicLabels();
    assert.ok(labels.length > 0 && labels.every((l) => l.startsWith('Github')), labels.join('|'));
    await page.locator('.node', { hasText: 'Stripe' }).locator('.tw').click();
    await page.locator('.node.l1', { hasText: 'billing' }).locator('.tw').click();
    await page.locator('.node.l2', { hasText: 'Payout of' }).locator('input').check();
    labels = await topicLabels();
    assert.ok(labels.some((l) => l.includes('Payout of')) && labels.every((l) => /^Github|Payout of/.test(l)), labels.join('|'));
    await shot('filtered');
    await page.click('.filters-on >> text=Clear all');
  });

  await step('search: domain then address facets, text query', async () => {
    await page.keyboard.press('/');
    await page.waitForSelector('.search');
    await page.fill('input[aria-label="Filter senders"]', 'git');
    await page.locator('[aria-label="Domains"] .facet', { hasText: 'github.com' }).click();
    const addrs = await page.$$eval('[aria-label="Addresses"] .facet', (e) => e.map((x) => x.title));
    assert.deepStrictEqual(addrs.sort(), ['noreply@github.com', 'notifications@github.com']);
    await page.locator('[aria-label="Addresses"] .facet[title="noreply@github.com"]').click();
    const n = await page.locator('.result').count();
    assert.equal(n, 8);
    await page.fill('input[aria-label="Search text"]', 'ssh key');
    assert.equal(await page.locator('.result').count(), 1);
    await shot('search');
    await page.locator('.result').first().click();
    await page.waitForSelector('.reader iframe');
    await page.frameLocator('.reader iframe').locator('text=deploy-laptop').waitFor();
    await shot('search-reader');
  });

  await step('links open in the browser pane; cmd-click and the button use the system browser', async () => {
    const server = require('http').createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end(req.url === '/two' ? '<title>Second page</title><h1>Two</h1>' : '<title>Local test page</title><h1>One</h1><a id="next" target="_blank" href="/two">next</a>');
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
    const base = `http://127.0.0.1:${server.address().port}`;
    await app.evaluate(({ shell }) => { global.__opened = []; shell.openExternal = async (u) => { global.__opened.push(u); }; });
    const opened = () => app.evaluate(() => global.__opened);
    const link = page.frameLocator('.reader iframe').locator('a', { hasText: 'Review keys' });
    await link.evaluate((a, href) => { a.href = href; }, `${base}/one`);

    await link.click({ modifiers: ['Meta'] });
    assert.deepStrictEqual(await opened(), [`${base}/one`]);
    assert.equal(await page.locator('.web').count(), 0, 'cmd-click does not open the pane');

    await link.click();
    await page.waitForSelector('.web webview');
    await page.locator('.web-url', { hasText: 'Local test page' }).waitFor();
    assert.match(await page.locator('.web-url b').textContent(), /^127\.0\.0\.1:/);
    // the address box shows site and title; under the pointer it shows the full address, and a click copies it
    assert.ok(await page.locator('.web-url .pretty').isVisible());
    assert.ok(!(await page.locator('.web-url .raw').isVisible()));
    await page.hover('.web-url');
    assert.equal(await page.locator('.web-url .raw .addr').textContent(), `${base}/one`);
    assert.ok(!(await page.locator('.web-url .pretty').isVisible()));
    await app.evaluate(({ clipboard }) => clipboard.writeText('nothing yet'));
    await page.click('.web-url');
    await page.locator('.web-url .copy', { hasText: 'Copied' }).waitFor();
    assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), `${base}/one`);
    await shot('address-copy');
    await page.mouse.move(5, 5);
    assert.deepStrictEqual(await opened(), [`${base}/one`], 'plain click stays in the app');
    assert.ok(await page.locator('.reader').isVisible(), 'reader stays beside the page');
    await page.screenshot({ path: `${SP}/web.png` });

    // a target=_blank link inside the page loads in the same pane, and Back returns
    await app.evaluate(async ({ webContents }) => {
      const wc = webContents.getAllWebContents().find((c) => c.getType() === 'webview');
      await wc.executeJavaScript('document.getElementById("next").click()', true);
    });
    await page.locator('.web-url', { hasText: 'Second page' }).waitFor();
    await page.click('.web-bar >> [aria-label="Back"]');
    await page.locator('.web-url', { hasText: 'Local test page' }).waitFor();

    await page.click('.web-bar >> text=Open in default browser');
    assert.deepStrictEqual(await opened(), [`${base}/one`, `${base}/one`]);
    const prefs = await app.evaluate(({ webContents }) => {
      const wc = webContents.getAllWebContents().find((c) => c.getType() === 'webview');
      const p = wc.getLastWebPreferences();
      return { node: p.nodeIntegration, iso: p.contextIsolation, sandbox: p.sandbox, preload: p.preload || null };
    });
    assert.deepStrictEqual(prefs, { node: false, iso: true, sandbox: true, preload: null });
    await page.locator('.reader-h h1').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.web').count(), 0);
    assert.ok(await page.locator('.reader').isVisible(), 'Esc closes the page first, not the message');
    } finally { server.closeAllConnections(); server.close(); }
  });

  await step('Outlook-style replies fold from the From/Sent/To/Subject block', async () => {
    const out = await page.evaluate(async () => {
      const { sanitizeEmailHtml } = await import('./util.mjs');
      const outlook = `<div class="WordSection1"><p class="MsoNormal">Hi James</p><p class="MsoNormal">Please do not hesitate to correct/improve.</p><p class="MsoNormal">&nbsp;</p>
        <div><div style="border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0cm 0cm 0cm"><p class="MsoNormal"><b>From:</b> James Fletcher &lt;james@x.example&gt; <br><b>Sent:</b> 04 November 2026 15:21<br><b>To:</b> Robert Charlton &lt;robert@y.example&gt;<br><b>Cc:</b> Rupert L &lt;r@z.example&gt;<br><b>Subject:</b> RE: Etchpad user legals</p></div></div>
        <p class="MsoNormal">&nbsp;</p><p class="MsoNormal">Hi Robert,</p><p class="MsoNormal">Broader question first:</p>
        <div><div style="border-top:solid #E1E1E1 1.0pt"><p class="MsoNormal"><b>From:</b> Robert<br><b>Sent:</b> 21 October 2026 17:04<br><b>To:</b> James<br><b>Subject:</b> Etchpad user legals</p></div></div><p>Oldest text</p></div>`;
      const look = (src, opts) => {
        const d = new DOMParser().parseFromString(sanitizeEmailHtml(src, opts).html, 'text/html');
        const q = d.querySelector('.sm-quote');
        return { shown: d.body.textContent.replace(q ? q.textContent : '', '').replace(/\s+/g, ' ').trim(), hidden: q ? q.textContent.replace(/\s+/g, ' ').trim().slice(0, 40) : null, toggles: d.querySelectorAll('.sm-quote-toggle').length };
      };
      return {
        outlook: look(outlook),
        forward: look(outlook, { forward: true }),
        onlyQuote: look('<div><b>From:</b> A<br><b>Sent:</b> Monday<br><b>To:</b> B<br><b>Subject:</b> x</div><p>body</p>'),
        prose: look('<p>From: the station, walk north. Date: any. It is a long way and the subject: of much debate.</p><p>More text here.</p>'),
        apple: look('<div>Sure, see you then.</div><div>On 3 Nov 2026, at 10:02, Ann Lee &lt;a@x.example&gt; wrote:</div><blockquote>Are you free?</blockquote>'),
      };
    });
    assert.deepStrictEqual(out.outlook, { shown: 'Hi JamesPlease do not hesitate to correct/improve. •••', hidden: 'From: James Fletcher <james@x.example> S', toggles: 1 });
    assert.equal(out.forward.hidden, null, 'forwards stay open');
    assert.equal(out.onlyQuote.hidden, null, 'a message that is only a quote stays open');
    assert.equal(out.prose.hidden, null);
    assert.deepStrictEqual([out.apple.shown, out.apple.hidden], ['Sure, see you then.•••', 'On 3 Nov 2026, at 10:02, Ann Lee <a@x.ex']);
  });

  await step('long conversations open on the newest message with earlier ones tucked away', async () => {
    await page.locator('.col-h', { hasText: 'Domain' }).locator('text=Clear').click();
    await page.fill('input[aria-label="Filter senders"]', 'sofia');
    await page.fill('input[aria-label="Search text"]', 'perfect, thank you');
    await page.locator('.result').first().click();
    await page.locator('.earlier', { hasText: '6 earlier messages' }).waitFor();
    assert.equal(await page.locator('.reader .msg').count(), 1);
    await page.frameLocator('.reader iframe').locator('text=Perfect, thank you').waitFor();
    await page.click('.earlier');
    assert.equal(await page.locator('.reader .msg').count(), 7);
    // scrolling with the pointer over a message body moves the whole pane, never the message inside itself
    for (let i = 0; i < 6; i++) await page.locator('.reader .msg-h').nth(i).click();
    await page.waitForFunction(() => document.querySelectorAll('.reader iframe').length === 7 && [...document.querySelectorAll('.reader iframe')].every((f) => f.contentDocument?.body?.textContent));
    const pane = page.locator('.reader-body');
    await pane.evaluate((el) => { el.scrollTop = 0; });
    assert.ok(await pane.evaluate((el) => el.scrollHeight > el.clientHeight + 100), 'conversation is taller than the pane');
    const box = await page.locator('.reader iframe').nth(1).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 240);
    await page.waitForFunction(() => document.querySelector('.reader-body').scrollTop > 100);
    const innerMoved = await page.locator('.reader iframe').evaluateAll((els) => els.some((el) => el.contentDocument.documentElement.scrollTop > 0 || el.contentDocument.body.scrollTop > 0));
    assert.equal(innerMoved, false);
    // from the home view a thread opens on its latest unread message
    const landed = await page.evaluate(async () => {
      const { S, openMessage } = await import('./store.mjs');
      const priya = S.model.people.find((m) => m.from.name === 'Priya Raman');
      delete S.user.read[priya.key];
      const first = S.model.threads.get(`${priya.acct}:${priya.threadId}`)[0];
      openMessage(first);
      return [S.open.scrollTo === priya.key, S.open.unread.length, S.open.key === first.key];
    });
    assert.deepStrictEqual(landed, [true, 1, true]);
    await page.frameLocator('.reader iframe >> nth=1').locator('text=staffing trade-off').waitFor();
    assert.equal(await page.locator('.reader iframe').count(), 2, 'the clicked message and the unread one are open');
    await page.keyboard.press('Escape');
  });

  await step('rule editor defines regex topic', async () => {
    await page.click('.nav >> text=Focus');
    await page.keyboard.press('Escape');
    const t = page.locator('.topic', { hasText: 'Success:' });
    await t.locator('> .row').click();
    await t.locator('text=Define topic by pattern').click();
    await page.waitForSelector('.dialog');
    await page.fill('.dialog input.mono', '^(Success|Failed): ');
    await page.fill('.dialog input >> nth=0', 'Build results');
    await shot('rule');
    await page.click('.dialog >> text=Add topic');
    const labels = await topicLabels();
    assert.ok(labels.some((l) => l.includes('Build results')), labels.join('|'));
    assert.ok(!labels.some((l) => l.includes('Success:')));
  });

  await step('one topic for this sender, and back', async () => {
    await page.click('.nav >> text=Focus');
    const count = async () => (await topicLabels()).filter((l) => l.startsWith('Harbourbank')).length;
    assert.ok(await count() > 1);
    const t = page.locator('.topic', { hasText: 'You spent' });
    await t.locator('> .row').click();
    await t.locator('text=One topic for this sender').click();
    const labels = (await topicLabels()).filter((l) => l.startsWith('Harbourbank'));
    assert.deepStrictEqual(labels, ['Harbourbank›alerts›all mail']);
    await page.locator('.topic', { hasText: 'all mail' }).filter({ hasText: 'Harbourbank' }).locator('text=Split this sender by subject').click();
    assert.ok(await count() > 1);
  });

  await step('dismiss a topic until new mail arrives on it', async () => {
    await page.click('.nav >> text=Focus');
    const slack = () => page.locator('.topic', { hasText: 'unread messages in Fernhill' });
    assert.equal(await slack().count(), 1);
    await slack().locator('> .row').hover();
    await slack().locator('> .row >> text=Dismiss').click();
    assert.equal(await slack().count(), 0);
    await page.click('.toast >> text=Undo');
    assert.equal(await slack().count(), 1);
    await slack().locator('> .row').hover();
    await slack().locator('> .row >> text=Dismiss').click();
    await page.click('section[aria-label="Notifications"] .seg >> text=90d');
    assert.equal(await slack().count(), 0, 'stays dismissed in every period');
    // it is listed under "Show dismissed", greyed out, and can be restored from there
    const notif = page.locator('section[aria-label="Notifications"]');
    await notif.locator('.more', { hasText: 'Show dismissed' }).click();
    const hidden = notif.locator('.topic', { hasText: 'unread messages in Fernhill' });
    assert.equal(await hidden.count(), 1);
    assert.ok(await hidden.locator('> .row').evaluate((el) => el.classList.contains('old')));
    await hidden.locator('> .row').hover();
    assert.deepStrictEqual(await hidden.locator('> .row .row-actions button').allTextContents(), ['Restore']);
    await page.screenshot({ path: `${SP}/dismissed.png` });
    await hidden.locator('> .row >> text=Restore').click();
    assert.equal(await notif.locator('.more', { hasText: 'dismissed' }).count(), 0, 'nothing left to show');
    assert.ok(await slack().locator('> .row').evaluate((el) => !el.classList.contains('old')), 'back in the list');
    await slack().locator('> .row').hover();
    await slack().locator('> .row >> text=Dismiss').click();
    // a new email on the topic brings it back, showing only the new one
    await page.evaluate(async () => {
      const { S, rebuild } = await import('./store.mjs');
      const old = [...S.messages.values()].find((m) => m.from.addr === 'no-reply@slack.com');
      const m = { ...old, id: 'fresh1', key: `${old.acct}:fresh1`, threadId: 'tfresh1', ts: Date.now(), subject: 'You have 3 unread messages in Fernhill' };
      S.messages.set(m.key, m);
      rebuild();
    });
    await slack().waitFor();
    assert.equal(await slack().locator('.count').count(), 0, 'only the new message is listed');
    assert.match(await slack().locator('.age').textContent(), /now/);
    await page.click('section[aria-label="Notifications"] .seg >> text=7d');
  });

  await step('unsubscribe is offered where a message allows it, and only acts after confirmation', async () => {
    const sent = () => page.evaluate(() => window.__demoUnsubscribed || []);
    const openFrom = async (addr) => {
      await page.click('.nav >> text=Search');
      await page.fill('input[aria-label="Search text"]', '');
      await page.fill('input[aria-label="Filter senders"]', addr);
      await page.locator('.result').first().click();
    };
    await openFrom('offers@peakline.example');
    await page.locator('.reader .unsub').waitFor();
    await page.click('.reader .unsub');
    await page.locator('.unsub-confirm', { hasText: 'Sends an unsubscribe request to peakline.example' }).waitFor();
    assert.deepStrictEqual(await sent(), [], 'nothing happens before confirming');
    await page.screenshot({ path: `${SP}/unsubscribe.png` });
    await page.click('.unsub-confirm >> text=Cancel');
    assert.equal(await page.locator('.unsub-confirm').count(), 0);
    assert.deepStrictEqual(await sent(), []);
    await page.click('.reader .unsub');
    await page.click('.unsub-confirm >> text=Yes, unsubscribe');
    await page.locator('.reader .unsub', { hasText: 'Unsubscribe requested' }).waitFor();
    assert.deepStrictEqual(await sent(), ['https://peakline.example/u/abc123']);
    // a sender with only a footer link: confirming opens their page in the browser pane
    await openFrom('notifications@github.com');
    await page.locator('.reader .unsub').waitFor();
    await page.click('.reader .unsub');
    await page.locator('.unsub-confirm', { hasText: 'Opens the unsubscribe page at example.com' }).waitFor();
    assert.equal(await page.locator('.web').count(), 0);
    await page.click('.unsub-confirm >> text=Yes, unsubscribe');
    await page.waitForSelector('.web');
    assert.equal(await page.evaluate(async () => (await import('./store.mjs')).S.web.url), 'https://example.com/unsubscribe');
    // people do not get the action
    await page.locator('.reader-h h1').click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.click('.nav >> text=Focus');
    await page.click('section[aria-label="People"] >> text=Helen Rowan');
    await page.waitForSelector('.reader iframe');
    assert.equal(await page.locator('.reader .unsub').count(), 0);
    await page.keyboard.press('Escape');
  });

  await step('testers: people from Notion, tags, links per platform, conversations in a signed-in pane', async () => {
    const T = () => page.evaluate(async () => { const t = (await import('./store.mjs')).S.testers; return { active: t.active, chats: t.chats, sel: t.sel, n: t.rows.length }; });
    await page.keyboard.press('t');
    await page.waitForSelector('.t-list .row');
    assert.deepStrictEqual(await page.locator('.t-list .who').allTextContents(), ['Dana Whitfield', 'Marcus Oyelaran', 'Priya Raman', 'Tomás Lindqvist']);
    // tag filter and text filter
    await page.locator('.t-tags .tag', { hasText: 'found a bug' }).click();
    assert.deepStrictEqual(await page.locator('.t-list .who').allTextContents(), ['Marcus Oyelaran']);
    await page.click('.t-tags >> text=Clear');
    await page.fill('[aria-label="Find a person"]', 'hotel wifi');
    assert.deepStrictEqual(await page.locator('.t-list .who').allTextContents(), ['Marcus Oyelaran']);
    await page.fill('[aria-label="Find a person"]', '');
    // details: add a tag (a new one) and a link; both show on the row
    const row = page.locator('.t-list .row', { hasText: 'Priya Raman' });
    await row.click();
    await page.waitForSelector('.t-detail');
    assert.equal(await page.locator('.t-detail .t-link').count(), 3);
    await page.fill('[aria-label="Add to Tags"]', 'night owl');
    await page.press('[aria-label="Add to Tags"]', 'Enter');
    await row.locator('.tag', { hasText: 'night owl' }).waitFor();
    await page.fill('.t-linkform [aria-label="Conversation link or email address"]', 'not a link');
    assert.ok(await page.locator('.t-linkform button:text-is("Add")').isDisabled());
    await page.fill('.t-linkform [aria-label="Conversation link or email address"]', 'https://discord.com/channels/@me/42');
    await page.fill('.t-linkform [aria-label="Label"]', 'DM');
    await page.click('.t-linkform button:text-is("Add")');
    await page.locator('.t-detail .t-link', { hasText: 'Discord' }).waitFor();
    assert.deepStrictEqual(await row.locator('.plat').allTextContents(), ['SL', '@', 'IG', 'DC']);
    await shot('testers');
    // a conversation opens in the chat profile, beside the list; another platform gets its own pane
    await page.locator('.t-detail .t-link .open', { hasText: 'Slack' }).click();
    await page.waitForSelector('.chat-stack webview');
    assert.equal(await page.locator('.chat-stack webview').getAttribute('partition'), 'persist:stillmail-chat');
    assert.deepStrictEqual((await T()).chats.slack.url, 'https://app.slack.com/client/T0FERNHILL/D0PRIYA');
    await page.locator('.t-list .row', { hasText: 'Marcus' }).locator('.plat-btn').first().click();
    assert.equal((await T()).active, 'discord');
    assert.equal(await page.locator('.chat-stack webview').count(), 2);
    assert.equal(await page.locator('.chat-panes .web.off').count(), 1);
    await shot('testers-chat');
    // panes stay alive across tabs
    await page.click('.nav >> text=Focus');
    await page.waitForSelector('section[aria-label="People"]');
    assert.equal(await page.locator('.chat-stack webview').count(), 2);
    assert.equal(await page.locator('.testers.off').count(), 1);
    await page.click('.nav >> text=Testers');
    assert.equal(await page.locator('.testers.off').count(), 0);
    // email opens the latest mail with that person in the reader, and the chat steps aside
    await page.locator('.t-list .row', { hasText: 'Priya Raman' }).locator('.plat-btn', { hasText: '@' }).click();
    await page.waitForSelector('.reader iframe');
    assert.equal(await page.locator('.chat-stack.off').count(), 1);
    await page.locator('.reader-h h1').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.chat-stack.off').count(), 0);
    // closing a page leaves its tab in place, unloaded; hiding the browser gives the list its room back
    await page.locator('.chat-panes .web:not(.off) [aria-label^="Close"]').click();
    await page.waitForSelector('.chat-empty');
    assert.equal(await page.locator('.chat-tabs .chat-tab').count(), 5);
    await page.locator('.chat-tabs .chat-tab:not(.idle)').click();
    await page.locator('.chat-panes .web:not(.off) [aria-label^="Close"]').click();
    assert.equal(await page.locator('.chat-stack webview').count(), 0);
    await page.click('[aria-label="Hide browser"]');
    assert.equal(await page.locator('.chat-stack').count(), 0);
    // add and remove a person
    await page.fill('[aria-label="Add a person"]', 'Zed Tester');
    await page.press('[aria-label="Add a person"]', 'Enter');
    await page.locator('.t-list .row.sel', { hasText: 'Zed Tester' }).waitFor();
    await page.click('.t-foot >> text=Remove');
    await page.locator('.toast', { hasText: 'Notion trash' }).waitFor();
    assert.equal((await T()).n, 4);
    await page.click('.toast >> text=Undo');
    await page.locator('.t-list .row', { hasText: 'Zed Tester' }).waitFor();
  });

  await step('testers: the list follows the browser pane; an unknown conversation can be added or linked', async () => {
    // (the pane reports each page it lands on; here the reports are made directly, as the demo cannot sign in anywhere)
    const land = (platform, url, title = '') => page.evaluate(async ([p, u, t]) => (await import('./testers.mjs')).onLocation(p, { url: u, title: t }), [platform, url, title]);
    const state = () => page.evaluate(async () => { const t = (await import('./store.mjs')).S.testers; return { sel: t.rows.find((r) => r.id === t.sel)?.name ?? null, active: t.active, links: t.rows.map((r) => [r.name, r.links.length]) }; });
    await page.keyboard.press('t');
    await page.waitForSelector('.t-list .row');
    // start from an inbox: nobody is selected by it
    // the browser opens with a tab per service and nothing loaded
    await page.click('.t-browse');
    await page.waitForSelector('.chat-empty');
    assert.deepStrictEqual(await page.locator('.chat-tabs .chat-tab.idle').allTextContents(), ['IGInstagram', 'DCDiscord', 'SLSlack', 'TMTeams', 'INLinkedIn']);
    assert.equal(await page.locator('.chat-stack webview').count(), 0);
    await shot('testers-browser');
    await page.locator('.chat-tabs .chat-tab', { hasText: 'Discord' }).click();
    await page.waitForSelector('.chat-stack webview');
    assert.equal(await page.locator('.chat-stack webview').count(), 1);
    assert.equal(await page.locator('.chat-tabs .chat-tab.idle').count(), 4);
    assert.equal((await state()).active, 'discord');
    assert.equal(await page.locator('.t-unlinked').count(), 0);
    // moving to a linked conversation (even a message inside it) opens its person
    await land('discord', 'https://discord.com/channels/300000000000000001/300000000000000002/77', 'Discord | #alpha-feedback');
    await page.locator('.t-detail .t-name').waitFor();
    assert.equal((await state()).sel, 'Marcus Oyelaran');
    // an unknown conversation offers to add its person, with the name guessed from the page
    await land('discord', 'https://discord.com/channels/@me/999000000000000001', '(2) Discord | @nadia');
    await page.waitForSelector('.t-unlinked');
    assert.equal(await page.inputValue('[aria-label="New tester\'s name"]'), 'nadia');
    await shot('testers-unlinked');
    await page.fill('[aria-label="New tester\'s name"]', 'Nadia Farouk');
    await page.click('.t-unlinked >> text=Add tester');
    await page.locator('.t-list .row.sel', { hasText: 'Nadia Farouk' }).waitFor();
    assert.equal(await page.locator('.t-unlinked').count(), 0);
    assert.deepStrictEqual(await page.locator('.t-detail .t-link .open').allTextContents(), ['DCDiscord']);
    // going back to an inbox leaves the details alone; returning to her conversation finds her again
    await page.locator('.t-list .row', { hasText: 'Dana Whitfield' }).click();
    await land('discord', 'https://discord.com/channels/@me');
    assert.equal((await state()).sel, 'Dana Whitfield');
    await land('discord', 'https://discord.com/channels/@me/999000000000000001');
    assert.equal((await state()).sel, 'Nadia Farouk');
    // another unknown conversation is linked to an existing person by searching
    await page.locator('.chat-tabs .chat-tab', { hasText: 'Slack' }).click();
    await land('slack', 'https://app.slack.com/client/T0FERNHILL/D0TOMAS99', 'Tomás (DM) - Fernhill - Slack');
    await page.waitForSelector('.t-unlinked');
    assert.equal(await page.locator('.t-found button').count(), 0);
    await page.fill('[aria-label="Search existing testers"]', 'lind');
    await page.locator('.t-found button', { hasText: 'Tomás Lindqvist' }).click();
    await page.locator('.t-detail .t-link', { hasText: 'Slack' }).waitFor();
    assert.equal((await state()).sel, 'Tomás Lindqvist');
    assert.equal(await page.locator('.t-unlinked').count(), 0);
    // "not now" hides the offer; the open conversation can still be linked from someone's details
    await land('slack', 'https://app.slack.com/client/T0FERNHILL/D0OTHER123');
    await page.waitForSelector('.t-unlinked');
    await page.click('.t-unlinked [aria-label="Not now"]');
    assert.equal(await page.locator('.t-unlinked').count(), 0);
    await page.locator('.t-list .row', { hasText: 'Dana Whitfield' }).click();
    await page.click('.t-linkhere');
    await page.locator('.t-detail .t-link', { hasText: 'Slack' }).waitFor();
    assert.equal(await page.locator('.t-linkhere').count(), 0);
    // switching panes follows the pane now in front
    await page.locator('.chat-tabs .chat-tab', { hasText: 'Discord' }).click();
    assert.equal((await state()).sel, 'Nadia Farouk');
    // closing a page leaves its tab in place, unloaded; hiding the browser gives the list its room back
    await page.locator('.chat-panes .web:not(.off) [aria-label^="Close"]').click();
    await page.waitForSelector('.chat-empty');
    assert.equal(await page.locator('.chat-tabs .chat-tab').count(), 5);
    await page.locator('.chat-tabs .chat-tab:not(.idle)').click();
    await page.locator('.chat-panes .web:not(.off) [aria-label^="Close"]').click();
    assert.equal(await page.locator('.chat-stack webview').count(), 0);
    await page.click('[aria-label="Hide browser"]');
  });

  await step('testers: notifications from a browser tab become a list to answer; clicking one opens its conversation', async () => {
    // a stand-in messaging page: raises desktop notifications, and opens the thread when one is clicked
    const server = require('http').createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end(req.url.startsWith('/thread/') ? `<title>Thread ${decodeURIComponent(req.url.slice(8))}</title><h1>thread</h1>`
        : `<title>starting</title><h1>inbox</h1><script>
            window.raise = (title, body, tag) => { const n = new Notification(title, { body, tag }); n.onclick = () => { location.href = '/thread/' + encodeURIComponent(title); }; setTimeout(() => n.close(), 20); };
            Notification.requestPermission().then((p) => { document.title = 'permission ' + p + ' ' + Notification.permission; });
          </script>`);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const inPage = (code) => page.evaluate((c) => document.querySelector('.chat-panes .web:not(.off) webview').executeJavaScript(c), code);
    const notes = () => page.evaluate(async () => (await import('./store.mjs')).S.user.chatNotes.map((n) => [n.title, n.body, !!n.done]));
    await page.keyboard.press('t');
    await page.waitForSelector('.t-list .row');
    await page.locator('.t-notes .empty', { hasText: 'Nobody is waiting' }).waitFor();
    await page.evaluate(async (url) => (await import('./testers.mjs')).openConversation({ platform: 'web', url }), `${base}/chat`);
    // the page is told it may notify
    await page.locator('.chat-panes .web-url', { hasText: 'permission granted granted' }).waitFor();
    await inPage(`raise('Priya Raman', 'Are you free at 3?', 'dm-priya')`);
    await page.locator('.t-notes .note', { hasText: 'Are you free at 3?' }).waitFor();
    await inPage(`raise('Priya Raman', 'Actually make it 4', 'dm-priya')`); // same tag: replaces
    await page.locator('.t-notes .note', { hasText: 'Actually make it 4' }).waitFor();
    await inPage(`raise('Build bot', 'Nightly is green', '')`);
    await page.locator('.t-notes .note', { hasText: 'Nightly is green' }).waitFor();
    assert.deepStrictEqual(await notes(), [['Build bot', 'Nightly is green', false], ['Priya Raman', 'Actually make it 4', false]]);
    assert.equal(await page.locator('.t-notes-h .n').textContent(), '2');
    await shot('testers-notes');
    // other tabs show that something is waiting
    await page.click('.nav >> text=Focus');
    assert.equal(await page.locator('.nav .note-dot').count(), 1);
    await page.click('.nav >> text=Testers');
    // clicking a note clicks the notification inside its page, which opens the thread; the note is archived
    await page.locator('.t-notes .note', { hasText: 'Priya Raman' }).click();
    await page.locator('.chat-panes .web-url', { hasText: 'Thread Priya Raman' }).waitFor();
    assert.deepStrictEqual(await notes(), [['Build bot', 'Nightly is green', false], ['Priya Raman', 'Actually make it 4', true]]);
    assert.equal(await page.locator('.note-tray summary').textContent(), 'Archived 1');
    assert.ok(!(await page.locator('.note-tray .note').isVisible()), 'the tray starts collapsed');
    // archive without opening; nothing waiting clears the dot
    await page.locator('.t-notes .note', { hasText: 'Build bot' }).locator('[aria-label="Archive without opening"]').click();
    await page.locator('.t-notes .empty', { hasText: 'Nobody is waiting' }).waitFor();
    assert.equal(await page.locator('.nav .note-dot').count(), 0);
    // a note whose page is gone falls back to the person named in it
    await page.evaluate(async () => (await import('./testers.mjs')).onNote('slack', { id: 'from-an-earlier-session', title: 'New message from Priya Raman', body: 'ping', tag: '' }));
    await page.locator('.t-notes .note', { hasText: 'New message from Priya Raman' }).click();
    await page.locator('.t-detail .t-name').waitFor();
    const t = await page.evaluate(async () => { const x = (await import('./store.mjs')).S.testers; return { active: x.active, url: x.chats.slack?.url, sel: x.rows.find((r) => r.id === x.sel)?.name }; });
    assert.deepStrictEqual(t, { active: 'slack', url: 'https://app.slack.com/client/T0FERNHILL/D0PRIYA', sel: 'Priya Raman' });
    // the pane collapses to a rail and comes back; the archive can be emptied
    await page.click('[aria-label="Collapse notifications"]');
    await page.waitForSelector('.t-notes.rail');
    await page.click('.t-notes.rail button');
    await page.click('.note-tray summary');
    assert.equal(await page.locator('.note-tray .note').count(), 3);
    await page.click('.note-tray >> text=Clear archive');
    assert.deepStrictEqual(await notes(), []);
    await page.locator('.chat-tabs .chat-tab', { hasText: 'Web' }).click();
    await page.locator('.chat-panes .web:not(.off) [aria-label^="Close"]').click();
    await page.locator('.chat-tabs .chat-tab:not(.idle)').click();
    await page.locator('.chat-panes .web:not(.off) [aria-label^="Close"]').click();
    await page.click('[aria-label="Hide browser"]');
    } finally { server.close(); }
  });

  await step('testers: service tabs load behind the scenes at startup, except those closed by hand', async () => {
    // (the demo skips this at startup so that it does not load four real sites; here it is run on request)
    const start = () => page.evaluate(async () => (await import('./testers.mjs')).startChats({ force: true }));
    const closed = () => page.evaluate(async () => Object.keys((await import('./store.mjs')).S.user.chatClosed).sort());
    await page.evaluate(async () => { (await import('./store.mjs')).S.user.chatClosed = {}; });
    await page.click('.nav >> text=Focus');
    await start();
    await page.waitForSelector('.chat-stack webview', { state: 'attached' });
    assert.equal(await page.locator('.chat-stack webview').count(), 5);
    assert.equal(await page.locator('.testers.off').count(), 1, 'nothing is shown: the Focus view stays in front');
    assert.ok(await page.locator('section[aria-label="People"]').isVisible());
    const size = await page.locator('.chat-stack webview').first().evaluate((el) => [el.offsetWidth > 400, el.offsetHeight > 400]);
    assert.deepStrictEqual(size, [true, true], 'hidden pages are laid out at a real size');
    // in the tab, all four are already loaded, with the browser still put away
    await page.click('.nav >> text=Testers');
    assert.equal(await page.locator('.chat-stack.off').count(), 1);
    await page.click('.t-browse');
    assert.equal(await page.locator('.chat-tabs .chat-tab.idle').count(), 0);
    // closing two by hand: they are left out the next time
    for (const name of ['Instagram', 'Teams']) {
      await page.locator('.chat-tabs .chat-tab', { hasText: name }).click();
      await page.locator('.chat-panes .web:not(.off) [aria-label^="Close"]').click();
    }
    assert.deepStrictEqual(await closed(), ['instagram', 'teams']);
    for (const name of ['Discord', 'Slack', 'LinkedIn']) {
      await page.locator('.chat-tabs .chat-tab', { hasText: name }).click();
      await page.locator('.chat-panes .web:not(.off) [aria-label^="Close"]').click();
    }
    await page.evaluate(async () => { const { S } = await import('./store.mjs'); S.user.chatClosed = { instagram: true, teams: true }; });
    await start();
    assert.deepStrictEqual(await page.locator('.chat-tabs .chat-tab:not(.idle)').allTextContents(), ['DCDiscord', 'SLSlack', 'INLinkedIn']);
    // LinkedIn: a conversation address finds its person, and a rising unread count in the title stands in for a notification
    const land = (url, title) => page.evaluate(async ([u, t]) => (await import('./testers.mjs')).onLocation('linkedin', { url: u, title: t }), [url, title]);
    const waiting = () => page.evaluate(async () => (await import('./store.mjs')).S.user.chatNotes.filter((n) => !n.done).map((n) => [n.platform, n.title, n.body]));
    await page.locator('.chat-tabs .chat-tab', { hasText: 'LinkedIn' }).click();
    await land('https://www.linkedin.com/messaging/thread/2-dG9tYXM=/', '(2) Messaging | LinkedIn');
    await page.locator('.t-list .row.sel', { hasText: 'Tomás Lindqvist' }).waitFor();
    assert.deepStrictEqual(await waiting(), [], 'the count already there at first sight is not news');
    await land('https://www.linkedin.com/feed/', '(3) Feed | LinkedIn');
    assert.deepStrictEqual(await waiting(), [['linkedin', 'New on LinkedIn', '3 unread']]);
    await land('https://www.linkedin.com/feed/', '(4) Feed | LinkedIn');
    assert.deepStrictEqual(await waiting(), [['linkedin', 'New on LinkedIn', '4 unread']], 'one stand-in, kept up to date');
    await page.locator('.t-notes .note', { hasText: 'New on LinkedIn' }).click();
    assert.equal(await page.evaluate(async () => (await import('./store.mjs')).S.testers.chats.linkedin.url), 'https://www.linkedin.com/messaging/');
    // once the page raises notifications of its own, the stand-in is dropped and not raised again
    await land('https://www.linkedin.com/messaging/', '(5) Messaging | LinkedIn');
    await page.evaluate(async () => (await import('./testers.mjs')).onNote('linkedin', { id: 'real-1', title: 'Tomás Lindqvist', body: 'Hej!', tag: '' }));
    await land('https://www.linkedin.com/messaging/', '(6) Messaging | LinkedIn');
    assert.deepStrictEqual(await waiting(), [['linkedin', 'Tomás Lindqvist', 'Hej!']]);
    await page.locator('.t-notes .note [aria-label="Archive without opening"]').click();
    await page.click('.note-tray summary');
    await page.click('.note-tray >> text=Clear archive');
    // opening one again by hand brings it back for next time
    await page.locator('.chat-tabs .chat-tab', { hasText: 'Teams' }).click();
    assert.deepStrictEqual(await closed(), ['instagram']);
    for (const name of ['Discord', 'Slack', 'Teams', 'LinkedIn']) {
      await page.locator('.chat-tabs .chat-tab', { hasText: name }).click();
      await page.locator('.chat-panes .web:not(.off) [aria-label^="Close"]').click();
    }
    await page.click('[aria-label="Hide browser"]');
  });

  await step('settings renders', async () => {
    await page.click('.nav >> text=Settings');
    await page.waitForSelector('.settings');
    await page.locator('text=Topic patterns').scrollIntoViewIfNeeded();
    await shot('settings');
  });

  console.log(logs.join('\n') || 'no console errors');
  await app.close();
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
