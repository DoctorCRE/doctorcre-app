import { useId, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { z } from "zod";

// Zod probes dynamic code support when compiling object schemas unless jitless is set.
z.config({ jitless: true });

export type RecordKind = "deal" | "lead" | "client" | "vendor";
export type VisitSurface = "overview" | "beside";

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

type VisitChangeSource = {
  kind:
    | "call"
    | "invoice_email"
    | "copied"
    | "next_step"
    | "critical_date"
    | "document"
    | "activity"
    | "email"
    | "lead_stage_move";
  id: string;
};

export type VisitChange = {
  change_id: string;
  numeric_change_id: string | null;
  source_kind: "change" | "imported";
  table_name: string;
  action: "insert" | "update" | "delete" | "erase" | "imported";
  field: string | null;
  fields: string[];
  summary: string;
  prior_known: boolean;
  prior_value: JsonValue;
  new_known: boolean;
  new_value: JsonValue;
  changed_at: string;
  who: string | null;
  job: string | null;
  source: VisitChangeSource | null;
  open_url: string | null;
};

export type RecordVisitSnapshot = {
  record_kind: RecordKind;
  record_id: string;
  baseline: boolean;
  last_seen_change_id: string;
  last_seen_at: string | null;
  baseline_established_at: string | null;
  snapshot_change_id: string;
  snapshot_receipt: string;
  unseen_count: number;
  has_more: boolean;
  changed_fields: string[];
  changes: VisitChange[];
};

export type AcknowledgeVisitResult = {
  ok: true;
  record_kind: RecordKind;
  record_id: string;
  baseline_established: boolean;
  last_seen_change_id: string;
  last_seen_at: string;
  baseline_established_at: string;
  acknowledged_count: number;
};

type AckStatus = "pending" | "acknowledged" | "failed";

type SinceLastVisitState =
  | { status: "hidden" }
  | { status: "loading" }
  | { status: "quiet"; baseline: boolean; ackStatus: AckStatus }
  | { status: "ready"; snapshot: RecordVisitSnapshot; ackStatus: AckStatus }
  | { status: "unavailable" }
  | { status: "error" }
  | { status: "expired" };

type VisitRequester = (path: string, init: RequestInit) => Promise<Response>;

export type SinceLastVisitOptions = {
  recordKind: RecordKind;
  recordId: string;
  mode?: VisitSurface;
  visible?: boolean;
  limit?: number;
  request?: VisitRequester;
  onHighlightFields?: (fields: readonly string[]) => void;
  onAcknowledge?: (result: AcknowledgeVisitResult) => void;
};

export type SinceLastVisitHandle = {
  update: (next: Partial<SinceLastVisitOptions>) => void;
  setVisible: (visible: boolean) => void;
  refresh: () => void;
  clear: () => void;
  dispose: () => void;
};

type PendingAck = {
  idempotencyKey: string;
  snapshotReceipt: string;
  snapshotChangeId: string;
  recordKind: RecordKind;
  recordId: string;
};

const NON_NEGATIVE_INT64_RE = /^(?:0|[1-9]\d{0,18})$/;
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const NUMERIC_STRING_RE = /^-?\d+(?:\.\d+)?$/;
const MAX_LIMIT = 200;

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null) return true;
  if (typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (typeof value === "object") {
    return Object.values(value).every(isJsonValue);
  }
  return false;
}

const jsonValueSchema = z.custom<JsonValue>(isJsonValue, "Invalid JSON value");
const recordKindSchema = z.enum(["deal", "lead", "client", "vendor"]);
const changeSourceSchema = z.object({
  kind: z.enum([
    "call",
    "invoice_email",
    "copied",
    "next_step",
    "critical_date",
    "document",
    "activity",
    "email",
    "lead_stage_move",
  ]),
  id: z.string().min(1),
});

