import { type ReactNode, type Ref, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { cardDueLabel } from "../card-due";
import { centralToday } from "../central-time";
import { type DocLinkRequest, type DocLinkStatus, readDocLinkStatus } from "../doc-link";
import { submitOnEnter } from "../keyboard-input";
import { SendOutcomeBadge } from "../send-outcome-badge";
import type { DraftEdit, DraftEdits } from "./draft-edits.ts";
import { DropReason } from "./drop-reason.tsx";
import { type DropCategory, dropCategoryForKey } from "./drop-reasons.ts";
import { buildDocQuoteHref, type EmailQuoteSelection, extractEmailQuote, formatReplyQuote } from "./email-quote.ts";
import {
  draftReference,
  type EngineDraftReview,
  type FilingReasonRefusal,
  filingReasonRefusal,
  proposalRefusal,
  type ReplyEvidence,
  refusedReplyEvidence,
  type Suggestion,
} from "./engine-review.ts";
import { FilingControls, type FilingDestination } from "./filing-controls.tsx";
import {
  type CardReview,
  type LinkedReview,
  object,
  type ReviewClient,
  type ReviewItem,
  type ReviewRequest,
  type Snapshot,
  type TaskReceipt,
} from "./inbox";
import { attachmentUnavailableMessage, postScheduleAction, scheduleErrorText } from "./reply-schedule.ts";
import { ScheduledSendStatus, SendLaterPicker } from "./reply-schedule-panel.tsx";
import { type Operation, reviewError } from "./review";
import { sourceExcerptText } from "./source-excerpt.ts";

async function scheduleRequest(path: string, init?: RequestInit): Promise<Response> {
  const { sessionFetch } = await import(new URL("./private-session.js", import.meta.url).href);
  return sessionFetch(
    path,
    {
      ...init,
      signal: AbortSignal.any([AbortSignal.timeout(10_000), ...(init?.signal ? [init.signal] : [])]),
    },
    { recheckForbidden: true },
  );
}

type Review = CardReview | EngineDraftReview;

type State =
  | { phase: "loading" }
  | { phase: "ready" | "editing"; review: Review }
  | { phase: "submitting" | "uncertain"; review: Review; request: ReviewRequest }
  | { phase: "conflict"; review: Review; message: string }
  | { phase: "proposal-refused"; review: Review; message: string; id: string; filing: FilingReasonRefusal | null }
  | { phase: "refused" | "done"; message: string };
const labels: Record<Operation["verb"], string> = {
  "complete-one-action": "Mark done",
  "edit-email-draft": "Save draft",
  "dismiss-email-proposal": "Decline draft",
  "submit-email-draft": "Submit reply for sending",
};
const emailDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
});
const threadDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  month: "short",
  day: "numeric",
});
function EarlierText({ text, messageId }: { text: string; messageId?: string }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return (
    <>
      <button type="button" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
        {expanded ? "Hide earlier text" : "Show earlier text"}
      </button>
      <p
        id={id}
        className="home-email-earlier-text"
        hidden={!expanded}
        data-email-quote-source={messageId}
        data-email-quote-part={messageId ? "folded" : undefined}
      >
        {expanded && sourceExcerptText(text)}
      </p>
    </>
  );
}

function DueDate({ name, suggested }: { name: string; suggested: string }) {
  const [due, setDue] = useState(suggested);
  const today = centralToday(new Date());
  return (
    <>
      <label>
        Due date{" "}
        <input type="date" name={name} defaultValue={suggested} onChange={(event) => setDue(event.target.value)} />
      </label>
      {due && due < today && <p>Already late. {cardDueLabel(due, today).text}.</p>}
    </>
  );
}

function TalkToDoc({ request, href }: { request: DocLinkRequest | undefined; href: string }) {
  const [status, setStatus] = useState<DocLinkStatus | null>(null);
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    void readDocLinkStatus(request, controller.signal).then((status) => {
      if (!controller.signal.aborted) setStatus(status?.status ?? null);
    });
    return () => controller.abort();
  }, [request]);

  if (status !== "ready") return null;
  return (
    <div className="inbox-actions home-draft-doc">
      <a className="btn" href={href}>
        Talk to Doc about this draft
      </a>
    </div>
  );
}

function recipientFields(form: HTMLFormElement) {
  const fields = new FormData(form);
  return { to: [String(fields.get("to"))], cc: [String(fields.get("cc"))] };
}
const writesDraftText = (verb: Operation["verb"]) => verb === "edit-email-draft" || verb === "submit-email-draft";

function replyEmail(item: ReviewItem, suggestion: string) {
  const sources = "suggestions" in item ? item.suggestions : null;
  if (!Array.isArray(sources)) return null;
  const match: unknown = sources.find((source: unknown) => object(source) && source.id === suggestion);
  return object(match) && match.activity_kind === "email" && typeof match.activity_id === "string"
    ? match.activity_id
    : null;
}

function reviewDealId(item: ReviewItem): string | null {
  if ("deal_id" in item && typeof item.deal_id === "string" && item.deal_id) return item.deal_id;
  if ("open_url" in item && typeof item.open_url === "string" && item.open_url.startsWith("/deals?")) {
    const deal = new URL(item.open_url, "https://doctorcre.invalid").searchParams.get("deal");
    if (deal && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(deal)) return deal.toLowerCase();
  }
  return null;
}

function DraftReplyWithDoc({ item, proposal }: { item: ReviewItem; proposal: string }) {
  const email = replyEmail(item, proposal);
  if (!email) return null;
  const params = new URLSearchParams({ email, workflow: "email_reply" });
  const prefill = new URLSearchParams({ question: "Draft a reply to this email." });
  return (
    <a className="btn btn-quiet" href={`/doc-chats?${params}#${prefill}`}>
      Draft a reply with Doc
    </a>
  );
}

function ProposalSource({ proposal }: { proposal: Suggestion }) {
  return (
    <>
      {proposal.source && (
        <>
          <p>
            {proposal.source.from}
            {proposal.source.occurredAt && (
              <>
                {" "}
                on{" "}
                <time dateTime={proposal.source.occurredAt}>
                  {emailDate.format(new Date(proposal.source.occurredAt))}
                </time>
              </>
            )}
          </p>
          {proposal.emailLead && proposal.senderAddress && <p>{proposal.senderAddress}</p>}
          {proposal.source.excerpt && <blockquote>{sourceExcerptText(proposal.source.excerpt)}</blockquote>}
        </>
      )}
      {proposal.reason &&
        (proposal.source ? (
          <>
            <p>{proposal.emailLead ? "Summary" : "Words that prompted this suggestion"}</p>
            <blockquote>{proposal.reason}</blockquote>
          </>
        ) : (
          <p>{proposal.reason}</p>
        ))}
    </>
  );
}

