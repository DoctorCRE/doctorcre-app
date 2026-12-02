import { ensureBrowserAssets } from './browser-assets.ts';
await ensureBrowserAssets();
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from './browser-harness.mjs';
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";

const server = await startFixtureServer();
test.after(() => server.stop());

const builderLinks = [
  '/ideas-events?tab=ideas', '/ideas-events', '/doc-chats', '/work-requests',
  '/all-work', '/incidents', '/status', '/design-lab', '/control-room',
  '/control-room/progress', '/control-room/progress/work', '/control-room/observatory',
];
const builderPages = /^(Ideas(?: Events)?|Doc Chats(?: Work)?|Work Requests|All Work|Incidents|Status|Design Lab|Control Room.*|System Job Board|Project activity|Observatory) Page$/i;

for (const width of [390, 1440]) for (const theme of ['light', 'dark']) {
  test(`Partner navigation and switcher at ${width}px in ${theme}`, async t => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    await page.addInitScript(theme => {
      localStorage.setItem('doctorcre.visual-preferences', JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
      sessionStorage.setItem('doctorcre.quick-switcher.recents.v1', JSON.stringify(['page:/status', 'page:/ideas-events?tab=ideas', 'page:/ideas-events?tab=events']));
    }, theme);
    await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(`${message.location().url}: ${message.text()}`);
    });
    await page.goto(server.url);
    const nav = page.getByRole('navigation', { name: 'Primary navigation' });
    await nav.getByRole('link', { name: 'Home', exact: true }).waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
    await nav.getByRole('button', { name: 'More', exact: true }).click();
    for (const [name, href] of [['Clients', '/clients']]) {
      const link = nav.locator('.app-shell-more-list').getByRole('link', { name, exact: true });
      assert.equal(await link.isVisible(), true, `${name} is in More`);
      assert.equal(await link.getAttribute('href'), href);
    }
    const hrefs = await nav.getByRole('link').evaluateAll(links => links.map(link => link.getAttribute('href')));
    assert.deepEqual(hrefs.filter(href => builderLinks.includes(href)), []);
    if (process.env.PARTNER_MENU_SCREENSHOT_DIR) {
      mkdirSync(process.env.PARTNER_MENU_SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: `${process.env.PARTNER_MENU_SCREENSHOT_DIR}/menu-${width}-${theme}.png` });
    }
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Quick switcher' }).click();
    const switcher = page.getByRole('dialog', { name: 'Quick switcher' });
    const options = switcher.getByRole('option');
    await switcher.getByRole('option', { name: 'Calendar Page', exact: true }).waitFor();
    assert.equal(await switcher.getByRole('option', { name: 'Clients Page', exact: true }).count(), 1);
    assert.equal(await switcher.getByRole('option', { name: builderPages }).count(), 0);
    await switcher.getByRole('button', { name: 'Pages', exact: true }).click();
    assert.ok(await options.count() > 0);
    assert.equal(await switcher.getByRole('option', { name: builderPages }).count(), 0);
    if (process.env.PARTNER_MENU_SCREENSHOT_DIR) {
      await page.screenshot({ path: `${process.env.PARTNER_MENU_SCREENSHOT_DIR}/switcher-${width}-${theme}.png` });
    }
    assert.deepEqual(errors, []);
  });
}