const visitChangeSchema = z.object({
  change_id: z.string().min(1),
  numeric_change_id: z.string().regex(NON_NEGATIVE_INT64_RE).nullable(),
  source_kind: z.enum(["change", "imported"]),
  table_name: z.string().min(1),
  action: z.enum(["insert", "update", "delete", "erase", "imported"]),
  field: z.string().min(1).nullable(),
  fields: z.array(z.string().min(1)),
  summary: z.string(),
  prior_known: z.boolean(),
  prior_value: jsonValueSchema,
  new_known: z.boolean(),
  new_value: jsonValueSchema,
  changed_at: z.string().min(1),
  who: z.string().nullable(),
  job: z.string().nullable(),
  source: changeSourceSchema.nullable(),
  open_url: z.string().nullable(),
});

const recordVisitSnapshotSchema = z.object({
  record_kind: recordKindSchema,
  record_id: z.string().min(1),
  baseline: z.boolean(),
  last_seen_change_id: z.string().regex(NON_NEGATIVE_INT64_RE),
  last_seen_at: z.string().nullable(),
  baseline_established_at: z.string().nullable(),
  snapshot_change_id: z.string().regex(NON_NEGATIVE_INT64_RE),
  snapshot_receipt: z.string().min(1),
  unseen_count: z.number().int().min(0),
  has_more: z.boolean(),
  changed_fields: z.array(z.string().min(1)),
  changes: z.array(visitChangeSchema),
});

const acknowledgeVisitResultSchema = z.object({
  ok: z.literal(true),
  record_kind: recordKindSchema,
  record_id: z.string().min(1),
  baseline_established: z.boolean(),
  last_seen_change_id: z.string().regex(NON_NEGATIVE_INT64_RE),
  last_seen_at: z.string().min(1),
  baseline_established_at: z.string().min(1),
  acknowledged_count: z.number().int().min(0),
});

const FIELD_LABELS: Record<string, string> = {
  phase: "Phase",
  name: "Name",
  kind: "Type",
  reason: "Reason",
  owner_user_id: "Owner",
  market_id: "Market",
  market_city: "Market",
  closed_value: "Deal value",
  parking_reason: "Parking reason",
  parking_note: "Parking note",
  needs_attention: "Needs attention",
  renews_lease_id: "Renewal lease",
  next_step: "Next step",
  resolution: "Step status",
  what: "Next step",
  due_on: "Due date",
  owner_party_id: "Step owner",
  critical_date: "Critical date",
  status: "Status",
  confirmed_at: "Confirmed",
  resolved_at: "Resolved",
  note: "Note",
  email: "Email",
  activity: "Activity",
  participants: "People",
  plan_date: "Plan date",
  document: "Document",
  city: "City",
  npi: "NPI",
  how_found: "How found",
  how_found_detail: "Source detail",
  county_fips: "County",
  stage: "Stage",
  lane: "Lane",
  segment: "Segment",
  estimated_lease_on: "Estimated lease",
  lease_estimate_source: "Estimate source",
  lease_estimate_confidence: "Estimate confidence",
  practice_stage: "Practice stage",
  lead_client_id: "Client",
  relationship_level: "Relationship",
  disposition: "Disposition",
  disposition_reason: "Disposition reason",
  is_target: "Target",
  offers: "Offers",
  seeking: "Seeking",
  relationship_origin: "Origin",
  rivalry_note: "Rivalry note",
  refers_business: "Refers business",
  client_type: "Client type",
  brand_id: "Brand",
  ended_on: "Ended",
  summary: "Note",
  deal: "Deal",
  client: "Client",
  party_role: "Role",
  party: "Record",
  client_brand: "Brand",
};

const SOURCE_LABELS: Record<VisitChangeSource["kind"], string> = {
  call: "Call",
  invoice_email: "Invoice email",
  copied: "Imported",
  next_step: "Next step",
  critical_date: "Critical date",
  document: "Document",
  activity: "Activity",
  email: "Email",
  lead_stage_move: "Stage update",
};

const JOB_LABELS: Record<string, string> = {
  cadence: "Nightly cadence",
  call_capture: "Call capture",
  invoice_email: "Invoice email",
  mail_intake: "Email intake",
};

