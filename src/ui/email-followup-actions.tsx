import { centralInstant, tomorrowCentral } from "./central-time";

export { centralInstant, tomorrowCentral } from "./central-time";

import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { requireEmailActionReceipt } from "../../js/email-action-receipt.mjs";
import { DealPicker } from "./deal-picker";

type Row = {
  id: string;
  version: number;
  kind: string;
  deal: string | null;
  source: { activity_id: string; evidence_quote: string };
  suggested_deals?: { deal: string; name: string; reasons: string[] }[];
};
type Request = {
  proposal_id: string;
  base_version: number;
  idempotency_key: string;
  note: string;
  deal?: string;
  proposal_digest?: string;
  correction_reason?: string;
  disposition?: string;
  deferred_until?: string;
};
type Client = {
  getPendingEmailAction?(proposalId: string): { method: Method; request: Request } | null;
  getBoard(): Promise<{ deals: { id: string; name: string }[] }>;
  previewEmailFiling(args: { proposal_id: string; deal: string; correction_reason?: string }): Promise<unknown>;
  confirmEmailFiling(args: Request, context?: { activityId: string }): Promise<unknown>;
  snoozeEmailProposal(args: Request): Promise<unknown>;
  handleEmailProposal(args: Request): Promise<unknown>;
  createDeal(args: { name: string; client: string; idempotency_key: string }): Promise<{ deal_id: string }>;
};
type Method = "confirmEmailFiling" | "snoozeEmailProposal" | "handleEmailProposal";
type Draft = {
  baseVersion: number;
  action: "file" | "handled" | "new" | "defer";
  deal: string;
  dealName: string;
  note: string;
  reason: string;
  when: string;
  name: string;
  client: string;
};
type TextDraft = { read(): string; write(text: string, options?: { evictOnFailure: boolean }): void };
type State =
  | { kind: "idle" }
  | { kind: "editing"; draft: Draft }
  | { kind: "preview"; draft: Draft; request: Request }
  | { kind: "busy" }
  | { kind: "unknown"; method: Method; request: Request; createdDraft?: Draft; savedDraft?: Draft }
  | { kind: "creation-unknown"; draft: Draft; request: { name: string; client: string; idempotency_key: string } }
  | { kind: "created"; draft: Draft; message: string }
  | { kind: "done"; message: string }
  | { kind: "refused"; message: string };
