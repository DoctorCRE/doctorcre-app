import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { z } from "zod";

// Settings run on pages whose Content Security Policy blocks eval.
z.config({ jitless: true });

export const WARNING_PREFERENCES_PATH = "/api/engine/preferences/contract-date-warnings";

export const Q23_FUTURE_ONLY_NOTICE =
  "Schedule changes apply to future warning dates only. Missed past warning days are not sent retroactively.";

export const WARNING_GROUPS = [
  {
    key: "option_notice",
    label: "Option notice",
    hint: "Renewal, expansion, or termination notice deadlines",
  },
  {
    key: "lease_end",
    label: "Lease end",
    hint: "Lease expiration dates",
  },
  {
    key: "loi_expiry",
    label: "LOI expiry",
    hint: "Letter of intent expiration dates",
  },
  {
    key: "other",
    label: "Other critical dates",
    hint: "Due diligence, closing, and all other confirmed dates",
  },
] as const;

type WarningOffsetGroup = (typeof WARNING_GROUPS)[number]["key"];
type WarningOffsetMap = Record<WarningOffsetGroup, number[]>;
type DraftOffsets = Record<WarningOffsetGroup, string>;
type FieldKey = WarningOffsetGroup | "delivery_time";
type FieldErrors = Partial<Record<FieldKey, string>>;

const CLOCK_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_OFFSET_DAYS = 3650;
const MAX_OFFSET_COUNT = 10;

const offsetListSchema = z
  .array(z.int().min(1).max(MAX_OFFSET_DAYS))
  .max(MAX_OFFSET_COUNT)
  .refine((items) => new Set(items).size === items.length, { message: "Duplicate offsets" });

const warningOffsetsSchema = z.object({
  option_notice: offsetListSchema,
  lease_end: offsetListSchema,
  loi_expiry: offsetListSchema,
  other: offsetListSchema,
});

const warningPreferencesSchema = z.object({
  offsets: warningOffsetsSchema,
  delivery_time: z.string().regex(CLOCK_PATTERN),
  push_enabled: z.boolean(),
  push_to_device: z.boolean(),
  effective_from: z.iso.datetime({ offset: true }).nullable(),
  base_version: z.int().nonnegative(),
});

const warningPreferenceSaveResponseSchema = warningPreferencesSchema.extend({
  ok: z.literal(true),
});

const refusalBodySchema = z.object({
  error: z.string().optional(),
  fields: z.array(z.string()).optional(),
});

type WarningPreferences = z.infer<typeof warningPreferencesSchema>;

type DraftState = {
  offsets: DraftOffsets;
  delivery_time: string;
  push_enabled: boolean;
};

type ViewState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ended" }
  | { kind: "ready"; saved: WarningPreferences; draft: DraftState };

type PendingSaveKey = {
  signature: string;
  key: string;
};

export type DateReminderRequest = (path: string, init: RequestInit) => Promise<Response>;

export type DateReminderSettingsOptions = {
  request: DateReminderRequest;
  partnerName?: string;
};

export type DateReminderSettingsHandle = {
  dispose(): void;
};

const centralTimestamp = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  dateStyle: "medium",
  timeStyle: "short",
});

export function isValidDeliveryTime(value: string): boolean {
  return CLOCK_PATTERN.test(value);
}

export function formatOffsetInput(offsets: readonly number[]): string {
  return [...offsets].sort((a, b) => b - a).join(", ");
}

export function parseOffsetInput(raw: string): { ok: true; offsets: number[] } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, offsets: [] };
  if (/[,/]\s*[,/]|^[,/]|[,/]$/.test(trimmed)) {
    return { ok: false, error: "Separate day counts with commas or slashes." };
  }
  const parts = trimmed.split(/[\s,/]+/);
  if (parts.length > MAX_OFFSET_COUNT) {
    return { ok: false, error: `Enter at most ${MAX_OFFSET_COUNT} day counts.` };
  }
  const seen = new Set<number>();
  for (const part of parts) {
    if (!/^\d+$/.test(part)) {
      return { ok: false, error: `Use whole numbers from 1 to ${MAX_OFFSET_DAYS}.` };
    }
    const days = Number(part);
    if (!Number.isInteger(days) || days < 1 || days > MAX_OFFSET_DAYS) {
      return { ok: false, error: `Use whole numbers from 1 to ${MAX_OFFSET_DAYS}.` };
    }
    if (seen.has(days)) {
      return { ok: false, error: "Remove duplicate day counts." };
    }
    seen.add(days);
  }
  return { ok: true, offsets: [...seen].sort((a, b) => b - a) };
}

