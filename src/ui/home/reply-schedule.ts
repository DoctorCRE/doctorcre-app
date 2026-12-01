export type ScheduleChoice = "tomorrow" | "monday" | "pick";

export type SchedulePreview = Readonly<{
  scheduled_for: string;
  time_zone: string;
}>;

export type ReplyRelease = Readonly<{
  scheduled_for: string | null;
  ready_at: string | null;
  dispatched_at: string | null;
  review_required_at: string | null;
  outcome: "pending" | "confirmed_sent" | "failed";
  attempt_id: string | null;
  failure_reason: string | null;
}>;

export type ScheduleState =
  | { kind: "none" }
  | { kind: "waiting"; scheduledFor: string; canSendNow: true; canCancel: true }
  | { kind: "releasing"; scheduledFor: string; canCancel: true }
  | { kind: "dispatched"; scheduledFor: string };

export type ScheduleActionReceipt = Readonly<{
  draft_id: string;
  version: number;
  state: "ready" | "cancelled" | "started" | "confirmed_sent" | "failed";
  status?: string;
}>;

export type ScheduleFetch = (path: string, init?: RequestInit) => Promise<Response>;

const defaultTimeZone = "America/Chicago";
const localMinutePattern = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isIsoInstant = (value: unknown): value is string =>
  typeof value === "string" && Number.isFinite(Date.parse(value));
const nullableString = (value: unknown): string | null => (typeof value === "string" ? value : null);

export function parseReplyRelease(value: unknown): ReplyRelease | null {
  if (!isRecord(value)) return null;
  const outcome = value.outcome;
  if (outcome !== "pending" && outcome !== "confirmed_sent" && outcome !== "failed") return null;
  return {
    scheduled_for: isIsoInstant(value.scheduled_for) ? value.scheduled_for : null,
    ready_at: isIsoInstant(value.ready_at) ? value.ready_at : null,
    dispatched_at: isIsoInstant(value.dispatched_at) ? value.dispatched_at : null,
    review_required_at: isIsoInstant(value.review_required_at) ? value.review_required_at : null,
    outcome,
    attempt_id: nullableString(value.attempt_id),
    failure_reason: nullableString(value.failure_reason),
  };
}

export function deriveScheduleState(release: ReplyRelease | null): ScheduleState {
  if (!release?.scheduled_for) return { kind: "none" };
  if (release.review_required_at !== null) return { kind: "none" };
  if (release.dispatched_at !== null || release.outcome !== "pending")
    return { kind: "dispatched", scheduledFor: release.scheduled_for };
  const readyMs = release.ready_at ? Date.parse(release.ready_at) : Number.NaN;
  const scheduledMs = Date.parse(release.scheduled_for);
  if (Number.isFinite(readyMs) && readyMs < scheduledMs)
    return { kind: "releasing", scheduledFor: release.scheduled_for, canCancel: true };
  return { kind: "waiting", scheduledFor: release.scheduled_for, canSendNow: true, canCancel: true };
}

export function buildSchedulePreviewPath(draftId: string, choice: ScheduleChoice, localTime?: string): string {
  const params = new URLSearchParams({ choice });
  if (choice === "pick") {
    if (!localTime || !localMinutePattern.test(localTime)) throw Error("Enter a valid date and time.");
    params.set("local_time", localTime);
  }
  return `/api/engine/reply-drafts/${encodeURIComponent(draftId)}/schedule-preview?${params}`;
}

export function parseSchedulePreview(value: unknown): SchedulePreview {
  if (
    !isRecord(value) ||
    !isIsoInstant(value.scheduled_for) ||
    typeof value.time_zone !== "string" ||
    !value.time_zone.trim()
  )
    throw Error("Could not verify that send time.");
  return { scheduled_for: value.scheduled_for, time_zone: value.time_zone.trim() };
}

export function formatScheduledTime(iso: string, timeZone = defaultTimeZone): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  const options: Intl.DateTimeFormatOptions = {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  };
  try {
    return new Intl.DateTimeFormat("en-US", { ...options, timeZone }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-US", { ...options, timeZone: defaultTimeZone }).format(date);
  }
}

