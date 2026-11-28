import { useEffect, useRef, useState } from "react";
import { type DocChoice, type DocPicker, docEffort, docProvider, providerNames } from "./doc-link";

const newChoice = (provider: DocChoice["provider"]): DocChoice => ({ provider, model: null, effort: null });
const effortNames = {
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

type Providers = DocPicker["providers"];

function selectable(providers: Providers, choice: DocChoice | null, excluded: DocChoice | null) {
  return providers.filter(
    ({ provider, readiness }) =>
      provider !== excluded?.provider && (readiness === "ready" || provider === choice?.provider),
  );
}

function currentChoice(providers: Providers, choice: DocChoice): DocChoice {
  const report = providers.find(({ provider }) => provider === choice.provider);
  if (!report) return choice;
  const models = report.models;
  const model = models.find(({ id }) => id === choice.model);
  if (choice.model && !model) return newChoice(choice.provider);
  const efforts = model?.efforts ?? models.flatMap((entry) => entry.efforts);
  return { ...choice, effort: choice.effort && efforts.includes(choice.effort) ? choice.effort : null };
}

function ChoiceFields({
  name,
  choice,
  other,
  providers,
  onChange,
}: {
  name: "First" | "Second";
  choice: DocChoice | null;
  other: DocChoice | null;
  providers: Providers;
  onChange: (choice: DocChoice | null) => void;
}) {
  const options = selectable(providers, choice, other);
  const models = options.find(({ provider }) => provider === choice?.provider)?.models ?? [];
  const model = models.find(({ id }) => id === choice?.model);
  const efforts = new Set(model?.efforts ?? models.flatMap(({ efforts }) => efforts));
  return (
    <fieldset className="doc-chat__model-fields">
      <legend>{name} choice</legend>
      <label>
        Provider
        <select
          aria-label={`${name} provider`}
          value={choice?.provider ?? ""}
          onChange={(event) => {
            const { data: provider } = docProvider.safeParse(event.currentTarget.value);
            onChange(provider ? newChoice(provider) : null);
          }}
        >
          {!choice || name === "Second" ? (
            <option value="">{name === "First" ? "Choose a provider" : "None"}</option>
          ) : null}
          {options.map(({ provider }) => (
            <option key={provider} value={provider}>
              {providerNames[provider]}
            </option>
          ))}
        </select>
      </label>
      {choice && (
        <>
          <label>
            Model
            <select
              aria-label={`${name} model`}
              value={choice.model ?? ""}
              onChange={(event) => onChange({ ...choice, model: event.currentTarget.value || null, effort: null })}
            >
              <option value="">Default</option>
              {models.map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Effort
            <select
              aria-label={`${name} effort`}
              value={choice.effort ?? ""}
              onChange={(event) =>
                onChange({ ...choice, effort: docEffort.safeParse(event.currentTarget.value).data ?? null })
              }
            >
              <option value="">Default</option>
              {docEffort.options
                .filter((effort) => efforts.has(effort))
                .map((effort) => (
                  <option key={effort} value={effort}>
                    {effortNames[effort]}
                  </option>
                ))}
            </select>
          </label>
        </>
      )}
    </fieldset>
  );
}

export function DocModelPicker({
  picker,
  onClose,
  onSave,
}: {
  picker: DocPicker;
  onClose: () => void;
  onSave: (choice: DocPicker["choice"], key: string) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const lastSave = useRef<{ request: string; key: string } | null>(null);
  const { providers, choice } = picker;
  const reported = (pick: DocChoice | null) =>
    pick && providers.some(({ provider }) => provider === pick.provider) ? currentChoice(providers, pick) : null;
  const [first, setFirst] = useState(() => reported(choice.first));
  const [second, setSecond] = useState(() => reported(choice.second));
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  async function save() {
    if (!first || saving) return;
    const choices = { first, second };
    const request = JSON.stringify(choices);
    if (lastSave.current?.request !== request) lastSave.current = { request, key: crypto.randomUUID() };
    setSaving(true);
    setFailed(false);
    try {
      await onSave(choices, lastSave.current.key);
      dialog.current?.close();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="doc-chat__picker"
      aria-labelledby="docModelPickerTitle"
      onClose={onClose}
      onCancel={(event) => {
        if (saving) event.preventDefault();
      }}
    >
      <header>
        <strong id="docModelPickerTitle">Choose Doc model</strong>
        <button type="button" className="btn" disabled={saving} onClick={() => dialog.current?.close()}>
          Close
        </button>
      </header>
      {providers.length ? (
        <form
          className="doc-chat__model-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <ChoiceFields name="First" choice={first} other={second} providers={providers} onChange={setFirst} />
          <ChoiceFields name="Second" choice={second} other={first} providers={providers} onChange={setSecond} />
          {failed && <p role="alert">The model choices couldn’t be saved. Try again.</p>}
          <button type="submit" className="btn" disabled={!first || saving}>
            Save model choices
          </button>
        </form>
      ) : (
        <p>Your Mac hasn’t reported any models yet.</p>
      )}
    </dialog>
  );
}
