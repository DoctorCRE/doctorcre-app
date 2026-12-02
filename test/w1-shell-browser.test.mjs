import { ensureBrowserAssets } from './browser-assets.ts';
import { navigationItems } from "../js/navigation.js";
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { createQaServer } from '../scripts/qa-fixture-server.mjs';
import { fileURLToPath } from 'node:url';
import { chromium, settles, waitForAsync } from './browser-harness.mjs';
import { createFixtureClient } from '../js/fixture-client.js';
import { controlFloor } from "./control-floor.ts";
const root = new URL('../', import.meta.url);
await ensureBrowserAssets();
const contract = (await import("../js/routes.js")).routeContract;
const primary = navigationItems.filter(item => !item.secondary).map(item => item.label);
const secondary = navigationItems.filter(item => item.secondary).map(item => item.label);
const registry = JSON.parse(await readFile(new URL('fixtures/walk-verb-registry.json', import.meta.url), 'utf8')).response;
const readVerbs = new Set(registry.verbs.filter(verb => verb.write === false).map(verb => verb.name));
const isWriteCall = call => call.method === 'POST' && !(call.url === '/mcp' && readVerbs.has(call.verb));
function assertNoWrites(calls) {
  assert.equal(calls.some(isWriteCall), false, 'opening controls has no write effect');
}

async function open(t, { width = 1440, height = 960, actor = 'joe', live = false, minimal = false, simulatedClock = false,
  reducedMotion = 'no-preference', hasTouch, firstSignIn = false, signoutMode = 'success', engineSignIn = false, callUnavailable = false } = {}) {
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion, ...(hasTouch === undefined ? {} : { hasTouch }) });
  if (!firstSignIn) await page.addInitScript(() => {
    if (!localStorage.getItem('doctorcre.visual-preferences')) localStorage.setItem('doctorcre.visual-preferences', JSON.stringify({ walkthroughSeen: { joe: true, dell: true } }));
  });
  if (simulatedClock) await page.clock.install({ time: new Date('2026-10-01T15:00:00Z') });
  const fixture = await createFixtureClient({ selfActor: actor, seedUrl: `data:application/json;base64,${Buffer.from(await readFile(new URL('data/board-seed.json', root))).toString('base64')}` });
  const errors = [], consoleErrors = [], calls = [];
  let signedOut = false;
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()); calls.push({ url: url.pathname, method: request.method(), verb: request.postDataJSON?.()?.params?.name });
    if (url.origin === 'http://127.0.0.1:4682') return callUnavailable ? route.abort() : route.fulfill({ contentType: 'application/json', body: JSON.stringify({ state: 'idle' }) });
    if (url.origin !== 'http://localhost') return route.abort();
    if (['/api/system-work/session','/auth/session'].includes(url.pathname)) return route.fulfill({ status: signedOut ? 401 : 200,
      headers: engineSignIn ? { 'x-doctorcre-partner-sign-in': 'engine' } : {},
      contentType: 'application/json', body: JSON.stringify(signedOut ? {} : { actor: { slug: actor }, csrf_token: 'synthetic-test-token' }) });
    if (url.pathname === '/auth/session') return route.fulfill({ status: signedOut ? 401 : 200,
      contentType: 'application/json', body: JSON.stringify(signedOut ? {} : { actor: { slug: actor } }) });
    if (url.pathname === '/auth/signout') {
      if (request.method() !== 'POST' || request.headers()['x-carr-csrf'] !== 'synthetic-test-token' || signoutMode === 'refused')
        return route.fulfill({ status: 403 });
      signedOut = signoutMode === 'success';
      return route.fulfill({ status: 302, headers: { location: '/' } });
    }
    if (url.pathname === '/auth/login') return route.fulfill({ status: 302, headers: { location: '/' } });
    if (url.pathname === '/api/v1/command-center') return route.fulfill({ contentType: 'application/json', body: JSON.stringify(await fixture.commandCenter()) });
    if (url.pathname.startsWith('/api/') || ['/mcp', '/app-release'].includes(url.pathname)) return route.fulfill({ contentType: 'application/json', body: '{}' });
    if (url.pathname === '/public-shell/session-ended.html') return route.fulfill({contentType:'text/html',body:await readFile(new URL('public-shell/session-ended.html',root),'utf8')});
    if (minimal && !/\.(?:m?js|css|json)$/.test(url.pathname)) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html data-theme="dark"><head><link rel="stylesheet" href="/css/app-shell.css"></head><body><div id="appShell"></div><h1 id="viewerWorkspace">Workspace</h1><script type="module" src="/js/app-shell.js"></script></body></html>' });
    const file = contract.routes[url.pathname] || url.pathname.slice(1);
    try { return route.fulfill({ body: await readFile(new URL(file, root)), contentType: /\.m?js$/.test(file) ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.json') ? 'application/json' : 'text/html' }); }
    catch { return route.fulfill({ status: 404, body: '' }); }
  });
  await page.goto(`http://localhost/?actor=${actor}${live ? '&mode=live' : ''}`);
  await page.waitForFunction(() => ['J','D'].includes(document.querySelector('#selfAvatar')?.textContent));
  return { page, errors, consoleErrors, calls };
}
async function connectRecorder(page) {
  await page.locator('#callModeRetry').waitFor({ state: 'attached' });
  assert.equal(await page.locator('#callModeButton').evaluate(node => node.hidden), true);
  assert.equal(await page.locator('#callModeAvailability').textContent(), 'Call recorder not connected');
  await page.evaluate(async () => (await (await import('/js/global-call-mode.js')).mountGlobalCallMode(document)).checkEligibility());
  await page.waitForFunction(() => !document.getElementById('callModeButton').hidden);
}
for (const width of [390, 1440]) test(`Ask Doc replaces the old shell controls at ${width}px in both themes`, async t => {
  const { page, errors, consoleErrors, calls } = await open(t, { width, live: true, minimal: true, engineSignIn: true });
  const askDoc = page.getByRole('link', { name: 'Ask Doc', exact: true });
  assert.equal(await askDoc.getAttribute('href'), '/doc-chats');
  for (const theme of ['dark', 'light']) {
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
    const box = await askDoc.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width && box.height >= controlFloor(width));
    assert.equal(await page.getByRole('button', { name: 'Search and quick switcher' }).isVisible(), true);
    assert.equal(await page.getByRole('button', { name: 'Open Doc', exact: true }).count(), 0);
    if (theme === 'dark') {
      if (width === 390) await page.locator('#selfAvatar').click();
      await page.getByRole('button', { name: 'Dark mode', exact: true }).click();
      if (width === 390) await page.keyboard.press('Escape');
    }
  }
  assert.equal(calls.some(({ verb }) => ['list-feature-switches', 'list-doc-suggestions', 'submit-doc-request'].includes(verb)), false);
  assert.deepEqual([...errors, ...consoleErrors], []);
  await askDoc.click();
  await page.waitForURL('**/doc-chats');
});

