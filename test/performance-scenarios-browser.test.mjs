import { temporaryDirectory } from '../scripts/temp-directory.mjs';
import { CHROMIUM_SAFETY_ARGS } from '../scripts/chromium-safety-args.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildArtifact } from '../scripts/artifact.mjs';
import { chromium } from './browser-harness.mjs';
import { profile, screens } from '../scripts/performance-scenarios.mjs';
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";

test('the phone Relationships performance scenario opens the visible connection detail', async t => {
  const outDir=await temporaryDirectory('doctorcre-perf-artifact-');
  t.after(()=>rm(outDir,{recursive:true,force:true}));
  await buildArtifact({root:fileURLToPath(new URL('../',import.meta.url)),outDir});
  const server = await startFixtureServer({env:{DOCTORCRE_FIXTURE_ROOT:join(outDir,'site')}});
  t.after(() => server.stop());
  const browser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: profile.viewport, isMobile: true, hasTouch: true });
  await page.route('**/*', route => new URL(route.request().url()).origin === server.url ? route.continue() : route.abort());
  const scripts = new Map(), reads = [];
  page.on('response', response => {
    if (response.request().resourceType() === 'script') reads.push((async () => {
      assert.equal(response.ok(), true, response.url());
      scripts.set(response.url(), (await response.body()).length);
    })());
  });
  const screen = screens.find(screen => screen.id === 'relationships');
  await page.goto(server.url + screen.route, { waitUntil: 'networkidle' });
  await page.locator(screen.ready).first().waitFor({ state: 'visible', timeout: 10000 });
  await page.locator(screen.tap).first().tap();
  await page.waitForFunction(screen.complete);
  assert.match(await page.locator('.relationship-dialog').innerText(), /Demo Healthcare Lending/);
  assert.match(await page.locator('.relationship-dialog').innerText(), /Can introduce/);
  await Promise.all(reads);
  const budget = JSON.parse(await readFile(new URL('../contracts/performance-budget.v1.json', import.meta.url)));
  const bytes = [...scripts.values()].reduce((total, size) => total + size, 0);
  assert.ok(bytes <= budget.screens.relationships.jsBytes.limit,
    `Relationships loaded ${bytes} JS bytes, budget ${budget.screens.relationships.jsBytes.limit}`);
});

test('the phone Deals performance scenario opens the tapped deal', async t => {
  const outDir = await temporaryDirectory('doctorcre-perf-deals-');
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root: fileURLToPath(new URL('../', import.meta.url)), outDir });
  const server = await startFixtureServer({ env: { DOCTORCRE_FIXTURE_ROOT: join(outDir, 'site') } });
  t.after(() => server.stop());
  const browser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: profile.viewport, isMobile: true, hasTouch: true });
  const screen = screens.find(screen => screen.id === 'deals');
  await page.goto(server.url + screen.route, { waitUntil: 'networkidle' });
  await page.locator(screen.ready).first().waitFor({ state: 'visible', timeout: 10000 });
  await page.locator(screen.tap).first().tap();
  await page.waitForFunction(screen.complete, null, { timeout: 10000 });
  assert.equal(await page.locator('#panelTitle').textContent(), 'Demo Specialty Clinic');
});

test('phone task guard exercises useful outcomes against the built fixture', async t => {
  const scenarios = await import('../scripts/performance-scenarios.mjs');
  const expected = ['task-leads', 'task-deal-link', 'task-deal-draft', 'task-tour-library', 'task-tour-offline'];
  assert.deepEqual(scenarios.tasks?.map(task => task.id), expected);
  const outDir = await temporaryDirectory('doctorcre-task-artifact-');
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root: fileURLToPath(new URL('../', import.meta.url)), outDir });
  const server = await startFixtureServer({ env: { DOCTORCRE_FIXTURE_ROOT: join(outDir, 'site') } });
  t.after(() => server.stop());
  const browser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
  t.after(() => browser.close());
  for (const task of scenarios.tasks) await t.test(task.id, async () => {
    const context = await browser.newContext({ viewport: profile.viewport, isMobile: true, hasTouch: true,
      serviceWorkers: task.id === 'task-tour-offline' ? 'allow' : 'block' });
    try {
      const page = await context.newPage();
      const cdp = ['task-tour-offline', 'task-leads'].includes(task.id) ? await scenarios.applyPhoneProfile(context, page) : undefined;
      const result = await scenarios.runTaskScenario({ page, context, origin: server.url, task, cdp }).catch(async error => {
        if (task.id === 'task-tour-offline') t.diagnostic(JSON.stringify(await page.evaluate(() => ({
          online: navigator.onLine, status: document.querySelector('#day-status')?.textContent,
          stops: document.querySelectorAll('.day-stop').length,
        }))));
        throw error;
      });
      assert.ok(result.lcpMs > 0, 'retain LCP alongside useful task readiness');
      assert.ok(result.usefulMs > 0);
      assert.ok(Number.isInteger(result.requestCount) && result.requestCount > 0);
      assert.ok(result.criticalBytes > 0);
      assert.equal(result.reads.length, result.requestCount);
      if (task.id === 'task-leads') {
        assert.equal(result.reads.filter(name => name === 'lead-board').length, 4);
        const budget = JSON.parse(await readFile(new URL('../contracts/performance-budget.v1.json', import.meta.url)));
        assert.ok(result.criticalBytes <= budget.screens[task.id].criticalBytes.limit,
          `Lead task loaded ${result.criticalBytes} bytes, budget ${budget.screens[task.id].criticalBytes.limit}`);
      }
      if (task.id === 'task-tour-offline') assert.ok(result.resources.some(resource => resource.serviceWorker && resource.bytes > 0), 'include worker-owned shell preparation bytes');
      assert.deepEqual(result.errors, []);
    } finally { await context.close(); }
  });
});