export function parseWarningPreferences(data: unknown): WarningPreferences {
  return warningPreferencesSchema.parse(data);
}

export function nextIdempotencyKey(
  previous: PendingSaveKey | null,
  signature: string,
  generate: () => string = () => crypto.randomUUID(),
): PendingSaveKey {
  if (previous?.signature === signature) return previous;
  return { signature, key: generate() };
}

function draftFromSaved(saved: WarningPreferences): DraftState {
  return {
    offsets: {
      option_notice: formatOffsetInput(saved.offsets.option_notice),
      lease_end: formatOffsetInput(saved.offsets.lease_end),
      loi_expiry: formatOffsetInput(saved.offsets.loi_expiry),
      other: formatOffsetInput(saved.offsets.other),
    },
    delivery_time: saved.delivery_time,
    push_enabled: saved.push_enabled,
  };
}

function validateDraft(draft: DraftState):
  | {
      ok: true;
      offsets: WarningOffsetMap;
      delivery_time: string;
      push_enabled: boolean;
    }
  | {
      ok: false;
      errors: FieldErrors;
      firstInvalid: FieldKey;
    } {
  const errors: FieldErrors = {};
  let firstInvalid: FieldKey | null = null;
  const parsedOffsets: WarningOffsetMap = {
    option_notice: [],
    lease_end: [],
    loi_expiry: [],
    other: [],
  };

  for (const group of WARNING_GROUPS) {
    const parsed = parseOffsetInput(draft.offsets[group.key]);
    if (!parsed.ok) {
      errors[group.key] = parsed.error;
      firstInvalid ??= group.key;
    } else {
      parsedOffsets[group.key] = parsed.offsets;
    }
  }

  if (!isValidDeliveryTime(draft.delivery_time)) {
    errors.delivery_time = "Enter a valid 24-hour Central time (HH:MM).";
    firstInvalid ??= "delivery_time";
  }

  if (firstInvalid) {
    return { ok: false, errors, firstInvalid };
  }
  return {
    ok: true,
    offsets: parsedOffsets,
    delivery_time: draft.delivery_time,
    push_enabled: draft.push_enabled,
  };
}

function clearFieldError(current: FieldErrors, field: FieldKey): FieldErrors {
  if (!current[field]) return current;
  const next: FieldErrors = { ...current };
  delete next[field];
  return next;
}

function formatEffectiveFrom(value: string | null): string | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  return centralTimestamp.format(parsed);
}

