import { blocksShortcut } from "./keyboard-input.ts";

type CreateKind = "prospect" | "deal";
type RecordKind = "step" | "note" | "critical-date";
type AddKind = CreateKind | RecordKind;
type Target = { kind: "deal" | "lead" | "vendor"; id: string; label: string; criticalDates?: boolean };
type AddRequest = { kind: CreateKind } | { kind: RecordKind; target: Target };
type Host = {
  disabledReason(kind: AddKind): string | null;
  activeRecord(): Target | null;
  canTarget(kind: RecordKind, target: Target): boolean;
  targets(kind: RecordKind): readonly Target[] | Promise<readonly Target[]>;
  openForm(request: AddRequest): boolean;
};

type DealAction = { kind: CreateKind } | { kind: RecordKind; deal: string };
type DealForms = {
  activeRecord(): Target | null;
  targets(): readonly Target[];
  disabledReason(kind: AddKind): string | null;
  canAdd(kind: RecordKind, deal: string): boolean;
  openForm(action: DealAction): boolean;
};

export const quickAddDeals: { forms?: DealForms } = {};

const pendingKey = "doctorcre.quick-switcher.open-add-deal";

export function routeQuickAdd(action: DealAction) {
  const url = new URL("/deals", location.href);
  for (const key of ["mode", "actor"]) {
    const value = new URLSearchParams(location.search).get(key);
    if (value) url.searchParams.set(key, value);
  }
  if ("deal" in action) url.searchParams.set("deal", action.deal);
  try {
    sessionStorage.setItem(pendingKey, action.kind === "deal" ? "1" : JSON.stringify(action));
  } catch {
    return false;
  }
  location.assign(url);
  return true;
}

export function takeQuickAdd(deal: string | null): DealAction | null {
  try {
    const raw = sessionStorage.getItem(pendingKey);
    sessionStorage.removeItem(pendingKey);
    if (raw === "1" && !deal) return { kind: "deal" };
    if (!raw) return null;
    const action: unknown = JSON.parse(raw);
    if (!action || typeof action !== "object" || !("kind" in action)) return null;
    const { kind } = action;
    if (kind === "prospect" && !deal) return { kind };
    if (
      deal &&
      "deal" in action &&
      action.deal === deal &&
      (kind === "step" || kind === "note" || kind === "critical-date")
    )
      return { kind, deal };
  } catch {
    return null;
  }
  return null;
}

export function createQuickAddButton(root: Document) {
  const button = root.createElement("button");
  button.type = "button";
  button.className = "quick-add-trigger";
  button.dataset.quickAddTrigger = "";
  button.setAttribute("aria-label", "Quick add");
  button.setAttribute("aria-haspopup", "dialog");
  button.textContent = "+";
  return button;
}

const choices = [
  { kind: "step", label: "Step" },
  { kind: "note", label: "Note" },
  { kind: "prospect", label: "Prospect" },
  { kind: "deal", label: "Deal" },
  { kind: "critical-date", label: "Critical date" },
] as const satisfies readonly { kind: AddKind; label: string }[];

export function activeDialog(root: Document) {
  return root.querySelector(
    'dialog[open], [role="dialog"]:popover-open, [role="dialog"][aria-modal="true"]:not([hidden])',
  );
}