for (const actor of ['joe','dell']) test(`signed-in ${actor} gets workspace, account, persisted controls and sign-out`, async t => {
  const { page, errors, calls } = await open(t, { actor, live: true, minimal: true });
  const name = actor === 'joe' ? 'Joe' : 'Dell';
  assert.equal(await page.locator('#viewerWorkspace').textContent(), `${name}'s Workspace`);
  assert.equal(await page.locator('#selfAvatar').textContent(), name[0]);
  await page.getByLabel('Dark mode', {exact:true}).click(); assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  await page.getByLabel('Color assist', {exact:true}).click();
  await page.reload(); await page.waitForFunction(() => document.documentElement.dataset.colorAssist === 'on');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  await page.locator('#selfAvatar').click(); assert.equal(await page.locator('#accountMenu').isVisible(), true);
  assert.equal(await page.locator('#accountMenu').getByText('Settings', {exact:true}).getAttribute('href'), '/settings');
  await page.keyboard.press('Escape');
  await page.getByLabel('Dark mode', {exact:true}).click(); assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  await page.locator('#selfAvatar').click(); await page.getByText('Profile', {exact:true}).click();
  assert.ok((await page.locator('.app-shell-profile').boundingBox()).width > 900);
  await page.getByLabel('Close profile').click(); await page.locator('#selfAvatar').click(); await page.keyboard.press('Escape'); assert.equal(await page.locator('#accountMenu').isVisible(), false);
  assertNoWrites(calls);
  await page.locator('#selfAvatar').click(); await page.getByText('Sign out', {exact:true}).click();
  await page.getByRole('heading', { name: 'Session ended' }).waitFor();
  assert.equal(new URL(page.url()).pathname, '/public-shell/session-ended.html');
  assert.equal(await page.getByRole('link', { name: 'Sign in again' }).getAttribute('href'), '/auth/login');
  assert.equal(await page.locator('#viewerWorkspace, #selfAvatar').count(), 0);
  assert.ok(calls.filter(call => call.url === '/auth/session').length >= 1);
  assert.equal(calls.filter(call => call.url === '/auth/signout' && isWriteCall(call)).length, 1); assert.deepEqual(errors, []);
});

for (const actor of ['joe', 'dell']) test(`signed-in ${actor} opening controls rejects write verbs`, async t => {
  const { page, calls } = await open(t, { actor, live: true, minimal: true });
  assertNoWrites(calls);
  for (const verb of ['set-home-waiting', 'read-client-portal']) {
    await page.locator('#selfAvatar').evaluate((node, verb) => {
      node.addEventListener('click', () => fetch('/mcp', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 'synthetic-write-probe', method: 'tools/call', params: { name: verb, arguments: {} } }),
      }), { once: true });
    }, verb);
    const sent = page.waitForResponse(response => new URL(response.url()).pathname === '/mcp' && response.request().postDataJSON()?.params?.name === verb);
    await page.locator('#selfAvatar').click();
    await sent;
    assert.ok(calls.some(call => call.verb === verb && isWriteCall(call)), `${verb} is a write`);
    assert.throws(() => assertNoWrites(calls), { code: 'ERR_ASSERTION', message: /opening controls has no write effect/ });
    calls.splice(0, calls.length);
  }
});

test('shell read classification refuses unknown verbs and non-MCP POSTs', () => {
  for (const call of [
    { url: '/mcp', method: 'POST', verb: 'read-invented' },
    { url: '/mcp', method: 'POST' },
    { url: '/api/write', method: 'POST', verb: 'read-home-agenda' },
  ]) assert.throws(() => assertNoWrites([call]), { code: 'ERR_ASSERTION' });
});

