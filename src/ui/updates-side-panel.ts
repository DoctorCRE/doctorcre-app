import * as z from "zod";
import { createPageBudget } from "../../js/read-budget.mjs";
import { pageScroller, TOUCH_LAYOUT } from "../../js/touch-layout.js";
import { emailConversation } from "./deal-suggestion-email.ts";
import { type AskAction, savePartnerAsk } from "./home/dashboard-read.ts";
import { askResultUrl, askStepUrl, object, type PartnerAsk, parseEngineDashboardCard } from "./home/inbox.tsx";
import { mountRecordPanel, type PanelRead, type PanelSelection } from "./record-panel.ts";

type RequestJson = (path: string, init?: RequestInit) => Promise<unknown>;
type Options = {
  partner: string;
  request: RequestJson;
  visitRequest?: (path: string, init: RequestInit) => Promise<Response>;
  renderHost(url: URL): void;
  refresh(): Promise<void>;
  restoreExtent(extent: number): Promise<void>;
  onSessionEnd(callback: () => void): void;
};

const deal = z.object({
  deal_id: z.string(),
  name: z.string(),
  phase: z.string().nullish(),
  owner: z.string().nullish(),
});
const recordKinds = ["deal", "lead", "client", "vendor"] as const;
const recordRoutes = new Map<string, [PanelSelection["parent"]["kind"], string]>([
  ["/deals", ["deal", "deal"]],
  ["/leads", ["lead", "lead"]],
  ["/clients", ["client", "record"]],
  ["/vendors", ["vendor", "record"]],
]);
const sourceScope = { home_update: null, tour_feedback: "tour_feedback", partner_change: "partner" } as const;
const listedSource = (kind: string): kind is keyof typeof sourceScope => Object.hasOwn(sourceScope, kind);

function selectionFor(kind: string, id: string, href: string): PanelSelection | null {
  if (!href.startsWith("/") || href.startsWith("//")) return null;
  const { pathname, searchParams } = new URL(href, location.origin);
  if (searchParams.has("proposal")) return null;
  const route = recordRoutes.get(pathname);
  const vendor =
    pathname === "/relationships" && kind === "partner_ask"
      ? /^party:(.+)$/.exec(searchParams.get("node") ?? "")?.[1]
      : undefined;
  const parentId = route ? searchParams.get(route[1]) : vendor;
  if (!parentId) return null;
  const parent = { kind: route ? route[0] : ("vendor" as const), id: parentId };
  const source = { kind, id: kind === "partner_change" ? id.replace(/^activity:/, "") : id };
  const items = [
    ["email", "email"],
    ["activity", "activity"],
    ["step", "next_step"],
    ["property", "property"],
    ["todo", "checklist_item"],
  ] as const;
  for (const [query, itemKind] of items) {
    const itemId = searchParams.get(query);
    if (itemId) return { parent, source, item: { kind: itemKind, id: itemId } };
  }
  return { parent, source };
}

function sameSelection(selected: PanelSelection, exact: PanelSelection | null) {
  return (
    exact &&
    selected.parent.kind === exact.parent.kind &&
    selected.parent.id === exact.parent.id &&
    selected.source?.kind === exact.source?.kind &&
    selected.source?.id === exact.source?.id &&
    selected.item?.kind === exact.item?.kind &&
    selected.item?.id === exact.item?.id
  );
}

const unavailable = { kind: "unavailable" } as const;
const missing = (error: unknown) => object(error) && error.status === 404;

async function findSource(
  request: RequestJson,
  kind: keyof typeof sourceScope,
  id: string,
  signal: AbortSignal,
  quiet: boolean,
) {
  const scope = sourceScope[kind];
  const path = scope === "partner" ? "/api/engine/updates/changes" : "/api/engine/updates";
  const field = scope === "partner" ? "changes" : "updates";
  const idField = scope === "partner" ? "id" : "source_id";
  const query = new URLSearchParams(
    scope === "partner" ? (quiet ? undefined : { scope }) : scope ? { tab: scope } : undefined,
  );
  const takePage = createPageBudget();
  // eslint-disable-next-line no-restricted-syntax -- The shared read budget stops after at most 100 pages.
  for (;;) {
    takePage();
    const page = await request(`${path}${query.size ? `?${query}` : ""}`, { signal });
    if (!object(page) || !Array.isArray(page[field])) throw Error("Updates source unavailable");
    const source: unknown = page[field].find((row: unknown) => object(row) && row[idField] === id);
    if (object(source)) return source;
    const cursor = page.next_before;
    if (cursor == null) return null;
    if (typeof cursor !== "string" || !cursor || cursor === query.get("before"))
      throw Error("Updates cursor did not advance");
    query.set("before", cursor);
  }
}

