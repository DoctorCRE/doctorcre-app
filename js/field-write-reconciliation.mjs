/**
 * One board cell, one intended change, one idempotency key.
 *
 * The record layer's contract is explicit about what a key means: "generate a
 * UUID per intended action; retries reuse the SAME key (the pinned CARR
 * interface contract in `contracts/carr-interface.v1`).
 * A second call under the same key returns the STORED answer instead of writing
 * again, and a call whose arguments differ under a key that was already spent is
 * refused as `key_reuse`. Undo already honours that (change-receipts.mjs); the
 * board's cells did not, and minted a fresh key on every attempt.
 *
 * What that cost, exactly: a flag click commits event e1 and the answer is lost
 * on the way back. Nothing on the page moved, so the person clicks again before
 * the feed has delivered e1. The second click computes the same value from the
 * same still-stale base — but under a NEW key it is a new operation, so the
 * server sees an intervening event, records a durable conflict row, and the
 * board opens "Two edits crossed" with both sides attributed to the same person.
 * Under the ORIGINAL key the retry never reaches that handler: it replays.
 *
 * Since V5-UX-S03 that bookkeeping is not this module's own: it is the shared
 * kernel in command-feedback.mjs, which every command surface uses, keyed by an
 * `operationKey`. A cell's key is `deal|field`, and this file is the Deal Room's
 * dialect of the kernel — the cell vocabulary, the cell's supersession test, and
 * the cell's sentences. The behaviour it describes below is unchanged, because
 * it is the kernel's behaviour:
 *
 *   - the request is built ONCE — deal, field, value, base_event_id, key — and
 *     every later attempt sends that same object. A base the changes feed has
 *     moved on since does not rewrite it: the request is a statement about what
 *     was on screen when the person acted, and replay depends on it byte for byte.
 *   - while a request is open, a second one for that cell is not sent at all.
 *     That is the double-click guard, and it is a guard against duplicate SENDS,
 *     not a guess about the outcome.
 *   - an unresolved operation is not silently replaced. A different intent for
 *     the same cell is refused with an explanation while the first one is still
 *     unknown, because minting a second key over the top of it is the defect,
 *     not the fix. Retrying the first one — same key — is offered instead.
 *   - only the server's own answer settles anything. There is no timer, no blind
 *     re-send, no optimistic value, and no second copy of the board: the entry is
 *     bookkeeping about one request, exactly as `state.undo` and `state.fieldBase`
 *     already are.
 *   - an accepted answer is reported as SUPERSEDED when this cell's base moved
 *     while the request was out AND the event that moved it is not this
 *     operation's own. A replay is truthful about an older operation, and a
 *     truthful old answer is still an old answer: if something else landed on
 *     that cell since, the caller is told to leave the newer state alone and
 *     re-read rather than paint the request's value over it. The answer names
 *     the event it committed, so this board's own write arriving on the feed is
 *     recognised as itself instead of being reported as a partner's change.
 *
 * What it deliberately does NOT do: infer that a write landed because the feed
 * later showed a matching value. A partner can set the same value; equality is
 * not evidence of authorship. An unresolved operation stays unresolved until the
 * server answers a re-send of it.
 */

import {
  pendingCommand, performCommand, settleCommand, stableText,
} from './command-feedback.mjs';

// Sentence tails. The caller supplies the subject — "Attention flag on
// Riverbank Dental", or the default "This change" — so one wording serves a
// toast that must name the cell and a dialog that already has. These stay here
// rather than in the kernel: they name the Deal Room's own controls, and a
// sentence that sends a person to a bar that is not on their page is worse than
// no sentence at all.
const OUTCOME_SENTENCE = Object.freeze({
  // An accepted answer that is no longer the newest word on its cell. It is not
  // a failure and it is not a conflict: the operation landed, and something the
  // board has since seen came after it. Saying which value is on screen is the
  // whole content of it.
  superseded: 'was recorded. The board has since seen a newer change to this cell, so it is showing the current value rather than applying this one.',
  // Three different things, said as three different sentences. Nothing came
  // back at all; something came back and it was the server failing; the server
  // decided, at the door, that this session may not make this change.
  // These two name WHERE the control is. A sentence that tells a person to retry
  // something has to point at something they can see: the row's own Retry button
  // is hidden by a filter, a search or a workspace switch, so the one place that
  // is always on screen — the Unconfirmed changes bar — is what they are sent to.
  no_answer: 'could not be confirmed — nothing came back from the server. It may already be saved: send it again from the Unconfirmed changes bar at the top of the page, or open the deal to check, before changing this cell again.',
  server_error: 'could not be confirmed — the server reported an error instead of confirming it. It may already be saved: send it again from the Unconfirmed changes bar at the top of the page, or open the deal to check, before changing this cell again.',
  unauthorized: 'was not saved — this session is not signed in, or is not allowed to change it. Sign in again, re-open the deal, and make the change from what it holds now.',
  key_reuse: 'was already sent under the same safety key for a different request, so the server refused it. Open the deal and check what it holds now.',
  unresolved: 'has an earlier change that was never confirmed. Send that one again from the Unconfirmed changes bar at the top of the page, or open the deal to check, before making a different change here.',
  in_flight: 'is still being sent. Wait for the server to answer before changing it again.',
});

