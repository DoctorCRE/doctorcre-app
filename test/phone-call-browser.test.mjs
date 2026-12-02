import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdir } from 'node:fs/promises';
import Ajv from 'ajv/dist/2020.js';
import { contrastRatio } from '../js/visual-system.js';
import { chromium, animationsSettled } from './browser-harness.mjs';
import { ownedFixtureServer as fixtureServer } from './fixture-probe.ts';
const readContract = JSON.parse(await readFile(new URL('../contracts/carr-interface.v1/read-call-outcomes.v1.json', import.meta.url)));
const validRead = new Ajv({ strict: false, validateFormats: false }).compile(readContract);
let browser, server;
const id = '10000000-0000-0000-0000-000000000001';
before(async () => { server = await fixtureServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); await server?.close(); });
async function open(t, options = {}) {
  const page = await browser.newPage({ viewport: { width: options.width || 390, height: 900 }, colorScheme: options.theme || 'light', timezoneId: 'America/Chicago' });
  t.after(() => page.close());
  const state = { transferred: false, writes: [], ...options };
  if (options.savesOn) await page.route('**/calls?**', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace('<html', '<html data-deals-saves-from-engine') });
  });
  await page.route('**/auth/session', r => r.fulfill({ json: { actor: { slug: 'joe', display: 'Synthetic Joe' }, csrf_token: 'synthetic-csrf' } }));
  await page.route('**/api/v1/call-sessions**', async r => {
    const req = r.request(), path = new URL(req.url()).pathname;
    if (req.method() !== 'GET') state.writes.push({ path, method: req.method(), headers: req.headers(), body: req.postData() });
    if (req.method() === 'PUT' && state.allowTransfer) state.transferred = true;
    const session = { schema_version: 1, session_id: id, state: state.transferred ? 'ready_review' : 'pending', transferred: state.transferred, filed: false };
    if (path.endsWith('/report')) return r.fulfill({ json: { ...session, report: state.transferred ? { summary: 'Synthetic Clinic will review the revised proposal.', decisions: [], open_questions: ['Who agreed to send the proposal?'] } : null,
      actions: state.transferred ? [{ id: 'action-1', assignee: 'joe', action: 'Send revised proposal', due_on: null, status: 'pending' }] : [],
      deal_updates: state.transferred ? [{ id: 'update-1', kind: 'next_step', status: 'pending', payload: { text: 'Review revised proposal', evidence_quote: 'We will review it.' } }] : [] } });
    return r.fulfill({ json: session });
  });
  await page.route('**/mcp', r => {
    const rpc = r.request().postDataJSON();
    const { name, arguments: args } = rpc.params;
    let payload = { calls: [] };
    if (name === 'read-call-outcomes' && state.transferred && !state.reviewed) payload = { calls: [{ session_id: id, recorder: 'joe', started_at: '2026-10-30T15:00:00Z', source_version: '0123456789abcdef0123456789abcdef', call_date: '2026-10-30', applied: [{ candidate_id: 'applied-1', deal_name: 'Synthetic Clinic', deal_id: null, kind: 'next_step', payload: { text: 'Review revised proposal' }, evidence_quote: 'Review it.', deal_version: 3, undone_at: state.undone ? '2026-10-30' : null }], open_cards: [] }] };
    if (name === 'review-call-outcome') { state.reviewed = true; state.writes.push({ name, args }); payload = { ok: true }; }
    if (name === 'undo-call-change') { state.undone = true; state.writes.push({ name, args }); payload = { ok: true }; }
    if (name === 'read-call-outcomes') {
      payload = { schema_version: 'call-outcomes.v1', send: false, ...payload };
      assert.equal(validRead(payload), true, JSON.stringify(validRead.errors));
    }
    return r.fulfill({ json: { jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } } });
  });
  await page.goto(`${server.origin}/calls?mode=live${options.review ? `&session=${id}` : ''}`);
  return { page, state };
}
function wav() {
  const b = Buffer.alloc(32044); b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(32000, 40); return b;
}
test('phone import retains pending audio across reload and clears it only after confirmed transfer', async t => {
  const { page, state } = await open(t);
  const statusReads = [];
  page.on('request', request => {
    if (request.method() === 'GET' && new URL(request.url()).pathname === `/api/v1/call-sessions/${id}`) statusReads.push(request.url());
  });
  await page.getByLabel('Everyone was told').check();
  await page.getByLabel('Recording file').setInputFiles({ name: 'synthetic.wav', mimeType: 'audio/wav', buffer: wav() });
  await page.getByLabel('Recording started').fill('2026-10-30T10:00');
  await page.getByLabel('Consent announced').fill('2026-10-30T09:59');
  await page.getByRole('button', { name: 'Save recording' }).click();
  await page.getByText('Pending transfer', { exact: true }).waitFor();
  await page.reload();
  await page.getByRole('button', { name: 'Transfer recording' }).click();
  await page.getByText('Pending transfer. Try again when the call service is available.', { exact: true }).waitFor();
  assert.equal(state.writes.some(r => r.method === 'PUT'), true);
  state.allowTransfer = true;
  await page.getByRole('button', { name: 'Transfer recording' }).click();
  await page.getByRole('heading', { name: 'Review this call', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Transfer recording' }).count(), 0);
  assert.equal(state.writes.filter(r => r.method === 'POST').length, 1);
  assert.equal(statusReads.length, 1, 'only the explicit retry checks status before sending audio');
  const admission = JSON.parse(state.writes.find(r => r.method === 'POST').body);
  assert.deepEqual(Object.keys(admission).sort(), ['byte_count', 'consent_announced_at', 'duration_seconds', 'mime_type', 'sha256', 'started_at']);
  assert.equal(admission.sha256, createHash('sha256').update(wav()).digest('hex'));
  assert.equal(admission.byte_count, 32044);
  assert.equal(admission.duration_seconds, 1);
  assert.equal(admission.started_at, '2026-10-30T15:00:00.000Z');
  assert.equal(admission.consent_announced_at, '2026-10-30T14:59:00.000Z');
  assert.ok(state.writes.every(r => r.headers['x-carr-csrf'] === 'synthetic-csrf'));
});

for (const width of [390, 1440]) for (const theme of ['light', 'dark']) test(`review link shows summary, ambiguous holds and Undo at ${width} ${theme}`, async t => {
  const { page, state } = await open(t, { review: true, transferred: true, width, theme });
  await page.getByText('Call summary and notes', { exact: true }).click();
  await page.getByText('Synthetic Clinic will review the revised proposal.', { exact: true }).waitFor();
  await page.getByText(/Speaker attribution may be ambiguous/).waitFor();
  assert.equal(state.writes.length, 0, 'opening an ambiguous single-track report never applies changes');
  await page.getByRole('button', { name: 'Undo', exact: true }).waitFor();
  await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
  await animationsSettled(page);
  const colors = await page.locator('#phoneCalls button').evaluateAll(buttons => buttons.map(button => {
    const style = getComputedStyle(button);
    const hex = value => '#' + value.match(/\d+/g).slice(0, 3).map(n => Number(n).toString(16).padStart(2, '0')).join('');
    return { label: button.textContent, fg: hex(style.color), bg: hex(style.backgroundColor) };
  }));
  for (const color of colors) assert.ok(contrastRatio(color.fg, color.bg) >= 4.5, `${color.label} has readable contrast`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await mkdir('out/test-artifacts/phone-calls', { recursive: true });
  await page.screenshot({ path: `out/test-artifacts/phone-calls/${width}-${theme}.png`, fullPage: true });
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.getByText('Undone', { exact: true }).waitFor();
  assert.equal(state.undone, true);
  assert.deepEqual(state.writes.find(w => w.name === 'undo-call-change').args.candidate_id, 'applied-1');
  assert.equal(state.writes.some(w => /resolve-/.test(w.name)), false);
});

test('phone capture keeps recording and summaries without the old deal review after the switch', async t => {
  const { page } = await open(t, { review: true, transferred: true, savesOn: true });
  await page.getByText('Call summary and notes', { exact: true }).click();
  await page.getByText('Synthetic Clinic will review the revised proposal.', { exact: true }).waitFor();
  assert.equal(await page.locator('#phoneOutcomes').count(), 0);
  assert.equal(await page.getByRole('heading', { name: 'Deal changes' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Record microphone' }).isEnabled(), true);
});

test('microphone interruption keeps captured audio and labels the interruption after reload', async t => {
  const { page } = await open(t);
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop() {} }] });
    window.MediaRecorder = class {
      static isTypeSupported(type) { return type === 'audio/mp4'; }
      constructor() { this.mimeType = 'audio/mp4'; this.state = 'inactive'; }
      start() { this.state = 'recording'; window.syntheticRecorder = this; }
      stop() { this.state = 'inactive'; this.ondataavailable({ data: new Blob(['synthetic audio only'], { type: 'audio/mp4' }) }); this.onstop(); }
    };
  });
  await page.getByLabel('Everyone was told').check();
  await page.getByRole('button', { name: 'Record microphone' }).click();
  await page.getByRole('button', { name: 'Stop recording' }).waitFor();
  await page.waitForFunction(() => window.syntheticRecorder?.state === 'recording');
  await page.evaluate(() => window.syntheticRecorder.onerror());
  await page.getByRole('button', { name: 'Transfer recording' }).waitFor();
  await page.reload();
  await page.getByText(/Recording interrupted. Review the saved audio/).waitFor();
  assert.equal(await page.locator('audio').count(), 1);
});