for (const signoutMode of ['refused','still-authenticated']) test(`sign-out ${signoutMode} never claims a signed-out view`, async t => {
  const { page, calls, errors } = await open(t, { live: true, minimal: true, signoutMode });
  await page.locator('#selfAvatar').click();
  await page.getByText('Sign out', { exact: true }).click();
  if (signoutMode === 'refused') {
    await page.waitForURL('**/public-shell/session-ended.html');
    assert.equal(await page.locator('#selfAvatar').count(),0);
    assert.deepEqual(errors,[]); return;
  }
  await page.getByText('Sign-out unavailable', { exact: true }).waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Session ended' }).count(), 0);
  assert.equal(await page.locator('#selfAvatar').count(), 1);
  assert.equal(await page.locator('#accountSignOut').isEnabled(), true);
  assert.ok(calls.some(call => call.url === '/auth/session'));
  assert.deepEqual(errors, []);
});

test('desktop and phone navigation, account and Call mode work with reduced motion', async t => {
  await mkdir(new URL('out/test-artifacts/w1b/regression/', root), { recursive: true });
  for (const width of [1440, 390, 320]) await t.test(String(width), async t => {
    const { page, errors, calls } = await open(t, { width, minimal: true, reducedMotion: 'reduce' });
    assert.deepEqual(await page.locator('.app-shell-navigation > a').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label'))), primary);
    await page.getByLabel('More', {exact:true}).click();
    assert.deepEqual(await page.locator('.app-shell-more-list a').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label'))), secondary);
    assert.equal(await page.locator('[data-app-nav-item]').count(), primary.length + secondary.length);
    assert.equal(await page.locator('[data-app-nav-item][href="/tasks"]').count(), 0);
    const controls = await page.locator('.app-shell-controls').evaluate(el => [...el.querySelectorAll('button')].filter(e => e.offsetParent).map(e => ({ width: e.getBoundingClientRect().width, height: e.getBoundingClientRect().height, transition: getComputedStyle(e).transitionDuration })));
    assert.ok(controls.every(e => e.width >= controlFloor(width) && e.height >= controlFloor(width))); assert.ok(controls.every(e => e.transition === '0s'));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.keyboard.press('Escape');
    if (width <= 760) await page.locator('#selfAvatar').click();
    await connectRecorder(page);
    await page.getByLabel('Call mode', {exact:true}).click(); await page.waitForFunction(() => document.querySelector('#callModeDialog')?.open);
    assert.equal(await page.locator('#callModeConsent').isChecked(), false);
    assert.equal(calls.some(isWriteCall), false, 'opening Call mode never starts recording');
    const box = await page.locator('#callModeDialog').boundingBox(); assert.ok(box.width >= Math.min(900, width - 40));
    await page.locator('#callModeClose').scrollIntoViewIfNeeded();
    await settles(async () => assert.equal(await page.locator('#callModeClose').evaluate(button => {
      const box = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }), true, 'the brief launcher leaves the popup close action pointer-accessible'));
    await page.getByLabel('Close Call Mode', {exact:true}).click(); await page.locator('#selfAvatar').click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    assert.deepEqual(errors, []);
  });
});

for (const width of [320, 390]) test(`phone destinations are named, separate 44px targets clear of the safe area at ${width}`, async t => {
  const { page } = await open(t, { width, minimal: true });
  const bar = await page.locator('.app-shell-navigation > a, .app-shell-more-toggle').evaluateAll(nodes => nodes.map(node => {
    const label = node.querySelector('.app-shell-nav-label'), box = node.getBoundingClientRect(), text = label.getBoundingClientRect();
    return { name: node.getAttribute('aria-label'), shown: label.innerText.trim(), labelVisible: text.width > 8 && text.height > 8 && getComputedStyle(label).clipPath === 'none', left: box.left, right: box.right, width: box.width, height: box.height, bottom: box.bottom };
  }));
  assert.deepEqual(bar.map(item => item.shown), ['Home', 'Deals', 'Leads', 'Calendar', 'Vendors', 'More']);
  assert.ok(bar.every(item => item.labelVisible), 'every phone destination shows its name');
  assert.ok(bar.every(item => item.width >= 44 && item.height >= 44), 'each target is at least 44px');
  for (const [i, item] of bar.entries()) if (i) assert.ok(item.left >= bar[i - 1].right, `${item.name} does not overlap ${bar[i - 1].name}`);
  const avatar = await page.locator('#selfAvatar').boundingBox();
  assert.ok(bar.at(-1).right <= avatar.x, 'destinations stop before the account control');
  assert.ok(bar.every(item => item.bottom <= 960), 'targets stay inside the viewport');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.locator('.app-shell-navigation > a').first().focus();
  const order = [await page.evaluate(() => document.activeElement.getAttribute('aria-label'))];
  for (let i = 0; i < bar.length - 1; i++) { await page.keyboard.press('Tab'); order.push(await page.evaluate(() => document.activeElement.getAttribute('aria-label'))); }
  assert.deepEqual(order, ['Home', 'Deals', 'Leads', 'Calendar', 'Vendors', 'More'], 'keyboard order follows the visible order');
});

// 200% browser zoom on a 1280x960 window is a 640x480 CSS-pixel viewport.
test('at 200% zoom exactly the active destination is current and the bar stays usable', async t => {
  const { page } = await open(t, { width: 640, height: 480, minimal: true });
  const current = () => page.locator('[data-app-nav-item][aria-current], [data-app-nav-item][aria-selected]').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label')));
  assert.deepEqual(await current(), ['Home'], 'only Home is current on the home route');
  const bar = await page.locator('.app-shell-navigation > a, .app-shell-more-toggle').evaluateAll(nodes => nodes.map(n => { const b = n.getBoundingClientRect(); return { name: n.getAttribute('aria-label'), width: b.width, height: b.height, left: b.left, right: b.right, visible: !!n.offsetParent }; }));
  assert.ok(bar.every(item => item.visible && item.width >= 44 && item.height >= 44), 'every destination stays visible at 44px');
  for (const [i, item] of bar.entries()) if (i) assert.ok(item.left >= bar[i - 1].right, `${item.name} does not overlap ${bar[i - 1].name}`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no horizontal scroll at 200% zoom');
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('link', { name: 'Calendar', exact: true }).click();
  await page.waitForURL(/\/calendar/);
  assert.deepEqual(await current(), ['Calendar'], 'only Calendar is current after navigating');
});

test('workspace pages have global controls and the standalone portal fits desktop and phone', async t => {
  const { page, errors } = await open(t, { reducedMotion: "reduce" });
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:960});
    for (const path of Object.keys(contract.routes)) {
      await page.goto(`http://localhost${path}`);
      if (path === '/client-portal') {
        await page.getByRole('heading', { name: 'Your client portal', exact: true }).waitFor();
        assert.equal(await page.getByLabel('Portal password').count(), 1);
        assert.equal(await page.locator('#appShell, #selfAvatar, #callModeButton, #colorAssistButton').count(), 0);
      } else {
        await page.waitForFunction(() => document.querySelector('#selfAvatar')?.textContent === 'J').catch(error => { error.message = `${path} ${width}px identity: ${error.message}`; throw error; });
        assert.equal(await page.getByLabel('Dark mode',{exact:true}).count(),1,path); assert.equal(await page.locator('#callModeButton').count(),1,path); assert.equal(await page.locator('#colorAssistButton').count(),1,path);
        assert.equal(await page.locator('[data-pref="density"], [data-pref="motion"]').count(),0,path);
      }
      const layout = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth, textOverflow: [...document.querySelectorAll("body *")].flatMap(e => [...e.childNodes].filter(n => n.nodeType === 3).map(n => { const r = document.createRange(); r.selectNodeContents(n); return { text:n.textContent, right:r.getBoundingClientRect().right, id:e.id, class:e.className }; })).filter(n=>n.right>innerWidth+1), offenders: [...document.querySelectorAll("body *")].filter(e => e.getBoundingClientRect().right > innerWidth + 1).map(e => ({ id: e.id, class: e.className, right: e.getBoundingClientRect().right })).slice(0,8) }));
      assert.ok(layout.scroll <= layout.width, `${path} ${width}px overflow: ${JSON.stringify(layout)}`);
      if (path === '/') { assert.equal(await page.locator('[href="/tasks"]').count(),0); await page.screenshot({path:new URL(`out/test-artifacts/w1b/regression/${width === 1440 ? 'desktop' : 'phone'}.png`,root).pathname,fullPage:true}); await page.locator('#selfAvatar').click(); await page.screenshot({path:new URL(`out/test-artifacts/w1b/regression/${width === 1440 ? 'desktop' : 'phone'}-account.png`,root).pathname,fullPage:true}); await page.locator('#selfAvatar').click(); }
    }
  }
  assert.deepEqual(errors, []);
});

