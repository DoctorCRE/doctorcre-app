import * as z from "zod";
import { hasOpenModal, isReopenRecordShortcut } from "./keyboard-shortcuts.ts";
import { mountSinceLastVisit, type SinceLastVisitHandle } from "./since-last-visit.tsx";

type RecordKind = "deal" | "lead" | "client" | "vendor";
type Reference<Kind extends string = string> = { kind: Kind; id: string };
type Parent = Reference<RecordKind>;
type BesideKind = RecordKind | "home_item";

export type PanelSelection = { parent: Reference<BesideKind> } & (
  | { source?: never; item?: never }
  | { source: Reference; item?: Reference }
);

export type PanelRead = { kind: "ready"; title: string; render(body: HTMLElement): void } | { kind: "unavailable" };

type Mode = "beside" | "native" | "page";
type Route = { mode: "host" } | { mode: Mode; selection: PanelSelection | null };

const parameter = { deal: "deal", lead: "lead", client: "record", vendor: "record" } satisfies Record<
  RecordKind,
  string
>;
const recordPath = { deal: "/deals", lead: "/leads", client: "/clients", vendor: "/vendors" } satisfies Record<
  RecordKind,
  string
>;
const besideParameters = ["beside", "beside-source", "beside-item"];

const localPath = z.string().regex(/^\/(?!\/)[^\\\s]*$/u);
const positionSchema = z.object({
  folds: z.array(z.string()).readonly(),
  loadedExtent: z.number().int().nonnegative(),
  scroll: z.record(z.string(), z.number()),
});
const pointSchema = z.object({ path: localPath, id: z.uuid(), key: z.string().optional() });
const originSchema = pointSchema.extend({
  returnKey: z.string().nullable(),
  position: positionSchema,
});
const entrySchema = pointSchema.omit({ key: true }).extend({
  partner: z.string().nullable(),
  scope: z.string(),
  previous: pointSchema.nullable(),
  origin: originSchema.nullable(),
  beside: pointSchema.nullable(),
});

const sessionKey = "doctorcre.recordPanel.sessionScope";
const sessionSchema = entrySchema.pick({ partner: true, scope: true });

type Position = z.infer<typeof positionSchema>;
type Origin = z.infer<typeof originSchema>;
type Point = z.infer<typeof pointSchema>;
type Entry = z.infer<typeof entrySchema>;
type Traversal = { key: string; kind: "approved" | "restore" };

type Editor =
  | { kind: "clean" }
  | { kind: "saving" }
  | { kind: "dirty"; focus: HTMLElement; confirmDiscard(): boolean | Promise<boolean> };

type Host = { key: string; nativeKind?: RecordKind; besideKinds: readonly BesideKind[] };

type Options = {
  host: HTMLElement;
  panel: HTMLDialogElement;
  reopenButton: HTMLButtonElement;
  phone: MediaQueryList;
  partner: string | null;
  hostFor(url: URL): Host;
  renderHost(url: URL): void;
  onHistoryWrite?(): void;
  capturePosition(): Position;
  restorePosition(position: Position): void;
  focusTargets(returnKey: string | null): {
    control: HTMLElement | null;
    row: HTMLElement | null;
    heading: HTMLElement;
  };
  editor(): Editor;
  escapeOwned?(selection: PanelSelection | null): boolean;
  visitRequest?(path: string, init: RequestInit): Promise<Response>;
  read(selection: PanelSelection, context: { mode: Mode; partner: string; signal: AbortSignal }): Promise<PanelRead>;
};

function validId(id: string | null): id is string {
  return Boolean(id && !/[\s\p{C}]/u.test(id));
}

function reference(value: string | null): Reference | null {
  const match = /^([a-z][a-z0-9_]*):(.+)$/u.exec(value ?? "");
  const kind = match?.[1];
  const id = match?.[2];
  return kind && id && validId(id) ? { kind, id } : null;
}