test('a different verified partner cannot restore another partner pending recording', async t => {
  const { page } = await open(t);
  await page.getByLabel('Everyone was told').check();
  await page.getByLabel('Recording file').setInputFiles({ name: 'synthetic.wav', mimeType: 'audio/wav', buffer: wav() });
  await page.getByLabel('Recording started').fill('2026-10-30T10:00');
  await page.getByLabel('Consent announced').fill('2026-10-30T09:59');
  await page.getByRole('button', { name: 'Save recording' }).click();
  await page.getByRole('button', { name: 'Transfer recording' }).waitFor();
  // A fresh login gets a new browser session binding while IndexedDB remains.
  await page.evaluate(() => localStorage.removeItem('doctorcre-session-binding-v1'));
  await page.route('**/auth/session', r => r.fulfill({ json: { actor: { slug: 'dell', display: 'Synthetic Dell' }, csrf_token: 'synthetic-dell-csrf' } }));
  await page.reload();
  await page.locator('#phoneSave:enabled').waitFor();
  assert.equal(await page.locator('audio').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Transfer recording' }).count(), 0);
});

test('a failed transfer is labelled Failed and retains audio for retry after reload', async t => {
  const { page } = await open(t);
  await page.getByLabel('Everyone was told').check();
  await page.getByLabel('Recording file').setInputFiles({ name: 'synthetic.wav', mimeType: 'audio/wav', buffer: wav() });
  await page.getByLabel('Recording started').fill('2026-10-30T10:00');
  await page.getByLabel('Consent announced').fill('2026-10-30T09:59');
  await page.getByRole('button', { name: 'Save recording' }).click();
  await page.getByRole('button', { name: 'Transfer recording' }).waitFor();
  await page.route('**/call-sessions/*/transfer', r => r.fulfill({ status: 503, json: { error: 'phone_intake_unavailable' } }));
  await page.getByRole('button', { name: 'Transfer recording' }).click();
  await page.getByText('Failed', { exact: true }).waitFor();
  await page.reload();
  await page.getByText('Failed', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Transfer recording' }).isEnabled(), true);
});

for (const width of [390, 1440]) for (const theme of ['light', 'dark']) for (const accept of [true, false]) test(`phone decisions belong only to the guide at ${width} ${theme} ${accept ? 'approve' : 'skip'}`, async t => {
  await mkdir('out/test-artifacts/call-guide-followups', { recursive: true });
  const { page } = await open(t, { review: true, transferred: true, width, theme });
  const writes = [];
  let pending = true, reviewed = false;
  await page.route('**/mcp', r => {
    const rpc = r.request().postDataJSON();
    const { name, arguments: args } = rpc.params;
    if (name === 'resolve-post-call-candidate') { writes.push({ name, args }); pending = false; }
    if (name === 'review-call-outcome') { writes.push({ name, args }); reviewed = true; }
    let payload = name === 'read-call-outcomes' ? { calls: reviewed ? [] : [{ session_id: id, recorder: 'joe', started_at: '2026-10-30T15:00:00Z', source_version: '0123456789abcdef0123456789abcdef', call_date: '2026-10-30', applied: [], open_cards: pending ? [{ candidate_id: 'action-1', resolver: 'resolve-post-call-candidate', kind: 'action', deal_id: null, deal_name: 'Synthetic Clinic', payload: { action: 'Send revised proposal', assignee: 'joe', due_on: '2026-10-05' }, evidence_quote: 'Send it next week.' }] : [] }] } : { ok: true };
    if (name === 'read-call-outcomes') {
      payload = { schema_version: 'call-outcomes.v1', send: false, ...payload };
      assert.equal(validRead(payload), true, JSON.stringify(validRead.errors));
    }
    return r.fulfill({ json: { jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } } });
  });
  await page.reload();
  await page.getByRole('button', { name: 'Approve or fix this item' }).waitFor();
  await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
  assert.equal(await page.locator('#phoneReview button:not(.call-review *)').filter({ hasText: /Confirm|Approve|Skip|Reviewed|Complete/ }).count(), 0);
  assert.deepEqual(writes, []);
  assert.equal(await page.getByRole('button', { name: /Refresh.*review/ }).count(), 1);
  await page.screenshot({ path: `out/test-artifacts/call-guide-followups/phone-entry-${width}-${theme}.png`, fullPage: true });
  await page.getByRole('button', { name: 'Approve or fix this item' }).click();
  await page.getByText('Assigned to Joe · Oct 5', { exact: true }).waitFor();
  assert.equal(await page.getByText(/Email proposals create drafts only/).count(), 1);
  await page.getByRole('region', { name: 'Decide this item' }).getByText('Email proposals create drafts only.', { exact: true }).waitFor();
  const approve = page.getByRole('button', { name: 'Approve item', exact: true });
  const skip = page.getByRole('button', { name: 'Skip item', exact: true });
  const a = await approve.boundingBox(), b = await skip.boundingBox();
  assert.ok(a.y >= 0 && a.y + a.height <= 900, 'Approve is in view after opening the panel');
  assert.ok(b.x >= a.x + a.width + 8 || b.y >= a.y + a.height + 8);
  const accent = await page.evaluate(() => { const node = document.createElement('div'); node.style.background = 'var(--accent)'; document.body.append(node); const color = getComputedStyle(node).backgroundColor; node.remove(); return color; });
  assert.equal(await approve.evaluate(button => getComputedStyle(button).backgroundColor), accent);
  await mkdir('out/test-artifacts/call-guide-followups', { recursive: true });
  await page.screenshot({ path: `out/test-artifacts/call-guide-followups/phone-decide-${width}-${theme}.png`, fullPage: true });
  await (accept ? approve : skip).click();
  await page.getByText('No longer pending', { exact: true }).waitFor();
  assert.equal(await page.getByText(/Needs your confirmation|Confirm only after|Pending items have not been applied/).count(), 0);
  await page.screenshot({ path: `out/test-artifacts/call-guide-followups/phone-${accept ? 'approved' : 'skipped'}-${width}-${theme}.png`, fullPage: true });
  await page.getByRole('button', { name: 'Refresh call review' }).click();
  await page.getByText('No longer pending', { exact: true }).waitFor();
  const complete = page.getByRole('button', { name: 'Complete call review' });
  assert.equal(await complete.evaluate(button => getComputedStyle(button).backgroundColor), accent);
  await complete.click();
  await page.getByText('Call review complete.', { exact: true }).waitFor();
  assert.equal(await page.locator('#phoneReview .phone-badge').count(), 0);
  assert.equal(await page.getByText(/Needs your confirmation|Confirm only after|Pending items have not been applied/).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Refresh call review' }).count(), 0);
  await page.screenshot({ path: `out/test-artifacts/call-guide-followups/phone-complete-${width}-${theme}.png`, fullPage: true });
  assert.equal(await page.getByRole('link', { name: 'Back to Home', exact: true }).count(), 1);
  assert.deepEqual(writes.map(w => w.name), ['resolve-post-call-candidate', 'review-call-outcome']);
  assert.equal(writes[0].args.accept, accept);
  await page.addInitScript(theme => localStorage.setItem('doctorcre.visual-preferences', JSON.stringify({ theme })), theme);
  await page.reload();
  await page.getByText('No call items to review.', { exact: true }).waitFor();
  assert.equal(await page.locator('#phoneReview .phone-badge').count(), 0);
  assert.equal(await page.getByText(/Needs your confirmation|Confirm only after/).count(), 0);
  await page.screenshot({ path: `out/test-artifacts/call-guide-followups/phone-after-refresh-${width}-${theme}.png`, fullPage: true });
});

test('phone capture navigation and review require no local companion', async t => {
  const { page } = await open(t, { review: true, transferred: true });
  const requests = [];
  page.on('request', r => { if (new URL(r.url()).port === '4682') requests.push(r.url()); });
  await page.reload();
  await page.getByText('Call summary and notes', { exact: true }).click();
  await page.getByText('Synthetic Clinic will review the revised proposal.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('link', { name: 'Phone capture', exact: true }).waitFor();
  assert.deepEqual(requests, []);
});

for (const locked of [false, true]) test(`phone recording handles hidden page with wake lock ${locked}`, async t => {
  const { page } = await open(t);
  await page.evaluate(locked => {
    window.wakeRequests = 0;
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { async request() {
      window.wakeRequests++;
      if (!locked) throw new Error('unavailable');
      return { released: false, addEventListener() {}, async release() { this.released = true; } };
    } } });
    navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop() {} }] });
    window.MediaRecorder = class {
      static isTypeSupported() { return true; }
      constructor() { this.mimeType = 'audio/mp4'; }
      start() { this.state = 'recording'; window.syntheticRecorder = this; }
      stop() { this.state = 'inactive'; this.ondataavailable({ data: new Blob(['synthetic audio'], { type: 'audio/mp4' }) }); void this.onstop(); }
    };
  }, locked);
  await page.getByLabel('Everyone was told').check();
  await page.getByRole('button', { name: 'Record microphone' }).click();
  await page.waitForFunction(() => window.syntheticRecorder?.state === 'recording');
  assert.equal(await page.evaluate(() => window.wakeRequests), 1);
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: true }); document.dispatchEvent(new Event('visibilitychange')); });
  if (locked) {
    assert.equal(await page.evaluate(() => window.syntheticRecorder.state), 'recording');
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: false }); document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForFunction(() => window.wakeRequests === 2);
    await page.getByRole('button', { name: 'Stop recording' }).click();
  } else {
    await page.getByText(/Recording paused when this page was hidden/).waitFor();
    await page.reload();
    await page.getByText(/Recording paused when this page was hidden/).waitFor();
  }
  await page.getByRole('button', { name: 'Transfer recording' }).waitFor();
});

