import type { RelationshipKey } from "./relationship-shapes.ts";

type DirectoryRecord = Readonly<{ id: string; revision: string; label: string }>;
type Binding = { record: DirectoryRecord; control: HTMLInputElement };
type Ruling = "parked" | "avoid";
type Relationship =
  | { relationship: Ruling; reason: string }
  | {
      relationship: Exclude<RelationshipKey, Ruling>;
      reason: null;
    };
type DirectoryAction = Readonly<{ kind: "claim" } | ({ kind: "set-relationship" } & Relationship)>;
type Save = Readonly<{ kind: "save"; id: string; revision: string; key: string; action: DirectoryAction }>;
type Undo = Readonly<{ kind: "undo"; id: string; revision: string; key: string; saveKey: string }>;
type Intent = Save | Undo;
type Outcome =
  | { status: "saved"; id: string; revision: string; undoable: boolean }
  | { status: "refused" | "changed"; message: string }
  | { status: "unconfirmed" };
type Attempt<I extends Intent = Intent> = {
  intent: I;
  outcome: Outcome | { status: "saving" };
};
type Result = {
  record: DirectoryRecord;
  element: HTMLLIElement;
  save: Attempt<Save>;
  undo?: Attempt<Undo>;
};
type Host = {
  send(intent: Intent): Promise<Outcome>;
  newKey?(): string;
  refresh?(id: string): void;
  onSelection?(count: number, ready: boolean, hasResults: boolean): void;
  onSaved?(): void;
};

const busy = (attempt: Attempt | undefined) =>
  attempt?.outcome.status === "saving" || attempt?.outcome.status === "unconfirmed";
const statusText = {
  saving: "Saving…",
  saved: "Saved",
  refused: "Refused",
  changed: "Changed",
  unconfirmed: "Unconfirmed",
};