test('an open Deal detail updates automatically without closing its popup', async t => {
  const { page, errors } = await open(t, { simulatedClock: true });
  await page.goto('http://localhost/deals');
  await page.locator('.card-open').first().click();
  await page.waitForFunction(() => !document.querySelector('#recordPanel')?.hidden);
  const name = await page.locator('#panelTitle').textContent();
  const before = await page.locator('#recordPanel').getAttribute('data-updated');
  await page.clock.fastForward(61_000);
  await page.waitForFunction(before => document.querySelector('#recordPanel')?.dataset.updated !== before, before);
  assert.equal(await page.locator('#panelTitle').textContent(), name);
  assert.equal(await page.locator('#recordPanel').evaluate(e => !e.hidden), true);
  await page.getByRole('button', { name: 'Back to deals', exact: true }).click();
  await page.clock.fastForward(61_000);
  assert.equal(await page.locator('#recordPanel').evaluate(e => !e.hidden), false);
  assert.deepEqual(errors, []);
});

test('PR182 account portal preserves immediate forward and return keyboard paths', async t => {
  const { page } = await open(t);
  await page.locator('#selfAvatar').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('#accountProfile').evaluate(n => document.activeElement === n), true);
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.locator('#selfAvatar').evaluate(n => document.activeElement === n), true);
  assert.equal(await page.locator('#accountMenu').isVisible(), false);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#accountMenu').isVisible(), false);
  assert.equal(await page.locator('#selfAvatar').evaluate(n => document.activeElement === n), true);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.locator('#accountSignOut').focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('#accountMenu').isVisible(), false);
  assert.equal(await page.locator('#selfAvatar').evaluate(n => document.activeElement === n), true);
});

