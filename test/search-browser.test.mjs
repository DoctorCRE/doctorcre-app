import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from './browser-harness.mjs';
import { ownedFixtureServer as fixtureServer } from './fixture-probe.ts';
import { directoryFixture } from './fixtures/vendor-directory.synthetic.mjs';
import { detail, emptyQuietFollowUps, leads, workspace } from './leads-workspace-fixture.mjs';
import { SAVED_VIEWS_KEY } from '../js/search-model.js';
const scopedViewsKey = `${SAVED_VIEWS_KEY}:joe`;

test('S2 saved search stays under the keyboard while its results update', async t => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const artifacts = new URL('../out/test-artifacts/s2-verification/', import.meta.url);
  await mkdir(artifacts, { recursive: true });
  for (const width of [1440, 390]) for (const theme of ['dark', 'light']) for (const [label, name] of [
    ['plain', 'Demo saved search'], ['punctuation', `Demo's "saved" <search> & view`],
  ]) {
    await t.test(`${width} ${theme} ${label}`, async () => {
      const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 960 }, reducedMotion: 'reduce' });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(({ theme, key, name }) => {
        localStorage.setItem('doctorcre.visual-preferences', JSON.stringify({ theme }));
        localStorage.setItem(key, JSON.stringify([{ name, query: 'Demo Dental', kinds: [] }]));
      }, { theme, key: scopedViewsKey, name });
      await page.route('**/api/**', route => route.fulfill({ json: {} }));
      await page.goto(`${server.origin}/search?mode=fixture&q=Demo`);
      const title = await page.getByRole('heading', { level: 1, name: 'Search' }).boundingBox();
      assert.ok(title.y < (await page.getByRole('searchbox', { name: 'Name, email or domain' }).boundingBox()).y);
      const saved = page.getByRole('link', { name, exact: true });
      await saved.waitFor({ state: 'visible' });
      await saved.focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('#searchResults').getAttribute('aria-busy') === 'false');
      assert.equal(await page.locator('#searchQuery').inputValue(), 'Demo Dental');
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.view), name);
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.rename), name);
      await page.screenshot({ path: new URL(`search-${width}-${theme}-${label}.png`, artifacts).pathname });
      await page.locator('#resetViewsButton').click();
      assert.equal(await page.locator('[data-view]').count(), 0);
      assert.equal(await page.evaluate(key => localStorage.getItem(key), scopedViewsKey), '[]');
      await page.locator('#saveViewName').fill('Demo replacement');
      await page.locator('#saveViewButton').click();
      assert.equal(await page.getByRole('link', { name: 'Demo replacement', exact: true }).isVisible(), true);
      page.once('dialog', dialog => dialog.accept('Demo renamed'));
      await page.locator('[data-rename="Demo replacement"]').click();
      assert.equal(await page.getByRole('link', { name: 'Demo renamed', exact: true }).isVisible(), true);
      assert.equal(await page.getByRole('link', { name: 'Demo replacement', exact: true }).count(), 0);
      assert.deepEqual(errors, []);
      await page.close();
    });
  }
});

for (const answer of ['Demo renamed', null]) {
  test(`Search Rename ${answer === null ? 'cancel' : 'accept'} keeps keyboard focus`, async t => {
    const server = await fixtureServer();
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.addInitScript(key => localStorage.setItem(key, JSON.stringify([
      {name: 'Demo saved search', query: 'Demo Dental', kinds: []},
      {name: 'Other saved search', query: 'Demo', kinds: []},
    ])), scopedViewsKey);
    await page.route('**/api/**', route => route.fulfill({json: {}}));
    await page.goto(`${server.origin}/search?mode=fixture&q=Demo`);
    const rename = page.locator('[data-rename="Demo saved search"]');
    await rename.focus();
    page.once('dialog', dialog => answer === null ? dialog.dismiss() : dialog.accept(answer));
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.rename), answer || 'Demo saved search');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.view), 'Other saved search');
  });
}

test('Search Rename keeps duplicate names and queries consistent without replacing focused controls', async t => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(key => localStorage.setItem(key, JSON.stringify([
    {name: 'First', query: 'First query', kinds: []},
    {name: 'Second', query: 'Second query', kinds: []},
  ])), scopedViewsKey);
  await page.route('**/api/**', route => route.fulfill({json: {}}));
  await page.goto(`${server.origin}/search?mode=fixture&q=Demo`);
  for (const name of ['Second', `Shared 'name' <&>`]) {
    page.once('dialog', dialog => dialog.accept(name));
    await page.locator('[data-rename]').first().focus();
    await page.keyboard.press('Enter');
  }
  assert.deepEqual(await page.locator('[data-view]').evaluateAll(nodes => nodes.map(node => ({
    name: node.dataset.view, text: node.textContent, query: new URL(node.href).searchParams.get('q'),
  }))), [
    {name: `Shared 'name' <&>`, text: `Shared 'name' <&>`, query: 'First query'},
    {name: `Shared 'name' <&>`, text: `Shared 'name' <&>`, query: 'Second query'},
  ]);
  assert.equal(await page.evaluate(() => document.activeElement.dataset.rename), `Shared 'name' <&>`);
});