test('Home timing covers root Home', () => { assert.equal(screens.find(screen => screen.id === 'home').route, '/'); });
test('Tours guidance keeps its phone width while the shared shell loads', async t => {
  const outDir = await temporaryDirectory('doctorcre-tour-paint-');
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root: fileURLToPath(new URL('../', import.meta.url)), outDir });
  const server = await startFixtureServer({ env: { DOCTORCRE_FIXTURE_ROOT: join(outDir, 'site') } });
  t.after(() => server.stop());
  const browser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
  t.after(() => browser.close());
  for (const width of [390, 820]) await t.test(`${width}px touch viewport`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
    try {
      const page = await context.newPage();
      await page.route('**/*', route => new URL(route.request().url()).origin === server.url ? route.continue() : route.abort());
      let release;
      const shell = new Promise(resolve => { release = resolve; });
      await page.route('**/js/app-shell.js', async route => { await shell; await route.continue(); });
      await page.goto(server.url + '/tours', { waitUntil: 'commit' });
      const guidance = page.locator('.tour-library-page > p');
      await guidance.waitFor({ state: 'visible' });
      const before = await guidance.boundingBox();
      release();
      await page.locator('#appSidebarToggle').waitFor({ state: 'visible' });
      const after = await guidance.boundingBox();
      assert.equal(after.width, before.width, 'Shell mounting must not grow the guidance into a later LCP candidate');
      assert.equal(after.height, before.height, 'Guidance must retain its line wrapping');
    } finally { await context.close(); }
  });
});


test('Home performance card opening survives calendar, month and Chicago DST boundaries', async t => {
  const { applyPhoneProfile } = await import('../scripts/performance-scenarios.mjs');
  const outDir = await temporaryDirectory('doctorcre-home-clock-');
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root: fileURLToPath(new URL('../', import.meta.url)), outDir });
  const server = await startFixtureServer({ env: { DOCTORCRE_FIXTURE_ROOT: join(outDir, 'site') } });
  t.after(() => server.stop());
  const browser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
  t.after(() => browser.close());
  const home = screens.find(screen => screen.id === 'home');
  for (const now of ['2026-11-05T18:00:00Z', '2026-11-01T04:59:59Z', '2026-11-01T05:00:00Z',
    '2026-11-01T06:59:59Z', '2026-11-01T07:00:00Z', '2026-03-08T07:59:59Z', '2026-03-08T08:00:00Z']) {
    await t.test(now, async () => {
      const context = await browser.newContext({ viewport: profile.viewport, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
      try {
        const page = await context.newPage();
        await page.clock.setFixedTime(new Date(now));
        await applyPhoneProfile(context, page);
        await page.goto(server.url + home.route, { waitUntil: 'networkidle' });
        assert.equal(await page.evaluate(() => new Date().toISOString()), new Date(now).toISOString());
        await page.locator(home.ready).first().waitFor();
        await page.locator(home.tap).first().tap();
        await page.waitForFunction(home.complete);
        assert.equal(await page.locator('.home-inline-review').count(), 1, 'timed opening shows the selected card review');
        const elapsed = await page.evaluate(async () => {
          const started = performance.now();
          await new Promise(resolve => setTimeout(() => requestAnimationFrame(resolve), 25));
          return performance.now() - started;
        });
        assert.ok(elapsed >= 25, 'calendar pin preserves timers and the monotonic measurement clock');
      } finally { await context.close(); }
    });
  }
});
