import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  type KnowledgeSource,
  KnowledgeSources,
  type KnowledgeValue,
  knowledgeDate,
  knowledgeSaveError,
  shownValue,
  words,
} from "./knowledge-values.tsx";

const filterFields = {
  topic: "Topic",
  kind: "Kind",
  status: "Status",
  workflow_id: "Workflow",
  source_id: "Source",
  deal_kind: "Deal kind",
  practice_type: "Practice type",
  practice_stage: "Practice stage",
};
const revisionFields = [
  ["title", "Title"],
  ["notes", "Notes"],
  ["measure", "Measure"],
  ["unit", "Unit"],
  ["amount", "Amount"],
  ["upper_amount", "Upper amount"],
  ["denominator", "Denominator"],
  ["denominator_unit", "Denominator unit"],
  ["age_band", "Age band"],
  ["vendor_party_id", "Vendor"],
  ["loan_program", "Loan program"],
  ["expires_on", "Expires on"],
] as const;
const numericFields = new Set<string>(["amount", "upper_amount", "denominator"]);
const sourceFields = {
  locator: "Source name or link",
  observed_on: "Observed on",
  document_id: "Document",
  activity_id: "Activity",
  deal_id: "Source deal",
};
const scopeFields = {
  deal_kind: "Deal kind",
  practice_type: "Practice type",
  practice_stage: "Practice stage",
  market_id: "Market",
  market_city: "Town",
  client_party_id: "Client",
  deal_id: "Deal",
  workflow_id: "Workflow",
  todo_key: "To-do",
};
function filterChoices(revisions: Revision[]) {
  return {
    source_id: new Map(
      revisions.flatMap((revision) =>
        revision.sources.map((source) => [
          source.id,
          source.locator ||
            `${revision.title} · ${source.document_id ? "Filed document" : source.deal_id ? "Source deal" : "Recorded activity"}`,
        ]),
      ),
    ),
    workflow_id: new Map(
      revisions
        .filter((revision) => revision.kind === "workflow")
        .map((revision) => [revision.item_id, revision.title]),
    ),
  };
}

const dated = new Set<string>(["approve", "retire"]);
const staleLabels: Record<string, string> = {
  check_due: "Review due",
  expired: "Expired",
  town_retired: "Town retired",
  deal_scope_changed: "Deal changes affected where this applies",
  geography_changed: "Geography changed",
};

type RevisionKey = { item_id: string; version: number };
type Revision = RevisionKey &
  KnowledgeValue &
  Partial<
    Record<Exclude<(typeof revisionFields)[number][0], "amount" | "upper_amount" | "denominator">, string | null>
  > & {
    title: string;
    kind: string;
    status: string;
    current: boolean;
    changed_by: "joe" | "dell" | null;
    approved_by: "joe" | "dell" | null;
    changed_by_job: string | null;
    changed_at: string;
    approved_at: string | null;
    private: boolean;
    due_on: string | null;
    stale_reasons: string[];
    topics: { topic: string }[];
    sources: KnowledgeSource[];
    scopes: (Record<string, string | null | undefined> & { id: string })[];
    steps?: {
      todo_key: string;
      phase: string;
      position: number;
      label: string;
      common: boolean;
      notes?: string | null;
    }[];
  };
type ExactRevision = Revision & { latest_version: number };
type Town = {
  property_id: string;
  market_id: string;
  city: string;
  source_locator: string;
  due_on: string;
  stale_reasons: string[];
};
type List = { revisions: Revision[]; town_confirmations?: Town[] };
type TownReviewCard = {
  item_id: string;
  title: string;
  why: string;
  knowledge_review: Town & { kind: "town_confirmation" };
};
type Client = {
  listKnowledge: (filters: Record<string, string>) => Promise<List>;
  getKnowledge: (itemId: string, version: number) => Promise<{ revision: ExactRevision }>;
  getStaleKnowledge: () => Promise<List>;
  getTownConfirmation: (id: string) => Promise<TownReviewCard>;
  decideKnowledge: (itemId: string, version: number, args: object) => Promise<unknown>;
  saveKnowledgeDraft: (itemId: string, args: object) => Promise<RevisionKey>;
};
const partnerName = (slug: "joe" | "dell") => (slug === "joe" ? "Joe" : "Dell");
type Read<T> = { state: "loading" | "failed" } | { state: "ready"; data: T };
async function readRevision(client: Client, { item_id, version }: RevisionKey) {
  const { revision } = await client.getKnowledge(item_id, version);
  if (
    revision?.item_id !== item_id ||
    revision.version !== version ||
    !Array.isArray(revision.sources) ||
    !Array.isArray(revision.topics) ||
    !Array.isArray(revision.scopes)
  )
    throw new Error("Revision unavailable");
  return revision;
}

