import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

export const SCALAR_DEAL_FIELDS = [
  "name",
  "kind",
  "reason",
  "owner_user_id",
  "market_id",
  "market_city",
  "closed_value",
  "parking_reason",
  "parking_note",
  "needs_attention",
  "renews_lease_id",
] as const;

export type ScalarDealField = (typeof SCALAR_DEAL_FIELDS)[number];
type ScalarDealValue = string | number | boolean | null;

type KnownScalarValue = { known: true; value: ScalarDealValue } | { known: false; value: null };
type HistoricalSourceSide = "before" | "after";

type HistoricalFieldSource = {
  kind: "change" | "imported_change";
  id: string;
  side: HistoricalSourceSide;
};

type ScalarFieldHistorySource =
  | { kind: "partner_edit" }
  | { kind: "job"; job: string }
  | {
      kind: "restore";
      receipt_id: string;
      source_kind: "change" | "imported_change" | "multi";
      source_ref: string;
    }
  | {
      kind: "restore_undo";
      receipt_id: string;
      undoes_restore_id: string;
    }
  | { kind: "imported"; cause: string };

type ScalarFieldHistoryEntry = {
  source_kind: "change" | "imported_change";
  change_id: string;
  action: "insert" | "update" | "imported";
  changed_at: string;
  who: string | null;
  job: string | null;
  source: ScalarFieldHistorySource;
  before: KnownScalarValue;
  after: KnownScalarValue;
  restorable: boolean;
};

type ScalarDealFieldHistory = {
  field: ScalarDealField;
  current_value: ScalarDealValue;
  current_version: number;
  history: ScalarFieldHistoryEntry[];
};

type DealFieldRestoreEntry = {
  field: ScalarDealField;
  before: ScalarDealValue;
  after: ScalarDealValue;
  before_version: number;
  after_version: number;
  source?: HistoricalFieldSource;
};

type DealFieldRestoreSummary = {
  receipt_id: string;
  deal_id: string;
  source_kind: "change" | "imported_change" | "multi";
  source_ref: string;
  change_id: number;
  actor: string | null;
  who: string | null;
  restored_at: string;
  undo_expires_at: string;
  undoable: boolean;
  undone_at: string | null;
  undo_receipt_id: string | null;
  fields: DealFieldRestoreEntry[];
};

export type DealScalarFieldHistory = {
  deal_id: string;
  fields: ScalarDealFieldHistory[];
  recent_restores: DealFieldRestoreSummary[];
};

type RestoreFieldSelection = {
  field: ScalarDealField;
  expected_version: number;
  source: HistoricalFieldSource;
  expected_value?: ScalarDealValue;
};

export type RestoreDealFieldsBody = {
  idempotency_key: string;
  fields: RestoreFieldSelection[];
};

export type DealFieldRestoreReceipt = {
  receipt_id: string;
  deal_id: string;
  kind: "restore";
  source: "restore";
  historical_source: {
    kind: "change" | "imported_change" | "multi";
    ref: string;
  };
  change_id: number;
  actor: string;
  who: string | null;
  restored_at: string;
  undo_expires_at: string;
  fields: DealFieldRestoreEntry[];
};

export type DealFieldUndoReceipt = {
  receipt_id: string;
  deal_id: string;
  kind: "undo";
  source: "restore_undo";
  undoes_restore_id: string;
  change_id: number;
  actor: string;
  who: string | null;
  undone_at: string;
  already_undone?: true;
  fields: DealFieldRestoreEntry[];
};

export type DealFieldHistoryClient = {
  readFieldHistory(
    dealId: string,
    options: { fields?: readonly ScalarDealField[]; signal: AbortSignal },
  ): Promise<unknown>;
  restoreFields(dealId: string, body: RestoreDealFieldsBody, options: { signal: AbortSignal }): Promise<unknown>;
  undoRestore(
    dealId: string,
    receiptId: string,
    body: { idempotency_key: string },
    options: { signal: AbortSignal },
  ): Promise<unknown>;
};

type ValueLabels = {
  users?: Readonly<Record<string, string>>;
  markets?: Readonly<Record<string, string>>;
  leases?: Readonly<Record<string, string>>;
};

type MountDealFieldHistoryOptions = {
  dealId: string;
  client?: DealFieldHistoryClient;
  csrfToken?: string | (() => string | null | undefined);
  fetchImpl?: typeof fetch;
  fields?: readonly ScalarDealField[];
  labels?: ValueLabels;
  now?: () => number;
  newIdempotencyKey?: () => string;
  onMutated?: (
    event: { kind: "restore"; receipt: DealFieldRestoreReceipt } | { kind: "undo"; receipt: DealFieldUndoReceipt },
  ) => void;
};