function addText(body: HTMLElement, value: unknown, tag = "p") {
  if (typeof value !== "string" || !value) return;
  const line = document.createElement(tag);
  line.textContent = value;
  body.append(line);
}

function link(body: HTMLElement, href: string, text: string) {
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.textContent = text;
  body.append(anchor);
}

function control(text: string, run: () => void) {
  const button = document.createElement("button");
  button.className = "btn";
  button.type = "button";
  button.textContent = text;
  button.addEventListener("click", run);
  return button;
}

type RecordAsk = Exclude<PartnerAsk, { proposalHref: string }>;

function askLabel(ask: RecordAsk) {
  const selected = ask.resolution ?? ask.source;
  return selected.kind === "reply"
    ? "Open reply"
    : selected.kind === "step"
      ? "Open step"
      : selected.kind === "note"
        ? "Open source note"
        : "Open assigned step";
}

export function mountUpdatesPanel({
  partner,
  request,
  visitRequest,
  renderHost,
  refresh,
  restoreExtent,
  onSessionEnd,
}: Options) {
  const main = document.getElementById("main");
  const panel = document.getElementById("updateRecord");
  const reopen = document.getElementById("reopenUpdate");
  const heading = document.getElementById("pageTitle");
  const feed = document.getElementById("feedList");
  const activity = document.getElementById("activityList");
  if (
    !main ||
    !(panel instanceof HTMLDialogElement) ||
    !(reopen instanceof HTMLButtonElement) ||
    !heading ||
    !feed ||
    !activity
  ) {
    throw Error("Updates panel is unavailable");
  }
  const feedList = feed;
  const activityList = activity;
  let saving = false;
  let askDraft: HTMLTextAreaElement | null = null;
  let currentHost = new URL(location.href);
  let restoring: { href: string; extent: number; done: Promise<void> } | null = null;
  const rowOf = (id: string | null) => (id ? main.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`) : null);
  const extent = () => feedList.querySelectorAll(".update-row[data-row]").length;

  function renderAsk(body: HTMLElement, title: string, ask: RecordAsk, signal: AbortSignal) {
    const chosen = ask.resolution ?? ask.source;
    const href = askResultUrl(ask.target, chosen);
    body.replaceChildren();
    addText(body, title);
    link(body, href, askLabel(ask));
    if (ask.resolution) {
      addText(body, ask.resolution.kind === "reply" ? "Reply saved." : "Step saved.");
      link(body, askResultUrl(ask.target, ask.source), "Open source note");
      return;
    }
    if (ask.source.kind !== "note") return;
    const actions = document.createElement("div");
    actions.className = "update-panel-actions";
    body.append(actions);
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    body.append(status);

    const edit = (kind: "reply" | "make-step") => {
      actions.hidden = true;
      const form = document.createElement("form");
      const textLabel = document.createElement("label");
      textLabel.textContent = kind === "reply" ? "Reply" : "Step";
      const text = document.createElement("textarea");
      text.required = true;
      text.maxLength = 10_000;
      textLabel.append(text);
      form.append(textLabel);
      const date = document.createElement("input");
      date.type = "date";
      if (kind === "make-step") {
        const dateLabel = document.createElement("label");
        dateLabel.textContent = "Due date";
        date.required = true;
        dateLabel.append(date);
        form.append(dateLabel);
      }
      const submit = control(kind === "reply" ? "Save reply" : "Save step", () => {});
      submit.type = "submit";
      const cancel = control("Cancel", () => {
        if (saving) return;
        askDraft = null;
        form.remove();
        status.replaceChildren();
        actions.hidden = false;
        actions.querySelector("button")?.focus();
        controller.refreshEditor();
      });
      form.append(submit, cancel);
      body.append(form);
      askDraft = text;
      text.focus();
      let attempt: { fingerprint: string; key: string } | null = null;
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (saving || !text.value.trim()) return;
        const action: AskAction =
          kind === "reply"
            ? { kind, summary: text.value.trim() }
            : { kind, what: text.value.trim(), due_on: date.value };
        const fingerprint = JSON.stringify(action);
        if (attempt?.fingerprint !== fingerprint) attempt = { fingerprint, key: crypto.randomUUID() };
        saving = true;
        submit.disabled = cancel.disabled = text.readOnly = date.disabled = true;
        status.replaceChildren();
        controller.refreshEditor();
        try {
          const answer = await savePartnerAsk(ask, action, attempt.key);
          if (signal.aborted) return;
          attempt = null;
          if (answer.kind === "open-step") {
            status.textContent = "You already have an open step on this record. ";
            link(status, askStepUrl(ask.target, answer.nextStepId), "Open existing step");
            return;
          }
          if (answer.kind !== "resolved") throw Error("The change couldn’t be confirmed.");
          askDraft = null;
          const updated = {
            ...ask,
            resolution: answer.receipt.resolution,
            first_read_at: answer.receipt.first_read_at,
          };
          renderAsk(body, title, updated, signal);
          body.querySelector("a")?.focus();
          const exact = selectionFor("partner_ask", ask.id, askResultUrl(ask.target, answer.receipt.resolution));
          saving = false;
          if (exact) await controller.openBeside(exact, ask.id);
          await refresh();
        } catch (error) {
          if (!signal.aborted)
            status.textContent = error instanceof Error ? error.message : "The change couldn’t be confirmed.";
        } finally {
          saving = false;
          submit.disabled = cancel.disabled = text.readOnly = date.disabled = false;
          controller.refreshEditor();
        }
      });
    };
    actions.append(
      control("Reply", () => edit("reply")),
      control("Make it my step", () => edit("make-step")),
    );
  }

  async function readRecord(selection: PanelSelection, { signal }: { signal: AbortSignal }): Promise<PanelRead> {
    askDraft = null;
    const { parent, source, item } = selection;
    try {
      if (source?.kind === "partner_ask") {
        if (!z.uuid().safeParse(source.id).success) return unavailable;
        const id = `partner_ask:${source.id}`;
        const raw = await request(`/api/engine/home/cards/${id}`, { signal });
        const card = parseEngineDashboardCard(raw, {});
        const ask = card.partnerAsk;
        if (!ask || "proposalHref" in ask || card.item_id !== id || !object(raw)) return unavailable;
        const href = askResultUrl(ask.target, ask.resolution ?? ask.source);
        if (!sameSelection(selection, selectionFor(source.kind, source.id, href))) return unavailable;
        const title = card.context_label ?? "Partner ask";
        const words = typeof raw.title === "string" ? raw.title : "Partner ask";
        return { kind: "ready", title, render: (body) => renderAsk(body, words, ask, signal) };
      }
      if (source?.kind === "filing") {
        const day = currentHost.searchParams.get("day");
        if (!day || parent.kind !== "deal" || item?.kind !== "email") return unavailable;
        const page = await request(`/api/engine/updates/filings?${new URLSearchParams({ day })}`, { signal });
        if (!object(page) || !Array.isArray(page.filings)) throw Error("Filings unavailable");
        const row: unknown = page.filings.find((one: unknown) => object(one) && one.change_id === source.id);
        if (
          !object(row) ||
          typeof row.open_url !== "string" ||
          row.deal_id !== parent.id ||
          row.activity_id !== item.id ||
          !sameSelection(selection, selectionFor(source.kind, source.id, row.open_url))
        )
          return unavailable;
        const { open_url: href } = row;
        const emails = emailConversation(
          await request(`/api/engine/deals/${encodeURIComponent(parent.id)}/emails/${encodeURIComponent(item.id)}`, {
            signal,
          }),
        );
        const target = emails.find(({ id }) => id === item.id);
        if (!target) return unavailable;
        return {
          kind: "ready",
          title: typeof row.subject === "string" && row.subject ? row.subject : "Email filing",
          render(body) {
            addText(body, row.deal_name);
            link(body, href, "Open filing review");
            for (const message of emails) {
              addText(body, `From ${message.sender} · ${message.sent}`, "h2");
              for (const paragraph of message.paragraphs) addText(body, paragraph);
              if (message.earlier.length) {
                const earlier = document.createElement("details");
                addText(earlier, "Show earlier text", "summary");
                for (const paragraph of message.earlier) addText(earlier, paragraph);
                body.append(earlier);
              }
            }
          },
        };
      }
      if (!source || !listedSource(source.kind)) return unavailable;
      const kind = source.kind;
      const row = await findSource(
        request,
        kind,
        source.id,
        signal,
        currentHost.searchParams.get("updates") === "quiet",
      );
      if (
        !row ||
        typeof row.open_url !== "string" ||
        !sameSelection(selection, selectionFor(source.kind, source.id, row.open_url))
      )
        return unavailable;
      const href = row.open_url;
      if (kind === "home_update" && (row.kind === "partner_ask" || row.kind_label === "Tour feedback"))
        return unavailable;
      if (parent.kind !== "deal") {
        if (kind !== "partner_change" || typeof row.record !== "string") return unavailable;
        return {
          kind: "ready",
          title: row.record,
          render(body) {
            addText(body, row.what);
            link(body, href, "Open record");
          },
        };
      }
      const answer = await request(`/api/engine/deals/${encodeURIComponent(parent.id)}`, { signal });
      const record = deal.safeParse(answer);
      if (!record.success || record.data.deal_id !== parent.id) return unavailable;
      return {
        kind: "ready",
        title: record.data.name,
        render(body) {
          addText(body, [record.data.phase, record.data.owner].filter(Boolean).join(" · "));
          if (kind === "home_update") {
            addText(body, row.why || row.title || row.context_label);
            link(
              body,
              href,
              typeof row.primary_action === "string" && row.primary_action ? row.primary_action : "Open deal",
            );
          } else {
            addText(body, kind === "partner_change" ? row.what : (row.why ?? row.title));
            link(body, href, kind === "tour_feedback" ? "Review feedback" : "Open record");
          }
        },
      };
    } catch (error) {
      if (missing(error)) return unavailable;
      throw error;
    }
  }

  const controller = mountRecordPanel({
    host: main,
    panel,
    reopenButton: reopen,
    partner,
    phone: matchMedia(TOUCH_LAYOUT),
    hostFor(url) {
      return { key: url.pathname + url.searchParams.toString(), besideKinds: recordKinds };
    },
    renderHost(url) {
      currentHost = url;
      renderHost(url);
    },
    capturePosition() {
      return {
        folds: [],
        loadedExtent: extent(),
        scroll: {
          host: pageScroller()?.scrollTop ?? 0,
          feed: feedList.scrollTop,
          activity: activityList.scrollTop,
        },
      };
    },
    restorePosition(position) {
      const current = currentHost.href;
      function restore() {
        if (currentHost.href !== current) return;
        const host = pageScroller();
        if (host) host.scrollTop = position.scroll.host ?? 0;
        feedList.scrollTop = position.scroll.feed ?? 0;
        activityList.scrollTop = position.scroll.activity ?? 0;
      }
      restore();
      if (position.loadedExtent <= extent()) return;
      if (restoring?.href === current && restoring.extent >= position.loadedExtent) {
        void restoring.done.then(restore);
        return;
      }
      const done = restoreExtent(position.loadedExtent).then(restore);
      const active = { href: current, extent: position.loadedExtent, done };
      restoring = active;
      void done.finally(() => {
        if (restoring === active) restoring = null;
      });
    },
    focusTargets(returnKey) {
      const row = rowOf(returnKey);
      if (!row && returnKey && restoring?.href === currentHost.href) {
        const current = currentHost.href;
        void restoring.done.then(() => {
          if (currentHost.href === current && document.activeElement === heading) {
            rowOf(returnKey)?.querySelector<HTMLElement>(".row-toggle")?.focus({ preventScroll: true });
          }
        });
      }
      return { control: row?.querySelector<HTMLElement>(".row-toggle") ?? null, row, heading };
    },
    editor() {
      if (saving) return { kind: "saving" };
      if (!askDraft?.isConnected || !askDraft.value) return { kind: "clean" };
      const focus = askDraft;
      return {
        kind: "dirty",
        focus,
        confirmDiscard: () => {
          if (!window.confirm("Discard your unsaved changes?")) return false;
          focus.value = "";
          return true;
        },
      };
    },
    ...(visitRequest ? { visitRequest } : {}),
    read: readRecord,
  });

  // Shared expansion knows the parent. Updates carries the exact nested destination.
  const openPage = panel.querySelector("header > button");
  openPage?.addEventListener(
    "click",
    (event) => {
      const exact = panel.querySelector<HTMLAnchorElement>(".shared-record-panel-body > a");
      if (!exact) return;
      event.stopImmediatePropagation();
      if (saving || (askDraft?.value && !window.confirm("Discard your unsaved changes?"))) return;
      if (askDraft) askDraft.value = "";
      controller.refreshEditor();
      location.assign(exact.href);
    },
    { capture: true },
  );
  onSessionEnd(() => controller.setPartner(null));
  return {
    canOpen: (kind: string, id: string, href: string) => selectionFor(kind, id, href) !== null,
    visit(url: URL) {
      return controller.visitHost(url.pathname + url.search + url.hash);
    },
    open(kind: string, id: string, href: string) {
      const exact = selectionFor(kind, id, href);
      if (!exact) return false;
      void controller.openBeside(exact, id);
      return true;
    },
  };
}
