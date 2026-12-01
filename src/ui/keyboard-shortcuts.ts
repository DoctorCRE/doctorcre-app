import { navigationItems } from "../../js/routes.js";
import { blocksShortcut } from "./keyboard-input.ts";

// One owner for the app shell's single-key shortcuts: 'g' sequences, '/',
// '?' and the j/k card traversal. The ⌘/Ctrl+K search key stays in the
// app shell's capture listener; it is listed here only so the help dialog
// shows every shortcut.
const SEQUENCE_MS = 1000;
const GO_TO = { h: "Home", d: "Deals", l: "Leads", c: "Calendar", v: "Vendors" } as const;

const destinations = Object.entries(GO_TO).map(([key, label]) => {
  const item = navigationItems.find((page) => page.label === label);
  if (!item) throw new Error(`Missing navigation item ${label}`);
  return { key, label, href: item.href };
});

type Shortcut = { keys: string[]; sequence?: boolean; or?: boolean; description: string };

const shortcuts: Shortcut[] = [
  ...destinations.map(({ key, label }) => ({ keys: ["g", key], sequence: true, description: `Go to ${label}` })),
  { keys: ["/"], description: "Search this page, or open the quick switcher" },
  { keys: ["N"], description: "Quick add" },
  { keys: ["?"], description: "Show keyboard shortcuts" },
  { keys: ["⌘/Ctrl", "K"], description: "Open search" },
  // Reopen last record uses Cmd+Shift+T (or Ctrl+Shift+T off Mac) outside editors and modals.
  { keys: ["⌘/Ctrl", "Shift", "T"], description: "Reopen last record" },
  { keys: ["j", "↓"], or: true, description: "Next card (Home, Deals)" },
  { keys: ["k", "↑"], or: true, description: "Previous card (Home, Deals)" },
  // Enter is the focused open control's own activation: listed, not handled.
  { keys: ["Enter"], description: "Open the selected card" },
  { keys: ["E"], description: "Done (Home)" },
  { keys: ["S"], description: "Snooze (Home)" },
];

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock"]);

const visible = (element: HTMLElement): boolean =>
  element.getClientRects().length > 0 && !(element instanceof HTMLInputElement && element.disabled);

// Pages mark a card with [data-shortcut-card] and its open control with
// [data-shortcut-open]. A card counts only while its open control is shown.
const CARD = "[data-shortcut-card]";
const CARD_STEP = new Map<string, 1 | -1>([
  ["j", 1],
  ["ArrowDown", 1],
  ["k", -1],
  ["ArrowUp", -1],
]);
const ARROWS = new Set(["ArrowDown", "ArrowUp"]);
const shown = (element: HTMLElement): boolean =>
  element.getClientRects().length > 0 && !element.closest("details:not([open])");

function cardControls(root: Document): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(CARD)).flatMap((card) => {
    const control = Array.from(card.querySelectorAll<HTMLElement>("[data-shortcut-open]")).find(
      (node) => node.closest(CARD) === card,
    );
    return control && shown(control) ? [control] : [];
  });
}

// Moves focus to the next or previous card's open control, without wrapping.
// With no current card it starts at the first. Returns whether focus moved.
function stepCard(root: Document, step: 1 | -1): boolean {
  const controls = cardControls(root);
  const current = root.activeElement?.closest(CARD);
  const index = current ? controls.findIndex((control) => control.closest(CARD) === current) : -1;
  const target = index < 0 ? controls[0] : controls[index + step];
  if (!target || target === root.activeElement) return false;
  target.focus();
  return root.activeElement === target;
}

// Arrows scroll drawers and menus and belong to an open item or a lifted
// board card, so they step cards only from the page body or from a card's own
// open control. j and k are letters and keep working wherever focus is.
function arrowsStepCards(root: Document): boolean {
  const active = root.activeElement;
  if (!active || active === root.body) return true;
  const onCard = active.matches(CARD) || (active.matches("[data-shortcut-open]") && active.closest(CARD) !== null);
  return onCard && active.closest("[data-lifted]") === null;
}