class DealFieldHistoryHttpError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly hint: string | null;
  readonly staleFields: ScalarDealField[];
  readonly changedFields: ScalarDealField[];
  readonly fields: ScalarDealField[];
  readonly currentVersions: Record<string, number>;
  readonly expired: boolean;
  readonly undoExpiresAt: string | null;

  constructor(options: {
    status: number;
    code: string | null;
    hint: string | null;
    staleFields: ScalarDealField[];
    changedFields: ScalarDealField[];
    fields: ScalarDealField[];
    currentVersions: Record<string, number>;
    expired: boolean;
    undoExpiresAt: string | null;
  }) {
    super(options.hint || options.code || `Request failed with status ${options.status}`);
    this.name = "DealFieldHistoryHttpError";
    this.status = options.status;
    this.code = options.code;
    this.hint = options.hint;
    this.staleFields = options.staleFields;
    this.changedFields = options.changedFields;
    this.fields = options.fields;
    this.currentVersions = options.currentVersions;
    this.expired = options.expired;
    this.undoExpiresAt = options.undoExpiresAt;
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POSITIVE_INT8 = /^[1-9]\d{0,18}$/;

const FIELD_LABELS: Readonly<Record<ScalarDealField, string>> = {
  name: "Deal name",
  kind: "Deal kind",
  reason: "Deal reason",
  owner_user_id: "Deal owner",
  market_id: "Market",
  market_city: "Recorded city",
  closed_value: "Closed value",
  parking_reason: "Parking reason",
  parking_note: "Parking note",
  needs_attention: "Needs attention",
  renews_lease_id: "Renewed lease",
};

const DEAL_KIND_LABELS: Readonly<Record<string, string>> = {
  lease: "Lease",
  purchase: "Purchase",
  sale_leaseback: "Sale-leaseback",
  build_to_suit: "Build-to-suit",
  other: "Other",
};

const DEAL_REASON_LABELS: Readonly<Record<string, string>> = {
  start_up: "Start-up",
  startup: "Start-up",
  relocation: "Relocation",
  expansion: "Expansion",
  renewal: "Renewal",
  additional_office: "Additional office",
};

const PARKING_REASON_LABELS: Readonly<Record<string, string>> = {
  prospect_never_active: "Prospect never active",
  client_paused: "Client paused",
  other: "Other",
};

const JOB_LABELS: Readonly<Record<string, string>> = {
  old_system: "Earlier system",
  mail_capture: "Mail capture",
  call_capture: "Call capture",
  agent: "Assistant",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isScalarDealField(value: unknown): value is ScalarDealField {
  return typeof value === "string" && SCALAR_DEAL_FIELDS.some((field) => field === value);
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isIsoStamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isScalarDealValue(value: unknown): value is ScalarDealValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  return typeof value === "number" && Number.isFinite(value);
}

function parseKnownScalarValue(raw: unknown): KnownScalarValue {
  if (!isRecord(raw) || typeof raw.known !== "boolean") throw Error("Invalid known value");
  if (!raw.known) {
    if (raw.value !== null) throw Error("Unknown scalar value must carry null");
    return { known: false, value: null };
  }
  if (!isScalarDealValue(raw.value)) throw Error("Invalid scalar value");
  return { known: true, value: raw.value };
}

function parseHistoricalSource(raw: unknown): HistoricalFieldSource {
  if (!isRecord(raw)) throw Error("Invalid historical source");
  if (raw.kind !== "change" && raw.kind !== "imported_change") throw Error("Invalid historical source kind");
  if (typeof raw.id !== "string") throw Error("Invalid historical source id");
  if (raw.kind === "change" && !POSITIVE_INT8.test(raw.id)) throw Error("Invalid change source id");
  if (raw.kind === "imported_change" && !UUID_PATTERN.test(raw.id)) throw Error("Invalid imported source id");
  if (raw.side !== "before" && raw.side !== "after") throw Error("Invalid historical source side");
  return { kind: raw.kind, id: raw.id, side: raw.side };
}

function parseHistorySource(raw: unknown): ScalarFieldHistorySource {
  if (!isRecord(raw) || typeof raw.kind !== "string") throw Error("Invalid history source");
  if (raw.kind === "partner_edit") return { kind: "partner_edit" };
  if (raw.kind === "job" && typeof raw.job === "string") return { kind: "job", job: raw.job };
  if (
    raw.kind === "restore" &&
    typeof raw.receipt_id === "string" &&
    UUID_PATTERN.test(raw.receipt_id) &&
    (raw.source_kind === "change" || raw.source_kind === "imported_change" || raw.source_kind === "multi") &&
    typeof raw.source_ref === "string"
  ) {
    return {
      kind: "restore",
      receipt_id: raw.receipt_id,
      source_kind: raw.source_kind,
      source_ref: raw.source_ref,
    };
  }
  if (
    raw.kind === "restore_undo" &&
    typeof raw.receipt_id === "string" &&
    UUID_PATTERN.test(raw.receipt_id) &&
    typeof raw.undoes_restore_id === "string" &&
    UUID_PATTERN.test(raw.undoes_restore_id)
  ) {
    return {
      kind: "restore_undo",
      receipt_id: raw.receipt_id,
      undoes_restore_id: raw.undoes_restore_id,
    };
  }
  if (raw.kind === "imported" && typeof raw.cause === "string") return { kind: "imported", cause: raw.cause };
  throw Error("Invalid history source payload");
}

function parseRestoreEntry(raw: unknown): DealFieldRestoreEntry {
  if (
    !isRecord(raw) ||
    !isScalarDealField(raw.field) ||
    !isScalarDealValue(raw.before) ||
    !isScalarDealValue(raw.after) ||
    !isNonNegativeSafeInt(raw.before_version) ||
    !isNonNegativeSafeInt(raw.after_version)
  ) {
    throw Error("Invalid restore field entry");
  }
  const entry: DealFieldRestoreEntry = {
    field: raw.field,
    before: raw.before,
    after: raw.after,
    before_version: raw.before_version,
    after_version: raw.after_version,
  };
  if (raw.source !== undefined) entry.source = parseHistoricalSource(raw.source);
  return entry;
}

export function parseFieldHistory(value: unknown): DealScalarFieldHistory {
  if (
    !isRecord(value) ||
    typeof value.deal_id !== "string" ||
    !UUID_PATTERN.test(value.deal_id) ||
    !Array.isArray(value.fields) ||
    !Array.isArray(value.recent_restores)
  ) {
    throw Error("Invalid deal field history response");
  }

  const fields: ScalarDealFieldHistory[] = value.fields.map((item: unknown) => {
    if (
      !isRecord(item) ||
      !isScalarDealField(item.field) ||
      !isScalarDealValue(item.current_value) ||
      !isNonNegativeSafeInt(item.current_version) ||
      !Array.isArray(item.history)
    ) {
      throw Error("Invalid field history item");
    }
    const history: ScalarFieldHistoryEntry[] = item.history.map((entry: unknown) => {
      if (
        !isRecord(entry) ||
        (entry.source_kind !== "change" && entry.source_kind !== "imported_change") ||
        typeof entry.change_id !== "string" ||
        (entry.action !== "insert" && entry.action !== "update" && entry.action !== "imported") ||
        !isIsoStamp(entry.changed_at) ||
        (entry.who !== null && typeof entry.who !== "string") ||
        (entry.job !== null && typeof entry.job !== "string") ||
        typeof entry.restorable !== "boolean"
      ) {
        throw Error("Invalid history entry");
      }
      return {
        source_kind: entry.source_kind,
        change_id: entry.change_id,
        action: entry.action,
        changed_at: entry.changed_at,
        who: entry.who,
        job: entry.job,
        source: parseHistorySource(entry.source),
        before: parseKnownScalarValue(entry.before),
        after: parseKnownScalarValue(entry.after),
        restorable: entry.restorable,
      };
    });
    return {
      field: item.field,
      current_value: item.current_value,
      current_version: item.current_version,
      history,
    };
  });

  const recent_restores: DealFieldRestoreSummary[] = value.recent_restores.map((item: unknown) => {
    if (
      !isRecord(item) ||
      typeof item.receipt_id !== "string" ||
      !UUID_PATTERN.test(item.receipt_id) ||
      typeof item.deal_id !== "string" ||
      !UUID_PATTERN.test(item.deal_id) ||
      (item.source_kind !== "change" && item.source_kind !== "imported_change" && item.source_kind !== "multi") ||
      typeof item.source_ref !== "string" ||
      !isNonNegativeSafeInt(item.change_id) ||
      (item.actor !== null && typeof item.actor !== "string") ||
      (item.who !== null && typeof item.who !== "string") ||
      !isIsoStamp(item.restored_at) ||
      !isIsoStamp(item.undo_expires_at) ||
      typeof item.undoable !== "boolean" ||
      (item.undone_at !== null && !isIsoStamp(item.undone_at)) ||
      (item.undo_receipt_id !== null &&
        (typeof item.undo_receipt_id !== "string" || !UUID_PATTERN.test(item.undo_receipt_id))) ||
      !Array.isArray(item.fields)
    ) {
      throw Error("Invalid restore summary");
    }
    return {
      receipt_id: item.receipt_id,
      deal_id: item.deal_id,
      source_kind: item.source_kind,
      source_ref: item.source_ref,
      change_id: item.change_id,
      actor: item.actor,
      who: item.who,
      restored_at: item.restored_at,
      undo_expires_at: item.undo_expires_at,
      undoable: item.undoable,
      undone_at: item.undone_at,
      undo_receipt_id: item.undo_receipt_id,
      fields: item.fields.map(parseRestoreEntry),
    };
  });

  return { deal_id: value.deal_id, fields, recent_restores };
}

export function parseRestoreReceipt(value: unknown): DealFieldRestoreReceipt {
  if (
    !isRecord(value) ||
    typeof value.receipt_id !== "string" ||
    !UUID_PATTERN.test(value.receipt_id) ||
    typeof value.deal_id !== "string" ||
    !UUID_PATTERN.test(value.deal_id) ||
    value.kind !== "restore" ||
    value.source !== "restore" ||
    !isRecord(value.historical_source) ||
    (value.historical_source.kind !== "change" &&
      value.historical_source.kind !== "imported_change" &&
      value.historical_source.kind !== "multi") ||
    typeof value.historical_source.ref !== "string" ||
    !isNonNegativeSafeInt(value.change_id) ||
    typeof value.actor !== "string" ||
    (value.who !== null && typeof value.who !== "string") ||
    !isIsoStamp(value.restored_at) ||
    !isIsoStamp(value.undo_expires_at) ||
    !Array.isArray(value.fields)
  ) {
    throw Error("Invalid restore receipt");
  }
  return {
    receipt_id: value.receipt_id,
    deal_id: value.deal_id,
    kind: "restore",
    source: "restore",
    historical_source: {
      kind: value.historical_source.kind,
      ref: value.historical_source.ref,
    },
    change_id: value.change_id,
    actor: value.actor,
    who: value.who,
    restored_at: value.restored_at,
    undo_expires_at: value.undo_expires_at,
    fields: value.fields.map(parseRestoreEntry),
  };
}

export function parseUndoReceipt(value: unknown): DealFieldUndoReceipt {
  if (
    !isRecord(value) ||
    typeof value.receipt_id !== "string" ||
    !UUID_PATTERN.test(value.receipt_id) ||
    typeof value.deal_id !== "string" ||
    !UUID_PATTERN.test(value.deal_id) ||
    value.kind !== "undo" ||
    value.source !== "restore_undo" ||
    typeof value.undoes_restore_id !== "string" ||
    !UUID_PATTERN.test(value.undoes_restore_id) ||
    !isNonNegativeSafeInt(value.change_id) ||
    typeof value.actor !== "string" ||
    (value.who !== null && typeof value.who !== "string") ||
    !isIsoStamp(value.undone_at) ||
    (value.already_undone !== undefined && value.already_undone !== true) ||
    !Array.isArray(value.fields)
  ) {
    throw Error("Invalid undo receipt");
  }
  const receipt: DealFieldUndoReceipt = {
    receipt_id: value.receipt_id,
    deal_id: value.deal_id,
    kind: "undo",
    source: "restore_undo",
    undoes_restore_id: value.undoes_restore_id,
    change_id: value.change_id,
    actor: value.actor,
    who: value.who,
    undone_at: value.undone_at,
    fields: value.fields.map(parseRestoreEntry),
  };
  if (value.already_undone === true) receipt.already_undone = true;
  return receipt;
}

function parseFieldList(raw: unknown): ScalarDealField[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isScalarDealField);
}

function parseVersionsMap(raw: unknown): Record<string, number> {
  if (!isRecord(raw)) return {};
  const result: Record<string, number> = {};
  for (const [key, version] of Object.entries(raw)) {
    if (isNonNegativeSafeInt(version)) result[key] = version;
  }
  return result;
}

export function parseFieldHistoryError(status: number, payload: unknown): DealFieldHistoryHttpError {
  if (!isRecord(payload)) {
    return new DealFieldHistoryHttpError({
      status,
      code: null,
      hint: null,
      staleFields: [],
      changedFields: [],
      fields: [],
      currentVersions: {},
      expired: false,
      undoExpiresAt: null,
    });
  }
  return new DealFieldHistoryHttpError({
    status,
    code: typeof payload.error === "string" ? payload.error : null,
    hint: typeof payload.hint === "string" ? payload.hint : null,
    staleFields: parseFieldList(payload.stale_fields),
    changedFields: parseFieldList(payload.changed_fields),
    fields: parseFieldList(payload.fields),
    currentVersions: parseVersionsMap(payload.current_versions),
    expired: payload.expired === true,
    undoExpiresAt: isIsoStamp(payload.undo_expires_at) ? payload.undo_expires_at : null,
  });
}

export function formatFieldLabel(field: ScalarDealField): string {
  return FIELD_LABELS[field];
}

export function formatPartnerName(name: string | null): string {
  if (!name) return "System";
  const first = name.trim().split(/\s+/)[0] ?? "";
  if (!first) return "System";
  const lowered = first.toLowerCase();
  if (lowered === "joe") return "Joe";
  if (lowered === "dell") return "Dell";
  return first.charAt(0).toUpperCase() + first.slice(1);
}

function formatCurrency(amount: number): string {
  const hasCents = Math.abs(amount % 1) > 1e-9;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: hasCents ? 2 : 0,
  }).format(amount);
}