test('Global Search shows openable records with one count in both themes', async t => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const artifacts = new URL('../out/test-artifacts/global-search/', import.meta.url);
  await mkdir(artifacts, { recursive: true });
  const id = n => `00000000-0000-4000-8000-00000000000${n}`;
  const deal = { id: 'd01', name: 'Demo Dental North', phase: 'site_selection', owner: 'joe', ref: 'D-010', client_ref: 'C-013' };
  const [lead] = leads;
  const record = (n, name, roles, kind = 'person') => ({ id: id(n), name, roles, kind, city: null, lead_id: roles.includes("lead") ? id(n) : null, deals: [] });
  const parties = [
    { ...record(2, 'Demo Practice 02', ['client', 'lead']), deals: [{ id: deal.id, name: deal.name, ref: deal.ref }] },
    { ...record(3, lead.doctor_name, ['lead']), id: lead.party_id, lead_id: lead.id },
    { ...record(4, 'Demo Therapy Group', [], 'company'), id: 'demo-therapy' },
    record(5, 'Demo Partner 05', ['vendor'], 'company'),
  ];
  const legacy = {
    parties: [], deals: [], organizations: [], lead_client_links: [],
    connections: [{ from_name: parties[0].name, to_name: parties[2].name, from_ref: 'C-DEMO-2', to_ref: 'demo-therapy', kind: 'knows', note: null }],
    deals_via_link: [{ name: deal.name, phase: deal.phase, owner: deal.owner, client_ref: null, invoiced_on: null, closed_on: null, lane: null, outcome: null }],
    note: 'Synthetic search results.',
  };
  for (const width of [390, 1440]) for (const theme of ['light', 'dark']) {
    await t.test(`${width} ${theme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(4000);
      t.after(() => page.close());
      await page.addInitScript(({ theme, key }) => {
        localStorage.setItem('doctorcre.visual-preferences', JSON.stringify({ theme }));
        localStorage.setItem(key, JSON.stringify([
          { name: 'Linked deals', query: 'Versioned linked', kinds: ['deals_via_link'] },
          { name: 'Legacy linked deals', query: 'Legacy linked', kinds: ['deals_via_link'] },
          { name: 'Connections', query: 'Legacy connections', kinds: ['connections'] },
        ]));
      }, { theme, key: scopedViewsKey });
      const reads = [];
      await page.route('**/mcp', route => {
        const { id, params } = route.request().postDataJSON();
        if (['find', 'find-and-catch-up'].includes(params.name)) reads.push(params.name);
        let payload = {};
        if (params.name === 'find') {
          const query = params.arguments.query;
          assert.equal(route.request().headers()['x-doctorcre-search'], query === 'Legacy connections' ? undefined : 'search.v1');
          payload = query.startsWith('Legacy ') ? legacy
            : { schema_version: 'search.v1', parties, deals: query === 'Versioned linked' ? [] : [deal] };
        }
        if (params.name === 'lead-board') {
          payload = { ...workspace(), ...(params.arguments.lead_id === lead.id && { detail: detail(lead) }) };
        }
        if (params.name === 'quiet-follow-ups') payload = emptyQuietFollowUps();
        return route.fulfill({ json: { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } } });
      });
      await page.route('**/{auth/session,api/system-work/session}', route => route.fulfill({ json: { actor: { slug: 'joe' }, csrf_token: 'synthetic' } }));
      await page.route('**/api/v1/business/{clients,vendors}**', route => route.fulfill({ json: directoryFixture(route.request().url()) }));
      await page.goto(`${server.origin}/search?mode=live`);
      assert.deepEqual(reads, []);
      for (const label of ['Search by name', 'Scope', 'Saved views', 'Search coverage']) {
        assert.equal(await page.getByText(label, { exact: true }).isVisible(), false);
      }
      await page.locator('#searchQuery').fill('practice.example');
      await page.locator('#searchQuery').press('Enter');
      try {
        await page.locator('#searchCount').filter({ hasText: /^5 results$/ }).waitFor();
      } catch (error) {
        throw new Error(JSON.stringify({reads, screen: await page.locator('main').innerText()}), { cause: error });
      }
      assert.deepEqual(reads, ['find']);
      assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
      assert.equal(await page.getByRole('link', { name: parties[0].name, exact: true }).count(), 1);
      assert.match(await page.locator('#searchResults').innerText(), /Client · Lead/);
      const dealRow = page.locator('.search-row').filter({ has: page.getByRole('heading', { name: deal.name, exact: true }) });
      assert.match(await dealRow.innerText(), /D-010/);
      assert.match(await dealRow.innerText(), /Site Selection · Joe/);
      assert.doesNotMatch(await dealRow.innerText(), /C-013|d01/);
      assert.doesNotMatch(await page.locator('main').innerText(), /Ref |00000000|site_selection|Multiple matches|retired aliases/);
      const links = [
        [parties[0].name, `/clients?record=${id(2)}`, '#recordTitle'],
        [lead.doctor_name, `/leads?lead=${lead.id}`, '#leadDetail #detailTitle'],
        [parties[2].name, '/relationships?node=party%3Ademo-therapy', 'dialog[open] #relationshipTitle'],
        [parties[3].name, `/vendors?record=${id(5)}`, '#recordTitle'],
        [deal.name, `/deals?deal=${deal.id}`, '#panelTitle'],
      ];
      await page.screenshot({ path: new URL(`search-${width}-${theme}.png`, artifacts).pathname, fullPage: true });
      const searchUrl = `${server.origin}/search?mode=live&q=practice.example`;
      for (const [name, href, title] of links) {
        await t.test(`opens ${name} from Search`, async () => {
          await page.goto(searchUrl);
          await page.getByRole('heading', { name, exact: true }).getByRole('link').click();
          await page.waitForURL(`${server.origin}${href}`);
          await page.locator(title).and(page.getByRole('heading', { name, exact: true })).waitFor();
        });
      }
      await t.test('opens scopes saved by the prior app', async () => {
        await page.goto(searchUrl);
        const results = page.locator('#searchResults');
        await page.locator('[data-view="Linked deals"]').click();
        const linkedDeal = results.getByRole('link', { name: `${deal.name} · ${deal.ref}`, exact: true });
        await linkedDeal.waitFor();
        assert.equal(await linkedDeal.getAttribute('href'), '/deals?deal=d01');
        assert.equal(await results.getByRole('heading', { name: lead.doctor_name, exact: true }).count(), 0);
        const savedAddress = new URL(page.url());
        savedAddress.searchParams.set('mode', 'live');
        await page.goto(savedAddress.href);
        await linkedDeal.waitFor();
        await page.locator('[data-view="Legacy linked deals"]').click();
        await results.getByRole('heading', { name: deal.name, exact: true }).waitFor();
        await page.locator('[data-view="Connections"]').click();
        await results.getByRole('link', { name: parties[2].name, exact: true }).waitFor();
        assert.equal(await results.getByRole('heading', { name: deal.name, exact: true }).count(), 0);
      });
    });
  }
});

test('Search shows readable deal references and opens deals by canonical ID', async t => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  const readable = { id: '00000000-0000-4000-8000-000000000001', name: 'Demo Dental Relocation', ref: 'D-104' };
  const copied = { id: '00000000-0000-4000-8000-000000000002', name: 'Demo Dental Expansion', ref: '  ABCDEF01-2345-6789-ABCD-EF0123456789  ' };
  const fallback = { id: 'abcdef01-2345-6789-abcd-ef012345678a', name: 'Demo Dental Renewal', ref: 'abcdef01-2345-6789-abcd-ef012345678a' };
  const missing = { id: '00000000-0000-4000-8000-000000000004', name: 'Demo Dental Move' };
  const deals = [readable, missing, copied, fallback];
  const payload = {
    schema_version: 'search.v1',
    deals: deals.map(deal => ({ ...deal, phase: 'site_selection', owner: 'joe' })),
    parties: [{ id: 'demo-party', name: 'Demo Dental', kind: 'company', roles: ['client'], city: null, lead_id: null, deals }],
  };
  await page.route('**/mcp', route => {
    const { id, params } = route.request().postDataJSON();
    const result = params.name === 'find' ? payload : {};
    return route.fulfill({ json: { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } } });
  });
  await page.route('**/{auth/session,api/system-work/session}', route => route.fulfill({ json: { actor: { slug: 'joe' }, csrf_token: 'synthetic' } }));
  const results = page.locator('#searchResults');
  const href = deal => `/deals?deal=${deal.id}`;
  await t.test('direct deals', async () => {
    await page.goto(`${server.origin}/search?mode=live&q=Demo`);
    for (const deal of deals) {
      const heading = page.getByRole('heading', { name: deal.name, exact: true });
      const row = results.locator('.search-row').filter({ has: heading });
      assert.equal(await row.getByRole('link').getAttribute('href'), href(deal));
      assert.equal(await row.locator('.search-meta').textContent(), deal === readable ? 'Deal · D-104 · Site Selection · Joe' : 'Deal · Site Selection · Joe', deal.name);
    }
  });
  await t.test('deals linked from a party', async () => {
    await page.goto(`${server.origin}/search?mode=live&q=Demo&kinds=deals_via_link`);
    for (const deal of deals) {
      const link = results.locator(`.search-deal-links a[href="${href(deal)}"]`);
      assert.equal(await link.textContent(), deal === readable ? 'Demo Dental Relocation · D-104' : deal.name, deal.name);
    }
  });
});

test('Back restores a typed search and scope, and clearing removes it', async t => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  let releaseSeed;
  const seedReady = new Promise(resolve => { releaseSeed = resolve; });
  t.after(() => releaseSeed());
  await page.route('**/data/board-seed.json', async route => {
    await seedReady;
    await route.continue();
  });
  await page.goto(`${server.origin}/search?mode=fixture`);
  releaseSeed();
  await page.getByText('Saved on this device').waitFor({ state: 'attached' });
  await page.locator('#searchQuery').fill('Demo');
  await page.locator('#searchResults a').first().waitFor();
  assert.equal(new URL(page.url()).searchParams.get('q'), 'Demo');
  const chip = page.locator('#searchChips [data-chip]').first();
  await chip.click();
  const selected = await chip.getAttribute('data-chip');
  const result = page.locator('#searchResults a').first();
  const destination = await result.getAttribute('href');
  await page.route(`**${destination}`, route => route.fulfill({ contentType: 'text/html', body: '<title>Record</title>' }));
  await result.click();
  await page.goBack();
  await page.waitForFunction(() => document.querySelector('#searchQuery')?.value === 'Demo', null, { timeout: 3000 });
  await page.locator(`#searchChips [data-chip="${selected}"][aria-pressed="false"]`).waitFor();
  await page.locator('#searchResults a').first().waitFor();
  await page.locator('#searchQuery').fill('');
  await page.waitForURL(url => !url.searchParams.has('q'));
});

test('A late search response cannot restore an earlier query', async t => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  let finished;
  const responseFinished = new Promise(resolve => { finished = resolve; });
  let started;
  const first = new Promise(resolve => { started = resolve; });
  await page.route('**/mcp', async route => {
    const { id, params } = route.request().postDataJSON();
    if (params.name === 'find' && params.arguments.query === 'Earlier') {
      started();
      await delayed;
    }
    await route.fulfill({ json: { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify({ schema_version: 'search.v1', parties: [], deals: [] }) }] } } }).catch(() => {});
    if (params.name === 'find' && params.arguments.query === 'Earlier') finished();
  });
  await page.route('**/{auth/session,api/system-work/session}', route => route.fulfill({ json: { actor: { slug: 'joe' }, csrf_token: 'synthetic' } }));
  await page.goto(`${server.origin}/search?mode=live`);
  await page.locator('#searchQuery').fill('Earlier');
  await first;
  await page.locator('#searchQuery').fill('');
  release();
  await responseFinished;
  await page.waitForFunction(() => document.querySelector('#searchState')?.dataset.state === 'idle');
  assert.equal(new URL(page.url()).searchParams.has('q'), false);
  assert.equal(await page.locator('#searchQuery').inputValue(), '');
  assert.equal(await page.locator('#searchResults a').count(), 0);
});