// Use the row's own save control so the keyboard follows the same write path.
function homeRowShortcut(root: Document, key: string): boolean {
  const action = key === "e" || key === "E" ? "done" : key === "s" || key === "S" ? "snooze" : null;
  if (!action || !arrowsStepCards(root) || root.querySelector(".home-inline-review")) return false;
  const active = root.activeElement;
  if (!(active instanceof HTMLElement) || active === root.body) return false;
  const row = active.closest<HTMLElement>("[data-inbox-row]");
  if (!row || !shown(row)) return false;
  const control = Array.from(
    row.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
      ":scope > button.home-done, :scope > .home-done > input[type=checkbox], :scope > .inbox-actions > button",
    ),
  ).find((node) => {
    const text = (node.getAttribute("aria-label") ?? node.textContent)?.replace(/\s+/g, " ").trim() ?? "";
    return (
      !node.disabled &&
      shown(node) &&
      (action === "snooze" ? text === "Snooze" : text === "Mark done" || text === "Done")
    );
  });
  if (!control) return false;
  control.click();
  return true;
}

function renderHelp(root: Document): HTMLDialogElement {
  const dialog = root.createElement("dialog");
  dialog.className = "keyboard-shortcuts";
  dialog.setAttribute("aria-labelledby", "keyboardShortcutsTitle");
  const header = root.createElement("header");
  const title = root.createElement("h2");
  title.id = "keyboardShortcutsTitle";
  title.textContent = "Keyboard shortcuts";
  const close = root.createElement("button");
  close.type = "button";
  close.textContent = "Close";
  close.setAttribute("aria-label", "Close keyboard shortcuts");
  close.addEventListener("click", () => dialog.close());
  header.append(title, close);
  const table = root.createElement("table");
  const body = root.createElement("tbody");
  for (const shortcut of shortcuts) {
    const row = root.createElement("tr");
    const keys = root.createElement("td");
    shortcut.keys.forEach((key, index) => {
      if (index > 0) keys.append(shortcut.sequence ? " then " : shortcut.or ? " or " : " + ");
      const kbd = root.createElement("kbd");
      kbd.textContent = key;
      keys.append(kbd);
    });
    const description = root.createElement("td");
    description.textContent = shortcut.description;
    row.append(keys, description);
    body.append(row);
  }
  table.append(body);
  dialog.append(header, table);
  return dialog;
}

export function mountKeyboardShortcuts({
  root,
  openSearch,
  openAdd,
}: {
  root: Document;
  openSearch: () => unknown;
  openAdd?: (event: KeyboardEvent) => void;
}): {
  dispose(): void;
} {
  const win = root.defaultView;
  if (!win) return { dispose() {} };
  // A pending 'g' is the time it was pressed; the next key reads it against
  // SEQUENCE_MS, so no timer outlives the sequence or the session.
  let pendingG: number | null = null;
  let help: HTMLDialogElement | null = null;
  let disposed = false;

  const showHelp = () => {
    if (help) return;
    const active = root.activeElement;
    const opener = active instanceof HTMLElement && active !== root.body ? active : null;
    const dialog = renderHelp(root);
    dialog.addEventListener("close", () => {
      const restore = !root.activeElement || root.activeElement === root.body || dialog.contains(root.activeElement);
      dialog.remove();
      if (help !== dialog) return;
      help = null;
      if (!restore) return;
      const target = opener?.isConnected ? opener : root.querySelector<HTMLElement>(".quick-switcher-toggle");
      target?.focus();
    });
    help = dialog;
    root.body.append(dialog);
    dialog.showModal();
  };

  const slash = () => {
    const field = Array.from(root.querySelectorAll<HTMLElement>("[data-slash-search]")).find(visible);
    if (field) field.focus();
    else void openSearch();
  };

  const onKeydown = (event: KeyboardEvent) => {
    if (disposed || event.defaultPrevented || MODIFIER_KEYS.has(event.key)) return;
    if (blocksShortcut(event) || root.querySelector("dialog:modal")) {
      pendingG = null;
      return;
    }
    if (event.repeat) return;
    if (pendingG !== null) {
      const live = event.timeStamp - pendingG < SEQUENCE_MS;
      pendingG = null;
      const destination = live && destinations.find(({ key }) => key === event.key);
      if (destination) {
        event.preventDefault();
        win.location.assign(destination.href);
      }
      if (live) return;
    }
    if (event.key === "g") pendingG = event.timeStamp;
    else if (event.key === "/") {
      event.preventDefault();
      slash();
    } else if (event.key.toLowerCase() === "n") openAdd?.(event);
    else if (event.key === "?") {
      event.preventDefault();
      showHelp();
    } else if (homeRowShortcut(root, event.key)) event.preventDefault();
    else {
      const step = CARD_STEP.get(event.key);
      if (!step || (ARROWS.has(event.key) && !arrowsStepCards(root))) return;
      if (stepCard(root, step)) event.preventDefault();
    }
  };

  win.addEventListener("keydown", onKeydown);
  return {
    dispose() {
      disposed = true;
      pendingG = null;
      win.removeEventListener("keydown", onKeydown);
      const dialog = help;
      help = null;
      dialog?.remove();
    },
  };
}

