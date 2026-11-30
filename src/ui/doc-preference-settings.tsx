import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import type { DocLinkRequest } from "./doc-link";

const path = "/api/engine/doc/preferences";
const preference = z.object({
  key: z.string(),
  label: z.string(),
  scope: z.enum(["personal", "team"]),
  value: z.string(),
  default_value: z.string(),
  saved: z.boolean(),
  options: z.array(z.object({ value: z.string(), label: z.string() })),
});
const response = z.object({ preferences: z.array(preference) });
const receipt = z.object({ ok: z.literal(true) });
type Preference = z.infer<typeof preference>;
type Change = { key: string; value: string | null; idempotency_key: string };
type View = { kind: "loading" } | { kind: "error" } | { kind: "ready"; preferences: Preference[] };

function PreferenceRow({ row, busy, save }: { row: Preference; busy: boolean; save: (value: string | null) => void }) {
  const [value, setValue] = useState(row.value);
  const field = `doc-preference-${row.key}`;
  const name = row.label.toLowerCase();
  const defaultLabel = row.options.find((option) => option.value === row.default_value)?.label;
  return (
    <form
      className="setting-row"
      onSubmit={(event) => {
        event.preventDefault();
        save(value);
      }}
    >
      <label className="setting-text" htmlFor={field}>
        <span className="setting-name">{row.label}</span>
        <span className="setting-hint" id={`${field}-scope`}>
          {row.scope === "team" ? "Shared by both partners" : "Personal"}
        </span>
      </label>
      <select
        id={field}
        aria-label={row.label}
        aria-describedby={`${field}-scope`}
        value={value}
        disabled={busy}
        onChange={(event) => setValue(event.currentTarget.value)}
      >
        {row.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <div className="pref-act">
        <button className="btn" type="submit" aria-label={`Save ${name}`} disabled={busy || value === row.value}>
          Save
        </button>
        {row.saved && (
          <button className="btn" type="button" aria-label={`Reset ${name}`} disabled={busy} onClick={() => save(null)}>
            {defaultLabel ? `Reset to ${defaultLabel}` : "Reset"}
          </button>
        )}
      </div>
    </form>
  );
}

export function DocPreferenceSettings({ request }: { request: DocLinkRequest }) {
  const [view, setView] = useState<View>({ kind: "loading" });
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const pending = useRef<Change | null>(null);
  const lifetime = useRef<AbortController | null>(null);

  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        const read = await request(path, { signal });
        if (!read.ok) throw Error("Doc preferences unavailable");
        const { preferences } = response.parse(await read.json());
        if (!signal.aborted) setView({ kind: "ready", preferences });
      } catch {
        if (!signal.aborted) setView({ kind: "error" });
      }
    },
    [request],
  );

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void load(controller.signal);
    addEventListener(
      "doctorcre-session-invalidated",
      () => {
        setView({ kind: "loading" });
        setNotice("");
        pending.current = null;
        lifetime.current = null;
        controller.abort();
      },
      { once: true, signal: controller.signal },
    );
    return () => controller.abort();
  }, [load]);

  async function save(key: string, value: string | null) {
    if (saving || !lifetime.current) return;
    const { signal } = lifetime.current;
    const prior = pending.current;
    const change =
      prior?.key === key && prior.value === value ? prior : { key, value, idempotency_key: crypto.randomUUID() };
    pending.current = change;
    setSaving(true);
    setNotice("");
    try {
      const saved = await request(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(change),
        signal,
      });
      if (!saved.ok) throw Error("Doc preference save failed");
      receipt.parse(await saved.json());
      pending.current = null;
      await load(signal);
      if (!signal.aborted) setNotice(value === null ? "Default restored." : "Preference saved.");
    } catch {
      if (!signal.aborted) setNotice("Couldn’t save the preference. Try again.");
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  return (
    <section className="card glass doc-preference-settings" aria-labelledby="docPreferencesTitle">
      <h2 id="docPreferencesTitle">Doc preferences</h2>
      {view.kind === "ready" &&
        view.preferences.map((row) => (
          <PreferenceRow
            key={`${row.key}:${row.value}:${row.saved}`}
            row={row}
            busy={saving}
            save={(value) => void save(row.key, value)}
          />
        ))}
      {view.kind === "error" && (
        <button
          className="btn"
          type="button"
          onClick={() => {
            if (!lifetime.current) return;
            setView({ kind: "loading" });
            void load(lifetime.current.signal);
          }}
        >
          Retry
        </button>
      )}
      <p role="status">
        {view.kind === "loading"
          ? "Loading Doc preferences…"
          : view.kind === "error"
            ? "Couldn’t load Doc preferences."
            : saving
              ? "Saving…"
              : notice}
      </p>
    </section>
  );
}