for (const { name, path, updated, retry, error } of [
  { name:'Leads', path:'/leads?mode=live', updated:'#boardUpdated', retry:'#refreshBoard', error:'#leadBoardError' },
  { name:'Deals', path:'/deals?mode=live', updated:'#boardAsOf', retry:'#retryRead', error:'#boardStatusLabel' },
]) for (const status of [503,401,403]) test(`QA-008 ${name} failure and recovery after ${status}`, async t => {
  const server = await (await createQaServer()).start();
  t.after(()=>server.close());
  const origin=server.origin;
  const response=await fetch(origin+'/api/test/seed',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({namespace:`freshness-${name.toLowerCase()}-${status}`,viewer:'joe',variant:'realistic'})});
  assert.equal(response.status,200);
  const {cookie}=await response.json();
  const browser=await chromium.launch();t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.context().addCookies([cookie]);
  let refused=true;
  const intercept=route=>refused?route.fulfill({status,json:{ok:false,error:status===401?'unauthorized':status===403?'forbidden':'temporarily_unavailable',code:status===401?'unauthorized':status===403?'forbidden':'temporarily_unavailable'}}):route.continue();
  await page.route('**/api/**',intercept);
  await page.route('**/mcp',intercept);
  const retryAndSettle = async outcome => {
    const before = name === 'Deals'
      ? await page.evaluate(async () => (await import('/js/pipeline.js')).state.boardSync.stats()) : null;
    await page.locator(retry).click();
    if (name === 'Leads') await page.waitForFunction(()=>document.querySelector('#leadBoard')?.getAttribute('aria-busy')==='false');
    else await waitForAsync(page, async ({before,outcome}) => {
      const sync = (await import('/js/pipeline.js')).state.boardSync;
      const stats = sync.stats(), status = sync.status();
      return stats.board_reads > before.board_reads && stats[outcome] > before[outcome]
        && !status.board_read_in_flight && !status.refresh_pending;
    }, {before,outcome});
  };
  await page.goto(origin+path);
  if ([401,403].includes(status)) {
    await page.waitForURL('**/public-shell/session-ended.html');
    assert.equal(await page.locator('#selfAvatar').count(),0);
    refused=false; await page.goto(origin+path);
    await page.waitForFunction(({updated})=>document.querySelector(updated)?.textContent.startsWith('Updated '),{updated});
    assert.match(await page.locator(updated).textContent(),/^Updated /);
    return;
  }
  await page.waitForFunction(({error})=>/interrupted|sign.in|reconnecting|offline|error/i.test(document.querySelector(error)?.textContent||''),{error});
  assert.equal((await page.locator(updated).textContent()).trim(),'Unavailable');
  if (name === 'Deals') await waitForAsync(page, async () => {
    const sync = (await import('/js/pipeline.js')).state.boardSync;
    return sync.stats().board_failed > 0 && !sync.status().board_read_in_flight && !sync.status().refresh_pending;
  });
  await retryAndSettle('board_failed');
  await page.waitForFunction(({error})=>/interrupted|sign.in|reconnecting|offline|error/i.test(document.querySelector(error)?.textContent||''),{error});
  assert.equal((await page.locator(updated).textContent()).trim(),'Unavailable');
  refused=false;
  await retryAndSettle('board_applied');
  await page.waitForFunction(({updated})=>document.querySelector(updated)?.textContent.startsWith('Updated '),{updated});
  assert.match(await page.locator(updated).textContent(),/^Updated /);
  refused=true;
  await retryAndSettle('board_failed');
  await page.waitForFunction(({error})=>/interrupted|sign.in|reconnecting|offline|error/i.test(document.querySelector(error)?.textContent||''),{error});
  assert.doesNotMatch(await page.locator(updated).textContent(),/Updating/);
});

for (const [width, height] of [[390, 960], [1440, 960], [390, 600], [390, 700]]) test(`help walkthrough explains real controls and can be skipped at ${width}x${height}`, async t => {
  const { page, errors, calls } = await open(t, { width, height });
  const entry = page.getByRole('button', { name: 'How DoctorCRE works', exact: true });
  const guide = page.getByRole('dialog', { name: 'How DoctorCRE works', exact: true });
  await connectRecorder(page);
  await page.locator('#selfAvatar').click();
  await entry.click();
  await guide.waitFor();
  assert.equal(await guide.getByRole('button', { name: 'Back', exact: true }).isDisabled(), true);
  const steps = [
    ['Home', '[data-app-nav-item][href="/"]'], ['Deals', '[data-app-nav-item][href="/deals"]'],
    ['Leads', '[data-app-nav-item][href="/leads"]'], ['Calendar', '[data-app-nav-item][href="/calendar"]'],
    ['Call mode', '#callModeButton'],
  ];
  for (const [index, [title, selector]] of steps.entries()) {
    assert.equal(await page.locator(selector).count(), 1, `${title} target exists`);
    assert.equal(await page.locator(selector).isVisible(), true, `${title} target visible`);
    await guide.getByRole('heading', { name: title, exact: true }).waitFor();
    assert.match(await guide.textContent(), new RegExp(`${index + 1} of ${steps.length}`));
    const geometry = await page.evaluate(({ selector }) => {
      const target = document.querySelector(selector), guide = document.querySelector('[data-walkthrough]');
      const a = target.getBoundingClientRect(), b = guide.getBoundingClientRect();
      return {
        highlighted: target.classList.contains('app-walkthrough-target'), visible: a.width > 0 && a.height > 0,
        targetFits: a.x >= 0 && a.y >= 0 && a.right <= innerWidth && a.bottom <= innerHeight,
        guideFits: b.x >= 0 && b.y >= 0 && b.right <= innerWidth && b.bottom <= innerHeight,
        overlap: a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top,
      };
    }, { selector });
    assert.deepEqual(geometry, { highlighted: true, visible: true, targetFits: true, guideFits: true, overlap: false }, title);
    await mkdir(new URL('out/test-artifacts/walkthrough/', root), { recursive: true });
    await page.locator(selector).evaluate(async node => { await Promise.all(node.getAnimations().map(animation => animation.finished)); });
    assert.equal(await page.locator(selector).evaluate(node => getComputedStyle(node).outlineStyle), 'solid');
    if (index === 0 || index === 4) await page.screenshot({ path: fileURLToPath(new URL(`out/test-artifacts/walkthrough/${width}-${height}-${index}.png`, root)) });
    if (index === 1) {
      await guide.getByRole('button', { name: 'Back', exact: true }).click();
      await guide.getByRole('heading', { name: 'Home', exact: true }).waitFor();
      await guide.getByRole('button', { name: 'Next', exact: true }).click();
    }
    await guide.getByRole('button', { name: index === steps.length - 1 ? 'Done' : 'Next', exact: true }).click();
  }
  assert.equal(await guide.count(), 0);
  assert.equal(await page.locator('#callModeDialog').count(), 0, 'walkthrough does not build Call Mode');
  assert.equal(calls.some(call => call.url === '/js/call-mode.js'), false, 'walkthrough does not load Call Mode');
  assert.equal(await page.locator('.app-walkthrough-target').count(), 0);
  assert.equal(await page.locator('#selfAvatar').evaluate(node => node === document.activeElement), true);
  for (const close of ['Skip walkthrough', 'Escape']) {
    await page.locator('#selfAvatar').click(); await entry.click();
    await guide.getByRole('heading', { name: 'Home', exact: true }).waitFor();
    if (close === 'Escape') await page.keyboard.press('Escape');
    else await guide.getByRole('button', { name: close }).click();
    assert.equal(await guide.count(), 0);
    assert.equal(await page.locator('.app-walkthrough-target').count(), 0);
    assert.equal(await page.locator('#selfAvatar').evaluate(node => node === document.activeElement), true);
  }
  assert.equal(new URL(page.url()).pathname, '/');
  assert.deepEqual(errors, []);
});

