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
  list.setAttribute("aria-label", "Selection results");
  list.hidden = true;
  host.replaceChildren(count, list);

  let visible = new Map<string, Binding>();
  let bindings = new AbortController();
  let reviewDialog: HTMLDialogElement | undefined;
  let disposed = false;

  const newKey = () => options.newKey?.() ?? crypto.randomUUID();
  const locked = (id: string) => {
    const result = results.get(id);
    return busy(result?.save) || busy(result?.undo);
  };
  const updateSelection = () => {
    count.textContent = `${selected.size} selected`;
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
        makeButton("Check outcome", () => void attempt(row, row.save)),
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
          makeButton("Check Undo outcome", () => void attempt(row, undo)),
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
          void attempt(row, undo);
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
  }

  function confirm(selectedRows: readonly DirectoryRecord[], action: DirectoryAction) {
    for (const record of selectedRows) {
      if (locked(record.id)) continue;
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
      void attempt(row, row.save);
    }
  }

  return {
    bind(rows: readonly Binding[]) {
      if (disposed) return;
      bindings.abort();
      bindings = new AbortController();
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
      const hidden = rows.filter(({ id }) => !visible.has(id)).length;
      const verb = pinned.kind === "claim" ? "Claim" : "Set relationship";
      const name = `Review ${verb}`;
      const dialog = make("dialog");
      dialog.className = "directory-selection-review";
      dialog.setAttribute("aria-label", name);
      const rowList = make("ul");
      for (const { label, id, revision } of rows) {
        const row = make("li", label);
        row.dataset.recordId = id;
        row.dataset.revision = revision;
        rowList.append(row);
      }
      const details = make("p", `${rows.length} selected`);
      dialog.append(make("h2", name), details);
      if (pinned.kind === "set-relationship") {
        const word = pinned.relationship.replaceAll("_", " ");
        dialog.append(make("p", word.charAt(0).toUpperCase() + word.slice(1)));
        if (pinned.reason) dialog.append(make("p", pinned.reason));
      }
      if (hidden)
        dialog.append(
          make("p", hidden === 1 ? "1 selected record is hidden" : `${hidden} selected records are hidden`),
        );
      const cancel = makeButton("Cancel", () => dialog.close());
      const save = makeButton(verb, () => dialog.close("confirm"));
      dialog.append(rowList, cancel, save);
      dialog.addEventListener(
        "close",
        () => {
          dialog.remove();
          reviewDialog = undefined;
          if (disposed) return;
          opener.focus();
          if (dialog.returnValue === "confirm") confirm(rows, pinned);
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