const SLUG = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

function humanize(code) {
  if (code === null || code === undefined) return '';
  const value = String(code);
  if (!SLUG.test(value)) return value;
  return value.replace(/_/g, ' ');
}

/**
 * Is this the SAME intended change? Cells hold booleans, strings, nulls and the
 * operating-state object, and a re-render hands back a structurally equal object
 * rather than the identical one, so identity would call every retry a new intent.
 *
 * A cell's intent is its VALUE alone. The base this attempt was computed from is
 * part of the request, not part of the intent: the feed moves between a lost
 * answer and the retry of it, and a retry that carried today's base would be a
 * different operation under a key that is already spent.
 */
export function sameFieldValue(a, b) {
  return stableText(a) === stableText(b);
}

/** The one cell an operation belongs to. app.js uses this for `state.fieldBase` too. */
export function cellKey(deal, field) {
  return `${deal}|${field}`;
}


/**
 * The arguments this attempt is an attempt AT. When an unresolved operation for
 * this cell holds the same value, its own retained arguments are handed back
 * verbatim, so the kernel sees one intent and re-sends the original request.
 *
 * `extra` is therefore applied ONLY to a brand-new request. A replay is the
 * original arguments or it is not a replay.
 */
function intentArgs(current, { deal, field, value, base, extra }) {
  if (current && sameFieldValue(current.request.value, value)) return { ...current.request };
  return { deal, field, value, base_event_id: base ?? null, ...(extra || {}) };
}


/**
 * Record what the server actually said. An unknown answer KEEPS the entry — that
 * is the whole point of it — and every settled answer, including a conflict and
 * including a refusal, drops it so the next intent starts clean.
 */
function settleFieldWrite(state, cell, outcome) {
  const next = settleCommand(state, cell, outcome);
  const entry = next[cell];
  // The kernel's own sentence is the general one; a cell's row says where its
  // control is, so the retained entry carries the Deal Room's wording.
  if (!entry || entry === (state || {})[cell]) return next;
  return { ...next, [cell]: { ...entry, cell, message: fieldWriteMessage(outcome) } };
}


/**
 * Has the cell moved on since this request was built — and if it has, was it
 * moved by someone else?
 *
 * Two pieces of evidence, and the second one only exists because the answer now
 * carries it:
 *
 *   baseNow      the newest event the caller knows for this cell. When it is not
 *                the base this request was built on, SOMETHING landed on that
 *                cell while the request was out.
 *   committedId  the event this very operation committed, named by the answer
 *                (`applyDealRoomField` reads its own row back). When the cell's
 *                newest event IS that event, the thing that moved the base was
 *                this operation's own write arriving on the feed — which is not
 *                a newer change to reconcile with, it is this change.
 *
 * Getting that second test wrong is a false sentence on the very path this
 * module exists for: a lost answer, retried, replays, the feed has meanwhile
 * delivered our own event, and the person would be told "the board has since
 * seen a newer change to this cell" about their own edit — while the value on
 * screen is exactly theirs, and the local apply is withheld for no reason.
 *
 * What it still does NOT claim: whose event a DIFFERENT newer id belongs to, or
 * what the cell now holds. An unrecognised newer event is treated as a partner's
 * and reconciled through an authoritative read, which is the safe reading of an
 * id we cannot account for — including when the answer names no event at all,
 * where this falls back to comparing the two bases exactly as it did before.
 */