test('walkthrough skips unavailable Call Mode', async t => {
  const { page } = await open(t, { callUnavailable: true, live: true, minimal: true, engineSignIn: true });
  await page.locator('#selfAvatar').click();
  await page.locator('#callModeRetry').waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'How DoctorCRE works', exact: true }).click();
  const guide = page.getByRole('dialog', { name: 'How DoctorCRE works', exact: true });
  for (let index = 0; index < 4; index++) await guide.getByRole('button', { name: 'Next', exact: true }).click();
  await guide.getByRole('heading', { name: 'Ask Doc', exact: true }).waitFor();
  assert.equal(await guide.locator('[data-next]').textContent(), 'Done');
  await guide.getByRole('button', { name: 'Done', exact: true }).click();
  assert.equal(await guide.count(), 0);
});

test('walkthrough removes a Call mode target that becomes unavailable', async t => {
  const { page } = await open(t, { live: true, minimal: true, engineSignIn: true });
  await connectRecorder(page);
  await page.locator('#selfAvatar').click();
  await page.getByRole('button', { name: 'How DoctorCRE works', exact: true }).click();
  const guide = page.getByRole('dialog', { name: 'How DoctorCRE works', exact: true });
  for (let index = 0; index < 5; index++) await guide.getByRole('button', { name: 'Next', exact: true }).click();
  await page.evaluate(() => { document.getElementById('callModeButton').hidden = true; });
  await guide.getByRole('heading', { name: 'Ask Doc', exact: true }).waitFor();
  assert.equal(await page.locator('#callModeButton.app-walkthrough-target').count(), 0);
  assert.equal(await guide.locator('[data-progress]').textContent(), '5 of 5');
  await guide.getByRole('button', { name: 'Done', exact: true }).click();
  assert.equal(await guide.count(), 0);
});

test('walkthrough stays static with reduced motion and follows Ask Doc across phone resize', async t => {
  const { page } = await open(t, { width: 1280, reducedMotion: 'reduce', live: true, minimal: true, engineSignIn: true });
  const guide = page.getByRole('dialog', { name: 'How DoctorCRE works', exact: true });
  await page.evaluate(() => {
    window.walkthroughScrollBehaviors = [];
    const scroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function(options) { window.walkthroughScrollBehaviors.push(options?.behavior); return scroll.call(this, options); };
  });
  await connectRecorder(page);
  assert.equal(await guide.count(), 0, 'walkthrough starts only from help');
  await page.locator('#selfAvatar').click();
  await page.getByRole('button', { name: 'How DoctorCRE works', exact: true }).click();
  assert.equal(await page.locator('.app-walkthrough-target').evaluate(node => getComputedStyle(node).animationName), 'none');
  for (let index = 0; index < 4; index++) {
    await guide.getByRole('button', { name: 'Next', exact: true }).click();
    assert.equal(await page.locator('.app-walkthrough-target').evaluate(node => getComputedStyle(node).animationName), 'none');
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => {
    const target = document.getElementById('askDocLink'), a = target.getBoundingClientRect();
    return a.width > 0 && a.left >= 0 && a.right <= innerWidth && a.top >= 0 && a.bottom <= innerHeight;
  });
  assert.equal(await page.locator('#askDocLink').evaluate(node => getComputedStyle(node).animationName), 'none');
  await guide.getByRole('button', { name: 'Next', exact: true }).click();
  assert.equal(await page.locator('#callModeButton').evaluate(node => getComputedStyle(node).animationName), 'none');
  assert.deepEqual(await page.evaluate(() => window.walkthroughScrollBehaviors.every(behavior => behavior === 'instant')), true);
  await page.evaluate(() => window.dispatchEvent(new Event('doctorcre-session-invalidated')));
  assert.equal(await guide.count(), 0);
  assert.equal(await page.locator('.app-walkthrough-target').count(), 0);
});