export function mountQuickAdd(trigger: HTMLButtonElement, host: Host) {
  const root = trigger.ownerDocument;
  let active: { dialog: HTMLDialogElement; opener: HTMLElement } | undefined;

  const makeButton = (label: string, choose: () => void) => {
    const button = root.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", choose);
    return button;
  };

  const dismiss = () => {
    const panel = active;
    if (!panel) return;
    active = undefined;
    panel.dialog.close();
    panel.dialog.remove();
    const opener = panel.opener.getClientRects().length ? panel.opener : trigger;
    opener.focus({ preventScroll: true });
  };

  const show = (opener: HTMLElement, message?: string) => {
    const dialogInUse = activeDialog(root);
    if (active || (dialogInUse && !dialogInUse.contains(opener))) return false;
    const dialog = root.createElement("dialog");
    dialog.className = "quick-add";
    dialog.setAttribute("aria-label", "Add a record");
    const heading = root.createElement("h2");
    heading.textContent = "Add a record";
    const content = root.createElement("div");
    const cancel = makeButton("Cancel", dismiss);
    dialog.append(heading, content, cancel);
    if (message) {
      const status = root.createElement("p");
      status.setAttribute("role", "status");
      status.textContent = message;
      heading.after(status);
    }
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      dismiss();
    });
    dialog.addEventListener("close", () => {
      if (active?.dialog === dialog) dismiss();
    });
    const complete = (request: AddRequest) => {
      if (host.disabledReason(request.kind)) {
        showChoices();
        return;
      }
      dismiss();
      openForm(request, opener);
    };
    const showTargets = async (kind: RecordKind) => {
      const label = root.createElement("p");
      label.textContent = "Choose a record";
      const results = root.createElement("div");
      results.setAttribute("aria-live", "polite");
      results.textContent = "Loading eligible records…";
      label.tabIndex = -1;
      const back = makeButton("Back", showChoices);
      content.replaceChildren(label, results, back);
      label.focus();
      try {
        const targets = await host.targets(kind);
        if (!results.isConnected) return;
        const eligible = targets.filter((target) => host.canTarget(kind, target));
        results.replaceChildren();
        for (const target of eligible) {
          results.append(
            makeButton(target.label, () => {
              if (host.canTarget(kind, target)) complete({ kind, target });
              else void showTargets(kind);
            }),
          );
        }
        if (!eligible.length) results.textContent = "No eligible records";
        if (root.activeElement === label) (results.querySelector("button") ?? back).focus();
      } catch {
        results.textContent = "Could not load eligible records. Go back and try again.";
        if (root.activeElement === label) back.focus();
      }
    };
    const select = (kind: AddKind) => {
      if (host.disabledReason(kind)) {
        showChoices();
        return;
      }
      if (kind === "deal" || kind === "prospect") {
        complete({ kind });
        return;
      }
      const target = host.activeRecord();
      if (target && host.canTarget(kind, target)) complete({ kind, target });
      else void showTargets(kind);
    };
    function showChoices() {
      content.replaceChildren();
      for (const { kind, label } of choices) {
        const row = root.createElement("div");
        const choice = makeButton(label, () => select(kind));
        row.append(choice);
        const reason = host.disabledReason(kind);
        if (reason) {
          choice.disabled = true;
          const status = root.createElement("p");
          status.textContent = reason;
          row.append(status);
        }
        content.append(row);
      }
      content.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    }
    active = { dialog, opener };
    root.body.append(dialog);
    dialog.showModal();
    showChoices();
    return true;
  };

  const openForm = (request: AddRequest, opener: HTMLElement) => {
    if (!host.openForm(request)) show(opener, "Could not open the form. Try again.");
  };

  const click = (event: MouseEvent) => {
    if (!(event.target instanceof Element)) return;
    const opener = event.target.closest("button[data-quick-add-trigger]");
    if (opener instanceof HTMLButtonElement) show(opener);
  };
  trigger.setAttribute("data-quick-add-trigger", "");
  root.addEventListener("click", click);
  return {
    handleShortcut(event: KeyboardEvent, sequencePending: boolean) {
      if (
        event.key.toLowerCase() !== "n" ||
        event.defaultPrevented ||
        event.repeat ||
        sequencePending ||
        blocksShortcut(event) ||
        activeDialog(root)
      )
        return;
      const focused = root.activeElement;
      const opener = focused instanceof HTMLElement && focused !== root.body ? focused : trigger;
      if (show(opener)) event.preventDefault();
    },
    newDeal(opener: HTMLElement) {
      if (host.disabledReason("deal")) show(opener);
      else if (!activeDialog(root)) openForm({ kind: "deal" }, opener);
    },
    dismiss,
    dispose() {
      root.removeEventListener("click", click);
      dismiss();
    },
  };
}