test('Back restores typing when leaving before the search debounce', async t => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/record-for-search-test', route => route.fulfill({ contentType: 'text/html', body: '<title>Record</title>' }));
  await page.goto(`${server.origin}/search?q=Demo&kinds=deals`);
  await page.waitForFunction(() => document.querySelector('#searchQuery')?.value === 'Demo');
  const historyLength = await page.evaluate(() => history.length);
  await page.evaluate(() => {
    const input = document.querySelector('#searchQuery');
    input.value = 'Demo Dental';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    location.assign('/record-for-search-test');
  });
  await page.waitForURL('**/record-for-search-test');
  await page.goBack();
  await page.waitForFunction(() => document.querySelector('#searchQuery')?.value === 'Demo Dental', null, { timeout: 3000 });
  assert.equal(new URL(page.url()).searchParams.get('kinds'), 'deals');
  assert.equal(await page.evaluate(() => history.length), historyLength + 1);
  await page.waitForFunction(() => document.querySelector('#searchResults')?.getAttribute('aria-busy') === 'false');
});

test('Search keeps typing entered while the page loads', async t => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  let releaseLayout;
  const layoutReady = new Promise(resolve => { releaseLayout = resolve; });
  t.after(() => releaseLayout());
  let layoutRequested;
  const layoutRequest = new Promise(resolve => { layoutRequested = resolve; });
  await page.route('**/js/app-layout.js', async route => {
    layoutRequested();
    await layoutReady;
    await route.continue();
  });
  let releaseModule;
  const moduleReady = new Promise(resolve => { releaseModule = resolve; });
  t.after(() => releaseModule());
  let moduleRequested;
  const requested = new Promise(resolve => { moduleRequested = resolve; });
  await page.route('**/js/search.js', async route => {
    moduleRequested();
    await moduleReady;
    await route.continue();
  });
  const queries = [];
  await page.route('**/mcp', route => {
    const { id, params } = route.request().postDataJSON();
    if (params.name === 'find') queries.push(params.arguments.query);
    return route.fulfill({ json: { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify({ schema_version: 'search.v1', parties: [], deals: [] }) }] } } });
  });
  await page.route('**/{auth/session,api/system-work/session}', route => route.fulfill({ json: { actor: { slug: 'joe' }, csrf_token: 'synthetic' } }));
  const navigation = page.goto(`${server.origin}/search?mode=live`);
  await Promise.all([requested, layoutRequest]);
  const input = page.locator('#searchQuery');
  await input.fill('Demo Dental');
  await input.evaluate(node => node.setSelectionRange(5, 5));
  releaseLayout();
  await page.locator('#appLayout').waitFor({ state: 'attached' });
  assert.equal(await input.evaluate(node => document.activeElement === node), true);
  assert.equal(await input.evaluate(node => node.selectionStart), 5);
  await page.keyboard.insertText('New ');
  releaseModule();
  await navigation;
  assert.equal(await input.evaluate(node => document.activeElement === node), true);
  assert.equal(await input.evaluate(node => node.selectionStart), 9);
  await page.waitForFunction(() => document.querySelector('#searchState')?.dataset.state === 'no_match');
  assert.equal(await page.locator('#searchQuery').inputValue(), 'Demo New Dental');
  assert.deepEqual(queries, ['Demo New Dental']);
  assert.equal(new URL(page.url()).searchParams.get('q'), 'Demo New Dental');
});

