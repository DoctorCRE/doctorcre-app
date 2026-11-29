import { blocksShortcut } from "./keyboard-input.ts";

type CreateKind = "prospect" | "deal";
type RecordKind = "step" | "note" | "critical-date";
type AddKind = CreateKind | RecordKind;
type Target = { kind: "deal" | "lead" | "vendor"; id: string; label: string };
type AddRequest = { kind: CreateKind } | { kind: RecordKind; target: Target };
type Host = {
  disabledReason(kind: AddKind): string | null;
  activeRecord(): Target | null;
  canTarget(kind: RecordKind, target: Target): boolean;
  targets(kind: RecordKind): readonly Target[];
  openForm(request: AddRequest, opener: HTMLElement): void;
};

const choices = [
  { kind: "step", label: "Step" },
  { kind: "note", label: "Note" },
  { kind: "prospect", label: "Prospect" },
  { kind: "deal", label: "Deal" },
  { kind: "critical-date", label: "Critical date" },
] as const satisfies readonly { kind: AddKind; label: string }[];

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
    (panel.opener.isConnected ? panel.opener : trigger).focus();
  };

  const show = (opener: HTMLElement) => {
    if (active || root.querySelector("dialog[open]")) return false;
    const dialog = root.createElement("dialog");
    dialog.className = "quick-add";
    dialog.setAttribute("aria-label", "Add a record");
    const heading = root.createElement("h2");
    heading.textContent = "Add a record";
    const content = root.createElement("div");
    const cancel = makeButton("Cancel", dismiss);
    dialog.append(heading, content, cancel);
    dialog.addEventListener("close", () => {
      if (active?.dialog === dialog) dismiss();
    });
    const complete = (request: AddRequest) => {
      if (host.disabledReason(request.kind)) {
        showChoices();
        return;
      }
      dismiss();
      host.openForm(request, opener);
    };
    const showTargets = (kind: RecordKind) => {
      content.replaceChildren();
      const label = root.createElement("p");
      label.textContent = "Choose a record";
      content.append(label);
      const eligible = host.targets(kind).filter((target) => host.canTarget(kind, target));
      for (const target of eligible) {
        content.append(
          makeButton(target.label, () => {
            if (host.canTarget(kind, target)) complete({ kind, target });
            else showTargets(kind);
          }),
        );
      }
      if (!eligible.length) {
        const empty = root.createElement("p");
        empty.textContent = "No eligible records";
        content.append(empty);
      }
      content.append(makeButton("Back", showChoices));
      content.querySelector("button")?.focus();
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
      else showTargets(kind);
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
    showChoices();
    active = { dialog, opener };
    root.body.append(dialog);
    dialog.showModal();
    return true;
  };

  const click = () => show(trigger);
  trigger.addEventListener("click", click);
  return {
    handleShortcut(event: KeyboardEvent, sequencePending: boolean) {
      if (
        event.key.toLowerCase() !== "n" ||
        event.defaultPrevented ||
        event.repeat ||
        sequencePending ||
        blocksShortcut(event)
      )
        return;
      const focused = root.activeElement;
      const opener = focused instanceof HTMLElement && focused !== root.body ? focused : trigger;
      if (show(opener)) event.preventDefault();
    },
    newDeal(opener: HTMLElement) {
      if (host.disabledReason("deal")) show(opener);
      else host.openForm({ kind: "deal" }, opener);
    },
    dismiss,
    dispose() {
      trigger.removeEventListener("click", click);
      dismiss();
    },
  };
}