const actionPath = "/api/engine/doc/action-preferences";
const actionChoice = z.enum(["current_rules", "always_ask"]);
const configurablePreference = z.object({
  action_kind: z.enum(["filing", "next_step"]),
  choice: actionChoice,
  locked: z.boolean(),
  fixed: z.literal(false),
});
const actionPreference = z.discriminatedUnion("action_kind", [
  configurablePreference,
  z.object({
    action_kind: z.literal("send_email"),
    choice: z.literal("always_ask"),
    locked: z.literal(false),
    fixed: z.literal(true),
  }),
]);
const actionResponse = z.object({
  preferences: z
    .array(actionPreference)
    .length(3)
    .refine((rows) => new Set(rows.map((row) => row.action_kind)).size === 3),
});

type ActionPreference = z.infer<typeof actionPreference>;
type ActionChoice = z.infer<typeof actionChoice>;
type ActionEdit = { action_kind: z.infer<typeof configurablePreference>["action_kind"]; choice: ActionChoice };

const actionLabels = { filing: "Filing", next_step: "Next steps", send_email: "Sending email" };
const choiceLabels = { current_rules: "Current rules", always_ask: "Always ask" };

function ActionPreferenceRow({
  row,
  saving,
  save,
}: {
  row: ActionPreference;
  saving: boolean;
  save: (edit: ActionEdit) => void;
}) {
  const [choice, setChoice] = useState(row.choice);
  const label = actionLabels[row.action_kind];
  const field = `doc-action-${row.action_kind}`;
  if (row.fixed || row.locked) {
    return (
      <fieldset className="setting-row action-policy-row" aria-label={label}>
        <span className="setting-text">
          <span className="setting-name">{label}</span>
          {row.locked && <span className="setting-hint">Locked by owner</span>}
        </span>
        <span>{choiceLabels[row.choice]}</span>
      </fieldset>
    );
  }
  return (
    <form
      className="setting-row"
      onSubmit={(event) => {
        event.preventDefault();
        save({ action_kind: row.action_kind, choice });
      }}
    >
      <label className="setting-text setting-name" htmlFor={field}>
        {label}
      </label>
      <select
        id={field}
        value={choice}
        disabled={saving}
        onChange={(event) => setChoice(actionChoice.parse(event.currentTarget.value))}
      >
        {actionChoice.options.map((value) => (
          <option key={value} value={value}>
            {choiceLabels[value]}
          </option>
        ))}
      </select>
      <div className="pref-act">
        <button
          className="btn"
          type="submit"
          aria-label={`Save ${label.toLowerCase()}`}
          disabled={saving || choice === row.choice}
        >
          Save
        </button>
      </div>
    </form>
  );
}

type ActionView = { kind: "loading" | "error" } | { kind: "ready"; preferences: ActionPreference[] };

export function DocActionPreferenceSettings({ request }: { request: DocLinkRequest }) {
  const [view, setView] = useState<ActionView>({ kind: "loading" });
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const lifetime = useRef<AbortController | null>(null);
  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        const response = await request(actionPath, { signal });
        if (!response.ok) throw Error("Assistant preferences unavailable");
        const { preferences } = actionResponse.parse(await response.json());
        if (!signal.aborted) setView({ kind: "ready", preferences });
      } catch {
        if (!signal.aborted) setView({ kind: "error" });
      }
    },
    [request],
  );

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void load(controller.signal);
    addEventListener(
      "doctorcre-session-invalidated",
      () => {
        controller.abort();
        setView({ kind: "loading" });
        setNotice("");
      },
      { once: true, signal: controller.signal },
    );
    return () => controller.abort();
  }, [load]);

  async function save(edit: ActionEdit) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || saving) return;
    setSaving(true);
    setNotice("");
    let message: string;
    try {
      const response = await request(actionPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(edit),
        signal,
      });
      if (response.ok) {
        receipt.parse(await response.json());
        message = "Preference saved.";
      } else {
        message = "Couldn’t save this choice.";
      }
    } catch {
      message = "Couldn’t confirm this choice.";
    }
    if (signal.aborted) return;
    await load(signal);
    if (signal.aborted) return;
    setNotice(message);
    setSaving(false);
  }

  return (
    <section className="card glass doc-preference-settings" aria-labelledby="docAssistantSettingsTitle">
      <h2 id="docAssistantSettingsTitle">Assistant</h2>
      {view.kind === "ready" &&
        view.preferences.map((row) => (
          <ActionPreferenceRow
            key={`${row.action_kind}:${row.choice}:${row.locked}`}
            row={row}
            saving={saving}
            save={(edit) => void save(edit)}
          />
        ))}
      {view.kind === "error" && (
        <button
          className="btn"
          type="button"
          onClick={() => {
            const signal = lifetime.current?.signal;
            if (signal && !signal.aborted) {
              setView({ kind: "loading" });
              void load(signal);
            }
          }}
        >
          Retry Assistant preferences
        </button>
      )}
      <p role="status">
        {view.kind === "loading"
          ? "Loading Assistant preferences…"
          : view.kind === "error"
            ? "Couldn’t load Assistant preferences."
            : saving
              ? "Saving…"
              : notice}
      </p>
    </section>
  );
}
