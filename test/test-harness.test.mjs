import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { startFixture } from '../scripts/fixture-http.mjs';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { componentDocument, chromium, pausedClock, settles, webkitSkipReason } from './browser-harness.mjs';

test('WebKit skips macOS 27 and newer without disabling Linux CI or older Macs', () => {
  for (const version of ['27.0.1', '28.0']) {
    assert.match(webkitSkipReason('darwin', version), /Playwright 1\.63\.0.*webkit-2359.*_WKBrowserContext/);
    assert.match(webkitSkipReason('darwin', version), /Do not.*install.*webkit/);
  }
  assert.equal(webkitSkipReason('darwin', '26.5.1'), false);
  assert.equal(webkitSkipReason('darwin', '15.7'), false);
  assert.equal(webkitSkipReason('linux', '27.0'), false);
  assert.equal(webkitSkipReason('win32', '27.0'), false);
});

test('launches share one Chromium while each test keeps its own storage', async () => {
  const [a, b] = await Promise.all([chromium.launch(), chromium.launch()]);
  const [pageA, pageB] = await Promise.all([a.newPage(), b.newPage()]);
  await Promise.all([pageA, pageB].map(page => componentDocument(page, 'http://localhost', {html:'<title>x</title>'})));
  assert.equal(pageA.context().browser(), pageB.context().browser());
  assert.notEqual(pageA.context(), pageB.context());
  await a.close();
  assert.equal(pageA.isClosed(), true);
  assert.equal(await pageB.evaluate(() => 1 + 1), 2);
  await b.close();
});

test('browser fixtures provide a live channel handshake and heartbeat on reconnect', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await componentDocument(page, 'http://127.0.0.1:9');
  const errors = [];
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  const [hello, pong] = await page.evaluate(() => new Promise((resolve, reject) => {
    const socket = new WebSocket('ws://127.0.0.1:9/api/engine/live?after=fixture:0');
    socket.addEventListener('error', () => reject(new Error('Fixture live channel could not connect')));
    socket.addEventListener('message', ({ data: hello }) => {
      socket.addEventListener('message', ({ data: pong }) => {
        socket.close();
        resolve([hello, pong]);
      }, { once: true });
      socket.send('ping');
    }, { once: true });
  }));
  assert.deepEqual(JSON.parse(hello), { type: 'hello', epoch: 'fixture', seq: 0 });
  assert.equal(pong, 'pong');
  assert.deepEqual(errors, []);
});

test('the after-hook closes successful browsers even when a cached launch rejected', async () => {
  const harness = new URL('./browser-harness.mjs', import.meta.url).href;
  const script = `
    import { after, test } from 'node:test';
    import assert from 'node:assert/strict';
    import { chromium } from ${JSON.stringify(harness)};
    let underlying;
    test('failed then successful launch', async () => {
      await assert.rejects(chromium.launch({ executablePath: '/__review_missing_chromium__' }));
      const lease = await chromium.launch();
      underlying = (await lease.newPage()).context().browser();
      await lease.close();
      assert.equal(underlying.isConnected(), true);
    });
    after(async () => {
      const connected = underlying.isConnected();
      await underlying.close(); // Clean up even when the harness regresses.
      assert.equal(connected, false, 'the harness after-hook must close the successful browser');
    });
  `;
  await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', script], { timeout: 30_000 });
});

test('a stalled lease close fails and the pool can launch another browser', async t => {
  const lease = await chromium.launch();
  const context = await lease.newContext();
  const underlying = context.browser();
  const closeContext = context.close.bind(context);
  let release;
  const stalled = new Promise(resolve => { release = resolve; });
  context.close = async () => { await stalled; await closeContext(); };
  try {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const closing = lease.close();
    t.mock.timers.tick(30_000);
    t.mock.timers.reset();
    await assert.rejects(Promise.race([
      closing,
      delay(5_000, undefined, { ref: false }).then(() => { throw Error('lease close remained pending'); }),
    ]), /Playwright context close timed out/);
    assert.equal(underlying.isConnected(), false);
    const nextLease = await chromium.launch();
    await nextLease.newContext();
    await nextLease.close();
  } finally {
    release();
    await lease.close().catch(() => {});
  }
});

test('the file after-hook fails the worker when browser shutdown stalls', async () => {
  const harness = new URL('./browser-harness.mjs', import.meta.url).href;
  const script = `
    import { mock, test } from 'node:test';
    import { chromium } from ${JSON.stringify(harness)};
    test('browser is live', async () => {
      const lease = await chromium.launch();
      const browser = (await lease.newContext()).browser();
      const close = browser.close.bind(browser);
      await lease.close();
      mock.timers.enable({ apis: ['setTimeout'] });
      browser.close = () => new Promise(resolve => {
        setImmediate(() => {
          mock.timers.tick(60_000);
          mock.timers.reset();
          setImmediate(() => resolve(close()));
        });
      });
    });
  `;
  await assert.rejects(
    promisify(execFile)(process.execPath, ['--test-timeout=180000', '--input-type=module', '--eval', script], { timeout: 15_000 }),
    error => error.code === 1 && /Playwright browser close timed out/.test(error.stderr),
  );
});

