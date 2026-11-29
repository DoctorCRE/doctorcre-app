import { type FormEvent, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { PHASES } from "./deal-plan-model.ts";
import {
  type KnowledgeSource,
  KnowledgeSources,
  type KnowledgeValue,
  knowledgeDate,
  knowledgeSaveError,
  shownValue,
  words,
} from "./knowledge-values.tsx";

type Scope = {
  deal_kind?: string | null;
  practice_type?: string | null;
  practice_stage?: string | null;
  market_id?: string | null;
  market_city?: string | null;
  client_party_id?: string | null;
  deal_id?: string | null;
  workflow_id?: string | null;
  todo_key?: string | null;
};
type Override = { amount: string; upper_amount: string | null; reason: string; target: "deal" | "client" };
type Guidance = KnowledgeValue & {
  item_id: string;
  version: number;
  title: string;
  notes: string | null;
  sources: KnowledgeSource[];
  conditions: Scope[];
  freshness?: { stale: boolean; due_on: string };
  override: Override | null;
  lender: { program: string; chosen_deals: number; completed_deals: number } | null;
};
type Todo = {
  id: string;
  label: string;
  status: string;
  position?: number;
  notes?: string | null;
  completion_mode?: "partner_checked" | "evidence";
  evidence_ref: string | null;
  finished_on: string | null;
  skip_reason?: string | null;
  guidance?: Guidance[];
};
type Step = {
  todo_key: string;
  phase: string;
  position: number;
  label: string;
  common: boolean;
  notes?: string | null;
};
const historyActions = {
  completed: "completed this to-do",
  reopened: "reopened this to-do",
  skipped: "skipped this to-do",
};
type TodoHistory = {
  todo_key: string;
  action: keyof typeof historyActions;
  actor: string;
  changed_at: string;
  reason: string | null;
};
const historyDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  dateStyle: "long",
  timeStyle: "short",
});
type Detail = {
  deal: { id: string; client_id?: string | null };
  next_deal_saves?: boolean;
  plan?: { todo_history?: TodoHistory[] };
  checklist?: {
    workflow?: { id: string; version: number; state: string; notes?: string | null; sources?: KnowledgeSource[] };
    phases: { id: string; label: string; items: Todo[] }[];
    reference_guidance?: Guidance[];
  };
};
type WorkflowRevision = {
  title: string;
  notes: string | null;
  steps: Step[];
  sources: KnowledgeSource[];
  scopes: Scope[];
  topics: { topic: string }[];
};
type Client = {
  getKnowledge: (item: string, version: number) => Promise<{ revision: WorkflowRevision }>;
  saveKnowledgeDraft: (item: string, args: object) => Promise<{ item_id: string; version: number }>;
  saveWorkflowOverride: (args: object) => Promise<unknown>;
  saveWorkflowTodo: (deal: string, todo: string, action: string, args: object) => Promise<unknown>;
};
type Target = { deal: string; title: string } & ({ item: string } | { clientPartyId: string });
type Props = Target & { ports: Client; read: () => Promise<Detail>; close: () => void; initial?: Detail };

function appliesTo(scope: Scope) {
  return [
    scope.deal_kind && words(scope.deal_kind),
    scope.practice_type && words(scope.practice_type),
    scope.practice_stage && words(scope.practice_stage),
    scope.market_city,
    scope.market_id && !scope.market_city && "Recorded market",
    scope.client_party_id && "This client",
    scope.deal_id && "This deal",
  ]
    .filter(Boolean)
    .join(" · ");
}

function GuidanceView({ guidance }: { guidance: Guidance }) {
  const value = shownValue(guidance);
  const conditions = guidance.conditions.map(appliesTo).filter(Boolean);
  return (
    <>
      <h3>{guidance.title}</h3>
      {guidance.freshness?.stale && <p>Stale · Review due {knowledgeDate(guidance.freshness.due_on)}</p>}
      {guidance.notes && <p>{guidance.notes}</p>}
      {value && (
        <p>
          {guidance.override ? "Sourced value · " : ""}
          {value}
        </p>
      )}
      {guidance.override && (
        <p>
          {guidance.override.target === "client" ? "Client value" : "Deal value"} ·{" "}
          {shownValue({ ...guidance, ...guidance.override, ratio: null })} · {guidance.override.reason}
        </p>
      )}
      {conditions.length > 0 && <p>Applies to {conditions.join(" or ")}</p>}
      {guidance.effective_on && <p>Effective {knowledgeDate(guidance.effective_on)}</p>}
      {guidance.last_checked_on && <p>Last checked {knowledgeDate(guidance.last_checked_on)}</p>}
      {guidance.lender && (
        <p>
          {guidance.lender.program} · {guidance.lender.chosen_deals} deals chosen · {guidance.lender.completed_deals}{" "}
          closed
        </p>
      )}
      <KnowledgeSources sources={guidance.sources} />
    </>
  );
}