const PARKING_LABELS: Record<string, string> = {
  client_paused: "Client paused",
  prospect_never_active: "Prospect never active",
  other: "Other",
};

const ENUM_LIKE_FIELDS = new Set(["phase", "stage", "status", "resolution", "kind", "disposition", "lane"]);

const currencyFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

const dayFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

const centralTimestampFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "America/Chicago",
});

function titleWords(raw: string): string {
  const words = raw.replaceAll("_", " ").trim();
  if (!words) return "";
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function buildVisitRequestUrl(recordKind: RecordKind, recordId: string, limit?: number): string {
  if (!recordId.trim()) throw new Error("Record ID is required");
  const base = `/api/engine/records/${encodeURIComponent(recordKind)}/${encodeURIComponent(recordId)}/visits`;
  if (limit === undefined) return base;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new Error("Visit limit must be an integer between 1 and 200");
  }
  return `${base}?limit=${limit}`;
}

export function parseRecordVisitSnapshot(
  input: unknown,
  expected: { recordKind: RecordKind; recordId: string },
): RecordVisitSnapshot {
  const parsed = recordVisitSnapshotSchema.parse(input);
  if (
    parsed.record_kind !== expected.recordKind ||
    parsed.record_id.toLowerCase() !== expected.recordId.toLowerCase()
  ) {
    throw new Error("Visit snapshot does not match the requested record");
  }
  return parsed;
}

export function parseAcknowledgeVisitResult(
  input: unknown,
  expected: { recordKind: RecordKind; recordId: string },
): AcknowledgeVisitResult {
  const parsed = acknowledgeVisitResultSchema.parse(input);
  if (
    parsed.record_kind !== expected.recordKind ||
    parsed.record_id.toLowerCase() !== expected.recordId.toLowerCase()
  ) {
    throw new Error("Visit acknowledgment does not match the requested record");
  }
  return parsed;
}

export function formatVisitFieldLabel(field: string): string {
  return FIELD_LABELS[field] ?? titleWords(field);
}

export function formatVisitValue(known: boolean, value: JsonValue, field?: string | null): string {
  if (!known) return "Unknown";
  if (value === null) return "None";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") {
    return field === "closed_value" ? currencyFormatter.format(value) : String(value);
  }
  if (typeof value === "string") {
    if (value === "") return "None";
    if (field === "closed_value" && NUMERIC_STRING_RE.test(value)) {
      return currencyFormatter.format(Number(value));
    }
    if (field === "parking_reason" && value in PARKING_LABELS) {
      return PARKING_LABELS[value] ?? value;
    }
    if (ISO_DAY_RE.test(value)) {
      const parsed = new Date(`${value}T00:00:00Z`);
      if (!Number.isNaN(parsed.getTime())) return dayFormatter.format(parsed);
    }
    if (field && ENUM_LIKE_FIELDS.has(field)) return titleWords(value);
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "None";
    return value.map((item) => formatVisitValue(true, item, null)).join(", ");
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return "None";
  return entries
    .filter(([key]) => !(key === "party_id" && "role" in value))
    .map(([key, entryValue]) => `${formatVisitFieldLabel(key)}: ${formatVisitValue(true, entryValue, key)}`)
    .join(", ");
}

export function formatVisitActor(change: VisitChange): string {
  const who = change.who?.trim();
  if (who) {
    const lower = who.toLowerCase();
    if (lower === "joe") return "Joe";
    if (lower === "dell") return "Dell";
    return who;
  }
  const job = change.job?.trim();
  if (job) return JOB_LABELS[job] ?? titleWords(job);
  if (change.source) return SOURCE_LABELS[change.source.kind];
  return "Recorded update";
}

function formatVisitSourceTag(change: VisitChange): string | null {
  if (!change.source) return null;
  const label = SOURCE_LABELS[change.source.kind];
  if (!change.who && !change.job) return null;
  return label;
}

function formatVisitTimestamp(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return centralTimestampFormatter.format(parsed);
}