for (const theme of ['light', 'dark']) test(`duration limit says saved at phone width ${theme}`, async t => {
  const { page } = await open(t, { theme });
  await page.evaluate(() => {
    const original = window.setTimeout;
    window.setTimeout = (fn, ms, ...args) => ms === 3600000 ? (window.stopAtLimit = fn, 0) : original(fn, ms, ...args);
    navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [] });
    window.MediaRecorder = class {
      static isTypeSupported() { return true; }
      constructor() { this.mimeType = 'audio/mp4'; }
      start() { this.state = 'recording'; }
      stop() { this.state = 'inactive'; this.ondataavailable({ data: new Blob(['synthetic audio'], { type: 'audio/mp4' }) }); void this.onstop(); }
    };
  });
  await page.getByLabel('Everyone was told').check();
  await page.getByRole('button', { name: 'Record microphone' }).click();
  await page.waitForFunction(() => Boolean(window.stopAtLimit));
  await page.evaluate(() => window.stopAtLimit());
  await page.getByText('Stopped at 60 minutes — saved', { exact: true }).waitFor();
  await page.reload();
  await page.getByText('Stopped at 60 minutes — saved', { exact: true }).waitFor();
  await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
  await animationsSettled(page);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await mkdir('out/test-artifacts/phone-calls', { recursive: true });
  await page.screenshot({ path: `out/test-artifacts/phone-calls/limit-390-${theme}.png`, fullPage: true });
});