export function mountDirectorySelection(host: HTMLElement, options: Host) {
  const document = host.ownerDocument;
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const makeButton = (text: string, action: () => void) => {
    const element = make("button", text);
    element.type = "button";
    element.addEventListener("click", action);
    return element;
  };
  const selected = new Map<string, DirectoryRecord>();
  const results = new Map<string, Result>();
  const count = make("p", "0 selected");
  count.setAttribute("role", "status");
  const list = make("ul");
  list.className = "directory-selection-results";
  list.tabIndex = 0;
  list.setAttribute("aria-label", "Selection results");
  list.setAttribute("aria-live", "polite");
  list.hidden = true;
  host.replaceChildren(count, list);

  let visible = new Map<string, Binding>();
  const Controller = document.defaultView?.AbortController ?? AbortController;
  let bindings = new Controller();
  let reviewDialog: HTMLDialogElement | undefined;
  let disposed = false;

  const newKey = () => options.newKey?.() ?? crypto.randomUUID();
  const locked = (id: string) => {
    const result = results.get(id);
    return busy(result?.save) || busy(result?.undo);
  };
  const updateSelection = () => {
    count.textContent = `${selected.size} selected`;
    options.onSelection?.(
      selected.size,
      Array.from(selected.keys()).some((id) => !locked(id)),
      results.size > 0,
    );
    for (const [id, { control }] of visible) {
      control.checked = selected.has(id);
      control.disabled = locked(id);
    }
  };

  const appendRefresh = (row: Result) => {
    const refresh = options.refresh;
    if (refresh)
      row.element.append(
        " ",
        makeButton("Refresh", () => refresh(row.record.id)),
      );
  };

  function renderResult(row: Result) {
    const label = make("strong", row.record.label);
    const { outcome: saved } = row.save;
    row.element.replaceChildren(label, " ", make("span", statusText[saved.status]));
    if ("message" in saved) row.element.append(" · ", saved.message);
    if (saved.status === "unconfirmed") {
      row.element.append(
        " ",
        makeButton("Check outcome", () => sendAndRefresh(row, row.save)),
      );
    }
    if (saved.status === "changed") appendRefresh(row);
    if (saved.status !== "saved") return;

    if (row.undo) {
      const { outcome } = row.undo;
      row.element.append(
        " · ",
        make("span", outcome.status === "saved" ? "Undone" : `Undo ${statusText[outcome.status].toLowerCase()}`),
      );
      if ("message" in outcome) row.element.append(" · ", outcome.message);
      if (outcome.status === "changed") appendRefresh(row);
      if (outcome.status === "unconfirmed") {
        const undo = row.undo;
        row.element.append(
          " ",
          makeButton("Check Undo outcome", () => sendAndRefresh(row, undo)),
        );
      }
    } else if (saved.undoable) {
      row.element.append(
        " ",
        makeButton("Undo", () => {
          if (row.undo || results.get(row.record.id) !== row) return;
          const undo: Attempt<Undo> = {
            intent: Object.freeze({
              kind: "undo",
              id: row.record.id,
              revision: saved.revision,
              key: newKey(),
              saveKey: row.save.intent.key,
            }),
            outcome: { status: "saving" },
          };
          row.undo = undo;
          sendAndRefresh(row, undo);
        }),
      );
    }
  }

  async function attempt(row: Result, operation: Attempt) {
    if (disposed) return;
    operation.outcome = { status: "saving" };
    if (row.element.contains(document.activeElement)) row.element.focus();
    renderResult(row);
    updateSelection();
    try {
      const answer = await options.send(operation.intent);
      operation.outcome =
        answer.status === "saved" && answer.id !== operation.intent.id ? { status: "unconfirmed" } : answer;
    } catch {
      operation.outcome = { status: "unconfirmed" };
    }
    if (disposed) return;
    if (operation.intent.kind === "save" && operation.outcome.status === "saved") selected.delete(row.record.id);
    updateSelection();
    renderResult(row);
    return operation.outcome.status === "saved";
  }

  function sendAndRefresh(row: Result, operation: Attempt) {
    void attempt(row, operation).then((saved) => {
      if (!disposed && saved) options.onSaved?.();
    });
  }

  async function confirm(selectedRows: readonly DirectoryRecord[], action: DirectoryAction) {
    const saves = [];
    for (const record of selectedRows) {
      if (!selected.has(record.id) || locked(record.id)) continue;
      const row: Result = {
        record,
        element: make("li"),
        save: {
          intent: Object.freeze({ kind: "save", id: record.id, revision: record.revision, key: newKey(), action }),
          outcome: { status: "saving" },
        },
      };
      row.element.tabIndex = -1;
      const previous = results.get(record.id);
      if (previous) previous.element.replaceWith(row.element);
      else list.append(row.element);
      results.set(record.id, row);
      list.hidden = false;
      saves.push(attempt(row, row.save));
    }
    const saved = await Promise.all(saves);
    if (!disposed && saved.some(Boolean)) options.onSaved?.();
  }

  return {
    bind(rows: readonly Binding[], ineligible: readonly string[] = []) {
      if (disposed) return;
      for (const id of ineligible) {
        if (busy(results.get(id)?.save)) continue;
        if (selected.delete(id) && reviewDialog?.open) reviewDialog.close();
      }
      bindings.abort();
      bindings = new Controller();
      visible = new Map(rows.map((binding) => [binding.record.id, binding]));
      for (const { record, control } of visible.values()) {
        control.addEventListener(
          "change",
          () => {
            if (control.checked) selected.set(record.id, { ...record });
            else if (!locked(record.id)) selected.delete(record.id);
            updateSelection();
          },
          { signal: bindings.signal },
        );
      }
      updateSelection();
    },
    review(action: DirectoryAction, opener: HTMLElement) {
      if (disposed || reviewDialog || !selected.size) return;
      const queued = Array.from(selected.values()).filter(({ id }) => !locked(id));
      if (!queued.length) return;
      const rows = queued.map((record) => ({ ...(visible.get(record.id)?.record ?? record) }));
      const pinned = Object.freeze({ ...action });
      const verb = pinned.kind === "claim" ? "Claim" : "Set relationship";
      const name = `Review ${verb}`;
      const dialog = make("dialog");
      dialog.className = "directory-selection-review";
      dialog.setAttribute("aria-label", name);
      const rowList = make("ul");
      const selectionCount = make("p");
      const hiddenCount = make("p");
      const cancel = makeButton("Cancel", () => dialog.close());
      const save = makeButton(verb, () => dialog.close("confirm"));
      function updateReview() {
        const remaining = rows.filter(({ id }) => selected.has(id));
        const hidden = remaining.filter(({ id }) => !visible.has(id)).length;
        selectionCount.textContent = `${remaining.length} selected`;
        hiddenCount.hidden = !hidden;
        hiddenCount.textContent =
          hidden === 1 ? "1 selected record is hidden" : `${hidden} selected records are hidden`;
        save.disabled = !remaining.length;
      }
      for (const { label, id, revision } of rows) {
        const row = make("li", label);
        const details = make("details");
        details.append(make("summary", "Record ID and version"), make("small", `${id} · Version ${revision}`));
        const remove = makeButton("Remove", () => {
          const next = row.nextElementSibling ?? row.previousElementSibling;
          selected.delete(id);
          row.remove();
          updateSelection();
          updateReview();
          (next?.querySelector("button") ?? cancel).focus();
        });
        remove.setAttribute("aria-label", `Remove ${label}`);
        row.append(" ", remove, details);
        row.dataset.recordId = id;
        row.dataset.revision = revision;
        rowList.append(row);
      }
      updateReview();
      dialog.append(make("h2", name), selectionCount);
      if (pinned.kind === "set-relationship") {
        const word = pinned.relationship.replaceAll("_", " ");
        dialog.append(make("p", word.charAt(0).toUpperCase() + word.slice(1)));
        if (pinned.reason) dialog.append(make("p", pinned.reason));
      }
      dialog.append(hiddenCount, rowList, cancel, save);
      dialog.addEventListener(
        "close",
        () => {
          dialog.remove();
          reviewDialog = undefined;
          if (disposed) return;
          opener.focus();
          if (dialog.returnValue === "confirm") void confirm(rows, pinned);
        },
        { once: true },
      );
      reviewDialog = dialog;
      host.append(dialog);
      dialog.showModal();
      cancel.focus();
    },
    dispose() {
      disposed = true;
      bindings.abort();
      reviewDialog?.close();
      host.replaceChildren();
    },
  };
}