export function defaultPickLocalTime(now: Date, timeZone = defaultTimeZone): string {
  const tomorrow = new Date(now.getTime() + 86_400_000);
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: defaultTimeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  }
  return `${formatter.format(tomorrow)}T09:00`;
}

export function attachmentUnavailableMessage(
  payload: unknown,
  attachments?: readonly { id: string; name: string }[],
): string | null {
  if (!isRecord(payload) || payload.error !== "reply_attachment_unavailable") return null;
  const docId = typeof payload.document_id === "string" ? payload.document_id : null;
  const match = docId ? attachments?.find((file) => file.id === docId) : null;
  return match
    ? `Attachment “${match.name}” is no longer available. Review this draft before sending.`
    : "An attachment on this reply is no longer available. Review this draft before sending.";
}

export function scheduleErrorText(
  status: number,
  payload: unknown,
  attachments?: readonly { id: string; name: string }[],
): { kind: "pick_another" | "conflict" | "review_required" | "refused"; message: string } {
  const code = isRecord(payload) && typeof payload.error === "string" ? payload.error : "";
  const reason = isRecord(payload) && typeof payload.reason === "string" ? payload.reason : "";
  if (status === 422 && code === "pick_another_send_time") {
    return { kind: "pick_another", message: "That time isn’t available in your time zone. Pick another send time." };
  }
  const missingAttachment = status === 422 ? attachmentUnavailableMessage(payload, attachments) : null;
  if (missingAttachment) {
    return { kind: "refused", message: missingAttachment };
  }
  if (
    status === 409 &&
    code === "draft_changed" &&
    (reason === "newer_partner_reply" || reason === "review_evidence_unavailable")
  ) {
    return { kind: "review_required", message: "A newer partner reply was recorded. Review it before sending." };
  }
  if (status === 409 && (code === "version_conflict" || code === "draft_changed")) {
    return { kind: "conflict", message: "This reply changed. Review the updated card before continuing." };
  }
  if (status === 403) {
    return { kind: "refused", message: "Only the mailbox owner can change this reply’s schedule." };
  }
  if (status === 404) {
    return { kind: "refused", message: "This reply draft is no longer available." };
  }
  return { kind: "refused", message: "Could not confirm that schedule change. Try again." };
}

export function parseScheduleActionReceipt(value: unknown, draftId: string): ScheduleActionReceipt | null {
  if (!isRecord(value) || value.draft_id !== draftId) return null;
  if (typeof value.version !== "number" || !Number.isSafeInteger(value.version)) return null;
  const state = value.state;
  if (
    state !== "ready" &&
    state !== "cancelled" &&
    state !== "started" &&
    state !== "confirmed_sent" &&
    state !== "failed"
  )
    return null;
  return {
    draft_id: draftId,
    version: value.version,
    state,
    ...(typeof value.status === "string" && { status: value.status }),
  };
}

export async function fetchSchedulePreview(
  request: ScheduleFetch,
  draftId: string,
  choice: ScheduleChoice,
  localTime?: string,
  signal?: AbortSignal,
): Promise<SchedulePreview> {
  const path = buildSchedulePreviewPath(draftId, choice, localTime);
  const response = await request(path, {
    method: "GET",
    headers: { accept: "application/json" },
    ...(signal && { signal }),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(Error("Schedule preview refused"), { status: response.status, payload });
  return parseSchedulePreview(payload);
}

export async function postScheduleAction(
  request: ScheduleFetch,
  draftId: string,
  action: "send-now" | "cancel",
  args: { idempotency_key: string; version: number },
  signal?: AbortSignal,
): Promise<ScheduleActionReceipt> {
  const response = await request(`/api/engine/reply-drafts/${encodeURIComponent(draftId)}/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(args),
    ...(signal && { signal }),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(Error("Schedule action refused"), { status: response.status, payload });
  const receipt = parseScheduleActionReceipt(payload, draftId);
  if (!receipt) throw Error("Could not verify that schedule change.");
  return receipt;
}