const ARIA_MODAL_SELECTOR = '[role="dialog"][aria-modal="true"]:not([hidden])';
const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

const isMac = (win: Window) => /Mac|iPhone|iPad/.test(win.navigator.platform);

export function hasOpenModal(doc: Document): boolean {
  try {
    if (doc.querySelector("dialog:modal")) return true;
  } catch {
    // Synthetic DOM test engines such as jsdom do not implement :modal.
  }
  return Boolean(doc.querySelector(ARIA_MODAL_SELECTOR));
}

/** Matches Cmd+Shift+T (or Ctrl+Shift+T off Mac) when no editor or modal owns the keyboard. */
export function isReopenRecordShortcut(event: KeyboardEvent, doc: Document = document): boolean {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat) return false;
  if (!event.shiftKey || event.altKey || event.key.toLowerCase() !== "t") return false;
  const win = doc.defaultView;
  const mac = win ? isMac(win) : true;
  const chord = (event.metaKey && !event.ctrlKey) || (!mac && event.ctrlKey && !event.metaKey);
  if (!chord || hasOpenModal(doc)) return false;
  const ElementCtor = win?.Element ?? Element;
  const inEditor = (node: EventTarget | null) =>
    node instanceof ElementCtor && Boolean(node.closest(EDITABLE_SELECTOR));
  return !inEditor(event.target) && !inEditor(doc.activeElement);
}

export type ReopenLastRecordOptions<T> = {
  doc: Document;
  button: HTMLButtonElement;
  hostKey: () => string;
  isOpen: () => boolean;
  canReopen?: () => boolean;
  reopen: (record: T) => void;
};

/** Host-scoped in-memory last-closed record slot backed by a visible button and Cmd+Shift+T. */
export function createReopenLastRecord<T>(options: ReopenLastRecordOptions<T>) {
  const { doc, button } = options;
  const win = doc.defaultView;
  let slot: { hostKey: string; record: T } | null = null;
  let leaving = false;

  button.type = "button";
  button.hidden = true;
  button.textContent = "Reopen last record";
  button.setAttribute("aria-keyshortcuts", win && !isMac(win) ? "Control+Shift+T" : "Meta+Shift+T");

  const available = () => {
    if (!slot || leaving || options.isOpen() || hasOpenModal(doc)) return null;
    if (options.canReopen && !options.canReopen()) return null;
    return slot.hostKey === options.hostKey() ? slot : null;
  };

  const refresh = () => {
    const nextHidden = !available();
    if (button.hidden !== nextHidden) button.hidden = nextHidden;
  };

  const trigger = () => {
    const current = available();
    if (!current) return false;
    options.reopen(current.record);
    refresh();
    return true;
  };

  const observer =
    win && doc.body
      ? new win.MutationObserver((records) => {
          if (records.some((record) => record.target !== button)) refresh();
        })
      : null;
  let observing = false;
  const syncObserver = () => {
    if (!observer || !doc.body) return;
    const want = Boolean(slot && !leaving);
    if (want === observing) return;
    if (want) {
      observer.observe(doc.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["open", "aria-modal", "hidden"],
      });
    } else {
      observer.disconnect();
    }
    observing = want;
  };

  const clear = () => {
    slot = null;
    syncObserver();
    refresh();
  };

  const onClick = () => {
    trigger();
  };
  const onKeydown = (event: KeyboardEvent) => {
    if (isReopenRecordShortcut(event, doc) && trigger()) event.preventDefault();
  };
  const onPagehide = () => {
    leaving = true;
    clear();
  };

  button.addEventListener("click", onClick);
  doc.addEventListener("close", refresh, true);
  win?.addEventListener("keydown", onKeydown);
  win?.addEventListener("pagehide", onPagehide);
  win?.addEventListener("doctorcre-session-invalidated", clear);

  return {
    remember(record: T, hostKey = options.hostKey()) {
      leaving = false;
      slot = { hostKey, record };
      syncObserver();
      refresh();
    },
    clear,
    refresh,
    dispose() {
      leaving = true;
      slot = null;
      button.hidden = true;
      syncObserver();
      button.removeEventListener("click", onClick);
      doc.removeEventListener("close", refresh, true);
      win?.removeEventListener("keydown", onKeydown);
      win?.removeEventListener("pagehide", onPagehide);
      win?.removeEventListener("doctorcre-session-invalidated", clear);
    },
  };
}