type EngineHost = {
  request(path: string, init: RequestInit): Promise<Response>;
  refresh(): void;
} & ({ dataset: "leads" } | { dataset: "vendors"; relationships: Record<RelationshipKey, string> });

function outcomeFrom(value: unknown): Outcome {
  if (value && typeof value === "object" && "status" in value) {
    if (
      value.status === "saved" &&
      "id" in value &&
      typeof value.id === "string" &&
      "revision" in value &&
      typeof value.revision === "string" &&
      value.revision.length > 0 &&
      "undoable" in value &&
      typeof value.undoable === "boolean"
    )
      return { status: value.status, id: value.id, revision: value.revision, undoable: value.undoable };
    if (
      (value.status === "refused" || value.status === "changed") &&
      "message" in value &&
      typeof value.message === "string"
    )
      return { status: value.status, message: value.message };
  }
  return { status: "unconfirmed" };
}

function isRelationship(value: string, words: Record<RelationshipKey, string>): value is RelationshipKey {
  return Object.hasOwn(words, value);
}

export function mountEngineDirectorySelection(host: HTMLElement, options: EngineHost) {
  const document = host.ownerDocument;
  const panel = document.createElement("div");
  const form = document.createElement("form");
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.textContent = options.dataset === "leads" ? "Claim selected leads" : "Set relationship for selected vendors";
  const picker = document.createElement("select");
  const reason = document.createElement("textarea");
  if (options.dataset === "vendors") {
    picker.setAttribute("aria-label", "Relationship for selected vendors");
    picker.add(new Option("Choose relationship", ""));
    picker.required = true;
    for (const [key, label] of Object.entries(options.relationships)) picker.add(new Option(label, key));
    reason.setAttribute("aria-label", "Reason for selected vendors");
    reason.placeholder = "Reason";
    reason.maxLength = 500;
    reason.rows = 2;
    reason.hidden = true;
    picker.addEventListener("change", () => {
      reason.required = picker.value === "parked" || picker.value === "avoid";
      reason.hidden = !reason.required;
      reason.value = "";
      reason.setCustomValidity("");
    });
    form.append(picker, reason);
  }
  form.append(submit);
  host.className = "directory-selection";
  host.hidden = true;
  const vendorDialog = options.dataset === "vendors" ? document.createElement("dialog") : null;
  let leadsTray: HTMLDetailsElement | undefined;
  if (vendorDialog) {
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.textContent = "Group selection";
    toggle.setAttribute("aria-haspopup", "dialog");
    toggle.addEventListener("click", () => {
      toggle.focus({ preventScroll: true });
      vendorDialog.showModal();
    });
    vendorDialog.className = "directory-selection-dialog";
    vendorDialog.setAttribute("aria-label", "Group selection");
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "Close";
    close.autofocus = true;
    close.addEventListener("click", () => vendorDialog.close());
    vendorDialog.append(close, form, panel);
    host.replaceChildren(toggle);
    // Removing the last selection can hide the opener while Review is open.
    document.body.append(vendorDialog);
  } else {
    const tray = document.createElement("details");
    const toggle = document.createElement("summary");
    toggle.textContent = "Group selection";
    tray.append(toggle, form, panel);
    host.replaceChildren(tray);
    tray.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !tray.open || tray.querySelector("dialog[open]")) return;
      event.preventDefault();
      event.stopPropagation();
      tray.open = false;
      toggle.focus({ preventScroll: true });
    });
    leadsTray = tray;
  }
  let previousCount = 0;
  const selection = mountDirectorySelection(panel, {
    async send(intent) {
      const response = await options.request(`/api/engine/${options.dataset}/selection`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(intent),
        signal: AbortSignal.timeout(10_000),
      });
      const body: unknown = await response.json();
      if (response.status === 200) return outcomeFrom(body);
      if (
        response.status === 409 &&
        body &&
        typeof body === "object" &&
        "error" in body &&
        body.error === "key_reuse"
      ) {
        return { status: "refused", message: "This request key was already used. Refresh and review." };
      }
      return { status: "unconfirmed" };
    },
    refresh: options.refresh,
    onSaved: options.refresh,
    onSelection(count, ready, hasResults) {
      host.hidden = count === 0 && !hasResults;
      if (leadsTray && count > previousCount) leadsTray.open = true;
      previousCount = count;
      form.hidden = count === 0;
      submit.disabled = !ready;
    },
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (options.dataset === "leads") {
      selection.review({ kind: "claim" }, submit);
      return;
    }
    const relationship = picker.value;
    if (!isRelationship(relationship, options.relationships)) return;
    if (relationship === "parked" || relationship === "avoid") {
      reason.setCustomValidity(reason.value.trim() ? "" : "Enter a reason.");
      if (!reason.reportValidity()) return;
      selection.review({ kind: "set-relationship", relationship, reason: reason.value.trim() }, submit);
    } else {
      selection.review({ kind: "set-relationship", relationship, reason: null }, submit);
    }
  });
  reason.addEventListener("input", () => reason.setCustomValidity(""));
  return {
    bind: selection.bind,
    dispose() {
      selection.dispose();
      vendorDialog?.close();
      vendorDialog?.remove();
      host.replaceChildren();
      host.hidden = true;
    },
  };
}