for (const width of [390, 1440]) for (const theme of ['light', 'dark']) test(`queued audio waits for Studio and retry does not upload it again ${width} ${theme}`, async t => {
  const { page, state } = await open(t, { width, theme });
  await page.getByLabel('Everyone was told').check();
  await page.getByLabel('Recording file').setInputFiles({ name: 'synthetic.wav', mimeType: 'audio/wav', buffer: wav() });
  await page.getByLabel('Recording started').fill('2026-10-30T10:00');
  await page.getByLabel('Consent announced').fill('2026-10-30T09:59');
  await page.getByRole('button', { name: 'Save recording' }).click();
  let queued = false, transferred = false;
  await page.route('**/api/v1/call-sessions**', r => {
    const req = r.request();
    if (req.method() === 'PUT') { state.writes.push({ method: 'PUT' }); queued = true; }
    return r.fulfill({ json: { schema_version: 1, session_id: id, state: transferred ? 'transferred' : queued ? 'queued' : 'pending', transferred, filed: false } });
  });
  await page.getByRole('button', { name: 'Transfer recording' }).click();
  await page.locator('#phonePending').getByText('Uploaded — waiting for the Studio', { exact: true }).waitFor({ timeout: 3000 });
  await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
  await animationsSettled(page);
  await mkdir('out/test-artifacts/WR572.S8.J35', { recursive: true });
  await page.screenshot({ path: `out/test-artifacts/WR572.S8.J35/queued-${width}-${theme}.png`, fullPage: true });
  await page.getByRole('button', { name: /Check status/ }).click();
  assert.equal(state.writes.filter(w => w.method === 'PUT').length, 1);
  await page.locator('#phoneCalls[aria-busy=false]').waitFor();
  transferred = true;
  await page.getByRole('button', { name: 'Check status' }).click();
  await page.getByText('Transferred', { exact: true }).waitFor();
  assert.equal(await page.locator('audio').count(), 0);
});

