type ListName = "deals-list" | "leads" | "clients" | "vendors";
type SavedView = { name: string; filters: string };
type ViewOptions = {
  list: () => ListName;
  actor: () => string | null | Promise<string | null>;
  capture: () => string;
  apply: (filters: string, isCurrent: () => boolean) => boolean | Promise<boolean>;
  feedbackAfter?: HTMLElement;
};

const MAX_VIEWS = 12;

function isView(value: unknown): value is SavedView {
  return (
    typeof value === "object" &&
    value !== null &&
    "name" in value &&
    typeof value.name === "string" &&
    value.name.trim() !== "" &&
    "filters" in value &&
    typeof value.filters === "string"
  );
}

function readViews(storage: Storage, key: string): SavedView[] {
  const raw = storage.getItem(key);
  if (raw === null) return [];
  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    return [];
  }
  return Array.isArray(stored) ? stored.filter(isView).slice(0, MAX_VIEWS) : [];
}

export function mountSavedListViews(host: HTMLElement, options: ViewOptions) {
  const doc = host.ownerDocument;
  const window = doc.defaultView;
  if (!window) return;
  const trigger = doc.createElement("button");
  trigger.type = "button";
  trigger.className = "btn saved-list-views-trigger";
  trigger.textContent = "Views";
  trigger.setAttribute("aria-haspopup", "dialog");
  const feedback = doc.createElement("p");
  feedback.className = "saved-list-views-feedback";
  feedback.setAttribute("role", "status");
  const dialog = doc.createElement("dialog");
  dialog.className = "saved-list-views";
  dialog.setAttribute("aria-label", "Views");
  dialog.innerHTML = `
    <header><h2>Views</h2><button class="btn" type="button" data-close aria-label="Close views">×</button></header>
    <div data-views></div>
    <form><label>View name <input name="name" maxlength="60" required autocomplete="off"></label>
    <button class="btn" type="submit">Save current view</button></form>
    <p data-feedback role="status"></p>`;
  host.append(trigger);
  doc.body.append(dialog);
  (options.feedbackAfter ?? host).after(feedback);

  const entries = dialog.querySelector<HTMLElement>("[data-views]");
  const status = dialog.querySelector<HTMLElement>("[data-feedback]");
  const input = dialog.querySelector<HTMLInputElement>("input");
  if (!entries || !status || !input) return;

  let key: string | null = null;
  let generation = 0;

  async function storageKey() {
    const list = options.list();
    const actor = await options.actor();
    return actor && list === options.list() ? `doctorcre.list-views.v1:${list}:${encodeURIComponent(actor)}` : null;
  }

  const render = (views: SavedView[]) => {
    entries.replaceChildren();
    if (views.length === 0) {
      entries.textContent = "No saved views";
      return;
    }
    views.forEach((view) => {
      const choice = doc.createElement("button");
      choice.type = "button";
      choice.className = "btn";
      choice.textContent = view.name;
      choice.addEventListener("click", async () => {
        const attempt = ++generation;
        const scopedKey = key;
        const list = options.list();
        const verified = await storageKey().catch(() => null);
        const isCurrent = () => dialog.open && key === scopedKey && generation === attempt && list === options.list();
        if (!scopedKey || scopedKey !== verified || !isCurrent()) return;
        const omitted = await options.apply(view.filters, isCurrent);
        if (!isCurrent()) return;
        dialog.close();
        feedback.textContent = omitted ? "Some saved filters are unavailable." : "";
      });
      entries.append(choice);
    });
  };

  trigger.addEventListener("click", async () => {
    feedback.textContent = "";
    const attempt = ++generation;
    const scopedKey = await storageKey().catch(() => null);
    if (generation !== attempt) return;
    if (!scopedKey) {
      feedback.textContent = "Views are unavailable until sign-in is verified.";
      return;
    }
    if (dialog.open) return;
    key = scopedKey;
    try {
      render(readViews(window.localStorage, scopedKey));
    } catch {
      render([]);
      status.textContent = "Saved views could not be read.";
    }
    dialog.showModal();
  });

  dialog.querySelector("[data-close]")?.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    ++generation;
    key = null;
    entries.replaceChildren();
    status.textContent = "";
    input.value = "";
  });
  window.addEventListener(
    "doctorcre-session-invalidated",
    () => {
      ++generation;
      if (dialog.open) dialog.close();
      trigger.hidden = true;
      feedback.textContent = "";
    },
    { once: true },
  );

  dialog.querySelector("form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = input.value.trim();
    const filters = options.capture();
    const openGeneration = generation;
    const scopedKey = key;
    const list = options.list();
    const verified = await storageKey().catch(() => null);
    if (!name || !scopedKey || scopedKey !== verified) return;
    const save = () => {
      if (!dialog.open || key !== scopedKey || generation !== openGeneration || options.list() !== list) return;
      const storage = window.localStorage;
      const saved = readViews(storage, scopedKey);
      const next = [...saved.filter((view) => view.name !== name), { name, filters }];
      if (next.length > MAX_VIEWS) {
        render(saved);
        status.textContent = "You can save up to 12 views.";
        return;
      }
      storage.setItem(scopedKey, JSON.stringify(next));
      render(next);
      status.textContent = "View saved on this device.";
      input.value = "";
      input.focus();
    };
    try {
      const locks = window.navigator.locks;
      if (locks) await locks.request(scopedKey, save);
      else save();
    } catch {
      if (key === scopedKey && generation === openGeneration) status.textContent = "Could not save this view.";
    }
  });
  return trigger;
}
