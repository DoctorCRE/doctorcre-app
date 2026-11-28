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