export function answerSupersededByFeed(request, baseNow, committedId = null) {
  if (!request) return false;
  const now = baseNow ?? null;
  if (committedId && committedId === now) return false;
  return now !== (request.base_event_id ?? null);
}

/**
 * Tracks observed board phases per deal so a delayed phase-save reply cannot
 * overwrite a newer board refresh when the backend supplies no legacy event base.
 */
export function createPhaseObserver() {
  let loaded = false;
  const observed = new Map();
  const started = new Map();

  function observeDeal(dealId, phase) {
    const next = phase ?? null;
    const prev = observed.get(dealId);
    if (!prev) {
      observed.set(dealId, { phase: next, version: loaded ? 1 : 0 });
      return;
    }
    if (prev.phase !== next) {
      observed.set(dealId, { phase: next, version: prev.version + 1 });
    }
  }

  return {
    observeBoard(deals) {
      const present = new Set();
      for (const deal of deals || []) {
        if (!deal?.id) continue;
        present.add(deal.id);
        observeDeal(deal.id, deal.phase);
      }
      if (loaded) {
        for (const [dealId, prev] of observed) {
          if (!present.has(dealId) && prev.phase !== null) {
            observed.set(dealId, { phase: null, version: prev.version + 1 });
          }
        }
      }
      loaded = true;
    },

    noteLocalPhase(dealId, phase) {
      if (dealId) observeDeal(dealId, phase);
    },

    begin(request, fallbackPhase = null) {
      if (!request || request.field !== 'phase' || !request.idempotency_key) return;
      // Retries keep the phase observation from the original attempt.
      if (started.has(request.idempotency_key)) return;
      const current = observed.get(request.deal);
      started.set(request.idempotency_key, loaded
        ? { loaded: true, phase: current?.phase ?? null, version: current?.version ?? 0 }
        : { loaded: false, phase: fallbackPhase ?? null, version: 0 });
    },

    isSuperseded(request) {
      if (!loaded || !request || request.field !== 'phase') return false;
      const start = request.idempotency_key ? started.get(request.idempotency_key) : null;
      if (!start) return false;
      const now = observed.get(request.deal) ?? { phase: null, version: 0 };
      if (!start.loaded) {
        return now.phase !== request.value && (start.phase === null || now.phase !== start.phase);
      }
      if (now.version === start.version) return false;
      return !(now.version === start.version + 1 && now.phase === request.value);
    },

    settle(request, status) {
      if (status !== 'unknown' && request?.idempotency_key) {
        started.delete(request.idempotency_key);
      }
    },
  };
}

/**
 * Which of two observations of one cell's base is the newer one — the base its
 * NEXT write will send.
 *
 * A cell's base now has two sources: the changes feed, and the answer to a write
 * this board made, which names the event it committed. One rule keeps them
 * straight, and it is the record layer's own ordering — `(recorded_at, id)`, the
 * pair `latestFieldConflict` and `revert-deal-field` sort by — so the base only
 * ever moves FORWARD:
 *
 *   - a page of catch-up history for a cell whose newer event is already known
 *     cannot drag the base backwards;
 *   - a replayed answer, which is the truthful recorded result of an OLDER
 *     operation, cannot reset the base over a partner's newer event.
 *
 * `recorded_at` is compared as an instant, not as text: the feed serializes it
 * one way (`to_jsonb(recorded_at)#>>'{}'`) and a fake or a fixture may render it
 * another, and two spellings of the same moment must not order differently. When
 * either side has no readable time the candidate wins, which is the behaviour the
 * board had when the feed was its only source — never a silent refusal of news.
 */
export function nextCellBase(current, candidate) {
  if (!candidate?.id) return current || null;
  if (!current?.id) return candidate;
  if (candidate.id === current.id) return current;
  const next = instantOf(candidate.recorded_at);
  const held = instantOf(current.recorded_at);
  if (!Number.isFinite(next) || !Number.isFinite(held)) return candidate;
  if (next !== held) return next > held ? candidate : current;
  // The same millisecond. Postgres keeps microseconds, and in production both
  // sides are rendered by the same expression, so their text still separates
  // them; same-length is the cheapest honest test that they are comparable.
  const a = String(candidate.recorded_at ?? '');
  const b = String(current.recorded_at ?? '');
  if (a !== b && a.length === b.length) return a > b ? candidate : current;
  // Last tie-break, and the record layer's own: `(recorded_at, id)`.
  return candidate.id > current.id ? candidate : current;
}

