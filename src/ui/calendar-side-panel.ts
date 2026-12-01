import * as z from "zod";
import { createPageBudget } from "../../js/read-budget.mjs";
import { pageScroller, TOUCH_LAYOUT } from "../../js/touch-layout.js";
import { mountRecordPanel, type PanelRead, type PanelSelection } from "./record-panel.ts";

const path = "/api/engine/calendar/list";
const owners = z.enum(["both", "joe", "dell"]);
const groups = z.enum(["time", "deal"]);
const recordKinds = z.enum(["deal", "lead", "client", "vendor"]);
const sourceKinds = z.enum(["next_step", "critical_date"]);
const rowSchema = z.object({
  id: z.guid(),
  source_kind: sourceKinds,
  owner: z.string().nullable(),
  title: z.string(),
  instruction: z.string().nullable(),
  due_on: z.iso.date().nullable(),
  hold_until: z.string().nullable(),
  record_id: z.guid(),
  record_kind: z.enum([...recordKinds.options, "building", "party"]),
  record_label: z.string(),
  group_key: z.string(),
  group_label: z.string(),
  beside: z.string().nullable(),
  beside_source: z.string(),
  open_url: z
    .string()
    .regex(/^\/(?:deals|leads|clients|vendors|relationships)\?[^\s\\]*$/u)
    .nullable(),
});
const pageSchema = z.object({
  schema_version: z.literal("calendar-list.v1"),
  as_of: z.iso.date(),
  items: z.array(rowSchema),
  next_cursor: z.string().min(1).nullable(),
});
const changedScope = z.object({ reason: z.literal("cursor_scope_changed") });
const unavailable = { kind: "unavailable" } as const;
const scopeChanged = { kind: "scope_changed" } as const;
const ownerLabels = { joe: "Joe", dell: "Dell" };

type Row = z.infer<typeof rowSchema>;
type Scope = { owner: z.infer<typeof owners>; group: z.infer<typeof groups> };
type Options = {
  partner: string;
  request(path: string, init: RequestInit): Promise<Response>;
  updated(asOf: string): void;
  onHistoryWrite(): void;
  formatDay(day: string | null): string | null;
};

