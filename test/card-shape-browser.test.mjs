import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { routeLeads } from './leads-browser-fixture.mjs';
import { chromium } from './browser-harness.mjs';
import { ownedFixtureServer as fixtureServer } from './fixture-probe.ts';
import { controlFloor } from "./control-floor.ts";

let server, browser;
before(async () => { server = await fixtureServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await server?.close(); });
for (const width of [390, 1440]) for (const theme of ['light', 'dark']) test(`shared cards at ${width} in ${theme}`, async t => {
  const page = await browser.newPage({ viewport: { width, height: 1000 }, reducedMotion: 'reduce' });
  t.after(() => page.close());
  await page.addInitScript(theme => localStorage.setItem('doctorcre.visual-preferences', JSON.stringify({ theme, walkthroughSeen: { joe: true, dell: true } })), theme);
  for (const [surface, path, selector] of [['home', '/', '.home-slice [data-inbox-row]'],['deals-board', '/deals', '.kanban-column .kanban-card'], ['deals-list', '/deals?view=list', '.deal-row'], ['parked', '/deals', '.parked-card'], ['email-deal', '/deals?deal=d01', '#panelEmailFollowups article'], ['leads', '/leads', '.lead-card'], ['leads-list', '/leads', '.filtered-list .lead-card']]) {
    if (surface.startsWith('leads')) await routeLeads(page);
    await page.goto(`${surface.startsWith('leads') ? 'http://localhost' : server.origin}${path}`);
    if (surface === 'leads-list') { await page.locator('.lead-card').first().waitFor(); await page.locator('#stageFilter').selectOption('archived'); }
    if (surface === 'parked') await page.locator('.parked-lane > summary').click();
    await page.locator(selector).first().waitFor();
    await page.locator(selector).first().scrollIntoViewIfNeeded();
    const dir = 'out/test-artifacts/card-shape/after';
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: `${dir}/${surface}-${width}-${theme}.png` });
    await writeFile(`${dir}/${surface}-${width}-${theme}.json`, JSON.stringify(await page.locator(selector).evaluateAll(cards => cards.map(card => ({ height: card.getBoundingClientRect().height, text: card.textContent, radius: getComputedStyle(card).borderRadius, border: getComputedStyle(card).borderWidth }))), null, 2));
    const card = page.locator(selector).first();
    if (surface === 'home') {
      assert.equal(await card.getByRole('heading', { level: 3 }).count(), 1);
      assert.ok((await card.getByRole('heading', { level: 3 }).innerText()).trim());
    } else {
      assert.equal(await card.locator('.work-card-title').count(), 1);
      assert.equal(await card.locator('.work-card-meta').count(), 1);
    }
    if (surface === 'deals-board') {
      const style = await card.evaluate(node => { const s = getComputedStyle(node); return { radius: parseFloat(s.borderRadius), border: parseFloat(s.borderLeftWidth), background: s.backgroundColor }; });
      assert.ok(style.radius > 0 && style.border > 0 && style.background !== 'rgba(0, 0, 0, 0)', `${surface} has a tile surface`);
      const overflowing = await page.locator(selector).evaluateAll(cards =>
        cards.filter(card => card.scrollWidth > card.clientWidth).map(card => card.getAttribute('aria-label')));
      assert.deepEqual(overflowing, [], 'board cards wrap their contents within the tile');
      assert.equal(await page.locator('.kanban-card:not(.parked-card) .work-card-status').count(), 0, 'column stage is not a chip');
    }
    if (surface.startsWith('leads')) {
      assert.match(await card.locator('.work-card-title').innerText(), /^Dr\. Example \d+$/);
      assert.equal(await card.locator('.work-card-meta').innerText(), 'Unclaimed');
      assert.equal(await card.locator('.work-card-body').count(), 0, 'lead timing and contact details belong in the drawer');
    }
    if (surface === 'deals-list' && width === 1440) {
      const title = await card.locator('.work-card-title').boundingBox();
      const phase = await card.locator('..').getByRole('heading', { level: 3 }).boundingBox();
      const next = await card.locator('.deal-row-next').boundingBox();
      const owner = await card.locator('.work-card-meta').boundingBox();
      assert.ok(owner.x + owner.width <= width, 'owner is inside the viewport');
      assert.ok(phase.y < title.y, 'the phase heading precedes its deals');
      assert.ok(title.x < next.x && next.x < owner.x, 'desktop has name, next step and owner columns');
      assert.ok(Math.abs(title.y - owner.y) < 25, 'owner shares the title row');
      assert.ok((await card.boundingBox()).height <= 160, 'list rows stay compact');
    }
    if (surface === 'email-deal') assert.equal(await card.locator('.work-card-status').count(), 0, 'proposal type is not a state');

    for (const target of await page.locator(selector).first().locator('button:visible, a:visible, summary:visible, select:visible').all()) {
      const box = await target.boundingBox();
      assert.ok(box.height >= controlFloor(width) && box.width >= controlFloor(width), `${surface} has full-size targets`);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${surface} fits`);
  }
});