for (const nativeMove of [true, false]) {
  test(`Search keeps IME composition through shell layout (state-preserving move ${nativeMove})`, async t => {
    const server = await fixtureServer();
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    if (!nativeMove) await page.addInitScript(() => { Element.prototype.moveBefore = undefined; });
    let releaseLayout, releaseSearch, layoutRequested, searchRequested;
    const layoutGate = new Promise(resolve => { releaseLayout = resolve; });
    const searchGate = new Promise(resolve => { releaseSearch = resolve; });
    const layoutRequest = new Promise(resolve => { layoutRequested = resolve; });
    const searchRequest = new Promise(resolve => { searchRequested = resolve; });
    t.after(() => { releaseLayout(); releaseSearch(); });
    await page.route('**/js/app-layout.js', async route => { layoutRequested(); await layoutGate; await route.continue(); });
    await page.route('**/js/search.js', async route => { searchRequested(); await searchGate; await route.continue(); });
    await page.route('**/mcp', route => {
      const { id } = route.request().postDataJSON();
      return route.fulfill({ json: { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify({ schema_version: 'search.v1', parties: [], deals: [] }) }] } } });
    });
    await page.route('**/{auth/session,api/system-work/session}', route => route.fulfill({ json: { actor: { slug: 'joe' }, csrf_token: 'synthetic' } }));
    const navigation = page.goto(`${server.origin}/search?mode=live`);
    await Promise.all([layoutRequest, searchRequest]);
    assert.equal(await page.evaluate(() => typeof Element.prototype.moveBefore === 'function'), nativeMove);
    const input = page.locator('#searchQuery');
    await input.focus();
    await input.evaluate(node => { window.compositionEvents = []; for (const type of ['compositionstart', 'compositionupdate', 'compositionend']) node.addEventListener(type, event => window.compositionEvents.push([event.type, event.data])); });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
    releaseLayout();
    await page.locator('#appLayout').waitFor({ state: 'attached' });
    await cdp.send('Input.imeSetComposition', { text: '日本', selectionStart: 2, selectionEnd: 2 });
    await cdp.send('Input.insertText', { text: '日本' });
    assert.equal(await input.inputValue(), '日本');
    const events = await page.evaluate(() => window.compositionEvents);
    assert.deepEqual(events.filter(([type]) => type !== 'compositionupdate'), [['compositionstart', ''], ['compositionend', '日本']]);
    assert.ok(events.some(([type, data]) => type === 'compositionupdate' && data === 'に'));
    assert.ok(events.some(([type, data]) => type === 'compositionupdate' && data === '日本'));
    assert.equal(await input.evaluate(node => document.activeElement === node), true);
    releaseSearch();
    await navigation;
    if (!nativeMove) {
      await page.locator('#searchForm button').focus();
      assert.equal(await input.evaluate(node => Boolean(node.closest('#appMainSlot'))), false);
      await page.locator('#appTodayToggle').focus();
      await page.locator('#appMainSlot #searchQuery').waitFor({ state: 'attached' });
    }
  });
}