test('walkthrough measures Ask Doc after making room when the window turns between phone and computer', async t => {
  const { page } = await open(t, { width: 390, live: true, minimal: true, engineSignIn: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#selfAvatar').click();
  await page.getByRole('button', { name: 'How DoctorCRE works', exact: true }).click();
  const guide = page.getByRole('dialog', { name: 'How DoctorCRE works', exact: true });
  for (let index = 0; index < 4; index++) await guide.getByRole('button', { name: 'Next', exact: true }).click();
  await guide.getByRole('heading', { name: 'Ask Doc', exact: true }).waitFor();
  const placement = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => {
    const node = document.querySelector('[data-walkthrough]'), box = node.getBoundingClientRect();
    const target = document.getElementById('askDocLink').getBoundingClientRect();
    const overlaps = target.left < box.right && target.right > box.left && target.top < box.bottom && target.bottom > box.top;
    done({ position: node.dataset.position, level: Math.round(box.top) === Math.round(Math.max(12, target.top)), overlaps });
  }))));
  const phone = await placement();
  assert.equal(phone.overlaps, false, 'on a phone the guide leaves Ask Doc in view');
  await page.setViewportSize({ width: 1024, height: 768 });
  assert.deepEqual(await placement(), { position: 'beside', level: true, overlaps: false }, 'on a computer the guide sits level with Ask Doc');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.deepEqual(await placement(), phone, 'back on a phone the guide sits where it first did');
});

for (const actor of ['joe', 'dell']) test(`first verified ${actor} sign-in opens the walkthrough once in this browser and Help replays it`, async t => {
  const { page, errors } = await open(t, { actor, live: true, minimal: true, firstSignIn: true, width: actor === 'joe' ? 390 : 1280 });
  const guide = page.getByRole('dialog', { name: 'How DoctorCRE works', exact: true });
  await guide.waitFor();
  await guide.getByRole('heading', { name: 'Home', exact: true }).waitFor();
  await connectRecorder(page);
  await page.waitForFunction(() => document.querySelector('[data-walkthrough] [data-progress]')?.textContent === '1 of 5');
  await mkdir(new URL('out/test-artifacts/walkthrough/', root), { recursive: true });
  await page.screenshot({ path: fileURLToPath(new URL(`out/test-artifacts/walkthrough/first-signin-${actor}.png`, root)) });
  await guide.getByRole('button', { name: 'Skip walkthrough' }).click();
  assert.equal(await guide.count(), 0);
  await page.locator('#selfAvatar').click();
  await page.getByLabel('Dark mode', { exact: true }).click();
  await page.reload();
  await page.waitForFunction(() => ['J','D'].includes(document.querySelector('#selfAvatar')?.textContent));
  await page.waitForLoadState('networkidle');
  assert.equal(await guide.count(), 0, 'theme changes and reload preserve the first-use preference');
  await page.locator('#selfAvatar').click();
  await page.getByRole('button', { name: 'How DoctorCRE works', exact: true }).click();
  await guide.getByRole('heading', { name: 'Home', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await guide.count(), 0);
  assert.deepEqual(errors, []);
});

test('a returning partner does not suppress another partner’s first Home walkthrough', async t => {
  const { page, errors } = await open(t, { actor: 'dell', minimal: true, firstSignIn: true });
  await page.evaluate(() => localStorage.setItem('doctorcre.visual-preferences', JSON.stringify({ walkthroughSeen: { joe: true } })));
  await page.goto('http://localhost/?mode=live');
  const guide = page.getByRole('dialog', { name: 'How DoctorCRE works', exact: true });
  await guide.waitFor();
  await connectRecorder(page);
  for (let index = 0; index < 4; index++) await guide.getByRole('button', { name: 'Next', exact: true }).click();
  assert.equal(await guide.locator('[data-progress]').textContent(), '5 of 5');
  await guide.getByRole('button', { name: 'Done', exact: true }).click();
  await page.locator('#selfAvatar').click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByRole('heading', { name: 'Session ended' }).waitFor();
  await page.route('**/auth/session', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ actor: { slug: 'joe' }, csrf_token: 'synthetic-joe-token' }) }));
  await page.goto('http://localhost/?mode=live');
  await page.getByRole('button', { name: 'Joe: account and settings', exact: true }).waitFor();
  await page.waitForLoadState('networkidle');
  assert.equal(await guide.count(), 0, 'the returning partner keeps their preference through another partner and sign-out');
  assert.deepEqual(errors, []);
});