function editAction(revision: Revision) {
  if (revision.status === "draft") return "Edit draft";
  if (revision.status === "approved" && !revision.private && revision.kind === "market_observation")
    return "Start revision";
  if (revision.current && revision.kind === "lender_term") return "Propose term edit";
}

type Decision = "submit" | "reference" | "approve" | "decline" | "retire";
const statusOf = (revision: Revision) => (revision.current ? "Current" : words(revision.status));
const revisionLabel = (revision: Revision) => `Version ${revision.version} · ${statusOf(revision)}`;
function actions(status: string, kind: string): Decision[] {
  if (status === "draft") return kind === "lesson" ? ["reference"] : ["submit"];
  if (status === "proposed") return kind === "workflow" ? ["approve", "decline"] : ["approve", "decline", "retire"];
  return [];
}
const decisionLabels = {
  approve: "Approve",
  decline: "Decline",
  retire: "Retire",
  submit: "Submit for approval",
  reference: "Keep as reference",
};
const savedLabels = {
  approve: "Approved.",
  decline: "Declined.",
  retire: "Retired.",
  submit: "Submitted for approval.",
  reference: "Kept as reference.",
};

const formStrings = (data: FormData, fields: string[], prefix = "") =>
  Object.fromEntries(
    fields.flatMap((key) => {
      const value = String(data.get(prefix + key) ?? "").trim();
      return value ? [[key, value]] : [];
    }),
  );

function EditRows({
  label,
  fields,
  rows,
  name,
}: {
  label: string;
  fields: Record<string, string>;
  rows: Record<string, string | null | undefined>[];
  name: string;
}) {
  const [keys, setKeys] = useState(() => rows.map((_, i) => i));
  const next = useRef(rows.length);
  return (
    <details>
      <summary>{label}</summary>
      {keys.map((key) => (
        <fieldset className="knowledge-form" key={key}>
          <legend>
            {label} {keys.indexOf(key) + 1}
          </legend>
          <input type="hidden" name={name} value={key} />
          {Object.entries(fields).map(([field, label]) => (
            <label key={field}>
              {label}
              <input
                name={`${name}:${key}:${field}`}
                type={field === "observed_on" ? "date" : "text"}
                defaultValue={rows[key]?.[field] ?? ""}
              />
            </label>
          ))}
          <button className="btn" type="button" onClick={() => setKeys(keys.filter((row) => row !== key))}>
            Remove
          </button>
        </fieldset>
      ))}
      <button
        className="btn"
        type="button"
        onClick={() => {
          const index = next.current++;
          setKeys([...keys, index]);
        }}
      >
        Add {name}
      </button>
    </details>
  );
}

