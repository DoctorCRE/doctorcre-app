import { useCallback, useEffect, useId, useRef, useState } from "react";
import { type ReplyEvidence, refusedReplyEvidence } from "./engine-review.ts";
import {
  defaultPickLocalTime,
  deriveScheduleState,
  fetchSchedulePreview,
  formatScheduledTime,
  parseReplyRelease,
  postScheduleAction,
  type ScheduleChoice,
  type ScheduleFetch,
  type SchedulePreview,
  type ScheduleState,
  scheduleErrorText,
} from "./reply-schedule.ts";
import { sourceExcerptText } from "./source-excerpt.ts";

const choiceLabels: Record<ScheduleChoice, string> = {
  tomorrow: "Tomorrow 8 AM",
  monday: "Monday 8 AM",
  pick: "Pick a time",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function SendLaterPicker({
  draftId,
  disabled,
  request,
  primaryApprove = true,
  onApprove,
  onClose,
}: {
  draftId: string;
  disabled: boolean;
  request: ScheduleFetch;
  primaryApprove?: boolean;
  onApprove: (preview: SchedulePreview) => void;
  onClose: () => void;
}) {
  const [choice, setChoice] = useState<ScheduleChoice | null>(null);
  const [localTime, setLocalTime] = useState(() => defaultPickLocalTime(new Date()));
  const [preview, setPreview] = useState<SchedulePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const pickerId = useId();

  useEffect(() => () => abort.current?.abort(), []);

  async function resolveChoice(nextChoice: ScheduleChoice, nextLocal?: string) {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setChoice(nextChoice);
    setPreview(null);
    setError(null);
    setLoading(true);
    try {
      const resolved = await fetchSchedulePreview(request, draftId, nextChoice, nextLocal, controller.signal);
      if (controller.signal.aborted) return;
      setPreview(resolved);
    } catch (caught: unknown) {
      if (controller.signal.aborted) return;
      const status = isRecord(caught) && typeof caught.status === "number" ? caught.status : 0;
      const payload = isRecord(caught) ? caught.payload : null;
      setError(status ? scheduleErrorText(status, payload).message : "Could not check that send time. Try again.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return (
    <section className="home-schedule-panel" aria-label="Send later">
      <fieldset className="home-schedule-presets" aria-label="Send later options">
        {(["tomorrow", "monday", "pick"] as const).map((option) => (
          <button
            key={option}
            type="button"
            className="btn"
            aria-pressed={choice === option}
            disabled={disabled}
            onClick={() => {
              if (option === "pick") {
                setChoice("pick");
                setPreview(null);
                setError(null);
                void resolveChoice("pick", localTime);
              } else {
                void resolveChoice(option);
              }
            }}
          >
            {choiceLabels[option]}
          </button>
        ))}
      </fieldset>
      {choice === "pick" && (
        <div className="home-schedule-pick">
          <label htmlFor={pickerId}>Send date and time</label>
          <input
            id={pickerId}
            type="datetime-local"
            value={localTime}
            disabled={disabled}
            onChange={(event) => {
              const next = event.currentTarget.value;
              setLocalTime(next);
              if (/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(next)) {
                void resolveChoice("pick", next);
              } else {
                abort.current?.abort();
                setPreview(null);
                setError(null);
              }
            }}
          />
        </div>
      )}
      {loading && <p role="status">Checking send time…</p>}
      {error && <p role="alert">{error}</p>}
      {preview && (
        <p role="status" className="home-schedule-preview">
          Will send {formatScheduledTime(preview.scheduled_for, preview.time_zone)}
        </p>
      )}
      <div className="inbox-actions home-schedule-actions">
        <button
          type="button"
          className={primaryApprove ? "btn btn-primary inbox-primary" : "btn"}
          disabled={disabled || loading || !preview}
          onClick={() => preview && onApprove(preview)}
        >
          Approve scheduled send
        </button>
        <button type="button" className="btn" disabled={disabled} onClick={onClose}>
          Close
        </button>
      </div>
    </section>
  );
}

export function ScheduledSendStatus({
  schedule,
  timeZone,
  busy,
  canControl,
  onSendNow,
  onCancel,
}: {
  schedule: Exclude<ScheduleState, { kind: "none" }>;
  timeZone?: string | undefined;
  busy: boolean;
  canControl: boolean;
  onSendNow: () => void;
  onCancel: () => void;
}) {
  const formatted = formatScheduledTime(schedule.scheduledFor, timeZone);
  return (
    <section className="home-scheduled-status" aria-label="Scheduled send">
      <p role="status">
        Scheduled for {formatted}
        {schedule.kind === "releasing" ? " · Sending now" : ""}
      </p>
      {canControl && (schedule.kind === "waiting" || schedule.kind === "releasing") && (
        <div className="inbox-actions">
          {schedule.kind === "waiting" && (
            <button type="button" className="btn btn-primary inbox-primary" disabled={busy} onClick={onSendNow}>
              Send now
            </button>
          )}
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        </div>
      )}
    </section>
  );
}

type DocReplyDraftSummary = Readonly<{
  draftId: string;
  version: number;
  status: string;
  subject: string;
  body: string;
  to: string | null;
  cc: string | null;
  attachments: readonly { id: string; name: string }[];
  schedule: ScheduleState;
  reviewEvidence: ReplyEvidence | null;
}>;

function parseDraftReviewEvidence(value: Record<string, unknown>): ReplyEvidence | null {
  if (value.review_required !== true) return null;
  const block = isRecord(value.review_block) ? value.review_block : {};
  const reason =
    block.reason === "newer_partner_reply" || block.reason === "review_evidence_unavailable" ? block.reason : null;
  if (!reason) return null;
  return {
    activityId: typeof value.review_activity_id === "string" ? value.review_activity_id : null,
    reason,
    happenedAt: typeof block.review_happened_at === "string" ? block.review_happened_at : null,
    body: typeof block.review_body === "string" ? block.review_body : null,
  };
}

function parseDocReplyDraft(value: unknown, expectedId: string): DocReplyDraftSummary | null {
  if (!isRecord(value) || value.draft_id !== expectedId) return null;
  if (
    typeof value.version !== "number" ||
    !Number.isSafeInteger(value.version) ||
    typeof value.status !== "string" ||
    typeof value.subject !== "string" ||
    typeof value.body !== "string" ||
    !Array.isArray(value.attachments)
  )
    return null;
  const attachments: { id: string; name: string }[] = [];
  for (const row of value.attachments) {
    if (!isRecord(row) || typeof row.document_id !== "string" || typeof row.name !== "string") return null;
    attachments.push({ id: row.document_id, name: row.name });
  }
  return {
    draftId: expectedId,
    version: value.version,
    status: value.status,
    subject: value.subject,
    body: value.body,
    to: typeof value.to === "string" ? value.to : null,
    cc: typeof value.cc === "string" ? value.cc : null,
    attachments,
    schedule: deriveScheduleState(parseReplyRelease(value.release)),
    reviewEvidence: parseDraftReviewEvidence(value),
  };
}

export function DocReplySchedulePreview({
  draftId,
  revisionKey,
  request,
}: {
  draftId: string;
  revisionKey?: string | number;
  request: ScheduleFetch;
}) {
  const [draft, setDraft] = useState<DocReplyDraftSummary | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [timeZone, setTimeZone] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [refusedEvidence, setRefusedEvidence] = useState<{ version: number; evidence: ReplyEvidence } | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal, options?: { keepConflict?: boolean }) => {
      try {
        const response = await request(`/api/engine/reply-drafts/${encodeURIComponent(draftId)}`, {
          method: "GET",
          headers: { accept: "application/json" },
          ...(signal && { signal }),
        });
        if (!response.ok || signal?.aborted) return false;
        const parsed = parseDocReplyDraft(await response.json().catch(() => null), draftId);
        if (!signal?.aborted && parsed) {
          setDraft(parsed);
          if (parsed.reviewEvidence) setRefusedEvidence(null);
          if (!options?.keepConflict) setConflict(false);
          return true;
        }
      } catch {
        // Fails quiet when the draft detail is unavailable.
      }
      return false;
    },
    [draftId, request],
  );

  useEffect(() => {
    const controller = new AbortController();
    if (revisionKey !== undefined) setScheduleOpen(false);
    void load(controller.signal);
    return () => controller.abort();
  }, [load, revisionKey]);

  if (!draft) return null;
  const activeEvidence =
    refusedEvidence && refusedEvidence.version === draft.version ? refusedEvidence.evidence : draft.reviewEvidence;
  const canSchedule =
    (draft.status === "pending" || Boolean(activeEvidence?.activityId)) &&
    Boolean(draft.to && draft.cc) &&
    draft.schedule.kind === "none";
  if (!canSchedule && draft.schedule.kind === "none" && !activeEvidence && !conflict && !status) return null;

  async function approveScheduled(preview: SchedulePreview) {
    if (!draft?.to || !draft.cc || busy) return;
    setBusy(true);
    setStatus(null);
    setTimeZone(preview.time_zone);
    try {
      const response = await request(`/api/engine/reply-drafts/${encodeURIComponent(draft.draftId)}/submission`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          idempotency_key: crypto.randomUUID(),
          version: draft.version,
          to: draft.to,
          cc: draft.cc,
          subject: draft.subject,
          body: draft.body,
          document_ids: draft.attachments.map((file) => file.id),
          delivery_contract: "managed",
          scheduled_for: preview.scheduled_for,
          ...(activeEvidence?.activityId && { review_activity_id: activeEvidence.activityId }),
        }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const classified = scheduleErrorText(response.status, payload, draft.attachments);
        if (classified.kind === "review_required") {
          const hm12 = refusedReplyEvidence({ payload }, draft.version);
          if (hm12) setRefusedEvidence({ version: draft.version, evidence: hm12 });
          setConflict(true);
          setStatus(classified.message);
          await load(undefined, { keepConflict: true });
          return;
        }
        setConflict(classified.kind === "conflict");
        setStatus(classified.message);
        return;
      }
      setRefusedEvidence(null);
      setScheduleOpen(false);
      await load();
    } catch {
      setStatus("Could not confirm that scheduled send. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function runAction(action: "send-now" | "cancel") {
    if (!draft || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const receipt = await postScheduleAction(request, draft.draftId, action, {
        idempotency_key: crypto.randomUUID(),
        version: draft.version,
      });
      await load();
      if (receipt.state === "cancelled") {
        setStatus("Scheduled send cancelled. You can edit this reply again.");
      } else if (receipt.state === "ready") {
        setStatus("Sending now. Delivery is pending.");
      } else if (receipt.state === "started") {
        setStatus(
          action === "cancel" ? "Sending already started, so it couldn’t be cancelled." : "Sending already started.",
        );
      } else if (receipt.state === "confirmed_sent") {
        setStatus("This reply was already sent.");
      } else {
        setStatus("This reply failed to send.");
      }
    } catch (caught: unknown) {
      const code = isRecord(caught) && typeof caught.status === "number" ? caught.status : 0;
      const payload = isRecord(caught) ? caught.payload : null;
      const classified = scheduleErrorText(code, payload, draft.attachments);
      if (classified.kind === "review_required") {
        const hm12 = refusedReplyEvidence(caught, draft.version);
        if (hm12) setRefusedEvidence({ version: draft.version, evidence: hm12 });
        setConflict(true);
        setStatus(classified.message);
        await load(undefined, { keepConflict: true });
        return;
      }
      setConflict(classified.kind === "conflict");
      setStatus(classified.message);
    } finally {
      setBusy(false);
    }
  }

  const showReload = conflict || Boolean(activeEvidence);

  return (
    <section className="doc-chat__proposal" aria-label="Reply draft preview">
      <p className="doc-chat__proposal-for">
        <strong>{draft.subject}</strong>
        {draft.to ? ` · To ${draft.to}` : ""}
      </p>
      {draft.attachments.length > 0 && (
        <p className="doc-chat__note">Attachments: {draft.attachments.map((file) => file.name).join(", ")}</p>
      )}
      {activeEvidence && (
        <section aria-label="Newer partner reply">
          <p role="alert">
            {activeEvidence.reason === "newer_partner_reply"
              ? "A newer partner reply was recorded. Review it before sending."
              : "The evidence needed to send this reply is unavailable."}
          </p>
          {activeEvidence.body && <blockquote>{sourceExcerptText(activeEvidence.body)}</blockquote>}
        </section>
      )}
      {canSchedule && (
        <div className="doc-chat__waiting-actions">
          <button
            type="button"
            className="btn"
            aria-expanded={scheduleOpen}
            disabled={busy}
            onClick={() => setScheduleOpen((open) => !open)}
          >
            Send later
          </button>
        </div>
      )}
      {scheduleOpen && canSchedule && (
        <SendLaterPicker
          draftId={draft.draftId}
          disabled={busy}
          request={request}
          onClose={() => setScheduleOpen(false)}
          onApprove={(preview) => void approveScheduled(preview)}
        />
      )}
      {draft.schedule.kind !== "none" && (
        <ScheduledSendStatus
          schedule={draft.schedule}
          timeZone={timeZone}
          busy={busy}
          canControl={!conflict}
          onSendNow={() => void runAction("send-now")}
          onCancel={() => void runAction("cancel")}
        />
      )}
      {status && !activeEvidence && <p role={conflict ? "alert" : "status"}>{status}</p>}
      {showReload && (
        <div className="doc-chat__waiting-actions">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => {
              setStatus(null);
              void load();
            }}
          >
            Reload draft
          </button>
        </div>
      )}
    </section>
  );
}