test('expired upload offers transfer again and sends the saved audio', async t => {
  const { page, state } = await open(t);
  await page.getByLabel('Everyone was told').check();
  await page.getByLabel('Recording file').setInputFiles({ name: 'synthetic.wav', mimeType: 'audio/wav', buffer: wav() });
  await page.getByLabel('Recording started').fill('2026-10-30T10:00');
  await page.getByLabel('Consent announced').fill('2026-10-30T09:59');
  await page.getByRole('button', { name: 'Save recording' }).click();
  let status = 'pending';
  await page.route('**/api/v1/call-sessions**', r => {
    if (r.request().method() === 'PUT') { state.writes.push({ method: 'PUT' }); status = 'queued'; }
    return r.fulfill({ json: { schema_version: 1, session_id: id, state: status, transferred: false, filed: false } });
  });
  await page.getByRole('button', { name: 'Transfer recording' }).click();
  await page.getByRole('button', { name: 'Check status' }).waitFor();
  await page.locator('#phoneCalls[aria-busy=false]').waitFor();
  status = 'expired';
  await page.getByRole('button', { name: 'Check status' }).click();
  await page.getByRole('button', { name: 'Transfer again' }).click();
  await page.getByRole('button', { name: 'Check status' }).waitFor();
  assert.equal(state.writes.filter(w => w.method === 'PUT').length, 2);
});

for (const [status, code, copy] of [
  [409, 'recording_mismatch', 'This recording does not match the upload already in progress.'],
  [409, 'audio_handoff_unavailable', 'An upload is already in progress or this recording does not match.'],
  [429, 'daily_admission_limit', 'Daily recording limit reached.'],
  [429, 'handoff_full', 'The upload queue is full.'],
  [429, 'upload_rate_limit', 'Too many uploads in a short time.'],
  [429, 'audio_handoff_unavailable', 'The upload queue is full or too many uploads were attempted.'],
  [503, 'phone_intake_unavailable', 'Call service unavailable.'],
]) test(`phone upload explains ${status} ${code}`, async t => {
  const { page } = await open(t);
  await page.getByLabel('Everyone was told').check();
  await page.getByLabel('Recording file').setInputFiles({ name: 'synthetic.wav', mimeType: 'audio/wav', buffer: wav() });
  await page.getByLabel('Recording started').fill('2026-10-30T10:00');
  await page.getByLabel('Consent announced').fill('2026-10-30T09:59');
  await page.getByRole('button', { name: 'Save recording' }).click();
  await page.route('**/call-sessions/*/transfer', r => r.fulfill({ status, json: { error: code } }));
  await page.getByRole('button', { name: 'Transfer recording' }).click();
  await page.locator('#phoneNotice').getByText(copy, { exact: false }).waitFor();
});

test('unavailable upload state never resends saved audio', async t => {
  const { page, state } = await open(t);
  await page.getByLabel('Everyone was told').check();
  await page.getByLabel('Recording file').setInputFiles({ name: 'synthetic.wav', mimeType: 'audio/wav', buffer: wav() });
  await page.getByLabel('Recording started').fill('2026-10-30T10:00');
  await page.getByLabel('Consent announced').fill('2026-10-30T09:59');
  await page.getByRole('button', { name: 'Save recording' }).click();
  await page.getByRole('button', { name: 'Transfer recording' }).click();
  await page.getByText('Pending transfer. Try again when the call service is available.').waitFor();
  await page.locator('#phoneCalls[aria-busy=false]').waitFor();
  await page.route('**/call-sessions/*', r => r.fulfill({ json: { schema_version: 1, session_id: id, state: 'pending', transferred: false, filed: false, upload_state_unavailable: true } }));
  await page.getByRole('button', { name: 'Transfer recording' }).click();
  await page.getByText('Upload status is unavailable. Your saved audio stays on this device.').waitFor();
  assert.equal(state.writes.filter(w => w.method === 'PUT').length, 1);
});

test('queued upload keeps audio without polling until Check status confirms transfer', async t => {
  const { page } = await open(t);
  await page.clock.install();
  await page.getByLabel('Everyone was told').check();
  await page.getByLabel('Recording file').setInputFiles({ name: 'synthetic.wav', mimeType: 'audio/wav', buffer: wav() });
  await page.getByLabel('Recording started').fill('2026-10-30T10:00');
  await page.getByLabel('Consent announced').fill('2026-10-30T09:59');
  await page.getByRole('button', { name: 'Save recording' }).click();
  let transferred = false;
  const statusReads = [];
  await page.route('**/api/v1/call-sessions**', r => {
    const method = r.request().method();
    const path = new URL(r.request().url()).pathname;
    if (method === 'GET' && !path.endsWith('/report')) statusReads.push(path);
    const session = { schema_version: 1, session_id: id, state: method === 'POST' ? 'pending' : transferred ? 'transferred' : 'queued', transferred, filed: false };
    return r.fulfill({ json: path.endsWith('/report') ? { ...session, report: null, actions: [], deal_updates: [] } : session });
  });
  await page.evaluate(() => {
    const schedule = window.setTimeout;
    window.transferTimers = [];
    window.setTimeout = (callback, delay, ...args) => {
      if (delay === 30000) window.transferTimers.push(delay);
      return schedule(callback, delay, ...args);
    };
  });
  await page.getByRole('button', { name: 'Transfer recording' }).click();
  const checkStatus = page.getByRole('button', { name: 'Check status' });
  await checkStatus.waitFor();
  assert.deepEqual(await page.evaluate(() => window.transferTimers), []);
  await page.clock.runFor(120000);
  assert.deepEqual(statusReads, [], 'the queued receipt does not start status reads');
  assert.equal(await page.locator('audio').count(), 1);
  transferred = true;
  await checkStatus.click();
  await page.getByText('Transfer confirmed. Audio removed from this device.').waitFor();
  assert.deepEqual(statusReads, [`/api/v1/call-sessions/${id}`]);
  assert.equal(await page.locator('audio').count(), 0);
});