function DraftEditor({
  revision,
  save,
  cancel,
  busy,
}: {
  revision: Revision;
  save: (args: object) => void;
  cancel: () => void;
  busy: boolean;
}) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const values = Object.entries(
          formStrings(
            data,
            revisionFields.map(([key]) => key),
          ),
        ).map(([key, value]) => [key, numericFields.has(key) ? Number(value) : value]);
        const rowsFor = (name: string, fields: object) =>
          data.getAll(name).map((id) => formStrings(data, Object.keys(fields), `${name}:${id}:`));
        save({
          version: revision.version,
          revision: Object.fromEntries(values),
          sources: rowsFor("source", sourceFields),
          scopes: rowsFor("scope", scopeFields),
          topics: String(data.get("topics") ?? "")
            .split(",")
            .map((topic) => topic.trim())
            .filter(Boolean),
          ...(revision.kind === "workflow" && { steps: revision.steps ?? [] }),
        });
      }}
    >
      <fieldset disabled={busy}>
        <legend>Edit draft</legend>
        <div className="knowledge-form">
          {revisionFields
            .filter(([key]) => !["vendor_party_id", "loan_program"].includes(key) || revision.kind === "lender_term")
            .map(([key, label]) => {
              const value = revision[key] ?? "";
              return (
                <label key={key} htmlFor={`edit-${key}`} className={key === "notes" ? "wide" : undefined}>
                  {label}
                  {key === "notes" ? (
                    <textarea id={`edit-${key}`} name={key} defaultValue={value} />
                  ) : (
                    <input
                      id={`edit-${key}`}
                      name={key}
                      defaultValue={value}
                      required={key === "title"}
                      type={key === "expires_on" ? "date" : numericFields.has(key) ? "number" : "text"}
                      step={numericFields.has(key) ? "any" : undefined}
                    />
                  )}
                </label>
              );
            })}
          <label className="wide">
            Topics (separated by commas)
            <input name="topics" defaultValue={revision.topics.map(({ topic }) => topic).join(", ")} />
          </label>
        </div>
        <EditRows label="Sources" fields={sourceFields} rows={revision.sources} name="source" />
        <EditRows label="Where it applies" fields={scopeFields} rows={revision.scopes} name="scope" />
        <div className="knowledge-actions">
          <button className="btn btn-primary" type="submit">
            Save draft
          </button>
          <button className="btn" type="button" onClick={cancel}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  );
}

function RevisionView({ revision }: { revision: Revision }) {
  const data: [string, string | null | undefined][] = [
    ["Effective on", revision.effective_on],
    ["Last checked on", revision.last_checked_on],
    ["Expires on", revision.expires_on],
    ["Review due", revision.due_on],
  ];
  const dates = data.filter(([, date]) => date);
  const amount = shownValue(revision);
  return (
    <>
      <p>
        {revisionLabel(revision)}
        {revision.private && " · Private"}
      </p>
      {revision.notes && <p>{revision.notes}</p>}
      {(revision.measure || amount) && <p>{[words(revision.measure), amount].filter(Boolean).join(" · ")}</p>}
      {dates.length > 0 && (
        <dl>
          {dates.map(([label, date]) => (
            <DateFact key={label} label={label} date={date} />
          ))}
        </dl>
      )}
      {revision.changed_by && (
        <p>
          Changed by {partnerName(revision.changed_by)} · {knowledgeDate(revision.changed_at)}
        </p>
      )}
      {revision.changed_by_job && (
        <p>
          Changed by {words(revision.changed_by_job)} · {knowledgeDate(revision.changed_at)}
        </p>
      )}
      {revision.approved_by && (
        <p>
          Approved by {partnerName(revision.approved_by)} · {knowledgeDate(revision.approved_at)}
        </p>
      )}
      {revision.topics.length > 0 && <p>Topics · {revision.topics.map(({ topic }) => words(topic)).join(", ")}</p>}
      <KnowledgeSources sources={revision.sources} />
      {revision.steps && revision.steps.length > 0 && (
        <section aria-label="Workflow to-dos">
          <h3>Workflow to-dos</h3>
          <ol>
            {revision.steps.map((step) => (
              <li key={step.todo_key}>
                <strong>{step.label}</strong> · {words(step.phase)} · {step.common ? "Common" : "When it applies"}
                {step.notes && <p>{step.notes}</p>}
              </li>
            ))}
          </ol>
        </section>
      )}
      {revision.scopes.length > 0 && (
        <section aria-label="Where it applies">
          <h3>Where it applies</h3>
          <ul>
            {revision.scopes.map((scope) => (
              <li key={scope.id}>
                {Object.entries(scopeFields)
                  .flatMap(([key, label]) => {
                    const value = scope[key];
                    return value ? [`${label} · ${words(value)}`] : [];
                  })
                  .join(", ")}
              </li>
            ))}
          </ul>
        </section>
      )}
      {revision.loan_program && revision.vendor_party_id && (
        <p>
          {revision.loan_program} ·{" "}
          <a href={`/vendors?all=true&record=${encodeURIComponent(revision.vendor_party_id)}`}>Open vendor</a>
        </p>
      )}
    </>
  );
}

function DateFact({ label, date }: { label: string | null | undefined; date: string | null | undefined }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{knowledgeDate(date)}</dd>
    </>
  );
}