for (const { platform, key, other, title, shortcut } of [
  { platform: 'MacIntel', key: 'Meta', other: 'Control', title: 'Search (⌘K)', shortcut: 'Meta+K' },
  { platform: 'Win32', key: 'Control', other: 'Meta', title: 'Search (Ctrl+K)', shortcut: 'Control+K' },
]) test(`${key}-K opens search on ${platform} and ${other}-K is left to the page`, async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    await page.addInitScript(platform => Object.defineProperty(Navigator.prototype, 'platform', { get: () => platform }), platform);
    await page.goto(server.url);
    const opener = page.getByRole('button', { name: 'Quick switcher' });
    await opener.waitFor();
    assert.equal(await opener.getAttribute('title'), title);
    assert.equal(await opener.getAttribute('aria-keyshortcuts'), shortcut);
    await page.evaluate(() => {
      const field = document.createElement('input');
      field.setAttribute('aria-label', 'Note field');
      field.addEventListener('keydown', event => { field.dataset.reached = String(!event.defaultPrevented); });
      document.body.append(field);
    });
    const field = page.getByRole('textbox', { name: 'Note field' });
    await field.press(`${other}+k`);
    assert.equal(await field.getAttribute('data-reached'), 'true');
    await page.keyboard.press(`${key}+k`);
    const input = page.getByRole('combobox', { name: 'Jump to' });
    await input.waitFor({ timeout: 2000 });
    await input.press('Escape');
  } finally { await browser.close(); }
});

test('switcher keyboard, recents, navigation and phone control', async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(server.url);
    const opener = page.getByRole('button', { name: 'Quick switcher' });
    await opener.click();
    const input = page.getByRole('combobox', { name: 'Jump to' });
    await input.fill('demo');
    await page.getByRole('option').filter({ hasText: 'Contact' }).first().waitFor();
    await page.getByRole('option').filter({ hasText: 'Deal' }).first().waitFor();
    await input.fill('zzzz-no-match');
    await page.getByText('No matches. Try a deal, contact or page name.').waitFor();
    await input.fill('calendar');
    await input.press('ArrowDown');
    assert.ok(await input.getAttribute('aria-activedescendant'));
    await input.press('Escape');
    assert.equal(await opener.evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('ControlOrMeta+k');
    await input.fill('calendar');
    await input.press('Enter');
    await page.waitForURL('**/calendar');
    await page.goto(`${server.url}/calendar?day=2026-11-03`);
    await page.getByRole('button', { name: 'Quick switcher' }).waitFor();
    await page.keyboard.press('ControlOrMeta+k');
    await page.getByRole('heading', { name: 'Recent', exact: true }).waitFor();
    await page.getByRole('option', { name: 'Calendar Page' }).click();
    await page.waitForURL('**/calendar');
    await page.evaluate(() => {
      const dialog = document.createElement('dialog');
      dialog.id = 'fixtureParent';
      const input = document.createElement('input');
      input.setAttribute('aria-label', 'Parent field');
      dialog.append(input);
      document.body.append(dialog);
      dialog.showModal();
      input.focus();
    });
    await page.keyboard.press('Control+Alt+k');
    assert.equal(await input.count(), 0);
    await page.keyboard.press('ControlOrMeta+k');
    await input.waitFor();
    await input.press('Escape');
    assert.equal(await page.getByRole('textbox', { name: 'Parent field' }).evaluate(el => el === document.activeElement), true);
    await page.evaluate(() => document.getElementById('fixtureParent').remove());
  } finally { await browser.close(); }
});