for (const oldReplyFails of [false, true]) test(`transfer confirmation refreshes the report after an earlier ${oldReplyFails ? 'failed' : 'pending'} read`, async t => {
  const { page } = await open(t, { review: true });
  const badge = page.locator('#phoneReview .phone-badge');
  await badge.waitFor();
  await page.getByLabel('Everyone was told').check();
  await page.getByLabel('Recording file').setInputFiles({ name: 'synthetic.wav', mimeType: 'audio/wav', buffer: wav() });
  await page.getByLabel('Recording started').fill('2026-10-30T10:00');
  await page.getByLabel('Consent announced').fill('2026-10-30T09:59');
  await page.getByRole('button', { name: 'Save recording' }).click();
  let transferred = false;
  const session = state => ({ schema_version: 1, session_id: id, state, transferred: state === 'transferred', filed: false });
  await page.route('**/api/v1/call-sessions**', route => route.fulfill({
    json: session(route.request().method() === 'POST' ? 'pending' : transferred ? 'transferred' : 'queued'),
  }));
  const firstReport = Promise.withResolvers();
  const releaseFirstReport = Promise.withResolvers();
  t.after(releaseFirstReport.resolve);
  const reports = [];
  await page.route('**/api/v1/call-sessions/*/report', async route => {
    const snapshot = session(transferred ? 'transferred' : 'pending');
    reports.push(snapshot.state);
    if (reports.length === 1) {
      firstReport.resolve();
      await releaseFirstReport.promise;
      if (oldReplyFails) return route.fulfill({ status: 503, json: {} });
    }
    return route.fulfill({ json: { ...snapshot, report: null, actions: [], deal_updates: [] } });
  });
  await page.getByRole('button', { name: 'Transfer recording' }).click();
  await page.getByRole('button', { name: 'Check status' }).waitFor();
  await page.evaluate(() => {
    for (const value of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value });
      document.dispatchEvent(new Event('visibilitychange'));
    }
  });
  await firstReport.promise;
  transferred = true;
  await page.getByRole('button', { name: 'Check status' }).click();
  await page.locator('#phonePending').getByRole('link', { name: 'Review call' }).waitFor();
  assert.equal(await page.locator('#phonePending audio').count(), 0);
  assert.deepEqual(reports, ['pending'], 'the older read finishes before the next request');
  releaseFirstReport.resolve();

  await page.locator('#phoneCalls[aria-busy=false]').waitFor();
  assert.equal(await badge.innerText(), 'Processing');
  assert.deepEqual(reports, ['pending', 'transferred']);
  assert.equal(await page.locator('#phoneNotice').textContent(), 'Transfer confirmed. Audio removed from this device.');
});

test('phone review keeps an unsent answer and its selection when the tab returns', async t => {
  const { page } = await open(t, { review: true });
  const questions = [{ id: 'q1', question: 'Which date?' }];
  await page.route('**/api/v1/call-sessions/**', r => {
    const session = { schema_version: 1, session_id: id, state: 'held_review', reason: 'open_review_questions',
      open_questions: questions.length, review_questions: questions,
      transferred: true, filed: false };
    return r.fulfill({ json: r.request().url().endsWith('/report') ? { ...session, report: null, actions: [], deal_updates: [] } : session });
  });
  await page.reload();
  const answer = page.locator('[data-question=q1]').getByLabel('Answer');
  await answer.fill('Next Thursday');
  await answer.evaluate(field => field.setSelectionRange(5, 13));
  questions.push({ id: 'q2', question: 'Which owner?' });
  await page.evaluate(() => {
    for (const value of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value });
      document.dispatchEvent(new Event('visibilitychange'));
    }
  });
  await page.getByText('2 questions need your answer.').waitFor();
  assert.deepEqual(await answer.evaluate(field => [field.value, field.selectionStart, field.selectionEnd, document.activeElement === field]),
    ['Next Thursday', 5, 13, true]);
});

for (const focus of ['review action', 'summary toggle']) test(`refreshing a phone report keeps the open summary and the focused ${focus}`, async t => {
  const { page } = await open(t, { review: true, transferred: true });
  const toggle = page.getByText('Call summary and notes', { exact: true });
  await toggle.click();
  const control = focus === 'summary toggle' ? toggle : page.getByRole('button', { name: 'Undo', exact: true });
  await control.focus();
  await page.route('**/api/v1/call-sessions/*/report', route => route.fulfill({ json: {
    schema_version: 1, session_id: id, state: 'ready_review', transferred: true, filed: false,
    report: { summary: 'A revised synthetic summary.', decisions: [], open_questions: [] }, actions: [], deal_updates: [],
  } }));
  await page.evaluate(() => {
    for (const value of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value });
      document.dispatchEvent(new Event('visibilitychange'));
    }
  });
  await page.getByText('A revised synthetic summary.').waitFor({ state: 'attached' });
  assert.equal(await page.getByText('A revised synthetic summary.').isVisible(), true);
  assert.equal(await control.evaluate(element => document.activeElement === element), true);
});