export function safeVisitUrl(url: string | null): string | null {
  if (!url) return null;
  if (!url.startsWith("/") || url.startsWith("//") || /[\\\s]/.test(url)) return null;
  return url;
}

function defaultRequest(path: string, init: RequestInit): Promise<Response> {
  return fetch(path, { credentials: "same-origin", ...init });
}

type ControllerConfig = {
  recordKind: RecordKind;
  recordId: string;
  visible: boolean;
  limit: number | undefined;
  request: VisitRequester;
  onHighlightFields: ((fields: readonly string[]) => void) | undefined;
  onAcknowledge: ((result: AcknowledgeVisitResult) => void) | undefined;
  checkVisible: (() => boolean) | undefined;
};

export function createSinceLastVisitController(
  initial: SinceLastVisitOptions & { checkVisible?: () => boolean; tabVisible?: boolean },
) {
  const listeners = new Set<() => void>();
  let config: ControllerConfig = {
    recordKind: initial.recordKind,
    recordId: initial.recordId,
    visible: initial.visible ?? true,
    limit: initial.limit,
    request: initial.request ?? defaultRequest,
    onHighlightFields: initial.onHighlightFields,
    onAcknowledge: initial.onAcknowledge,
    checkVisible: initial.checkVisible,
  };

  let state: SinceLastVisitState = { status: "hidden" };
  let tabVisible = initial.tabVisible ?? true;
  let loadingFrom: Extract<SinceLastVisitState, { status: "ready" }> | null = null;
  let generation = 0;
  let activeController: AbortController | null = null;
  let pendingAck: PendingAck | null = null;
  let settledPromise: Promise<void> = Promise.resolve();
  let disposed = false;

  function emit() {
    for (const listener of listeners) listener();
  }

  function setState(next: SinceLastVisitState) {
    if (next.status !== "loading") loadingFrom = null;
    state = next;
    emit();
  }

  function clearHighlights() {
    config.onHighlightFields?.([]);
  }

  function isPaneVisible(): boolean {
    if (disposed || !config.visible) return false;
    return config.checkVisible ? config.checkVisible() : true;
  }

  function isVisibleNow(): boolean {
    return tabVisible && isPaneVisible();
  }

  function abortInFlight() {
    activeController?.abort();
    activeController = null;
  }

  function resetForNewRun(): { currentGen: number; signal: AbortSignal } {
    generation += 1;
    abortInFlight();
    const controller = new AbortController();
    activeController = controller;
    return { currentGen: generation, signal: controller.signal };
  }

  async function postAck(
    ack: PendingAck,
    currentGen: number,
    signal: AbortSignal,
    reloadRejectedReceipt = true,
  ): Promise<boolean> {
    if (disposed || currentGen !== generation || !isVisibleNow()) return false;
    const path = buildVisitRequestUrl(ack.recordKind, ack.recordId);
    const response = await config.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        idempotency_key: ack.idempotencyKey,
        snapshot_receipt: ack.snapshotReceipt,
        snapshot_change_id: ack.snapshotChangeId,
      }),
      signal,
    });
    if (disposed || currentGen !== generation) return false;
    if (response.status === 401) {
      pendingAck = null;
      clearHighlights();
      setState({ status: "expired" });
      return false;
    }
    if (response.status === 403 || response.status === 404) {
      pendingAck = null;
      clearHighlights();
      setState({ status: "unavailable" });
      return false;
    }
    if (response.status === 400) {
      const refusal = z
        .object({ error: z.literal("invalid_field_value"), fields: z.array(z.string()) })
        .safeParse(await response.json().catch(() => null));
      if (disposed || currentGen !== generation || !isVisibleNow()) return false;
      if (refusal.success && refusal.data.fields.includes("snapshot_receipt")) {
        pendingAck = null;
        if (reloadRejectedReceipt) {
          startLoad(false);
          await settledPromise;
        } else {
          setState({ status: "error" });
        }
        return false;
      }
    }
    if (!response.ok) {
      throw new Error("Could not save visit acknowledgment");
    }
    const parsed = parseAcknowledgeVisitResult(await response.json(), {
      recordKind: ack.recordKind,
      recordId: ack.recordId,
    });
    if (disposed || currentGen !== generation) return false;
    pendingAck = null;
    if (state.status === "ready") {
      setState({ status: "ready", snapshot: state.snapshot, ackStatus: "acknowledged" });
    } else if (state.status === "quiet") {
      setState({ status: "quiet", baseline: state.baseline, ackStatus: "acknowledged" });
    }
    config.onAcknowledge?.(parsed);
    return true;
  }

  function startLoad(reloadRejectedReceipt = true) {
    if (!isVisibleNow()) {
      generation += 1;
      abortInFlight();
      pendingAck = null;
      clearHighlights();
      setState({ status: "hidden" });
      return;
    }

    const { recordKind, recordId, limit } = config;
    loadingFrom =
      state.status === "ready" && state.snapshot.record_kind === recordKind && state.snapshot.record_id === recordId
        ? state
        : null;
    const { currentGen, signal } = resetForNewRun();
    pendingAck = null;
    clearHighlights();
    setState({ status: "loading" });

    settledPromise = (async () => {
      let snapshot: RecordVisitSnapshot;
      try {
        const path = buildVisitRequestUrl(recordKind, recordId, limit);
        const response = await config.request(path, { method: "GET", signal });
        if (disposed || currentGen !== generation || !isVisibleNow()) return;
        if (response.status === 401) {
          clearHighlights();
          setState({ status: "expired" });
          return;
        }
        if (response.status === 403 || response.status === 404) {
          clearHighlights();
          setState({ status: "unavailable" });
          return;
        }
        if (!response.ok) {
          clearHighlights();
          setState({ status: "error" });
          return;
        }
        snapshot = parseRecordVisitSnapshot(await response.json(), { recordKind, recordId });
      } catch {
        if (disposed || currentGen !== generation || signal.aborted) return;
        clearHighlights();
        setState({ status: "error" });
        return;
      }

      if (disposed || currentGen !== generation || !isVisibleNow()) return;

      if (snapshot.baseline) {
        clearHighlights();
        const ack: PendingAck = {
          idempotencyKey: crypto.randomUUID(),
          snapshotReceipt: snapshot.snapshot_receipt,
          snapshotChangeId: snapshot.snapshot_change_id,
          recordKind,
          recordId,
        };
        pendingAck = ack;
        setState({ status: "quiet", baseline: true, ackStatus: "pending" });
        try {
          await postAck(ack, currentGen, signal, reloadRejectedReceipt);
        } catch {
          if (disposed || currentGen !== generation || signal.aborted) return;
          setState({ status: "quiet", baseline: true, ackStatus: "failed" });
        }
        return;
      }

      if (snapshot.unseen_count === 0) {
        clearHighlights();
        setState({ status: "quiet", baseline: false, ackStatus: "acknowledged" });
        return;
      }

      const ack: PendingAck = {
        idempotencyKey: crypto.randomUUID(),
        snapshotReceipt: snapshot.snapshot_receipt,
        snapshotChangeId: snapshot.snapshot_change_id,
        recordKind,
        recordId,
      };
      pendingAck = ack;
      config.onHighlightFields?.(snapshot.changed_fields);
      flushSync(() => setState({ status: "ready", snapshot, ackStatus: "pending" }));

      try {
        await postAck(ack, currentGen, signal, reloadRejectedReceipt);
      } catch {
        if (disposed || currentGen !== generation || signal.aborted) return;
        if (state.status === "ready") {
          setState({ status: "ready", snapshot: state.snapshot, ackStatus: "failed" });
        }
      }
    })();
  }

  function resendAck() {
    if (disposed || !pendingAck || !isVisibleNow()) return;
    const ack = pendingAck;
    const { currentGen, signal } = resetForNewRun();
    if (state.status === "ready") {
      setState({ status: "ready", snapshot: state.snapshot, ackStatus: "pending" });
    } else if (state.status === "quiet") {
      setState({ status: "quiet", baseline: state.baseline, ackStatus: "pending" });
    }
    settledPromise = (async () => {
      try {
        await postAck(ack, currentGen, signal);
      } catch {
        if (disposed || currentGen !== generation || signal.aborted) return;
        if (state.status === "ready") {
          setState({ status: "ready", snapshot: state.snapshot, ackStatus: "failed" });
        } else if (state.status === "quiet") {
          setState({ status: "quiet", baseline: state.baseline, ackStatus: "failed" });
        }
      }
    })();
  }

  function loadNextPage() {
    if (disposed || state.status !== "ready" || !state.snapshot.has_more || !isVisibleNow()) return;
    if (pendingAck) {
      const ack = pendingAck;
      const { currentGen, signal } = resetForNewRun();
      setState({ status: "ready", snapshot: state.snapshot, ackStatus: "pending" });
      settledPromise = (async () => {
        try {
          const ok = await postAck(ack, currentGen, signal);
          if (ok && !disposed && currentGen === generation) {
            startLoad();
            await settledPromise;
          }
        } catch {
          if (disposed || currentGen !== generation || signal.aborted) return;
          if (state.status === "ready") {
            setState({ status: "ready", snapshot: state.snapshot, ackStatus: "failed" });
          }
        }
      })();
      return;
    }
    startLoad();
  }

  function setTabVisible(visible: boolean) {
    if (disposed || tabVisible === visible) return;
    tabVisible = visible;
    if (visible) {
      if (!isPaneVisible()) return;
      if (state.status === "hidden") startLoad();
      else if (state.status === "quiet" && pendingAck) resendAck();
      return;
    }
    generation += 1;
    abortInFlight();
    if (state.status === "loading") {
      const previous = loadingFrom;
      setState(previous ?? { status: "hidden" });
      if (previous) config.onHighlightFields?.(previous.snapshot.changed_fields);
    } else if ((state.status === "ready" || state.status === "quiet") && pendingAck) {
      setState({ ...state, ackStatus: "failed" });
    }
  }

  function setVisible(visible: boolean) {
    if (disposed) return;
    const wasHidden = state.status === "hidden";
    config = { ...config, visible };
    const nowVisible = isPaneVisible();
    if (!nowVisible) {
      if (!wasHidden) {
        generation += 1;
        abortInFlight();
        pendingAck = null;
        clearHighlights();
        setState({ status: "hidden" });
      }
      return;
    }
    if (wasHidden && tabVisible) {
      startLoad();
    }
  }

  function update(next: Partial<SinceLastVisitOptions>) {
    if (disposed) return;
    const prevKind = config.recordKind;
    const prevId = config.recordId;
    const prevLimit = config.limit;
    const wasHidden = state.status === "hidden";

    config = {
      recordKind: next.recordKind ?? config.recordKind,
      recordId: next.recordId ?? config.recordId,
      visible: next.visible ?? config.visible,
      limit: "limit" in next ? next.limit : config.limit,
      request: next.request ?? config.request,
      onHighlightFields: "onHighlightFields" in next ? next.onHighlightFields : config.onHighlightFields,
      onAcknowledge: "onAcknowledge" in next ? next.onAcknowledge : config.onAcknowledge,
      checkVisible: config.checkVisible,
    };

    const nowVisible = isPaneVisible();
    const targetChanged = prevKind !== config.recordKind || prevId !== config.recordId || prevLimit !== config.limit;
    if (!nowVisible || (targetChanged && !tabVisible)) {
      if (!wasHidden || targetChanged) {
        generation += 1;
        abortInFlight();
        pendingAck = null;
        clearHighlights();
        setState({ status: "hidden" });
      }
      return;
    }
    if (tabVisible && (wasHidden || targetChanged)) {
      startLoad();
    }
  }

  function clear() {
    if (disposed) return;
    generation += 1;
    abortInFlight();
    pendingAck = null;
    clearHighlights();
    setState({ status: "expired" });
  }

  function refresh() {
    if (!isVisibleNow()) return;
    startLoad();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    generation += 1;
    abortInFlight();
    pendingAck = null;
    clearHighlights();
    listeners.clear();
  }

  if (isVisibleNow()) {
    startLoad();
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    whenSettled: () => settledPromise,
    update,
    setVisible,
    setTabVisible,
    refresh,
    resendAck,
    loadNextPage,
    clear,
    dispose,
  };
}

