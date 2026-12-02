import { mountLocalTicker } from './visibility-poll.mjs';
import { createPageBudget } from './read-budget.mjs';
import { homeListLimit } from './ui-limit.generated.js';
import { emailSubject, emailPlaceholderText } from './correspondence.js';
import { workCard } from './work-card.js';
import { validEmailDraftAddresses } from './email-draft.js';
import { PHASE_BY_SLUG } from './client.js';
import { uuidv4 } from './uuid.js';
import { readWithDeadline } from './current-read.mjs';
import { sourceTime, waitingDays } from './email-source-line.js';
import { privateSession } from './private-session.js';

const E = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const emailSource = source => `${String(source.sender || '').split('<', 1)[0].replace(/^[\"'\s]+|[\"'\s]+$/g, '') || 'Sender unavailable'} · ${sourceTime(source.occurred_at)} · ${waitingDays(source.occurred_at)}`;
const day = value => value ? new Date(`${value}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'No date';
const owner = value => ({ joe: 'Joe', dell: 'Dell' })[value] || 'Owner unavailable';
const phase = value => PHASE_BY_SLUG[value] || 'Phase unavailable';
const KINDS = {
  file_to_deal: { confirm: 'confirmEmailFiling', verb: 'confirm-email-filing', contract: 'email-filing.v1' },
  possible_new_deal: { confirm: 'confirmEmailFiling', verb: 'confirm-email-filing', contract: 'email-filing.v1' },
  next_step: { preview: 'previewEmailNextStep', confirm: 'confirmEmailNextStep', verb: 'confirm-email-next-step', contract: 'email-next-step.v1' },
  reply_draft: { verb: 'submit-email-draft' },
  phase_move: { preview: 'previewEmailDealProgress', confirm: 'confirmEmailDealProgress', verb: 'confirm-email-deal-progress', contract: 'email-deal-progress.v1' },
};

const SUBJECT_LABELS = new Map([['client','Client'],['lead','Lead'],['vendor','Vendor']]);
const subjectLabel = type => SUBJECT_LABELS.get(type);
const filing = row => ['file_to_deal', 'possible_new_deal'].includes(row.kind);
const change = (row, preview) => filing(row) ? (row.kind === 'possible_new_deal' ? row.proposed_matter || 'Possible new deal' : 'File email to this deal') : row.kind === 'reply_draft' ? `Reply draft · ${row.reply_draft.subject} · ${owner(row.reply_draft.owner)}` : !preview ? 'Proposal needs a fresh review'
  : row.kind === 'next_step' ? `${preview.text} · ${day(preview.next_date)} · ${owner(preview.owner)}`
    : `${phase(preview.from_phase)} → ${phase(preview.to_phase)}`;
const argsFor = (row, preview) => ({ deal: row.deal, activity_id: row.source.activity_id, evidence_quote: row.source.evidence_quote,
  ...(row.kind === 'next_step' ? { text: preview.text, next_date: preview.next_date, owner: preview.owner } : {}) });
const validDraft = row => row.preview === null && typeof row.reply_draft?.subject === 'string' && row.reply_draft.subject.trim()
  && row.reply_draft.subject.length <= 998 && typeof row.reply_draft.body === 'string' && row.reply_draft.body.length <= 20000
  && ['joe', 'dell'].includes(row.reply_draft.owner)
  && (row.confirm_verb === 'submit-email-draft' ? validEmailDraftAddresses(row.reply_draft.to) && validEmailDraftAddresses(row.reply_draft.cc)
    : row.confirm_verb === null && ['email_draft_source_missing', 'email_draft_copy_address_missing'].includes(row.preview_error)
      && !Object.hasOwn(row.reply_draft, 'to') && !Object.hasOwn(row.reply_draft, 'cc'));
const validPreview = (row, preview) => filing(row) ? preview?.contract === 'email-filing.v1' && preview.proposal_id === row.id && preview.kind === row.kind
  && preview.deal === row.deal && preview.activity_id === row.source.activity_id && preview.evidence_quote === row.source.evidence_quote
  && preview.requires_confirmation === true && /^sha256:[a-f0-9]{64}$/.test(preview.proposal_digest) && preview.sender && Array.isArray(preview.new_people)
  : preview?.contract === KINDS[row.kind]?.contract && preview.status === 'proposed'
  && preview.requires_confirmation === true && /^sha256:[a-f0-9]{64}$/.test(preview.proposal_digest)
  && preview.deal === row.deal && (row.deal !== null || (row.kind === 'next_step' && subjectLabel(row.subject_type)
    && preview.subject_type === row.subject_type && preview.subject_id === row.subject_id && preview.subject_name === row.subject_name
    && typeof row.subject_id === 'string' && row.subject_id && typeof row.subject_name === 'string' && row.subject_name.trim()))
  && preview.source?.activity_id === row.source.activity_id && preview.evidence_quote === row.source.evidence_quote
  && (row.kind === 'next_step' ? typeof preview.text === 'string' && preview.text.trim() && /^\d{4}-\d{2}-\d{2}$/.test(preview.next_date)
    && ['joe', 'dell'].includes(preview.owner) : Boolean(PHASE_BY_SLUG[preview.from_phase] && PHASE_BY_SLUG[preview.to_phase]));
const validProposal = (row, deal) => typeof row.id === 'string' && row.id && Number.isInteger(row.version) && row.version >= 1
  && (!deal || row.deal === deal) && (row.confirm_verb === KINDS[row.kind].verb || (row.kind === 'reply_draft' && row.confirm_verb === null))
  && (row.deal === null ? ['possible_new_deal','next_step','reply_draft'].includes(row.kind) : row.deal && row.deal_name)
  && typeof row.source?.activity_id === 'string' && row.source.activity_id && typeof row.source.evidence_quote === 'string'
  && (row.kind === 'reply_draft' ? validDraft(row) : row.preview === null || validPreview(row, row.preview));
// Seconds a submitted reply waits, undoable, before submit-email-draft is called.
const SEND_GRACE_SECONDS = 10;
const denied = error => [401, 403].includes(error.status) || error.code === 'session_changed';


export async function readEmailProposalPage(client, { deal, cursor = null, signal } = {}) {
  const result = await readWithDeadline(bounded => client.listEmailProposals({
    limit: 50, ...(deal ? { deal } : { include_non_deal: true }), ...(cursor ? { cursor } : {}),
  }, bounded), { signal, timeoutMs: 10_000 });
  if (result?.schema_version !== 'email-proposals.v1' || result.send !== false || !Array.isArray(result.proposals)
    || typeof result.more !== 'boolean' || (result.more
      ? typeof result.next_cursor !== 'string' || !result.next_cursor || result.next_cursor === cursor || result.next_cursor !== result.proposals.at(-1)?.id
      : result.next_cursor !== null)) throw Error('Invalid email proposals');
  return result;
}

export function mountEmailFollowups({ container, client, deal, linkedEmailId, onChange = () => {}, clock = container.ownerDocument.defaultView }) {
  const win = container.ownerDocument.defaultView;
  const session = privateSession();
  let storage = null;
  try { storage = win.localStorage; } catch { /* The editor still works without device storage. */ }
  const deviceDrafts = () => actionModule.createReplyDeviceDrafts(storage, client.selfActor || '');
  const persistDraft = (id, state) => {
    const saved = deviceDrafts().save(id, state);
    if (saved) state.deviceSnapshot = { baseVersion: state.baseVersion, subject: state.subject, body: state.body, to: [...state.to], cc: [...state.cc] };
    state.deviceMessage = saved ? 'Draft saved on this device. Nothing was sent.' : 'Draft is only in this page. Device storage is unavailable.';
  };
  let visibleCount = deal ? Infinity : homeListLimit(win);
  let rows = [], rejectedRows = false, loaded = false, loadState = 'loading', epoch = 0, disposed = false, cursor = null, retryCursor = null, pages = 1;
  const disclosures = new Map();
  const sourceIdentity = row => JSON.stringify([row.source.activity_id, row.source.sender, row.source.subject, row.source.evidence_quote, row.source.occurred_at]);
  const decisions = new Map();
  const actionViews = new Map();
  let actionModule, actionNotice = '';
  const graces = new Map();
  function render() {
    if (disposed) return;
    for (const article of container.querySelectorAll('[data-email-id]')) {
      const disclosure = disclosures.get(article.dataset.emailId);
      if (disclosure) disclosure.open = article.querySelector('details').open;
    }
    for (const row of rows) {
      const source = sourceIdentity(row);
      if (disclosures.get(row.id)?.source !== source) disclosures.set(row.id, { source, open: false });
    }
    const active = container.contains(container.ownerDocument.activeElement) ? container.ownerDocument.activeElement : null;
    const selection = active?.matches('textarea, input') ? [active.selectionStart, active.selectionEnd] : null;
    const focusSummary = active?.matches('summary');
    const focusTitle = active?.matches('.work-card-title');
    const focusField = active?.hasAttribute('data-email-subject') ? 'subject' : active?.hasAttribute('data-email-body') ? 'body' : active?.hasAttribute('data-email-deal-name') ? 'deal-name' : active?.hasAttribute('data-email-deal-client') ? 'deal-client' : 'reason';
    const focusId = active?.closest('[data-email-id]')?.dataset.emailId, focusAction = active?.dataset.emailAction;
    container.setAttribute('aria-busy', String(loadState === 'loading'));
    const button = (action, label, disabled = false) => `<button type="button" class="btn home-outline" data-email-action="${action}"${disabled ? ' disabled' : ''}>${label}</button>`;
    const notice = loadState === 'denied' ? '<p role="status">Sign in to review email follow-ups.</p>'
      : loadState === 'error' ? `<p role="status">Could not load email follow-ups.${loaded && rows.length ? ' Showing the last successful read.' : ''}</p>${button('retry', 'Retry email follow-ups')}`
        : loadState === 'loading' && !loaded ? '<div class="home-followup-skeleton" role="status">Loading email follow-ups…</div>' : '';
    const partial = rejectedRows && loadState === 'ready' ? `<p role="status">Some email follow-ups could not be shown. Refresh to try again.</p>${button('refresh-rows', 'Refresh email follow-ups')}` : '';
    const visibleRows = rows.filter((row, index) => index < visibleCount || row.id === linkedEmailId);
    const remainingRows = rows.length - visibleRows.length;
    const missingEmail = linkedEmailId && loadState === 'ready' && !rows.some(row => row.id === linkedEmailId)
      ? '<p role="status">This email is unavailable for review.</p>' : '';
    container.innerHTML = `<header class="home-panel-head"><h2>Email follow-ups</h2>${!deal && remainingRows ? `<span class="home-list-count">Showing ${visibleRows.length} of ${rows.length}${cursor ? "+" : ""}</span>` : ""}</header>${notice}${actionNotice ? `<p role="status">${E(actionNotice)}</p>` : ''}${partial}${missingEmail}${loaded && !missingEmail && !rejectedRows && !rows.length && loadState === 'ready' ? '<p class="home-empty">No email follow-ups.</p>' : ''}${visibleRows.map(row => {
      const state = decisions.get(row.id) || { status: 'pending' }, preview = state.preview || row.preview;
      let controls = '';
      if (state.status === 'editing') {
        controls = `<div class="email-review"><p>To: ${E(state.to.join(', '))}</p><p>CC: ${E(state.cc.join(', '))}</p><p>Save draft keeps your edits without sending. Submit authorizes sending this exact reply to these recipients.</p><label>Subject<input type="text" maxlength="998" data-email-subject value="${E(state.subject)}"></label><label>Message<textarea rows="8" maxlength="20000" data-email-body>${E(state.body)}</textarea></label>${state.updatedDraft ? `<details><summary>Updated saved draft</summary><p>${E(state.updatedDraft.subject)}</p><p>${E(state.updatedDraft.body)}</p></details>` : ''}<p role="status" data-device-draft-status>${E(state.deviceMessage || '')}</p>${button('discard-device-draft', 'Discard device draft')}${button('undo-edit', 'Undo edit', !state.undo)}${state.conflict ? button('review-updated', state.method === 'editEmailDraft' ? 'Reload draft' : 'Review updated draft', loadState !== 'ready') : `${button('save-draft', 'Save draft', loadState !== 'ready')}${button('submit-draft', 'Submit', loadState !== 'ready' || row.confirm_verb !== 'submit-email-draft')}`}${button('cancel', 'Cancel')}</div>`;
      } else if (state.status === 'grace') {
        controls = `<p class="email-grace">Sending in ${state.remaining}s · ${button('undo-send', 'Undo')}</p>`;
      } else if (state.status === 'reviewing') {
        const replaces = row.kind === 'phase_move' ? `Moves from ${phase(preview.from_phase)} to ${phase(preview.to_phase)}.`
          : preview.owner === 'dell' ? `Replaces Dell's open actions: ${(preview.current_owner_actions || []).map(item => `${item.description} · ${day(item.due_date)}`).join('; ') || 'None'}.`
            : `Replaces ${preview.current_next_step || 'no current next step'} · ${day(preview.current_next_date)}.`;
        controls = `<div class="email-review"><p>${E(replaces)}</p><p>Joe confirms this change to the ${row.deal ? 'deal' : E(row.subject_type)}.</p>${button('confirm', 'Confirm change', loadState !== 'ready')}${button('cancel', 'Cancel')}</div>`;
      }      else if (state.status === 'submitting') controls = button('confirm', 'Saving…', true);
      else if (state.status === 'previewing') controls = button('preview', 'Checking preview…', true);
      else if (state.status === 'unknown') controls = button('replay', 'Check outcome');
      else if (state.status !== 'done') controls = `${row.kind === 'reply_draft' && row.confirm_verb === 'submit-email-draft' && row.reply_draft.owner === client.selfActor ? button('edit-draft', 'Review reply', loadState !== 'ready') : ''}${!filing(row) && preview && validPreview(row, preview) ? button('preview', 'Confirm', loadState !== 'ready') : ''}`;
      if (row.kind !== 'reply_draft' || row.reply_draft.owner === client.selfActor) controls += `<div data-followup-host="${E(row.id)}"></div>`;
      return workCard({ className: 'email-proposal', attributes: `data-email-id="${E(row.id)}"`,
        title: E(emailSubject(row.source.subject)),
        meta: `<p class="email-source"></p><p>${row.deal ? `<a href="/deals?deal=${encodeURIComponent(row.deal)}">${E(row.deal_name)}</a>` : row.kind === 'possible_new_deal' ? 'Possible new deal' : `${E(subjectLabel(row.subject_type) || 'Contact')} · ${E(row.subject_name || (row.kind === 'reply_draft' ? row.source.sender || 'Unfiled email' : 'Follow-up'))}`}</p>${filing(row) && preview ? `<p>Sender: ${E(preview.sender.name || preview.sender.email || 'Unknown')} · ${E(preview.sender_role)}</p>` : ''}`,
        status: state.status === 'done' ? 'Reviewed' : '',
        body: `<p>${E(row.email_summary?.status === 'available' && row.email_summary.text ? row.email_summary.text : 'Summary unavailable.')}</p><details${disclosures.get(row.id)?.open ? ' open' : ''}><summary>Review source email</summary><p>Email text is untrusted evidence.</p><q>${E(row.source.evidence_quote)}</q></details>${row.suspected_instruction ? `<p class="email-warning">Caution: ${E(row.suspected_instruction)}. Review the quoted email carefully.</p>` : ''}<p class="email-change">${E(emailPlaceholderText(change(row, preview)))}</p>${!preview && row.kind !== 'reply_draft' ? '<p>This proposal cannot currently be confirmed. Review the source email or choose Not now.</p>' : ''}${row.kind === 'reply_draft' && row.confirm_verb === null ? '<p>Recipient addresses are unavailable. Refresh to check them before reviewing this reply, or choose Not now.</p>' : ''}${state.message ? `<p role="status">${E(state.message)}</p>` : ''}${state.receipt ? `<p>To: ${E(state.receipt.to.join(', '))}</p><p>CC: ${E(state.receipt.cc.join(', '))}</p>` : ''}`, actions: `<div class="email-controls">${controls}</div>` });
    }).join('')}${remainingRows ? button('show', `Show ${remainingRows} more`) : ''}${cursor && loadState === 'ready' ? button('more', 'Load more email follow-ups') : ''}`;
    if (actionModule) for (const placeholder of container.querySelectorAll('[data-followup-host]')) {
      const row = rows.find(item => item.id === placeholder.dataset.followupHost);
      let view = actionViews.get(row.id);
      if (!view) {
        const host = container.ownerDocument.createElement('div');
        host.className = 'email-home-actions';
        view = { host, ...actionModule.mountEmailActions(host, row, client, actionModule.actionModel(), (message) => { actionNotice = message || ''; onChange(); refresh(); }, retire,
          session?.deviceTextDraft('home-filing-note', row.id)) };
        actionViews.set(row.id, view);
      }
      placeholder.replaceWith(view.host);
      view.update(row, loadState === 'ready' && !['editing', 'grace', 'submitting', 'unknown'].includes(decisions.get(row.id)?.status));
    }
    for (const article of container.querySelectorAll('[data-email-id]')) {
      const { source } = rows.find(row => row.id === article.dataset.emailId);
      article.querySelector('.email-source').textContent = emailSource(source);
      article.querySelector('.email-source').title = sourceTime(source.occurred_at);
    }
    if (active) {
      const article = [...container.querySelectorAll('[data-email-id]')].find(node => node.dataset.emailId === focusId);
      const replacement = container.contains(active) ? active : (focusTitle && article?.querySelector('.work-card-title')) || (focusSummary && article?.querySelector('summary')) || (selection && article?.querySelector(`[data-email-${focusField}]`)) || [...(article || container).querySelectorAll('[data-email-action]')].find(node => node.dataset.emailAction === focusAction && !node.disabled)
        || article?.querySelector('button:not(:disabled), a') || container.querySelector('button:not(:disabled), h2');
      if (focusTitle && replacement?.matches('.work-card-title')) replacement.tabIndex = -1;
      replacement?.focus();
      if (selection && replacement?.matches('textarea, input')) replacement.setSelectionRange(...selection);
    }
  }
  // A grace is one Submit's cancellation token. It outlives the countdown until submit-email-draft actually starts,
  // so leaving the page while the command loads still cancels it. Ending it cancels; restore puts the edited draft back on its card.
  function stopGrace(id, restore) {
    const grace = graces.get(id);
    if (!grace) return;
    clock.clearInterval(grace.timer); grace.cancelled = true; graces.delete(id);
    if (restore) decisions.set(id, grace.draft);
  }
  function startGrace(row, draft, request) {
    decisions.set(row.id, { status: 'grace', remaining: SEND_GRACE_SECONDS, draft });
    const grace = { draft, cancelled: false };
    // eslint-disable-next-line no-restricted-syntax -- Send grace countdown stops after SEND_GRACE_SECONDS ticks or on stopGrace; each tick only re-renders local state and performs no reads.
    grace.timer = clock.setInterval(() => {
      const state = decisions.get(row.id);
      if (graces.get(row.id) !== grace || state?.status !== 'grace') return;
      if (--state.remaining > 0) { render(); return; }
      clock.clearInterval(grace.timer);
      submit(row, { method: 'submitEmailDraft', request, deviceSnapshot: draft.deviceSnapshot }, grace);
    }, 1000);
    graces.set(row.id, grace);
    render();
  }
  const leave = () => { if (!graces.size) return; for (const id of [...graces.keys()]) stopGrace(id, true); render(); };
  function retire() {
    for (const id of [...graces.keys()]) stopGrace(id, false);
    minute.dispose(); actionNotice = ''; epoch++; disclosures.clear(); rows = []; cursor = null; retryCursor = null; pages = 1; rejectedRows = false; decisions.clear(); for (const view of actionViews.values()) view.dispose(); actionViews.clear(); loaded = false; loadState = 'denied'; render();
  }
  function focusLinkedEmail() {
    if (!linkedEmailId || loadState !== 'ready') return;
    const article = [...container.querySelectorAll('[data-email-id]')].find(node => node.dataset.emailId === linkedEmailId);
    const title = article?.querySelector('.work-card-title');
    if (!title) return;
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
    title.scrollIntoView({ block: 'center', behavior: 'instant' });
  }
  async function refresh(pageCursor = null) {
    if (disposed || loadState === 'denied') return;
    const ticket = ++epoch;
    retryCursor = pageCursor;
    loadState = 'loading'; render();
    try {
      if (!actionModule) actionModule = await import('./ui-email-actions.generated.js');
      if (disposed || ticket !== epoch) return;
      let next = pageCursor ? [...rows] : [], nextRejected = pageCursor ? rejectedRows : false, currentCursor = pageCursor;
      const pageCount = pageCursor ? 1 : pages;
      let findingEmail = !pageCursor && !loaded && Boolean(linkedEmailId), pagesRead = 0;
      const takePage = createPageBudget({ document: container.ownerDocument });
      // eslint-disable-next-line no-restricted-syntax -- Stop after at most 100 pages even when the linked email is missing.
      while (pagesRead < pageCount || findingEmail) {
        takePage();
        const result = await readEmailProposalPage(client, { deal, cursor: currentCursor });
        if (disposed || ticket !== epoch) return;
        pagesRead++;
        const known = result.proposals.filter(row => Object.hasOwn(KINDS, row?.kind));
        const valid = known.filter(row => validProposal(row, deal));
        nextRejected ||= valid.length !== known.length;
        next.push(...valid.filter(item => !next.some(row => row.id === item.id)));
        if (findingEmail && valid.some(row => row.id === linkedEmailId)) findingEmail = false;
        currentCursor = result.next_cursor;
        if (!currentCursor) break;
      }
      if (!pageCursor) pages = pagesRead;
      cursor = currentCursor;
      const accepted = new Set(next.map(row => row.id));
      for (const id of disclosures.keys()) if (!accepted.has(id)) disclosures.delete(id);
      for (const row of rows) if (!next.some(item => item.id === row.id) && ['grace', 'submitting', 'unknown'].includes(decisions.get(row.id)?.status)) next.push(row);
      for (const row of rows) if (!next.some(item => item.id === row.id) && actionViews.get(row.id)?.pending()) next.push(row);
      for (const [id, view] of actionViews) if (view.done() && !next.some(row => row.id === id)) { view.dispose(); actionViews.delete(id); }
      rows = next; rejectedRows = nextRejected; loaded = true; loadState = 'ready';
    } catch (error) {
      if (disposed || ticket !== epoch) return;
      if (denied(error)) return retire();
      loadState = 'error';
    }
    render();
  }
  async function submit(row, state, grace) {
    decisions.set(row.id, { ...state, status: 'submitting' }); render();
    try {
      const { submitEmailProposal } = await import('./email-proposal-command.js');
      if (disposed || loadState === 'denied' || grace?.cancelled) return;
      if (grace) graces.delete(row.id);
      const decision = await submitEmailProposal(client, state);
      if (disposed || loadState === 'denied') return;
      const current = rows.find(item => item.id === row.id);
      if ((decision.saved || decision.status === 'done') && state.deviceSnapshot) deviceDrafts().remove(row.id, state.deviceSnapshot);
      if (decision.saved && current && current.version <= decision.baseVersion) {
        current.version = decision.baseVersion;
        current.reply_draft = { ...current.reply_draft, subject: decision.subject, body: decision.body };
      }
      decisions.set(row.id, { ...decision, ...(!decision.saved && decision.status !== 'done' ? { deviceSnapshot: state.deviceSnapshot } : {}) });
      if (decision.status === 'done') onChange();
    } catch (error) {
      if (disposed || loadState === 'denied' || grace?.cancelled) return;
      if (denied(error)) return retire();
      decisions.set(row.id, { ...state, request: error.pendingRequest || state.request, status: 'unknown', message: 'Outcome unknown. Check outcome to recover the original request.' });
    }
    render();
  }
  async function click(event) {
    const button = event.target?.closest('[data-email-action]');
    if (!button || button.disabled || !container.contains(button) || disposed || loadState === 'denied') return;
    const action = button.dataset.emailAction;
    if (action === 'show') { visibleCount = rows.length; render(); return; }
    if (action === 'retry') return refresh(retryCursor);
    if (action === 'refresh-rows') return refresh();
    if (action === 'more' && cursor) { pages++; return refresh(cursor); }
    const row = rows.find(item => item.id === button.closest('[data-email-id]')?.dataset.emailId);
    if (!row || actionViews.get(row.id)?.locked()) return;
    const state = decisions.get(row.id) || { status: 'pending' };
    if (action === 'undo-send' && state.status === 'grace') {
      stopGrace(row.id, true); render();
      [...container.querySelectorAll('[data-email-id]')].find(node => node.dataset.emailId === row.id)?.querySelector('[data-email-action="submit-draft"]')?.focus();
      return;
    }
    if (['grace', 'previewing', 'submitting', 'done'].includes(state.status)) return;
    if (action === 'replay' && state.status === 'unknown') return submit(row, state);
    if (state.status === 'unknown') return;
    if (action === 'cancel') { decisions.delete(row.id); render(); return; }
    if (loadState !== 'ready') return;
    if (action === 'edit-draft' && row.kind === 'reply_draft' && row.confirm_verb === 'submit-email-draft' && row.reply_draft.owner === client.selfActor) {
      const restored = deviceDrafts().restore(row);
      decisions.set(row.id, { status: 'editing', baseVersion: row.version, subject: row.reply_draft.subject, body: row.reply_draft.body, to: [...row.reply_draft.to], cc: [...row.reply_draft.cc], ...restored,
        ...(restored ? { deviceSnapshot: restored, method: 'editEmailDraft', deviceMessage: restored.conflict ? 'Device draft restored. The saved reply changed. Reload draft to review it before saving or submitting.' : 'Device draft restored. Nothing was sent.' } : {}) }); render();
      [...container.querySelectorAll('[data-email-id]')].find(node => node.dataset.emailId === row.id)?.querySelector('input')?.focus();
    }
    if (action === 'discard-device-draft' && state.status === 'editing') {
      deviceDrafts().remove(row.id);
      decisions.set(row.id, { status: 'editing', baseVersion: row.version, subject: row.reply_draft.subject, body: row.reply_draft.body, to: [...row.reply_draft.to], cc: [...row.reply_draft.cc], deviceMessage: 'Device draft discarded. Showing the saved draft.' }); render(); return;
    }
    if (action === 'review-updated' && state.status === 'editing' && state.conflict) {
      await refresh();
      if (disposed || loadState !== 'ready' || decisions.get(row.id) !== state) return;
      const current = rows.find(item => item.id === row.id && item.kind === 'reply_draft');
      if (current && current.confirm_verb === 'submit-email-draft' && current.reply_draft.owner === client.selfActor) decisions.set(row.id, { ...state, baseVersion: current.version, to: [...current.reply_draft.to], cc: [...current.reply_draft.cc], conflict: false, message: '', updatedDraft: current.reply_draft });
      render(); return;
    }
    if (['save-draft', 'submit-draft'].includes(action) && state.status === 'editing' && !state.conflict && row.confirm_verb === 'submit-email-draft' && row.reply_draft.owner === client.selfActor) {
      if (!state.subject.trim() || /[\r\n]/.test(state.subject) || state.subject.length > 998 || !state.body.trim() || state.body.length > 20000) {
        decisions.set(row.id, { ...state, message: 'Enter a subject without line breaks and a message before saving or submitting.' }); render(); return;
      }
      if (action === 'save-draft') return submit(row, { ...state, saved: false, method: 'editEmailDraft', request: {
        proposal_id: row.id, base_version: state.baseVersion, subject: state.subject, body: state.body, idempotency_key: uuidv4() } });
      return startGrace(row, { ...state, message: '' }, { proposal_id: row.id, base_version: state.baseVersion, subject: state.subject, body: state.body, to: [...state.to], cc: [...state.cc], idempotency_key: uuidv4() });
    }
    if (action === 'undo-edit' && state.status === 'editing' && state.undo) {
      const restored = { ...state, ...state.undo, undo: null, editField: null };
      persistDraft(row.id, restored);
      decisions.set(row.id, restored); render(); return;
    }
    if (action === 'preview' && validPreview(row, row.preview)) {
      decisions.set(row.id, { status: 'previewing' }); render();
      try {
        const preview = await readWithDeadline(() => client[KINDS[row.kind].preview](argsFor(row, row.preview)), { timeoutMs: 10_000 });
        if (disposed || loadState === 'denied') return;
        if (!validPreview(row, preview)) throw Error('Invalid preview');
        decisions.set(row.id, { status: 'reviewing', preview });
      } catch (error) {
        if (disposed || loadState === 'denied') return;
        if (denied(error)) return retire();
        decisions.set(row.id, { status: 'refused', message: 'Could not preview this change. Refresh and review it again.' });
      }
      render();
    }
    if (action === 'confirm' && state.status === 'reviewing') return submit(row, { method: KINDS[row.kind].confirm,
      request: { ...argsFor(row, state.preview), proposal_digest: state.preview.proposal_digest, idempotency_key: uuidv4() } });
  }
  const input = event => {
    if (!event.target.matches('[data-email-reason], [data-email-subject], [data-email-body], [data-email-deal-name], [data-email-deal-client]')) return;
    const state = decisions.get(event.target.closest('[data-email-id]').dataset.emailId);
    if (state?.status === 'editing') {
      const field = event.target.hasAttribute('data-email-subject') ? 'subject' : 'body';
      // One edit lasts while the partner keeps typing in one field; Undo edit returns to the draft before it.
      if (state.editField !== field) {
        state.undo = { subject: state.subject, body: state.body }; state.editField = field;
        const undo = event.target.closest('[data-email-id]').querySelector('[data-email-action="undo-edit"]');
        if (undo) undo.disabled = false;
      }
      state[field] = event.target.value;
      persistDraft(event.target.closest('[data-email-id]').dataset.emailId, state);
      const notice = event.target.closest('[data-email-id]').querySelector('[data-device-draft-status]');
      if (notice) notice.textContent = state.deviceMessage;
      if (state.saved) { state.saved = false; state.message = ''; event.target.closest('article').querySelector('[role="status"]:not([data-device-draft-status])')?.remove(); }
    }
  };
  const blur = event => {
    if (!event.target.matches?.('[data-email-subject], [data-email-body]')) return;
    const state = decisions.get(event.target.closest('[data-email-id]')?.dataset.emailId);
    if (state?.status === 'editing') state.editField = null;
  };
  container.addEventListener('focusout', blur);
  container.addEventListener('input', input);
  container.addEventListener('click', click);
  const minute = mountLocalTicker({ document: container.ownerDocument, window: win, intervalMs: 60_000, tick: () => {
    for (const article of container.querySelectorAll('[data-email-id]')) {
      const row = rows.find(row => row.id === article.dataset.emailId);
      if (row) {
        article.querySelector('.email-source').textContent = emailSource(row.source);
        article.querySelector('.email-source').title = sourceTime(row.source.occurred_at);
      }
    }
  } });
  win?.addEventListener('doctorcre-session-invalidated', retire);
  // A pending send never outlives the page, even one restored from the back-forward cache.
  win?.addEventListener('pagehide', leave);
  return { refresh, click, focusLinkedEmail, update: render, dispose() { retire(); disposed = true; container.removeEventListener('click', click); container.removeEventListener('input', input); container.removeEventListener('focusout', blur); win?.removeEventListener('doctorcre-session-invalidated', retire); win?.removeEventListener('pagehide', leave); } };
}