test('phone review shares a pending refresh and ignores its reply after leaving the page', async t => {
  const { page } = await open(t, { review: true });
  const refresh = page.getByRole('button', { name: 'Refresh review' });
  await refresh.waitFor();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/api/v1/call-sessions/*/report', async route => {
    await gate;
    await route.fulfill({ json: { schema_version: 1, session_id: id, state: 'filed', transferred: true, filed: true,
      report: null, actions: [], deal_updates: [] } });
  });
  const request = page.waitForRequest(req => req.url().endsWith('/report'));
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.reportReads = 0;
    window.fetch = (path, ...args) => {
      if (String(path).endsWith('/report')) window.reportReads++;
      return fetch(path, ...args);
    };
    for (const value of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value });
      document.dispatchEvent(new Event('visibilitychange'));
    }
  });
  await request;
  await refresh.click();
  const reads = await page.evaluate(() => window.reportReads);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  const response = page.waitForResponse(res => res.url().endsWith('/report'));
  release();
  await (await response).finished();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.equal(reads, 1);
  assert.equal(await page.locator('#phoneReview .phone-badge').innerText(), 'Pending transfer');
});

test('call review refreshes on return only while the partner is present', async t => {
  const { page } = await open(t, { review: true });
  let reports = 0;
  await page.route('**/api/v1/call-sessions/**', r => {
    const req = r.request();
    if (req.url().endsWith('/report')) reports++;
    const session = { schema_version: 1, session_id: id, state: 'held_review', reason: 'open_review_questions', open_questions: 0, review_questions: [], transferred: true, filed: false };
    return r.fulfill({ json: req.url().endsWith('/report') ? { ...session, report: null, actions: [], deal_updates: [] } : session });
  });
  await page.clock.install();
  await page.reload();
  await page.locator('#phoneReview .phone-badge').waitFor();
  const show = visible => page.evaluate(v => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: v ? 'visible' : 'hidden' });
    Object.defineProperty(document, 'hidden', { configurable: true, value: !v });
    document.dispatchEvent(new Event('visibilitychange'));
  }, visible);
  const before = reports;
  await show(false);
  await page.clock.runFor(31 * 60 * 1000);
  await show(true);
  await page.waitForTimeout(300);
  assert.equal(reports, before, 'an idle return does not re-read the review');
  await page.mouse.click(5, 5);
  await assert.doesNotReject(async () => { for (let i = 0; i < 50 && reports === before; i++) await page.waitForTimeout(50); assert.ok(reports > before); });
});

test('review link shows open review questions and submits an answer', async t => {
  const { page } = await open(t, { review: true });
  let questions = [{ id: 'review-model-1', question: 'Confirm the closure?' }], submitted;
  await page.route('**/api/v1/call-sessions/**', r => {
    const req = r.request();
    if (req.url().endsWith('/answers')) {
      submitted = req.postDataJSON(); questions = [];
      return r.fulfill({ json: { ok: true, session_id: id, question_id: submitted.question_id, answer: submitted.answer } });
    }
    const session = { schema_version: 1, session_id: id, state: 'held_review', reason: 'open_review_questions', open_questions: questions.length, review_questions: questions, transferred: true, filed: false };
    return r.fulfill({ json: req.url().endsWith('/report') ? { ...session, report: null, actions: [], deal_updates: [] } : session });
  });
  await page.reload();
  await page.getByText('Confirm the closure?').waitFor();
  assert.equal(await page.locator('#phoneReview .phone-badge').innerText(), 'Held for review');
  await page.getByLabel('Answer').fill('confirm');
  await page.getByRole('button', { name: 'Submit answer' }).click();
  await page.getByText('Confirm the closure?').waitFor({ state: 'detached' });
  assert.equal(submitted.answer, 'confirm');
  assert.equal(submitted.question_id, 'review-model-1');
  assert.ok(submitted.idempotency_key);
});

for (const [code, message] of [
  ['question_already_resolved', 'This question has already been answered.'],
  ['question_not_found', 'This question is no longer available.'],
  ['not_found', 'This call is unavailable or belongs to another partner.'],
  ['invalid_question_answer', 'This answer is invalid. Check it and try again.'],
  ['key_reuse', 'This answer could not be accepted. Refresh the call and try again.'],
  ['unavailable', 'The answer could not be sent. Please retry.'],
]) test(`answer refusal ${code} keeps the question`, async t => {
  const { page } = await open(t, { review: true });
  const writes = [];
  await page.route('**/api/v1/call-sessions/**', r => {
    const req = r.request();
    if (req.url().endsWith('/answers')) { writes.push(req.postDataJSON()); return r.fulfill({ status: 409, json: { error: code } }); }
    const session = { schema_version: 1, session_id: id, state: 'held_review', transferred: true, filed: false, review_questions: [{ id: 'review-model-1', question: 'Confirm the closure?' }] };
    return r.fulfill({ json: req.url().endsWith('/report') ? { ...session, report: null, actions: [], deal_updates: [] } : session });
  });
  await page.reload();
  await page.getByLabel('Answer').fill('confirm');
  await page.getByRole('button', { name: 'Submit answer' }).click();
  await page.getByText(message, { exact: true }).waitFor();
  if (['invalid_question_answer', 'key_reuse'].includes(code)) await page.getByLabel('Answer').fill('corrected');
  await Promise.all([page.waitForResponse(response => response.url().endsWith('/answers')), page.getByRole('button', { name: 'Submit answer' }).click()]);
  assert.equal(writes.length, 2);
  if (['invalid_question_answer', 'key_reuse'].includes(code)) assert.notEqual(writes[0].idempotency_key, writes[1].idempotency_key);
  else assert.deepEqual(writes[0], writes[1]);
  assert.equal(await page.getByText('Confirm the closure?').count(), 1);
});

for (const [state, label] of [['needs_attention', 'Needs attention'], ['future_state', 'Status unavailable']]) test(`review labels ${state}`, async t => {
  const { page } = await open(t, { review: true });
  await page.route('**/api/v1/call-sessions/**', r => {
    const session = { schema_version: 1, session_id: id, state, transferred: true, filed: false };
    return r.fulfill({ json: r.request().url().endsWith('/report') ? { ...session, report: null, actions: [], deal_updates: [] } : session });
  });
  await page.reload();
  await page.getByText(label, { exact: true }).waitFor();
});

for (const width of [390, 1440]) for (const theme of ['light', 'dark']) test(`review questions at ${width} ${theme}`, async t => {
  const { page } = await open(t, { review: true, width, theme });
  await page.route('**/api/v1/call-sessions/**', r => {
    const session = { schema_version: 1, session_id: id, state: 'held_review', transferred: true, filed: false, review_questions: [{ id: 'review-model-1', question: 'Confirm the closure?' }, { id: 'q3', question: 'Which recipient?' }] };
    return r.fulfill({ json: r.request().url().endsWith('/report') ? { ...session, report: null, actions: [], deal_updates: [] } : session });
  });
  await page.reload();
  await page.getByText('Confirm the closure?').waitFor();
  await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
  await animationsSettled(page);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await mkdir('out/test-artifacts/WR572.S8.J45', { recursive: true });
  await page.screenshot({ path: `out/test-artifacts/WR572.S8.J45/${width}-${theme}.png`, fullPage: true });
});

test('older session reads without review questions leave the review unchanged', async t => {
  const { page } = await open(t, { review: true });
  await page.getByRole('button', { name: 'Refresh review' }).waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Questions to answer' }).count(), 0);
});

test('phone review shows the Studio hold and attention reasons', async t => {
  const { page } = await open(t, { review: true });
  let status = { state: 'held_review', reason: 'summary_repeats_transcript', open_questions: 2 };
  await page.route('**/api/v1/call-sessions**', r => r.fulfill({ json: { schema_version: 1, session_id: id, transferred: true, filed: false, ...status, report: null, actions: [], deal_updates: [] } }));
  const cases = [
    [{ state: 'held_review', reason: 'summary_repeats_transcript', open_questions: 2 }, 'Held for review', 'The summary repeated the transcript.'],
    [{ state: 'held_review', reason: 'transcript_unavailable', open_questions: 1 }, 'Held for review', 'The transcript is unavailable for review.'],
    [{ state: 'held_review', reason: 'open_review_questions', open_questions: 3 }, 'Held for review', '3 questions need your answer.'],
    [{ state: 'needs_attention', reason: 'transcript_unavailable', open_questions: 0 }, 'Needs attention', 'The transcript is unavailable.'],
    [{ state: 'needs_attention', reason: 'extraction_failed', open_questions: 0 }, 'Needs attention', 'The call could not be extracted.'],
    [{ state: 'needs_attention', reason: 'transient_ceiling', open_questions: 0 }, 'Needs attention', 'Processing was retried too long.'],
    [{ state: 'held_review', reason: 'budget', open_questions: 0 }, 'Held for review', "Held until tomorrow: today's processing budget is used."],
    [{ state: 'needs_attention', reason: 'unknown', open_questions: 0 }, 'Needs attention', 'This call needs attention before processing can continue.'],
    [{ state: 'transferred', reason: null, open_questions: 0 }, 'Processing', 'The call service is waiting for transfer or processing. Refresh to check again.'],
  ];
  for (const [payload, label, message] of cases) {
    status = payload;
    await page.reload();
    await page.getByText(label, { exact: true }).waitFor({ timeout: 3000 });
    await page.getByText(message, { exact: true }).waitFor({ timeout: 3000 });
  }
});