function TodoHistoryView({ entries }: { entries: TodoHistory[] }) {
  if (!entries.length) return null;
  return (
    <section aria-label="To-do history">
      <h3>To-do history</h3>
      <ul>
        {entries.map((entry) => (
          <li key={`${entry.changed_at}:${entry.action}:${entry.actor}:${entry.reason ?? ""}`}>
            {words(entry.actor)} {historyActions[entry.action]} ·{" "}
            <time dateTime={entry.changed_at}>{historyDate.format(new Date(entry.changed_at))}</time>
            {entry.reason && ` · ${entry.reason}`}
          </li>
        ))}
      </ul>
    </section>
  );
}

function OverrideForm({
  range,
  save,
  cancel,
  busy,
}: {
  range: boolean;
  save: (args: { amount: number; upper_amount?: number; reason: string }) => void;
  cancel: () => void;
  busy: boolean;
}) {
  return (
    <form
      className="knowledge-form"
      onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const reason = String(fields.get("reason") ?? "").trim();
        const upper = fields.get("upper_amount");
        if (!reason) return;
        save({ amount: Number(fields.get("amount")), ...(upper && { upper_amount: Number(upper) }), reason });
      }}
    >
      <label>
        Replacement value
        <input name="amount" type="number" step="any" required disabled={busy} />
      </label>
      {range && (
        <label>
          Upper value
          <input name="upper_amount" type="number" step="any" required disabled={busy} />
        </label>
      )}
      <label className="wide">
        Reason
        <textarea name="reason" required disabled={busy} />
      </label>
      <div className="knowledge-actions">
        <button className="btn btn-primary" type="submit" disabled={busy}>
          Save value
        </button>
        <button className="btn" type="button" disabled={busy} onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

const selectedSource = ({ locator, observed_on, document_id, activity_id, deal_id }: KnowledgeSource) => ({
  locator,
  observed_on,
  document_id,
  activity_id,
  deal_id,
});
const selectedScope = ({
  deal_kind,
  practice_type,
  practice_stage,
  market_id,
  market_city,
  client_party_id,
  deal_id,
  workflow_id,
  todo_key,
}: Scope) => ({
  deal_kind,
  practice_type,
  practice_stage,
  market_id,
  market_city,
  client_party_id,
  deal_id,
  workflow_id,
  todo_key,
});

async function proposeAddition(
  ports: Client,
  workflow: { id: string; version: number },
  clientPartyId: string,
  form: FormData,
) {
  const { revision } = await ports.getKnowledge(workflow.id, workflow.version);
  if (
    !revision ||
    !Array.isArray(revision.steps) ||
    !Array.isArray(revision.sources) ||
    !Array.isArray(revision.scopes) ||
    !Array.isArray(revision.topics)
  )
    throw Error("Workflow placements unavailable");
  const label = String(form.get("label") ?? "").trim();
  const notes = String(form.get("reason") ?? "").trim();
  const phase = String(form.get("phase") ?? "");
  const key = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
  if (!key || !notes || !Object.hasOwn(PHASES, phase)) throw Error("Missing addition details");
  const steps: Step[] = revision.steps.map(({ todo_key, phase, position, label, common, notes }: Step) => ({
    todo_key,
    phase,
    position,
    label,
    common,
    ...(notes != null && { notes }),
  }));
  const existing = steps.find((step) => step.todo_key === key);
  if (
    existing?.common ||
    revision.scopes.some((scope) => scope.todo_key === key && scope.client_party_id === clientPartyId)
  )
    return { kind: "already-present" } as const;
  if (existing && (existing.phase !== phase || existing.label.toLowerCase() !== label.toLowerCase()))
    return { kind: "same-key", step: existing } as const;
  if (!existing)
    steps.push({
      todo_key: key,
      phase,
      label,
      notes,
      common: false,
      position: Math.max(0, ...steps.filter((step) => step.phase === phase).map((step) => step.position)) + 1,
    });
  const present = (fields: Record<string, string | null | undefined>) =>
    Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null));
  const draft = await ports.saveKnowledgeDraft(workflow.id, {
    version: workflow.version,
    revision: present({ title: revision.title, notes: revision.notes }),
    steps,
    scopes: [
      ...revision.scopes.map((scope) => present(selectedScope(scope))),
      { todo_key: key, client_party_id: clientPartyId },
    ],
    sources: revision.sources.map((source) => present(selectedSource(source))),
    topics: revision.topics.map(({ topic }) => topic),
  });
  return { kind: "saved", draft } as const;
}