test('Fallback waits for composition to end after focus leaves', async t => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(() => { Element.prototype.moveBefore = undefined; });
  let releaseLayout, layoutRequested;
  const gate = new Promise(resolve => { releaseLayout = resolve; });
  const requested = new Promise(resolve => { layoutRequested = resolve; });
  t.after(() => releaseLayout());
  await page.route('**/js/app-layout.js', async route => { layoutRequested(); await gate; await route.continue(); });
  const navigation = page.goto(`${server.origin}/search?mode=fixture`);
  await requested;
  const input = page.locator('#searchQuery');
  await input.focus();
  await input.dispatchEvent('compositionstart', { data: '' });
  releaseLayout();
  await navigation;
  await page.locator('#appTodayToggle').focus();
  assert.equal(await input.evaluate(node => Boolean(node.closest('#appMainSlot'))), false);
  await input.dispatchEvent('compositionend', { data: '日本' });
  await page.locator('#appMainSlot #searchQuery').waitFor({ state: 'attached' });
});

test('The search control opens a lead in its Leads drawer', async t => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const [lead] = leads;
  await page.route('**/mcp', route => {
    const { id, params } = route.request().postDataJSON();
    const payload = params.name === 'lead-board'
      ? { ...workspace(), ...(params.arguments.lead_id === lead.id && { detail: detail(lead) }) }
      : params.name === 'quiet-follow-ups' ? emptyQuietFollowUps() : {};
    return route.fulfill({ json: { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } } });
  });
  await page.route('**/{auth/session,api/system-work/session}', route => route.fulfill({ json: { actor: { slug: 'joe' }, csrf_token: 'synthetic' } }));
  await page.goto(`${server.origin}/search?mode=live`);
  await page.getByRole('button', { name: 'Quick switcher' }).waitFor();
  await page.evaluate(async node => {
    const { openQuickSwitcher } = await import('/js/ui-quick-switcher.generated.js');
    openQuickSwitcher({ opener: document.querySelector('.quick-switcher-toggle'), pages: [],
      read: async () => ({ board: { deals: [] }, network: { nodes: [node] } }) });
  }, { id: `party:${lead.party_id}`, record_id: lead.id, name: lead.doctor_name, kind: 'lead' });
  await page.getByRole('combobox', { name: 'Jump to' }).fill(lead.doctor_name);
  await page.getByRole('option', { name: `${lead.doctor_name} Contact`, exact: true }).click();
  await page.waitForURL(`${server.origin}/leads?lead=${lead.id}`);
  await page.locator('#leadDetail #detailTitle').and(page.getByRole('heading', { name: lead.doctor_name, exact: true })).waitFor();
});

