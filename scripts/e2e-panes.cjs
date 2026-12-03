// Checks that side panes widen the window and leave the existing columns alone.
// Needs a display with room to grow, e.g.:  xvfb-run -a -s "-screen 0 3400x1200x24" node scripts/e2e-panes.cjs
const { _electron } = require('playwright');
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const SP = require('fs').mkdtempSync(path.join(require('os').tmpdir(), 'stillmail-panes-'));
const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { console.log('FAIL', name, '\n   ', e.message.split('\n').slice(0, 8).join('\n    ')); process.exitCode = 1; } };

(async () => {
  const app = await _electron.launch({ executablePath: require(path.join(ROOT, 'node_modules/electron')), cwd: ROOT, args: ['.', '--demo', '--no-sandbox', `--user-data-dir=${SP}/ud`] });
  const page = await app.firstWindow();
  const logs = [];
  page.on('pageerror', (e) => logs.push(e.message));
  await page.waitForSelector('.section');

  const bounds = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
  const setBounds = (b) => app.evaluate(({ BrowserWindow }, v) => { BrowserWindow.getAllWindows()[0].setBounds(v); }, b);
  const width = (sel) => page.evaluate((s) => { const el = document.querySelector(s); return el ? Math.round(el.getBoundingClientRect().width) : null; }, sel);
  const untilWidth = async (w) => { for (let i = 0; i < 60; i++) { if ((await bounds()).width === w) return; await page.waitForTimeout(50); } assert.equal((await bounds()).width, w, 'window width'); };
  // Record the narrowest and widest a column gets, every frame, while something happens.
  const watch = (sel) => page.evaluate((s) => {
    window.__w = { min: Infinity, max: 0, on: true };
    const tick = () => { const el = document.querySelector(s); if (el) { const w = el.getBoundingClientRect().width; __w.min = Math.min(__w.min, w); __w.max = Math.max(__w.max, w); } if (__w.on) requestAnimationFrame(tick); };
    tick();
  }, sel);
  const watched = () => page.evaluate(() => { __w.on = false; return [Math.round(__w.min), Math.round(__w.max)]; });
  const MAIN = '.app > main:not(.off)';
  const room = () => page.evaluate(async () => (await import('./store.mjs')).S.room);
  const untilRoom = async (ok) => { for (let i = 0; i < 60; i++) { if (ok(await room())) return; await page.waitForTimeout(50); } assert.fail(`room is ${await room()}`); };

  const start = await bounds();
  const main0 = await width(MAIN);
  const screenW = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea.width);
  assert.ok(screenW >= start.width + 1380 + 100, `this test needs a display at least ${start.width + 1480}px wide (got ${screenW})`);

  await step('opening an email widens the window; the list keeps its width throughout', async () => {
    await watch(MAIN);
    await page.click('section[aria-label="People"] >> text=Marcus Oyelaran');
    await page.waitForSelector('.reader iframe');
    await untilWidth(start.width + 620);
    await page.waitForFunction(() => !document.querySelector('.app.moving'));
    await page.waitForTimeout(150);
    assert.deepStrictEqual(await watched(), [main0, main0], 'list width never changed, frame by frame');
    assert.equal(await width('.reader'), 620);
    assert.equal((await bounds()).x, start.x, 'grew to the right');
    assert.ok(await page.locator('.app.roomy:not(.squeezed)').count());
    assert.ok(await page.locator('section[aria-label="People"] .section-h .hint').isVisible(), 'no compact layout');
  });

  await step('opening a link widens it again; list and reader keep their widths', async () => {
    await watch(MAIN);
    await page.evaluate(async () => (await import('./webpane.mjs')).openLink('https://example.com/'));
    await page.waitForSelector('.web');
    await untilWidth(start.width + 1380);
    await page.waitForFunction(() => !document.querySelector('.app.moving'));
    await page.waitForTimeout(150);
    assert.deepStrictEqual(await watched(), [main0, main0]);
    assert.deepStrictEqual([await width('.reader'), await width('.web')], [620, 760]);
    assert.ok(await page.locator(MAIN).isVisible(), 'the list stays on screen');
  });

  await step('closing panes narrows the window back, step by step', async () => {
    await watch(MAIN);
    await page.evaluate(async () => (await import('./webpane.mjs')).closeWeb());
    await untilWidth(start.width + 620);
    assert.equal(await width('.reader'), 620);
    await page.evaluate(async () => (await import('./store.mjs')).closeReader());
    await untilWidth(start.width);
    await page.waitForFunction(() => !document.querySelector('.app.moving'));
    await page.waitForTimeout(150);
    assert.deepStrictEqual(await watched(), [main0, main0]);
    assert.deepStrictEqual(await bounds(), start, 'exactly where it started');
  });

  await step('near the right edge the window slides left to fit, and slides back', async () => {
    const near = { ...start, x: screenW - start.width - 200 };
    await setBounds(near);
    await page.waitForTimeout(400);
    await untilRoom((r) => r > 1380);
    await page.click('section[aria-label="People"] >> text=Marcus Oyelaran');
    await untilWidth(start.width + 620);
    const open = await bounds();
    assert.equal(open.x + open.width, screenW, 'right edge at the edge of the display');
    assert.equal(await width(MAIN), main0);
    await page.evaluate(async () => (await import('./store.mjs')).closeReader());
    await untilWidth(start.width);
    assert.equal((await bounds()).x, near.x);
    await setBounds(start);
    await page.waitForTimeout(400);
  });

  await step('with no room on the display the window stays put and the panes share it', async () => {
    const wide = { ...start, x: 0, width: screenW - 300 };
    await setBounds(wide);
    await untilRoom((r) => r === 300);
    await page.click('section[aria-label="People"] >> text=Marcus Oyelaran');
    await page.waitForSelector('.reader iframe');
    await page.waitForTimeout(300);
    assert.equal((await bounds()).width, wide.width);
    assert.ok(await page.locator('.app.squeezed:not(.roomy)').count());
    // room appearing while the pane is open does not rearrange the view
    await setBounds(start);
    await untilRoom((r) => r > 1380);
    await page.waitForTimeout(300);
    assert.equal((await bounds()).width, start.width);
    assert.ok(await page.locator('.app.squeezed:not(.roomy)').count());
    await page.evaluate(async () => (await import('./store.mjs')).closeReader());
    await setBounds(start);
    await untilRoom((r) => r > 1380);
  });

  await step('Testers: opening the browser widens the window; the people list and detail keep their widths', async () => {
    await page.click('.nav >> text=Testers');
    await page.waitForSelector('.t-list .row');
    await page.locator('.t-list .row').first().click();
    await page.waitForSelector('.t-detail');
    const before = [await width('.t-people'), await width('.t-detail')];
    await watch('.t-people');
    await page.evaluate(async () => { const { S, set } = await import('./store.mjs'); set({ testers: { ...S.testers, browser: true } }); });
    await page.waitForSelector('.chat-stack:not(.off)');
    await untilWidth(start.width + 760);
    await page.waitForFunction(() => !document.querySelector('.app.moving'));
    await page.waitForTimeout(150);
    assert.deepStrictEqual(await watched(), [before[0], before[0]]);
    assert.deepStrictEqual([await width('.t-people'), await width('.t-detail')], before);
    assert.ok(await width('.chat-stack:not(.off)') >= 500, 'the browser takes the added width');
    assert.equal(await page.locator('.testers.compact').count(), 0);
    await page.screenshot({ path: `${SP}/testers-wide.png` });
    await page.evaluate(async () => { const { S, set } = await import('./store.mjs'); set({ testers: { ...S.testers, browser: false } }); });
    await untilWidth(start.width);
    assert.deepStrictEqual([await width('.t-people'), await width('.t-detail')], before);
  });

  const drag = async (sel, dx) => {
    const b = await page.locator(sel).boundingBox();
    const x = b.x + b.width / 2, y = b.y + 300;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.waitForFunction(() => document.body.classList.contains('resizing'));
    for (let i = 1; i <= 8; i++) { await page.mouse.move(x + (dx * i) / 8, y); await page.waitForTimeout(20); }
    await page.mouse.up();
    // input is delivered asynchronously: wait until the app has seen the release
    await page.waitForFunction(() => !document.body.classList.contains('resizing'));
    await page.waitForTimeout(100);
  };
  const saved = () => page.evaluate(async () => ({ ...(await import('./store.mjs')).S.user.widths }));

  await step('Testers: the detail panel divider trades width with the people list', async () => {
    const before = [await width('.t-people'), await width('.t-detail')];
    await drag('.t-detail > .splitter', -50);
    assert.deepStrictEqual([await width('.t-people'), await width('.t-detail')], [before[0] - 50, before[1] + 50]);
    assert.equal((await saved()).detail, 450);
    await page.locator('.t-detail > .splitter').dblclick();
    assert.deepStrictEqual([await width('.t-people'), await width('.t-detail')], before, 'double-click resets');
  });

  await step('sidebar divider: the sidebar grows, the list gives, the window stays', async () => {
    await page.click('.nav >> text=Focus');
    await page.waitForSelector('.section');
    await drag('.side > .splitter', 60);
    assert.deepStrictEqual([await width('.side'), await width(MAIN), (await bounds()).width], [312, main0 - 60, start.width]);
    await drag('.side > .splitter', -60);
    assert.deepStrictEqual([await width('.side'), await width(MAIN)], [252, main0]);
  });

  await step('reader divider follows the mouse: list and reader trade width, the window stays', async () => {
    await page.click('section[aria-label="People"] >> text=Marcus Oyelaran');
    await untilWidth(start.width + 620);
    await page.waitForFunction(() => !document.querySelector('.app.moving'));
    const handle = (await page.locator('.reader > .splitter').boundingBox()).x;
    await drag('.reader > .splitter', -100);
    assert.equal(Math.round((await page.locator('.reader > .splitter').boundingBox()).x - handle), -100, 'the handle moved with the mouse');
    assert.deepStrictEqual([await width(MAIN), await width('.reader'), (await bounds()).width], [main0 - 100, 720, start.width + 620]);
    assert.equal((await saved()).reader, 720);
  });

  await step('a resized pane is remembered: closing takes its width off the window, reopening puts it back', async () => {
    await page.evaluate(async () => (await import('./store.mjs')).closeReader());
    await untilWidth(start.width - 100);
    assert.equal(await width(MAIN), main0 - 100, 'the list keeps the width it was dragged to');
    await page.click('section[aria-label="People"] >> text=Helen Rowan');
    await untilWidth(start.width - 100 + 720);
    await page.waitForFunction(() => !document.querySelector('.app.moving'));
    assert.deepStrictEqual([await width(MAIN), await width('.reader')], [main0 - 100, 720]);
  });

  await step('divider between reader and browser trades width between the two', async () => {
    await page.evaluate(async () => (await import('./webpane.mjs')).openLink('https://example.com/'));
    await untilWidth(start.width - 100 + 720 + 760);
    await page.waitForFunction(() => !document.querySelector('.app.moving'));
    const w = (await bounds()).width;
    await drag('.app > .web > .splitter', 80);
    assert.deepStrictEqual([await width(MAIN), await width('.reader'), await width('.web'), (await bounds()).width], [main0 - 100, 800, 680, w]);
    assert.deepStrictEqual([(await saved()).reader, (await saved()).web], [800, 680]);
    // sizes are saved with the rest of the app's state
    await page.waitForFunction(() => { const w = JSON.parse(localStorage.getItem('stillmail.demo.state') || '{}').widths; return w && w.reader === 800 && w.web === 680; }, null, { timeout: 3000 });
    await page.screenshot({ path: `${SP}/resized.png` });
  });

  console.log(logs.join('\n') || 'no page errors');
  await app.close();
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