test('automatic walkthrough waits for verified Home and preserves deep-link entry', async t => {
  const { page, errors } = await open(t, { minimal: true, firstSignIn: true });
  const guide = page.getByRole('dialog', { name: 'How DoctorCRE works', exact: true });
  await page.route('**/auth/session', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
  await page.goto('http://localhost/?mode=live');
  await page.getByText('Sign-in unavailable', { exact: true }).waitFor();
  assert.equal(await guide.count(), 0);
  await page.unroute('**/auth/session');
  await page.goto('http://localhost/calendar?mode=live');
  await page.getByRole('button', { name: 'Joe: account and settings', exact: true }).waitFor();
  await page.waitForLoadState('networkidle');
  assert.equal(await guide.count(), 0, 'the guide does not interrupt a deep-linked workflow');
  await page.goto('http://localhost/?mode=live');
  await guide.getByRole('heading', { name: 'Home', exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

test('storage denial keeps the first-use walkthrough usable without reopening during this document', async t => {
  const { page, errors } = await open(t, { minimal: true, firstSignIn: true });
  await page.addInitScript(() => {
    for (const method of ['getItem', 'setItem']) {
      const original = Storage.prototype[method];
      Storage.prototype[method] = function(key, ...args) {
        if (key === 'doctorcre.visual-preferences') throw new Error('Synthetic storage denial');
        return original.call(this, key, ...args);
      };
    }
  });
  await page.goto('http://localhost/?mode=live');
  const guide = page.getByRole('dialog', { name: 'How DoctorCRE works', exact: true });
  await guide.waitFor();
  await guide.getByRole('button', { name: 'Skip walkthrough' }).click();
  // The identity refresh reuses the trusted sign-in check, so await that check rather than a request.
  await page.evaluate(async () => {
    window.dispatchEvent(new Event('online'));
    await (await import('/js/private-session.js')).privateSession().verify();
    await new Promise(requestAnimationFrame);
  });
  await page.waitForLoadState('networkidle');
  assert.equal(await guide.count(), 0);
  assert.deepEqual(errors, []);
});

test('session revocation during the lazy walkthrough load does not expose or remember the guide', async t => {
  const { page, errors } = await open(t, { minimal: true, firstSignIn: true });
  let release, loading;
  const held = new Promise(resolve => { release = resolve; });
  const requested = new Promise(resolve => { loading = resolve; });
  await page.route('**/js/app-walkthrough.js', async route => { loading(); await held; await route.fallback(); });
  await page.goto('http://localhost/?mode=live');
  await requested;
  await page.evaluate(async () => (await import('/js/private-session.js')).privateSession().revoke());
  release();
  await page.getByRole('heading', { name: 'Session ended', exact: true }).waitFor();
  assert.equal(await page.getByRole('dialog', { name: 'How DoctorCRE works', exact: true }).count(), 0);
  await page.unroute('**/js/app-walkthrough.js');
  await page.goto('http://localhost/?mode=live');
  await page.getByRole('dialog', { name: 'How DoctorCRE works', exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

for (const hasTouch of [false, true]) test(`rail footer controls stay separated and usable in both themes with ${hasTouch ? 'touch' : 'a mouse'}`, async t => {
  const { page } = await open(t, { width: 1280, hasTouch, live: true });
  const plus = page.getByRole('button', { name: 'Quick add', exact: true });
  const avatar = page.locator('#selfAvatar');
  for (const theme of ['dark', 'light']) {
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
    const a = await plus.boundingBox(), b = await avatar.boundingBox();
    assert.ok(a && b);
    assert.deepEqual([a.width, a.height, b.width, b.height], Array(4).fill(hasTouch ? 44 : 32));
    assert.ok(b.y - (a.y + a.height) >= 8, 'footer controls have breathing room');
    assert.ok(Math.abs(a.x + a.width / 2 - b.x - b.width / 2) < 1, 'footer controls align');
    await plus.click();
    assert.equal(await page.locator('dialog.quick-add').isVisible(), true);
    await page.keyboard.press('Escape');
    await avatar.click();
    assert.equal(await page.locator('#accountMenu').isVisible(), true);
    await page.keyboard.press('Escape');
    if (theme === 'dark') await page.getByLabel('Dark mode', { exact: true }).click();
  }
});

for (const height of [340, 360]) test(`rail footer stays visible at 1280x${height}`, async t => {
  const { page } = await open(t, { width: 1280, height, live: true });
  for (const theme of ['dark', 'light']) {
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
    const home = page.locator('.app-shell-navigation > a').first();
    await home.focus();
    assert.ok(await home.evaluate(node => {
      const menu = node.closest('.app-shell-menu').getBoundingClientRect();
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return rect.top - parseFloat(style.outlineWidth) - parseFloat(style.outlineOffset) >= menu.top;
    }), 'Home focus outline fits inside the scrolling menu');
    const boxes = await page.locator('.app-shell-controls :is(.quick-add-trigger, #selfAvatar)').evaluateAll(nodes => nodes.map(node => {
      const r = node.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    }));
    assert.equal(boxes.length, 2);
    for (const box of boxes) assert.ok(box.top >= 0 && box.bottom <= height && box.left >= 0 && box.right <= 1280, 'control fits viewport');
    assert.ok(boxes[1].top - boxes[0].bottom >= 8, 'controls are separated');
    if (theme === 'dark') await page.getByLabel('Dark mode', { exact: true }).click();
  }
});

test('touch bottom bar retains its controls at 820px', async t => {
  const { page } = await open(t, { width: 820, height: 600, hasTouch: true, live: true });
  const controls = page.locator('.app-shell-controls');
  assert.equal(await controls.evaluate(node => getComputedStyle(node).flexDirection), 'row');
  const avatar = page.locator('#selfAvatar');
  assert.equal(await avatar.evaluate(node => getComputedStyle(node).borderRadius), '50%');
  const box = await avatar.boundingBox();
  assert.ok(box && box.y >= 0 && box.y + box.height <= 600);
});