function selectionFor(row: Row): PanelSelection | null {
  const kind = recordKinds.safeParse(row.record_kind);
  if (
    !kind.success ||
    row.beside !== `${kind.data}:${row.record_id}` ||
    row.beside_source !== `${row.source_kind}:${row.id}`
  )
    return null;
  return { parent: { kind: kind.data, id: row.record_id }, source: { kind: row.source_kind, id: row.id } };
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

function context(row: Row, formatDay: Options["formatDay"]) {
  const owner = row.owner === "joe" || row.owner === "dell" ? ownerLabels[row.owner] : (row.owner ?? "Unassigned");
  return [
    row.source_kind === "next_step" ? "Next step" : "Critical date",
    owner,
    formatDay(row.due_on) ?? "No date",
    row.hold_until && (row.hold_until === "infinity" ? "On hold" : `On hold until ${formatDay(row.hold_until)}`),
  ]
    .filter(Boolean)
    .join(" · ");
}

function calendarElement(id: string) {
  const node = document.getElementById(id);
  if (!node) throw Error("Calendar List unavailable");
  return node;
}

export function mountCalendarList({ partner, request, updated, formatDay, onHistoryWrite }: Options) {
  const host = calendarElement("calListPane");
  const panel = calendarElement("calListRecord");
  const reopenButton = calendarElement("calReopenRecord");
  const heading = calendarElement("calPeriod");
  const list = calendarElement("calList");
  const filters = calendarElement("calListFilters");
  const status = calendarElement("calListStatus");
  const more = calendarElement("calListMore");
  if (!(panel instanceof HTMLDialogElement) || !(reopenButton instanceof HTMLButtonElement)) {
    throw Error("Calendar List unavailable");
  }

  const lifetime = new AbortController();
  const listeners = { signal: lifetime.signal };
  const rows = new Map<string, HTMLLIElement>();
  const sections = new Map<string, HTMLUListElement>();
  let scope: Scope = { owner: "both", group: "time" };
  let cursor: string | null = null;
  let pending: { controller: AbortController; result: Promise<boolean> } | null = null;
  let restoring: Promise<void> | null = null;

  async function readPage(scope: Scope, tail: Record<string, string>, signal: AbortSignal) {
    const response = await request(`${path}?${new URLSearchParams({ ...scope, ...tail })}`, { signal });
    if (response.status === 404) return unavailable;
    if (response.status === 409 && changedScope.safeParse(await response.json()).success) return scopeChanged;
    if (!response.ok) throw Error("Calendar List could not load");
    return { kind: "ready", ...pageSchema.parse(await response.json()) } as const;
  }

  function clearRows() {
    list.replaceChildren();
    rows.clear();
    sections.clear();
    cursor = null;
    list.scrollTop = 0;
  }

  function appendRow(row: Row) {
    if (rows.has(row.beside_source)) return;
    let section = sections.get(row.group_key);
    if (!section) {
      const group = element("section");
      section = element("ul");
      group.append(element("h3", row.group_label), section);
      list.append(group);
      sections.set(row.group_key, section);
    }
    const selection = selectionFor(row);
    const control = selection ? element("button") : row.open_url ? element("a") : element("div");
    control.className = "cal-list-row";
    if (control instanceof HTMLButtonElement && selection) {
      control.type = "button";
      control.addEventListener("click", () => void controller.openBeside(selection, row.beside_source));
    } else if (control instanceof HTMLAnchorElement && row.open_url) control.href = row.open_url;
    control.append(
      element("strong", row.title),
      element("span", row.record_label),
      element("span", context(row, formatDay)),
    );
    const entry = element("li");
    entry.append(control);
    section.append(entry);
    rows.set(row.beside_source, entry);
  }

  function fetchPage(reset: boolean) {
    if (!reset && (pending || !cursor)) return pending?.result ?? Promise.resolve(false);
    pending?.controller.abort();
    const load = new AbortController();
    const { signal } = load;
    const current = scope;
    const before = reset ? null : cursor;
    list.setAttribute("aria-busy", "true");
    more.setAttribute("aria-disabled", "true");
    status.textContent = "Reading Calendar List…";
    const result = (async () => {
      try {
        let page = await readPage(current, before ? { cursor: before } : {}, signal);
        if (signal.aborted) return false;
        const restart = before !== null && page.kind === "scope_changed";
        if (restart) page = await readPage(current, {}, signal);
        if (signal.aborted) return false;
        if (page.kind !== "ready" || (before !== null && page.next_cursor === before)) {
          throw Error("Calendar List could not load");
        }
        if (reset || restart) clearRows();
        for (const row of page.items) appendRow(row);
        cursor = page.next_cursor;
        if (!cursor && document.activeElement === more) heading.focus({ preventScroll: true });
        more.hidden = !cursor;
        status.textContent = rows.size ? "" : "No open steps or upcoming critical dates.";
        updated(page.as_of);
        return true;
      } catch {
        if (!signal.aborted) status.textContent = "Calendar List could not load. Try again.";
        return false;
      } finally {
        if (pending?.controller === load) {
          pending = null;
          list.removeAttribute("aria-busy");
          more.removeAttribute("aria-disabled");
        }
      }
    })();
    pending = { controller: load, result };
    return result;
  }

  const rowOf = (key: string | null) => (key && rows.get(key)) || null;
  const controlOf = (row: HTMLLIElement | null) => row?.querySelector("button") ?? null;
  const controller = mountRecordPanel({
    host,
    panel,
    reopenButton,
    partner,
    phone: matchMedia(TOUCH_LAYOUT),
    onHistoryWrite,
    hostFor(url) {
      return { key: url.pathname + url.search, besideKinds: recordKinds.options };
    },
    renderHost(url) {
      const owner = owners.catch("both").parse(url.searchParams.get("owner"));
      const group = groups.catch("time").parse(url.searchParams.get("group"));
      if (rows.size || pending) {
        if (owner === scope.owner && group === scope.group) return;
      }
      scope = { owner, group };
      for (const button of filters.querySelectorAll("button[data-owner], button[data-group]")) {
        button.setAttribute(
          "aria-pressed",
          String(button.getAttribute("data-owner") === owner || button.getAttribute("data-group") === group),
        );
      }
      clearRows();
      more.hidden = true;
      void fetchPage(true);
    },
    capturePosition() {
      return {
        folds: [],
        loadedExtent: rows.size,
        scroll: { list: list.scrollTop, host: pageScroller()?.scrollTop ?? 0 },
      };
    },
    restorePosition(position) {
      const current = scope;
      function restore() {
        if (scope !== current || lifetime.signal.aborted) return;
        list.scrollTop = position.scroll.list ?? 0;
        const page = pageScroller();
        if (page) page.scrollTop = position.scroll.host ?? 0;
      }
      restore();
      if (position.loadedExtent <= rows.size) return;
      restoring = (async () => {
        await pending?.result;
        const takePage = createPageBudget();
        try {
          // eslint-disable-next-line no-restricted-syntax -- The shared read budget sets a limit of 100 pages.
          while (scope === current && !lifetime.signal.aborted && rows.size < position.loadedExtent && cursor) {
            takePage();
            if (!(await fetchPage(false))) break;
          }
        } catch {
          /* The loaded rows remain available when the old extent cannot be restored. */
        }
        restore();
      })();
    },
    focusTargets(returnKey) {
      const row = rowOf(returnKey);
      if (!row && returnKey && restoring) {
        void restoring.then(() => {
          if (document.activeElement === heading) controlOf(rowOf(returnKey))?.focus({ preventScroll: true });
        });
      }
      return { control: controlOf(row), row, heading };
    },
    editor: () => ({ kind: "clean" }),
    visitRequest: request,
    async read(selection, { signal }): Promise<PanelRead> {
      const { parent, source, item } = selection;
      if (item || !source || !sourceKinds.safeParse(source.kind).success || !z.guid().safeParse(source.id).success)
        return unavailable;
      const key = `${source.kind}:${source.id}`;
      const page = await readPage(scope, { source: key }, signal);
      if (page.kind !== "ready" || page.items.length !== 1) return unavailable;
      const [row] = page.items;
      if (!row) return unavailable;
      const actual = selectionFor(row);
      if (row.beside_source !== key || actual?.parent.kind !== parent.kind || actual.parent.id !== parent.id)
        return unavailable;
      return {
        kind: "ready",
        title: row.record_label,
        render(body) {
          body.append(element("h2", row.title), element("p", context(row, formatDay)));
          if (row.instruction && row.instruction !== row.title) body.append(element("p", row.instruction));
          if (row.open_url) {
            const anchor = element("a", `Open ${parent.kind}`);
            anchor.href = row.open_url;
            body.append(anchor);
          }
        },
      };
    },
  });

  filters.addEventListener(
    "click",
    (event) => {
      if (!(event.target instanceof HTMLButtonElement)) return;
      const { owner, group } = event.target.dataset;
      if ((!owner && !group) || event.target.getAttribute("aria-pressed") === "true") return;
      const url = new URL(location.href);
      for (const name of ["beside", "beside-source", "beside-item"]) url.searchParams.delete(name);
      if (owner) url.searchParams.set("owner", owner);
      if (group) url.searchParams.set("group", group);
      void controller.visitHost(url.pathname + url.search + url.hash);
    },
    listeners,
  );
  more.addEventListener("click", () => void fetchPage(false), listeners);
  panel.querySelector("header > button")?.addEventListener(
    "click",
    (event) => {
      const exact = panel.querySelector<HTMLAnchorElement>(".shared-record-panel-body > a");
      if (!exact) return;
      event.stopImmediatePropagation();
      location.assign(exact.href);
    },
    { ...listeners, capture: true },
  );

  function dispose() {
    filters.inert = true;
    lifetime.abort();
    pending?.controller.abort();
    list.removeAttribute("aria-busy");
    more.removeAttribute("aria-disabled");
    more.hidden = true;
    clearRows();
    controller.dispose();
  }
  window.addEventListener("doctorcre-session-invalidated", dispose, { ...listeners, once: true });
  filters.inert = false;
  return { refresh: () => fetchPage(true), dispose };
}