function routeOf(url: URL, host: Host): Route {
  const params = url.searchParams;
  const native = host.nativeKind;
  if (native && params.has(parameter[native])) {
    const id = params.get(parameter[native]);
    return {
      mode: native === "deal" || params.get("record-view") === "page" ? "page" : "native",
      selection: validId(id) ? { parent: { kind: native, id } } : null,
    };
  }
  if (besideParameters.every((name) => !params.has(name))) return { mode: "host" };
  const exact = reference(params.get("beside"));
  const kind = host.besideKinds.find((kind) => kind === exact?.kind);
  if (!kind || !exact) return { mode: "beside", selection: null };

  const parent = { kind, id: exact.id };
  const source = reference(params.get("beside-source"));
  const item = reference(params.get("beside-item"));
  if ((params.has("beside-source") && !source) || (params.has("beside-item") && !(source && item))) {
    return { mode: "beside", selection: null };
  }
  const selection = source ? (item ? { parent, source, item } : { parent, source }) : { parent };
  return { mode: "beside", selection };
}

function hostUrl(url: URL, host: Host) {
  const next = new URL(url);
  const names = [...besideParameters, "record-view"];
  if (host.nativeKind) names.push(parameter[host.nativeKind]);
  for (const name of names) {
    if (next.searchParams.has(name)) next.searchParams.delete(name);
  }
  return next;
}

function sameView(a: URL, b: URL) {
  return a.pathname === b.pathname && a.hash === b.hash && a.searchParams.toString() === b.searchParams.toString();
}

const pathOf = (url: URL) => url.pathname + url.search + url.hash;
const encode = (reference: Reference) => `${reference.kind}:${reference.id}`;

function besidePath(url: URL, { parent, source, item }: PanelSelection) {
  url.searchParams.set("beside", encode(parent));
  if (source) url.searchParams.set("beside-source", encode(source));
  if (item) url.searchParams.set("beside-item", encode(item));
  return pathOf(url);
}

function pagePath({ kind, id }: Parent) {
  const params = new URLSearchParams({ [parameter[kind]]: id });
  if (kind !== "deal") params.set("record-view", "page");
  return `${recordPath[kind]}?${params}`;
}

function panelState(state: unknown) {
  const own = z.object({ recordPanel: entrySchema }).safeParse(state);
  return own.success ? own.data.recordPanel : null;
}

function partnerSession(win: Window, partner: string | null) {
  let session: z.infer<typeof sessionSchema> = { partner, scope: win.crypto.randomUUID() };
  try {
    const { sessionStorage } = win;
    if (partner === null) {
      sessionStorage.removeItem(sessionKey);
    } else {
      const saved = sessionSchema.safeParse(JSON.parse(sessionStorage.getItem(sessionKey) ?? "null"));
      if (saved.success && saved.data.partner === partner) session = saved.data;
      sessionStorage.setItem(sessionKey, JSON.stringify(session));
    }
  } catch {
    // History stays usable within this document when session storage is blocked.
  }
  return session;
}

function button(document: Document, label: string, action: () => void) {
  const control = document.createElement("button");
  control.type = "button";
  control.textContent = label;
  control.addEventListener("click", action);
  return control;
}