function ReviewSource({
  review,
  answeredHeading,
  dealId = null,
  reviewHref = null,
  canQuoteInReply = false,
  allowQuoteActions = false,
  onQuoteInReply,
}: {
  review: Review | null;
  answeredHeading?: (id: string) => { id?: string; ref?: Ref<HTMLHeadingElement>; tabIndex?: number };
  dealId?: string | null;
  reviewHref?: string | null;
  canQuoteInReply?: boolean;
  allowQuoteActions?: boolean;
  onQuoteInReply?: (quote: EmailQuoteSelection) => void;
}) {
  const thread = review && "thread" in review ? review.thread : undefined;
  const threadRef = useRef<HTMLElement>(null);
  const toolbarRef = useRef<HTMLElement>(null);
  const [selectedQuote, setSelectedQuote] = useState<EmailQuoteSelection | null>(null);

  useEffect(() => {
    if (!allowQuoteActions || !thread?.messages.length) {
      setSelectedQuote(null);
      return;
    }
    const readSelection = () => {
      const selection = window.getSelection();
      const extracted = extractEmailQuote(selection, threadRef.current, thread.messages, {
        subject: thread.subject,
        dealId,
        reviewHref,
      });
      if (extracted) {
        setSelectedQuote(extracted);
        return;
      }
      // Keep the active quote toolbar while focus or click is inside the toolbar itself.
      if (toolbarRef.current?.contains(document.activeElement)) return;
      const anchor = selection?.anchorNode;
      if (anchor && toolbarRef.current?.contains(anchor)) return;
      setSelectedQuote(null);
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target || toolbarRef.current?.contains(target) || threadRef.current?.contains(target)) return;
      setSelectedQuote(null);
    };
    document.addEventListener("selectionchange", readSelection);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("selectionchange", readSelection);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [allowQuoteActions, thread, dealId, reviewHref]);

  function captureSelection() {
    if (!allowQuoteActions || !thread?.messages.length) return;
    const extracted = extractEmailQuote(window.getSelection(), threadRef.current, thread.messages, {
      subject: thread.subject,
      dealId,
      reviewHref,
    });
    if (extracted) setSelectedQuote(extracted);
  }

  if (thread)
    return thread.messages.length ? (
      <section
        ref={threadRef}
        className="home-email-thread"
        aria-label="Email thread"
        onMouseUp={captureSelection}
        onKeyUp={captureSelection}
        onTouchEnd={captureSelection}
      >
        <h4>Email thread</h4>
        {thread.subject && <p>{sourceExcerptText(thread.subject)}</p>}
        {thread.messages.map(({ id, sender, occurredAt, body, folded, sendOutcome }) => (
          <article key={id} id={`email-msg-${id}`} tabIndex={-1}>
            <h5 {...answeredHeading?.(id)}>
              From {sender || "unknown sender"} ·{" "}
              <time dateTime={occurredAt}>{threadDate.format(new Date(occurredAt))}</time>
            </h5>
            {sendOutcome && <SendOutcomeBadge outcome={sendOutcome.outcome} />}
            <p className="home-email-message-body" data-email-quote-source={id}>
              {sourceExcerptText(body)}
            </p>
            {folded !== null && <EarlierText text={folded} messageId={id} />}
          </article>
        ))}
        {allowQuoteActions && selectedQuote && (
          <section
            ref={toolbarRef}
            className="home-quote-toolbar"
            aria-label="Selected email quote"
            onMouseDown={(event) => event.preventDefault()}
          >
            <p className="home-quote-toolbar-label">Selected from {selectedQuote.sender || "this email"}</p>
            <blockquote>{sourceExcerptText(selectedQuote.quote)}</blockquote>
            <div className="inbox-actions">
              {canQuoteInReply && onQuoteInReply && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    onQuoteInReply(selectedQuote);
                    setSelectedQuote(null);
                    window.getSelection()?.removeAllRanges();
                  }}
                >
                  Quote in reply
                </button>
              )}
              <a className="btn" href={buildDocQuoteHref(selectedQuote)}>
                Ask Doc about quote
              </a>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setSelectedQuote(null);
                  window.getSelection()?.removeAllRanges();
                }}
              >
                Clear
              </button>
            </div>
          </section>
        )}
      </section>
    ) : (
      <p>The original email is unavailable.</p>
    );
  if (review?.kind !== "reply_draft") return null;
  const { email } = review;
  return email ? (
    <section aria-label="Their email">
      <h4>Their email</h4>
      {email.sender && <p>From: {email.sender}</p>}
      {email.occurredAt && (
        <p>
          <time dateTime={email.occurredAt}>{emailDate.format(new Date(email.occurredAt))}</time>
        </p>
      )}
      {email.subject && <p>{email.subject}</p>}
      <blockquote>{sourceExcerptText(email.excerpt)}</blockquote>
    </section>
  ) : (
    <p>The original email is unavailable.</p>
  );
}

export function ReviewEvidence({ review }: { review: Review }) {
  return (
    <>
      <ReviewSource review={review} />
      {"proposals" in review &&
        review.proposals?.map((proposal) => (
          <section key={proposal.id} aria-label={proposal.label}>
            <h4>
              {proposal.label}
              {proposal.target && ` · ${proposal.target}`}
            </h4>
            <ProposalSource proposal={proposal} />
          </section>
        ))}
    </>
  );
}

type Props<Item extends ReviewItem> = {
  item: Item;
  readOnly?: boolean;
  allowScheduleActions?: boolean;
  docLinkRequest: DocLinkRequest | undefined;
  client: ReviewClient<Item> | undefined;
  drafts: DraftEdits;
  children?: ReactNode;
  openItem?: (opener: HTMLButtonElement) => void;
  /** The close button's name when the pane covers the list, as on a phone. */
  closeLabel?: string | undefined;
  close(): void;
  /** After a save the inbox read confirmed: returns the item when it stays open with decisions left. Closes unless given. */
  finished?(): Item | null;
  /** Where the item sits in its tile, with Next when another item follows. */
  position?: { at: number; of: number; next: (() => void) | undefined } | undefined;
  blockSwitching?(value: boolean): void;
  busy?(value: boolean): void;
  confirmed?(item: Item | null, receipt?: TaskReceipt, snapshot?: Snapshot, keepOpen?: boolean): void | Promise<void>;
};
export function reviewDispositionLabel(state: Exclude<LinkedReview["state"], "active">, draft: boolean) {
  switch (state) {
    case "done":
      return draft ? "Sent" : "Suggestion accepted.";
    case "dropped":
      return draft ? "Draft dropped." : "Suggestion dropped.";
    case "replaced":
      return draft ? "Draft replaced." : "Suggestion replaced.";
  }
}

