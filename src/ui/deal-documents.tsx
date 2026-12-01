import { useId, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  type ClauseEmailDraftReceipt,
  createDealClauseCommentsClient,
  type DealNoteCitationReceipt,
  type DocumentClauseContext,
  type DocumentTextClient,
  type EngineDocumentExtraction,
  type EngineRequestFn,
  parseEngineDocumentExtraction,
} from "./deal-document-text";
import { DocumentTextViewer } from "./deal-document-text-viewer";
import {
  buildCounterofferEmail,
  buildCounterofferNote,
  type CounterofferEmailPayload,
  type CounterofferNotePayload,
  compareCounterofferScenario,
  type FiledOfferRound,
  formatEstimateValue,
  formatOfferClaimLabel,
  formatSignedDelta,
  formatTermValue,
  groupAndCompareOfferRounds,
  type OfferScenarioInputs,
  parseDealOfferRounds,
  parseOptionalNumberInput,
  scenarioInputsFromOffer,
  TERM_FIELD_ROWS,
} from "./offer-rounds.ts";

export { mountDealDocumentUpload } from "./deal-document-upload.tsx";

type Document = {
  id: string;
  display_name: string;
  document_type: string | null;
  page_count: number | null;
  content_hash: string;
  stored_at: string;
};
type TypeSelection = { kind: "all" } | { kind: "type"; value: string | null };
type Page = { documents: Document[]; next: string | null };
type State =
  | { kind: "expired" }
  | { kind: "loading" | "ready" | "more" | "unavailable"; page: Page; cursor: string | null };
type Client = Partial<DocumentTextClient> & {
  listDealDocuments(
    args: { deal_id: string; limit: number; cursor?: string },
    options: { signal: AbortSignal },
  ): Promise<unknown>;
};

export type OfferHandoffOptions = {
  dealName?: string;
  propertyLabels?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
  squareFeet?: number | null;
  commissionRatePct?: number | null;
  onSaveDealNote?: (payload: CounterofferNotePayload) => void | Promise<void>;
  onDraftCounterEmail?: (payload: CounterofferEmailPayload) => void | Promise<void>;
  onOpenDocument?: (documentId: string, version: number) => void;
};

type MountDealDocumentsOptions = OfferHandoffOptions & {
  dealId: string;
  client: Client;
  offers?: readonly unknown[];
};

type MountDealOfferRoundsOptions = OfferHandoffOptions & {
  dealId: string;
  offers: readonly unknown[];
  documentNames?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
};

type ScenarioDraftField = keyof OfferScenarioInputs;
type ScenarioDraftStrings = Record<ScenarioDraftField, string>;

const SCENARIO_FIELD_SPECS: readonly {
  readonly key: ScenarioDraftField;
  readonly label: string;
  readonly integer?: boolean;
  readonly positiveOnly?: boolean;
}[] = [
  { key: "rent_per_sf_yr", label: "Base rent ($/SF/yr)" },
  { key: "nnn_per_sf_yr", label: "Est. NNN ($/SF/yr)" },
  { key: "term_months", label: "Term (months)", integer: true },
  { key: "ti_per_sf", label: "TI allowance ($/SF)" },
  { key: "free_rent_months", label: "Free rent (months)" },
  { key: "escalation_pct", label: "Annual escalation (%)" },
  { key: "square_feet", label: "Square feet (SF)", positiveOnly: true },
  { key: "commission_rate_pct", label: "Commission rate (%)" },
];

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const PAGE_SIZE = 50,
  MAX_DOCUMENTS = 500;

function toStringMap(
  input: ReadonlyMap<string, string> | Readonly<Record<string, string>> | undefined,
): ReadonlyMap<string, string> {
  if (!input) return new Map();
  if (input instanceof Map) return input;
  return new Map(Object.entries(input).map(([key, value]) => [key.toLowerCase(), value]));
}