function TownReview({ id, client, close }: { id: string; client: Client; close: () => void }) {
  const [review, setReview] = useState<Read<TownReviewCard>>({ state: "loading" });
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let active = true;
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
      setReview({ state: "failed" });
      return;
    }
    void client.getTownConfirmation(id).then(
      (card) => {
        if (!active) return;
        setReview(
          card?.item_id === `town_confirmation:${id}` &&
            card.knowledge_review?.kind === "town_confirmation" &&
            typeof card.title === "string" &&
            typeof card.why === "string" &&
            typeof card.knowledge_review.city === "string" &&
            typeof card.knowledge_review.source_locator === "string" &&
            typeof card.knowledge_review.due_on === "string"
            ? { state: "ready", data: card }
            : { state: "failed" },
        );
      },
      () => {
        if (active) setReview({ state: "failed" });
      },
    );
    return () => {
      active = false;
    };
  }, [client, id]);
  useEffect(() => {
    if (review.state === "ready") heading.current?.focus();
  }, [review.state]);
  return (
    <div className="knowledge-detail">
      <button className="btn" type="button" onClick={close}>
        Back to Knowledge
      </button>
      {review.state === "loading" && <p role="status">Opening town confirmation…</p>}
      {review.state === "failed" && <p role="status">This town confirmation is unavailable.</p>}
      {review.state === "ready" && (
        <>
          <h2 ref={heading} tabIndex={-1}>
            {review.data.title}
          </h2>
          <p>{review.data.why}</p>
          <dl>
            <dt>Town</dt>
            <dd>{review.data.knowledge_review.city}</dd>
            <dt>Source</dt>
            <dd>{review.data.knowledge_review.source_locator}</dd>
            <DateFact label="Due" date={review.data.knowledge_review.due_on} />
          </dl>
        </>
      )}
    </div>
  );
}