function DateReminderSettings({ request, partnerName }: DateReminderSettingsOptions) {
  const [view, setView] = useState<ViewState>({ kind: "loading" });
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [notice, setNotice] = useState("");
  const [formAlert, setFormAlert] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  const lifetime = useRef<AbortController | null>(null);
  const pendingKey = useRef<PendingSaveKey | null>(null);
  const inputRefs = useRef<Partial<Record<FieldKey, HTMLInputElement | null>>>({});

  const loadPreferences = useCallback(
    async (signal: AbortSignal, afterNotice = "") => {
      try {
        const response = await request(WARNING_PREFERENCES_PATH, { method: "GET", signal });
        if (!response.ok) throw Error("Warning preferences unavailable");
        const saved = parseWarningPreferences(await response.json());
        if (signal.aborted) return;
        pendingKey.current = null;
        setFieldErrors({});
        setFormAlert("");
        setSaveFailed(false);
        setNotice(afterNotice);
        setView({ kind: "ready", saved, draft: draftFromSaved(saved) });
      } catch {
        if (signal.aborted) return;
        setSaveFailed(false);
        setNotice("");
        setView({ kind: "error" });
      }
    },
    [request],
  );

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void loadPreferences(controller.signal);

    function endSession() {
      controller.abort();
      lifetime.current = null;
      pendingKey.current = null;
      flushSync(() => {
        setSaving(false);
        setSaveFailed(false);
        setFieldErrors({});
        setFormAlert("");
        setNotice("");
        setView({ kind: "ended" });
      });
    }

    addEventListener("doctorcre-session-invalidated", endSession, { once: true, signal: controller.signal });
    addEventListener("doctorcre-offline-session-revoked", endSession, { once: true, signal: controller.signal });
    return () => {
      controller.abort();
      lifetime.current = null;
      pendingKey.current = null;
    };
  }, [loadPreferences]);

  function updateOffsetDraft(group: WarningOffsetGroup, value: string) {
    setView((current) =>
      current.kind === "ready"
        ? { ...current, draft: { ...current.draft, offsets: { ...current.draft.offsets, [group]: value } } }
        : current,
    );
    setFieldErrors((current) => clearFieldError(current, group));
    setFormAlert("");
    setSaveFailed(false);
  }

  function updateDeliveryTime(value: string) {
    setView((current) =>
      current.kind === "ready" ? { ...current, draft: { ...current.draft, delivery_time: value } } : current,
    );
    setFieldErrors((current) => clearFieldError(current, "delivery_time"));
    setFormAlert("");
    setSaveFailed(false);
  }

  function updatePushEnabled(checked: boolean) {
    setView((current) =>
      current.kind === "ready" ? { ...current, draft: { ...current.draft, push_enabled: checked } } : current,
    );
    setFormAlert("");
    setSaveFailed(false);
  }

  async function submitSave() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || saving || view.kind !== "ready") return;

    const checked = validateDraft(view.draft);
    if (!checked.ok) {
      setFieldErrors(checked.errors);
      setFormAlert(checked.errors[checked.firstInvalid] ?? "Check the highlighted fields.");
      setSaveFailed(false);
      inputRefs.current[checked.firstInvalid]?.focus();
      return;
    }

    const payloadWithoutKey = {
      base_version: view.saved.base_version,
      offsets: checked.offsets,
      delivery_time: checked.delivery_time,
      push_enabled: checked.push_enabled,
    };
    const keyEntry = nextIdempotencyKey(pendingKey.current, JSON.stringify(payloadWithoutKey));
    pendingKey.current = keyEntry;

    setSaving(true);
    setSaveFailed(false);
    setFieldErrors({});
    setFormAlert("");
    setNotice("");

    try {
      const response = await request(WARNING_PREFERENCES_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idempotency_key: keyEntry.key, ...payloadWithoutKey }),
        signal,
      });

      if (response.status === 409) {
        pendingKey.current = null;
        if (signal.aborted) return;
        await loadPreferences(
          signal,
          "These warning settings changed in another session. Loaded the latest settings. Review them before saving again.",
        );
        return;
      }

      if (response.status === 400) {
        pendingKey.current = null;
        const parsedRefusal = refusalBodySchema.safeParse(await response.json().catch(() => null));
        if (signal.aborted) return;
        const nextErrors: FieldErrors = {};
        for (const field of parsedRefusal.data?.fields ?? []) {
          if (field === "delivery_time") nextErrors.delivery_time = "Enter a valid 24-hour Central time (HH:MM).";
        }
        setFieldErrors(nextErrors);
        setFormAlert("Couldn’t save. Check the highlighted fields and try again.");
        return;
      }

      if (!response.ok) {
        if (signal.aborted) return;
        setSaveFailed(true);
        setNotice("Couldn’t save contract-date warning settings. Your edits are kept.");
        return;
      }

      const saved = warningPreferenceSaveResponseSchema.parse(await response.json());
      if (signal.aborted) return;
      pendingKey.current = null;
      setView({ kind: "ready", saved, draft: draftFromSaved(saved) });
      setNotice("Contract-date warning settings saved.");
    } catch {
      if (signal.aborted) return;
      setSaveFailed(true);
      setNotice("Couldn’t save contract-date warning settings. Your edits are kept.");
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  function reloadPreferences() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) return;
    setView({ kind: "loading" });
    setNotice("");
    void loadPreferences(signal);
  }

  const effectiveLabel = view.kind === "ready" ? formatEffectiveFrom(view.saved.effective_from) : null;
  const headingId = "dateReminderSettingsTitle";
  const statusText =
    view.kind === "loading"
      ? "Loading contract-date warning settings…"
      : view.kind === "error"
        ? "Couldn’t load contract-date warning settings."
        : saving
          ? "Saving…"
          : notice;

  return (
    <section
      className="settings-group date-reminder-settings"
      aria-labelledby={headingId}
      aria-busy={view.kind === "loading" || saving}
    >
      <h2 id={headingId}>Contract-date warnings</h2>

      {view.kind === "ended" && (
        <p className="date-reminder-settings__note" role="status">
          Session ended. Sign in again to manage contract-date warnings.
        </p>
      )}

      {view.kind === "ready" && (
        <>
          <p className="date-reminder-settings__note">
            {partnerName ? `Personal warning schedule for ${partnerName}. ` : ""}
            {Q23_FUTURE_ONLY_NOTICE}
          </p>
          {effectiveLabel && (
            <p className="date-reminder-settings__meta">Current schedule active since {effectiveLabel} Central.</p>
          )}
          <form
            className="pref-form date-reminder-settings__form"
            data-disabled={String(saving)}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void submitSave();
            }}
          >
            <fieldset className="date-reminder-settings__group" disabled={saving}>
              <legend className="sr-only">Warning lead days by contract-date kind</legend>
              {WARNING_GROUPS.map((group) => {
                const inputId = `date-warning-${group.key}`;
                const hintId = `${inputId}-hint`;
                const errorId = `${inputId}-error`;
                const error = fieldErrors[group.key];
                return (
                  <div className="setting-row date-reminder-settings__row" key={group.key}>
                    <div className="setting-text">
                      <label className="setting-name" htmlFor={inputId}>
                        {group.label}
                      </label>
                      <span className="setting-hint" id={hintId}>
                        {group.hint}. Days before (1 to 3650, up to 10 values).
                      </span>
                      {error && (
                        <span className="date-reminder-settings__field-error" id={errorId}>
                          {error}
                        </span>
                      )}
                    </div>
                    <input
                      ref={(node) => {
                        inputRefs.current[group.key] = node;
                      }}
                      id={inputId}
                      className="date-reminder-settings__input"
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      placeholder="Off"
                      value={view.draft.offsets[group.key]}
                      aria-invalid={error ? "true" : undefined}
                      aria-describedby={error ? `${hintId} ${errorId}` : hintId}
                      onChange={(event) => updateOffsetDraft(group.key, event.currentTarget.value)}
                    />
                  </div>
                );
              })}
            </fieldset>

            <div className="setting-row date-reminder-settings__row">
              <div className="setting-text">
                <label className="setting-name" htmlFor="date-warning-delivery-time">
                  Delivery time (Central)
                </label>
                <span className="setting-hint" id="date-warning-delivery-time-hint">
                  Central time when daily date warnings send
                </span>
                {fieldErrors.delivery_time && (
                  <span className="date-reminder-settings__field-error" id="date-warning-delivery-time-error">
                    {fieldErrors.delivery_time}
                  </span>
                )}
              </div>
              <input
                ref={(node) => {
                  inputRefs.current.delivery_time = node;
                }}
                id="date-warning-delivery-time"
                className="date-reminder-settings__time"
                type="time"
                value={view.draft.delivery_time}
                disabled={saving}
                aria-invalid={fieldErrors.delivery_time ? "true" : undefined}
                aria-describedby={
                  fieldErrors.delivery_time
                    ? "date-warning-delivery-time-hint date-warning-delivery-time-error"
                    : "date-warning-delivery-time-hint"
                }
                onChange={(event) => updateDeliveryTime(event.currentTarget.value)}
              />
            </div>

            <label className="setting-row date-reminder-settings__row" htmlFor="date-warning-push-enabled">
              <span className="setting-text">
                <span className="setting-name" id="date-warning-push-enabled-name">
                  Phone push for date warnings
                </span>
                <span className="setting-hint" id="date-warning-push-enabled-hint">
                  {view.saved.push_to_device
                    ? "Send a phone push when a contract-date warning is due"
                    : "Turn on Device push under Notifications above to receive phone pushes"}
                </span>
              </span>
              <input
                id="date-warning-push-enabled"
                className="setting-switch"
                type="checkbox"
                role="switch"
                checked={view.draft.push_enabled}
                aria-checked={view.draft.push_enabled}
                disabled={saving}
                aria-labelledby="date-warning-push-enabled-name"
                aria-describedby="date-warning-push-enabled-hint"
                onChange={(event) => updatePushEnabled(event.currentTarget.checked)}
              />
            </label>

            {formAlert && (
              <p className="date-reminder-settings__alert" role="alert">
                {formAlert}
              </p>
            )}

            <div className="pref-act">
              <button className="btn btn-primary" type="submit" disabled={saving}>
                Save warning settings
              </button>
              {saveFailed && (
                <button className="btn" type="button" disabled={saving} onClick={() => void submitSave()}>
                  Try again
                </button>
              )}
            </div>
          </form>
        </>
      )}

      {view.kind === "error" && (
        <div className="pref-act">
          <button className="btn" type="button" onClick={reloadPreferences}>
            Retry
          </button>
        </div>
      )}

      {view.kind !== "ended" && (
        <p className="caption pref-message" role="status" aria-live="polite" aria-atomic="true">
          {statusText}
        </p>
      )}
    </section>
  );
}

export function mountDateReminderSettings(
  container: Element,
  options: DateReminderSettingsOptions,
): DateReminderSettingsHandle {
  const root = createRoot(container);
  let disposed = false;
  root.render(<DateReminderSettings {...options} />);
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      root.unmount();
      container.replaceChildren();
    },
  };
}