function formatOfferDate(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Date(parsed).toLocaleDateString("en-US", {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function draftStringsFromInputs(inputs: OfferScenarioInputs): ScenarioDraftStrings {
  const toText = (value: number | null) => (value === null ? "" : String(value));
  return {
    rent_per_sf_yr: toText(inputs.rent_per_sf_yr),
    nnn_per_sf_yr: toText(inputs.nnn_per_sf_yr),
    term_months: toText(inputs.term_months),
    ti_per_sf: toText(inputs.ti_per_sf),
    free_rent_months: toText(inputs.free_rent_months),
    escalation_pct: toText(inputs.escalation_pct),
    square_feet: toText(inputs.square_feet),
    commission_rate_pct: toText(inputs.commission_rate_pct),
  };
}

function parseDraftStrings(draft: ScenarioDraftStrings): {
  readonly inputs: OfferScenarioInputs;
  readonly errors: Partial<Record<ScenarioDraftField, string>>;
} {
  const errors: Partial<Record<ScenarioDraftField, string>> = {};
  const read = (
    key: ScenarioDraftField,
    options?: { readonly integer?: boolean; readonly positiveOnly?: boolean },
  ): number | null => {
    const result = parseOptionalNumberInput(draft[key], options);
    if (!result.ok) {
      errors[key] = result.message;
      return null;
    }
    return result.value;
  };
  const inputs: OfferScenarioInputs = {
    rent_per_sf_yr: read("rent_per_sf_yr"),
    nnn_per_sf_yr: read("nnn_per_sf_yr"),
    term_months: read("term_months", { integer: true }),
    ti_per_sf: read("ti_per_sf"),
    free_rent_months: read("free_rent_months"),
    escalation_pct: read("escalation_pct"),
    square_feet: read("square_feet", { positiveOnly: true }),
    commission_rate_pct: read("commission_rate_pct"),
  };
  return { inputs, errors };
}

type CounterofferModelerProps = {
  baseOffer: FiledOfferRound;
  propertyLabel: string;
  dealName?: string;
  documentNames: ReadonlyMap<string, string>;
  squareFeet?: number | null;
  commissionRatePct?: number | null;
  onSaveDealNote?: (payload: CounterofferNotePayload) => void | Promise<void>;
  onDraftCounterEmail?: (payload: CounterofferEmailPayload) => void | Promise<void>;
  onClose(): void;
};

function CounterofferModeler({
  baseOffer,
  propertyLabel,
  dealName,
  documentNames,
  squareFeet,
  commissionRatePct,
  onSaveDealNote,
  onDraftCounterEmail,
  onClose,
}: CounterofferModelerProps) {
  const idPrefix = useId();
  const defaults = useMemo(
    () => ({
      squareFeet: squareFeet ?? null,
      commissionRatePct: commissionRatePct ?? null,
    }),
    [squareFeet, commissionRatePct],
  );
  const [draft, setDraft] = useState<ScenarioDraftStrings>(() =>
    draftStringsFromInputs(scenarioInputsFromOffer(baseOffer, defaults)),
  );
  const [handoffStatus, setHandoffStatus] = useState("");
  const [savingNote, setSavingNote] = useState(false);
  const [draftingEmail, setDraftingEmail] = useState(false);
  const [notePreview, setNotePreview] = useState<CounterofferNotePayload | null>(null);
  const [emailPreview, setEmailPreview] = useState<CounterofferEmailPayload | null>(null);

  const { inputs, errors } = useMemo(() => parseDraftStrings(draft), [draft]);
  const hasErrors = Object.keys(errors).length > 0;
  const comparison = useMemo(
    () => compareCounterofferScenario(baseOffer, inputs, defaults),
    [baseOffer, inputs, defaults],
  );
  const formatOptions = useMemo(
    () => ({
      ...(dealName ? { dealName } : {}),
      propertyLabel,
      documentNames,
    }),
    [dealName, propertyLabel, documentNames],
  );

  async function copyText(text: string, label: string) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setHandoffStatus(`${label} copied. Filed Round ${baseOffer.round} is unchanged.`);
      } else {
        setHandoffStatus(`${label} ready below. Copy it from the box. Filed Round ${baseOffer.round} is unchanged.`);
      }
    } catch {
      setHandoffStatus(`${label} ready below. Copy it from the box. Filed Round ${baseOffer.round} is unchanged.`);
    }
  }

  async function handleSaveNote() {
    if (hasErrors || savingNote) return;
    const payload = buildCounterofferNote(comparison, formatOptions);
    if (!onSaveDealNote) {
      setNotePreview(payload);
      setHandoffStatus(`Proposed counteroffer note ready to copy. Filed Round ${baseOffer.round} is unchanged.`);
      return;
    }
    setSavingNote(true);
    setHandoffStatus("Saving deal note…");
    try {
      await onSaveDealNote(payload);
      setNotePreview(payload);
      setHandoffStatus(`Saved proposed counteroffer as a deal note. Filed Round ${baseOffer.round} is unchanged.`);
    } catch {
      setNotePreview(payload);
      setHandoffStatus("Could not save the deal note. Your working terms are kept below.");
    } finally {
      setSavingNote(false);
    }
  }

  async function handleDraftEmail() {
    if (hasErrors || draftingEmail) return;
    const payload = buildCounterofferEmail(comparison, formatOptions);
    setEmailPreview(payload);
    if (!onDraftCounterEmail) {
      setHandoffStatus(
        `Unsent counter email draft ready below. Nothing was sent. Filed Round ${baseOffer.round} is unchanged.`,
      );
      return;
    }
    setDraftingEmail(true);
    setHandoffStatus("Preparing counter email draft…");
    try {
      await onDraftCounterEmail(payload);
      setHandoffStatus(
        `Counter email draft prepared for review. Nothing was sent. Filed Round ${baseOffer.round} is unchanged.`,
      );
    } catch {
      setHandoffStatus("Could not hand off the draft automatically. The unsent draft is ready to copy below.");
    } finally {
      setDraftingEmail(false);
    }
  }

  return (
    <section className="offer-counter-modeler" aria-label="Try counteroffer terms">
      <div className="offer-counter-head">
        <div>
          <h3>Try counteroffer terms</h3>
          <p>
            Working copy from filed Round {baseOffer.round} ({propertyLabel}). Leave any input blank to keep it unknown;
            filed Round {baseOffer.round} never changes.
          </p>
        </div>
        <div className="offer-counter-controls">
          <button
            className="btn btn-quiet"
            type="button"
            onClick={() => {
              setDraft(draftStringsFromInputs(scenarioInputsFromOffer(baseOffer, defaults)));
              setNotePreview(null);
              setEmailPreview(null);
              setHandoffStatus(`Reset working copy to filed Round ${baseOffer.round}.`);
            }}
          >
            Reset to Round {baseOffer.round}
          </button>
          <button className="btn" type="button" onClick={onClose}>
            Close modeler
          </button>
        </div>
      </div>

      <div className="offer-counter-grid">
        {SCENARIO_FIELD_SPECS.map((field) => {
          const inputId = `${idPrefix}-${field.key}`;
          const error = errors[field.key];
          return (
            <div className="offer-counter-field" key={field.key}>
              <label htmlFor={inputId}>{field.label}</label>
              <input
                id={inputId}
                type="text"
                inputMode="decimal"
                placeholder="Not stated"
                value={draft[field.key]}
                aria-invalid={error ? "true" : undefined}
                onChange={(event) => {
                  const nextValue = event.target.value;
                  setDraft((current) => ({ ...current, [field.key]: nextValue }));
                }}
              />
              {error && (
                <p className="offer-field-error" role="alert">
                  {error}
                </p>
              )}
            </div>
          );
        })}
      </div>

      <div className="offer-estimate-scroll">
        <table className="offer-estimate-table">
          <thead>
            <tr>
              <th scope="col">Estimate</th>
              <th scope="col">Filed Round {baseOffer.round}</th>
              <th scope="col">Proposed counter</th>
              <th scope="col">Difference</th>
            </tr>
          </thead>
          <tbody>
            {comparison.rows.map((row) => (
              <tr key={row.key} data-estimate={row.key} data-unknown={row.proposed.value === null ? "true" : "false"}>
                <th scope="row">{row.label}</th>
                <td>
                  {formatEstimateValue(row.base, row.unit)}
                  {row.base.value === null && (
                    <span className="offer-missing-hint">Needs {row.base.missing.join(", ")}</span>
                  )}
                </td>
                <td>
                  {formatEstimateValue(row.proposed, row.unit)}
                  {row.proposed.value === null && (
                    <span className="offer-missing-hint">Needs {row.proposed.missing.join(", ")}</span>
                  )}
                </td>
                <td>
                  {row.delta === null
                    ? "—"
                    : Math.abs(row.delta) < 1e-9
                      ? "No change"
                      : formatSignedDelta(row.delta, row.unit)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <details className="offer-formulas">
        <summary>Formulas and assumptions</summary>
        <ul>
          {comparison.rows.map((row) => (
            <li key={row.key}>
              <strong>{row.label}:</strong> {row.proposed.formula}.
            </li>
          ))}
        </ul>
      </details>

      <div className="offer-handoff-actions">
        <button
          className="btn btn-primary"
          type="button"
          disabled={hasErrors || savingNote}
          onClick={() => void handleSaveNote()}
        >
          Save as deal note
        </button>
        <button
          className="btn"
          type="button"
          disabled={hasErrors || draftingEmail}
          onClick={() => void handleDraftEmail()}
        >
          Draft counter email
        </button>
      </div>

      {handoffStatus && (
        <p className="offer-handoff-status" role="status" aria-live="polite">
          {handoffStatus}
        </p>
      )}

      {notePreview && (
        <section className="offer-draft-preview" aria-label="Counteroffer note summary">
          <h4>Proposed counteroffer note</h4>
          <p>Clearly marked as proposed terms. Filed Round {baseOffer.round} is unchanged.</p>
          <pre>{notePreview.text}</pre>
          <div className="offer-handoff-actions">
            <button className="btn" type="button" onClick={() => void copyText(notePreview.text, "Counteroffer note")}>
              Copy note
            </button>
            <button className="btn btn-quiet" type="button" onClick={() => setNotePreview(null)}>
              Hide note preview
            </button>
          </div>
        </section>
      )}

      {emailPreview && (
        <section className="offer-draft-preview" aria-label="Counteroffer email draft">
          <h4>Counter email draft (unsent)</h4>
          <p>Review recipients and terms before sending. Nothing is sent from Documents.</p>
          <p>
            <strong>Subject:</strong> {emailPreview.subject}
          </p>
          <pre>{emailPreview.body}</pre>
          <div className="offer-handoff-actions">
            <button
              className="btn"
              type="button"
              onClick={() => void copyText(`Subject: ${emailPreview.subject}\n\n${emailPreview.body}`, "Email draft")}
            >
              Copy email draft
            </button>
            <button className="btn btn-quiet" type="button" onClick={() => setEmailPreview(null)}>
              Close draft
            </button>
          </div>
        </section>
      )}
    </section>
  );
}

export type OfferRoundsPanelProps = OfferHandoffOptions & {
  dealId: string;
  offers: readonly unknown[];
  documentNames?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
  showEmpty?: boolean;
};

export function OfferRoundsPanel({
  dealId,
  offers,
  dealName,
  propertyLabels,
  documentNames,
  squareFeet,
  commissionRatePct,
  onSaveDealNote,
  onDraftCounterEmail,
  onOpenDocument,
  showEmpty = false,
}: OfferRoundsPanelProps) {
  const labelMap = useMemo(() => toStringMap(propertyLabels), [propertyLabels]);
  const docNameMap = useMemo(() => toStringMap(documentNames), [documentNames]);
  const groups = useMemo(() => {
    const parsed = parseDealOfferRounds(offers, dealId);
    return groupAndCompareOfferRounds(parsed, dealId, labelMap);
  }, [offers, dealId, labelMap]);

  const [selectedOfferId, setSelectedOfferId] = useState<string | null>(null);
  const selectedContext = useMemo(() => {
    if (!selectedOfferId) return null;
    for (const group of groups) {
      const match = group.rounds.find((entry) => entry.offer.id === selectedOfferId);
      if (match) return { offer: match.offer, propertyLabel: group.propertyLabel };
    }
    return null;
  }, [groups, selectedOfferId]);

  if (!groups.length) {
    if (!showEmpty) return null;
    return (
      <section className="offer-rounds" aria-label="Filed offer rounds">
        <div className="offer-rounds-header">
          <h2>Filed offer rounds</h2>
          <p>No offer rounds filed for this deal.</p>
        </div>
      </section>
    );
  }

  return (
    <section className="offer-rounds" aria-label="Filed offer rounds">
      <div className="offer-rounds-header">
        <h2>Filed offer rounds</h2>
        <p>
          Ordered rounds grouped by property. Changes compare consecutive rounds on the same property only; recorded
          zeros stay distinct from blank terms.
        </p>
      </div>

      {groups.map((group) => (
        <article className="offer-property-group" key={group.propertyId} data-offer-property={group.propertyId}>
          <header className="offer-property-header">
            <h3>{group.propertyLabel}</h3>
            <p className="offer-property-meta">
              {group.rounds.length === 1 ? "1 filed round" : `${group.rounds.length} filed rounds`}
            </p>
          </header>

          <div className="offer-rounds-scroll">
            <div className="offer-rounds-columns">
              {group.rounds.map((entry) => {
                const { offer } = entry;
                const isSelected = selectedOfferId === offer.id;
                return (
                  <article
                    className="offer-round-column"
                    key={offer.id}
                    data-offer-round={offer.round}
                    data-selected={isSelected ? "true" : "false"}
                  >
                    <header className="offer-round-head">
                      <div className="offer-round-title-row">
                        <h4>Round {offer.round}</h4>
                        <span className="offer-status-pill">{entry.statusLabel}</span>
                      </div>
                      <p className="offer-round-meta">
                        {entry.senderDisplay}
                        {entry.senderDisplay !== entry.roleDisplay ? ` · ${entry.roleDisplay}` : ""}
                      </p>
                      <p className="offer-round-meta">
                        <time dateTime={offer.offered_at}>{formatOfferDate(offer.offered_at)}</time>
                        {offer.answers_round !== null ? ` · Answers Round ${offer.answers_round}` : ""}
                        {entry.previousRoundNumber !== null && entry.changedFieldCount > 0
                          ? ` · ${entry.changedFieldCount} ${entry.changedFieldCount === 1 ? "change" : "changes"} vs Round ${entry.previousRoundNumber}`
                          : ""}
                      </p>
                    </header>

                    <dl className="offer-terms-list">
                      {TERM_FIELD_ROWS.map((field) => {
                        const formatted = formatTermValue(field.key, offer);
                        const change = entry.changes[field.key];
                        const isChanged =
                          change.kind === "changed" || change.kind === "added" || change.kind === "cleared";
                        const isUnknown = formatted === "—";
                        return (
                          <div
                            className="offer-term-row"
                            key={field.key}
                            data-term-field={field.key}
                            data-term-changed={isChanged ? "true" : "false"}
                          >
                            <dt>{field.label}</dt>
                            <dd>
                              <span className="offer-term-value" data-unknown={isUnknown ? "true" : "false"}>
                                {isUnknown ? (
                                  <>
                                    <span aria-hidden="true">{formatted}</span>
                                    <span className="sr-only">Not stated</span>
                                  </>
                                ) : (
                                  formatted
                                )}
                              </span>
                              {isChanged && (
                                <span
                                  className="offer-change-badge"
                                  data-change-kind={change.kind}
                                  title={
                                    entry.previousRoundNumber !== null
                                      ? `Changed from Round ${entry.previousRoundNumber}`
                                      : undefined
                                  }
                                >
                                  {change.detail}
                                </span>
                              )}
                            </dd>
                          </div>
                        );
                      })}
                    </dl>

                    <div className="offer-subsection">
                      <h5>Linked files</h5>
                      {offer.documents.length ? (
                        <ul className="offer-doc-links">
                          {offer.documents.map((doc) => {
                            const name = docNameMap.get(doc.document_id) ?? "Document";
                            return (
                              <li key={`${doc.document_id}:${doc.version}`}>
                                <button
                                  className="btn btn-quiet offer-doc-btn"
                                  type="button"
                                  onClick={() => onOpenDocument?.(doc.document_id, doc.version)}
                                >
                                  {name} · v{doc.version}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      ) : (
                        <p className="offer-round-meta">No files linked.</p>
                      )}
                    </div>

                    <div className="offer-subsection">
                      <h5>Claims</h5>
                      {offer.claims.length ? (
                        <ul className="offer-claims-list">
                          {offer.claims.map((claim) => (
                            <li className="offer-claim-card" key={claim.claim_type}>
                              <div className="offer-claim-header">
                                <strong>{formatOfferClaimLabel(claim)}</strong>
                                {claim.floor_rent_per_sf_yr !== null && (
                                  <span>
                                    Floor: $
                                    {claim.floor_rent_per_sf_yr.toLocaleString("en-US", {
                                      minimumFractionDigits: 2,
                                      maximumFractionDigits: 2,
                                    })}
                                    /SF/yr
                                  </span>
                                )}
                              </div>
                              {claim.quote && <p className="offer-claim-quote">“{claim.quote}”</p>}
                              {claim.note && <p className="offer-claim-note">{claim.note}</p>}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="offer-round-meta">No claims recorded.</p>
                      )}
                    </div>

                    <button
                      className="btn offer-try-btn"
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => setSelectedOfferId(isSelected ? null : offer.id)}
                    >
                      Try terms from Round {offer.round}
                    </button>
                  </article>
                );
              })}
            </div>
          </div>
        </article>
      ))}

      {selectedContext && (
        <CounterofferModeler
          key={selectedContext.offer.id}
          baseOffer={selectedContext.offer}
          propertyLabel={selectedContext.propertyLabel}
          {...(dealName ? { dealName } : {})}
          documentNames={docNameMap}
          {...(squareFeet !== undefined ? { squareFeet } : {})}
          {...(commissionRatePct !== undefined ? { commissionRatePct } : {})}
          {...(onSaveDealNote ? { onSaveDealNote } : {})}
          {...(onDraftCounterEmail ? { onDraftCounterEmail } : {})}
          onClose={() => setSelectedOfferId(null)}
        />
      )}
    </section>
  );
}

export function mountDealOfferRounds(element: Element, options: MountDealOfferRoundsOptions) {
  if (!uuid.test(options.dealId)) throw Error("Invalid deal");
  const root = createRoot(element);
  let currentOptions = options;
  let disposed = false;
  let expired = false;
  const view = element.ownerDocument.defaultView;

  function render() {
    if (disposed) return;
    flushSync(() =>
      root.render(
        expired ? null : (
          <OfferRoundsPanel
            dealId={currentOptions.dealId}
            offers={currentOptions.offers}
            showEmpty
            {...(currentOptions.dealName ? { dealName: currentOptions.dealName } : {})}
            {...(currentOptions.propertyLabels ? { propertyLabels: currentOptions.propertyLabels } : {})}
            {...(currentOptions.documentNames ? { documentNames: currentOptions.documentNames } : {})}
            {...(currentOptions.squareFeet !== undefined ? { squareFeet: currentOptions.squareFeet } : {})}
            {...(currentOptions.commissionRatePct !== undefined
              ? { commissionRatePct: currentOptions.commissionRatePct }
              : {})}
            {...(currentOptions.onSaveDealNote ? { onSaveDealNote: currentOptions.onSaveDealNote } : {})}
            {...(currentOptions.onDraftCounterEmail ? { onDraftCounterEmail: currentOptions.onDraftCounterEmail } : {})}
            {...(currentOptions.onOpenDocument ? { onOpenDocument: currentOptions.onOpenDocument } : {})}
          />
        ),
      ),
    );
  }

  function expire() {
    expired = true;
    render();
  }

  view?.addEventListener("doctorcre-session-invalidated", expire);
  render();

  return {
    update(
      nextOffers: readonly unknown[],
      nextMeta?: {
        propertyLabels?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
        documentNames?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
      },
    ) {
      if (disposed || expired) return;
      currentOptions = {
        ...currentOptions,
        offers: nextOffers,
        ...(nextMeta?.propertyLabels ? { propertyLabels: nextMeta.propertyLabels } : {}),
        ...(nextMeta?.documentNames ? { documentNames: nextMeta.documentNames } : {}),
      };
      render();
    },
    dispose() {
      disposed = true;
      expired = true;
      view?.removeEventListener("doctorcre-session-invalidated", expire);
      root.unmount();
    },
  };
}

export type MountEngineDocumentTextViewerOptions = {
  dealId: string;
  documentId: string;
  filename: string;
  request: EngineRequestFn;
  initialExtraction?: unknown;
  initialExtractionId?: string | null | undefined;
  initialPage?: number | undefined;
  hideHeader?: boolean | undefined;
  onClose(): void;
  onNoteFiled?: ((receipt: DealNoteCitationReceipt) => void) | undefined;
  onAskDoc?: ((context: DocumentClauseContext, question: string) => void | Promise<void>) | undefined;
  onEmailDraftPrepared?: ((receipt: ClauseEmailDraftReceipt) => void) | undefined;
};

export function mountEngineDocumentTextViewer(element: Element, options: MountEngineDocumentTextViewerOptions) {
  if (!uuid.test(options.dealId) || !uuid.test(options.documentId)) throw Error("Invalid document target");
  const root = createRoot(element);
  const client = createDealClauseCommentsClient(options.request);
  const initialExtraction: EngineDocumentExtraction | undefined =
    options.initialExtraction !== undefined
      ? parseEngineDocumentExtraction(options.initialExtraction, {
          document_id: options.documentId,
          ...(options.initialExtractionId ? { extraction_id: options.initialExtractionId } : {}),
        })
      : undefined;
  let disposed = false;

  flushSync(() =>
    root.render(
      <DocumentTextViewer
        source={{
          deal_id: options.dealId.toLowerCase(),
          attachment_id: options.documentId.toLowerCase(),
          content_hash: initialExtraction?.content_hash ?? "0".repeat(64),
          filename: options.filename,
        }}
        client={{
          readDealDocumentText: () => Promise.reject(Error("Legacy text reader unavailable")),
        }}
        clauseComments={{
          client,
          initialExtraction,
          initialExtractionId: options.initialExtractionId ?? null,
          initialPage: options.initialPage ?? 1,
          hideHeader: options.hideHeader ?? false,
          onNoteFiled: options.onNoteFiled,
          onAskDoc: options.onAskDoc,
          onEmailDraftPrepared: options.onEmailDraftPrepared,
        }}
        onClose={options.onClose}
      />,
    ),
  );

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      root.unmount();
    },
  };
}

function parsePage(value: unknown): Page {
  if (
    !record(value) ||
    value.ok !== true ||
    value.schema_version !== "deal-documents.v1" ||
    !Array.isArray(value.documents) ||
    value.documents.length > PAGE_SIZE ||
    typeof value.has_more !== "boolean" ||
    (value.has_more
      ? typeof value.next_cursor !== "string" || !value.next_cursor || value.next_cursor.length > 1000
      : value.next_cursor !== null)
  )
    throw Error("Invalid document page");
  const documents = value.documents.map((row: unknown): Document => {
    if (
      !record(row) ||
      typeof row.id !== "string" ||
      !uuid.test(row.id) ||
      typeof row.display_name !== "string" ||
      !row.display_name.trim() ||
      typeof row.content_hash !== "string" ||
      !/^[0-9a-f]{64}$/.test(row.content_hash) ||
      typeof row.stored_at !== "string" ||
      !Number.isFinite(Date.parse(row.stored_at)) ||
      (row.document_type !== null && typeof row.document_type !== "string") ||
      (row.page_count !== null &&
        (!Number.isSafeInteger(row.page_count) || typeof row.page_count !== "number" || row.page_count < 1))
    )
      throw Error("Invalid document");
    return {
      id: row.id,
      display_name: row.display_name,
      document_type: row.document_type,
      page_count: row.page_count,
      content_hash: row.content_hash,
      stored_at: row.stored_at,
    };
  });
  return { documents, next: typeof value.next_cursor === "string" ? value.next_cursor : null };
}

export function mountDealDocuments(
  element: Element,
  {
    dealId,
    client,
    offers: initialOffers,
    dealName,
    propertyLabels,
    squareFeet,
    commissionRatePct,
    onSaveDealNote,
    onDraftCounterEmail,
    onOpenDocument,
  }: MountDealDocumentsOptions,
) {
  if (!uuid.test(dealId)) throw Error("Invalid deal");
  const root = createRoot(element);
  let state: State = { kind: "loading", page: { documents: [], next: null }, cursor: null },
    disposed = false,
    generation = 0;
  let offers: readonly unknown[] = initialOffers ?? [];
  let opened: Document | null = null;
  let openedButton: HTMLButtonElement | null = null;
  let search = "",
    selection: TypeSelection = { kind: "all" };
  let searchInput: HTMLInputElement | null = null;
  function clearSelection() {
    search = "";
    selection = { kind: "all" };
  }
  let controller = new AbortController();
  const cursors = new Set<string>();
  const view = element.ownerDocument.defaultView;
  function expire() {
    opened = null;
    offers = [];
    ++generation;
    controller.abort();
    clearSelection();
    cursors.clear();
    state = { kind: "expired" };
    render();
  }
  view?.addEventListener("doctorcre-session-invalidated", expire);
  function render() {
    if (disposed) return;
    const page = "page" in state ? state.page : null;
    const types = [...new Set(page?.documents.map((doc) => doc.document_type) || [])];
    const unrecordedLabel = types.reduce<string>(
      (label) => (types.includes(label) ? `${label} (unrecorded)` : label),
      "Unrecorded",
    );
    const query = search.trim().toLowerCase();
    const matches =
      page?.documents.filter(
        (doc) =>
          doc.display_name.toLowerCase().includes(query) &&
          (selection.kind === "all" || doc.document_type === selection.value),
      ) || [];
    const busy = state.kind === "loading" || state.kind === "more";
    const documentNames = new Map((page?.documents ?? []).map((doc) => [doc.id.toLowerCase(), doc.display_name]));
    const handleOpenOfferDocument = (documentId: string, version: number) => {
      if (onOpenDocument) {
        onOpenDocument(documentId, version);
        return;
      }
      const match = page?.documents.find((doc) => doc.id.toLowerCase() === documentId.toLowerCase());
      if (match) {
        opened = match;
        render();
      }
    };
    flushSync(() =>
      root.render(
        <section className="deal-documents" aria-label="Deal documents">
          <h2>Documents</h2>
          <p>Files filed for this deal. Open retained text to read extracted pages and lines.</p>
          {state.kind !== "expired" && (
            <button className="btn" type="button" disabled={busy} onClick={() => void refresh()}>
              Refresh documents
            </button>
          )}
          {page && (
            <div>
              <label>
                Search loaded documents{" "}
                <input
                  type="search"
                  ref={(input) => {
                    searchInput = input;
                  }}
                  value={search}
                  onChange={(event) => {
                    search = event.target.value;
                    render();
                  }}
                />
              </label>
              <label>
                Document type{" "}
                <select
                  value={
                    selection.kind === "all" ? "all" : selection.value === null ? "null" : `type:${selection.value}`
                  }
                  onChange={(event) => {
                    const value = event.target.value;
                    selection =
                      value === "all"
                        ? { kind: "all" }
                        : { kind: "type", value: value === "null" ? null : value.slice(5) };
                    render();
                  }}
                >
                  <option value="all">All types</option>
                  {types.map((type) => (
                    <option
                      key={type === null ? "null" : `type:${type}`}
                      value={type === null ? "null" : `type:${type}`}
                    >
                      {type === null ? unrecordedLabel : type}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="btn"
                type="button"
                onClick={() => {
                  clearSelection();
                  render();
                  searchInput?.focus();
                }}
              >
                Clear
              </button>
            </div>
          )}
          <div role="status" aria-live="polite">
            {page && (
              <p>
                {matches.length} matching of {page.documents.length} loaded documents.
              </p>
            )}
            {page && !!page.documents.length && !matches.length && (
              <p>
                No matching loaded documents. Search covers loaded documents only.
                {page.next ? " More pages may exist. Use Load more documents to search additional documents." : ""}
              </p>
            )}
            {busy && <p>Loading documents…</p>}
            {(state.kind === "loading" || state.kind === "unavailable") &&
              state.cursor === null &&
              !!page?.documents.length && <p>Last successful read. Documents may be out of date.</p>}
            {state.kind === "expired" && <p>Session expired. Sign in again to view documents.</p>}
            {state.kind === "unavailable" && (
              <p>
                Documents unavailable.{" "}
                <button
                  className="btn"
                  type="button"
                  onClick={() => {
                    if (state.kind === "unavailable") void load(state.page, state.cursor);
                  }}
                >
                  Retry documents
                </button>
              </p>
            )}
            {state.kind === "ready" && !state.page.documents.length && <p>No documents filed for this deal.</p>}
          </div>
          {page && (
            <ul className="deal-document-list">
              {matches.map((doc) => (
                <li key={doc.id} data-document-id={doc.id} data-content-hash={doc.content_hash}>
                  <h3>{doc.display_name}</h3>
                  <p>
                    {doc.document_type || "Document"} · Stored{" "}
                    <time dateTime={doc.stored_at}>{new Date(doc.stored_at).toLocaleDateString()}</time>
                    {doc.page_count === null ? "" : ` · ${doc.page_count} pages`}
                  </p>
                  <button
                    className="btn"
                    type="button"
                    onClick={(event) => {
                      openedButton = event.currentTarget;
                      opened = doc;
                      render();
                    }}
                  >
                    Open text for {doc.display_name}
                  </button>
                  <details>
                    <summary>Document identity</summary>
                    <dl>
                      <dt>Document UUID</dt>
                      <dd>{doc.id}</dd>
                      <dt>SHA-256</dt>
                      <dd>{doc.content_hash}</dd>
                    </dl>
                  </details>
                </li>
              ))}
            </ul>
          )}
          {opened && (
            <DocumentTextViewer
              key={dealId + opened.id + opened.content_hash}
              source={{
                deal_id: dealId,
                attachment_id: opened.id,
                content_hash: opened.content_hash,
                filename: opened.display_name,
              }}
              client={{
                readDealDocumentText: (args, options) =>
                  client.readDealDocumentText
                    ? client.readDealDocumentText(args, options)
                    : Promise.reject(Error("Text reader unavailable")),
              }}
              onClose={() => {
                opened = null;
                render();
                openedButton?.focus();
              }}
            />
          )}
          {state.kind === "ready" &&
            page &&
            (page.documents.length < MAX_DOCUMENTS ? (
              page.next && (
                <button className="btn" type="button" onClick={() => void load(page, page.next)}>
                  Load more documents
                </button>
              )
            ) : (
              <p>Showing the first {MAX_DOCUMENTS} documents. Refresh to start again.</p>
            ))}
          {state.kind !== "expired" && offers.length > 0 && (
            <OfferRoundsPanel
              dealId={dealId}
              offers={offers}
              documentNames={documentNames}
              {...(dealName ? { dealName } : {})}
              {...(propertyLabels ? { propertyLabels } : {})}
              {...(squareFeet !== undefined ? { squareFeet } : {})}
              {...(commissionRatePct !== undefined ? { commissionRatePct } : {})}
              {...(onSaveDealNote ? { onSaveDealNote } : {})}
              {...(onDraftCounterEmail ? { onDraftCounterEmail } : {})}
              onOpenDocument={handleOpenOfferDocument}
            />
          )}
        </section>,
      ),
    );
  }
  async function load(previous: Page, cursor: string | null) {
    if (disposed || state.kind === "expired") return;
    const ticket = ++generation;
    controller.abort();
    controller = new AbortController();
    state = cursor ? { kind: "more", page: previous, cursor } : { kind: "loading", page: previous, cursor: null };
    render();
    const scanned = cursor ? previous.documents : [];
    try {
      const value = await client.listDealDocuments(
        { deal_id: dealId, limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) },
        { signal: controller.signal },
      );
      if (disposed || ticket !== generation) return;
      const page = parsePage(value);
      const ids = new Set(scanned.map((doc) => doc.id.toLowerCase()));
      for (const doc of page.documents) {
        if (ids.has(doc.id.toLowerCase())) throw Error("Repeated document");
        ids.add(doc.id.toLowerCase());
      }
      if (page.next && (page.next === cursor || cursors.has(page.next) || !page.documents.length))
        throw Error("Repeated cursor");
      if (cursor) cursors.add(cursor);
      const documents = [...scanned, ...page.documents.slice(0, MAX_DOCUMENTS - scanned.length)];
      if (
        selection.kind === "type" &&
        !documents.some((doc) => selection.kind === "type" && doc.document_type === selection.value)
      )
        selection = { kind: "all" };
      state = { kind: "ready", page: { documents, next: page.next }, cursor: null };
    } catch (error) {
      if (disposed || ticket !== generation) return;
      if (record(error) && (error.status === 401 || error.status === 403)) {
        expire();
        return;
      }
      state = { kind: "unavailable", page: previous, cursor };
    }
    render();
  }
  function refresh() {
    if (state.kind === "more" || (state.kind === "loading" && generation > 0)) return;
    opened = null;
    cursors.clear();
    return load("page" in state ? state.page : { documents: [], next: null }, null);
  }
  void refresh();
  return {
    refresh,
    updateOffers(nextOffers: readonly unknown[]) {
      if (disposed || state.kind === "expired") return;
      offers = nextOffers;
      render();
    },
    dispose() {
      opened = null;
      offers = [];
      disposed = true;
      clearSelection();
      cursors.clear();
      state = { kind: "expired" };
      searchInput = null;
      ++generation;
      controller.abort();
      view?.removeEventListener("doctorcre-session-invalidated", expire);
      root.unmount();
    },
  };
}