test('Search holds still on a computer: one title, one-line rows, results scroll under the search box', async t => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const parties = Array.from({ length: 30 }, (_, n) => ({ id: id(n + 1), name: `Demo Practice ${n + 1}`, kind: 'company', roles: ['client'], city: 'Demo City', lead_id: null, deals: [] }));
  await page.route('**/mcp', route => {
    const { id: rid, params } = route.request().postDataJSON();
    const payload = params.name === 'find' ? { schema_version: 'search.v1', parties, deals: [] } : {};
    return route.fulfill({ json: { jsonrpc: '2.0', id: rid, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } } });
  });
  await page.route('**/{auth/session,api/system-work/session}', route => route.fulfill({ json: { actor: { slug: 'joe' }, csrf_token: 'synthetic' } }));
  await page.goto(`${server.origin}/search?mode=live&q=Demo`);
  await page.locator('#searchCount').filter({ hasText: '30 results' }).waitFor();
  const titles = await page.getByRole('heading', { name: 'Search', exact: true }).evaluateAll(nodes => nodes.filter(node => node.checkVisibility()).map(node => node.closest('#appTopbar') !== null));
  assert.deepEqual(titles, [true], 'the title shows once, in the top bar');
  const row = page.locator('.search-row').first();
  const [name, meta] = await Promise.all([row.locator('h3').boundingBox(), row.locator('p').boundingBox()]);
  assert.ok(Math.abs(name.y + name.height / 2 - (meta.y + meta.height / 2)) < 4, 'name and roles share one line');
  const box = await page.locator('#searchQuery').boundingBox();
  await page.locator('.search-row').last().scrollIntoViewIfNeeded();
  assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0);
  assert.deepEqual(await page.locator('#searchQuery').boundingBox(), box, 'the search box stays put');
  assert.ok(await page.locator('#saveViewButton').isVisible());
  assert.ok((await page.locator('#saveViewButton').boundingBox()).y + 32 <= 640);
});

test('older Client and Vendor links open the card at its current address', async t => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const id = '00000000-0000-4000-8000-000000000001';
  await page.route('**/{auth/session,api/system-work/session}', route => route.fulfill({ json: { actor: { slug: 'joe' }, csrf_token: 'synthetic' } }));
  for (const [dataset, parameter, ref, name] of [
    ['clients', 'record', 'C-013', 'Demo Practice 01'],
    ['vendors', 'id', 'V-CPA-006', 'Demo Partner 01'],
  ]) {
    const recordReads = [];
    await page.route(`**/api/v1/business/${dataset}**`, route => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith(`/${ref}`)) {
        recordReads.push(ref);
        url.pathname = `/api/v1/business/${dataset}/${id}`;
      } else if (url.pathname.endsWith(`/${id}`)) {
        recordReads.push(id);
      }
      return route.fulfill({ json: directoryFixture(url.href) });
    });
    await page.goto(`${server.origin}/${dataset}?owner=joe&${parameter}=${ref}`);
    await page.locator('#recordTitle').filter({ hasText: name }).waitFor({ timeout: 4000 });
    const url = new URL(page.url());
    assert.equal(url.searchParams.get('record'), id);
    assert.equal(url.searchParams.get('owner'), 'joe');
    assert.equal(url.searchParams.has('id'), false);
    assert.deepEqual(recordReads, [ref]);
  }
});

