import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Route, Routes, useLocation, useNavigate, useParams } from "react-router";
import { showToast } from "../../../js/toast.js";
import type { DocLinkRequest } from "../doc-link";
import { mountLiveRefresh } from "../live-channel";
import type { mountRecordPanel } from "../record-panel";
import { SendOutcomeBadge } from "../send-outcome-badge";
import { HomeWatchDetail } from "../watches/home-detail.tsx";
import { HomeActions, inQueue, MovesFilters, type QueueFilter, QueueFilters } from "./actions";
import {
  type AttentionFilter,
  dealsKpiSubtext,
  type FocusModalKind,
  filterMoves,
  MOVES_PREVIEW_LIMIT,
  type MovesFilter,
  movesKpiSubtext,
  movesSummary,
  QUEUE_PREVIEW_LIMIT,
  queueBreakdown,
  queueTagForItem,
  reminderBucket,
} from "./bento.ts";
import { ComingUpTile, CriticalDateRows, CriticalDatesPill, useComingUpDates } from "./coming-up-tile";
import {
  type AskAction,
  readCoveredDashboard,
  readDashboard,
  readPartnerAskCard,
  saveHomeStepItem,
  savePartnerAsk,
  type TakeRequest,
  takeCoveredStep,
  undoAutomaticCompletion,
} from "./dashboard-read";
import { DealBreakdown, DealsAttention, homeDealsQueryKey, useHomeDeals } from "./deals-tile";
import { createDraftEdits, type DraftEdits } from "./draft-edits.ts";
import { DropReason } from "./drop-reason.tsx";
import { dropCategoryForItem } from "./drop-reasons.ts";
import { type MarkUndo, markTarget, restoreMark } from "./engine-marks.ts";
import {
  draftCardStatus,
  draftDelivery,
  draftReference,
  draftRequiresReview,
  hasEngineReview,
  openStepRefusal,
} from "./engine-review.ts";
import { FocusModal } from "./focus-modal.tsx";
import {
  type Action,
  askRecordUrl,
  askResultUrl,
  askStepUrl,
  type Command,
  type Cover,
  type CoveredCard,
  command,
  coverCommand,
  dropCommand,
  dropTarget,
  type InboxClient,
  type InboxItem,
  type InboxSnapshot,
  type ItemResult,
  object,
  type Snapshot,
  shelves,
  type TaskReceipt,
  taskCommand,
} from "./inbox";
import { NewLeadsKpiTile } from "./leads-line.tsx";
import { MeetingReview, readMeetings, useMeetingOutcomes } from "./meetings";
import { ReviewCard, ReviewEvidence, reviewDispositionLabel } from "./review-card";
import { recordPages, recordRoutes } from "./routes";
import {
  AttentionSweep,
  CardTile,
  cardKey,
  completionLabel,
  dashboardCards,
  day,
  HomeGrid,
  lateDays,
  PlaceholderTile,
  repeatsTitle,
  StepChecklist,
  tileOf,
  useStacked,
  useTileRows,
} from "./sections";
import { SnoozeMenu } from "./snooze-menu.tsx";
import { snoozeUntil } from "./snooze-times.ts";
import { sourceExcerptText } from "./source-excerpt.ts";
import { useHomeTabBadge } from "./tab-badge.ts";
import { ended } from "./today-lines.ts";
import {
  formatMeetingTime,
  homeToursQueryKey,
  meetingAttendees,
  meetingDealHref,
  meetingMatches,
  TodayMeetings,
  useMeetingRows,
  useTodayTours,
} from "./today-meetings.tsx";

type SnoozePreview = Readonly<{ items: readonly InboxItem[]; error: string }>;
type Pending = { request: Command; before: readonly InboxItem[]; undoing?: true };
type Save = "card" | "review";
type Undo = { items: readonly InboxItem[] } & (
  | { mark: MarkUndo }
  | { action: Action | "reopen"; until?: string; receipt?: TaskReceipt }
);
const queryKey = ["home-inbox"] as const;
const liveTileKeys = [
  [queryKey[0]],
  ["home-meetings"],
  ["home-tours", homeToursQueryKey],
  ["home-deals", homeDealsQueryKey],
  ["home-leads"],
  ["home-coming-up"],
] as const;
const EMPTY_ITEMS: readonly InboxItem[] = [];
const UNDO_MS = 5_000;
const cardDate = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", dateStyle: "medium" });
const callDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
  month: "short",
  day: "numeric",
});
const snoozeDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  dateStyle: "medium",
  timeStyle: "short",
});
const isWaitingCard = (item: InboxItem) =>
  item.engine_marks === true &&
  (item.section === "held" || item.section === "snoozed" || (item.section === "working" && !draftRequiresReview(item)));

// A click that did not come from focusing the button itself, such as the E/S
// shortcut, returns focus to what the partner had focused in the row.
function focusedInRow(button: HTMLElement): HTMLElement | null {
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== button && button.closest("[data-inbox-row]")?.contains(active)
    ? active
    : null;
}

function snoozeLabel(item: InboxItem) {
  return item.disposition === "snoozed" && item.snoozed_until
    ? `Snoozed until ${snoozeDate.format(new Date(item.snoozed_until))}`
    : null;
}

const SAVED: Record<Exclude<Command["action"], "cover" | "snooze">, string> = {
  complete: "Marked done",
  done: "Marked done",
  reopen: "Reopened",
  undo_done: "Reopened",
  settle: "Hidden from inbox",
  unsettle: "Back in your inbox",
  unsnooze: "Back in your inbox",
  drop: "Dropped",
};
// A card covering one meeting's follow-ups for several people names up to three and counts the rest, unnamed ones too.
function coveredNames(covers: readonly Cover[]) {
  const names = [...new Set(covers.flatMap((entry) => (entry.record_name ? [entry.record_name] : [])))];
  const unnamed = covers.filter((entry) => !entry.record_name).length;
  if (!names.length || (names.length === 1 && !unnamed)) return null;
  if (!unnamed && names.length <= 3) return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const shown = names.slice(0, 2);
  return `${shown.join(", ")} and ${names.length + unnamed - shown.length} more`;
}
function coveredSummary(covers: readonly Cover[]) {
  const names = [...new Set(covers.flatMap((entry) => (entry.record_name ? [entry.record_name] : [])))];
  const unnamed = covers.filter((entry) => !entry.record_name).length;
  const list =
    names.length > 1 || (names.length === 1 && unnamed > 0)
      ? `${names.join(", ")}${unnamed ? ` and ${unnamed} more` : ""}`
      : null;
  return list ? `Covers ${covers.length} reminders · ${list}` : `Covers ${covers.length} reminders`;
}
// Names the people whose reminders did not save when the card lists people, else counts them.
function coverFailure(covers: readonly Cover[], results: readonly ItemResult[]) {
  const failed = covers.filter((_, index) => !results[index]?.ok);
  const saved = covers.length - failed.length;
  const names = coveredNames(covers) ? failed.flatMap((entry) => (entry.record_name ? [entry.record_name] : [])) : [];
  const rest =
    names.length === failed.length
      ? `Not saved: ${names.join(", ")}.`
      : `${failed.length} ${failed.length === 1 ? "wasn't" : "weren't"} saved.`;
  return saved ? `Saved ${saved} of ${covers.length}. ${rest}` : `None of the ${covers.length} reminders were saved.`;
}
const snoozedLabel = (until: string) => `Snoozed until ${callDate.format(new Date(until))}`;
function savedLabel(request: Command) {
  if (request.action === "cover")
    return request.change === "snooze" ? snoozedLabel(request.until) : SAVED[request.change];
  return request.action === "snooze" ? snoozedLabel(request.args.until) : SAVED[request.action];
}
const savedMessage = (label: string, items: readonly InboxItem[]) =>
  `${label}: ${items.length === 1 ? items[0]?.title : `${items.length} cards`}.`;
// An Undo stays offered only while the card is still the version this save produced.
function undoable(entry: Undo, items: readonly InboxItem[]) {
  if (!("mark" in entry)) return true;
  const card = items.find((item) => item.item_id === entry.mark.item_id);
  return card
    ? card.base_version === entry.mark.base_version &&
        card.source_state !== "working" &&
        (card.source_state === "done") === Boolean(entry.mark.completion)
    : Boolean(entry.mark.completion);
}

const cardTitle = ":is(h3 a, h3[tabindex])";
const rowControls = ":scope > button.home-done, :scope > .home-done > input, :scope > .inbox-actions > button";
const visibleRow = (node: HTMLElement) =>
  !node.closest("details:not([open]), [inert]") && node.getClientRects().length > 0;
const isEngineStep = (item: InboxItem) => item.engine_marks && item.source_type === "next_action";
const isDoneStep = (item: InboxItem) =>
  item.engine_marks && item.section === "done" && item.source_state === "done" && item.action_id !== null;
const canSnooze = (item: InboxItem) => !item.engine_marks || (item.section === "inbox" && markTarget(item.item_id));
function homeCardCue(item: InboxItem) {
  if (item.source_state === "failed") return "Didn't go through";
  if (item.source_state === "needs_attention" && item.kind_label === "Reply draft") return "Draft ready";
  return null;
}

/** A hyphenated word is one word, so a one-line cut never ends inside it. */
function keepWordsWhole(title: string): ReactNode {
  let at = 0;
  return title.split(/(\S+-\S+)/).map((part, index) => {
    const key = at;
    at += part.length;
    return index % 2 ? (
      <span key={key} className="home-whole-word">
        {part}
      </span>
    ) : (
      part
    );
  });
}

export function inboxRefusal(code: unknown): string {
  switch (code) {
    case "version_conflict":
      return "This card changed on the server. Dismiss and refresh before another action.";
    case "invalid_completion":
      return "This completion can no longer be undone. Refresh to review the task.";
    case "action_not_found":
      return "This task is no longer available. Refresh to review current work.";
    case "action_not_open":
      return "This task is no longer open. Refresh to review its current state.";
    case "partner_required":
    case "human_only_verb_requires_verified_partner":
    case "unattended_runner_authority_not_admitted":
      return "Sign in as a verified partner before changing this task.";
    case "invalid_action_id":
    case "invalid_base_version":
      return "This task could not be identified safely. Refresh before another action.";
    case "key_reuse":
      return "This request does not match its original attempt. Dismiss and refresh before another action.";
    default:
      return "The server did not confirm this change. Retry the same request or dismiss and refresh.";
  }
}
const message = (error: unknown) =>
  error instanceof Error ? error.message : "Result uncertain. Retry the same request.";
export function markHomeReady(host: HTMLElement) {
  if (host.dataset.homeReady) return;
  host.dataset.homeReady = "true";
  host.dispatchEvent(new Event("doctorcre:home-ready"));
}
type InboxProps = {
  client: InboxClient;
  docLinkRequest: DocLinkRequest | undefined;
  drafts: DraftEdits;
  actor?: "joe" | "dell" | null | undefined;
};
function PartnerAskCard({
  itemId,
  save,
  updated,
  openRecord,
}: {
  itemId: string;
  save: (busy: boolean) => void;
  updated: (remove: boolean) => void;
  openRecord?: ((opener: HTMLButtonElement) => void) | undefined;
}) {
  const exact = useQuery({
    queryKey: ["partner-ask", itemId],
    queryFn: ({ signal }) => readPartnerAskCard(itemId, signal),
  });
  const [editing, edit] = useState<"reply" | "make-step" | null>(null);
  const [error, setError] = useState("");
  const [existingStep, setExistingStep] = useState<string | null>(null);
  const [answer, setAnswer] = useState<Awaited<ReturnType<typeof savePartnerAsk>> | null>(null);
  const [saving, setSaving] = useState(false);
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null);
  const writing = useRef(false);
  if (exact.isPending) return <p role="status">Loading ask…</p>;
  if (exact.isError)
    return (
      <div className="inbox-actions">
        <p role="alert">{message(exact.error)}</p>
        <button type="button" onClick={() => void exact.refetch()}>
          Retry
        </button>
      </div>
    );
  const { item, ask, author } = exact.data;
  if ("proposalHref" in ask)
    return (
      <div className="home-partner-ask">
        <p>Proposal from {author}</p>
        <a className="inbox-source" href={ask.proposalHref}>
          Open proposal
        </a>
      </div>
    );
  const note = ask.source.kind === "note";
  const resolved = answer?.kind === "resolved" ? answer : null;
  const resolution = resolved?.receipt.resolution ?? ask.resolution;
  const hasRead = answer?.kind === "read" || ask.first_read_at !== null || resolution !== null;
  const record = askRecordUrl(ask.target);

  async function submit(action: AskAction) {
    if (writing.current || resolution || !navigator.onLine) return;
    writing.current = true;
    setSaving(true);
    save(true);
    setError("");
    setExistingStep(null);
    const fingerprint = JSON.stringify(action);
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, key: crypto.randomUUID() };
    try {
      const result = await savePartnerAsk(ask, action, attempt.current.key);
      attempt.current = null;
      if (result.kind === "open-step") {
        setError("You already have an open step on this record.");
        setExistingStep(result.nextStepId);
        return;
      }
      setAnswer(result);
      if (result.kind === "resolved") edit(null);
      updated(result.kind === "read" && !note);
    } catch (error) {
      setError(message(error));
    } finally {
      writing.current = false;
      setSaving(false);
      save(false);
    }
  }

  function submitEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const text = String(fields.get("text") ?? "").trim();
    if (!editing || !text) {
      setError("Enter the words you want to save.");
      return;
    }
    void submit(
      editing === "reply"
        ? { kind: "reply", summary: text }
        : { kind: "make-step", what: text, due_on: String(fields.get("due_on") ?? "") },
    );
  }

  return (
    <div className="home-partner-ask">
      <p>{note ? `Note from ${author}` : `Step assigned by ${author}`}</p>
      {openRecord && (
        <button
          id={`home-evidence-${itemId}`}
          type="button"
          aria-haspopup="dialog"
          disabled={saving}
          onClick={(event) => openRecord(event.currentTarget)}
        >
          Open record
        </button>
      )}
      <p>
        <a className="inbox-source" href={record}>
          {item.context_label ?? "Open record"}
        </a>
        {" · "}
        <a className="inbox-source" href={askResultUrl(ask.target, ask.source)}>
          {note ? "Open source note" : "Open assigned step"}
        </a>
      </p>
      {resolution ? (
        <p role="status">
          {resolved?.alreadyDecided
            ? resolution.kind === "reply"
              ? "A reply was already saved."
              : "A step was already saved."
            : resolution.kind === "reply"
              ? "Reply saved."
              : "Step saved."}{" "}
          <a className="inbox-source" href={askResultUrl(ask.target, resolution)}>
            {resolution.kind === "reply" ? "Open reply" : "Open step"}
          </a>
        </p>
      ) : (
        <div className="inbox-actions">
          {!hasRead && (
            <button type="button" disabled={saving} onClick={() => void submit({ kind: "read" })}>
              Mark read
            </button>
          )}
          {note && !editing && (
            <>
              <button type="button" disabled={saving} onClick={() => edit("reply")}>
                Reply
              </button>
              <button type="button" disabled={saving} onClick={() => edit("make-step")}>
                Make it my step
              </button>
            </>
          )}
        </div>
      )}
      {editing && (
        <form onSubmit={submitEdit}>
          <fieldset disabled={saving}>
            <label>
              {editing === "reply" ? "Reply" : "Step"}
              <textarea name="text" required maxLength={10_000} rows={3} />
            </label>
            {editing === "make-step" && (
              <label>
                Due date <input type="date" name="due_on" required />
              </label>
            )}
            <div className="inbox-actions">
              <button type="submit" className="inbox-primary">
                {editing === "reply" ? "Save reply" : "Save step"}
              </button>
              <button
                type="button"
                onClick={() => {
                  edit(null);
                  setError("");
                  setExistingStep(null);
                }}
              >
                Cancel
              </button>
            </div>
          </fieldset>
        </form>
      )}
      {saving && <p role="status">Saving…</p>}
      {error && (
        <p role="alert">
          {error}{" "}
          {existingStep && (
            <a className="inbox-source" href={askStepUrl(ask.target, existingStep)}>
              Open existing step
            </a>
          )}
        </p>
      )}
    </div>
  );
}