type VisitController = ReturnType<typeof createSinceLastVisitController>;

function ChangeValueDiff({ change }: { change: VisitChange }) {
  if (change.action === "imported" && !change.prior_known && !change.new_known) {
    return (
      <p className="slv-diff">
        <span className="slv-unknown" data-visit-unknown>
          Earlier and new values unknown
        </span>
      </p>
    );
  }
  if (
    change.action === "insert" &&
    change.table_name !== "deal_phase_change" &&
    !change.prior_known &&
    change.new_known
  ) {
    return (
      <p className="slv-diff">
        <span className="slv-new" data-visit-new>
          {formatVisitValue(true, change.new_value, change.field)}
        </span>
      </p>
    );
  }
  return (
    <p className="slv-diff">
      <span className="slv-prior" data-visit-prior>
        {formatVisitValue(change.prior_known, change.prior_value, change.field)}
      </span>
      <span className="slv-arrow" aria-hidden="true">
        {" → "}
      </span>
      <span className="slv-new" data-visit-new>
        {formatVisitValue(change.new_known, change.new_value, change.field)}
      </span>
    </p>
  );
}

function SinceLastVisitView({
  controller,
  recordKind,
  recordId,
  mode,
}: {
  controller: VisitController;
  recordKind: RecordKind;
  recordId: string;
  mode: VisitSurface;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const [expanded, setExpanded] = useState(false);
  const headingId = useId();
  const listId = useId();

  if (
    state.status === "hidden" ||
    state.status === "loading" ||
    state.status === "quiet" ||
    state.status === "expired"
  ) {
    return null;
  }

  if (state.status === "unavailable") {
    return (
      <section
        className="since-last-visit"
        data-surface={mode}
        data-record-kind={recordKind}
        data-record-id={recordId}
        aria-labelledby={headingId}
      >
        <div className="slv-header">
          <h2 id={headingId} className="slv-title">
            Since your last visit
          </h2>
        </div>
        <p className="slv-message" role="status">
          Visit history is unavailable for this record.
        </p>
      </section>
    );
  }

  if (state.status === "error") {
    return (
      <section
        className="since-last-visit"
        data-surface={mode}
        data-record-kind={recordKind}
        data-record-id={recordId}
        aria-labelledby={headingId}
      >
        <div className="slv-header">
          <h2 id={headingId} className="slv-title">
            Since your last visit
          </h2>
        </div>
        <div className="slv-error-row">
          <p className="slv-message" role="status">
            Could not load recent changes.
          </p>
          <button type="button" className="slv-btn" data-visit-reload onClick={() => controller.refresh()}>
            Try again
          </button>
        </div>
      </section>
    );
  }

  const { snapshot, ackStatus } = state;
  const countLabel = snapshot.unseen_count === 1 ? "1 change" : `${snapshot.unseen_count} changes`;
  const lastVisited = snapshot.last_seen_at ? formatVisitTimestamp(snapshot.last_seen_at) : null;

  return (
    <section
      className="since-last-visit"
      data-surface={mode}
      data-record-kind={snapshot.record_kind}
      data-record-id={snapshot.record_id}
      aria-labelledby={headingId}
    >
      <div className="slv-header">
        <div className="slv-heading-group">
          <h2 id={headingId} className="slv-title">
            Since your last visit
          </h2>
          <span className="slv-count" data-visit-count>
            {countLabel}
          </span>
        </div>
        <button
          type="button"
          className="slv-toggle"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Hide changes" : "Show changes"}
        </button>
      </div>

      {lastVisited ? (
        <p className="slv-subtitle">
          Last visited <time dateTime={snapshot.last_seen_at ?? undefined}>{lastVisited}</time>
        </p>
      ) : null}

      {snapshot.changed_fields.length > 0 ? (
        <ul className="slv-fields" aria-label="Changed fields">
          {snapshot.changed_fields.map((field) => (
            <li key={field} className="slv-field-badge" data-changed-field={field}>
              {formatVisitFieldLabel(field)}
            </li>
          ))}
        </ul>
      ) : null}

      {snapshot.has_more ? (
        <div className="slv-pagination">
          <p className="slv-pagination-note">
            Showing first {snapshot.changes.length} of {snapshot.unseen_count} changes.
          </p>
          <button
            type="button"
            className="slv-btn"
            onClick={() => {
              setExpanded(true);
              controller.loadNextPage();
            }}
          >
            Open next page
          </button>
        </div>
      ) : null}

      {ackStatus === "failed" ? (
        <div className="slv-ack-warning" role="status">
          <span>Could not save your visit mark.</span>
          <button type="button" className="slv-btn" onClick={() => controller.resendAck()}>
            Try again
          </button>
        </div>
      ) : null}

      {expanded ? (
        <ol id={listId} className="slv-list">
          {snapshot.changes.map((change) => {
            const fieldText = change.fields.map(formatVisitFieldLabel).join(", ");
            const actor = formatVisitActor(change);
            const sourceTag = formatVisitSourceTag(change);
            const openHref = safeVisitUrl(change.open_url);
            return (
              <li key={change.change_id} className="slv-item" data-change-id={change.change_id}>
                <div className="slv-item-top">
                  {fieldText ? <span className="slv-item-field">{fieldText}</span> : null}
                  <span className="slv-item-summary">{change.summary}</span>
                </div>
                <ChangeValueDiff change={change} />
                <div className="slv-item-meta">
                  <span className="slv-actor">{actor}</span>
                  {sourceTag ? <span className="slv-source">{sourceTag}</span> : null}
                  <time className="slv-time" dateTime={change.changed_at}>
                    {formatVisitTimestamp(change.changed_at)}
                  </time>
                  {openHref ? (
                    <a className="slv-open" href={openHref}>
                      Open
                    </a>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      ) : null}
    </section>
  );
}

export function mountSinceLastVisit(container: HTMLElement, initial: SinceLastVisitOptions): SinceLastVisitHandle {
  const root = createRoot(container);
  const lifetime = new AbortController();
  let disposed = false;
  let current: SinceLastVisitOptions = { ...initial };

  const controller = createSinceLastVisitController({
    ...initial,
    tabVisible: container.ownerDocument.visibilityState === "visible",
    checkVisible: () =>
      container.isConnected && !container.closest("[hidden]") && !container.closest("dialog:not([open])"),
  });

  function render() {
    if (disposed) return;
    flushSync(() =>
      root.render(
        <SinceLastVisitView
          key={`${current.recordKind}:${current.recordId}`}
          controller={controller}
          recordKind={current.recordKind}
          recordId={current.recordId}
          mode={current.mode ?? "overview"}
        />,
      ),
    );
  }

  const win = container.ownerDocument.defaultView;
  win?.addEventListener(
    "doctorcre-session-invalidated",
    () => {
      controller.clear();
    },
    { signal: lifetime.signal },
  );
  // eslint-disable-next-line no-restricted-syntax -- Defers initial visit reads until a background tab becomes visible (Q08); one load on hidden-to-visible transition.
  container.ownerDocument.addEventListener(
    "visibilitychange",
    () => {
      if (disposed) return;
      controller.setTabVisible(container.ownerDocument.visibilityState === "visible");
    },
    { signal: lifetime.signal },
  );

  render();

  return {
    update(next) {
      if (disposed) return;
      current = { ...current, ...next };
      controller.update(next);
      render();
    },
    setVisible(visible) {
      if (disposed) return;
      current = { ...current, visible };
      controller.setVisible(visible);
    },
    refresh() {
      if (disposed) return;
      controller.refresh();
    },
    clear() {
      if (disposed) return;
      controller.clear();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      lifetime.abort();
      controller.dispose();
      root.unmount();
    },
  };
}