for (const width of [390, 1440]) for (const theme of ['light', 'dark']) test(`held call status at ${width} ${theme}`, async t => {
  const { page } = await open(t, { review: true, width, theme });
  await page.route('**/api/v1/call-sessions**', r => r.fulfill({ json: { schema_version: 1, session_id: id, state: 'held_review', reason: 'open_review_questions', open_questions: 3, transferred: true, filed: false, report: null, actions: [], deal_updates: [] } }));
  await page.reload();
  await page.getByText('3 questions need your answer.', { exact: true }).waitFor();
  await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
  await animationsSettled(page);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await mkdir('out/test-artifacts/WR572.S8.J43', { recursive: true });
  await page.screenshot({ path: `out/test-artifacts/WR572.S8.J43/held-${width}-${theme}.png`, fullPage: true });
});

test('queued call shows a hold on status refresh and does not resend audio', async t => {
  const { page, state } = await open(t);
  await page.getByLabel('Everyone was told').check();
  await page.getByLabel('Recording file').setInputFiles({ name: 'synthetic.wav', mimeType: 'audio/wav', buffer: wav() });
  await page.getByLabel('Recording started').fill('2026-10-30T10:00');
  await page.getByLabel('Consent announced').fill('2026-10-30T09:59');
  await page.getByRole('button', { name: 'Save recording' }).click();
  let status = 'pending';
  await page.route('**/api/v1/call-sessions**', r => {
    if (r.request().method() === 'PUT') { state.writes.push({ method: 'PUT' }); status = 'queued'; }
    return r.fulfill({ json: { schema_version: 1, session_id: id, state: status, reason: status === 'held_review' ? 'open_review_questions' : null, open_questions: 3, transferred: false, filed: false } });
  });
  await page.getByRole('button', { name: 'Transfer recording' }).click();
  await page.getByRole('button', { name: 'Check status' }).waitFor();
  status = 'held_review';
  await page.getByRole('button', { name: 'Check status' }).click();
  await page.locator('#phonePending').getByText('3 questions need your answer.', { exact: true }).waitFor();
  assert.equal(state.writes.filter(w => w.method === 'PUT').length, 1);
  assert.equal(await page.locator('audio').count(), 1);
  await page.reload();
  await page.locator('#phonePending').getByText('Held for review', { exact: true }).waitFor();
});

for (const width of [390, 1440]) test(`phone filed calls finish through the guide at ${width}`, async t => {
  const { page, state } = await open(t, { review: true, transferred: true, width });
  await page.getByText('Call summary and notes', { exact: true }).click();
  await page.getByText('Synthetic Clinic will review the revised proposal.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Undo', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Looks right', exact: true }).count(), 0);
  assert.equal(await page.getByRole('region', { name: 'Review this call' }).count(), 1);
  assert.equal(await page.getByRole('button', { name: 'Complete call review' }).isEnabled(), false);
  assert.equal(state.writes.length, 0);
  await page.getByRole('button', { name: 'Reviewed', exact: true }).click();
  await page.getByRole('button', { name: 'Complete call review' }).click();
  await page.getByText('Call review complete.', { exact: true }).waitFor();
  assert.deepEqual(state.writes.map(w => ({ name: w.name, session_id: w.args.session_id })), [{ name: 'review-call-outcome', session_id: id }]);
});