function Knowledge({ client, today }: { client: Client; today: string }) {
  const params = new URLSearchParams(location.search);
  const itemId = params.get("item");
  const version = Number(params.get("version"));
  const [confirmation, setConfirmation] = useState(params.get("confirmation"));
  const [catalog, setCatalog] = useState<Revision[]>([]);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [stale, setStale] = useState(false);
  const [filtering, setFiltering] = useState(false);
  const [list, setList] = useState<Read<List>>({ state: "loading" });
  const [selected, setSelected] = useState<RevisionKey | null>(
    itemId && version > 0 ? { item_id: itemId, version } : null,
  );
  const [detail, setDetail] = useState<Read<ExactRevision>>({ state: "loading" });
  const [editor, setEditor] = useState<Read<Revision> | null>(params.get("edit") === "1" ? { state: "loading" } : null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<ReactNode>("");
  const [expired, setExpired] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<HTMLButtonElement>(null);
  const revision = detail.state === "ready" ? detail.data : null;
  const editLabel = revision && editAction(revision);
  const openingEditor = editor?.state === "loading" && Boolean(editLabel);

  useEffect(() => {
    const end = () => setExpired(true);
    window.addEventListener("doctorcre-session-invalidated", end);
    return () => window.removeEventListener("doctorcre-session-invalidated", end);
  }, []);

  useEffect(() => {
    if (selected || confirmation || expired) return;
    let active = true;
    setList({ state: "loading" });
    void (stale ? client.getStaleKnowledge() : client.listKnowledge(filters)).then(
      (data) => {
        if (!active) return;
        if (!Array.isArray(data?.revisions)) return setList({ state: "failed" });
        if (!stale && !Object.keys(filters).length) setCatalog(data.revisions);
        setList({ state: "ready", data });
      },
      () => {
        if (active) setList({ state: "failed" });
      },
    );
    return () => {
      active = false;
    };
  }, [client, filters, stale, selected, confirmation, expired]);

  useEffect(() => {
    if (!selected || expired) return;
    let active = true;
    void readRevision(client, selected).then(
      (data) => {
        if (active) setDetail({ state: "ready", data });
      },
      () => {
        if (active) setDetail({ state: "failed" });
      },
    );
    return () => {
      active = false;
    };
  }, [client, selected, expired]);

  useEffect(() => {
    if (!openingEditor || !revision || expired) return;
    let active = true;
    const { item_id, latest_version } = revision;
    if (!Number.isInteger(latest_version) || latest_version < 1) {
      setEditor({ state: "failed" });
      return;
    }
    void readRevision(client, { item_id, version: latest_version }).then(
      (data) => {
        if (active) setEditor({ state: "ready", data });
      },
      () => {
        if (active) setEditor({ state: "failed" });
      },
    );
    return () => {
      active = false;
    };
  }, [client, revision, openingEditor, expired]);

  useEffect(() => {
    if (selected && detail.state === "ready") heading.current?.focus();
    if (!selected && list.state === "ready") returnFocus.current?.focus();
  }, [selected, detail.state, list.state]);

  const update = () => {
    if (selected) {
      setDetail({ state: "loading" });
      setSelected({ ...selected });
    } else setFilters({ ...filters });
  };
  const open = (key: RevisionKey | null) => {
    setEditor(null);
    setMessage("");
    setDetail({ state: "loading" });
    setSelected(key);
    setConfirmation(null);
    const address = new URL(location.href);
    for (const field of ["item", "version", "edit", "confirmation"]) address.searchParams.delete(field);
    if (key) {
      address.searchParams.set("item", key.item_id);
      address.searchParams.set("version", String(key.version));
    }
    history.replaceState(history.state, "", address);
  };

  async function submit(operation: () => Promise<void>, conflictMessage?: () => ReactNode) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      await operation();
    } catch (error) {
      setMessage(knowledgeSaveError(error, conflictMessage));
    } finally {
      setBusy(false);
    }
  }

  if (expired)
    return (
      <p role="status">
        Your session ended. <a href="/auth/login">Sign in again</a>
      </p>
    );
  if (confirmation) return <TownReview id={confirmation} client={client} close={() => open(null)} />;
  if (selected) {
    const buttons = revision ? actions(revision.status, revision.kind) : [];
    const editorRevision = editor?.state === "ready" ? editor.data : null;
    function decide(event: FormEvent<HTMLFormElement>) {
      event.preventDefault();
      const submitter = event.nativeEvent instanceof SubmitEvent ? event.nativeEvent.submitter : null;
      if (!revision || !(submitter instanceof HTMLButtonElement)) return;
      const decision = buttons.find((action) => action === submitter.value);
      if (!decision) return;
      const dates = dated.has(decision)
        ? formStrings(new FormData(event.currentTarget), ["effective_on", "last_checked_on"])
        : {};
      void submit(async () => {
        await client.decideKnowledge(revision.item_id, revision.version, { decision, ...dates });
        setMessage(savedLabels[decision]);
        update();
      });
    }
    return (
      <div className="knowledge-detail">
        <button className="btn" type="button" disabled={busy} onClick={() => open(null)}>
          Back to Knowledge
        </button>
        {detail.state === "loading" && <p role="status">Opening revision…</p>}
        {detail.state === "failed" && (
          <p role="status">
            This revision is unavailable.{" "}
            <button className="btn" type="button" onClick={update}>
              Try again
            </button>
          </p>
        )}
        {revision && (
          <>
            <h2 ref={heading} tabIndex={-1}>
              {(editorRevision ?? revision).title}
            </h2>
            <RevisionView revision={editorRevision ?? revision} />
            {editorRevision ? (
              <DraftEditor
                key={editorRevision.version}
                revision={editorRevision}
                busy={busy}
                cancel={() => setEditor(null)}
                save={(args) =>
                  void submit(
                    async () => {
                      const next = await client.saveKnowledgeDraft(editorRevision.item_id, args);
                      open(next);
                      setMessage("Draft saved.");
                    },
                    () => {
                      const address = new URL(location.href);
                      address.searchParams.set("edit", "1");
                      return (
                        <>
                          This revision changed. <a href={address.href}>Reopen on the latest revision</a>.
                        </>
                      );
                    },
                  )
                }
              />
            ) : (
              <>
                {editLabel && (
                  <button
                    className="btn"
                    type="button"
                    disabled={busy || openingEditor}
                    onClick={() => {
                      setMessage("");
                      setEditor({ state: "loading" });
                    }}
                  >
                    {editLabel}
                  </button>
                )}
                {buttons.length > 0 && (
                  <form className="knowledge-form" onSubmit={decide}>
                    {buttons.some((action) => dated.has(action)) && (
                      <>
                        <label>
                          Effective on
                          <input name="effective_on" type="date" required defaultValue={today} disabled={busy} />
                        </label>
                        <label>
                          Last checked on
                          <input name="last_checked_on" type="date" required defaultValue={today} disabled={busy} />
                        </label>
                      </>
                    )}
                    <div className="knowledge-actions">
                      {buttons.map((action) => (
                        <button
                          className={action === "approve" || action === "submit" ? "btn btn-primary" : "btn"}
                          key={action}
                          type="submit"
                          value={action}
                          disabled={busy}
                          formNoValidate={!dated.has(action)}
                        >
                          {decisionLabels[action]}
                        </button>
                      ))}
                    </div>
                  </form>
                )}
              </>
            )}
          </>
        )}
        {openingEditor && <p role="status">Opening editor…</p>}
        {editor?.state === "failed" && <p role="status">The latest revision is unavailable.</p>}
        {message && <p role="status">{message}</p>}
      </div>
    );
  }
  const rows = list.state === "ready" ? list.data.revisions : [];
  const towns = list.state === "ready" ? (list.data.town_confirmations ?? []) : [];
  const choices = filtering ? filterChoices(catalog) : null;
  return (
    <>
      <div className="knowledge-toolbar">
        <button className="btn" type="button" aria-pressed={!stale} onClick={() => setStale(false)}>
          All revisions
        </button>
        <button
          className="btn"
          type="button"
          aria-pressed={stale}
          onClick={() => {
            setStale(true);
            setFiltering(false);
          }}
        >
          Needs review
        </button>
        {!stale && (
          <button
            ref={returnFocus}
            className="btn"
            type="button"
            aria-expanded={filtering}
            onClick={() => setFiltering(!filtering)}
          >
            Filter
          </button>
        )}
      </div>
      {!stale && filtering && (
        <form
          className="knowledge-form"
          onSubmit={(event) => {
            event.preventDefault();
            setFilters(formStrings(new FormData(event.currentTarget), Object.keys(filterFields)));
            setFiltering(false);
          }}
        >
          {Object.entries(filterFields).map(([name, label]) => (
            <label key={name} htmlFor={`filter-${name}`}>
              {label}
              {choices && (name === "workflow_id" || name === "source_id") ? (
                <select id={`filter-${name}`} name={name} defaultValue={filters[name] ?? ""}>
                  <option value="">Any</option>
                  {[...choices[name]].map(([key, title]) => (
                    <option key={key} value={key}>
                      {title}
                    </option>
                  ))}
                </select>
              ) : (
                <input id={`filter-${name}`} name={name} defaultValue={filters[name] ?? ""} />
              )}
            </label>
          ))}
          <div className="knowledge-actions">
            <button className="btn btn-primary" type="submit">
              Apply filters
            </button>
            <button
              className="btn"
              type="reset"
              onClick={() => {
                setFilters({});
                setFiltering(false);
              }}
            >
              Clear filters
            </button>
          </div>
        </form>
      )}
      {list.state === "loading" && <p role="status">Reading Knowledge…</p>}
      {list.state === "failed" && (
        <p role="status">
          Knowledge is unavailable.{" "}
          <button className="btn" type="button" onClick={update}>
            Try again
          </button>
        </p>
      )}
      {list.state === "ready" && !rows.length && !towns.length && (
        <p>{stale ? "Nothing due for review." : "No matching revisions."}</p>
      )}
      <ul className="knowledge-list" aria-label="Revisions">
        {rows.map((row) => (
          <li key={`${row.item_id}:${row.version}`}>
            <button type="button" onClick={() => open(row)}>
              <strong>{row.title}</strong>
              <span>{revisionLabel(row)}</span>
            </button>
            {stale && (
              <p>
                {row.stale_reasons.map((reason) => staleLabels[reason] ?? words(reason)).join(" · ")} ·{" "}
                {knowledgeDate(row.due_on)}
              </p>
            )}
          </li>
        ))}
      </ul>
      {towns.length > 0 && (
        <section>
          <h2>Town confirmations</h2>
          <ul>
            {towns.map((town) => (
              <li key={`${town.property_id}:${town.market_id}`}>
                {town.city} · {town.source_locator} ·{" "}
                {town.stale_reasons.map((reason) => staleLabels[reason] ?? words(reason)).join(" · ")} ·{" "}
                {knowledgeDate(town.due_on)}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export function mountKnowledge(host: HTMLElement, client: Client, today: string) {
  createRoot(host).render(<Knowledge client={client} today={today} />);
}