for (const [width, height] of [[390, 844], [900, 700]]) {
  test(`Search rows with long names stay inside a ${width}-wide window`, async t => {
    const server = await fixtureServer();
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: width === 390 });
    const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const deals = [{ id: id(90), name: 'Demo Deal Alpha With A Very Long Linked Deal Name Here' }, { id: id(91), name: 'Demo Deal Beta With Another Long Name' }];
    const parties = Array.from({ length: 4 }, (_, n) => ({ id: id(n + 1), name: `Demo Practice With A Long Made Up Name Number ${n + 1}`, kind: 'company', roles: ['client'], city: 'Demo City', lead_id: null, deals }));
    await page.route('**/mcp', route => {
      const { id: rid, params } = route.request().postDataJSON();
      const payload = params.name === 'find' ? { schema_version: 'search.v1', parties, deals: [] } : {};
      return route.fulfill({ json: { jsonrpc: '2.0', id: rid, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } } });
    });
    await page.route('**/{auth/session,api/system-work/session}', route => route.fulfill({ json: { actor: { slug: 'joe' }, csrf_token: 'synthetic' } }));
    await page.goto(`${server.origin}/search?mode=live&q=Demo`);
    await page.locator('#searchCount').filter({ hasText: '4 results' }).waitFor();
    const fit = await page.evaluate(() => {
      const results = document.querySelector('.search-results');
      const link = document.querySelector('.search-row .search-deal-links li:nth-child(2)');
      return { page: document.documentElement.scrollWidth, results: results.scrollWidth - results.clientWidth, linkRight: link.getBoundingClientRect().right, inner: innerWidth };
    });
    assert.ok(fit.page <= fit.inner, `the page does not scroll sideways (${fit.page} > ${fit.inner})`);
    assert.equal(fit.results, 0, 'the results do not scroll sideways');
    assert.ok(fit.linkRight <= fit.inner, 'the second linked deal sits inside the window');
    if (width === 390) {
      const [first, second] = await page.locator('.search-deal-links').first().getByRole('link').evaluateAll(links =>
        links.map(link => {
          const { top, bottom, height } = link.getBoundingClientRect();
          return { top, bottom, height };
        }));
      assert.ok(first.height >= 44 && second.height >= 44, 'each linked deal has a 44px touch target');
      assert.ok(second.top >= first.bottom && second.top - first.bottom <= 4, 'stacked links have at most 4px of vertical gap');
    }
  });
}

async function seedRecentSearches(page, origin, recents) {
  let releaseSession;
  const sessionReady = new Promise(resolve => { releaseSession = resolve; });
  await page.route('**/{auth/session,api/system-work/session}', async route => {
    if (new URL(route.request().url()).pathname === '/auth/session') await sessionReady;
    await route.fulfill({ json: { actor: { slug: 'joe' }, csrf_token: 'synthetic' } });
  });
  await page.goto(`${origin}/search?mode=live`);
  releaseSession();
  await page.getByRole('button', { name: 'Joe: account and settings', exact: true }).waitFor();
  await page.evaluate(list => localStorage.setItem('doctorcre.recent-searches.v1:joe', JSON.stringify(list)), recents);
}

test('Five long recent searches at 1280x640 never show a cut-off chip and leave the result count whole', async t => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  const recents = ['a long clinic name search', 'another quite long practice name', 'third long made up search text', 'fourth long made up search text', 'fifth long made up search text'];
  const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const parties = [
    { id: id(1), name: 'Demo Dental Person', kind: 'person', roles: [], city: null, lead_id: null, deals: [] },
    ...Array.from({ length: 3 }, (_, n) => ({ id: id(n + 2), name: `Demo Dental Practice ${n}`, kind: 'company', roles: ['client'], city: null, lead_id: null, deals: [] })),
    { id: id(9), name: 'Demo Dental Vendor', kind: 'company', roles: ['vendor'], city: null, lead_id: null, deals: [] },
  ];
  await page.route('**/mcp', route => {
    const { id: rid, params } = route.request().postDataJSON();
    const payload = params.name === 'find' ? { schema_version: 'search.v1', parties, deals: [{ id: 'd01', name: 'Demo Dental Deal', phase: 'site_selection', owner: 'joe' }] } : {};
    return route.fulfill({ json: { jsonrpc: '2.0', id: rid, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } } });
  });
  await seedRecentSearches(page, server.origin, recents);
  await page.goto(`${server.origin}/search?mode=live&q=Demo%20Dental`);
  await page.locator('#searchCount').filter({ hasText: /^\d+ results$/ }).waitFor();
  await page.locator('#recentSearches .chip').first().waitFor();
  const fit = await page.evaluate(() => {
    const box = node => node.getBoundingClientRect();
    const bar = box(document.querySelector('#recentSearches'));
    const count = document.querySelector('#searchCount');
    const chips = [...document.querySelectorAll('#recentSearches .chip')].map(chip => ({ chip, rect: box(chip) }));
    return {
      count: { overflow: count.scrollWidth - count.clientWidth, left: box(count).left, right: box(count).right },
      bar: { left: bar.left, right: bar.right, bottom: bar.bottom },
      chips: chips.map(({ chip, rect }) => ({
        text: chip.dataset.recent, title: chip.title, rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
        ellipsis: getComputedStyle(chip.firstElementChild).textOverflow,
      })),
    };
  });
  const shown = fit.chips.filter(chip => chip.rect.top < fit.bar.bottom);
  assert.ok(shown.length > 0, 'at least the newest chip shows');
  assert.deepEqual(shown.map(chip => chip.text), recents.slice(0, shown.length), 'the newest chips stay');
  for (const chip of fit.chips) {
    assert.equal(chip.title, chip.text, 'the full text is the title');
    assert.equal(chip.ellipsis, 'ellipsis');
  }
  for (const chip of shown) {
    assert.ok(chip.rect.left >= fit.bar.left - 0.5 && chip.rect.right <= fit.bar.right + 0.5 && chip.rect.bottom <= fit.bar.bottom + 0.5, `${chip.text} is whole inside the row`);
  }
  assert.equal(fit.count.overflow, 0, 'the results count is not cut');
  assert.ok(fit.count.left >= fit.bar.right - 0.5 && fit.count.right <= 1280, 'the results count sits whole beside the chips');
});