test('switcher matrix is accessible in both themes', async () => {
  const browser = await chromium.launch();
  mkdirSync('out/test-artifacts/quick-switcher', { recursive: true });
  try {
    for (const width of [390, 1024, 1440]) for (const theme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      await page.addInitScript(theme => localStorage.setItem('doctorcre.visual-preferences', JSON.stringify({ theme })), theme);
      await page.goto(server.url);
      await page.locator('#homeRoot[data-home-ready]').waitFor();
      await page.addScriptTag({ path: 'node_modules/axe-core/axe.min.js' });
      const homeViolations = await page.evaluate(async () => (await axe.run(document)).violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })));
      assert.deepEqual(homeViolations, [], `closed Home ${width} ${theme}`);
      await page.screenshot({ path: `out/test-artifacts/quick-switcher/${width}-${theme}-closed.png`, fullPage: true });
      await page.getByRole('button', { name: 'Quick switcher' }).click();
      await page.getByRole('combobox', { name: 'Jump to' }).fill('demo');
      await page.getByRole('option').filter({ hasText: 'Contact' }).first().waitFor();
      const violations = await page.evaluate(async () => (await axe.run(document)).violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })));
      assert.deepEqual(violations, [], `${width} ${theme}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      assert.ok(await page.locator('[data-quick-switcher]').evaluate(dialog => dialog.getBoundingClientRect().width <= 580));
      await page.screenshot({ path: `out/test-artifacts/quick-switcher/${width}-${theme}.png`, fullPage: true });
      await page.close();
    }
  } finally { await browser.close(); }
});

test('loading, retry, access narrowing, outside close and session retirement', async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    await page.goto(server.url);
    await page.getByRole('button', { name: 'Quick switcher' }).waitFor();
    await page.evaluate(async () => {
      const { openQuickSwitcher } = await import('/js/ui-quick-switcher.generated.js');
      sessionStorage.setItem('doctorcre.quick-switcher.recents.v1', JSON.stringify(['deal:forbidden', 'page:/calendar']));
      let attempt = 0;
      openQuickSwitcher({ opener: document.querySelector('.quick-switcher-toggle'), pages: [{ label: 'Calendar', href: '/calendar' }], read: async () => {
        attempt++;
        if (attempt === 1) throw Error('Unavailable');
        return { board: { deals: [{ id: 'allowed', name: 'Allowed deal', open_actions: [{ id: 'action-1', item_id: 'next_action:33333333-3333-4333-8333-333333333333', description: 'Call the lender' }] }], closed_deals: [{ id: 'closed', name: 'Closed deal' }], lost_deals: [{ id: 'closed', name: 'Closed deal' }] }, network: { nodes: [] } };
      } });
    });
    await page.getByText('Deals and contacts unavailable. Pages are still available.').waitFor();
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    const input = page.getByRole('combobox');
    await input.fill('forbidden');
    await page.getByText('No matches. Try a deal, contact or page name.').waitFor();
    await input.fill('lender');
    await page.getByRole('option', { name: 'Call the lender · Allowed deal Task' }).waitFor();
    await input.fill('Closed deal');
    await page.getByRole('option', { name: 'Closed deal Deal', exact: true }).waitFor();
    assert.equal(await page.getByRole('option').count(), 1);
    await input.fill('');
    await page.getByRole('heading', { name: 'Recent', exact: true }).waitFor();
    await page.mouse.click(5, 5);
    await page.getByRole('combobox').waitFor({ state: 'detached' });
    await page.evaluate(async () => {
      const { openQuickSwitcher } = await import('/js/ui-quick-switcher.generated.js');
      openQuickSwitcher({ opener: document.querySelector('.quick-switcher-toggle'), pages: [], read: () => new Promise(resolve => { window.finishSwitcherRead = resolve; }) });
    });
    await page.getByText('Loading…').waitFor();
    await input.press('Escape');
    await page.evaluate(() => window.finishSwitcherRead({ board: { deals: [] }, network: { nodes: [] } }));
    assert.equal(await page.getByRole('combobox').count(), 0);
    await page.getByRole('button', { name: 'Quick switcher' }).click();
    await input.waitFor();
    await page.evaluate(() => dispatchEvent(new Event('doctorcre-session-invalidated')));
    await input.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => sessionStorage.getItem('doctorcre.quick-switcher.recents.v1')), null);
    assert.equal(await page.getByRole('button', { name: 'Quick switcher' }).isDisabled(), true);
  } finally { await browser.close(); }
});

test('deal and contact choices navigate to the exact fixture records', async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    await page.goto(server.url);
    await page.getByRole('button', { name: 'Quick switcher' }).click();
    await page.getByRole('combobox').fill('demo');
    const deal = page.getByRole('option').filter({ hasText: 'Deal' }).first();
    await deal.waitFor();
    const title = await deal.locator('span').textContent();
    await deal.click();
    await page.waitForURL('**/deals?deal=*');
    await page.locator('#panelTitle').filter({ hasText: title }).waitFor();
    await page.keyboard.press('ControlOrMeta+k');
    await page.getByRole('heading', { name: 'Recent', exact: true }).waitFor();
    await page.getByRole('combobox', { name: 'Jump to' }).fill('Demo Coastal Dental');
    await page.getByRole('option', { name: 'Demo Coastal Dental Contact', exact: true }).click();
    await page.waitForURL('**/clients?record=demo-client');
    await page.getByRole('button', { name: 'Quick switcher' }).waitFor();
    await page.keyboard.press('ControlOrMeta+k');
    await page.getByRole('combobox', { name: 'Jump to' }).waitFor();
    await page.getByRole('combobox', { name: 'Jump to' }).press('Escape');
  } finally { await browser.close(); }
});

test('quick switcher shows each party once and hides internal tasks', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url);
  await page.evaluate(async () => {
    const { openQuickSwitcher } = await import('/js/ui-quick-switcher.generated.js');
    const nodes = [
      { id: 'party:sample-one', name: 'Sam Example', kind: 'contact', city: 'Springfield' },
      { id: 'party:sample-one', name: 'Sam Example', kind: 'contact', city: 'Springfield' },
      { id: 'party:sample-two', name: 'Sam Example', kind: 'contact', company_name: 'Sample Design' },
      { id: 'party:sample-a', name: 'Alex Example', kind: 'contact', city: 'Capital City' },
      { id: 'party:sample-b', name: 'Alex Example', kind: 'contact', city: 'Capital City' },
    ];
    openQuickSwitcher({
      opener: document.querySelector('.quick-switcher-toggle'),
      pages: [],
      read: async () => ({
        network: { nodes },
        board: { deals: [{
          id: 'example-move',
          name: 'Example Move',
          open_actions: [
            { id: 'first', item_id: 'next_action:first', description: 'Call Example Move about the tour' },
            { id: 'second', item_id: 'next_action:second', description: 'Enrich: confirm referral history' },
          ],
        }] },
      }),
    });
  });
  const dialog = page.getByRole('dialog', { name: 'Quick switcher' });
  const options = dialog.getByRole('option');
  await dialog.getByRole('combobox').fill('Sam Example');
  await dialog.getByRole('option', { name: /Sam Example/ }).first().waitFor();
  assert.deepEqual(await options.locator('span').allTextContents(), [
    'Sam Example · Springfield',
    'Sam Example · Sample Design',
  ]);
  await dialog.getByRole('combobox').fill('Capital City');
  await dialog.getByRole('option', { name: /Alex Example/ }).first().waitFor();
  assert.deepEqual(await options.locator('span').allTextContents(), [
    'Alex Example · 1 of 2 with this name',
    'Alex Example · 2 of 2 with this name',
  ]);
  await dialog.getByRole('button', { name: 'Tasks', exact: true }).click();
  await dialog.getByRole('combobox').clear();
  assert.deepEqual(await options.locator('span').allTextContents(), ['Call Example Move about the tour']);
});

for (const variant of ['AltGraph', 'printable input', 'printable textarea', 'printable contenteditable', 'composing', '229']) test(`global switcher preserves ${variant} text entry`, async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    await page.goto(server.url);
    await page.getByRole('button', { name: 'Quick switcher' }).waitFor();
    const result = await page.evaluate(variant => {
      const field = document.createElement(variant.includes('textarea') ? 'textarea' : variant.includes('contenteditable') ? 'div' : 'input');
      if (variant.includes('contenteditable')) field.contentEditable = 'true';
      document.body.append(field); field.focus();
      const event = new KeyboardEvent('keydown', {
        key: variant.startsWith('printable') || variant === 'AltGraph' ? 'ĸ' : 'k', code: 'KeyK', ctrlKey: true, altKey: variant.startsWith('printable') || variant === 'AltGraph',
        modifierAltGraph: variant === 'AltGraph', isComposing: variant === 'composing', keyCode: variant === '229' ? 229 : 0,
        bubbles: true, cancelable: true,
      });
      field.dispatchEvent(event);
      return { prevented: event.defaultPrevented, focused: document.activeElement === field };
    }, variant);
    assert.deepEqual(result, { prevented: false, focused: true });
    assert.equal(await page.locator('[data-quick-switcher]').count(), 0);
  } finally { await browser.close(); }
});

for (const fallback of [false, true]) test(`composing Enter preserves switcher before normal Enter, keyCode fallback ${fallback}`, async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    await page.goto(server.url);
    await page.getByRole('button', { name: 'Quick switcher' }).waitFor();
    await page.evaluate(async () => {
      const { openQuickSwitcher } = await import('/js/ui-quick-switcher.generated.js');
      openQuickSwitcher({ opener: document.querySelector('.quick-switcher-toggle'), pages: [{ label: 'Calendar', href: '/calendar' }], read: async () => ({ board: { deals: [] }, network: { nodes: [] } }) });
    });
    const input = page.getByRole('combobox');
    await input.waitFor();
    const result = await input.evaluate((field, fallback) => {
      const event = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: !fallback, keyCode: fallback ? 229 : 13, bubbles: true, cancelable: true });
      field.dispatchEvent(event);
      return { prevented: event.defaultPrevented, open: !!document.querySelector('[data-quick-switcher]'), pathname: location.pathname };
    }, fallback);
    assert.deepEqual(result, { prevented: false, open: true, pathname: '/' });
    await input.press('Enter');
    await page.waitForURL('**/calendar');
  } finally { await browser.close(); }
});

for (const variant of ['composing', '229', 'AltGraph', 'printable']) test(`global walkthrough preserves ${variant} text entry`, async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    await page.goto(server.url);
    await page.getByRole('button', { name: 'Quick switcher' }).waitFor();
    const result = await page.evaluate(async variant => {
      const { openWalkthrough } = await import('/js/app-walkthrough.js');
      openWalkthrough(document);
      const field = document.createElement('input'); document.body.append(field); field.focus();
      const event = new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, altKey: variant === 'AltGraph' || variant === 'printable', modifierAltGraph: variant === 'AltGraph', isComposing: variant === 'composing', keyCode: variant === '229' ? 229 : 0, bubbles: true, cancelable: true });
      field.dispatchEvent(event);
      return { open: !!document.querySelector('[data-walkthrough]'), prevented: event.defaultPrevented };
    }, variant);
    assert.deepEqual(result, { open: true, prevented: false });
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('[data-walkthrough]').count(), 0);
  } finally { await browser.close(); }
});

for (const fallback of [false, true]) test(`global slash search preserves composition, keyCode fallback ${fallback}`, async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    await page.goto(`${server.url}/deals?view=national`);
    await page.locator('#accountGrid [data-account]').first().waitFor();
    assert.equal(await page.evaluate(fallback => {
      const event = new KeyboardEvent('keydown', { key: '/', isComposing: !fallback, keyCode: fallback ? 229 : 0, bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    }, fallback), false);
    await page.keyboard.press('/');
    assert.equal(await page.locator('#search').evaluate(el => el === document.activeElement), true);
  } finally { await browser.close(); }
});

for (const query of ['needle', 'absent']) test(`held read completes with ${query} query and clears to pages`, async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    await page.goto(server.url);
    await page.getByRole('button', { name: 'Quick switcher' }).waitFor();
    await page.evaluate(async () => {
      const { openQuickSwitcher } = await import('/js/ui-quick-switcher.generated.js');
      openQuickSwitcher({ opener: document.querySelector('.quick-switcher-toggle'), pages: [{ label: 'Calendar', href: '/calendar' }], read: () => new Promise(resolve => { window.finishSwitcherRead = resolve; }) });
    });
    const input = page.getByRole('combobox');
    await input.fill(query);
    await page.getByText('Loading…').waitFor();
    await page.evaluate(() => window.finishSwitcherRead({ board: { deals: [{ id: 'needle', name: 'Needle deal' }] }, network: { nodes: [] } }));
    if (query === 'needle') await page.getByRole('option', { name: 'Needle deal Deal' }).waitFor();
    else await page.getByText('No matches. Try a deal, contact or page name.').waitFor();
    await input.fill('');
    await page.getByRole('option', { name: 'Calendar Page' }).waitFor();
    await input.press('Escape');
    assert.equal(await page.getByRole('button', { name: 'Quick switcher' }).evaluate(el => el === document.activeElement), true);
  } finally { await browser.close(); }
});

for (const phase of ['loading', 'error', 'open_empty', 'typing', 'no_results']) for (const close of ['Escape', 'outside']) test(`${phase} closes with ${close} and restores focus`, async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    await page.goto(server.url);
    const opener = page.getByRole('button', { name: 'Quick switcher' });
    await opener.waitFor();
    await page.evaluate(async phase => {
      const { openQuickSwitcher } = await import('/js/ui-quick-switcher.generated.js');
      openQuickSwitcher({ opener: document.querySelector('.quick-switcher-toggle'), pages: [{ label: 'Calendar', href: '/calendar' }], read: () => phase === 'loading' ? new Promise(() => {}) : phase === 'error' ? Promise.reject(Error('Unavailable')) : Promise.resolve({ board: { deals: [] }, network: { nodes: [] } }) });
    }, phase);
    const input = page.getByRole('combobox');
    await input.waitFor();
    if (phase === 'loading') await page.getByText('Loading…').waitFor();
    else if (phase === 'error') await page.getByText('Deals and contacts unavailable. Pages are still available.').waitFor();
    else {
      await page.getByText('4 results', { exact: true }).waitFor();
      if (phase === 'typing') await input.fill('calendar');
      if (phase === 'no_results') { await input.fill('absent'); await page.getByText('No matches. Try a deal, contact or page name.').waitFor(); }
    }
    if (close === 'Escape') await input.press('Escape'); else await page.mouse.click(5, 5);
    await input.waitFor({ state: 'detached' });
    assert.equal(await opener.evaluate(el => el === document.activeElement), true);
  } finally { await browser.close(); }
});

for (const phase of ['loading', 'error']) test(`${phase} page result navigates with Enter`, async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    await page.goto(server.url);
    await page.getByRole('button', { name: 'Quick switcher' }).waitFor();
    await page.evaluate(async phase => {
      const { openQuickSwitcher } = await import('/js/ui-quick-switcher.generated.js');
      openQuickSwitcher({ opener: document.querySelector('.quick-switcher-toggle'), pages: [{ label: 'Calendar', href: '/calendar' }], read: () => phase === 'loading' ? new Promise(() => {}) : Promise.reject(Error('Unavailable')) });
    }, phase);
    await page.getByText(phase === 'loading' ? 'Loading…' : 'Deals and contacts unavailable. Pages are still available.').waitFor();
    await page.getByRole('combobox').press('Enter');
    await page.waitForURL('**/calendar');
  } finally { await browser.close(); }
});

test('arrow selection wraps exactly and Tab excludes background controls', async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    await page.goto(server.url);
    await page.getByRole('button', { name: 'Quick switcher' }).waitFor();
    await page.evaluate(async () => {
      const { openQuickSwitcher } = await import('/js/ui-quick-switcher.generated.js');
      openQuickSwitcher({ opener: document.querySelector('.quick-switcher-toggle'), pages: [{ label: 'Calendar', href: '/calendar' }, { label: 'Deals', href: '/deals' }], read: async () => ({ board: { deals: [] }, network: { nodes: [] } }) });
    });
    const input = page.getByRole('combobox');
    await input.waitFor();
    const count = await page.getByRole('option').count();
    assert.ok(count >= 2);
    const last = `quick-option-${count - 1}`;
    await input.press('ArrowUp');
    assert.equal(await input.getAttribute('aria-activedescendant'), last);
    await input.press('ArrowDown');
    assert.equal(await input.getAttribute('aria-activedescendant'), 'quick-option-0');
    await input.press('ArrowDown');
    assert.equal(await input.getAttribute('aria-activedescendant'), 'quick-option-1');
    for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
      await page.keyboard.press(key);
      assert.equal(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement.closest('[data-quick-switcher]')), true);
    }
  } finally { await browser.close(); }
});