/**
 * One recorded_at as an instant. Postgres renders more fractional digits than
 * the ECMAScript date-time grammar names and a parser is entitled to refuse
 * them, so an unreadable value is retried at millisecond precision before it is
 * given up on. Nothing here decides ordering by itself.
 */
function instantOf(value) {
  if (typeof value !== 'string' || !value) return NaN;
  const direct = Date.parse(value);
  if (Number.isFinite(direct)) return direct;
  return Date.parse(value.replace(/(\.\d{3})\d+/, '$1'));
}

/**
 * The sentence a person sees. The server's own hint comes FIRST and verbatim for
 * a decline — it is the only text that knows why this particular request was
 * declined — and the table above is the fallback for codes that travel bare. An
 * accepted answer says nothing at all unless the cell moved under it.
 */
export function fieldWriteMessage(outcome, subject = 'This change') {
  if (!outcome) return null;
  if (outcome.status === 'ok') {
    return outcome.superseded === true ? `${subject} ${OUTCOME_SENTENCE.superseded}` : null;
  }
  // A conflict that asks the partner to choose a value uses the board dialog.
  if (outcome.status === 'conflict') return outcome.code === 'version_conflict' ? 'This deal changed. Reload the deal before saving.' : null;
  if (outcome.reason === 'declined') {
    return `${subject} was refused by the server: ${outcome.hint || `${humanize(outcome.code) || 'no reason given'}.`}`;
  }
  const tail = OUTCOME_SENTENCE[outcome.reason] || OUTCOME_SENTENCE.no_answer;
  // The status, when there is one, and never the body: a person reporting this
  // can name what came back, and a server stack is not something to show them.
  const status = outcome.http_status ? ` (HTTP ${outcome.http_status})` : '';
  return `${subject} ${tail}${status}`;
}

/**
 * Every cell whose operation is still unresolved — what a board row needs in
 * order to offer a retry of THAT operation rather than a fresh guess at it.
 */
export function unresolvedFieldWrites(state, deal = null) {
  return Object.values(state || {})
    .filter((entry) => entry.status === 'unknown' && (!deal || entry.request.deal === deal))
    .map((entry) => ({
      cell: entry.cell || entry.operationKey,
      deal: entry.request.deal, field: entry.request.field,
      value: entry.request.value, attempts: entry.attempts,
      reason: entry.reason, code: entry.code, message: entry.message,
    }))
    .sort((a, b) => a.cell.localeCompare(b.cell));
}


/**
 * Send one cell change end to end against an injected `patch` — in the app that
 * is client.patchDealField, the verb the Deal Room already uses.
 *
 * The claim is published through `setState` BEFORE the request is awaited, so a
 * second click during the round trip sees the pending entry and sends nothing.
 * The request itself is never rejected out of this function: a transport that
 * throws becomes an `unknown` outcome with a sentence attached, which is what
 * the click listeners used to lose on the floor.
 *
 * An accepted answer is reported as `superseded` when this cell's base moved
 * while the request was out. That is the one thing a replay cannot tell you: the
 * server truthfully returns the recorded result of the original operation, which
 * may be older than what the caller's feed has since delivered. The caller is
 * told so it can leave the newer state alone and re-read, rather than paint a
 * stale value over it.
 *
 * @param {Object} args
 * @param {string} args.deal
 * @param {string} args.field
 * @param {*} args.value
 * @param {string|null} [args.base] the cell's last-seen event id, used only when
 *   this is a NEW operation; a retained request keeps the base it was built with
 * @param {Object|null} [args.extra] additional verb arguments to send alongside
 *   the cell's own three. Applied ONLY to a NEW operation: a replay re-sends the
 *   retained request verbatim, so one idempotency key stays bound to one set of
 *   arguments and a later, different `extra` is ignored by design.
 * @param {() => (string|null)} [args.baseNow] the cell's last-seen event id AS OF
 *   the answer; defaults to `base`, which is what the caller believed on the way
 *   out — so a retry whose base has moved is superseded even without a feed
 * @param {() => Object} args.getState
 * @param {(state:Object) => void} args.setState
 * @param {() => string} args.newKey
 * @param {(request:Object) => Promise<any>} args.patch
 */