function lookupLabel(map: Readonly<Record<string, string>> | undefined, id: string): string | null {
  if (!map) return null;
  if (Object.hasOwn(map, id)) return map[id] ?? null;
  const lowered = id.toLowerCase();
  for (const [key, label] of Object.entries(map)) {
    if (key.toLowerCase() === lowered) return label;
  }
  return null;
}

export function formatScalarValue(field: ScalarDealField, knownValue: KnownScalarValue, labels?: ValueLabels): string {
  if (!knownValue.known) return "Unknown";
  const { value } = knownValue;
  if (value === null) return "Empty";
  if (field === "closed_value") {
    return typeof value === "number" ? formatCurrency(value) : String(value);
  }
  if (field === "needs_attention") {
    return value === true ? "Yes" : "No";
  }
  if (field === "kind" && typeof value === "string") {
    return DEAL_KIND_LABELS[value] ?? value;
  }
  if (field === "reason" && typeof value === "string") {
    return DEAL_REASON_LABELS[value] ?? value;
  }
  if (field === "parking_reason" && typeof value === "string") {
    return PARKING_REASON_LABELS[value] ?? value;
  }
  if (field === "owner_user_id" && typeof value === "string") {
    const label = lookupLabel(labels?.users, value);
    return label ? formatPartnerName(label) : `Partner (${value.slice(0, 8)})`;
  }
  if (field === "market_id" && typeof value === "string") {
    return lookupLabel(labels?.markets, value) ?? `Market (${value.slice(0, 8)})`;
  }
  if (field === "renews_lease_id" && typeof value === "string") {
    return lookupLabel(labels?.leases, value) ?? `Lease (${value.slice(0, 8)})`;
  }
  return String(value);
}