export function ReviewCard<Item extends ReviewItem>({
  item,
  readOnly = false,
  allowScheduleActions = true,
  docLinkRequest,
  client,
  drafts,
  closeLabel,
  close,
  finished = () => {
    close();
    return null;
  },
  position,
  blockSwitching,
  busy,
  confirmed,
  children,
  openItem,
}: Props<Item>) {
  const engineDraftId = item.engine_marks ? draftReference(item)?.id : undefined;
  const legacyDraftId =
    item.review_reference?.kind === "reply_draft" && "source_id" in item && typeof item.source_id === "string"
      ? item.source_id
      : null;
  const draftId = engineDraftId ?? legacyDraftId;
  const edits = item.engine_marks ? drafts.engine : drafts.legacy;
  const [draftEdits, setDraftEdits] = useState(() => (draftId ? edits.read(draftId) : undefined));
  const privateReplyDraft = useRef<
    { read(): string; write(text: string, options?: { evictOnFailure: boolean }): void } | undefined
  >(undefined);
  useEffect(() => {
    if (!engineDraftId) return;
    let live = true;
    void import(new URL("./private-session.js", import.meta.url).href).then(({ privateSession }) => {
      const stored = privateSession()?.textDraft("home-reply", engineDraftId);
      if (!live || !stored) return;
      privateReplyDraft.current = stored;
      const text = stored.read();
      let restored: DraftEdit | undefined;
      try {
        const value: unknown = JSON.parse(text);
        if (
          object(value) &&
          typeof value.subject === "string" &&
          typeof value.body === "string" &&
          typeof value.baseVersion === "string"
        )
          restored = { subject: value.subject, body: value.body, baseVersion: value.baseVersion };
      } catch {
        // An unreadable local draft cannot be restored.
      }
      setDraftEdits((current) => {
        if (current) stored.write(JSON.stringify(current), { evictOnFailure: true });
        return current ?? restored;
      });
    });
    return () => {
      live = false;
    };
  }, [engineDraftId]);
  function updateDraftEdits(edit: DraftEdit | null) {
    if (!draftId) return;
    edits.write(draftId, edit);
    privateReplyDraft.current?.write(edit ? JSON.stringify(edit) : "", { evictOnFailure: true });
    setDraftEdits(edit ?? undefined);
  }

  const [state, setState] = useState<State>({ phase: "loading" });
  const [refusedEvidence, setRefusedEvidence] = useState<{ version: unknown; evidence: ReplyEvidence } | null>(null);
  const newerReply = useRef<HTMLQuoteElement>(null);
  const [reason, setReason] = useState("");
  const [drop, setDrop] = useState<{
    title: string;
    heading?: string;
    category: DropCategory | null;
    opener: HTMLButtonElement;
    confirm(reason: string): void;
  } | null>(null);
  const [message, setMessage] = useState("");
  const [replyQuote, setReplyQuote] = useState<EmailQuoteSelection | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleZone, setScheduleZone] = useState<string | undefined>(undefined);
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const lock = useRef(false);
  const alive = useRef(true);
  const host = useRef<HTMLElement>(null);
  const sourceHeading = useRef<HTMLHeadingElement>(null);
  const sourceHeadingId = useId();
  const form = useRef<HTMLFormElement>(null);
  const draftSubject = useRef<HTMLInputElement>(null);
  const draftBody = useRef<HTMLTextAreaElement>(null);
  const focusDraftSubject = useRef(false);
  const focusDraftBody = useRef(false);
  const anchor = useRef(item);
  useEffect(() => {
    host.current?.focus();
    if (!client) return;
    const controller = new AbortController();
    alive.current = true;
    void client
      .load(anchor.current, controller.signal)
      .catch(async (error: unknown) => {
        const draft = draftReference(anchor.current);
        if (controller.signal.aborted || !draft || reviewError(error).kind !== "conflict") throw error;
        const current = await client.current(anchor.current);
        if (draftReference(current)?.id !== draft.id) throw error;
        const review = await client.load(current, controller.signal);
        if (!controller.signal.aborted) anchor.current = current;
        return review;
      })
      .then((review) => {
        if (controller.signal.aborted) return;
        setState({ phase: "ready", review });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setState({
            phase: "refused",
            message:
              reviewError(error).kind === "uncertain"
                ? "Could not load this review. Close and try again."
                : reviewError(error).message,
          });
      });
    return () => {
      alive.current = false;
      controller.abort();
    };
  }, [client]);
  const waiting = state.phase === "submitting" || lock.current;
  // Opening another review would replace this one while its save is unresolved.
  const holding = waiting || state.phase === "uncertain";
  useEffect(() => {
    if (drop || holding) return;
    // Anywhere on the page, so Escape still closes the item when focus has left the pane.
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      close();
    };
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [drop, holding, close]);
  useLayoutEffect(() => {
    if (!holding) return;
    blockSwitching?.(true);
    return () => blockSwitching?.(false);
  }, [holding, blockSwitching]);
  const review = "review" in state ? state.review : null;
  const thread = review && "thread" in review ? review.thread : undefined;
  const proposals = review && "proposals" in review ? (review.proposals ?? []) : [];
  const proposalLed = item.item_id.startsWith("suggestion:");
  const savedDraft = review?.kind === "reply_draft" ? review : null;
  const delivery = savedDraft?.sendOutcome;
  const evidence =
    refusedEvidence && String(refusedEvidence.version) === savedDraft?.reference.source_version
      ? refusedEvidence.evidence
      : savedDraft?.reviewEvidence;
  const operations = readOnly
    ? []
    : review?.operations.filter((operation) => !evidence || operation.verb !== "edit-email-draft");
  const engineReply = Boolean(item.engine_marks && savedDraft);
  const reviewedItem = anchor.current;
  const sourceActivity = "source_activity" in reviewedItem ? reviewedItem.source_activity : null;
  const rowSourceId = object(sourceActivity) && sourceActivity.kind === "email" ? sourceActivity.id : null;
  const draftSourceId = savedDraft && "sourceActivityId" in savedDraft ? savedDraft.sourceActivityId : null;
  const answeredId =
    engineReply && reviewedItem.item_id.startsWith("reply_draft:") ? (draftSourceId ?? rowSourceId) : null;
  const hasAnsweredMessage = thread?.messages.some(({ id }) => id === answeredId);
  const editOperation = savedDraft?.operations.find((op) => op.verb === "edit-email-draft");
  const canSaveDraft = Boolean(editOperation && !evidence);
  const canEditDraft = canSaveDraft || Boolean(evidence && delivery?.outcome !== "failed");
  const staleEdit =
    item.engine_marks &&
    canEditDraft &&
    draftEdits &&
    savedDraft &&
    draftEdits.baseVersion !== savedDraft.reference.source_version
      ? draftEdits
      : null;
  useEffect(() => {
    if (savedDraft && engineDraftId && !canEditDraft && !evidence) {
      drafts.engine.write(engineDraftId, null);
      privateReplyDraft.current?.write("", { evictOnFailure: true });
      setDraftEdits(undefined);
    }
  }, [savedDraft, engineDraftId, canEditDraft, evidence, drafts]);
  const editingDraft = Boolean(item.engine_marks && canEditDraft && draftEdits && !staleEdit);
  const draft = (!item.engine_marks || editingDraft ? draftEdits : null) ?? savedDraft;

  function editDraft({ subject, body }: Pick<DraftEdit, "subject" | "body">) {
    if (savedDraft) updateDraftEdits({ subject, body, baseVersion: savedDraft.reference.source_version });
  }
  function beginDraftEdit(draft: Pick<DraftEdit, "subject" | "body">) {
    focusDraftSubject.current = true;
    editDraft(draft);
  }
  useLayoutEffect(() => {
    if (!editingDraft) return;
    if (focusDraftBody.current) {
      focusDraftBody.current = false;
      draftBody.current?.focus();
      return;
    }
    if (!focusDraftSubject.current) return;
    focusDraftSubject.current = false;
    draftSubject.current?.focus();
  }, [editingDraft]);
  function quoteInReply(selection: EmailQuoteSelection) {
    if (!draft || !canEditDraft || readOnly) return;
    focusDraftBody.current = true;
    setReplyQuote(selection);
    editDraft({ subject: draft.subject, body: formatReplyQuote(selection, draft.body) });
    if (draftBody.current) draftBody.current.focus();
  }
  function jumpToQuotedMessage(emailId: string) {
    const target = host.current?.querySelector<HTMLElement>(`#email-msg-${CSS.escape(emailId)}`);
    target?.scrollIntoView({ block: "start" });
    target?.focus({ preventScroll: true });
  }
  const canDeclineDraft = operations?.some((op) => op.verb === "dismiss-email-proposal");
  const editable =
    !readOnly && (state.phase === "ready" || state.phase === "editing" || state.phase === "proposal-refused");
  async function reload() {
    if (!client || lock.current) return;
    lock.current = true;
    busy?.(true);
    setMessage("Loading the updated card. Your edits are kept.");
    try {
      const current = await client.current(anchor.current);
      if (engineDraftId && draftReference(current)?.id !== engineDraftId)
        throw Object.assign(Error("The draft changed."), { payload: { error: "version_conflict" } });
      const updated = await client.load(current);
      if (!alive.current) return;
      anchor.current = current;
      if (updated.kind === "reply_draft" && updated.reviewEvidence) setRefusedEvidence(null);
      await confirmed?.(current);
      if (!alive.current) return;
      setState({ phase: "ready", review: updated });
      setMessage(
        "Updated evidence loaded. Your edits are kept. Review the evidence and recipients before submitting again.",
      );
    } catch (error) {
      if (alive.current) setMessage(reviewError(error).message);
    } finally {
      lock.current = false;
      busy?.(false);
    }
  }
  async function run(request: ReviewRequest, detail: Review) {
    if (!client || lock.current) return;
    lock.current = true;
    busy?.(true);
    setState({ phase: "submitting", review: detail, request });
    setMessage("Waiting for server confirmation…");
    try {
      const result = await client.run(anchor.current, request);
      if (!alive.current) return;
      if (request.verb === "submit-email-draft" || request.verb === "dismiss-email-proposal") {
        updateDraftEdits(null);
        setReplyQuote(null);
      }
      if (request.verb === "submit-email-draft" || request.verb === "retry-engine-home-draft") setRefusedEvidence(null);
      const scheduledSubmit = request.verb === "submit-email-draft" && typeof request.args.scheduled_for === "string";
      await confirmed?.(result.item, result.receipt, result.snapshot, scheduledSubmit);
      if (!alive.current) return;
      if (
        request.verb === "decide-engine-home-proposal" &&
        result.item &&
        (detail.kind === "reply_draft" || !result.snapshot)
      ) {
        if (detail.kind === "reply_draft") {
          const before = draftReference(anchor.current);
          const after = draftReference(result.item);
          if (!before || after?.id !== before.id || after.version !== before.version)
            throw Object.assign(Error("The draft changed."), { payload: { error: "version_conflict" } });
        }
        const refreshed = await client.load(result.item);
        if (!alive.current) return;
        anchor.current = result.item;
        setState({ phase: "ready", review: refreshed });
        if (request.args.decision === "dismiss") host.current?.focus();
        setMessage(
          result.alreadyResolved
            ? ""
            : reviewDispositionLabel(request.args.decision === "accept" ? "done" : "dropped", false),
        );
        return;
      }
      if (scheduledSubmit) {
        const nextItem: Item =
          result.item ??
          Object.assign({}, anchor.current, {
            source_version: String(result.saved_version ?? anchor.current.source_version ?? ""),
          });
        const refreshed = await client.load(nextItem);
        if (!alive.current) return;
        anchor.current = nextItem;
        setScheduleOpen(false);
        setReplyQuote(null);
        setState({ phase: "ready", review: refreshed });
        setMessage("");
        return;
      }
      if (result.snapshot && request.verb !== "edit-email-draft") {
        const stays = finished();
        if (!stays) return;
        // The same card stays open, so reload its remaining decisions in place and keep unsaved text.
        const refreshed = await client.load(stays);
        if (!alive.current) return;
        anchor.current = stays;
        setState({ phase: "ready", review: refreshed });
        setMessage(
          request.verb !== "decide-engine-home-proposal" || result.alreadyResolved
            ? ""
            : reviewDispositionLabel(request.args.decision === "accept" ? "done" : "dropped", false),
        );
        return;
      }
      if (request.verb === "edit-email-draft") {
        if (!result.item || (result.snapshot && result.item.source_version !== String(result.saved_version)))
          throw Object.assign(Error("The saved draft changed."), { payload: { error: "version_conflict" } });
        anchor.current = result.item;
        const next = await client.load(result.item);
        if (!alive.current) return;
        if (
          next.kind !== "reply_draft" ||
          next.operations.some((op) => op.args.base_version !== result.saved_version) ||
          next.subject !== request.args.subject ||
          next.body !== request.args.body
        )
          throw Object.assign(Error("The saved draft changed again."), { payload: { error: "version_conflict" } });
        updateDraftEdits(null);
        setReplyQuote(null);
        setState({ phase: "ready", review: next });
        if (item.engine_marks) host.current?.focus();
        setMessage("Saved as a draft. Nothing was sent.");
      } else {
        setState({
          phase: "done",
          message:
            request.verb === "retry-engine-home-draft"
              ? "Pending"
              : request.verb === "submit-email-draft"
                ? item.engine_marks
                  ? "Pending"
                  : "Reply submitted to the existing sender. Delivery is not yet confirmed."
                : request.verb === "decide-engine-home-proposal"
                  ? result.alreadyResolved
                    ? "This review is finished."
                    : reviewDispositionLabel(request.args.decision === "accept" ? "done" : "dropped", false)
                  : request.verb === "dismiss-email-proposal" && item.engine_marks
                    ? reviewDispositionLabel("dropped", true)
                    : "This card is confirmed. Its current state is shown in your inbox.",
        });
        setMessage("");
      }
    } catch (error) {
      if (!alive.current) return;
      const refusal = request.verb === "decide-engine-home-proposal" ? proposalRefusal(error) : null;
      if (refusal) {
        const { id, decision, deal_id } = request.args;
        const filing = typeof deal_id === "string" ? filingReasonRefusal(error, deal_id) : null;
        setMessage("");
        setState(
          decision === "accept" && typeof id === "string"
            ? { phase: "proposal-refused", review: detail, message: refusal, id, filing }
            : { phase: "refused", message: refusal },
        );
        if (!filing) host.current?.focus();
        return;
      }
      if (request.verb === "submit-email-draft" || request.verb === "retry-engine-home-draft") {
        const version = request.args.base_version;
        const evidence = refusedReplyEvidence(error, version);
        if (evidence) {
          setRefusedEvidence({ version, evidence });
          setState({ phase: "ready", review: detail });
          setMessage("");
          return;
        }
        const attachmentRefusal =
          object(error) && object(error.payload)
            ? attachmentUnavailableMessage(
                error.payload,
                detail.kind === "reply_draft" ? detail.attachments : undefined,
              )
            : null;
        if (attachmentRefusal) {
          setState({ phase: "refused", message: attachmentRefusal });
          setMessage("");
          return;
        }
        if (object(error) && object(error.payload) && error.payload.error === "pick_another_send_time") {
          setScheduleOpen(true);
          setState({ phase: "ready", review: detail });
          setMessage("That time isn’t available in your time zone. Pick another send time.");
          return;
        }
        if (object(error) && object(error.payload) && error.payload.error === "draft_changed") {
          setState({
            phase: "conflict",
            review: detail,
            message: "This reply changed. Review the current draft before sending.",
          });
          setMessage("");
          return;
        }
      }
      const failure = reviewError(error);
      setMessage("");
      if (failure.kind === "uncertain") setState({ phase: "uncertain", review: detail, request });
      else if (failure.kind === "conflict") setState({ phase: "conflict", review: detail, message: failure.message });
      else setState({ phase: "refused", message: failure.message });
    } finally {
      lock.current = false;
      busy?.(false);
    }
  }
  function choose(op: Operation, dropReason?: string, scheduledFor?: string) {
    if (!review || !editable || lock.current || !form.current) return;
    if (writesDraftText(op.verb) && staleEdit) return;
    if (op.verb === "submit-email-draft" && evidence && !evidence.activityId) return;
    if (op.verb !== "dismiss-email-proposal" && !form.current.reportValidity()) return;
    let input: Record<string, unknown> = {};
    if (writesDraftText(op.verb) && draft)
      input = {
        subject: draft.subject,
        body: draft.body,
        ...(op.verb === "submit-email-draft" &&
          review.kind === "reply_draft" && {
            ...(review.attachments && { document_ids: review.attachments.map((row) => row.id) }),
            ...(review.correctRecipients && recipientFields(form.current)),
            ...(evidence?.activityId && { review_activity_id: evidence.activityId }),
            ...(scheduledFor && { delivery_contract: "managed", scheduled_for: scheduledFor }),
          }),
      };
    if (op.verb === "dismiss-email-proposal") {
      const explanation = dropReason ?? reason.trim();
      if (!explanation) {
        setMessage("Give a reason before declining this draft.");
        return;
      }
      input = { reason: explanation };
    }
    void run({ verb: op.verb, args: { ...op.args, ...input, idempotency_key: crypto.randomUUID() } }, review);
  }
  async function runScheduleAction(action: "send-now" | "cancel") {
    if (
      !client ||
      !savedDraft?.draftId ||
      savedDraft.draftVersion === undefined ||
      lock.current ||
      !allowScheduleActions
    )
      return;
    lock.current = true;
    setScheduleBusy(true);
    busy?.(true);
    setMessage("Waiting for server confirmation…");
    try {
      const receipt = await postScheduleAction(scheduleRequest, savedDraft.draftId, action, {
        idempotency_key: crypto.randomUUID(),
        version: savedDraft.draftVersion,
      });
      if (!alive.current) return;
      const nextItem: Item = await client
        .current(anchor.current)
        .catch(() => Object.assign({}, anchor.current, { source_version: String(receipt.version) }));
      if (!alive.current) return;
      const refreshed = await client.load(nextItem);
      if (!alive.current) return;
      anchor.current = nextItem;
      await confirmed?.(nextItem, undefined, undefined, true);
      if (!alive.current) return;
      setState({ phase: "ready", review: refreshed });
      if (receipt.state === "cancelled") {
        setMessage("Scheduled send cancelled. You can edit this reply again.");
      } else if (receipt.state === "ready") {
        setMessage("Sending now. Delivery is pending.");
      } else if (receipt.state === "started") {
        setMessage(
          action === "cancel" ? "Sending already started, so it couldn’t be cancelled." : "Sending already started.",
        );
      } else if (receipt.state === "confirmed_sent") {
        setMessage("This reply was already sent.");
      } else {
        setMessage("This reply failed to send.");
      }
    } catch (error: unknown) {
      if (!alive.current) return;
      const hm12 = refusedReplyEvidence(error, savedDraft.draftVersion);
      if (hm12) {
        try {
          const nextItem: Item = await client.current(anchor.current).catch(() => anchor.current);
          if (!alive.current) return;
          const refreshed = await client.load(nextItem);
          if (!alive.current) return;
          anchor.current = nextItem;
          const nextVersion =
            refreshed.kind === "reply_draft" ? refreshed.reference.source_version : savedDraft.reference.source_version;
          setRefusedEvidence(
            refreshed.kind === "reply_draft" && refreshed.reviewEvidence
              ? null
              : { version: nextVersion, evidence: hm12 },
          );
          await confirmed?.(nextItem, undefined, undefined, true);
          if (!alive.current) return;
          setState({ phase: "ready", review: refreshed });
          setMessage("");
        } catch {
          if (!alive.current) return;
          setRefusedEvidence({ version: savedDraft.draftVersion, evidence: hm12 });
          setState({ phase: "ready", review: savedDraft });
          setMessage("A newer partner reply was recorded. Review it before sending.");
        }
        return;
      }
      const status = object(error) && typeof error.status === "number" ? error.status : 0;
      const payload = object(error) ? error.payload : null;
      const classified = scheduleErrorText(status, payload, savedDraft.attachments);
      if (classified.kind === "conflict") {
        setState({ phase: "conflict", review: savedDraft, message: classified.message });
        setMessage("");
      } else {
        setMessage(classified.message);
      }
    } finally {
      lock.current = false;
      setScheduleBusy(false);
      busy?.(false);
    }
  }
  function sendAgain() {
    if (!savedDraft || !delivery?.retry_eligible || !delivery.attempt_id || !editable || readOnly || lock.current)
      return;
    if (evidence && !evidence.activityId) return;
    void run(
      {
        verb: "retry-engine-home-draft",
        args: {
          proposal_id: delivery.draft_id,
          base_version: delivery.version,
          previous_attempt_id: delivery.attempt_id,
          attempt_id: crypto.randomUUID(),
          idempotency_key: crypto.randomUUID(),
          ...(evidence?.activityId && { review_activity_id: evidence.activityId }),
        },
      },
      savedDraft,
    );
  }
  function decideSuggestion(
    proposal: Suggestion,
    decision: "accept" | "dismiss",
    reason?: string,
    destination?: FilingDestination,
  ) {
    if (!review || !form.current || !editable) return;
    const fields = new FormData(form.current);
    const what = fields.get(`${proposal.id}-what`);
    const edits = decision === "accept" && proposal.editable;
    if (edits && (typeof what !== "string" || !what.trim())) {
      setMessage("Enter a next step before accepting.");
      return;
    }
    void run(
      {
        verb: "decide-engine-home-proposal",
        args: {
          id: proposal.id,
          decision,
          ...(reason && { reason }),
          ...destination,
          idempotency_key: crypto.randomUUID(),
          ...(edits && { edits: { what, due_on: fields.get(`${proposal.id}-date`) || null } }),
        },
      },
      review,
    );
  }
  function canAcceptSuggestion(proposal: Suggestion) {
    return proposal.canAccept && !(state.phase === "proposal-refused" && state.id === proposal.id);
  }
  function suggestionDecisions(proposal: Suggestion): readonly ("accept" | "dismiss")[] {
    if (readOnly || proposal.filingChoices) return [];
    return !item.engine_marks || proposal.completion || item.home_proposal_drop ? ["accept", "dismiss"] : ["accept"];
  }
  const suggestionFields = (
    <>
      {review?.kind === "reply_draft" && proposals.length > 0 && <h4>Suggestions</h4>}
      {proposals.length > 0 &&
        proposals.map((proposal) => (
          <section key={proposal.id} aria-label={proposal.label}>
            <h4>
              {proposal.label}
              {proposal.target ? ` · ${proposal.target}` : ""}
            </h4>
            <ProposalSource proposal={proposal} />
            {proposal.editable ? (
              <>
                <label>
                  Next step
                  <textarea
                    className="home-suggestion-instruction"
                    name={`${proposal.id}-what`}
                    defaultValue={proposal.what ?? ""}
                    onKeyDown={(event) => {
                      if (editable && !proposal.filingChoices && canAcceptSuggestion(proposal))
                        submitOnEnter(event.nativeEvent, () => decideSuggestion(proposal, "accept"));
                    }}
                  />
                </label>
                <DueDate name={`${proposal.id}-date`} suggested={proposal.dueOn ?? ""} />
              </>
            ) : (
              proposal.what && <p>{proposal.what}</p>
            )}
            {!readOnly && !proposal.canAccept && (
              <p>This step changed after the suggestion. Mark it done from the step, or choose Not yet.</p>
            )}
            {proposal.filingChoices && !readOnly && client && (
              <FilingControls
                proposalId={proposal.id}
                checkReason={client.checkFilingReason}
                choices={proposal.filingChoices}
                askDocHref={
                  editable && docLinkRequest && proposal.filingEmailId
                    ? `/doc-chats?${new URLSearchParams({
                        email: proposal.filingEmailId,
                        proposal: proposal.id,
                        workflow: "email_filing",
                      })}#${new URLSearchParams({
                        question: "Where should I file this email?",
                      })}`
                    : undefined
                }
                refusal={state.phase === "proposal-refused" && state.id === proposal.id ? state.filing : null}
                file={(destination, reason) => decideSuggestion(proposal, "accept", reason, destination)}
                dismiss={(opener) =>
                  setDrop({
                    title: proposal.label.toLowerCase(),
                    heading: "Drop this filing suggestion?",
                    category: dropCategoryForKey(proposal.kind),
                    opener,
                    confirm: (reason) => decideSuggestion(proposal, "dismiss", reason),
                  })
                }
              />
            )}
            <div className="inbox-actions">
              {editable && docLinkRequest && review?.kind === "suggestions" && (
                <DraftReplyWithDoc item={item} proposal={proposal.id} />
              )}
              {suggestionDecisions(proposal).map((decision) => (
                <button
                  key={decision}
                  type="button"
                  disabled={decision === "accept" && !canAcceptSuggestion(proposal)}
                  onClick={(event) => {
                    if (item.engine_marks && decision === "dismiss" && !proposal.completion) {
                      setDrop({
                        title: proposal.label.toLowerCase(),
                        category: dropCategoryForKey(proposal.kind),
                        opener: event.currentTarget,
                        confirm: (reason) => decideSuggestion(proposal, decision, reason),
                      });
                    } else decideSuggestion(proposal, decision);
                  }}
                >
                  {proposal.completion
                    ? decision === "accept"
                      ? "Yes, it’s done"
                      : "Not yet"
                    : decision === "accept"
                      ? "Accept"
                      : item.engine_marks
                        ? "Drop"
                        : "Dismiss"}
                </button>
              ))}
            </div>
          </section>
        ))}
    </>
  );
  return (
    <section
      className="home-inline-review"
      ref={host}
      tabIndex={-1}
      aria-label={`Details for ${item.title}`}
      onTouchStart={(event) => event.stopPropagation()}
      onTouchEnd={(event) => event.stopPropagation()}
    >
      <header>
        <h4>{client ? "Review this card" : item.title}</h4>
        {position && (
          <span className="home-review-position">
            {position.at} of {position.of}
          </span>
        )}
        {position && position.of > 1 && (
          <button type="button" disabled={holding || !position.next} onClick={position.next}>
            Next
          </button>
        )}
        <button type="button" disabled={holding} onClick={close}>
          {closeLabel ?? (client && item.review_reference?.kind !== "action" ? "Close review" : "Close")}
        </button>
      </header>
      {openItem && review && (
        <div className="inbox-actions">
          <button
            id={`home-evidence-${item.item_id}`}
            type="button"
            aria-haspopup="dialog"
            disabled={holding}
            onClick={(event) => openItem(event.currentTarget)}
          >
            Open item
          </button>
        </div>
      )}
      {children}
      <ReviewSource
        review={review}
        answeredHeading={(id) => (id === answeredId ? { id: sourceHeadingId, ref: sourceHeading, tabIndex: -1 } : {})}
        dealId={reviewDealId(reviewedItem)}
        reviewHref={
          reviewedItem.item_id.startsWith("reply_draft:") || reviewedItem.item_id.startsWith("suggestion:")
            ? `/inbox/card/${encodeURIComponent(reviewedItem.item_id)}`
            : null
        }
        allowQuoteActions={Boolean(item.engine_marks && !readOnly)}
        canQuoteInReply={Boolean(engineReply && canEditDraft && !readOnly)}
        onQuoteInReply={quoteInReply}
      />
      {client && state.phase === "loading" && <p role="status">Loading current evidence…</p>}
      {(state.phase === "refused" || state.phase === "done") && <p role="status">{state.message}</p>}
      {state.phase === "proposal-refused" && !state.filing && <p role="alert">{state.message}</p>}
      {review && (
        <form
          ref={form}
          onSubmit={(event) => event.preventDefault()}
          onChange={() => {
            if (state.phase === "ready") setState({ phase: "editing", review });
            setMessage("");
          }}
        >
          {engineReply && proposalLed && proposals.length > 0 && (
            <fieldset disabled={!editable}>{suggestionFields}</fieldset>
          )}
          <fieldset disabled={!editable}>
            <legend className={engineReply ? "home-reply-label" : undefined}>
              {review.kind === "reply_draft"
                ? engineReply
                  ? review.replyTo
                    ? `Your reply to ${review.replyTo}`
                    : "Your reply"
                  : proposalLed
                    ? "Suggestions and reply draft"
                    : "Exact reply for review"
                : review.kind === "suggestions"
                  ? "Suggestions"
                  : "Task"}
            </legend>
            {review.kind === "action" && <p>{review.title}</p>}
            {proposalLed && !engineReply && suggestionFields}
            {review.kind === "reply_draft" && draft && (
              <>
                {hasAnsweredMessage && (
                  <a
                    className="home-source-jump"
                    href={`#${sourceHeadingId}`}
                    onClick={(event) => {
                      event.preventDefault();
                      sourceHeading.current?.scrollIntoView({ block: "start" });
                      sourceHeading.current?.focus({ preventScroll: true });
                    }}
                  >
                    Jump to the source email
                  </a>
                )}
                {review.correctRecipients && review.recipients ? (
                  <>
                    <label>
                      To
                      <input name="to" type="email" defaultValue={review.recipients.to[0]} maxLength={320} required />
                    </label>
                    <label>
                      CC
                      <input name="cc" type="email" defaultValue={review.recipients.cc[0]} maxLength={320} required />
                    </label>
                  </>
                ) : review.addresses ? (
                  <>
                    <p>To: {review.addresses.to || "Unavailable"}</p>
                    <p>CC: {review.addresses.cc || "Unavailable"}</p>
                  </>
                ) : review.recipients ? (
                  <>
                    <p>To: {review.recipients.to.join(", ")}</p>
                    <p>CC: {review.recipients.cc.join(", ")}</p>
                  </>
                ) : (
                  <p>Send recipients are unavailable.</p>
                )}
                {delivery && (
                  <p role="status">
                    <SendOutcomeBadge outcome={delivery.outcome} />
                    {delivery.failure_reason && <span>{delivery.failure_reason}</span>}
                  </p>
                )}
                {evidence && (
                  <section aria-label="Reply review required">
                    <h4>Review reply again</h4>
                    {evidence.reason === "newer_partner_reply" && (
                      <p>
                        A newer partner reply was recorded
                        {evidence.happenedAt && Number.isFinite(Date.parse(evidence.happenedAt))
                          ? ` on ${emailDate.format(new Date(evidence.happenedAt))}`
                          : ""}
                        .
                      </p>
                    )}
                    {evidence.body !== null && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            newerReply.current?.scrollIntoView({ block: "nearest" });
                            newerReply.current?.focus({ preventScroll: true });
                          }}
                        >
                          See it
                        </button>
                        <blockquote ref={newerReply} tabIndex={-1}>
                          {sourceExcerptText(evidence.body)}
                        </blockquote>
                      </>
                    )}
                    {!evidence.activityId && <p>The evidence needed to send this reply is unavailable.</p>}
                  </section>
                )}
                {review.statusMessage && !evidence ? (
                  <p role="status">{review.statusMessage}</p>
                ) : (
                  !delivery &&
                  !evidence &&
                  (!review.schedule || review.schedule.kind === "none") &&
                  !review.operations.some((op) => op.verb === "submit-email-draft") && (
                    <p>
                      Sending unavailable:{" "}
                      {review.sendUnavailableReason || "The source record does not allow sending this draft."}
                    </p>
                  )
                )}
                {review.attachments?.map((attachment) => (
                  <p key={attachment.id}>
                    <a href={`/api/engine/documents/${encodeURIComponent(attachment.id)}`}>{attachment.name}</a>
                  </p>
                ))}
                {!item.engine_marks && (
                  <details>
                    <summary>Current saved reply</summary>
                    <p>{review.subject}</p>
                    <p>{review.body}</p>
                  </details>
                )}
                {!item.engine_marks || editingDraft ? (
                  <>
                    <label>
                      Subject
                      <input
                        ref={draftSubject}
                        value={draft.subject}
                        disabled={item.engine_marks ? !canEditDraft : !review.operations.length}
                        onChange={(event) => editDraft({ subject: event.target.value, body: draft.body })}
                        maxLength={998}
                        required
                      />
                    </label>
                    {replyQuote && (
                      <div className="home-reply-quote-chip">
                        <button type="button" className="btn" onClick={() => jumpToQuotedMessage(replyQuote.emailId)}>
                          Jump to quoted email{replyQuote.sender ? ` (${replyQuote.sender})` : ""}
                        </button>
                        <button
                          type="button"
                          className="btn"
                          aria-label="Remove quote reference"
                          onClick={() => setReplyQuote(null)}
                        >
                          Remove
                        </button>
                      </div>
                    )}
                    <label>
                      Message
                      <textarea
                        ref={draftBody}
                        aria-label="Message"
                        value={draft.body}
                        disabled={item.engine_marks ? !canEditDraft : !review.operations.length}
                        onChange={(event) => editDraft({ subject: draft.subject, body: event.target.value })}
                        rows={8}
                        maxLength={20000}
                        required
                      />
                    </label>
                    {editingDraft && (
                      <div>
                        <p role="status">Unsaved edits</p>
                        <button
                          type="button"
                          onClick={() => {
                            updateDraftEdits(null);
                            setReplyQuote(null);
                            host.current?.focus();
                          }}
                        >
                          Discard
                        </button>
                      </div>
                    )}
                  </>
                ) : (
                  <div className={staleEdit ? "home-draft-comparison" : undefined}>
                    <div>
                      {staleEdit && <h4>Saved draft</h4>}
                      <p>
                        <strong>{draft.subject}</strong>
                      </p>
                      <p>{draft.body}</p>
                    </div>
                    {staleEdit && (
                      <section aria-label="Your unsaved edit">
                        <h4>Your unsaved edit</h4>
                        <p>
                          <strong>{staleEdit.subject}</strong>
                        </p>
                        <p>{staleEdit.body}</p>
                        <div className="inbox-actions">
                          {canEditDraft && (
                            <button type="button" onClick={() => beginDraftEdit(staleEdit)}>
                              Use my edits
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              updateDraftEdits(null);
                              setReplyQuote(null);
                              host.current?.focus();
                            }}
                          >
                            Discard
                          </button>
                        </div>
                      </section>
                    )}
                  </div>
                )}
                {engineReply && editable && !draftEdits && canSaveDraft && editOperation && (
                  <TalkToDoc
                    request={docLinkRequest}
                    href={`/doc-chats?${new URLSearchParams({
                      draft: String(editOperation.args.proposal_id),
                      version: String(editOperation.args.base_version),
                    })}`}
                  />
                )}
                {!item.engine_marks && canSaveDraft && (
                  <p>
                    Save draft sends nothing. Submit reply authorizes the existing sender to send this exact content to
                    these recipients.
                  </p>
                )}
                {canDeclineDraft && !item.engine_marks && (
                  <label>
                    Reason for declining
                    <input value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
                  </label>
                )}
              </>
            )}
          </fieldset>
          <div className="inbox-actions">
            {!readOnly && evidence && canEditDraft && !editingDraft && !staleEdit && draft && (
              <button type="button" disabled={!editable} onClick={() => beginDraftEdit(draft)}>
                Edit
              </button>
            )}
            {!readOnly && delivery?.outcome === "failed" && delivery.retry_eligible && delivery.attempt_id && (
              <button
                type="button"
                disabled={!editable || Boolean(evidence && !evidence.activityId)}
                onClick={sendAgain}
              >
                Send again
              </button>
            )}
            {operations?.map((op) => {
              const startDraftEdit = item.engine_marks && op.verb === "edit-email-draft" && !editingDraft && !staleEdit;
              return (
                <button
                  type="button"
                  key={op.verb}
                  className={op.verb === "submit-email-draft" ? "inbox-primary" : undefined}
                  disabled={
                    !editable ||
                    Boolean(staleEdit && writesDraftText(op.verb)) ||
                    (op.verb === "submit-email-draft" && Boolean(evidence && !evidence.activityId))
                  }
                  onClick={(event) => {
                    if (startDraftEdit && draft) beginDraftEdit(draft);
                    else if (item.engine_marks && op.verb === "dismiss-email-proposal")
                      setDrop({
                        title: "draft",
                        category: dropCategoryForKey("reply_draft"),
                        opener: event.currentTarget,
                        confirm: (reason) => choose(op, reason),
                      });
                    else choose(op);
                  }}
                >
                  {startDraftEdit
                    ? "Edit"
                    : item.engine_marks && op.verb === "dismiss-email-proposal"
                      ? "Drop"
                      : item.engine_marks && op.verb === "submit-email-draft"
                        ? "Send reply"
                        : labels[op.verb]}
                </button>
              );
            })}
            {engineReply &&
              !readOnly &&
              savedDraft?.draftId &&
              (!savedDraft.schedule || savedDraft.schedule.kind === "none") &&
              operations?.some((op) => op.verb === "submit-email-draft") && (
                <button
                  type="button"
                  aria-expanded={scheduleOpen}
                  disabled={!editable || Boolean(staleEdit) || Boolean(evidence && !evidence.activityId)}
                  onClick={() => setScheduleOpen((open) => !open)}
                >
                  Send later
                </button>
              )}
          </div>
          {scheduleOpen &&
            engineReply &&
            !readOnly &&
            savedDraft?.draftId &&
            operations?.find((op) => op.verb === "submit-email-draft") && (
              <SendLaterPicker
                draftId={savedDraft.draftId}
                disabled={!editable || waiting || Boolean(staleEdit) || Boolean(evidence && !evidence.activityId)}
                request={scheduleRequest}
                primaryApprove={false}
                onClose={() => setScheduleOpen(false)}
                onApprove={(preview) => {
                  const submitOp = operations.find((op) => op.verb === "submit-email-draft");
                  if (!submitOp) return;
                  setScheduleZone(preview.time_zone);
                  setScheduleOpen(false);
                  choose(submitOp, undefined, preview.scheduled_for);
                }}
              />
            )}
          {savedDraft?.schedule && savedDraft.schedule.kind !== "none" && (
            <ScheduledSendStatus
              schedule={savedDraft.schedule}
              timeZone={scheduleZone}
              busy={waiting || scheduleBusy}
              canControl={allowScheduleActions && state.phase !== "conflict" && state.phase !== "uncertain"}
              onSendNow={() => void runScheduleAction("send-now")}
              onCancel={() => void runScheduleAction("cancel")}
            />
          )}
          {!proposalLed && proposals.length > 0 && <fieldset disabled={!editable}>{suggestionFields}</fieldset>}
        </form>
      )}
      {state.phase === "conflict" && (
        <>
          <p role="alert">{state.message}</p>
          <button type="button" onClick={() => void reload()}>
            Review updated card
          </button>
        </>
      )}
      {state.phase === "uncertain" && (
        <>
          <p role="alert">The result is uncertain. Your exact request is kept. Nothing retries automatically.</p>
          <button type="button" onClick={() => void run(state.request, state.review)}>
            Retry same review request
          </button>
        </>
      )}
      {drop && (
        <DropReason
          title={drop.title}
          draftKey={`${item.item_id}:${drop.title}`}
          category={drop.category}
          {...(drop.heading && { heading: drop.heading })}
          cancel={() => {
            drop.opener.focus();
            setDrop(null);
          }}
          confirm={(reason) => {
            setDrop(null);
            drop.confirm(reason);
          }}
        />
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