test('routed page close waits for an active fixture response', async t => {
  const server = await startFixture({ routes: new Map([['/fixture', { body: 'fixture' }]]) });
  t.after(() => server.close());
  const browser = await chromium.launch();
  try {
    const routed = await browser.newRoutedPage();
    const context = routed.page.context();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let started;
    const routeStarted = new Promise(resolve => { started = resolve; });
    let routeResult;
    const routeDone = new Promise(resolve => { routeResult = resolve; });
    await routed.page.route('**/fixture', async route => {
      try {
        const response = await route.fetch();
        started();
        await gate;
        await route.fulfill({ response, body: await response.body() });
        routeResult(null);
      } catch (error) { routeResult(error); }
    });
    const navigation = routed.page.goto(`${server.origin}/fixture`).catch(() => {});
    await Promise.race([routeStarted, routeDone.then(error => { if (error) throw error; })]);
    const closeContext = context.close.bind(context);
    let closingContext = false;
    context.close = async () => {
      closingContext = true;
      try { await closeContext(); } finally { release(); }
    };
    const closing = routed.close();
    queueMicrotask(() => { if (!closingContext) release(); });
    await closing;
    assert.equal(await routeDone, null);
    await navigation;
  } finally {
    await browser.close();
  }
});

for (const stall of ['route handler', 'context close']) {
  test(`routed page close retires the browser when the ${stall} stalls`, async t => {
    const lease = await chromium.launch();
    const { page, close } = await lease.newRoutedPage();
    const context = page.context();
    const underlying = context.browser();
    const { promise: stalled, resolve: release } = Promise.withResolvers();
    try {
      if (stall === 'route handler') {
        const started = Promise.withResolvers();
        await page.route('http://127.0.0.1:9/stalled', async route => {
          started.resolve();
          await stalled;
          await route.fulfill({ body: 'fixture' }).catch(() => {});
        });
        void page.goto('http://127.0.0.1:9/stalled').catch(() => {});
        await started.promise;
      } else {
        const closeContext = context.close.bind(context);
        context.close = async () => { await stalled; await closeContext(); };
      }

      t.mock.timers.enable({ apis: ['setTimeout'] });
      const closing = close();
      t.mock.timers.tick(10_000);
      t.mock.timers.reset();
      release();

      await assert.rejects(closing, /Playwright routed page close timed out/);
      assert.equal(underlying.isConnected(), false);
    } finally {
      release();
      await lease.close();
    }
  });
}

test('a context-close error fails the routed page test hook', async () => {
  const harness = new URL('./browser-harness.mjs', import.meta.url).href;
  const script = `
    import { test } from 'node:test';
    import { chromium } from ${JSON.stringify(harness)};
    test('injected close failure', async t => {
      const browser = await chromium.launch();
      const routed = await browser.newRoutedPage();
      const context = routed.page.context();
      const close = context.close.bind(context);
      context.close = async () => { await close(); throw new Error('injected context-close failure'); };
      t.after(() => routed.close());
    });
  `;
  await assert.rejects(
    promisify(execFile)(process.execPath, ['--experimental-strip-types', '--input-type=module', '--eval', script], { timeout: 30_000 }),
    error => error.code !== 0 && /injected context-close failure/.test(error.stdout),
  );
});

test('a page loaded after pausedClock runs no timer until the test moves the clock', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route('http://127.0.0.1:9/paused', route => route.fulfill({ contentType: 'text/html', body: '<script>setTimeout(() => { window.fired = true; }, 0)</script>' }));
    await pausedClock(page, Date.parse('2026-10-01T15:00:00Z'));
    await page.goto('http://127.0.0.1:9/paused');
    await delay(300);
    assert.equal(await page.evaluate(() => window.fired), undefined, 'a due timer waits for the paused clock');
    await page.clock.runFor(1);
    assert.equal(await page.evaluate(() => window.fired), true);
  } finally { await browser.close(); }
});

test('a second tab inherits pausedClock and calling pausedClock twice on one context fails without firing tab timers', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const time = Date.parse('2026-10-01T15:00:00Z');
    await page.context().route('http://127.0.0.1:9/paused', route => route.fulfill({
      contentType: 'text/html',
      body: '<script>window.signal = AbortSignal.timeout(12000); setTimeout(() => { window.fired = true; }, 0);</script>',
    }));
    await pausedClock(page, time);
    await page.goto('http://127.0.0.1:9/paused');
    const secondTab = await page.context().newPage();
    await assert.rejects(pausedClock(secondTab, time), /already paused|context-wide/i);
    await secondTab.goto('http://127.0.0.1:9/paused');
    await delay(200);
    assert.equal(await page.evaluate(() => window.signal.aborted), false, 'first tab AbortSignal.timeout must stay pending');
    assert.equal(await secondTab.evaluate(() => Date.now()), time);
    assert.equal(await secondTab.evaluate(() => window.fired), undefined, 'second tab timer waits for the paused clock');
    await page.clock.runFor(1);
    assert.equal(await secondTab.evaluate(() => window.fired), true);
  } finally { await browser.close(); }
});

test('Back sent while the next page is committing lands on the page before it', async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.route('http://127.0.0.1:9/**', route => route.fulfill({ contentType: 'text/html', body: '<title>page</title>' }));
    await page.goto('http://127.0.0.1:9/before');
    const cdp = await context.newCDPSession(page);
    // A renderer busy right after it starts a navigation holds the commit open.
    await page.evaluate(() => setTimeout(() => { location.href = '/after'; const end = Date.now() + 1500; while (Date.now() < end); }));
    await settles(() => assert.rejects(cdp.send('Page.getNavigationHistory'), /Not attached to an active page/));
    await page.goBack();
    // Back from /before itself would land on about:blank.
    await page.waitForURL('**/before');
  } finally { await browser.close(); }
});