export function mountRecordPanel(options: Options) {
  const { host, panel, reopenButton, phone } = options;
  const document = panel.ownerDocument;
  const ownerWindow = document.defaultView;
  if (!ownerWindow) throw new Error("A record panel needs a window");
  const win = ownerWindow;
  const { history, location, navigation } = win;
  const subscribe = new AbortController();
  const subscription = { signal: subscribe.signal };
  let lastClosed: { hostKey: string; selection: PanelSelection; returnKey: string | null } | null = null;
  const url = (path: string) => new URL(path, location.origin);
  const route = (path: string) => routeOf(url(path), options.hostFor(url(path)));
  const fallback = (path: string) => hostUrl(url(path), options.hostFor(url(path)));
  let partner = options.partner;
  let session = partnerSession(win, partner);
  const belongsToPartnerSession = (saved: Entry) => saved.partner === partner && saved.scope === session.scope;
  const restored = panelState(history.state);
  const initialPath = pathOf(new URL(location.href));
  const allowedPath =
    partner && (!restored || belongsToPartnerSession(restored)) ? initialPath : pathOf(fallback(initialPath));
  const initialEntry = restored?.path === allowedPath && belongsToPartnerSession(restored) ? restored : null;
  const newEntry = (path: string): Entry => ({
    partner,
    path,
    id: win.crypto.randomUUID(),
    scope: session.scope,
    previous: null,
    origin: null,
    beside: null,
  });
  let entry = initialEntry ?? newEntry(allowedPath);
  let selection = route(entry.path);
  let read: AbortController | null = null;
  let leaving = false;
  let guarding = false;
  let confirmation: Promise<boolean> | null = null;
  let traversal: Traversal | null = null;
  let browserEntry = navigation?.currentEntry;
  let popVersion = 0;

  const header = document.createElement("header");
  const title = document.createElement("h1");
  const visitHost = document.createElement("div");
  const body = document.createElement("div");
  let sinceLastVisit: SinceLastVisitHandle | null = null;
  const close = button(document, "Close record", () => {
    void closeRecord();
  });
  const expand = button(document, "Open as page", () => {
    void expandRecord();
  });
  const returnButton = button(document, "Return beside", () => {
    void returnBeside();
  });
  const retry = button(document, "Retry", () => {
    void loadRecord();
  });
  title.tabIndex = -1;
  title.id = `${panel.id || "record-panel"}-title`;
  panel.setAttribute("aria-labelledby", title.id);
  panel.classList.add("shared-record-panel");
  visitHost.className = "shared-record-panel-visit";
  visitHost.hidden = true;
  body.className = "shared-record-panel-body";
  header.append(title, expand, returnButton, close);
  panel.replaceChildren(header, visitHost, body);

  function disposeVisit() {
    sinceLastVisit?.dispose();
    sinceLastVisit = null;
    visitHost.replaceChildren();
    visitHost.hidden = true;
  }

  function store(next: Entry, method: "pushState" | "replaceState", keepPanelState = true) {
    const other: unknown = history.state;
    const state = { ...(other && typeof other === "object" ? other : {}) };
    if (keepPanelState) Object.assign(state, { recordPanel: next });
    else Reflect.deleteProperty(state, "recordPanel");
    history[method](state, "", next.path);
    options.onHistoryWrite?.();
  }

  const hostKey = (path: string) => options.hostFor(url(path)).key;
  const modalOpen = () => hasOpenModal(document);

  function availableSlot() {
    if (!partner || leaving || selection.mode !== "host" || modalOpen()) return null;
    return lastClosed?.hostKey === hostKey(entry.path) ? lastClosed : null;
  }

  function refreshReopen() {
    const nextHidden = !availableSlot();
    if (reopenButton.hidden !== nextHidden) reopenButton.hidden = nextHidden;
  }

  function renderFrame() {
    host.hidden = selection.mode === "page";
    if (selection.mode === "host") {
      disposeVisit();
      panel.close();
      return;
    }
    panel.dataset.mode = selection.mode;
    const modal = selection.mode !== "page" && phone.matches;
    if (panel.open && panel.matches(":modal") !== modal) panel.close();
    if (!panel.open) {
      if (modal) panel.showModal();
      else panel.show();
    }
    returnButton.hidden = !returnPoint();
  }

  async function loadRecord() {
    read?.abort();
    disposeVisit();
    expand.hidden = true;
    body.replaceChildren();
    if (selection.mode === "host" || !partner || leaving) return;
    if (!selection.selection) {
      title.textContent = "Record unavailable";
      return;
    }
    const current = new AbortController();
    read = current;
    title.textContent = "Loading record";
    try {
      const result = await options.read(selection.selection, { mode: selection.mode, partner, signal: current.signal });
      if (current.signal.aborted) return;
      if (result.kind === "unavailable") {
        title.textContent = "Record unavailable";
        return;
      }
      title.textContent = result.title;
      result.render(body);
      expand.hidden = selection.mode !== "beside" || selection.selection.parent.kind === "home_item";
      const parent = selection.selection.parent;
      if (
        options.visitRequest &&
        panel.open &&
        !leaving &&
        parent.kind !== "home_item" &&
        z.guid().safeParse(parent.id).success
      ) {
        visitHost.hidden = false;
        sinceLastVisit = mountSinceLastVisit(visitHost, {
          recordKind: parent.kind,
          recordId: parent.id,
          mode: selection.mode === "page" ? "overview" : "beside",
          visible: panel.open,
          request: options.visitRequest,
        });
      }
    } catch {
      if (current.signal.aborted) return;
      body.replaceChildren(retry);
      title.textContent = "Could not load record";
    }
  }

  function restoreFocus(returnKey: string | null) {
    const { control, row, heading } = options.focusTargets(returnKey);
    for (const element of [control, row, heading]) {
      if (
        !element?.isConnected ||
        !element.getClientRects().length ||
        element.matches(":disabled, [inert] *, [aria-disabled='true']")
      )
        continue;
      element.focus({ preventScroll: true });
      if (document.activeElement === element) return;
    }
  }

  function show(next: Entry, restore: Origin | null = null) {
    entry = next;
    browserEntry = navigation?.currentEntry;
    selection = partner ? route(entry.path) : { mode: "host" };
    const besideOrigin = selection.mode === "beside" ? currentOrigin() : null;
    if (selection.mode !== "page") options.renderHost(besideOrigin ? url(besideOrigin.path) : fallback(entry.path));
    renderFrame();
    const position = restore?.position ?? besideOrigin?.position;
    if (position) options.restorePosition(position);
    void loadRecord();
    if (selection.mode === "host") {
      if (restore) restoreFocus(restore.returnKey);
    } else title.focus({ preventScroll: true });
    refreshReopen();
  }

  function beforeUnload(event: BeforeUnloadEvent) {
    event.preventDefault();
    event.returnValue = true;
  }

  function refreshEditor() {
    win.removeEventListener("beforeunload", beforeUnload);
    if (partner && options.editor().kind !== "clean") {
      win.addEventListener("beforeunload", beforeUnload, subscription);
    }
  }

  async function allowDeparture() {
    const editor = options.editor();
    if (editor.kind !== "dirty") return editor.kind === "clean";
    confirmation ??= Promise.resolve(editor.confirmDiscard());
    const pending = confirmation;
    const from = entry;
    try {
      const discard = await pending;
      if (leaving || entry !== from) return false;
      if (discard) refreshEditor();
      else editor.focus.focus({ preventScroll: true });
      return discard;
    } finally {
      if (confirmation === pending) confirmation = null;
    }
  }

  async function move(action: () => void) {
    if (guarding || traversal || leaving || !partner) return;
    const from = entry;
    const revision = popVersion;
    guarding = true;
    try {
      if ((await allowDeparture()) && entry === from && revision === popVersion && !leaving) {
        action();
      }
    } finally {
      guarding = false;
    }
  }

  function write(
    path: string,
    method: "pushState" | "replaceState",
    fields: Pick<Entry, "origin" | "beside">,
    { restore = null, keepPanelState = true }: { restore?: Origin | null; keepPanelState?: boolean } = {},
  ) {
    if (url(path).origin !== location.origin) return;
    const next = { ...entry, ...fields, path };
    if (method === "pushState") {
      next.previous = currentPoint();
      next.id = win.crypto.randomUUID();
      if (pathOf(new URL(location.href)) === entry.path && panelState(history.state)?.id !== entry.id) {
        store(entry, "replaceState");
      }
    }
    store(next, method, keepPanelState);
    show(next, restore);
  }

  function currentPoint(): Point {
    return { path: entry.path, id: entry.id, key: browserEntry?.key };
  }

  function immediatelyPrecedes(point: Point, next: Entry) {
    return next.previous?.path === point.path && next.previous.id === point.id;
  }

  function currentOrigin() {
    const { origin } = entry;
    if (!origin || route(origin.path).mode !== "host") return null;
    return selection.mode === "beside" && !sameView(url(origin.path), fallback(entry.path)) ? null : origin;
  }

  function rememberClose(path: string) {
    if (selection.mode !== "beside" || !selection.selection || route(path).mode !== "host") return;
    const origin = currentOrigin();
    if ((origin?.path ?? pathOf(fallback(entry.path))) !== path) return;
    lastClosed = {
      hostKey: hostKey(path),
      selection: selection.selection,
      returnKey: origin?.returnKey ?? null,
    };
  }

  function traverseTo(nav: Navigation, key: string, kind: Traversal["kind"], unavailable: () => void) {
    const pending = { key, kind };
    traversal = pending;
    const reject = () => {
      if (traversal !== pending) return;
      traversal = null;
      unavailable();
    };
    const { committed } = nav.traverseTo(key);
    if (committed) void committed.catch(reject);
    else reject();
  }

  function backTo(point: Point | null, replace: () => void) {
    if (!navigation || !point || !immediatelyPrecedes(point, entry)) return replace();
    const predecessor = navigation.entries()[(navigation.currentEntry?.index ?? -1) - 1];
    if (!predecessor?.sameDocument || predecessor.key !== point.key || predecessor.url !== url(point.path).href) {
      return replace();
    }
    traverseTo(navigation, predecessor.key, "approved", replace);
  }

  function restoreEditorAsNewEntry() {
    const { origin, beside } = entry;
    // A new entry can still show the same record, but its old neighbors are unrelated.
    entry = { ...newEntry(entry.path), origin, beside };
    store(entry, "pushState");
    browserEntry = navigation?.currentEntry;
  }

  function restoreEditorEntry() {
    const key = browserEntry?.key;
    if (key && navigation) {
      const href = url(entry.path).href;
      if (navigation.currentEntry?.key === key && location.href === href) return;
      if (navigation.entries().some((item) => item.key === key && item.sameDocument && item.url === href)) {
        traverseTo(navigation, key, "restore", restoreEditorAsNewEntry);
        return;
      }
    }
    restoreEditorAsNewEntry();
  }

  async function onPop(event: PopStateEvent) {
    const revision = ++popVersion;
    const path = pathOf(new URL(location.href));
    const incoming = panelState(event.state);
    const matching = incoming?.path === path && belongsToPartnerSession(incoming);
    const target = matching ? incoming : null;
    const destination = navigation?.currentEntry;
    const approved = traversal && destination && traversal.key === destination.key ? traversal.kind : null;
    traversal = null;
    if (approved === "restore") return;

    const from = entry;
    if (!approved && !(await allowDeparture())) {
      if (revision === popVersion && entry === from && !leaving) restoreEditorEntry();
      return;
    }
    if (revision !== popVersion || entry !== from || leaving) return;

    const origin = currentOrigin();
    const originAtDestination = origin?.path === path ? origin : null;
    // Legacy history can identify the origin by ID, but unmanaged entries cannot establish Back or Reopen.
    const returnedToOrigin = Boolean(
      originAtDestination &&
        (navigation
          ? destination && originAtDestination.key === destination.key
          : target?.id === originAtDestination.id),
    );
    const back = navigation
      ? Boolean(destination && browserEntry && destination.index < browserEntry.index)
      : returnedToOrigin || (target && target.id === entry.previous?.id);
    const eligibleBack = approved === "approved" || (back && (matching || !incoming));
    const restore = eligibleBack && (returnedToOrigin || approved === "approved") ? originAtDestination : null;
    if (eligibleBack && (!origin || restore)) rememberClose(path);

    const next = target ?? newEntry(incoming ? pathOf(fallback(path)) : path);
    if (next.path !== path) store(next, "replaceState");
    show(next, restore);
  }

  function openBeside(exact: PanelSelection, returnKey: string | null) {
    return move(() => {
      const replacing = selection.mode === "beside";
      if (selection.mode !== "host" && !replacing) return;
      const hostRoute = fallback(entry.path);
      if (!options.hostFor(hostRoute).besideKinds.includes(exact.parent.kind)) return;
      const previousOrigin = replacing ? currentOrigin() : null;
      const origin = {
        path: previousOrigin?.path ?? pathOf(hostRoute),
        id: previousOrigin?.id ?? entry.id,
        key: replacing ? previousOrigin?.key : browserEntry?.key,
        returnKey,
        position: options.capturePosition(),
      };
      write(besidePath(hostRoute, exact), replacing ? "replaceState" : "pushState", { origin, beside: null });
    });
  }

  function openAsPage(parent: Parent, returnKey: string | null) {
    return move(() => {
      if (selection.mode !== "host") return;
      const origin = {
        ...currentPoint(),
        returnKey,
        position: options.capturePosition(),
      };
      write(pagePath(parent), "pushState", { origin, beside: null });
    });
  }

  function expandRecord() {
    return move(() => {
      if (selection.mode !== "beside" || !selection.selection) return;
      const { kind, id } = selection.selection.parent;
      if (kind === "home_item") return;
      const beside = currentPoint();
      write(pagePath({ kind, id }), "pushState", { origin: entry.origin, beside });
    });
  }

  function returnPoint() {
    if (selection.mode !== "page" || !selection.selection || !entry.beside) return null;
    const beside = route(entry.beside.path);
    return beside.mode === "beside" &&
      beside.selection &&
      encode(beside.selection.parent) === encode(selection.selection.parent)
      ? entry.beside
      : null;
  }

  function returnBeside() {
    return move(() => {
      const point = returnPoint();
      if (!point) return;
      backTo(point, () => write(point.path, "replaceState", { origin: entry.origin, beside: null }));
    });
  }

  function closeRecord() {
    return move(() => {
      if (selection.mode === "host") return;
      const origin = currentOrigin();
      const path = origin?.path ?? pathOf(fallback(entry.path));
      backTo(origin, () => {
        rememberClose(path);
        write(
          path,
          "replaceState",
          { origin: null, beside: null },
          {
            restore: origin,
            keepPanelState: Boolean(navigation),
          },
        );
        if (!origin) restoreFocus(null);
      });
    });
  }

  function reopen() {
    const slot = availableSlot();
    if (slot) void openBeside(slot.selection, slot.returnKey);
  }

  function keydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.repeat) return;
    if (
      event.key === "Escape" &&
      selection.mode !== "host" &&
      !options.escapeOwned?.(selection.selection) &&
      !modalOpen()
    ) {
      event.preventDefault();
      void closeRecord();
      return;
    }
    if (isReopenRecordShortcut(event, document) && options.editor().kind === "clean" && availableSlot()) {
      event.preventDefault();
      reopen();
    }
  }

  panel.addEventListener(
    "cancel",
    (event) => {
      event.preventDefault();
      if (selection.mode !== "host" && !options.escapeOwned?.(selection.selection)) void closeRecord();
    },
    subscription,
  );
  document.addEventListener("input", refreshEditor, subscription);
  document.addEventListener("close", refreshReopen, { ...subscription, capture: true });
  reopenButton.addEventListener("click", reopen, subscription);
  phone.addEventListener("change", renderFrame, subscription);
  win.addEventListener(
    "popstate",
    (event) => {
      void onPop(event);
    },
    subscription,
  );
  win.addEventListener("keydown", keydown, subscription);
  win.addEventListener(
    "pagehide",
    () => {
      leaving = true;
      popVersion++;
      traversal = null;
      confirmation = null;
      lastClosed = null;
      read?.abort();
      disposeVisit();
      refreshReopen();
    },
    subscription,
  );
  // eslint-disable-next-line no-restricted-syntax -- Read once on document return. Hide or a new selection aborts the active read.
  win.addEventListener(
    "pageshow",
    () => {
      if (!leaving) return;
      leaving = false;
      show(entry);
    },
    subscription,
  );

  const modalObserver = document.body
    ? new win.MutationObserver((records) => {
        if (records.some((record) => record.target !== reopenButton)) refreshReopen();
      })
    : null;
  modalObserver?.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["open", "aria-modal", "hidden"],
  });

  if (entry.path !== initialPath || selection.mode !== "host") store(entry, "replaceState");
  show(entry);
  refreshEditor();

  return {
    openBeside,
    openAsPage,
    reopen,
    refreshReopen,
    refreshEditor,
    visitHost(path: string) {
      return move(() => {
        if (url(path).origin === location.origin && route(path).mode === "host") {
          write(path, "pushState", { origin: null, beside: null });
        }
      });
    },
    setPartner(next: string | null) {
      if (next === partner) return;
      partner = next;
      session = partnerSession(win, partner);
      confirmation = null;
      lastClosed = null;
      traversal = null;
      const clean = newEntry(pathOf(fallback(entry.path)));
      store(clean, "replaceState");
      show(clean);
      refreshEditor();
    },
    dispose() {
      leaving = true;
      modalObserver?.disconnect();
      subscribe.abort();
      read?.abort();
      disposeVisit();
      lastClosed = null;
      panel.close();
      host.hidden = false;
      reopenButton.hidden = true;
    },
  };
}