export async function performFieldWrite({
  deal, field, value, base = null, extra = null, baseNow = null,
  phaseObserver = null, fallbackPhase = null, getState, setState, newKey, patch,
}) {
  const cell = cellKey(deal, field);
  const current = getState()?.[cell] || null;
  const result = await performCommand({
    operationKey: cell,
    args: intentArgs(current, { deal, field, value, base, extra }),
    getState, setState, newKey,
    // A copy, so a client that rewrites an argument on its way out — the live
    // client translates a phase name into its slug — cannot touch the request
    // this operation is defined by.
    call: (request) => {
      phaseObserver?.begin(request, fallbackPhase);
      return patch({ ...request });
    },
    // Read the cell's base only NOW, and only for an accepted answer: an
    // operation that was refused or never answered has no value to withhold in
    // the first place, and an open conflict is already the server saying the
    // cell moved. The answer's own committed event id is the third piece of
    // evidence: without it, this operation's own event arriving on the feed
    // reads as a partner's.
    supersededBy: (request, outcome) => answerSupersededByFeed(
      request, baseNow ? baseNow() : (base ?? null), outcome.event_id ?? null)
      || phaseObserver?.isSuperseded(request) === true,
  });
  if (result.started) phaseObserver?.settle(result.request, result.status);
  const outcome = {
    status: result.status, reason: result.reason, code: result.code, hint: result.hint,
    http_status: result.http_status, superseded: result.superseded,
  };
  // The retained entry carries this board's own sentence, not the general one.
  if (result.status === 'unknown') setState(settleFieldWrite(getState(), cell, outcome));
  return {
    // eslint-disable-next-line no-restricted-syntax -- Field-write receipt only; 0 automatic attempts, and any retry requires a fresh user action.
    status: result.status, sent: result.sent, retry: result.retry,
    replayed: result.replayed, superseded: result.superseded,
    reason: result.reason, code: result.code, hint: result.hint,
    http_status: result.http_status,
    // The committed event this write made, as the record layer named it — and
    // null on every answer that did not name one, which the caller must read as
    // "no base to advance to" rather than as any kind of identity.
    event_id: result.event_id,
    event_recorded_at: result.event_recorded_at,
    conflict: result.conflict,
    request: result.request,
    pending: pendingCommand(getState(), cell),
    message: fieldWriteMessage(outcome),
    response: result.response,
  };
}
export function prepareAutomaticPhaseUndo(options) {
  const stateByDeal = new Map();
  const idle = { status: 'idle' };
  let detail;
  let session = 0;
  let loading;
  const feedback = (state, detailView = false) => {
    if (state?.status === 'pending') return { busy: true };
    if (state?.status === 'refreshed' || state?.status === 'failed') {
      return { ...state, busy: detailView && state.status === 'failed' && state.needsRefresh };
    }
  };
  return {
    feedback: deal => feedback(stateByDeal.get(deal)),
    detailFeedback: deal => detail?.deal === deal ? feedback(detail.state, true) : undefined,
    setOpenDeal(deal) {
      if (detail) detail.state = idle;
      detail = deal ? { deal, state: idle, refresh: options.refreshDetail, render: options.renderDetail } : undefined;
    },
    detailReadApplied(deal) {
      if (detail?.deal === deal && detail.state.status === 'failed' && detail.state.needsRefresh) detail.state = idle;
    },
    clear() {
      session++;
      stateByDeal.clear();
      if (detail) detail.state = idle;
    },
    async undo(button, onDetail = false) {
      const clickedIn = session;
      const view = onDetail ? detail : undefined;
      if (onDetail && !view) return;
      const previous = view?.state;
      loading ||= import('./ui-automatic-phase-undo.generated.js')
        .then(({ createAutomaticPhaseUndo }) => createAutomaticPhaseUndo({ ...options, stateByDeal }))
        .catch(() => {
          loading = null;
          return null;
        });
      const controller = await loading;
      if (clickedIn !== session || (view && (view !== detail || view.state !== previous))) return;
      if (controller) await controller.undo(button, view);
      else {
        const message = 'Undo could not be loaded. Try again.';
        if (view) {
          view.state = { status: 'failed', message };
          view.render();
        } else options.report(message);
      }
    },
  };
}