test('Tab from the search box never lands on a recent chip outside the visible row', async t => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  const recents = [
    'a long clinic name search for downtown dental',
    'another quite long practice name in midtown',
    'third long made up search text for a vendor',
    'fourth long made up search text for a lead',
    'fifth long made up search text for a deal',
  ];
  const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const parties = [
    { id: id(1), name: 'Demo Dental Person', kind: 'person', roles: [], city: null, lead_id: null, deals: [] },
    ...Array.from({ length: 3 }, (_, n) => ({ id: id(n + 2), name: `Demo Dental Practice ${n}`, kind: 'company', roles: ['client'], city: null, lead_id: null, deals: [] })),
    { id: id(9), name: 'Demo Dental Vendor', kind: 'company', roles: ['vendor'], city: null, lead_id: null, deals: [] },
  ];
  await page.route('**/mcp', route => {
    const { id: rid, params } = route.request().postDataJSON();
    const payload = params.name === 'find' ? { schema_version: 'search.v1', parties, deals: [{ id: 'd01', name: 'Demo Dental Deal', phase: 'site_selection', owner: 'joe' }] } : {};
    return route.fulfill({ json: { jsonrpc: '2.0', id: rid, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } } });
  });
  await seedRecentSearches(page, server.origin, recents);
  await page.goto(`${server.origin}/search?mode=live&q=Demo%20Dental`);
  await page.locator('#searchCount').filter({ hasText: /^\d+ results$/ }).waitFor();
  await page.locator('#recentSearches .chip').first().waitFor();
  assert.equal(await page.locator('#recentSearches .chip').count(), 5);

  const measure = () => page.evaluate(() => {
    const rowBox = node => node.getBoundingClientRect();
    const row = rowBox(document.querySelector('#recentSearches'));
    const fits = box => box.left >= row.left - 0.5 && box.right <= row.right + 0.5 && box.top >= row.top - 0.5 && box.bottom <= row.bottom + 0.5;
    const chips = [...document.querySelectorAll('#recentSearches [data-recent]')].map(chip => {
      const box = rowBox(chip);
      return { text: chip.dataset.recent, inside: fits(box) };
    });
    return { chips, hidden: chips.filter(chip => !chip.inside).map(chip => chip.text) };
  });

  const tabFromSearch = async () => {
    await page.locator('#searchQuery').focus();
    const landed = [];
    const seen = new Set();
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      const focus = await page.evaluate(() => {
        const chip = document.activeElement;
        const bar = document.querySelector('#recentSearches');
        if (!chip || !bar?.contains(chip) || !chip.dataset.recent) return null;
        const box = chip.getBoundingClientRect();
        const row = bar.getBoundingClientRect();
        return {
          text: chip.dataset.recent,
          chip: { left: box.left, right: box.right, top: box.top, bottom: box.bottom },
          row: { left: row.left, right: row.right, top: row.top, bottom: row.bottom },
        };
      });
      if (!focus) {
        if (landed.length) break;
        continue;
      }
      if (seen.has(focus.text)) break;
      seen.add(focus.text);
      landed.push(focus);
    }
    return landed;
  };

  const inside = (chip, row) => chip.left >= row.left - 0.5 && chip.right <= row.right + 0.5 && chip.top >= row.top - 0.5 && chip.bottom <= row.bottom + 0.5;

  const narrow = await measure();
  assert.ok(narrow.hidden.length > 0, 'at least one chip sits outside the row at 1280');

  const visible = narrow.chips.filter(chip => chip.inside).map(chip => chip.text);
  const firstPass = await tabFromSearch();
  assert.ok(firstPass.length > 0, 'Tab from the search box reaches a visible recent chip');
  for (const focus of firstPass) {
    assert.ok(!narrow.hidden.includes(focus.text), `Tab did not land on ${focus.text}, which sits outside the row`);
    assert.ok(inside(focus.chip, focus.row), `${focus.text} is inside the row when focused`);
  }
  assert.deepEqual(firstPass.map(focus => focus.text), visible, 'every visible chip is still reachable');

  const hidden = narrow.hidden[0];
  await page.setViewportSize({ width: 1920, height: 640 });
  await page.waitForFunction(text => {
    const chip = [...document.querySelectorAll('#recentSearches [data-recent]')].find(node => node.dataset.recent === text);
    const bar = document.querySelector('#recentSearches');
    if (!chip || !bar) return false;
    const box = chip.getBoundingClientRect();
    const row = bar.getBoundingClientRect();
    return !chip.hasAttribute('inert') && box.left >= row.left - 0.5 && box.right <= row.right + 0.5 && box.top >= row.top - 0.5 && box.bottom <= row.bottom + 0.5;
  }, hidden);

  const secondPass = await tabFromSearch();
  const revealed = secondPass.find(focus => focus.text === hidden);
  assert.ok(revealed, `${hidden} is reachable with Tab after the window widens`);
  assert.ok(inside(revealed.chip, revealed.row), `${hidden} is inside the row when focused after the window widens`);
});