export type ActionModel = { state: State };
export const actionModel = (): ActionModel => ({ state: { kind: "idle" } });
const zone = "America/Chicago";
function isRequest(value: unknown): value is Request {
  if (!value || typeof value !== "object") return false;
  const request = record(value);
  return (
    typeof request.proposal_id === "string" &&
    Number.isInteger(request.base_version) &&
    typeof request.idempotency_key === "string" &&
    typeof request.note === "string" &&
    ["deal", "proposal_digest", "correction_reason", "disposition", "deferred_until"].every(
      (key) => request[key] === undefined || typeof request[key] === "string",
    )
  );
}
const returnTime = (value: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: zone, dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object") throw Error("Unconfirmed response");
  return Object.fromEntries(Object.entries(value));
}
export function mountEmailActions(
  host: HTMLElement,
  row: Row,
  client: Client,
  model: ActionModel,
  changed: (message?: string) => void,
  denied: () => void,
  now = () => new Date(),
) {
  const retained = client.getPendingEmailAction?.(row.id);
  if (retained) model.state = { kind: "unknown", ...retained };
  const view = host.ownerDocument.defaultView;
  if (!view) throw Error("Email actions require a mounted document");
  const root = createRoot(host);
  let disposed = false,
    retired = false,
    enabled = true;
  const current = () => !disposed && !retired;
  let noteDraft: TextDraft | undefined;
  let draftReady = false;
  void import(new URL("./private-session.js", import.meta.url).href).then(({ privateSession }) => {
    if (!current()) return;
    noteDraft = privateSession()?.textDraft("home-filing-note", row.id);
    draftReady = true;
    if (model.state.kind !== "editing" || !noteDraft) {
      render();
      return;
    }
    if (model.state.draft.note) noteDraft.write(model.state.draft.note, { evictOnFailure: true });
    else {
      model.state.draft.note = noteDraft.read();
      render();
    }
  });
  const clearNoteDraft = () => noteDraft?.write("", { evictOnFailure: true });
  const button = (action: string, label: string) => (
    <button type="button" className="btn home-outline" data-followup={action} disabled={!draftReady}>
      {label}
    </button>
  );
  const locked = () => !["idle", "refused"].includes(model.state.kind);
  const pending = () => ["busy", "unknown", "creation-unknown", "created"].includes(model.state.kind);
  const parentButtons = new Map<HTMLButtonElement, boolean>();
  function syncControls() {
    for (const [button, disabled] of parentButtons) {
      if (!locked()) button.disabled = disabled;
      if (!locked() || !button.isConnected) parentButtons.delete(button);
    }
    if (locked())
      host
        .closest("article")
        ?.querySelectorAll<HTMLButtonElement>("[data-email-action]")
        .forEach((button) => {
          if (!parentButtons.has(button)) parentButtons.set(button, button.disabled);
          button.disabled = true;
        });
  }
  // An access denial still applies after the picker closes.
  const readBoard = () =>
    client.getBoard().catch((error: unknown) => {
      if (current()) retireIfDenied(error);
      throw error;
    });
  function render() {
    if (!current()) return;
    const state = model.state;
    let content: ReactNode;
    if (state.kind === "idle")
      content = (
        <>
          {["file_to_deal", "possible_new_deal"].includes(row.kind) && (
            <>
              {button("file", "File to existing deal")}
              {button("new", "New deal")}
            </>
          )}
          {["file_to_deal", "possible_new_deal", "next_step", "reply_draft"].includes(row.kind) &&
            button("handled", "Already handled")}
          {button("defer", "Not now")}
        </>
      );
    else if (state.kind === "editing") {
      const draft = state.draft,
        matching = ["file_to_deal", "possible_new_deal"].includes(row.kind);
      const field = (key: string, label: string, value: string, type = "text") => (
        <label>
          {label}
          <input data-field={key} type={type} maxLength={key === "reason" ? 500 : undefined} defaultValue={value} />
        </label>
      );
      content = (
        <form className="email-action-form">
          <h3>
            {
              { file: "File to existing deal", new: "New deal", handled: "Already handled", defer: "Not now" }[
                draft.action
              ]
            }
          </h3>
          {draft.action === "defer" ? (
            <>
              {field("when", "Return time", draft.when, "datetime-local")}
              <p data-return-time="" />
            </>
          ) : draft.action === "new" ? (
            <>
              {field("name", "Deal name", draft.name)}
              {field("client", "Existing client reference or exact name", draft.client)}
            </>
          ) : matching ? (
            <>
              <DealPicker
                readBoard={readBoard}
                suggested={row.suggested_deals?.map(({ deal, name }) => ({ id: deal, name })) ?? []}
                initialDeal={draft.deal}
                onSelect={(deal) => {
                  draft.deal = deal?.id ?? "";
                  draft.dealName = deal?.name ?? "";
                }}
              />
              {row.suggested_deals?.length ? (
                row.suggested_deals.map((item) => (
                  <p key={item.deal}>
                    <a href={`/deals?deal=${encodeURIComponent(item.deal)}`}>{item.name}</a> · {item.reasons.join("; ")}
                  </p>
                ))
              ) : (
                <p>No suggested deals. Search all accessible deals.</p>
              )}
            </>
          ) : (
            <p>Mark this follow-up handled. Nothing will be sent.</p>
          )}
          {matching &&
            draft.action !== "defer" &&
            field("reason", "Reason for changing the client or filed deal, if needed", draft.reason)}
          <label>
            Optional note
            <textarea data-field="note" maxLength={2000} defaultValue={draft.note} />
          </label>
          <button className="btn home-outline" type="submit">
            {draft.action === "defer"
              ? "Defer follow-up"
              : draft.action === "new"
                ? "Create deal and review filing"
                : matching
                  ? "Review selected deal"
                  : "Confirm handled"}
          </button>
          {button("cancel", "Cancel")}
          <p role="status" data-action-message="" />
        </form>
      );
    } else if (state.kind === "preview")
      content = (
        <>
          <p>
            Selected deal:{" "}
            <a href={`/deals?deal=${encodeURIComponent(state.request.deal || "")}`}>
              {state.draft.dealName || state.request.deal}
            </a>
          </p>
          <p>{state.draft.note}</p>
          <p>Confirm {state.draft.action === "handled" ? "handled and file" : "filing"} to this selected deal.</p>
          {button("confirm", "Confirm filing")}
          {button("cancel", "Cancel")}
        </>
      );
    else if (state.kind === "created")
      content = (
        <div className="email-action-form">
          <p role="status">{state.message}</p>
          <a href={`/deals?deal=${encodeURIComponent(state.draft.deal)}`}>Open created deal</a>
          <label>
            Reason for changing the client or filed deal, if needed
            <input data-field="reason" maxLength={500} defaultValue={state.draft.reason} />
          </label>
          {button("preview-created", "Review created deal")}
        </div>
      );
    else if (state.kind === "busy") content = <p role="status">Saving…</p>;
    else if (state.kind === "unknown" || state.kind === "creation-unknown")
      content = (
        <>
          <p role="status">Outcome unknown. Check outcome to recover the original request.</p>
          {state.kind === "unknown" && (
            <>
              <p>Original note: {state.request.note || "No note"}</p>
              {state.request.deal && (
                <p>
                  Original filing deal:{" "}
                  <a href={`/deals?deal=${encodeURIComponent(state.request.deal)}`}>{state.request.deal}</a>
                </p>
              )}
              {state.request.deferred_until && <p>Original return time: {returnTime(state.request.deferred_until)}</p>}
              {state.savedDraft && (
                <p>
                  Current draft note: {state.savedDraft.note || "No note"}. Check the original outcome before
                  continuing.
                </p>
              )}
            </>
          )}
          {button("replay", "Check outcome")}
        </>
      );
    else
      content = (
        <>
          <p role="status">{state.message}</p>
          {state.kind === "refused" && button("refresh", "Refresh and review")}
        </>
      );
    flushSync(() => root.render(content));
    if (state.kind === "editing") updateTime(state.draft);
    syncControls();
  }
  function message(text: string) {
    const node = host.querySelector("[data-action-message]");
    if (node) node.textContent = text;
  }
  function updateTime(draft: Draft) {
    const node = host.querySelector("[data-return-time]");
    if (node) {
      try {
        node.textContent = `Returns ${returnTime(centralInstant(draft.when))}`;
      } catch (error) {
        node.textContent = error instanceof Error ? error.message : "Choose a valid return time.";
      }
    }
  }
  function retireIfDenied(error: unknown) {
    const value = error && typeof error === "object" ? record(error) : {};
    if (![401, 403].includes(Number(value.status)) && value.code !== "session_changed") return false;
    retired = true;
    enabled = false;
    model.state = { kind: "refused", message: "Sign in to review email follow-ups." };
    host.inert = true;
    flushSync(() => root.render(null));
    denied();
    return true;
  }
  async function failure(error: unknown, fallback: State, createdDraft?: Draft) {
    if (!current()) return;
    const value = error && typeof error === "object" ? record(error) : {};
    if (retireIfDenied(error)) return;
    const payload = value.payload && typeof value.payload === "object" ? record(value.payload) : {};
    if (fallback.kind === "unknown" && isRequest(value.pendingRequest) && value.pendingRequest.proposal_id === row.id) {
      model.state = {
        ...fallback,
        method:
          value.pendingMethod === "confirmEmailFiling" ||
          value.pendingMethod === "snoozeEmailProposal" ||
          value.pendingMethod === "handleEmailProposal"
            ? value.pendingMethod
            : fallback.method,
        request: value.pendingRequest,
      };
      render();
      return;
    }
    model.state =
      typeof payload.error === "string" &&
      !value.pendingRequest &&
      (fallback.kind !== "creation-unknown" || value.creationRefused === true)
        ? createdDraft
          ? {
              kind: "created",
              draft: createdDraft,
              message: `Deal created. Filing refused (${payload.error}). Review the created deal before continuing.`,
            }
          : { kind: "refused", message: `Action refused (${payload.error}). Refresh and review before trying again.` }
        : fallback;
    render();
  }
  async function write(method: Method, request: Request, createdDraft?: Draft, savedDraft?: Draft) {
    if (!current()) return;
    model.state = { kind: "busy" };
    render();
    try {
      const result =
        method === "confirmEmailFiling"
          ? await client.confirmEmailFiling(request, { activityId: row.source.activity_id })
          : await client[method](request);
      const receipt = requireEmailActionReceipt(
        method,
        request,
        result,
        method === "confirmEmailFiling" && !client.getPendingEmailAction ? row.source.activity_id : undefined,
      );
      if (!current()) return;
      clearNoteDraft();
      if (receipt.kind === "deferred") {
        model.state = { kind: "done", message: `Returns ${returnTime(receipt.until)}.` };
      } else {
        model.state = {
          kind: "done",
          message: request.disposition === "filed" ? "Filed to the selected deal." : "Marked handled.",
        };
      }
      render();
      changed(model.state.message);
    } catch (error) {
      await failure(
        error,
        {
          kind: "unknown",
          method,
          request,
          ...(createdDraft ? { createdDraft } : {}),
          ...(savedDraft ? { savedDraft } : {}),
        },
        createdDraft,
      );
    }
  }
  async function preview(draft: Draft) {
    if (!current()) return;
    const request = {
      proposal_id: row.id,
      base_version: draft.baseVersion,
      deal: draft.deal,
      note: draft.note,
      disposition: draft.action === "handled" ? "handled" : "filed",
      ...(draft.reason.trim() ? { correction_reason: draft.reason.trim() } : {}),
      idempotency_key: crypto.randomUUID(),
    };
    model.state = { kind: "busy" };
    render();
    try {
      const shown = record(
        await client.previewEmailFiling({
          proposal_id: row.id,
          deal: draft.deal,
          ...(draft.reason.trim() ? { correction_reason: draft.reason.trim() } : {}),
        }),
      );
      if (!current()) return;
      if (
        shown.contract !== "email-followups.v2" ||
        shown.proposal_id !== row.id ||
        shown.deal !== draft.deal ||
        shown.base_version !== draft.baseVersion ||
        shown.activity_id !== row.source.activity_id ||
        shown.evidence_quote !== row.source.evidence_quote ||
        shown.requires_confirmation !== true ||
        typeof shown.proposal_digest !== "string" ||
        !/^sha256:[a-f0-9]{64}$/.test(shown.proposal_digest)
      )
        throw Error("Invalid exact-target preview");
      model.state = { kind: "preview", draft, request: { ...request, proposal_digest: shown.proposal_digest } };
      render();
    } catch (error) {
      if (!current() || retireIfDenied(error)) return;
      if (draft.action === "new" && current()) {
        model.state = {
          kind: "created",
          draft,
          message: "Deal created. Filing was not confirmed. Review the created deal before continuing.",
        };
        render();
      } else
        await failure(error, {
          kind: "refused",
          message: "Could not preview the selected deal. Refresh and review again.",
        });
    }
  }
  async function create(draft: Draft, request: { name: string; client: string; idempotency_key: string }) {
    if (!current()) return;
    model.state = { kind: "busy" };
    render();
    try {
      const result = await client.createDeal(request);
      if (!current()) return;
      if (!result.deal_id) throw Error("Unconfirmed deal creation");
      await preview({ ...draft, deal: result.deal_id, dealName: draft.name });
    } catch (error) {
      await failure(error, { kind: "creation-unknown", draft, request });
    }
  }
  const click = (event: Event) => {
    if (!(event.target instanceof view.Element)) return;
    const action = event.target.closest<HTMLElement>("[data-followup]")?.dataset.followup;
    if (!current() || !enabled) return;
    const state = model.state;
    if (action === "refresh") {
      model.state = { kind: "idle" };
      changed();
      render();
    }
    if (action === "cancel") {
      clearNoteDraft();
      model.state =
        state.kind === "preview" && state.draft.action === "new"
          ? {
              kind: "created",
              draft: state.draft,
              message: "Deal created. Filing cancelled. Review the created deal before continuing.",
            }
          : { kind: "idle" };
      render();
    }
    if (action === "preview-created" && state.kind === "created")
      void preview({ ...state.draft, baseVersion: row.version });
    if (action === "confirm" && state.kind === "preview")
      void write(
        "confirmEmailFiling",
        state.request,
        state.draft.action === "new" ? state.draft : undefined,
        state.draft,
      );
    if (action === "replay" && state.kind === "unknown")
      void write(state.method, state.request, state.createdDraft, state.savedDraft);
    if (action === "replay" && state.kind === "creation-unknown") void create(state.draft, state.request);
    if (state.kind === "idle" && ["file", "new", "handled", "defer"].includes(action || "")) {
      if (action !== "file" && action !== "new" && action !== "handled" && action !== "defer") return;
      model.state = {
        kind: "editing",
        draft: {
          baseVersion: row.version,
          action,
          deal: row.deal || "",
          dealName: "",
          note: noteDraft?.read() ?? "",
          reason: "",
          when: tomorrowCentral(now()),
          name: "",
          client: "",
        },
      };
      render();
      host.querySelector<HTMLElement>("input,textarea")?.focus();
    }
  };
  const input = (event: Event) => {
    if (!current()) return;
    const target = event.target;
    if (!(target instanceof view.HTMLElement) || (model.state.kind !== "editing" && model.state.kind !== "created"))
      return;
    if (
      !(
        target instanceof view.HTMLInputElement ||
        target instanceof view.HTMLTextAreaElement ||
        target instanceof view.HTMLSelectElement
      )
    )
      return;
    const key = target.dataset.field,
      draft = model.state.draft;
    if (key === "note" || key === "reason" || key === "when" || key === "name" || key === "client")
      draft[key] = target.value;
    if (key === "note") noteDraft?.write(target.value, { evictOnFailure: true });
    updateTime(draft);
  };
  const submit = (event: Event) => {
    event.preventDefault();
    if (!current() || !enabled || model.state.kind !== "editing") return;
    const draft = model.state.draft;
    const request = {
      proposal_id: row.id,
      base_version: draft.baseVersion,
      note: draft.note,
      idempotency_key: crypto.randomUUID(),
    };
    if (draft.action === "defer") {
      try {
        const until = centralInstant(draft.when);
        if (Date.parse(until) <= now().getTime()) throw Error("Choose a future return time.");
        void write("snoozeEmailProposal", { ...request, deferred_until: until }, undefined, draft);
      } catch (error) {
        message(error instanceof Error ? error.message : "Choose a valid return time.");
      }
    } else if (draft.action === "new") {
      if (!draft.name.trim() || !draft.client.trim()) {
        message("Enter a deal name and existing client.");
        return;
      }
      void create(draft, {
        name: draft.name.trim(),
        client: draft.client.trim(),
        idempotency_key: crypto.randomUUID(),
      });
    } else if (["file_to_deal", "possible_new_deal"].includes(row.kind)) {
      if (!draft.deal) {
        message("Choose the deal before continuing.");
        return;
      }
      const chosen = host.querySelector("select")?.selectedOptions[0];
      if (chosen?.value === draft.deal) draft.dealName = chosen.text;
      void preview(draft);
    } else void write("handleEmailProposal", request, undefined, draft);
  };
  host.addEventListener("click", click);
  host.addEventListener("input", input);
  host.addEventListener("change", input);
  host.addEventListener("submit", submit);
  render();
  return {
    locked,
    pending,
    done: () => model.state.kind === "done",
    update(next: Row, ready: boolean) {
      if (!current()) return;
      row = next;
      enabled = ready;
      host.inert = !ready;
      syncControls();
    },
    dispose() {
      disposed = true;
      flushSync(() => root.unmount());
      host.removeEventListener("click", click);
      host.removeEventListener("input", input);
      host.removeEventListener("change", input);
      host.removeEventListener("submit", submit);
    },
  };
}
export { createReplyDeviceDrafts } from "./reply-device-drafts";