export function scalarValuesEqual(field: ScalarDealField, a: ScalarDealValue, b: ScalarDealValue): boolean {
  if (a === null || b === null) return a === b;
  if (field === "closed_value") return Number(a) === Number(b);
  if (field === "owner_user_id" || field === "market_id" || field === "renews_lease_id") {
    return typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

function isRestorableValue(field: ScalarDealField, value: ScalarDealValue): boolean {
  switch (field) {
    case "name":
      return typeof value === "string" && value.trim().length > 0;
    case "owner_user_id":
      return typeof value === "string" && UUID_PATTERN.test(value);
    case "needs_attention":
      return typeof value === "boolean";
    case "closed_value":
      return value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0);
    case "market_id":
    case "renews_lease_id":
      return value === null || (typeof value === "string" && UUID_PATTERN.test(value));
    case "kind":
    case "reason":
    case "market_city":
    case "parking_reason":
    case "parking_note":
      return value === null || (typeof value === "string" && value.trim().length > 0);
  }
}

function formatSourceLabel(source: ScalarFieldHistorySource): string {
  switch (source.kind) {
    case "partner_edit":
      return "Partner edit";
    case "restore":
      return "Restored";
    case "restore_undo":
      return "Restore undone";
    case "imported":
      return "Imported";
    case "job":
      return JOB_LABELS[source.job] ?? "Automation";
  }
}

function formatEntryActor(entry: ScalarFieldHistoryEntry): string {
  if (entry.who) return formatPartnerName(entry.who);
  if (entry.job) return JOB_LABELS[entry.job] ?? "Automation";
  if (entry.source.kind === "imported") return "Imported";
  return "System";
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function formatFieldNames(fields: readonly ScalarDealField[]): string {
  const names = fields.map(formatFieldLabel);
  if (names.length === 0) return "One or more fields";
  if (names.length === 1) return names[0] ?? "A field";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

export function createDealFieldHistoryClient(
  options: { csrfToken?: string | (() => string | null | undefined); fetchImpl?: typeof fetch } = {},
): DealFieldHistoryClient {
  const runFetch = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const resolveCsrf = (): string | null => {
    if (typeof options.csrfToken === "function") return options.csrfToken() ?? null;
    return options.csrfToken ?? null;
  };

  async function requestJson(
    url: string,
    init: { method: "GET" | "POST"; body?: unknown; signal: AbortSignal },
  ): Promise<unknown> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (init.method === "POST") {
      headers["content-type"] = "application/json";
      const csrf = resolveCsrf();
      if (csrf) headers["x-carr-csrf"] = csrf;
    }
    const response = await runFetch(url, {
      method: init.method,
      credentials: "same-origin",
      headers,
      signal: init.signal,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    const text = await response.text();
    let payload: unknown = null;
    if (text.length > 0) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
    }
    if (!response.ok) throw parseFieldHistoryError(response.status, payload);
    return payload;
  }

  return {
    readFieldHistory(dealId, { fields, signal }) {
      const base = `/api/engine/deals/${encodeURIComponent(dealId)}/field-history`;
      if (!fields || fields.length === 0) return requestJson(base, { method: "GET", signal });
      const params = new URLSearchParams();
      for (const field of fields) params.append("field", field);
      return requestJson(`${base}?${params.toString()}`, { method: "GET", signal });
    },
    restoreFields(dealId, body, { signal }) {
      return requestJson(`/api/engine/deals/${encodeURIComponent(dealId)}/field-restore`, {
        method: "POST",
        body,
        signal,
      });
    },
    undoRestore(dealId, receiptId, body, { signal }) {
      return requestJson(
        `/api/engine/deals/${encodeURIComponent(dealId)}/field-restore/${encodeURIComponent(receiptId)}/undo`,
        {
          method: "POST",
          body,
          signal,
        },
      );
    },
  };
}

type SelectedTarget = {
  field: ScalarDealField;
  expectedVersion: number;
  currentValue: ScalarDealValue;
  targetValue: ScalarDealValue;
  source: HistoricalFieldSource;
  changedAt: string;
  actorLabel: string;
};

type BannerState =
  | { kind: "none" }
  | { kind: "status"; message: string }
  | { kind: "alert"; message: string; showReload: boolean };

type LoadState =
  | { kind: "expired" }
  | { kind: "loading"; data: DealScalarFieldHistory | null }
  | { kind: "ready"; data: DealScalarFieldHistory }
  | { kind: "unavailable"; data: DealScalarFieldHistory | null };

function selectionSignature(selections: readonly SelectedTarget[]): string {
  return [...selections]
    .sort((a, b) => a.field.localeCompare(b.field))
    .map(
      (item) =>
        `${item.field}|${item.expectedVersion}|${item.source.kind}|${item.source.id}|${item.source.side}|${JSON.stringify(item.targetValue)}`,
    )
    .join(";");
}

function selectionKey(source: HistoricalFieldSource): string {
  return `${source.kind}:${source.id}:${source.side}`;
}

function isAuthError(error: unknown): boolean {
  if (error instanceof DealFieldHistoryHttpError) return error.status === 401 || error.status === 403;
  return isRecord(error) && (error.status === 401 || error.status === 403);
}

function isDefinitiveRefusal(error: unknown): error is DealFieldHistoryHttpError {
  return (
    error instanceof DealFieldHistoryHttpError &&
    (error.status === 400 || error.status === 404 || error.status === 409 || error.status === 422)
  );
}

function applyRestoreToHistory(
  current: DealScalarFieldHistory,
  receipt: DealFieldRestoreReceipt,
): DealScalarFieldHistory {
  const byField = new Map<ScalarDealField, DealFieldRestoreEntry>();
  for (const entry of receipt.fields) byField.set(entry.field, entry);
  const summary: DealFieldRestoreSummary = {
    receipt_id: receipt.receipt_id,
    deal_id: receipt.deal_id,
    source_kind: receipt.historical_source.kind,
    source_ref: receipt.historical_source.ref,
    change_id: receipt.change_id,
    actor: receipt.actor,
    who: receipt.who,
    restored_at: receipt.restored_at,
    undo_expires_at: receipt.undo_expires_at,
    undoable: true,
    undone_at: null,
    undo_receipt_id: null,
    fields: receipt.fields,
  };
  return {
    deal_id: current.deal_id,
    fields: current.fields.map((item) => {
      const updated = byField.get(item.field);
      if (!updated) return item;
      return {
        ...item,
        current_value: updated.after,
        current_version: updated.after_version,
      };
    }),
    recent_restores: [summary, ...current.recent_restores.filter((item) => item.receipt_id !== receipt.receipt_id)],
  };
}

function applyUndoToHistory(current: DealScalarFieldHistory, receipt: DealFieldUndoReceipt): DealScalarFieldHistory {
  const byField = new Map<ScalarDealField, DealFieldRestoreEntry>();
  if (!receipt.already_undone) {
    for (const entry of receipt.fields) byField.set(entry.field, entry);
  }
  return {
    deal_id: current.deal_id,
    fields: current.fields.map((item) => {
      const updated = byField.get(item.field);
      if (!updated) return item;
      return {
        ...item,
        current_value: updated.after,
        current_version: updated.after_version,
      };
    }),
    recent_restores: current.recent_restores.map((item) =>
      item.receipt_id === receipt.undoes_restore_id
        ? {
            ...item,
            undoable: false,
            undone_at: receipt.undone_at,
            undo_receipt_id: receipt.receipt_id,
          }
        : item,
    ),
  };
}

export function mountDealFieldHistory(element: Element, options: MountDealFieldHistoryOptions) {
  if (!UUID_PATTERN.test(options.dealId)) throw Error("Invalid deal");
  const { dealId, fields: filterFields, labels, onMutated } = options;
  const clientOptions: {
    csrfToken?: string | (() => string | null | undefined);
    fetchImpl?: typeof fetch;
  } = {};
  if (options.csrfToken !== undefined) clientOptions.csrfToken = options.csrfToken;
  if (options.fetchImpl !== undefined) clientOptions.fetchImpl = options.fetchImpl;
  const client = options.client ?? createDealFieldHistoryClient(clientOptions);
  const now = options.now ?? (() => Date.now());
  const newKey = options.newIdempotencyKey ?? (() => crypto.randomUUID());

  const root = createRoot(element);
  const view = element.ownerDocument.defaultView;

  let loadState: LoadState = { kind: "loading", data: null };
  let banner: BannerState = { kind: "none" };
  let selections = new Map<ScalarDealField, SelectedTarget>();
  let reviewingRestore = false;
  let submittingRestore = false;
  let pendingUndoReceiptId: string | null = null;
  let pendingRestoreKey: { signature: string; key: string } | null = null;
  const pendingUndoKeys = new Map<string, string>();
  const locallyExpiredReceipts = new Set<string>();
  const locallyBlockedReceipts = new Map<string, ScalarDealField[]>();
  let disposed = false;
  let generation = 0;
  let controller = new AbortController();

  function clearPrivateState() {
    selections = new Map();
    reviewingRestore = false;
    submittingRestore = false;
    pendingUndoReceiptId = null;
    pendingRestoreKey = null;
    pendingUndoKeys.clear();
    locallyExpiredReceipts.clear();
    locallyBlockedReceipts.clear();
  }

  function expire() {
    ++generation;
    controller.abort();
    clearPrivateState();
    banner = { kind: "none" };
    loadState = { kind: "expired" };
    render();
  }

  view?.addEventListener("doctorcre-session-invalidated", expire);

  function selectHistoricalValue(
    fieldHistory: ScalarDealFieldHistory,
    entry: ScalarFieldHistoryEntry,
    side: HistoricalSourceSide,
  ) {
    if (submittingRestore || pendingUndoReceiptId !== null) return;
    const knownValue = side === "before" ? entry.before : entry.after;
    if (!entry.restorable || !knownValue.known) return;
    if (!isRestorableValue(fieldHistory.field, knownValue.value)) return;
    if (scalarValuesEqual(fieldHistory.field, fieldHistory.current_value, knownValue.value)) return;

    const source: HistoricalFieldSource = {
      kind: entry.source_kind,
      id: entry.change_id,
      side,
    };
    const existing = selections.get(fieldHistory.field);
    const next = new Map(selections);
    if (existing && selectionKey(existing.source) === selectionKey(source)) {
      next.delete(fieldHistory.field);
    } else {
      next.set(fieldHistory.field, {
        field: fieldHistory.field,
        expectedVersion: fieldHistory.current_version,
        currentValue: fieldHistory.current_value,
        targetValue: knownValue.value,
        source,
        changedAt: entry.changed_at,
        actorLabel: formatEntryActor(entry),
      });
    }
    selections = next;
    if (selections.size === 0) reviewingRestore = false;
    banner = { kind: "none" };
    render();
  }

  async function load(preserveBanner = false) {
    if (disposed || loadState.kind === "expired") return;
    const ticket = ++generation;
    controller.abort();
    controller = new AbortController();
    const previous = "data" in loadState ? loadState.data : null;
    loadState = { kind: "loading", data: previous };
    if (!preserveBanner) banner = { kind: "none" };
    render();
    try {
      const readOptions: { fields?: readonly ScalarDealField[]; signal: AbortSignal } = {
        signal: controller.signal,
      };
      if (filterFields !== undefined) readOptions.fields = filterFields;
      const raw = await client.readFieldHistory(dealId, readOptions);
      if (disposed || ticket !== generation) return;
      const parsed = parseFieldHistory(raw);
      selections = new Map();
      reviewingRestore = false;
      pendingRestoreKey = null;
      locallyExpiredReceipts.clear();
      locallyBlockedReceipts.clear();
      loadState = { kind: "ready", data: parsed };
    } catch (error) {
      if (disposed || ticket !== generation) return;
      if (isAuthError(error)) {
        expire();
        return;
      }
      loadState = { kind: "unavailable", data: previous };
    }
    render();
  }

  async function confirmRestore() {
    if (disposed || loadState.kind === "expired" || submittingRestore || selections.size === 0) return;
    const currentData = "data" in loadState ? loadState.data : null;
    if (!currentData) return;

    const ordered = SCALAR_DEAL_FIELDS.map((field) => selections.get(field)).filter(
      (item): item is SelectedTarget => item !== undefined,
    );
    if (ordered.length === 0) return;

    const signature = selectionSignature(ordered);
    const idempotencyKey =
      pendingRestoreKey && pendingRestoreKey.signature === signature ? pendingRestoreKey.key : newKey();
    pendingRestoreKey = { signature, key: idempotencyKey };

    const ticket = ++generation;
    controller.abort();
    controller = new AbortController();
    submittingRestore = true;
    banner = { kind: "none" };
    render();

    const body: RestoreDealFieldsBody = {
      idempotency_key: idempotencyKey,
      fields: ordered.map((item) => ({
        field: item.field,
        expected_version: item.expectedVersion,
        source: item.source,
        expected_value: item.targetValue,
      })),
    };

    try {
      const raw = await client.restoreFields(dealId, body, { signal: controller.signal });
      if (disposed || ticket !== generation) return;
      const receipt = parseRestoreReceipt(raw);
      submittingRestore = false;
      pendingRestoreKey = null;
      selections = new Map();
      reviewingRestore = false;
      const updatedData = applyRestoreToHistory(currentData, receipt);
      loadState = { kind: "ready", data: updatedData };
      const count = receipt.fields.length;
      banner = {
        kind: "status",
        message: count === 1 ? "Restored 1 field." : `Restored ${count} fields.`,
      };
      onMutated?.({ kind: "restore", receipt });
      render();
      void load(true);
    } catch (error) {
      if (disposed || ticket !== generation) return;
      submittingRestore = false;
      if (isAuthError(error)) {
        expire();
        return;
      }
      if (isDefinitiveRefusal(error)) {
        pendingRestoreKey = null;
        if (error.status === 409) {
          reviewingRestore = false;
          const conflicting = error.staleFields.length > 0 ? error.staleFields : error.fields;
          const fieldText = formatFieldNames(conflicting);
          banner = {
            kind: "alert",
            message: `${fieldText} changed since you opened this view. Reload history before restoring.`,
            showReload: true,
          };
        } else {
          banner = {
            kind: "alert",
            message: error.hint || "Selected fields could not be restored.",
            showReload: false,
          };
        }
      } else {
        banner = {
          kind: "alert",
          message: "Restore could not be confirmed. Click Confirm restore again to try again safely.",
          showReload: false,
        };
      }
      render();
    }
  }

  async function undoReceipt(receiptId: string) {
    if (disposed || loadState.kind === "expired" || submittingRestore || pendingUndoReceiptId !== null) return;
    const currentData = "data" in loadState ? loadState.data : null;
    if (!currentData) return;

    const existingKey = pendingUndoKeys.get(receiptId);
    const idempotencyKey = existingKey ?? newKey();
    pendingUndoKeys.set(receiptId, idempotencyKey);

    const ticket = ++generation;
    controller.abort();
    controller = new AbortController();
    pendingUndoReceiptId = receiptId;
    banner = { kind: "none" };
    render();

    try {
      const raw = await client.undoRestore(
        dealId,
        receiptId,
        { idempotency_key: idempotencyKey },
        {
          signal: controller.signal,
        },
      );
      if (disposed || ticket !== generation) return;
      const undo = parseUndoReceipt(raw);
      pendingUndoReceiptId = null;
      pendingUndoKeys.delete(receiptId);
      const updatedData = applyUndoToHistory(currentData, undo);
      loadState = { kind: "ready", data: updatedData };
      banner = {
        kind: "status",
        message: undo.already_undone ? "This restore was already undone." : "Restore undone.",
      };
      onMutated?.({ kind: "undo", receipt: undo });
      render();
      void load(true);
    } catch (error) {
      if (disposed || ticket !== generation) return;
      pendingUndoReceiptId = null;
      if (isAuthError(error)) {
        expire();
        return;
      }
      if (isDefinitiveRefusal(error)) {
        pendingUndoKeys.delete(receiptId);
        if (error.status === 409 && error.expired) {
          locallyExpiredReceipts.add(receiptId);
          banner = {
            kind: "alert",
            message: "This restore is past its 7-day undo window and can no longer be undone.",
            showReload: false,
          };
        } else if (error.status === 409 && error.changedFields.length > 0) {
          locallyBlockedReceipts.set(receiptId, error.changedFields);
          banner = {
            kind: "alert",
            message: `Cannot undo this restore because ${formatFieldNames(error.changedFields)} changed afterward. Reload history to inspect current values.`,
            showReload: true,
          };
        } else {
          banner = {
            kind: "alert",
            message: error.hint || "Undo could not be completed.",
            showReload: error.status === 409,
          };
        }
      } else {
        banner = {
          kind: "alert",
          message: "Undo could not be confirmed. Click Undo restore again to try again safely.",
          showReload: false,
        };
      }
      render();
    }
  }

  function render() {
    if (disposed) return;
    const data = "data" in loadState ? loadState.data : null;
    const busy = loadState.kind === "loading" || submittingRestore || pendingUndoReceiptId !== null;
    const selectedList = SCALAR_DEAL_FIELDS.map((field) => selections.get(field)).filter(
      (item): item is SelectedTarget => item !== undefined,
    );
    const currentNow = now();

    flushSync(() =>
      root.render(
        <section className="deal-field-history" aria-label="Deal field history">
          <header className="dfh-header">
            <div className="dfh-heading">
              <h2>Field history</h2>
              <p className="dfh-subtitle">
                Compare earlier deal values beside today&apos;s, restore selected fields together, or undo a restore
                within 7 days.
              </p>
            </div>
            {loadState.kind !== "expired" && (
              <button
                className="dfh-btn"
                type="button"
                data-action="reload-history"
                disabled={busy}
                onClick={() => void load(false)}
              >
                Reload history
              </button>
            )}
          </header>

          {loadState.kind === "expired" && (
            <div className="dfh-banner dfh-banner-alert" role="alert">
              <p>Session expired. Sign in again to view field history.</p>
            </div>
          )}

          {loadState.kind === "loading" && (
            <div className="dfh-banner dfh-banner-status" role="status" aria-live="polite">
              <p>Loading field history…</p>
            </div>
          )}

          {loadState.kind === "unavailable" && (
            <div className="dfh-banner dfh-banner-alert" role="alert">
              <p>Field history could not be loaded.</p>
              <button className="dfh-btn" type="button" data-action="try-again" onClick={() => void load(false)}>
                Try again
              </button>
            </div>
          )}

          {banner.kind === "status" && (
            <div className="dfh-banner dfh-banner-ok" role="status" aria-live="polite">
              <p>{banner.message}</p>
            </div>
          )}

          {banner.kind === "alert" && (
            <div className="dfh-banner dfh-banner-alert" role="alert">
              <p>{banner.message}</p>
              {banner.showReload && (
                <button
                  className="dfh-btn"
                  type="button"
                  data-action="reload-history"
                  disabled={busy}
                  onClick={() => void load(false)}
                >
                  Reload history
                </button>
              )}
            </div>
          )}

          {data && selectedList.length > 0 && (
            <section className="dfh-selection-bar" aria-label="Selected restore preview">
              <div className="dfh-selection-head">
                <h3>
                  Selected to restore ({selectedList.length} {selectedList.length === 1 ? "field" : "fields"})
                </h3>
                <button
                  className="dfh-btn dfh-btn-quiet"
                  type="button"
                  data-action="clear-selection"
                  disabled={submittingRestore}
                  onClick={() => {
                    selections = new Map();
                    reviewingRestore = false;
                    pendingRestoreKey = null;
                    render();
                  }}
                >
                  Clear selection
                </button>
              </div>
              <ul className="dfh-selection-list">
                {selectedList.map((item) => (
                  <li key={item.field} className="dfh-selection-item" data-selected-field={item.field}>
                    <span className="dfh-selection-field">{formatFieldLabel(item.field)}</span>
                    <span className="dfh-selection-diff">
                      {formatScalarValue(item.field, { known: true, value: item.currentValue }, labels)} {"->"}{" "}
                      <strong>{formatScalarValue(item.field, { known: true, value: item.targetValue }, labels)}</strong>
                    </span>
                    <span className="dfh-selection-meta">
                      From {item.actorLabel} · v{item.expectedVersion}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="dfh-selection-actions">
                {!reviewingRestore ? (
                  <button
                    className="dfh-btn dfh-btn-primary"
                    type="button"
                    data-action="review-restore"
                    disabled={busy}
                    onClick={() => {
                      reviewingRestore = true;
                      render();
                    }}
                  >
                    Review restore ({selectedList.length})
                  </button>
                ) : (
                  <div className="dfh-confirm-row">
                    <p className="dfh-confirm-copy">
                      Save these{" "}
                      {selectedList.length === 1 ? "1 restored value" : `${selectedList.length} restored values`} as one
                      new change? You can undo within 7 days.
                    </p>
                    <div className="dfh-confirm-buttons">
                      <button
                        className="dfh-btn dfh-btn-primary"
                        type="button"
                        data-action="confirm-restore"
                        disabled={submittingRestore}
                        onClick={() => void confirmRestore()}
                      >
                        {submittingRestore ? "Restoring…" : "Confirm restore"}
                      </button>
                      <button
                        className="dfh-btn dfh-btn-quiet"
                        type="button"
                        data-action="cancel-restore"
                        disabled={submittingRestore}
                        onClick={() => {
                          reviewingRestore = false;
                          render();
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}

          {data && data.recent_restores.length > 0 && (
            <section className="dfh-restores" aria-label="Recent restores">
              <h3>Recent restores</h3>
              <ul className="dfh-restore-list">
                {data.recent_restores.map((receipt) => {
                  const isUndone = receipt.undone_at !== null || receipt.undo_receipt_id !== null;
                  const isExpired =
                    locallyExpiredReceipts.has(receipt.receipt_id) || Date.parse(receipt.undo_expires_at) <= currentNow;
                  const blockedFields = locallyBlockedReceipts.get(receipt.receipt_id);
                  const canUndo = receipt.undoable && !isUndone && !isExpired && !blockedFields;
                  const isUndoing = pendingUndoReceiptId === receipt.receipt_id;
                  const actor = formatPartnerName(receipt.who ?? receipt.actor);

                  return (
                    <li key={receipt.receipt_id} className="dfh-restore-card" data-restore-receipt={receipt.receipt_id}>
                      <div className="dfh-restore-main">
                        <p className="dfh-restore-meta">
                          <strong>{actor}</strong> restored{" "}
                          {receipt.fields.length === 1 ? "1 field" : `${receipt.fields.length} fields`} on{" "}
                          <time dateTime={receipt.restored_at}>{formatTimestamp(receipt.restored_at)}</time>
                        </p>
                        <ul className="dfh-restore-fields">
                          {receipt.fields.map((entry) => (
                            <li key={`${receipt.receipt_id}:${entry.field}`}>
                              <span>{formatFieldLabel(entry.field)}:</span>{" "}
                              {formatScalarValue(entry.field, { known: true, value: entry.before }, labels)} {"->"}{" "}
                              <strong>
                                {formatScalarValue(entry.field, { known: true, value: entry.after }, labels)}
                              </strong>
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div className="dfh-restore-status">
                        {isUndone && (
                          <span className="dfh-badge dfh-badge-muted">
                            Undone{" "}
                            {receipt.undone_at ? (
                              <time dateTime={receipt.undone_at}>{formatTimestamp(receipt.undone_at)}</time>
                            ) : null}
                          </span>
                        )}
                        {!isUndone && isExpired && <span className="dfh-badge dfh-badge-muted">Undo window ended</span>}
                        {!isUndone && !isExpired && !canUndo && (
                          <span className="dfh-badge dfh-badge-warn">
                            {blockedFields
                              ? `Changed afterward (${formatFieldNames(blockedFields)})`
                              : "Changed after restore"}
                          </span>
                        )}
                        {canUndo && (
                          <div className="dfh-undo-control">
                            <span className="dfh-undo-until">
                              Undo until{" "}
                              <time dateTime={receipt.undo_expires_at}>{formatTimestamp(receipt.undo_expires_at)}</time>
                            </span>
                            <button
                              className="dfh-btn"
                              type="button"
                              data-undo-receipt={receipt.receipt_id}
                              disabled={busy}
                              onClick={() => void undoReceipt(receipt.receipt_id)}
                            >
                              {isUndoing ? "Undoing…" : "Undo restore"}
                            </button>
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {data && (
            <div className="dfh-fields">
              {data.fields.map((fieldHistory) => {
                const selected = selections.get(fieldHistory.field);
                return (
                  <article
                    key={fieldHistory.field}
                    className={`dfh-field-card${selected ? " dfh-field-card-selected" : ""}`}
                    data-field={fieldHistory.field}
                    data-field-version={fieldHistory.current_version}
                  >
                    <header className="dfh-field-head">
                      <div className="dfh-field-title">
                        <h3>{formatFieldLabel(fieldHistory.field)}</h3>
                        <span className="dfh-version-tag">
                          {fieldHistory.current_version === 0 ? "Original" : `v${fieldHistory.current_version}`}
                        </span>
                      </div>
                      <div className="dfh-current-value">
                        <span className="dfh-value-label">Current</span>
                        <span
                          className={`dfh-value-pill${fieldHistory.current_value === null ? " dfh-value-empty" : ""}`}
                        >
                          {formatScalarValue(
                            fieldHistory.field,
                            { known: true, value: fieldHistory.current_value },
                            labels,
                          )}
                        </span>
                      </div>
                    </header>

                    {fieldHistory.history.length === 0 ? (
                      <p className="dfh-empty-history">No recorded changes.</p>
                    ) : (
                      <ol className="dfh-entry-list">
                        {fieldHistory.history.map((entry) => {
                          const entryKey = `${entry.source_kind}:${entry.change_id}`;
                          const renderSide = (side: HistoricalSourceSide, sideLabel: string) => {
                            const sideValue = side === "before" ? entry.before : entry.after;
                            const formatted = formatScalarValue(fieldHistory.field, sideValue, labels);
                            const source: HistoricalFieldSource = {
                              kind: entry.source_kind,
                              id: entry.change_id,
                              side,
                            };
                            const key = selectionKey(source);
                            const isSelected = selected !== undefined && selectionKey(selected.source) === key;
                            const isCurrent =
                              sideValue.known &&
                              scalarValuesEqual(fieldHistory.field, fieldHistory.current_value, sideValue.value);
                            const selectable =
                              entry.restorable &&
                              sideValue.known &&
                              isRestorableValue(fieldHistory.field, sideValue.value) &&
                              !isCurrent;

                            return (
                              <div className="dfh-side" key={side}>
                                <span className="dfh-side-label">{sideLabel}</span>
                                <span
                                  className={`dfh-side-value${
                                    !sideValue.known
                                      ? " dfh-value-unknown"
                                      : sideValue.value === null
                                        ? " dfh-value-empty"
                                        : ""
                                  }`}
                                >
                                  {formatted}
                                </span>
                                {selectable && (
                                  <button
                                    className={`dfh-btn dfh-btn-select${isSelected ? " dfh-btn-selected" : ""}`}
                                    type="button"
                                    aria-pressed={isSelected}
                                    data-select-change={key}
                                    disabled={busy}
                                    onClick={() => selectHistoricalValue(fieldHistory, entry, side)}
                                  >
                                    {isSelected ? "Selected" : `Restore ${formatted}`}
                                  </button>
                                )}
                                {sideValue.known && isCurrent && (
                                  <span className="dfh-badge dfh-badge-muted">Matches current</span>
                                )}
                                {!sideValue.known && <span className="dfh-badge dfh-badge-muted">Not recorded</span>}
                              </div>
                            );
                          };

                          return (
                            <li key={entryKey} className="dfh-entry" data-history-entry={entryKey}>
                              <div className="dfh-entry-meta">
                                <span className="dfh-entry-actor">{formatEntryActor(entry)}</span>
                                <span className="dfh-badge">{formatSourceLabel(entry.source)}</span>
                                <time className="dfh-entry-time" dateTime={entry.changed_at}>
                                  {formatTimestamp(entry.changed_at)}
                                </time>
                                {!entry.restorable && (
                                  <span className="dfh-badge dfh-badge-warn">Merge change cannot be restored</span>
                                )}
                              </div>
                              <div className="dfh-entry-sides">
                                {renderSide("before", "Before")}
                                {renderSide("after", "After")}
                              </div>
                            </li>
                          );
                        })}
                      </ol>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>,
      ),
    );
  }

  void load(false);

  return {
    refresh: () => load(false),
    dispose() {
      disposed = true;
      ++generation;
      controller.abort();
      clearPrivateState();
      banner = { kind: "none" };
      loadState = { kind: "expired" };
      view?.removeEventListener("doctorcre-session-invalidated", expire);
      flushSync(() => root.unmount());
    },
  };
}