function WorkflowDialog(props: Props) {
  const [detail, setDetail] = useState(props.initial);
  const [failed, setFailed] = useState(false);
  const [selected, select] = useState("item" in props ? props.item : "");
  const [override, editOverride] = useState<string | null>(null);
  const [skip, editSkip] = useState(false);
  const [add, editAdd] = useState(false);
  const [draft, setDraft] = useState<{ item_id: string; version: number } | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  useEffect(() => {
    if (props.initial) return;
    let active = true;
    void props.read().then(
      (next) => {
        if (active) setDetail(next);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [props.initial, props.read]);

  const isClient = "clientPartyId" in props;
  const client = isClient ? props.clientPartyId : null;
  const workflow = detail?.checklist?.workflow;
  const current = workflow?.state === "current" && Number.isInteger(workflow.version);
  const items = detail?.checklist?.phases.flatMap((phase) => phase.items.filter((todo) => todo.position != null)) ?? [];
  const todo = items.find((item) => item.id === selected);
  const done = todo?.status === "complete" || todo?.status === "received";
  const canWrite = current && detail?.next_deal_saves === true;
  const canManageTodo = canWrite && !isClient && todo != null;
  const reset = () => {
    editSkip(false);
    editOverride(null);
    setMessage("");
  };

  async function save(operation: () => Promise<string>, refresh = true) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage("");
    try {
      const result = await operation();
      reset();
      editAdd(false);
      setMessage(result);
      if (refresh) {
        try {
          setDetail(await props.read());
        } catch {
          setDetail(undefined);
          setFailed(true);
        }
      }
    } catch (error) {
      setMessage(knowledgeSaveError(error));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const progress = (action: "skip" | "complete" | "reopen", args: object, label: string) => {
    if (!todo) return;
    void save(async () => {
      await props.ports.saveWorkflowTodo(props.deal, todo.id, action, args);
      return label;
    });
  };

  function skipTodo(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get("reason") ?? "").trim();
    if (reason) progress("skip", { reason }, "To-do skipped.");
  }

  return (
    <>
      <header>
        <h2 id="workflowDialogTitle">{todo?.label ?? props.title}</h2>
        <button className="btn" type="button" onClick={props.close} aria-label="Close workflow details">
          Close
        </button>
      </header>
      {!detail && <p role="status">{failed ? "Workflow is unavailable. Reopen to try again." : "Opening workflow…"}</p>}
      {detail && !current && (
        <p>
          {workflow?.state === "approval_pending"
            ? "Workflow is waiting for approval."
            : "No approved workflow for this deal."}
        </p>
      )}
      {current && isClient && (
        <>
          <label className="knowledge-form">
            To-do
            <select
              value={selected}
              disabled={busy}
              onChange={(event) => {
                select(event.currentTarget.value);
                reset();
              }}
            >
              <option value="">Choose a to-do</option>
              {items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          {canWrite && !add && (
            <button className="btn" type="button" onClick={() => editAdd(true)}>
              Add a to-do for this client
            </button>
          )}
          {add && workflow && client && (
            <form
              className="knowledge-form"
              onSubmit={(event) => {
                event.preventDefault();
                const fields = new FormData(event.currentTarget);
                void save(async () => {
                  const saved = await proposeAddition(props.ports, workflow, client, fields);
                  if (saved.kind === "already-present") return "This client already has that to-do.";
                  if (saved.kind === "same-key")
                    return `Use the existing “${saved.step.label}” in ${words(saved.step.phase)}, or choose a different name.`;
                  setDraft(saved.draft);
                  return "To-do draft saved.";
                }, false);
              }}
            >
              <label>
                To-do name
                <input name="label" required disabled={busy} />
              </label>
              <label>
                Phase
                <select aria-label="Phase" name="phase" required disabled={busy} defaultValue="">
                  <option value="">Choose a phase</option>
                  {Object.entries(PHASES).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="wide">
                Reason
                <textarea name="reason" required disabled={busy} />
              </label>
              <div className="knowledge-actions">
                <button className="btn btn-primary" type="submit" disabled={busy}>
                  Save to-do draft
                </button>
                <button className="btn" type="button" disabled={busy} onClick={() => editAdd(false)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
          {draft && (
            <p>
              <a href={`/knowledge?item=${encodeURIComponent(draft.item_id)}&version=${draft.version}`}>
                Open draft in Knowledge
              </a>
            </p>
          )}
        </>
      )}
      {current && workflow && todo && (
        <>
          <p>
            {done ? "Complete" : todo.status === "skipped" ? "Skipped" : "To do"}
            {todo.finished_on && ` · ${knowledgeDate(todo.finished_on)}`}
          </p>
          {todo.skip_reason && <p>Skip reason · {todo.skip_reason}</p>}
          {todo.evidence_ref && <p>{todo.evidence_ref}</p>}
          {todo.notes && <p>{todo.notes}</p>}
          {!isClient && (
            <TodoHistoryView
              entries={detail?.plan?.todo_history?.filter((entry) => entry.todo_key === todo.id) ?? []}
            />
          )}
          {canManageTodo && (
            <div className="knowledge-actions">
              {!done && todo.completion_mode === "partner_checked" && (
                <button
                  className="btn"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    progress("complete", { workflow_id: workflow.id, version: workflow.version }, "To-do completed.")
                  }
                >
                  Mark complete
                </button>
              )}
              {!done && !todo.skip_reason && !skip && (
                <button className="btn" type="button" disabled={busy} onClick={() => editSkip(true)}>
                  Skip to-do
                </button>
              )}
              {(todo.skip_reason || (done && todo.completion_mode === "partner_checked")) && (
                <button
                  className="btn"
                  type="button"
                  disabled={busy}
                  onClick={() => progress("reopen", {}, "To-do reopened.")}
                >
                  Reopen to-do
                </button>
              )}
            </div>
          )}
          {skip && (
            <form className="knowledge-form" onSubmit={skipTodo}>
              <label className="wide">
                Reason for skipping
                <textarea name="reason" required disabled={busy} />
              </label>
              <div className="knowledge-actions">
                <button className="btn btn-primary" type="submit" disabled={busy}>
                  Save skip
                </button>
                <button className="btn" type="button" disabled={busy} onClick={() => editSkip(false)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
          {todo.guidance?.map((guidance) => {
            const key = `${guidance.item_id}:${guidance.version}`;
            return (
              <article key={key}>
                <GuidanceView guidance={guidance} />
                {canWrite &&
                  guidance.amount != null &&
                  (override === key ? (
                    <OverrideForm
                      range={guidance.upper_amount != null}
                      busy={busy}
                      cancel={() => editOverride(null)}
                      save={(args) =>
                        void save(async () => {
                          await props.ports.saveWorkflowOverride({
                            ...(client ? { client_party_id: client } : { deal_id: props.deal }),
                            todo_key: todo.id,
                            item_id: guidance.item_id,
                            version: guidance.version,
                            ...args,
                          });
                          return client ? "Client value saved." : "Deal value saved.";
                        })
                      }
                    />
                  ) : (
                    <button className="btn" type="button" disabled={busy} onClick={() => editOverride(key)}>
                      {client ? "Use a client value" : "Use a deal value"}
                    </button>
                  ))}
              </article>
            );
          })}
        </>
      )}
      {current && (workflow?.notes || workflow?.sources?.length || detail?.checklist?.reference_guidance?.length) ? (
        <details>
          <summary>Workflow references</summary>
          {workflow?.notes && <p>{workflow.notes}</p>}
          <KnowledgeSources sources={workflow?.sources ?? []} />
          {detail?.checklist?.reference_guidance?.map((guidance) => (
            <article key={`${guidance.item_id}:${guidance.version}`}>
              <GuidanceView guidance={guidance} />
            </article>
          ))}
        </details>
      ) : null}
      {message && <p role="status">{message}</p>}
    </>
  );
}

export function openWorkflowTodo(opener: HTMLElement, props: Omit<Props, "close"> & Target) {
  const dialog = document.createElement("dialog");
  dialog.className = "workflow-card";
  dialog.setAttribute("aria-labelledby", "workflowDialogTitle");
  document.body.append(dialog);
  const root = createRoot(dialog);
  const close = () => dialog.close();
  const end = () => close();
  root.render(<WorkflowDialog {...props} close={close} />);
  dialog.addEventListener(
    "close",
    () => {
      window.removeEventListener("doctorcre-session-invalidated", end);
      root.unmount();
      dialog.remove();
      if (opener.isConnected) opener.focus();
    },
    { once: true },
  );
  window.addEventListener("doctorcre-session-invalidated", end, { once: true });
  dialog.showModal();
  return close;
}