function Inbox({
  client,
  docLinkRequest,
  drafts,
  coverPartner,
  actor,
}: InboxProps & { coverPartner?: (() => void) | undefined }) {
  const route = useLocation();
  const home = route.pathname === "/";
  const engineHome = document.documentElement.hasAttribute("data-home-today-from-engine");
  const redesigned = home && engineHome;
  const partner = actor === "joe" ? "Dell" : actor === "dell" ? "Joe" : "partner";
  const [filter, setFilter] = useState<QueueFilter>("all");
  const recordPanel = useRef<ReturnType<typeof mountRecordPanel>>(null);
  const recordDialog = useRef<HTMLDialogElement>(null);
  const readHomeEvidence = useCallback(
    async (itemId: string, signal: AbortSignal) => {
      if (itemId.startsWith("partner_ask:")) {
        const { item, ask, author } = await readPartnerAskCard(itemId, signal);
        if ("proposalHref" in ask) return { title: item.title, content: <a href={ask.proposalHref}>Open proposal</a> };
        const note = ask.source.kind === "note";
        return {
          title: item.context_label ?? item.title,
          content: (
            <>
              <p>{note ? `Note from ${author}` : `Step assigned by ${author}`}</p>
              <blockquote>{sourceExcerptText(item.title)}</blockquote>
              <a href={askResultUrl(ask.target, ask.source)}>{note ? "Open source note" : "Open assigned step"}</a>
              <a href={askRecordUrl(ask.target)}>Open record</a>
            </>
          ),
        };
      }
      const result = await client.linkedReview.read(itemId, signal);
      if (result.state !== "active") return null;
      const review = await client.linkedReview.client.load(result.item, signal);
      return { title: result.item.title, content: <ReviewEvidence review={review} /> };
    },
    [client],
  );
  const { item_id: inboxItemId } = useParams();
  const item_id = home ? new URLSearchParams(route.search).get("card") || undefined : inboxItemId;
  const cache = useQueryClient();
  // Saves in flight, read synchronously; `saving` mirrors it so the refresh schedule pauses and resumes with it.
  const inFlight = useRef(new Set<Save>());
  const [saving, setSaving] = useState<ReadonlySet<Save>>(() => new Set());
  const mounted = useRef(true);
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => (home && engineHome ? readDashboard(signal) : client.read(signal)),
    // eslint-disable-next-line no-restricted-syntax -- One read per 60000ms while visible and online; paused during writes and cleared on unmount by Query.
    refetchInterval: () =>
      navigator.onLine && document.visibilityState === "visible" && !saving.size ? 60_000 : false,
  });
  const meetings = useQuery({
    queryKey: ["home-meetings"],
    queryFn: ({ signal }) => readMeetings(signal),
    enabled: home && engineHome,
    // eslint-disable-next-line no-restricted-syntax -- The calendar reads once a minute while visible and online.
    refetchInterval: () => (navigator.onLine && document.visibilityState === "visible" ? 60_000 : false),
  });
  const [meetingDay, setMeetingDay] = useState(() => day(new Date()));
  const deals = useHomeDeals(redesigned, meetingDay);
  const comingUpDates = useComingUpDates(redesigned, meetingDay);
  const todayTours = useTodayTours(redesigned, meetingDay);
  const [focusModal, setFocusModal] = useState<{ kind: FocusModalKind; source: "tile" | "item" } | null>(null);
  const [movesFilter, setMovesFilter] = useState<MovesFilter>("all");
  const [movesUnfolded, setMovesUnfolded] = useState(false);
  const [previewMovesUnfolded, setPreviewMovesUnfolded] = useState(false);
  const [attentionFilter, setAttentionFilter] = useState<AttentionFilter>("all");
  const [selectedAttentionId, setSelectedAttentionId] = useState<string | null>(null);
  const [selectedScheduleId, setSelectedScheduleId] = useState<string | null>(null);
  const modalOpener = useRef<HTMLElement | null>(null);
  const [handledMeetings, setHandledMeetings] = useState<ReadonlySet<string>>(() => new Set());
  const finishMeeting = useCallback((key: string, message: string) => {
    setHandledMeetings((handled) => new Set([...handled, key]));
    setNoticeAlert(false);
    setNotice(message);
  }, []);
  const meetingOutcomes = useMeetingOutcomes(meetings.data, meetingDay, handledMeetings);
  const scheduleModalRows = useMeetingRows(meetings.data, meetingDay);
  useEffect(() => {
    if (!redesigned) return;
    const refreshes = new Map<string, "reading" | "queued">();
    const unmount = liveTileKeys.map(([key, keyForDay]) =>
      mountLiveRefresh(document, [key], async (notice) => {
        const today = day(new Date());
        if (key === "home-tours" && (!notice || notice.topic === "day")) setMeetingDay(today);

        const filters = { queryKey: keyForDay?.(today) ?? [key], exact: true, type: "active" } as const;
        const active = cache.getQueryCache().find(filters);
        if (!active) return;

        const { queryHash } = active;
        if (refreshes.has(queryHash)) {
          refreshes.set(queryHash, "queued");
          return;
        }
        try {
          // eslint-disable-next-line no-restricted-syntax -- Only a new notice queues a follow-up after an active read.
          do {
            refreshes.set(queryHash, cache.isFetching(filters) ? "queued" : "reading");
            await cache.invalidateQueries(filters, { cancelRefetch: false });
          } while (refreshes.get(queryHash) === "queued");
        } finally {
          refreshes.delete(queryHash);
        }
      }),
    );
    return () => {
      for (const unsubscribe of unmount) unsubscribe();
      refreshes.clear();
    };
  }, [cache, redesigned]);
  useEffect(() => {
    const host = document.getElementById("homeRoot");
    if (home && !query.isPending && host) markHomeReady(host);
  }, [home, query.isPending]);
  async function updateAfterSave(snapshot?: InboxSnapshot | null, updates: readonly InboxItem[] = []) {
    if (snapshot && "grouped" in snapshot) return;
    if (query.data && "grouped" in query.data) {
      // A newer read replaces one that started before this save landed.
      await query.refetch();
      return;
    }
    if (!snapshot && !updates.length) return;
    cache.setQueryData<Snapshot>(
      queryKey,
      (current) =>
        snapshot ??
        (current && {
          ...current,
          items: current.items.map((item) => updates.find((next) => next.item_id === item.item_id) ?? item),
        }),
      { updatedAt: query.dataUpdatedAt },
    );
  }
  const [reviewing, setReviewing] = useState<InboxItem | null>(null);
  // After a save from the open item: a card with decisions left stays open, else the row after it in its tile opens.
  function moveOn(saved: InboxItem) {
    if (!home) {
      setReviewing(null);
      return null;
    }
    const snapshot = dashboardCards(cache.getQueryData<Snapshot>(queryKey)?.items ?? [], day(new Date()));
    const group = tileOf(saved);
    const live =
      redesigned && group === "reminders"
        ? filterMoves(snapshot.reminders, movesFilter, movesUnfolded)
        : snapshot[group].filter((item) => !redesigned || group !== "inbox" || inQueue(item, filter));
    const kept = live.find((item) => cardKey(item) === cardKey(saved));
    const at = queue.findIndex((item) => cardKey(item) === cardKey(saved));
    const following = [...queue.slice(at + 1), ...queue.slice(0, Math.max(at, 0)).reverse()];
    const next =
      kept ??
      following.map((row) => live.find((item) => cardKey(item) === cardKey(row))).find(Boolean) ??
      live[0] ??
      null;
    setReviewing(next);
    if (redesigned && !next && focusModal?.source === "item") {
      setFocusModal(null);
    }
    return kept ?? null;
  }
  const reviewFocus = useRef<{
    opener: HTMLElement;
    tile: Element | null;
    preceding: Set<HTMLElement>;
    scrollY: number;
  }>(null);
  // Below three columns an opened item covers the screen, and Back returns to the list where it was.
  const stacked = useStacked();
  const covering = home && stacked;
  const [switchingBlocked, blockSwitching] = useState(false);
  const openedLink = useRef<string | null>(null);
  useLayoutEffect(() => {
    const focus = reviewFocus.current;
    if (reviewing || focusModal || !focus) return;
    const { opener, preceding } = focus;
    const tile = focus.tile?.isConnected ? focus.tile : null;
    const links = Array.from(tile?.querySelectorAll<HTMLElement>(`[data-inbox-row] ${cardTitle}`) ?? []).filter(
      visibleRow,
    );
    const target = visibleRow(opener)
      ? opener
      : (links.find((link) => !preceding.has(link)) ??
        links.at(-1) ??
        Array.from(root.current?.querySelectorAll<HTMLElement>(`[data-inbox-row] ${cardTitle}`) ?? []).find(
          visibleRow,
        ) ??
        tile?.querySelector<HTMLElement>("h2") ??
        root.current?.querySelector<HTMLElement>(".home-slice h2"));
    (target || root.current)?.focus({ preventScroll: true });
    if (covering) scrollTo({ top: focus.scrollY });
    reviewFocus.current = null;
  }, [reviewing, focusModal, covering]);
  useLayoutEffect(() => {
    if (focusModal || reviewFocus.current) return;
    const opener = modalOpener.current;
    if (!opener) return;
    modalOpener.current = null;
    if (opener.isConnected) opener.focus({ preventScroll: true });
  }, [focusModal]);
  const [selected, select] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<Pending | null>(null);
  const busy = saving.has("card");
  function beginSave(save: Save) {
    const alone = !inFlight.current.size;
    inFlight.current.add(save);
    setSaving(new Set(inFlight.current));
    // A read running during another save is that save's own follow-up; cancelling it would strand its result.
    return alone ? cache.cancelQueries({ queryKey }) : Promise.resolve();
  }
  function endSave(save: Save) {
    inFlight.current.delete(save);
    setSaving(new Set(inFlight.current));
  }
  const [notice, setNotice] = useState("");
  const [noticeAlert, setNoticeAlert] = useState(false);
  const showNotice = useCallback((text: string, alert = false) => {
    setNoticeAlert(alert);
    setNotice(text);
  }, []);
  const [failures, setFailures] = useState<ItemResult[]>([]);
  const [undo, setUndo] = useState<Undo[]>([]);
  const automaticUndoKeys = useRef(new Map<string, string>());
  async function undoAutomatic(item: InboxItem) {
    if (!item.automaticResolution || inFlight.current.size) return;
    const key = automaticUndoKeys.current.get(item.item_id) ?? crypto.randomUUID();
    automaticUndoKeys.current.set(item.item_id, key);
    blockSwitching(true);
    await beginSave("review");
    try {
      const result = await undoAutomaticCompletion(item.automaticResolution, key);
      automaticUndoKeys.current.delete(item.item_id);
      setReviewing(null);
      if (redesigned && focusModal?.source === "item") setFocusModal(null);
      await query.refetch();
      showNotice(
        result === "open" ? "Step reopened." : "This completion changed. Check the latest steps.",
        result === "changed",
      );
    } catch {
      showNotice("Could not confirm Undo. Check outcome.", true);
    } finally {
      endSave("review");
      blockSwitching(false);
    }
  }
  const [dropping, setDropping] = useState<{ item: InboxItem; opener: HTMLButtonElement } | null>(null);
  function saveCovers(item: InboxItem, change: Parameters<typeof coverCommand>[1]) {
    if (pending) return showNotice("Resolve or dismiss the previous request before starting another.");
    try {
      if (item.covers) void run({ request: coverCommand(item.covers, change), before: [item] });
    } catch (error) {
      showNotice(message(error), true);
    }
  }
  function finish(item: InboxItem, action: "done" | "complete") {
    if (item.covers) saveCovers(item, { change: "complete" });
    else act(action, [item]);
  }
  async function changeStepItem(item: InboxItem, id: string, completed: boolean) {
    if (!actor || !item.action_id || inFlight.current.size || pending || !navigator.onLine) return;
    await beginSave("card");
    showNotice("");
    try {
      const result = await saveHomeStepItem(actor, item.action_id, id, item.action_version, completed);
      let message = result.message;
      if (result.refresh) {
        const fresh = await query.refetch();
        if (fresh.isError) message = "Could not refresh this step. Reload Home to see the latest progress.";
      }
      if (mounted.current) showNotice(message, Boolean(message));
    } catch {
      if (mounted.current) showNotice("Could not confirm this item changed. Try again.", true);
    } finally {
      endSave("card");
    }
  }
  const [snooze, setSnooze] = useState<SnoozePreview | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const root = useRef<HTMLElement>(null);
  const gesture = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const host = root.current;
    if (!host) return;
    let unbind: (() => void) | undefined;
    let gone = false;
    // The menu opens on a long press or right-click, never on first paint, so it loads after.
    void import("../card-quick-menu")
      .then(({ bindCardQuickMenu }) => {
        if (gone) return;
        unbind = bindCardQuickMenu(host, {
          card: "[data-inbox-row]",
          // An open review is for reading and copying.
          exclude: ".home-inline-review",
          name: (row) => row.querySelector("h3")?.textContent ?? "",
          actions: (row) => {
            // Only the row's own buttons: an open review card has actions of its own.
            const buttons = Array.from(row.querySelectorAll<HTMLInputElement | HTMLButtonElement>(rowControls))
              .filter((button) => !button.disabled)
              .map((button) => ({
                label: button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "",
                control: button,
              }));
            const title = row.querySelector<HTMLElement>("h3 a");
            return buttons.length || !title ? buttons : [{ label: "Open", control: title }];
          },
          focusTarget: (row) =>
            row.querySelector<HTMLElement>("h3 a") ??
            Array.from(row.querySelectorAll<HTMLInputElement | HTMLButtonElement>(rowControls)).find(
              (button) => !button.disabled,
            ) ??
            null,
        });
      })
      // Without the menu every card still has its own buttons.
      .catch(() => {});
    return () => {
      gone = true;
      unbind?.();
    };
  }, []);
  useEffect(() => {
    mounted.current = true;
    let lastRefresh = -Infinity;
    const refresh = () => {
      if (home && engineHome) setMeetingDay(day(new Date()));
      if (
        !navigator.onLine ||
        document.visibilityState !== "visible" ||
        inFlight.current.size ||
        cache.getQueryState(queryKey)?.fetchStatus === "fetching" ||
        Date.now() - lastRefresh < 1000
      )
        return;
      lastRefresh = Date.now();
      void query.refetch({ cancelRefetch: false });
      if (home && engineHome) void meetings.refetch({ cancelRefetch: false });
    };
    const update = () => {
      setOnline(navigator.onLine);
      if (navigator.onLine) refresh();
    };
    // eslint-disable-next-line no-restricted-syntax -- At most one read per 1000ms only on focus; overlapping reads and writes suppress it.
    addEventListener("focus", refresh);
    // eslint-disable-next-line no-restricted-syntax -- At most one read per 1000ms only on visible return; hidden and offline views send none.
    document.addEventListener("visibilitychange", refresh);
    // eslint-disable-next-line no-restricted-syntax -- At most one read per 1000ms only on reconnect; never runs a mutation.
    addEventListener("online", update);
    addEventListener("offline", update);
    return () => {
      mounted.current = false;
      removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      removeEventListener("online", update);
      removeEventListener("offline", update);
    };
  }, [cache, engineHome, home, meetings.refetch, query.refetch]);
  const undoNotice = useRef("");
  const toastUndo = useRef<(entry: Undo) => void>(() => {});
  const toast = useRef<HTMLElement | null>(null);
  function confirmSave(text: string, entry?: Undo) {
    setNotice("");
    toast.current = showToast(text, entry ? { onUndo: () => toastUndo.current(entry) } : {});
  }
  useEffect(() => {
    if (!undo.length) return;
    // eslint-disable-next-line no-restricted-syntax -- One Undo window, restarted by each save and cleared on unmount.
    const timer = window.setTimeout(() => {
      setUndo([]);
      setNotice((current) => (current === undoNotice.current ? "" : current));
    }, UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [undo]);
  useEffect(() => {
    if (!home || !engineHome) return;
    let timer: number;
    function updateDay() {
      setMeetingDay(day(new Date()));
      // Central midnight falls on a UTC minute boundary, even across DST.
      // eslint-disable-next-line no-restricted-syntax -- One local clock timer, cleared on leaving Home.
      timer = window.setTimeout(updateDay, 60_000 - (Date.now() % 60_000));
    }
    updateDay();
    return () => window.clearTimeout(timer);
  }, [engineHome, home]);
  const snoozeOpener = useRef<HTMLElement | null>(null);
  const [snoozeCancelled, setSnoozeCancelled] = useState(0);
  function openSnooze(items: readonly InboxItem[]) {
    setSnooze({ items, error: "" });
  }
  function cancelSnooze() {
    setSnooze(null);
    setSnoozeCancelled((value) => value + 1);
  }
  useLayoutEffect(() => {
    if (snoozeCancelled) snoozeOpener.current?.focus();
  }, [snoozeCancelled]);
  const [focusTargets, setFocusTargets] = useState<string[] | null>(null);
  function focusRow(preferred: string[] = []) {
    setFocusTargets([...preferred]);
  }
  useLayoutEffect(() => {
    if (!focusTargets) return;
    const links = Array.from(root.current?.querySelectorAll<HTMLElement>(`[data-inbox-row] ${cardTitle}`) || []).filter(
      visibleRow,
    );
    const target =
      focusTargets
        .map((id) => links.find((node) => node.closest<HTMLElement>("[data-inbox-row]")?.dataset.inboxRow === id))
        .find(Boolean) ||
      links[0] ||
      root.current?.querySelector<HTMLElement>(".home-slice h2, .inbox-header button") ||
      root.current;
    target?.focus();
    target?.scrollIntoView({ block: "center" });
  }, [focusTargets]);
  async function run(operation: Pending) {
    if (inFlight.current.has("card")) return;
    setPending(operation);
    if (!navigator.onLine) {
      showNotice("Offline. No change was sent. Reconnect and retry the same request.", true);
      return;
    }
    const visible = Array.from(root.current?.querySelectorAll<HTMLElement>("[data-inbox-row]") || [])
      .filter(visibleRow)
      .map((node) => node.dataset.inboxRow || "");
    const index = visible.indexOf(operation.before[0]?.item_id || "");
    const neighbours = [
      ...visible.slice(index + 1),
      ...visible.slice(0, index).reverse(),
      ...visible.slice(index, index + 1),
    ];
    const cancelled = beginSave("card");
    showNotice("Waiting for server confirmation…");
    try {
      await cancelled;
      if (!mounted.current) return;
      const readback = operation.before.some((item) => item.knowledgeReviewUrl)
        ? async () => {
            const { data } = await query.refetch({ throwOnError: true });
            if (!data) throw Error("Inbox unavailable. Refresh to check your change.");
            return data;
          }
        : undefined;
      const results = await client.run(operation.request, readback);
      if (!mounted.current) return;
      if (operation.request.action === "cover") {
        const saved = results.filter((result) => result.ok).length;
        const snapshot = results.find((result) => result.snapshot)?.snapshot;
        if (snapshot) await updateAfterSave(snapshot);
        else await query.refetch();
        if (!mounted.current) return;
        setFailures([]);
        setUndo([]);
        if (saved === results.length) {
          if (reviewing && operation.before.some((item) => item.item_id === reviewing.item_id)) moveOn(reviewing);
          // No Undo: it could restore only some of the covered steps.
          confirmSave(savedMessage(savedLabel(operation.request), operation.before));
          setPending(null);
        } else showNotice(coverFailure(operation.request.covers, results), true);
        focusRow(neighbours);
        return;
      }
      const successes = results.filter((result) => result.ok);
      if (successes.length && operation.request.action === "drop" && operation.request.target.kind === "draft")
        drafts.engine.write(operation.request.target.id, null);
      const saved = successes.flatMap((result) => (result.item ? [result.item] : []));
      const changed = results.flatMap((result) => (!result.ok && result.current_item ? [result.current_item] : []));
      const updates = [...saved, ...changed];
      const failed = results.filter((result) => !result.ok && !result.current_item);
      await updateAfterSave(results.find((result) => result.snapshot)?.snapshot, updates);
      if (!mounted.current) return;
      if (reviewing && successes.some((result) => result.item_id === reviewing.item_id)) moveOn(reviewing);
      setFailures(failed);
      select(new Set(failed.map((result) => result.item_id)));
      const fresh = operation.undoing
        ? []
        : results.flatMap<Undo>((result) => {
            if (!result.ok) return [];
            const { item, undo } = result;
            const previous = operation.before.find((before) => before.item_id === result.item_id);
            if (undo && previous)
              return [{ mark: undo, items: [{ ...(item ?? previous), base_version: undo.base_version }] }];
            if (!item || operation.request.action === "drop") return [];
            if (operation.request.action === "complete")
              return result.receipt && (home || !item.undo_completion)
                ? [{ action: "reopen", items: [item], receipt: result.receipt }]
                : [];
            return previous
              ? [
                  {
                    action:
                      previous.disposition === "settled"
                        ? "settle"
                        : previous.disposition === "snoozed"
                          ? "snooze"
                          : "unsettle",
                    items: [item],
                    ...(previous.snoozed_until ? { until: previous.snoozed_until } : {}),
                  },
                ]
              : [];
          });
      const settled = successes.length > 0 && !failed.length && !changed.length;
      const otherUndo = operation.undoing && undo.some((entry) => entry.items !== operation.before);
      // One card's save is confirmed at the bottom; a multi-card save keeps an Undo per card here.
      if (settled && fresh.length <= 1 && !otherUndo) {
        confirmSave(
          operation.undoing ? "Undone." : savedMessage(savedLabel(operation.request), operation.before),
          fresh[0],
        );
        if (!operation.undoing) setUndo([]);
        setPending(null);
        focusRow(operation.undoing ? operation.before.map((item) => item.item_id) : neighbours);
        return;
      }
      if ((successes.length || changed.length) && !operation.undoing) {
        setUndo((entries) => [
          ...entries.filter(
            (entry) =>
              !results.some((result) => result.ok && result.item_id === entry.items[0]?.item_id) &&
              !changed.some((item) => item.item_id === entry.items[0]?.item_id),
          ),
          ...fresh,
        ]);
      }
      const completion =
        operation.request.action === "complete" ? saved.map((item) => `Marked done: ${item.title}.`).join(" ") : "";
      const outcome =
        operation.request.action === "drop" && successes.length
          ? "Dropped."
          : `${completion} ${successes.length + changed.length} confirmed. ${changed.length ? `${changed.length} changed again after confirmation. Showing the latest state. Undo is unavailable for those cards. ` : ""}${failed.length ? `${failed.length} failed or uncertain. Kept for review.` : successes.length ? (operation.undoing ? "Undone." : "You can undo this change.") : ""}`;
      showNotice(outcome, failed.length > 0);
      if (outcome.endsWith("You can undo this change.")) undoNotice.current = outcome;
      if (!failed.length) setPending(null);
      focusRow(operation.undoing ? operation.before.map((item) => item.item_id) : neighbours);
    } catch (error) {
      if (!mounted.current) return;
      const code =
        error &&
        typeof error === "object" &&
        "payload" in error &&
        error.payload &&
        typeof error.payload === "object" &&
        "error" in error.payload
          ? error.payload.error
          : null;
      if (
        typeof code === "string" &&
        [
          "version_conflict",
          "invalid_completion",
          "action_not_open",
          "action_not_found",
          "home_item_not_found",
          "invalid_snooze_time",
          "home_routing_changed",
          "step_ended",
          "step_open",
          "open_step_exists",
          "invalid_field_value",
          "already_decided",
          "draft_changed",
          "not_found",
        ].includes(code)
      ) {
        setPending(null);
        if (code === "home_routing_changed") {
          showNotice("Home changed. Refreshing your inbox.", true);
        } else if (code === "open_step_exists") {
          showNotice(openStepRefusal, true);
        } else if (code === "invalid_field_value" && operation.request.action === "drop") {
          showNotice("This card can't be dropped. Nothing was saved.", true);
        } else if (
          ("engine_marks" in operation.request && operation.request.engine_marks) ||
          operation.request.action === "drop"
        ) {
          showNotice(
            code === "invalid_snooze_time"
              ? "That snooze time has passed. Choose a new time."
              : "This card changed. Refreshing your inbox. Your change was not saved.",
            true,
          );
        } else {
          showNotice(`This task changed. ${inboxRefusal(code)} Nothing was overwritten.`, true);
        }
        void query.refetch();
        focusRow(code === "invalid_field_value" ? [operation.before[0]?.item_id ?? ""] : neighbours);
      } else
        showNotice(
          `Result uncertain. ${typeof code === "string" ? inboxRefusal(code) : message(error)} Retry the same request.`,
          true,
        );
    } finally {
      endSave("card");
    }
  }
  function act(
    action: Action | "complete" | "reopen",
    items: readonly InboxItem[],
    until?: string,
    undoing = false,
    receipt?: TaskReceipt,
  ) {
    if (pending) {
      showNotice("Resolve or dismiss the previous request before starting another.");
      return;
    }
    const first = items[0];
    if (!first) return;
    try {
      void run({
        request:
          action === "complete" || action === "reopen"
            ? taskCommand(action, first, receipt)
            : command(action, items, until),
        before: items,
        ...(undoing ? { undoing: true as const } : {}),
      });
    } catch (error) {
      showNotice(message(error), true);
    }
  }
  const items = query.data?.items ?? EMPTY_ITEMS;
  const today = day(new Date(query.dataUpdatedAt || Date.now()));
  const pinnedTile = reviewing && tileOf(reviewing);
  const tiles = useMemo(() => {
    const placed = dashboardCards(items, today);
    for (const tile of ["reminders", "inbox", "waiting"] as const)
      if (reviewing && tile !== pinnedTile)
        placed[tile] = placed[tile].filter((item) => cardKey(item) !== cardKey(reviewing));
    return placed;
  }, [items, today, reviewing, pinnedTile]);
  const drawn = {
    reminders: useTileRows(tiles.reminders, pinnedTile === "reminders" ? reviewing : null, true),
    inbox: useTileRows(tiles.inbox, pinnedTile === "inbox" ? reviewing : null),
    waiting: useTileRows(tiles.waiting, pinnedTile === "waiting" ? reviewing : null),
  };
  const attentionSweep = query.data && "attentionSweep" in query.data ? query.data.attentionSweep : undefined;
  const homeLoaded = query.data != null;
  useHomeTabBadge(home, homeLoaded ? tiles.reminders.length + tiles.inbox.length : null);
  // The open item's tile as drawn, which Next and moving on after a save walk.
  const triage = drawn.inbox.filter((item) => inQueue(item, filter));
  const queue = pinnedTile
    ? redesigned && pinnedTile === "reminders"
      ? filterMoves(drawn.reminders, movesFilter, movesUnfolded)
      : drawn[pinnedTile].filter((item) => !redesigned || pinnedTile !== "inbox" || inQueue(item, filter))
    : [];
  function position(open: InboxItem) {
    const at = queue.findIndex((item) => cardKey(item) === cardKey(open));
    if (at < 0) return undefined;
    const next = queue[at + 1] ?? (at > 0 ? queue[0] : undefined);
    return { at: at + 1, of: queue.length, next: next && !openingLocked ? () => setReviewing(next) : undefined };
  }
  const finishedElsewhere =
    home &&
    reviewing !== null &&
    !items.some((item) => item.item_id === reviewing.item_id && !["done", "settled"].includes(item.section));
  const availableUndo = undo.filter((entry) => undoable(entry, items));
  function undoChange(previous: Undo) {
    setUndo((entries) => entries.filter((entry) => entry !== previous));
    const change = "mark" in previous ? restoreMark(previous.mark) : previous;
    act(change.action, previous.items, change.until, true, "receipt" in change ? change.receipt : undefined);
  }
  // Like the top-notice Undo, the toast's waits while another save is in flight or unresolved.
  const undoLocked = busy || !!pending;
  useEffect(() => {
    const button = toast.current?.querySelector<HTMLButtonElement>(".receipt-undo");
    if (button) button.disabled = undoLocked;
  });
  toastUndo.current = (entry) =>
    undoable(entry, items)
      ? undoChange(entry)
      : showNotice("This card changed after the save. Undo is unavailable; nothing was changed.", true);
  const placed = shelves(items, item_id);
  const visibleShelves = (["working", "held", "done", "snoozed", "settled"] as const).filter(
    (shelf) => shelf !== "settled" || !query.data?.engine_marks,
  );
  const picked = items.filter((item) => selected.has(item.item_id) && canSnooze(item));
  const openingLocked = busy || !!pending || switchingBlocked || !!dropping || !!snooze;
  const closeFocusModal = useCallback(() => {
    if (switchingBlocked) return;
    setFocusModal(null);
    setReviewing(null);
    setFilter("all");
    setMovesFilter("all");
    setAttentionFilter("all");
    setMovesUnfolded(false);
  }, [switchingBlocked]);
  const openFocusModal = useCallback(
    (kind: FocusModalKind, opener: HTMLElement | null) => {
      if (openingLocked) return;
      modalOpener.current = opener;
      reviewFocus.current = null;
      setFocusModal({ kind, source: "tile" });
      if (kind === "queue") {
        setFilter("all");
        setReviewing(!stacked ? (drawn.inbox[0] ?? null) : null);
      } else if (kind === "waiting") {
        setReviewing(!stacked ? (drawn.waiting[0] ?? null) : null);
      } else if (kind === "moves") {
        setMovesFilter("all");
        setMovesUnfolded(previewMovesUnfolded);
        setReviewing(null);
      } else if (kind === "attention") {
        setAttentionFilter("all");
        setReviewing(null);
        setSelectedAttentionId(!stacked ? (deals.data?.attention[0]?.id ?? null) : null);
      } else if (kind === "schedule") {
        setReviewing(null);
        setSelectedScheduleId(!stacked ? (scheduleModalRows[0]?.id ?? null) : null);
      } else {
        setReviewing(null);
      }
    },
    [deals.data, drawn.inbox, drawn.waiting, openingLocked, previewMovesUnfolded, scheduleModalRows, stacked],
  );
  const openCard = useCallback(
    (item: InboxItem, opener: HTMLElement | null) => {
      if (opener && !focusModal) {
        const tile = opener.closest(".home-slice");
        const links = Array.from(tile?.querySelectorAll<HTMLElement>(`[data-inbox-row] ${cardTitle}`) ?? []);
        const index = links.findIndex(
          (link) => link.closest("[data-inbox-row]") === opener.closest("[data-inbox-row]"),
        );
        reviewFocus.current = { opener, tile, preceding: new Set(links.slice(0, Math.max(0, index))), scrollY };
      }
      if (redesigned) {
        const itemTile = tileOf(item);
        if (itemTile === "inbox" && !inQueue(item, filter)) setFilter("all");
        if (itemTile === "reminders") {
          const bucket = reminderBucket(item);
          if (bucket === "folded") {
            setMovesUnfolded(true);
            if (movesFilter !== "all" && movesFilter !== "late") setMovesFilter("all");
          } else if (movesFilter !== "all" && movesFilter !== bucket) {
            setMovesFilter("all");
          }
        }
        if (!focusModal) {
          const kind: FocusModalKind =
            itemTile === "reminders" ? "moves" : itemTile === "waiting" ? "waiting" : "queue";
          modalOpener.current = opener;
          setFocusModal({ kind, source: "item" });
        }
      }
      setReviewing(item);
    },
    [filter, focusModal, movesFilter, redesigned],
  );
  useLayoutEffect(() => {
    const item = placed.current;
    if (!home || !item?.engine_marks || openingLocked || openedLink.current === route.key) return;
    const opener = root.current?.querySelector<HTMLElement>(`[data-current="true"] ${cardTitle}`);
    if (!opener && !redesigned) return;
    openedLink.current = route.key;
    openCard(item, opener ?? root.current);
  }, [home, openCard, openingLocked, placed.current, redesigned, route.key]);
  function renderRow(item: InboxItem, options: { inModal?: boolean; renderReviewOnly?: boolean } = {}) {
    const { inModal = false, renderReviewOnly = false } = options;
    if (home && reviewing && cardKey(reviewing) === cardKey(item))
      item = reviewing.checklist
        ? (items.find((current) => cardKey(current) === cardKey(reviewing)) ?? reviewing)
        : reviewing;
    const covered = item.covers && coveredNames(item.covers);
    const primary =
      item.disposition === "settled" ? "Show in inbox" : item.disposition === "snoozed" ? "Wake" : "Hide from inbox";
    const markAction = item.engine_marks ? "unsnooze" : item.disposition === "inbox" ? "settle" : "unsettle";
    const snoozable = canSnooze(item);
    const waitingCard = isWaitingCard(item);
    const wakeable =
      home && item.disposition !== "snoozed"
        ? false
        : item.engine_marks
          ? item.section === "snoozed" && markTarget(item.item_id)
          : item.source_state !== "working";
    const tourDone = item.engine_marks && item.home_mark_drop && item.kind_label === "Tour feedback" && snoozable;
    const completable =
      item.action_id !== null &&
      item.source_state === "needs_attention" &&
      (!item.engine_marks || item.section === "inbox");
    const droppable = dropTarget(item) !== null;
    const reopenable = item.engine_marks && item.section === "done" && item.undo_completion && item.action_id;
    const reviewLabel =
      item.engine_marks && item.section === "inbox" && hasEngineReview(item)
        ? item.kind_label === "Reply draft"
          ? "Review reply"
          : item.kind_label === "Call" || item.kind_label === "Suggestion"
            ? "Review suggestions"
            : null
        : null;
    const presentation = item.presentation;
    const namedAction = presentation?.primaryAction;
    const feedbackReview = namedAction === "Review feedback";
    const open = reviewing?.item_id === item.item_id;
    const checklist = item.checklist && (
      <StepChecklist
        checklist={item.checklist}
        disabled={waitingCard || busy || !!pending || !online || item.source_state !== "needs_attention" || !actor}
        change={(id, completed) => void changeStepItem(item, id, completed)}
      />
    );
    const reviewClient =
      reviewing &&
      (hasEngineReview(reviewing) || (reviewing.review_reference && reviewing.source_state === "needs_attention"))
        ? client.review
        : undefined;
    const activity =
      item.engine_marks && "source_activity" in item && object(item.source_activity) ? item.source_activity : null;
    const activityAt =
      typeof activity?.happened_at === "string" && Number.isFinite(Date.parse(activity.happened_at))
        ? activity.happened_at
        : null;
    const callAt = item.source_type === "capture_post_call_action" && activity?.kind === "call" ? activityAt : null;
    const emailAt =
      item.source_type === "email_proposal" && item.section !== "done" && activity?.kind === "email"
        ? activityAt
        : null;
    const callContact = typeof activity?.contact === "string" ? activity.contact.trim() : "";
    const deal = item.deal_id ? `/deals?deal=${encodeURIComponent(item.deal_id)}` : null;
    const recordedSource = recordRoutes.source(item);
    const checklistUrl = namedAction === "Open checklist item" ? recordRoutes.checklist(item) : null;
    const directUrl =
      item.knowledgeReviewUrl ??
      (home ? null : (checklistUrl ?? (isEngineStep(item) && !isDoneStep(item) ? recordedSource : null)));
    const canOpen = home || Boolean(presentation) || isDoneStep(item) || !isEngineStep(item) || directUrl !== null;
    function openDetails(opener: HTMLElement) {
      if (directUrl) location.assign(directUrl);
      else openCard(item, opener);
    }
    const recordedUrl = recordedSource ? new URL(recordedSource, "https://doctorcre.invalid") : null;
    const opensEditor = recordedUrl?.searchParams.get("focus") === "next-step" && !recordedUrl.searchParams.get("step");
    const source =
      checklistUrl ?? (isDoneStep(item) && isEngineStep(item) && opensEditor ? null : recordedSource) ?? deal;
    const sourcePage = source ? recordPages.get(new URL(source, "https://doctorcre.invalid").pathname) : null;
    const namedRecord = sourcePage === "deal" || sourcePage === "client" || sourcePage === "contact";
    const due = item.due_on && <time dateTime={item.due_on}>{cardDate.format(new Date(item.due_on))}</time>;
    const daysLate = home
      ? (item.days_late ?? 0)
      : item.section === "inbox" && item.action_id && item.engine_marks
        ? (item.days_late ?? lateDays(item.due_on, today))
        : 0;
    const dueCaption = daysLate ? `${daysLate} day${daysLate === 1 ? "" : "s"} late` : due && <>Due {due}</>;
    const delivery = draftDelivery(item);
    const reviewCue = draftRequiresReview(item) ? "Review reply again" : null;
    const cue = home && !delivery && !reviewCue ? homeCardCue(item) : null;
    const deliveryMark = delivery && <SendOutcomeBadge outcome={delivery.outcome} />;
    const legacyFailedReply =
      !item.engine_marks && item.source_type === "email_proposal" && item.source_state === "failed";
    const detail =
      snoozeLabel(item) ||
      reviewCue ||
      draftCardStatus(item) ||
      (item.section === "done" || (!item.engine_marks && item.auto_settled)
        ? completionLabel(item)
        : item.disposition === "settled"
          ? "Hidden from inbox by you"
          : item.source_state === "working"
            ? "Dr. CRE is working. You can come back to this."
            : item.source_state === "done"
              ? completionLabel(item)
              : item.source_state === "failed"
                ? home && !presentation && !legacyFailedReply && "Open the card to review the failed action."
                : !item.engine_marks && "Ready for your attention");
    const waitingOn =
      item.waiting_reason ??
      (item.waiting_on &&
        [
          item.waiting_on.identity.display_name && `Waiting for ${item.waiting_on.identity.display_name}`,
          item.waiting_on.reason,
        ]
          .filter(Boolean)
          .join(" · "));
    const returns =
      item.returns_at && !item.hold_until && !item.snoozed_until
        ? `Returns ${snoozeDate.format(new Date(item.returns_at))}`
        : null;
    const hold =
      item.hold_until &&
      `On hold until ${
        item.hold_until.length === 10
          ? cardDate.format(new Date(item.hold_until))
          : `${snoozeDate.format(new Date(item.hold_until))}`
      }`;
    const propertyFeedback =
      feedbackReview &&
      source &&
      sourcePage === "deal" &&
      new URL(source, "https://doctorcre.invalid").searchParams.has("property");
    const linkedRecord = source && (
      <a className="inbox-source" href={source}>
        {propertyFeedback
          ? "Open property"
          : sourcePage === "call"
            ? "Call summary"
            : (namedRecord && item.context_label) || `Open ${sourcePage}`}
      </a>
    );
    const titleLink = canOpen ? (
      <Link
        data-shortcut-open={home ? "" : undefined}
        aria-current={item_id === item.item_id ? "true" : undefined}
        aria-expanded={directUrl ? undefined : open}
        aria-disabled={openingLocked}
        to={
          directUrl ??
          (item.partnerAsk || item.automaticResolution
            ? `/?card=${encodeURIComponent(item.item_id)}`
            : recordRoutes.card(item.item_id))
        }
        reloadDocument={Boolean(directUrl)}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          if (openingLocked || !directUrl) event.preventDefault();
          if (!openingLocked && !directUrl) openCard(item, event.currentTarget);
        }}
      >
        {keepWordsWhole(item.title)}
      </Link>
    ) : (
      keepWordsWhole(item.title)
    );
    const snoozeButton = snoozable && (
      <button
        type="button"
        disabled={busy}
        onClick={(event) => {
          snoozeOpener.current = focusedInRow(event.currentTarget) ?? event.currentTarget;
          openSnooze([item]);
        }}
      >
        Snooze
      </button>
    );
    const dropButton = droppable && (
      <button
        type="button"
        disabled={busy || !!pending || !online}
        onClick={(event) => setDropping({ item, opener: event.currentTarget })}
      >
        Drop
      </button>
    );
    const tile = home ? tileOf(item) : null;
    const openEvidence = (opener: HTMLButtonElement) =>
      void recordPanel.current?.openBeside({ parent: { kind: "home_item", id: item.item_id } }, opener.id);
    // The pane's Mark done is the same save as the row's circle; a loaded review offers its own.
    const paneDone = tile === "reminders" && completable && !tourDone && !reviewClient && (
      <button type="button" className="inbox-primary" disabled={busy} onClick={() => finish(item, "complete")}>
        Mark done
      </button>
    );
    const edge =
      tile === "reminders" &&
      (daysLate
        ? `${daysLate} day${daysLate === 1 ? "" : "s"} late`
        : item.due_on === today
          ? "Today"
          : item.due_on && cardDate.format(new Date(item.due_on)));
    const repeats = tile === "reminders" && repeatsTitle(item.title, presentation?.why);
    const queueTag = redesigned && tile === "inbox" ? queueTagForItem(item, partner) : null;
    const line =
      tile === "waiting"
        ? [
            snoozeLabel(item) || hold || reviewCue || waitingOn || detail,
            returns,
            item.knowledgeReviewUrl && presentation?.why,
          ]
        : [
            item.repeatMark,
            covered ? null : item.context_label,
            queueTag ? null : cue,
            item.covers && `Covers ${item.covers.length} reminders`,
            covered,
            repeats || reviewCue ? detail : presentation?.why || detail,
            emailAt && `Received ${snoozeDate.format(new Date(emailAt))}`,
          ];
    const deepLinked = item_id === item.item_id && !open && (
      <>
        {!directUrl && linkedRecord}
        {item.source_type === "notification" && <HomeWatchDetail open_url={item.open_url} />}
        {item.open_url && !source && <p role="status">This link can't be opened here.</p>}
      </>
    );
    const idPrefix = inModal ? "modal-" : "";
    const titleId = `${idPrefix}home-title-${item.item_id}`;
    const reasonId = `${idPrefix}home-reason-${item.item_id}`;
    const previewReason = (
      delivery?.failure_reason
        ? [delivery.failure_reason, ...line.filter((entry) => entry !== delivery.failure_reason)]
        : line
    )
      .filter(Boolean)
      .join(" · ");
    const openedReason =
      tile === "reminders" || feedbackReview || isDoneStep(item) ? presentation?.why || previewReason : previewReason;
    const needsReviewElement = Boolean(reviewing && (renderReviewOnly || (!redesigned && open)));
    const reviewElement = needsReviewElement && reviewing && (
      <ReviewCard
        key={cardKey(reviewing)}
        item={reviewing.checklist ? item : reviewing}
        docLinkRequest={docLinkRequest}
        readOnly={waitingCard || finishedElsewhere}
        allowScheduleActions={!finishedElsewhere}
        {...(redesigned &&
          tile === "inbox" &&
          (item.item_id.startsWith("reply_draft:") || item.item_id.startsWith("suggestion:")) && {
            openItem: openEvidence,
          })}
        client={reviewClient}
        drafts={drafts}
        blockSwitching={blockSwitching}
        closeLabel={covering ? "Back" : undefined}
        close={() => {
          if (switchingBlocked) return;
          if (redesigned) {
            if (stacked && focusModal?.source === "tile") setReviewing(null);
            else closeFocusModal();
          } else {
            setReviewing(null);
          }
        }}
        finished={() => moveOn(reviewing)}
        position={home ? position(reviewing) : undefined}
        busy={(value) => (value ? void beginSave("review") : endSave("review"))}
        confirmed={async (current, receipt, snapshot, keepOpen) => {
          await updateAfterSave(snapshot, current ? [current] : []);
          if (!mounted.current) return;
          if (!current) {
            // A confirmed inbox read moves on in finished.
            if (!snapshot) setReviewing(null);
            return;
          }
          if (keepOpen) {
            setReviewing((open) => (open && cardKey(open) === cardKey(current) ? current : open));
            setFocusModal((modal) => {
              if (!modal) return modal;
              const nextTile = tileOf(current);
              if (modal.kind === "queue" && nextTile === "waiting") return { ...modal, kind: "waiting" };
              if (modal.kind === "waiting" && nextTile === "inbox") return { ...modal, kind: "queue" };
              return modal;
            });
          }
          if (receipt)
            confirmSave(savedMessage(SAVED.complete, [current]), { action: "reopen", items: [current], receipt });
        }}
      >
        {item.partnerAsk ? (
          <PartnerAskCard
            itemId={item.item_id}
            openRecord={redesigned ? openEvidence : undefined}
            save={(busy) => {
              blockSwitching(busy);
              if (busy) void beginSave("review");
              else endSave("review");
            }}
            updated={(remove) => {
              if (remove) {
                setReviewing(null);
                if (redesigned && focusModal?.source === "item") setFocusModal(null);
              }
              void query.refetch();
            }}
          />
        ) : (
          <>
            {finishedElsewhere && <p role="status">This card was finished elsewhere.</p>}
            {home && reviewClient && <p>{reviewing.title}</p>}
            {home && !waitingCard && !finishedElsewhere && (paneDone || snoozeButton || dropButton) && (
              <div className="inbox-actions">
                {paneDone}
                {snoozeButton}
                {/* A loaded review offers its own Drop for each decision. */}
                {!reviewClient && dropButton}
              </div>
            )}
            {home && waitingCard && wakeable && (
              <div className="inbox-actions">
                <button type="button" disabled={busy} onClick={() => act(markAction, [item])}>
                  {primary}
                </button>
              </div>
            )}
            {!finishedElsewhere && !item.engine_marks && due && <p>Due {due}</p>}
            {home
              ? openedReason && <p>{openedReason}</p>
              : presentation && (feedbackReview || isDoneStep(item)) && <p>{presentation.why}</p>}
            {home && item.covers && <p>{coveredSummary(item.covers)}</p>}
            {item.repeatMark && <p>{item.repeatMark}</p>}
            {!finishedElsewhere && checklist}
            {!finishedElsewhere && item.automaticResolution && (
              <div className="inbox-actions">
                <button
                  type="button"
                  disabled={saving.has("review") || !online}
                  onClick={() => void undoAutomatic(item)}
                >
                  {saving.has("review")
                    ? "Saving…"
                    : automaticUndoKeys.current.has(item.item_id)
                      ? "Check outcome"
                      : "Undo"}
                </button>
              </div>
            )}
            {isDoneStep(item) && <p>{completionLabel(item)}</p>}
            {linkedRecord}
            {!finishedElsewhere && tourDone && (
              <div className="inbox-actions">
                <button
                  type="button"
                  className="inbox-primary"
                  disabled={openingLocked}
                  onClick={() => {
                    if (redesigned && focusModal?.source === "item") closeFocusModal();
                    else setReviewing(null);
                    act("done", [item]);
                  }}
                >
                  Done
                </button>
              </div>
            )}
            {activity && !reviewClient && (
              <>
                {typeof activity.contact === "string" && <p>Call with {activity.contact}</p>}
                {activityAt && (
                  <p>
                    <time dateTime={activityAt}>{snoozeDate.format(new Date(activityAt))}</time>
                  </p>
                )}
                {typeof activity.summary === "string" && <p>{sourceExcerptText(activity.summary)}</p>}
                {typeof activity.quote === "string" && <blockquote>{sourceExcerptText(activity.quote)}</blockquote>}
              </>
            )}
            {deal && sourcePage !== "deal" && (
              <p>
                <a className="inbox-source" href={deal}>
                  {sourcePage === "call" && item.context_label ? item.context_label : "Open deal"}
                </a>
              </p>
            )}
            {!source && item.source_type !== "email_proposal" && <p>No linked record.</p>}
            {item.source_type === "email_proposal" && !reviewClient && (
              <p>The email and draft are unavailable for this card.</p>
            )}
            {item.source_type === "notification" && <HomeWatchDetail open_url={item.open_url} />}
          </>
        )}
      </ReviewCard>
    );
    if (renderReviewOnly) return reviewElement;
    return (
      <article
        key={cardKey(item)}
        className={
          presentation || isDoneStep(item)
            ? `inbox-row inbox-row-explained${redesigned && tile === "waiting" && !inModal ? " home-waiting-card" : ""}`
            : `inbox-row${redesigned && tile === "waiting" && !inModal ? " home-waiting-card" : ""}`
        }
        data-inbox-row={item.item_id}
        data-selected={(inModal && open) || undefined}
        aria-labelledby={home ? `${titleId} ${reasonId}` : undefined}
        data-shortcut-card={home ? "" : undefined}
        data-current={item_id === item.item_id || undefined}
        onTouchStart={(event) => {
          const touch = event.touches[0];
          if (touch) gesture.current = { x: touch.clientX, y: touch.clientY };
        }}
        onTouchEnd={(event) => {
          const touch = event.changedTouches[0],
            start = gesture.current;
          gesture.current = null;
          if (
            !touch ||
            !start ||
            Math.abs(touch.clientY - start.y) > 45 ||
            Math.abs(touch.clientX - start.x) < 90 ||
            busy ||
            (!redesigned && open)
          )
            return;
          if (touch.clientX > start.x && wakeable) act(markAction, [item]);
          else if (touch.clientX < start.x && snoozable) {
            snoozeOpener.current = event.currentTarget.querySelector("h3 a");
            openSnooze([item]);
          }
        }}
      >
        {home ? (
          <>
            {tile === "reminders" &&
              (completable || tourDone ? (
                redesigned ? (
                  <label className="home-done">
                    <input
                      type="checkbox"
                      aria-label="Mark done"
                      aria-describedby={titleId}
                      checked={false}
                      disabled={busy}
                      onChange={() => finish(item, tourDone ? "done" : "complete")}
                    />
                  </label>
                ) : (
                  <button
                    type="button"
                    className="home-done"
                    disabled={busy || open}
                    onClick={() => finish(item, tourDone ? "done" : "complete")}
                  >
                    <span className="sr-only">Mark done</span>
                  </button>
                )
              ) : (
                <span className="home-done" />
              ))}
            {queueTag && <span className={`home-tag home-tag-${queueTag.tone}`}>{queueTag.label}</span>}
            <div className="inbox-copy">
              <h3 id={titleId} tabIndex={canOpen ? undefined : -1}>
                {titleLink}
              </h3>
              <p id={reasonId} className="inbox-why">
                {deliveryMark}
                {previewReason}
              </p>
              {item.knowledgeReviewUrl && due && <p className="inbox-context">Due {due}</p>}
              {deepLinked}
              {(redesigned || !open) && checklist}
            </div>
            {edge && <span className={daysLate ? "home-edge home-late" : "home-edge"}>{edge}</span>}
            {(!open || tile === "waiting") && (
              <div className="inbox-actions">
                {tile !== "waiting" && snoozeButton}
                {tile !== "waiting" && dropButton}
                {tile === "waiting" && wakeable && (
                  <button type="button" disabled={busy} onClick={() => act(markAction, [item])}>
                    {primary}
                  </button>
                )}
              </div>
            )}
          </>
        ) : (
          <>
            <label className="inbox-select">
              <input
                type="checkbox"
                aria-label={`Select ${item.title}`}
                checked={selected.has(item.item_id)}
                disabled={busy || !!reviewing || !snoozable || item.source_state === "working" || !!item.covers}
                onChange={(event) =>
                  select((previous) => {
                    const next = new Set(previous);
                    if (event.target.checked) next.add(item.item_id);
                    else next.delete(item.item_id);
                    return next;
                  })
                }
              />
            </label>
            <div className="inbox-copy">
              <p className="inbox-meta">
                <span>{item.kind_label}</span>
                {!item.engine_marks && (
                  <span className={`inbox-badge inbox-${item.source_state}`}>
                    {item.source_state.replaceAll("_", " ")}
                  </span>
                )}
              </p>
              <h3
                className={presentation || open || item_id === item.item_id ? "inbox-title-expanded" : undefined}
                tabIndex={canOpen ? undefined : -1}
              >
                {titleLink}
              </h3>
              {covered && <p className="inbox-detail">{covered}</p>}
              {presentation && <p className="inbox-why">{presentation.why}</p>}
              {(item.context_label || due || item.covers) && (
                <p className="inbox-context">
                  {item.context_label}
                  {due && (
                    <>
                      {" "}
                      {item.context_label && "· "}
                      {dueCaption}
                    </>
                  )}
                  {item.covers && ` · Covers ${item.covers.length} reminders`}
                </p>
              )}
              {callAt && !presentation && (
                <p className="inbox-detail">
                  From your call{callContact && ` with ${callContact}`} on{" "}
                  <time dateTime={callAt}>{callDate.format(new Date(callAt))}</time>
                </p>
              )}
              {emailAt && (
                <p className="inbox-detail">
                  Received <time dateTime={emailAt}>{snoozeDate.format(new Date(emailAt))}</time>
                </p>
              )}
              {(delivery || detail || hold || waitingOn || returns || item.section === "held") && (
                <p className="inbox-detail">
                  {deliveryMark}
                  {[
                    delivery?.failure_reason,
                    waitingOn,
                    detail,
                    returns,
                    hold || (item.section === "held" && "On hold"),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              )}
              {deepLinked}
            </div>
            {(!waitingCard || wakeable) && (
              <div className="inbox-actions">
                {!waitingCard && presentation && !(open && namedAction === "Mark done") && (
                  <button
                    type="button"
                    className={open ? undefined : "inbox-primary"}
                    aria-expanded={directUrl || namedAction === "Mark done" ? undefined : open}
                    disabled={namedAction === "Mark done" ? busy || !completable : openingLocked}
                    onClick={(event) => {
                      if (namedAction === "Mark done") finish(item, "complete");
                      else openDetails(event.currentTarget);
                    }}
                  >
                    {namedAction}
                  </button>
                )}
                {!presentation && !waitingCard && canOpen && (
                  <button
                    type="button"
                    className={completable || tourDone || reviewLabel ? undefined : "inbox-primary"}
                    aria-expanded={directUrl ? undefined : open}
                    disabled={openingLocked}
                    onClick={(event) => openDetails(event.currentTarget)}
                  >
                    Open
                  </button>
                )}
                {!presentation && reviewLabel && (
                  <button
                    type="button"
                    className={open ? undefined : "inbox-primary"}
                    aria-expanded={open}
                    disabled={openingLocked}
                    onClick={(event) => openCard(item, event.currentTarget)}
                  >
                    {reviewLabel}
                  </button>
                )}
                {reopenable && !open && (
                  <button
                    type="button"
                    disabled={busy || !!pending}
                    onClick={() => act("reopen", [item], undefined, true)}
                  >
                    Undo
                  </button>
                )}
                {!presentation && (completable || tourDone) && !open && (
                  <button
                    type="button"
                    className="inbox-primary"
                    disabled={busy || open}
                    onClick={() => finish(item, tourDone ? "done" : "complete")}
                  >
                    {tourDone ? "Done" : "Mark done"}
                  </button>
                )}
                {legacyFailedReply && (
                  <p className="inbox-detail inbox-guidance">
                    This reply didn't send. Send it from your email, then press Hide from inbox.
                  </p>
                )}
                {wakeable && !open && (
                  <button type="button" disabled={busy} onClick={() => act(markAction, [item])}>
                    {primary}
                  </button>
                )}
                {!open && snoozeButton}
                {!open && dropButton}
              </div>
            )}
          </>
        )}
        {!redesigned && open && reviewElement}
      </article>
    );
  }
  const row = (item: InboxItem) => renderRow(item);
  const modalRow = (item: InboxItem) => renderRow(item, { inModal: true });
  const totalQueueCount = drawn.inbox.length + meetingOutcomes.length;
  const replyCount = drawn.inbox.filter((item) => inQueue(item, "reply")).length;
  const queuePreviewItems = drawn.inbox.slice(0, QUEUE_PREVIEW_LIMIT);
  const queuePreviewOutcomes = meetingOutcomes.slice(0, Math.max(0, QUEUE_PREVIEW_LIMIT - queuePreviewItems.length));
  const queueSummaryText = queueBreakdown(drawn.inbox, partner, meetingOutcomes.length);
  const movesStats = movesSummary(drawn.reminders);
  const activeMoves = drawn.reminders.filter((item) => reminderBucket(item) !== "folded");
  const foldedMoves = drawn.reminders.filter((item) => reminderBucket(item) === "folded");
  const previewMoves = activeMoves.slice(0, MOVES_PREVIEW_LIMIT);
  const previewMoveGroups = [
    {
      key: "late",
      label: "Overdue",
      isLate: true,
      rows: previewMoves.filter((item) => reminderBucket(item) === "late"),
    },
    {
      key: "today",
      label: "Today",
      isLate: false,
      rows: previewMoves.filter((item) => reminderBucket(item) === "today"),
    },
    {
      key: "no_date",
      label: "No date",
      isLate: false,
      rows: previewMoves.filter((item) => reminderBucket(item) === "no_date"),
    },
  ].filter((group) => group.rows.length > 0);
  const modalMovesItems = filterMoves(drawn.reminders, movesFilter, movesUnfolded);
  const modalMoveGroups = [
    {
      key: "late",
      label: "Overdue",
      isLate: true,
      rows: modalMovesItems.filter((item) => reminderBucket(item) === "late"),
    },
    {
      key: "today",
      label: "Today",
      isLate: false,
      rows: modalMovesItems.filter((item) => reminderBucket(item) === "today"),
    },
    {
      key: "no_date",
      label: "No date",
      isLate: false,
      rows: modalMovesItems.filter((item) => reminderBucket(item) === "no_date"),
    },
    {
      key: "folded",
      label: "More than two weeks late",
      isLate: true,
      rows: modalMovesItems.filter((item) => reminderBucket(item) === "folded"),
    },
  ].filter((group) => group.rows.length > 0);
  const calendarDayUrl = `/calendar?${new URLSearchParams({ view: "day", d: meetingDay })}`;
  const scheduleNow = Date.now();
  const activeScheduleRow =
    scheduleModalRows.find((entry) => entry.id === selectedScheduleId) ??
    (!stacked ? scheduleModalRows[0] : null) ??
    null;
  const filteredAttention = (deals.data?.attention ?? []).filter((deal) => {
    if (attentionFilter === "missing") return deal.missingNextStep;
    if (attentionFilter === "attention") return !deal.missingNextStep;
    return true;
  });
  const activeAttentionDeal =
    filteredAttention.find((deal) => deal.id === selectedAttentionId) ??
    (!stacked ? filteredAttention[0] : null) ??
    null;
  const noticeBanner = notice ? (
    <div className="inbox-notice" role={noticeAlert ? "alert" : "status"}>
      <p>{notice}</p>
      {failures.map(
        (result) =>
          !result.ok && (
            <p key={result.item_id}>
              {items.find((item) => item.item_id === result.item_id)?.title || result.item_id} ·{" "}
              {inboxRefusal(result.error)}
            </p>
          ),
      )}
      {pending && (
        <>
          <button type="button" disabled={busy || !online} onClick={() => void run(pending)}>
            {pending.request.action === "cover" ? "Retry the rest" : "Retry same request"}
          </button>
          <button
            type="button"
            disabled={busy || (redesigned ? switchingBlocked : !!reviewing)}
            onClick={() => {
              setPending(null);
              setFailures([]);
              showNotice("Request dismissed. Refresh to check canonical state before another action.");
              void query.refetch();
            }}
          >
            Dismiss and refresh
          </button>
        </>
      )}
      {!pending &&
        availableUndo.map((previous) => (
          <button
            type="button"
            key={previous.items[0]?.item_id}
            disabled={busy || (redesigned ? switchingBlocked : !!reviewing)}
            onClick={() => undoChange(previous)}
          >
            {availableUndo.length === 1 ? "Undo" : `Undo ${previous.items[0]?.title}`}
          </button>
        ))}
    </div>
  ) : null;
  const coverButton = coverPartner && (
    <button
      className="home-cover-entry"
      type="button"
      disabled={openingLocked || !!reviewing || !!focusModal}
      onClick={coverPartner}
    >
      Cover {partner}
    </button>
  );
  function renderFocusModal() {
    if (!redesigned || !focusModal) return null;
    if (focusModal.kind === "queue") {
      const modalOutcomes =
        filter === "all" || filter === "doc"
          ? meetingOutcomes.map((review) => (
              <MeetingReview key={review.key} data={meetings.data} review={review} finish={finishMeeting} />
            ))
          : [];
      const shownCount = triage.length + modalOutcomes.length;
      const countLabel = shownCount === totalQueueCount ? `${totalQueueCount}` : `${shownCount} of ${totalQueueCount}`;
      const selectedItem = reviewing && tileOf(reviewing) === "inbox" ? reviewing : null;
      return (
        <FocusModal
          title="Action Queue"
          countLabel={countLabel}
          notice={noticeBanner}
          stacked={stacked}
          close={closeFocusModal}
          closeDisabled={switchingBlocked}
          filters={
            <QueueFilters
              active={filter}
              partner={partner}
              select={(next) => {
                if (openingLocked || next === filter) return;
                reviewFocus.current = null;
                setReviewing(null);
                setFilter(next);
              }}
            />
          }
          list={
            shownCount ? (
              <>
                {triage.map(modalRow)}
                {modalOutcomes}
              </>
            ) : (
              <p className="home-focus-empty">
                {query.isPending
                  ? "Loading the queue…"
                  : query.isError && !query.data
                    ? "Action Queue unavailable."
                    : "Nothing to review."}
              </p>
            )
          }
          detail={
            selectedItem ? (
              renderRow(selectedItem, { inModal: true, renderReviewOnly: true })
            ) : !stacked && triage.length > 0 ? (
              <p className="home-focus-empty">Select an item to preview and act.</p>
            ) : undefined
          }
          footerLeft="Select any row to preview and act"
          footerRight="Esc to close"
        />
      );
    }
    if (focusModal.kind === "moves") {
      const selectedItem = reviewing && tileOf(reviewing) === "reminders" ? reviewing : null;
      const countLabel = movesStats.late
        ? `${tiles.reminders.length} · ${movesStats.late} late`
        : `${tiles.reminders.length}`;
      const updateMovesView = (nextFilter: MovesFilter, nextUnfolded: boolean) => {
        if (openingLocked) return;
        if (
          selectedItem &&
          !filterMoves(drawn.reminders, nextFilter, nextUnfolded).some(
            (item) => cardKey(item) === cardKey(selectedItem),
          )
        ) {
          reviewFocus.current = null;
          setReviewing(null);
        }
        setMovesFilter(nextFilter);
        setMovesUnfolded(nextUnfolded);
      };
      return (
        <FocusModal
          title="Your Moves"
          countLabel={countLabel}
          notice={noticeBanner}
          stacked={stacked}
          close={closeFocusModal}
          closeDisabled={switchingBlocked}
          filters={
            <div className="home-focus-filter-row">
              <MovesFilters
                active={movesFilter}
                select={(next) => {
                  if (next !== movesFilter) updateMovesView(next, movesUnfolded);
                }}
              />
              {movesStats.folded > 0 && (movesFilter === "all" || movesFilter === "late") && (
                <button
                  type="button"
                  className="home-fold-toggle"
                  aria-pressed={movesUnfolded}
                  onClick={() => updateMovesView(movesFilter, !movesUnfolded)}
                >
                  {movesUnfolded ? "Hide >2w late" : `${movesStats.folded} more than two weeks late`}
                </button>
              )}
            </div>
          }
          list={
            modalMovesItems.length ? (
              movesFilter === "all" ? (
                modalMoveGroups.map((group) => (
                  <section key={group.key} aria-label={group.label}>
                    <h3 className={group.isLate ? "home-group home-late" : "home-group"}>{group.label}</h3>
                    {group.rows.map(modalRow)}
                  </section>
                ))
              ) : (
                modalMovesItems.map(modalRow)
              )
            ) : (
              <p className="home-focus-empty">
                {query.isPending
                  ? "Loading your steps…"
                  : query.isError && !query.data
                    ? "Steps unavailable."
                    : "No steps in this view."}
              </p>
            )
          }
          detail={selectedItem ? renderRow(selectedItem, { inModal: true, renderReviewOnly: true }) : undefined}
          footerLeft="Check off steps inline or select a row for full detail"
          footerRight="Esc to close"
        />
      );
    }
    if (focusModal.kind === "waiting") {
      const selectedItem = reviewing && tileOf(reviewing) === "waiting" ? reviewing : null;
      return (
        <FocusModal
          title="In motion and waiting"
          countLabel={`${drawn.waiting.length}`}
          notice={noticeBanner}
          stacked={stacked}
          close={closeFocusModal}
          closeDisabled={switchingBlocked}
          list={
            drawn.waiting.length ? (
              drawn.waiting.map(modalRow)
            ) : (
              <p className="home-focus-empty">Nothing waiting right now.</p>
            )
          }
          detail={
            selectedItem ? (
              renderRow(selectedItem, { inModal: true, renderReviewOnly: true })
            ) : !stacked && drawn.waiting.length > 0 ? (
              <p className="home-focus-empty">Select an item to inspect its waiting status.</p>
            ) : undefined
          }
          footerLeft="Wake snoozed items inline"
          footerRight="Esc to close"
        />
      );
    }
    if (focusModal.kind === "attention") {
      const totalAttention = deals.data?.attention.length ?? 0;
      return (
        <FocusModal
          title="Deals Needing Attention"
          countLabel={deals.data ? `${totalAttention}` : undefined}
          notice={noticeBanner}
          stacked={stacked}
          close={closeFocusModal}
          filters={
            deals.data ? (
              <fieldset className="home-queue-filters" aria-label="Filter Deals Needing Attention">
                {(
                  [
                    ["all", "All"],
                    ["missing", "Missing next step"],
                    ["attention", "Needs attention"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={attentionFilter === value}
                    onClick={() => setAttentionFilter(value)}
                  >
                    {label}
                  </button>
                ))}
              </fieldset>
            ) : undefined
          }
          list={
            <>
              <DealBreakdown data={deals.data} unavailable={deals.isError} />
              {filteredAttention.length > 0 ? (
                <ul className="home-deals-attention home-modal-attention-list">
                  {filteredAttention.map((deal) => {
                    const missing = deal.missingNextStep;
                    const selectedDeal = activeAttentionDeal?.id === deal.id;
                    return (
                      <li key={deal.id}>
                        <button
                          type="button"
                          id={`modal-attention-${deal.id}`}
                          data-missing={missing || undefined}
                          data-selected={selectedDeal || undefined}
                          onClick={() => setSelectedAttentionId(deal.id)}
                        >
                          <span className="home-deal-row-top">
                            <span className="home-deal-name">{deal.name}</span>
                            <span className="home-deal-badge">{missing ? "Missing step" : "Needs attention"}</span>
                          </span>
                          <span className="home-deal-reason">{deal.reason}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                deals.data && <p className="home-focus-empty">No deals match this filter.</p>
              )}
            </>
          }
          detail={
            activeAttentionDeal ? (
              <div className="home-focus-card-detail">
                {stacked && (
                  <button type="button" className="home-outline-link" onClick={() => setSelectedAttentionId(null)}>
                    Back
                  </button>
                )}
                <p className="home-detail-kicker">
                  {activeAttentionDeal.missingNextStep ? "Missing next step" : "Needs attention"}
                </p>
                <h3>{activeAttentionDeal.name}</h3>
                <p className="home-detail-body">{activeAttentionDeal.reason}</p>
                <div className="inbox-actions">
                  <button
                    type="button"
                    id={`modal-open-beside-${activeAttentionDeal.id}`}
                    className="inbox-primary"
                    onClick={(event) =>
                      void recordPanel.current?.openBeside(
                        { parent: { kind: "deal", id: activeAttentionDeal.id } },
                        event.currentTarget.id,
                      )
                    }
                  >
                    Open beside Home
                  </button>
                  <a className="home-outline-link" href={`/deals?deal=${encodeURIComponent(activeAttentionDeal.id)}`}>
                    Open deal
                  </a>
                </div>
              </div>
            ) : undefined
          }
          footerLeft={<a href="/deals">Open Deals board →</a>}
          footerRight="Esc to close"
        />
      );
    }
    if (focusModal.kind === "schedule") {
      const tours = todayTours.data ?? [];
      const totalSchedule = tours.length + scheduleModalRows.length;
      const activeMeeting = activeScheduleRow?.meeting ?? null;
      const attendees = activeMeeting ? meetingAttendees(activeMeeting) : [];
      const dealUrl = activeMeeting ? meetingDealHref(activeMeeting) : undefined;
      const matches = activeMeeting ? meetingMatches(activeMeeting) : [];
      return (
        <FocusModal
          title="Today's Schedule"
          countLabel={`${totalSchedule}`}
          notice={noticeBanner}
          stacked={stacked}
          close={closeFocusModal}
          list={
            totalSchedule ? (
              <div className="home-modal-schedule-list">
                {tours.map((tour) => (
                  <a key={tour.key} className="home-modal-schedule-row" href={tour.records[0]?.url ?? calendarDayUrl}>
                    <span className="home-today-time">Tour</span>
                    <span className="home-today-title">{tour.records[0]?.name}</span>
                    <span className="home-today-context">{tour.label}</span>
                  </a>
                ))}
                {scheduleModalRows.map((entry) => {
                  const past = ended(entry.meeting, scheduleNow);
                  const isSelected = activeScheduleRow?.id === entry.id;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      className="home-modal-schedule-row"
                      data-ended={past || undefined}
                      data-selected={isSelected || undefined}
                      onClick={() => setSelectedScheduleId(entry.id)}
                    >
                      <time className="home-today-time" dateTime={entry.meeting.start}>
                        {formatMeetingTime(entry.meeting)}
                      </time>
                      <span className="home-today-title">{entry.meeting.title}</span>
                      {past && <span className="home-today-mark">Ended</span>}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="home-focus-empty">
                {meetings.isError ? "Meetings unavailable." : "Nothing scheduled today."}
              </p>
            )
          }
          detail={
            activeMeeting ? (
              <div className="home-focus-card-detail">
                {stacked && (
                  <button type="button" className="home-outline-link" onClick={() => setSelectedScheduleId(null)}>
                    Back
                  </button>
                )}
                <p className="home-detail-kicker">{formatMeetingTime(activeMeeting)}</p>
                <h3>{activeMeeting.title}</h3>
                {typeof activeMeeting.context_label === "string" && activeMeeting.context_label.trim() && (
                  <p className="home-detail-meta">{activeMeeting.context_label}</p>
                )}
                {attendees.length > 0 && <p className="home-detail-body">Attendees: {attendees.join(", ")}</p>}
                {typeof activeMeeting.location === "string" && activeMeeting.location.trim() && (
                  <p className="home-detail-meta">Location: {activeMeeting.location}</p>
                )}
                <div className="inbox-actions">
                  {dealUrl ? (
                    <a className="inbox-primary" href={dealUrl}>
                      Open deal
                    </a>
                  ) : (
                    matches.map((match) => (
                      <a className="home-outline-link" href={match.url} key={match.url}>
                        {match.name}
                      </a>
                    ))
                  )}
                  <a className="home-outline-link" href={calendarDayUrl}>
                    Open Calendar
                  </a>
                </div>
              </div>
            ) : undefined
          }
          footerLeft={<a href={calendarDayUrl}>Open Calendar →</a>}
          footerRight="Esc to close"
        />
      );
    }
    return (
      <FocusModal
        title="Critical Dates · Next 14 Days"
        countLabel={`${comingUpDates.rows.length}`}
        notice={noticeBanner}
        stacked={stacked}
        close={closeFocusModal}
        list={
          comingUpDates.isError ? (
            <p className="home-focus-empty" role="status">
              Coming up unavailable.
            </p>
          ) : comingUpDates.rows.length ? (
            <CriticalDateRows rows={comingUpDates.rows} today={meetingDay} />
          ) : (
            <p className="home-focus-empty">No critical dates in the next 14 days.</p>
          )
        }
        footerLeft={<a href="/calendar">Open Calendar →</a>}
        footerRight="Esc to close"
      />
    );
  }
  return (
    <section
      aria-label="Inbox cards"
      className={redesigned ? "home-inbox home-redesigned" : home ? "home-inbox" : undefined}
      ref={root}
      tabIndex={home ? -1 : undefined}
      onKeyDown={(event) => {
        if (
          !["ArrowDown", "ArrowUp"].includes(event.key) ||
          !(event.target instanceof HTMLElement) ||
          !event.target.matches(`[data-inbox-row] ${cardTitle}`)
        )
          return;
        const links = Array.from(
          root.current?.querySelectorAll<HTMLElement>(`[data-inbox-row] ${cardTitle}`) || [],
        ).filter(visibleRow);
        const index = links.indexOf(event.target);
        const next = links[index + (event.key === "ArrowDown" ? 1 : -1)];
        if (next) {
          event.preventDefault();
          next.focus();
        }
      }}
    >
      {redesigned && (
        <div className="home-surface" inert={Boolean(focusModal) || undefined}>
          <HomeActions
            today={meetingDay}
            cover={coverButton}
            primaryAdd={!focusModal}
            criticalPill={
              <CriticalDatesPill
                count={comingUpDates.rows.length}
                loaded={comingUpDates.loaded}
                isError={comingUpDates.isError}
                onOpen={(opener) => openFocusModal("dates", opener)}
              />
            }
          />
        </div>
      )}
      {home && !redesigned && <h1 className="sr-only">Home</h1>}
      {!home && (
        <header className="inbox-header">
          <div>
            <h1>Inbox</h1>
            <p>Your attention, updates and work in progress.</p>
          </div>
          <button
            type="button"
            disabled={query.isFetching || busy || !!pending || !online}
            onClick={() => void query.refetch()}
          >
            Refresh inbox
          </button>
        </header>
      )}
      {!home && (
        <div className="inbox-health" role="status">
          {!online
            ? "Offline · Inbox changes unavailable. Nothing will replay automatically."
            : query.isFetching
              ? "Updating inbox…"
              : query.isError
                ? "Update unavailable"
                : query.isStale
                  ? "Snapshot may be stale · Refresh before acting."
                  : "Up to date"}
        </div>
      )}
      {!home && query.data && !query.data.engine_marks && !query.data.auto_settle_enabled && (
        <p role="status">
          Automatic settlement unavailable. Showing the earlier inbox; completed items may still need review.
        </p>
      )}
      {!(redesigned && focusModal) && noticeBanner}
      {query.isPending ? (
        <p className={home ? "sr-only" : "inbox-empty"} role="status">
          Loading your inbox…
        </p>
      ) : query.isError && !query.data ? (
        <div className="inbox-empty" role="alert">
          <h2>{home ? "Reminders and Inbox unavailable" : "Inbox unavailable"}</h2>
          <p>{message(query.error)}</p>
          {home ? (
            <button type="button" disabled={!online || query.isFetching} onClick={() => void query.refetch()}>
              Retry
            </button>
          ) : (
            <p>Refresh to try again.</p>
          )}
        </div>
      ) : (
        <>
          {item_id && !placed.current && <p role="status">This card is not in your current inbox snapshot.</p>}
          {query.data && "truncated" in query.data && query.data.truncated && (
            <p role="status">Showing the first 1,000 cards. More work is available.</p>
          )}
          {!home && (
            <>
              <section className="inbox-section" aria-label="Inbox">
                <div className="inbox-section-title">
                  <h2>
                    Needs your attention <span>{placed.inbox.length}</span>
                  </h2>
                  {!query.data?.engine_marks && <p>Mark done finishes a task. Hide from inbox leaves the task open.</p>}
                </div>
                {placed.inbox.length ? (
                  placed.inbox.map(row)
                ) : (
                  <div className="inbox-empty">
                    <h3>You’re all caught up.</h3>
                    <p>New work will appear here. Your shelves stay below.</p>
                  </div>
                )}
              </section>
              {visibleShelves.map((shelf) => (
                <details className="inbox-shelf" key={shelf} open={placed.current?.section === shelf || undefined}>
                  <summary>
                    <span>
                      {shelf === "working"
                        ? "Dr. CRE is working"
                        : shelf === "held"
                          ? "Held"
                          : shelf === "done"
                            ? "Done"
                            : shelf === "snoozed"
                              ? "Snoozed"
                              : "Settled"}
                    </span>
                    <span>{placed[shelf].length}</span>
                  </summary>
                  {placed[shelf].length ? (
                    placed[shelf].map(row)
                  ) : (
                    <p className="inbox-shelf-empty">Nothing here right now.</p>
                  )}
                </details>
              ))}
            </>
          )}
        </>
      )}
      {redesigned && (
        <div className="home-surface" inert={Boolean(focusModal) || undefined}>
          <HomeGrid redesigned snapshot={query.data} calendar={meetings.data}>
            {attentionSweep && <AttentionSweep sweep={attentionSweep} />}
            <section className="home-kpi-strip" aria-label="Home summary">
              <button
                type="button"
                className="home-kpi-tile"
                onClick={(event) => openFocusModal("queue", event.currentTarget)}
              >
                <div className="home-kpi-top">
                  <span className="home-kpi-label">Action Queue</span>
                  {replyCount > 0 && (
                    <span className="home-tag home-tag-reply">
                      {replyCount} {replyCount === 1 ? "reply" : "replies"}
                    </span>
                  )}
                </div>
                <strong className="home-kpi-num">{query.isError && !query.data ? "—" : totalQueueCount}</strong>
                <span className={totalQueueCount > 0 ? "home-kpi-sub accent" : "home-kpi-sub"}>
                  {query.isError && !query.data
                    ? "Action Queue unavailable"
                    : totalQueueCount > 0
                      ? "Click to triage all →"
                      : "Nothing to review"}
                </span>
              </button>
              <button
                type="button"
                className="home-kpi-tile"
                onClick={(event) => openFocusModal("moves", event.currentTarget)}
              >
                <div className="home-kpi-top">
                  <span className="home-kpi-label">Your Moves</span>
                  {movesStats.today > 0 ? (
                    <span className="home-kpi-badge today">{movesStats.today} today</span>
                  ) : movesStats.late > 0 ? (
                    <span className="home-kpi-badge late">{movesStats.late} late</span>
                  ) : null}
                </div>
                <strong className="home-kpi-num">{query.isError && !query.data ? "—" : tiles.reminders.length}</strong>
                <span className="home-kpi-sub">
                  {query.isError && !query.data ? "Steps unavailable" : movesKpiSubtext(movesStats)}
                </span>
              </button>
              <button
                type="button"
                className="home-kpi-tile"
                onClick={(event) => openFocusModal("attention", event.currentTarget)}
              >
                <div className="home-kpi-top">
                  <span className="home-kpi-label">Active Deals</span>
                  {(deals.data?.attention.length ?? 0) > 0 && (
                    <span className="home-kpi-badge warn">{deals.data?.attention.length} attention</span>
                  )}
                </div>
                <strong
                  className="home-kpi-num"
                  title={deals.data?.review.open == null ? "Active Deals unavailable" : undefined}
                >
                  {deals.data?.review.open ?? "—"}
                </strong>
                <span className={(deals.data?.attention.length ?? 0) > 0 ? "home-kpi-sub warn" : "home-kpi-sub"}>
                  {deals.isError && !deals.data
                    ? "Deals unavailable."
                    : dealsKpiSubtext(deals.data?.review.parked ?? 0, deals.data?.attention.length ?? 0)}
                </span>
              </button>
              <NewLeadsKpiTile enabled={redesigned} />
            </section>

            <div className="home-bento-grid">
              <section className="home-slice home-bento-tile home-span-7 home-queue-tile" aria-label="Action Queue">
                <header className="home-tile-head">
                  <div className="home-tile-title-group">
                    <h2 tabIndex={-1}>
                      <button
                        type="button"
                        className="home-tile-title-btn"
                        onClick={(event) => openFocusModal("queue", event.currentTarget)}
                      >
                        Action Queue{" "}
                        <span className={totalQueueCount ? "home-count-pill urgent" : "home-count-pill"}>
                          {totalQueueCount}
                        </span>
                      </button>
                    </h2>
                  </div>
                  <button
                    type="button"
                    className="home-expand-hint"
                    onClick={(event) => openFocusModal("queue", event.currentTarget)}
                  >
                    Open all ↗
                  </button>
                </header>
                {query.isPending && !query.data ? (
                  <p className="home-tile-status">Loading the queue…</p>
                ) : query.isError && !query.data ? (
                  <p className="home-tile-status" role="status">
                    Action Queue unavailable.
                  </p>
                ) : !queuePreviewItems.length && !queuePreviewOutcomes.length ? (
                  <p className="home-tile-status">Nothing to review.</p>
                ) : (
                  <>
                    {queuePreviewItems.map(row)}
                    {queuePreviewOutcomes.map((review) => (
                      <MeetingReview key={review.key} data={meetings.data} review={review} finish={finishMeeting} />
                    ))}
                  </>
                )}
                <button
                  type="button"
                  className="home-tile-foot"
                  onClick={(event) => openFocusModal("queue", event.currentTarget)}
                >
                  <span className="home-tile-foot-note">{queueSummaryText || "Open full queue"}</span>
                  <strong>{totalQueueCount ? `Review all ${totalQueueCount} →` : "Open queue →"}</strong>
                </button>
              </section>

              {meetings.data ? (
                <TodayMeetings
                  rows={scheduleModalRows}
                  today={meetingDay}
                  toursData={todayTours.data}
                  toursPending={todayTours.isPending}
                  toursError={todayTours.isError}
                  onOpenModal={(opener) => openFocusModal("schedule", opener)}
                />
              ) : meetings.isPending ? (
                <div className="home-span-5">
                  <PlaceholderTile />
                </div>
              ) : (
                <section className="home-slice home-bento-tile home-span-5 home-today" aria-label="Today's Schedule">
                  <header className="home-tile-head">
                    <div className="home-tile-title-group">
                      <h2 tabIndex={-1}>Today's Schedule</h2>
                    </div>
                  </header>
                  <p className="home-tile-status" role="status">
                    Meetings unavailable.
                  </p>
                </section>
              )}

              <section className="home-slice home-bento-tile home-span-6 home-moves-tile" aria-label="Your Moves">
                <header className="home-tile-head">
                  <div className="home-tile-title-group">
                    <h2 tabIndex={-1}>
                      <button
                        type="button"
                        className="home-tile-title-btn"
                        onClick={(event) => openFocusModal("moves", event.currentTarget)}
                      >
                        Your Moves{" "}
                        <span className="home-count-pill">
                          {movesStats.late
                            ? `${tiles.reminders.length} · ${movesStats.late} late`
                            : tiles.reminders.length}
                        </span>
                      </button>
                    </h2>
                  </div>
                  <button
                    type="button"
                    className="home-expand-hint"
                    onClick={(event) => openFocusModal("moves", event.currentTarget)}
                  >
                    Open all ↗
                  </button>
                </header>
                {query.isPending && !query.data ? (
                  <p className="home-tile-status">Loading your steps…</p>
                ) : query.isError && !query.data ? (
                  <p className="home-tile-status" role="status">
                    Steps unavailable.
                  </p>
                ) : !previewMoveGroups.length && !foldedMoves.length ? (
                  <p className="home-tile-status">No steps due.</p>
                ) : (
                  <>
                    {previewMoveGroups.map((group) => (
                      <section key={group.key} aria-label={group.label}>
                        <h3 className={group.isLate ? "home-group home-late" : "home-group"}>{group.label}</h3>
                        {group.rows.map(row)}
                      </section>
                    ))}
                    {foldedMoves.length > 0 &&
                      (previewMovesUnfolded ? (
                        <section aria-label="More than two weeks late">
                          <h3 className="home-group home-late">More than two weeks late</h3>
                          {foldedMoves.map(row)}
                        </section>
                      ) : (
                        <button type="button" className="home-fold" onClick={() => setPreviewMovesUnfolded(true)}>
                          {foldedMoves.length} more than two weeks late
                        </button>
                      ))}
                  </>
                )}
                <button
                  type="button"
                  className="home-tile-foot"
                  onClick={(event) => openFocusModal("moves", event.currentTarget)}
                >
                  <span className="home-tile-foot-note">Check off inline or open full checklist</span>
                  <strong>
                    {tiles.reminders.length ? `View all ${tiles.reminders.length} →` : "Open checklist →"}
                  </strong>
                </button>
              </section>

              <DealsAttention
                data={deals.data}
                unavailable={deals.isError}
                isPending={deals.isPending}
                partner={actor ?? null}
                controller={recordPanel}
                panelRef={recordDialog}
                readItem={readHomeEvidence}
                onOpenModal={(opener) => openFocusModal("attention", opener)}
              />

              <ComingUpTile
                today={meetingDay}
                rows={comingUpDates.rows}
                isError={comingUpDates.isError}
                onOpen={(opener) => openFocusModal("dates", opener)}
              />

              {drawn.waiting.length > 0 && (
                <section
                  className="home-slice home-bento-tile home-span-12 home-waiting-tile"
                  aria-label="In motion and waiting"
                >
                  <header className="home-tile-head">
                    <div className="home-tile-title-group">
                      <h2 tabIndex={-1}>
                        <button
                          type="button"
                          className="home-tile-title-btn"
                          onClick={(event) => openFocusModal("waiting", event.currentTarget)}
                        >
                          In motion and waiting <span className="home-count-pill">{drawn.waiting.length}</span>
                        </button>
                      </h2>
                    </div>
                    <button
                      type="button"
                      className="home-expand-hint"
                      onClick={(event) => openFocusModal("waiting", event.currentTarget)}
                    >
                      Open all ↗
                    </button>
                  </header>
                  <div className="home-waiting-grid" data-count={Math.min(drawn.waiting.length, 3)}>
                    {drawn.waiting.map(row)}
                  </div>
                </section>
              )}
            </div>
          </HomeGrid>
        </div>
      )}
      {redesigned && <dialog id="homeDealRecord" ref={recordDialog} className="shared-record-panel home-deal-record" />}
      {renderFocusModal()}
      {home && !redesigned && (
        <HomeGrid snapshot={query.data}>
          <div className="home-column">
            {query.isPending && <PlaceholderTile />}
            <CardTile
              title="Reminders"
              grouped
              rows={drawn.reminders}
              count={tiles.reminders.length}
              pinned={pinnedTile === "reminders" ? reviewing : null}
              current={reviewing?.item_id || item_id}
              row={row}
            />
          </div>
          <div className="home-column">
            {query.isPending && <PlaceholderTile />}
            <CardTile
              title="Inbox"
              rows={drawn.inbox}
              count={tiles.inbox.length}
              pinned={pinnedTile === "inbox" ? reviewing : null}
              current={reviewing?.item_id || item_id}
              row={row}
            />
            <CardTile
              title="In motion and waiting"
              rows={drawn.waiting}
              count={tiles.waiting.length}
              pinned={pinnedTile === "waiting" ? reviewing : null}
              current={reviewing?.item_id || item_id}
              row={row}
            />
          </div>
        </HomeGrid>
      )}
      {redesigned && meetings.isError && meetings.data && (
        <p className="home-read-status" role="status">
          Meetings unavailable.
        </p>
      )}
      {home && ((query.isError && query.data) || !online) && (
        <p className="home-read-status" role="status">
          <span>{!online ? "Offline. Showing the last available update." : "Reminders and Inbox unavailable."}</span>
          {online && (
            <>
              {" "}
              <button type="button" disabled={query.isFetching} onClick={() => void query.refetch()}>
                Retry
              </button>
            </>
          )}
        </p>
      )}
      {!home && !query.data?.engine_marks && picked.length > 0 && (
        <div role="toolbar" className="inbox-bulk" aria-label="Selected cards">
          <strong>{picked.length} selected</strong>
          <button
            type="button"
            disabled={busy || !!reviewing || picked.length > 100}
            onClick={() => act("settle", picked)}
          >
            Hide selected
          </button>
          <button
            type="button"
            disabled={busy || !!reviewing || picked.length > 100}
            onClick={() => act("unsettle", picked)}
          >
            Show selected
          </button>
          <button
            type="button"
            disabled={busy || !!reviewing || picked.length > 100}
            onClick={(event) => {
              snoozeOpener.current = event.currentTarget;
              openSnooze(picked);
            }}
          >
            Snooze selected
          </button>
          <button type="button" onClick={() => select(new Set())}>
            Clear
          </button>
        </div>
      )}
      {dropping && (
        <DropReason
          title={dropping.item.title}
          draft={drafts.dropReason(dropping.item.item_id)}
          category={dropCategoryForItem(dropping.item)}
          cancel={() => {
            dropping.opener.focus();
            setDropping(null);
          }}
          confirm={(reason) => {
            const item = dropping.item;
            setDropping(null);
            if (item.covers) saveCovers(item, { change: "drop", reason });
            else void run({ request: dropCommand(item, reason), before: [item] });
          }}
        />
      )}
      {snooze && (
        <SnoozeMenu
          count={snooze.items.length}
          error={snooze.error}
          cancel={cancelSnooze}
          choose={(day) => {
            const until = snoozeUntil(day);
            if (Date.parse(until) <= Date.now()) {
              setSnooze({ ...snooze, error: "That day's 8:00 AM has passed. Choose a later day." });
              return;
            }
            const rows = snooze.items;
            setSnooze(null);
            const [only] = rows;
            if (rows.length === 1 && only?.covers) saveCovers(only, { change: "snooze", until });
            else act("snooze", rows, until);
          }}
        />
      )}
      {!home && (
        <footer className="inbox-footer">
          Use ↑ ↓ to move between cards. On your phone, swipe right to{" "}
          {(query.data?.engine_marks ?? engineHome) ? "wake a snoozed card" : "hide or wake"}, left to snooze.
        </footer>
      )}
    </section>
  );
}
function CoveredHome({
  search,
  itemId,
  returnHome,
}: {
  search: string;
  itemId: string | null;
  returnHome: () => void;
}) {
  const cache = useQueryClient();
  const covered = useQuery({
    queryKey: ["covered-home", itemId],
    queryFn: ({ signal }) => readCoveredDashboard(signal, itemId),
    gcTime: 0,
    staleTime: 0,
  });
  const inFlight = useRef(false);
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<TakeRequest | null>(null);
  const [notice, setNotice] = useState<{ text: string; conflict?: true } | null>(null);
  const ready = !covered.isPending;
  useEffect(() => {
    const host = document.getElementById("homeRoot");
    if (ready && host) markHomeReady(host);
  }, [ready]);

  async function take(request: TakeRequest) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setNotice(null);
    try {
      const refusal = await takeCoveredStep(request);
      setPending(null);
      if (!refusal) void cache.invalidateQueries({ queryKey });
      await covered.refetch();
      setNotice(refusal ? { text: refusal, conflict: true } : { text: "Step moved to your Home." });
    } catch (error) {
      setPending(request);
      setNotice({ text: message(error), conflict: true });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  function row(card: CoveredCard) {
    const exact = new URLSearchParams(search);
    exact.set("card", card.item_id);
    return (
      <article className="inbox-row" key={cardKey(card)}>
        <div className="inbox-copy">
          <h3>
            {itemId ? (
              card.title
            ) : (
              <Link to={`?${exact}`} replace>
                {card.title}
              </Link>
            )}
          </h3>
          {card.waiting_reason && <p className="inbox-why">{card.waiting_reason}</p>}
          {!repeatsTitle(card.title, card.presentation?.why) && <p className="inbox-why">{card.presentation?.why}</p>}
          {card.takeable.map((step) => {
            const record = step.record_name ?? (step.action_id === card.action_id ? card.context_label : null);
            return (
              <div className="home-covered-step" key={step.action_id}>
                {record && <span>{record}</span>}
                <button
                  type="button"
                  aria-label={record ? `Take this for ${record}` : undefined}
                  disabled={saving || !!pending || covered.isError || covered.isFetching}
                  onClick={() => void take({ step, idempotencyKey: crypto.randomUUID() })}
                >
                  Take this
                </button>
              </div>
            );
          })}
        </div>
      </article>
    );
  }

  const data = covered.data;
  const all = new URLSearchParams(search);
  all.delete("card");
  return (
    <section className="home-inbox home-covered" aria-label="Covered Home">
      <HomeActions today={day(new Date())} restricted />
      <header className="home-cover-toolbar">
        <h2>{data ? `Covering ${data.partner}’s shared work` : "Covered Home"}</h2>
        <button type="button" disabled={saving} onClick={returnHome}>
          Return to my Home
        </button>
      </header>
      {itemId && (
        <Link to={`?${all}`} replace>
          Back to shared work
        </Link>
      )}
      {notice && (
        <div role={notice.conflict ? "alert" : "status"} className="home-cover-notice">
          <p>{notice.text}</p>
          {pending && (
            <button type="button" disabled={saving} onClick={() => void take(pending)}>
              Retry same request
            </button>
          )}
        </div>
      )}
      {covered.isPending && <p role="status">Loading shared work…</p>}
      {covered.isError && (
        <p role="alert">
          Shared work could not be loaded.{" "}
          <button type="button" disabled={covered.isFetching || saving} onClick={() => void covered.refetch()}>
            Retry
          </button>
        </p>
      )}
      {data?.missing && <p role="status">This shared step is unavailable.</p>}
      {data && !data.missing && !data.reminders.length && !data.waiting.length && (
        <p role="status">No shared steps to cover.</p>
      )}
      {data && (
        <HomeGrid snapshot={data}>
          <div className="home-column">
            <CardTile
              title="Reminders"
              rows={data.reminders}
              count={data.reminders.length}
              current={itemId ?? undefined}
              grouped
              row={row}
            />
          </div>
          <div className="home-column">
            <CardTile
              title="In motion and waiting"
              rows={data.waiting}
              count={data.waiting.length}
              current={itemId ?? undefined}
              row={row}
            />
          </div>
        </HomeGrid>
      )}
    </section>
  );
}

function Home(props: InboxProps) {
  const { search } = useLocation();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const query = new URLSearchParams(search);
  const covering = query.get("cover") === "other";
  const engineHome = document.documentElement.hasAttribute("data-home-today-from-engine");
  function switchHome(cover: boolean) {
    const next = new URLSearchParams(search);
    next.delete("card");
    if (cover) {
      void cache.invalidateQueries({ queryKey, refetchType: "none" });
      next.set("cover", "other");
    } else next.delete("cover");
    void navigate({ search: next.toString() }, { replace: !cover });
  }
  if (covering && engineHome) {
    const itemId = query.get("card");
    return <CoveredHome key={itemId} search={search} itemId={itemId} returnHome={() => switchHome(false)} />;
  }
  return <Inbox {...props} coverPartner={engineHome ? () => switchHome(true) : undefined} />;
}

function LinkedReview({
  itemId,
  client,
  docLinkRequest,
  drafts,
  exact,
}: {
  itemId: string;
  client: InboxClient["linkedReview"];
  exact: boolean;
  docLinkRequest: DocLinkRequest | undefined;
  drafts: DraftEdits;
}) {
  const { data, isPending, refetch } = useQuery({
    queryKey: ["home-linked-review", itemId, exact],
    queryFn: ({ signal }) => client.read(itemId, signal, exact),
  });

  useEffect(() => {
    if (data?.state === "deal") location.replace(data.href);
    else if (data && data.state !== "active" && itemId.startsWith("reply_draft:"))
      drafts.engine.write(itemId.slice("reply_draft:".length).toLowerCase(), null);
  }, [data, drafts, itemId]);

  if (!data)
    return (
      <>
        <p role="status">{isPending ? "Loading review…" : "This review is unavailable."}</p>
        <a href="/">Back to Home</a>
      </>
    );

  if (data.state === "deal") return <a href={data.href}>Open proposal in Deals</a>;

  if (data.state !== "active")
    return (
      <>
        <p role="status">{reviewDispositionLabel(data.state, itemId.startsWith("reply_draft:"))}</p>
        {data.reason && <p>{data.reason}</p>}
        <a href="/">Back to Home</a>
      </>
    );

  const waiting = isWaitingCard(data.item);
  return (
    <>
      <h1>{data.item.title}</h1>
      {waiting && (
        <>
          <p role="status">{snoozeLabel(data.item) ?? data.item.waiting_reason}</p>
          <a href="/">Back to Home</a>
        </>
      )}
      <ReviewCard
        key={draftReference(data.item)?.id ?? data.item.item_id}
        item={data.item}
        docLinkRequest={docLinkRequest}
        readOnly={waiting}
        allowScheduleActions={true}
        client={client.client}
        drafts={drafts}
        confirmed={() => void refetch()}
        close={() => location.assign("/")}
      />
    </>
  );
}

function InboxCard({ client, docLinkRequest, drafts }: InboxProps) {
  const { item_id } = useParams();
  const exact = new URLSearchParams(useLocation().search).get("exact") === "1";
  if (item_id?.startsWith("suggestion:") || item_id?.startsWith("reply_draft:"))
    return (
      <LinkedReview
        key={item_id}
        itemId={item_id}
        exact={exact}
        client={client.linkedReview}
        docLinkRequest={docLinkRequest}
        drafts={drafts}
      />
    );
  return <Inbox client={client} docLinkRequest={docLinkRequest} drafts={drafts} />;
}

export function mountInbox(
  host: HTMLElement,
  client: InboxClient,
  docLinkRequest?: DocLinkRequest,
  drafts = createDraftEdits(),
  actor?: InboxProps["actor"],
) {
  const query = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        gcTime: 0,
        // eslint-disable-next-line no-restricted-syntax -- Single refresh lifecycle owns automatic reads; Query retries and built-in focus/reconnect reads are disabled.
        retry: false,
        refetchOnWindowFocus: false,
        // eslint-disable-next-line no-restricted-syntax -- Single refresh lifecycle owns automatic reads; Query retries and built-in focus/reconnect reads are disabled.
        refetchOnReconnect: false,
        networkMode: "always",
      },
      // eslint-disable-next-line no-restricted-syntax -- Single refresh lifecycle owns automatic reads; Query retries and built-in focus/reconnect reads are disabled.
      mutations: { retry: false, networkMode: "always" },
    },
  });
  const root = createRoot(host);
  const props = { client, docLinkRequest, drafts, actor };
  const inbox: ReactNode = <Inbox {...props} />;
  root.render(
    <QueryClientProvider client={query}>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Home {...props} />} />
          <Route path="/inbox" element={inbox} />
          <Route path="/inbox.html" element={inbox} />
          <Route path="/inbox/card/:item_id" element={<InboxCard {...props} />} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>,
  );
  addEventListener(
    "doctorcre-session-invalidated",
    () => {
      query.clear();
      root.unmount();
    },
    { once: true },
  );
}
