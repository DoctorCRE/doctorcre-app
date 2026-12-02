import { readFile } from 'node:fs/promises';
import { test as base, expect } from '@playwright/test';
import { ownedServer as startFixtureServer } from '../../test/fixture-probe.ts';
import { controlFloor } from '../../test/control-floor.ts';
import { steadyHistory } from '../../test/steady-history.ts';

const test = base.extend({ page: async ({ page }, use) => use(steadyHistory(page)) });

let server;
test.beforeAll(async () => { server = await startFixtureServer(); });
test.afterAll(async () => { await server?.stop(); });

for (const width of [390, 1440]) {
  test(`the deal page shows its next step and date once at ${width}px`, async ({ page }) => {
    const next = 'Confirm the demo showing';
    const keyDate = '2026-11-20';
    const seed = JSON.parse(await readFile(new URL('../../data/board-seed.json', import.meta.url), 'utf8'));
    const deal = seed.deals.find(deal => deal.id === 'd14');
    Object.assign(deal, {
      client_name: deal.name,
      next_step: next, next_date: keyDate,
      email_actions: [
        { id: 'closed', description: 'Completed fixture step', status: 'done', due_on: '2026-11-01' },
      ],
      items: [{ id: 'showing', title: next, status: 'open', due_on: '2026-11-30', bullets: [] }],
    });
    await page.route('**/data/board-seed.json', route => route.fulfill({ json: seed }));
    await page.setViewportSize({ width, height: 900 });
    await page.clock.install({ time: new Date('2026-11-18T17:00:00Z') });
    await page.goto(`${server.url}/deals`);
    const card = page.locator('.kanban-column [data-id="d14"]');
    await expect(card.locator('.card-open')).toBeVisible();
    await expect(card.getByText(next, { exact: true })).toHaveCount(0);
    await expect(card.locator('time')).toHaveCount(0);
    await card.locator('.card-open').click();

    const room = page.getByRole('main', { name: 'Deal Workspace' });
    const snapshot = room.getByRole('region', { name: 'Deal snapshot' });
    await expect(room.getByText(next, { exact: true })).toHaveCount(1);
    await expect(snapshot.locator(`time[datetime="${keyDate}"]`)).toBeVisible();
    await expect(room.locator(`time[datetime="${keyDate}"]:visible`)).toHaveCount(1);
    await expect(room.locator('time[datetime="2026-11-30"]:visible')).toHaveCount(0);
    await expect(page.locator('#appTopbar, #main').getByText(deal.client_name, { exact: true }).locator('visible=true')).toHaveCount(1);
    await expect(snapshot.getByText('No client website linked.')).toHaveCount(0);
    await expect(snapshot.getByText('Set up client website')).toHaveCount(0);
    await expect(room.getByText('Set up client website', { exact: true })).toBeVisible();
    await expect(room.getByLabel('Next step', { exact: true })).not.toBeVisible();
    await snapshot.getByRole('button', { name: next, exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText(next);
    await page.keyboard.press('Escape');
    await room.getByRole('tab', { name: 'Activity', exact: true }).click();
    await expect(room.getByText(next, { exact: false })).not.toBeVisible();
    await expect(room.locator(`time[datetime="${keyDate}"]:visible`)).toHaveCount(0);
  });
}

test('a filed call item is the next step when its saved action has moved to the checklist', async ({ page }) => {
  const savedStep = 'Send the sample lease to the demo landlord';
  const item = { id: 'filed-item', title: 'Send the sample lease', status: 'open', due_on: '2026-11-20',
    bullets: [{ kind: 'promised', text: savedStep }] };
  const seed = JSON.parse(await readFile(new URL('../../data/board-seed.json', import.meta.url), 'utf8'));
  Object.assign(seed.deals.find(deal => deal.id === 'd14'), { next_step: null, next_date: null, items: [item] });
  await page.route('**/data/board-seed.json', route => route.fulfill({ json: seed }));
  await page.clock.install({ time: new Date('2026-11-21T17:00:00Z') });
  await page.goto(`${server.url}/deals`);
  const card = page.locator('.kanban-column [data-id="d14"]');
  await expect(card.locator('.card-open')).toBeVisible();
  await page.evaluate(async ({ savedStep, item }) => {
    const { state } = await import('/js/pipeline.js');
    const board = state.client.getBoard.bind(state.client);
    state.client.getBoard = async () => {
      const result = await board();
      return { ...result, deals: result.deals.map(deal => deal.id === 'd14'
        ? { ...deal, next_step: savedStep, next_date: item.due_on } : deal) };
    };
    const read = state.client.getDeal.bind(state.client);
    state.client.getDeal = async id => {
      const detail = await read(id);
      return { ...detail, deal: { ...detail.deal, next_step: savedStep, next_date: item.due_on },
        next_actions: [{ id: 'saved-step', status: 'dropped', description: savedStep, due_on: item.due_on },
          { ...item, description: item.title }] };
    };
    await state.boardSync.refreshBoard({ reason: 'fixture-filed-call' });
  }, { savedStep, item });
  await expect(card.getByText(item.title, { exact: true })).toHaveCount(0);
  await card.locator('.card-open').click();
  const snapshot = page.getByRole('region', { name: 'Deal snapshot' });
  await expect(snapshot).toContainText(`Overdue action: ${item.title} · Due`);
  await expect(snapshot.locator(`time[datetime="${item.due_on}"]`)).toHaveCount(1);
  await snapshot.getByRole('button', { name: item.title, exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText(savedStep);
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: 'Activity', exact: true }).click();
  await expect(page.locator(`#workspace-activity time[datetime="${item.due_on}"]`)).toHaveCount(0);
});

test('the other partner’s open step is listed once with its owner and date', async ({ page }) => {
  const seed = JSON.parse(await readFile(new URL('../../data/board-seed.json', import.meta.url), 'utf8'));
  Object.assign(seed.deals.find(deal => deal.id === 'd14'), {
    next_step: null, next_date: null, items: [],
    email_actions: [
      { id: 'joe-step', owner: 'joe', description: 'Confirm demo lease terms', status: 'open', due_on: '2026-11-20' },
      { id: 'dell-step', owner: 'dell', description: 'Check the demo site plan', status: 'open', due_on: '2026-11-23' },
      { id: 'undated-step', owner: 'fixture', description: 'Ask about demo parking', status: 'open', due_on: null },
      { id: 'done-step', owner: 'dell', description: 'Finish the demo survey', status: 'done', due_on: '2026-11-21' },
    ],
  });
  await page.route('**/data/board-seed.json', route => route.fulfill({ json: seed }));
  await page.clock.install({ time: new Date('2026-11-18T17:00:00Z') });
  await page.goto(`${server.url}/deals`);
  const card = page.locator('.kanban-column [data-id="d14"]');
  await expect(card.getByText('Confirm demo lease terms', { exact: true })).toHaveCount(0);
  await card.locator('.card-open').click();
  const snapshot = page.getByRole('region', { name: 'Deal snapshot' });
  await expect(snapshot.getByText('Confirm demo lease terms', { exact: true })).toHaveCount(1);
  const otherStep = snapshot.getByRole('listitem').filter({ hasText: 'Check the demo site plan' });
  await expect(otherStep).toHaveCount(1);
  await expect(otherStep).toContainText('Dell');
  await expect(otherStep.locator('time')).toHaveAttribute('datetime', '2026-11-23');
  await expect(snapshot.getByText(/Ask about demo parking.*No due date/)).toBeVisible();
  await expect(snapshot.getByText('Finish the demo survey')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Activity', exact: true }).click();
  await expect(page.locator('#workspace-activity').getByText('Check the demo site plan', { exact: false })).toHaveCount(0);
});

test('opening a deal replaces the board with a workspace and Back restores its scroll', async ({ page }) => {
  // A late web font can change layout after fonts.ready resolves and invalidate the scroll baseline.
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
  const seed = JSON.parse(await readFile(new URL('../../data/board-seed.json', import.meta.url), 'utf8'));
  seed.deals.push(...Array.from({length:30}, (_, i) => ({...seed.deals.find(deal => deal.id === 'd14'), id:`demo-scroll-${i}`, name:`Demo scroll practice ${i}`, phase:'Research', operating_state:'active', outcome:null, closed_on:null, invoiced_on:null, workspace_kind:'team', account_client_id:null})));
  await page.route('**/data/board-seed.json', route => route.fulfill({json:seed}));
  await page.setViewportSize({width:390,height:844});
  await page.goto(`${server.url}/deals`);
  await page.locator('#listView').click();
  const deal = page.locator('.card-open:visible').last();
  const name = await deal.innerText();
  await page.evaluate(() => document.fonts.ready);
  await deal.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const scroll = await page.evaluate(() => scrollY);
  const boardScroll = await page.locator('#kanban').evaluate(board => ({top:board.scrollTop,left:board.scrollLeft}));
  expect(scroll + boardScroll.top).toBeGreaterThan(0);
  await deal.click();
  await expect(page.getByRole('main', { name: 'Deal Workspace' })).toBeVisible();
  await expect(page.locator('dialog#recordPanel')).toHaveCount(0);
  await expect(page.locator('#panelTitle')).toHaveText(name);
  await expect(page.locator('#main')).toBeHidden();
  await expect(page.getByRole('tab', { name: 'Overview', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Back to deals' }).click();
  await expect(page.locator('#main')).toBeVisible();
  await expect(page.locator('#listView')).toHaveAttribute('aria-pressed','true');
  await expect.poll(async () => Math.abs((await page.evaluate(() => scrollY)) - scroll)).toBeLessThanOrEqual(1);
  expect(await page.locator('#kanban').evaluate(board => ({top:board.scrollTop,left:board.scrollLeft}))).toEqual(boardScroll);
  await page.goForward();
  await expect(page.getByRole('main', { name: 'Deal Workspace' })).toBeVisible();
  await page.goBack();
  await expect(page.locator('#main')).toBeVisible();
});

for (const width of [390, 1440]) for (const theme of ['light', 'dark']) test.describe(`${width} ${theme}`, () => {
  test.use({ hasTouch: width <= 760 });
  test(`workspace tabs show recorded data at ${width} in ${theme}`, async ({ page }, testInfo) => {
    const evidenceRequests = [];
    page.on('request', request => { if (new URL(request.url()).pathname === '/mcp') evidenceRequests.push(request.postData()); });
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.addInitScript(theme => localStorage.setItem('doctorcre.visual-preferences', JSON.stringify({ theme })), theme);
    await page.clock.install({ time: new Date('2026-10-04T17:00:00Z') });
    await page.goto(`${server.url}/deals`);
    await expect(page.locator('.card-open:visible').first()).toBeVisible();
    await page.evaluate(async () => {
      const { state } = await import('/js/pipeline.js');
      const read = state.client.getDeal.bind(state.client);
      state.client.getDeal = async id => {
        const detail = await read(id);
        return { ...detail,
          deal: { ...detail.deal, name: 'Demo Workspace Practice', client_name: 'Demo Long Client Name Medical Practice Associates', next_step: 'Demo unique next step', next_date: '2026-11-20', phase: 'Legal', owner: 'joe', phase_started_on: { legal: '2026-10-01' } },
          items: [{id:'demo-item',title:'Vendor Introductions',due_on:'2026-02-01',status:'open'}],
          next_actions: [{id:'demo-next',description:'Demo next action',status:'open',due_on:'2026-10-01',hold_until:'2027-01-01'}],
          history: [{id:'demo-change',field:'owner',new_value:'dell',recorded_at:'2026-10-02T15:00:00Z',summary:'Demo owner changed'}],
          critical_dates: [{ id: 'demo-loi', kind: 'loi_expiry', due_on: '2026-10-09', note: 'Demo LOI deadline' }],
          thread: [{ id:'demo-old-note', kind:'note', actor:'joe', at:'2026-10-01T12:00:00Z', text:'Demo earlier note' }, { id: 'demo-note', kind: 'note', actor: 'joe', at: '2026-10-02T12:00:00Z', text: 'Demo recorded deal note' }],
          email_threads: [{subject:'Demo newer email', latest_message_at:'2026-10-02T15:30:00Z'}, {subject:'Demo older email', latest_message_at:'2026-09-30T12:00:00Z'}],
          activities: [{ id: 'demo-earlier', kind: 'meeting', occurred_at: '2026-10-01T12:00:00Z', summary: 'Demo earlier meeting', source: 'Demo calendar fixture' }, { id: 'demo-meeting', kind: 'meeting', occurred_at: '2026-10-03T12:00:00Z', summary: 'Demo discovery meeting', detail: 'Demo meeting evidence', source: 'Demo calendar fixture' }],
          documents: window.workspaceDocumentRemoved ? [] : [{ id: 'demo-document', prepared_at: '2026-10-03T13:00:00Z', note: 'Demo lease document' }],
        };
      };
    });
    await page.locator('.card-open:visible').first().click();
    const header = page.locator('.workspace-header');
    await expect(page.locator('#workspaceFacts')).toBeVisible();
    await expect(page.locator('#appTopbar')).toContainText('Demo Workspace Practice');
    await expect(header).toContainText('Demo Long Client Name Medical Practice Associates');
    await expect(header).toContainText('Legal');
    await expect(header).toContainText('Joe');
    await expect(page.getByRole('tab')).toHaveText(['Overview', 'Activity', 'Tours', 'Documents']);
    await expect(page.getByRole('tab', { name: 'Plan', exact: true })).toBeHidden();
    const workspaceTabs = [{id:'overview',label:'Overview'}, {id:'activity',label:'Activity'}];
    await expect(page.locator('#workspace-overview')).toBeVisible();
    await expect(page.locator('.critical-dates')).toContainText('LOI');
    await expect(page.locator('#detailUpdateForm')).toBeVisible();
    await expect(page.getByRole('region',{name:'Deal snapshot',exact:true})).toContainText('Demo next action');
    await expect(page.locator('.deal-updates')).toContainText('Demo discovery meeting');
    for (const {id:tab, label} of workspaceTabs) {
      await page.getByRole('tab', { name: label, exact: true }).click();
      await expect(page.getByRole('tab', { name: label, exact: true })).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator(`#workspace-${tab}`)).toBeVisible();
      await expect(header).toBeVisible();
      for (const value of ['Demo Long Client Name Medical Practice Associates', 'Legal', 'Joe']) await expect(page.locator('#workspaceFacts').getByText(value, {exact:false}).first()).toBeVisible();
      if (width === 390) {
        const facts = page.locator('#workspaceFacts');
        expect(await facts.evaluate(el => el.getBoundingClientRect().height)).toBeLessThanOrEqual(48);
        const clip = await header.boundingBox();
        for (const fact of await facts.locator('.workspace-facts > div').all()) {
          const box = await fact.boundingBox();
          expect(box.x).toBeGreaterThanOrEqual(clip.x);
          expect(box.x + box.width).toBeLessThanOrEqual(clip.x + clip.width);
        }
        const client = facts.locator('dd').first();
        await expect(client).toHaveAttribute('title', 'Demo Long Client Name Medical Practice Associates');
        expect(await client.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
        expect(await facts.locator('.workspace-facts').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
      if (tab === 'timeline') {
        await expect(page.locator('.phase-rail')).toBeVisible();
        await expect(page.locator('.workspace-events')).not.toContainText('Demo unique next step');
        const hold = page.locator('.workspace-events li').filter({hasText:'Demo next action'});
        await expect(hold).toHaveCount(1);
        await expect(hold).toContainText('Jan 1, 2027');
        for (const text of ['Demo lease document','Demo next action','Demo owner changed','Demo discovery meeting','Demo recorded deal note','Demo LOI deadline','Vendor Introductions']) await expect(page.locator('.workspace-events')).toContainText(text);
        await expect(page.locator('.workspace-events li').filter({hasText:'Vendor Introductions'})).toContainText('Feb 1, 2026');
        await page.getByLabel('Filter by kind').selectOption('Document');
        await expect(page.locator('.workspace-events li:visible')).toHaveCount(1);
        await expect(page.locator('.workspace-events li:visible')).toContainText('Demo lease document');
        await page.getByRole('button',{name:'Refresh deal',exact:true}).click();
        await expect(page.getByLabel('Filter by kind')).toHaveValue('Document');
        await expect(page.locator('.workspace-events li:visible')).toHaveCount(1);
        await page.evaluate(() => { window.workspaceDocumentRemoved = true; });
        await page.getByRole('button',{name:'Refresh deal',exact:true}).click();
        await expect(page.locator('.workspace-events')).not.toContainText('Demo lease document');
        await expect(page.getByLabel('Filter by kind')).toHaveValue('');
        await expect(page.locator('.workspace-events li:visible')).not.toHaveCount(0);
        await page.evaluate(() => { window.workspaceDocumentRemoved = false; });
        await page.getByRole('button',{name:'Refresh deal',exact:true}).click();
        await expect(page.locator('.workspace-events')).toContainText('Demo lease document');
        await expect(page.getByLabel('Filter by kind')).toHaveValue('');
      }
      if (tab === 'correspondence') {
        await expect(page.getByRole('region', { name: 'Deal notes', exact: true })).toContainText('Demo recorded deal note');
        await expect(page.locator('#panelEvidence')).toContainText('Demo discovery meeting');
        await expect(page.locator('#panelEvidence')).toContainText('Demo newer email');
        expect(evidenceRequests).toEqual([]);
        await expect(page.locator('.workspace-note p')).toHaveText(['Demo recorded deal note', 'Demo earlier note']);
        await expect(page.locator('.workspace-note time')).toHaveText(['Oct 2, 7:00 AM', 'Oct 1, 7:00 AM']);
        await expect(page.locator('[data-evidence-group=threads] time')).toHaveText(['Oct 2, 10:30 AM', 'Sep 30, 7:00 AM']);
        await expect(page.locator('[data-evidence-group=meetings] time')).toHaveText(['Oct 3, 7:00 AM', 'Oct 1, 7:00 AM']);
        await expect(page.locator('[data-evidence-group=meetings] summary span')).toHaveText(['Demo discovery meeting', 'Demo earlier meeting']);
      }
      await page.evaluate(() => scrollTo(0, 0));
      await page.locator('body').evaluate(() => document.fonts.ready);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (width === 390 && tab === 'timeline') {
        const event = page.locator('.workspace-events li:visible').first();
        expect(await event.evaluate(el => el.getBoundingClientRect().top)).toBeLessThan(700);
      }
      const targets = await page.getByRole('tab').evaluateAll(tabs => tabs.map(tab => ({ width: tab.getBoundingClientRect().width, height: tab.getBoundingClientRect().height })));
      const floor = controlFloor(width);
      for (const target of targets) { expect(target.width).toBeGreaterThanOrEqual(floor); expect(target.height).toBeGreaterThanOrEqual(floor); }
      const path = testInfo.outputPath(`workspace-${width}-${theme}-${tab}.png`);
      // A full-page capture repeats fixed bars mid-page and hides rows behind them; hide them so every row is visible.
      const chrome = await page.evaluateHandle(() => { const hidden = [...document.querySelectorAll('body *')].filter(el => ['fixed', 'sticky'].includes(getComputedStyle(el).position)); for (const el of hidden) el.style.visibility = 'hidden'; return hidden; });
      await page.screenshot({ path, fullPage: true, animations: 'disabled' });
      await chrome.evaluate(hidden => { for (const el of hidden) el.style.visibility = ''; });
      await testInfo.attach(`${width}-${theme}-${tab}`, { path, contentType: 'image/png' });
    }
  });
});

test('a direct deal link opens Overview and Back reaches the board', async ({ page }) => {
  await page.goto(`${server.url}/deals?deal=d14`);
  await expect(page.getByRole('main', { name: 'Deal Workspace' })).toBeVisible();
  await expect(page.locator('#panelTitle')).toHaveText('Demo Surgical Practice');
  await expect(page.locator('#workspace-overview')).toBeVisible();
  await page.getByRole('button', { name: 'Back to deals' }).click();
  await expect(page.locator('#main')).toBeVisible();
  await expect(page).not.toHaveURL(/deal=/);
});

test('an overdue milestone stays in Critical dates and out of the deal header', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-04T17:00:00Z') });
  await page.goto(`${server.url}/deals`);
  await expect(page.locator('.card-open:visible').first()).toBeVisible();
  await page.evaluate(async () => {
    const { state } = await import('/js/pipeline.js');
    const read = state.client.getDeal.bind(state.client);
    state.client.getDeal = async id => {
      const detail = await read(id);
      return {...detail, critical_dates: window.noDates ? [] : [{id:'old',kind:'loi_expiry',due_on:'2020-01-01'}], deal:{...detail.deal, phase_started_on:{}}};
    };
  });
  await page.locator('.card-open:visible').first().click();
  const dates = page.getByRole('region', { name: 'Critical dates' });
  await expect(dates).toContainText('Jan 1, 2020');
  await expect(dates).toContainText('late');
  await expect(page.locator('#workspaceFacts')).not.toContainText('Jan 1, 2020');
  await page.evaluate(() => { window.noDates = true; });
  await page.getByRole('button',{name:'Refresh deal'}).click();
  await expect(dates).not.toContainText('Jan 1, 2020');
});

test('a tour link stays with its deal when returning to the board', async ({ page }) => {
  const seed = JSON.parse(await readFile(new URL('../../data/board-seed.json', import.meta.url), 'utf8'));
  const first = seed.deals.find(deal => deal.id === 'd14');
  seed.deals.push({...first, id:'demo-second', name:'Demo second practice'});
  await page.route('**/data/board-seed.json', route => route.fulfill({json:seed}));
  await page.goto(`${server.url}/deals?deal=d14&tab=tours`);
  await expect(page.getByRole('tab', {name:'Tours', selected:true})).toBeVisible();
  await page.getByRole('button', {name:'Back to deals'}).click();
  await expect(page).not.toHaveURL(/tab=tours/);
  await page.locator('.kanban-card[data-id="demo-second"] .card-open').click();
  await expect(page.getByRole('tab', {name:'Overview', selected:true})).toBeVisible();
  await page.goBack();
  await page.goBack();
  await expect(page).toHaveURL(/deal=d14.*tab=tours/);
  await expect(page.getByRole('tab', {name:'Tours', selected:true})).toBeVisible();
});

test('a board address with a stale Tours tab opens and reloads a deal on Overview', async ({ page }) => {
  await page.goto(`${server.url}/deals?owner=joe&view=list&tab=tours`);
  await page.locator('.kanban-card[data-id="d14"] .card-open').click();
  await expect(page.getByRole('tab', {name:'Overview', selected:true})).toBeVisible();
  await page.reload();
  await expect(page.getByRole('tab', {name:'Overview', selected:true})).toBeVisible();
  const params = new URL(page.url()).searchParams;
  expect(params.get('owner')).toBe('joe');
  expect(params.get('view')).toBe('list');
  expect(params.has('tab')).toBe(false);
});

test('an item link does not follow another deal from the board after reload', async ({ page }) => {
  const seed = JSON.parse(await readFile(new URL('../../data/board-seed.json', import.meta.url), 'utf8'));
  seed.deals.push({...seed.deals.find(deal => deal.id === 'd14'), id:'demo-second', name:'Demo second practice', items:[]});
  await page.route('**/data/board-seed.json', route => route.fulfill({json:seed}));
  await page.goto(`${server.url}/deals?deal=d14&item=demo-vendor-intros`);
  await expect(page.getByRole('dialog', {name:'Vendor Introductions'})).toBeVisible();
  await page.getByRole('button', {name:'Close item'}).click();
  await page.getByRole('button', {name:'Back to deals'}).click();
  expect(new URL(page.url()).searchParams.has('item')).toBe(false);
  await page.locator('.kanban-card[data-id="demo-second"] .card-open').click();
  await page.reload();
  await expect(page.getByRole('tab', {name:'Overview', selected:true})).toBeVisible();
  await expect(page.getByRole('dialog', {name:'Deal item'})).not.toBeVisible();
  expect(new URL(page.url()).searchParams.has('item')).toBe(false);
});
