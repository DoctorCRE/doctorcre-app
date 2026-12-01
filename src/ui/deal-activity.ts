import { z } from "zod";
import { buildDocQuoteHref, type EmailQuoteSelection, extractEmailQuote } from "./home/email-quote.ts";
import type { EmailThread } from "./home/email-thread.ts";
import { mapConversationParagraphs, sourceExcerptText } from "./home/source-excerpt.ts";
import { filedSendOutcomeHtml } from "./send-outcome.ts";

export type ActivityPorts = {
  businessDay: (when: Date) => string;
  compareInstants: (left: string, right: string) => number;
  escapeText: (value: unknown) => string;
  emailSubject: (subject: unknown) => string;
  calendarDay: (when: unknown) => string | null;
  changeText: (event: { verb?: string; field?: string; new_value?: unknown }, planTours: boolean) => string;
  dateCaption: (day: string) => string;
  importedHistoryEntries: (history: unknown) => ReadonlyArray<{
    id: string;
    when: string;
    actor: string;
    action: string;
    facts: string;
  }>;
  timelineActor: (actor: unknown) => string;
  sourceTime: (when: string, now?: Date) => string;
  noteText: (value: unknown) => string;
};

type EmailFold = (body: string, sender: string | null) => { text: string };

type ActivityItem = {
  id: string;
  key: string;
  filter: string;
  when: string;
  who: string;
  title: string;
  /** Authorized saved email summary for Overview Communication; falls back to `title` when absent. */
  summary?: string;
  /** The whole text the open item shows: its first line heads it, the rest is its body. */
  text: string;
  /** A filed email, opened as its conversation. */
  email?: string;
  sendMark?: string;
  /** A finished tour's visited properties. */
  properties?: string[];
  /** An activity whose deal attribution the open item can show. */
  activity?: string;
  day: string;
  caption: string;
};

type ItemFacts = Pick<ActivityItem, "id" | "filter" | "who" | "title"> &
  Partial<Pick<ActivityItem, "summary" | "text" | "email" | "sendMark" | "properties" | "activity">> & {
    when: unknown;
  };

const CALLS = new Set(["call", "meeting", "tour"]);
const ENDED_STEPS = new Map([
  ["done", "Done"],
  ["cancelled", "Cancelled"],
  ["expired", "Expired"],
]);
const FILTERS = [
  ["all", "All"],
  ["emails", "Emails"],
  ["notes", "Notes"],
  ["calls", "Calls and meetings"],
  ["documents", "Documents"],
  ["changes", "Changes"],
] as const;
const EMPTY_LINE = new Map([
  ["all", "Nothing recorded yet."],
  ["emails", "No emails."],
  ["notes", "No notes."],
  ["calls", "No calls or meetings."],
  ["documents", "No documents."],
  ["changes", "No changes."],
]);

const plainEmail: EmailFold = (body) => ({ text: body });
const activityOf = (id: unknown) => (typeof id === "string" && id ? { activity: id } : {});

function propertyLine(property: Record<string, unknown>): string[] {
  const address = text(property.address);
  const name = text(property.name);
  return address ? [name ? `${name}, ${address}` : address] : [];
}
const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function record(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function rows(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = record(item);
    return row ? [row] : [];
  });
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function values(list: readonly Record<string, unknown>[], key: string): Set<string> {
  return new Set(
    list.flatMap((item) => {
      const value = text(item[key]);
      return value ? [value] : [];
    }),
  );
}

const knownFilter = (filter: string | undefined): string =>
  filter && FILTERS.some(([id]) => id === filter) ? filter : "all";

function weekStart(day: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

function monthName(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
}

export function activityGroupLabel(day: string, now: Date, ports: ActivityPorts): string {
  if (!day) return "Date not recorded";
  const today = ports.businessDay(now);
  if (weekStart(day) === weekStart(today)) return "This week";
  const [year, month] = day.split("-");
  const [nowYear, nowMonth] = today.split("-");
  if (year && month && year === nowYear && month === nowMonth) return `Earlier in ${monthName(day)}`;
  return !year || year === nowYear ? monthName(day) : `${monthName(day)} ${year}`;
}

function stamped(
  when: unknown,
  now: Date,
  ports: ActivityPorts,
): { when: string; day: string; caption: string } | null {
  if (!ports.calendarDay(when)) return null;
  const value = text(when);
  if (!value) return null;
  const dateOnly = value.length === 10;
  const instant = new Date(dateOnly ? `${value}T12:00:00Z` : value);
  if (!Number.isFinite(instant.getTime())) return null;
  return {
    when: value,
    day: dateOnly ? value : ports.businessDay(instant),
    caption: dateOnly ? ports.dateCaption(value) : ports.sourceTime(value, now),
  };
}

function sameDocument(event: Record<string, unknown>, ids: Set<string>, names: Set<string>): boolean {
  const activityId = text(event.activity_id);
  if (activityId && ids.has(activityId)) return true;
  const field = `${text(event.verb) ?? ""} ${text(event.field) ?? ""}`;
  if (!/document|attachment/i.test(field)) return false;
  const value = record(event.new_value);
  const name = value ? text(value.name) || text(value.filename) : text(event.new_value);
  return name !== null && names.has(name);
}

function push(items: ActivityItem[], row: ItemFacts, now: Date, ports: ActivityPorts, undated = false): void {
  const title = oneLine(row.title);
  if (!title) return;
  const stamp = stamped(row.when, now, ports) ?? (undated ? { when: "", day: "", caption: "Date not recorded" } : null);
  if (!stamp) return;
  const key = `${row.filter}:${row.id || items.length}`;
  items.push({ ...row, ...stamp, key, title, text: row.text?.trim() || row.title.trim() });
}

export function activityItems(
  detail: unknown,
  options: { planTours?: boolean; now?: Date; fold?: EmailFold; ports: ActivityPorts },
): ActivityItem[] {
  const source = record(detail) ?? {};
  const now = options.now ?? new Date();
  const fold = options.fold ?? plainEmail;
  const { ports } = options;
  const planTours = options.planTours ?? false;
  const notes = rows(source.thread);
  const noteIds = values(notes, "id");
  const correspondence = rows(source.correspondence);
  const correspondenceIds = values(correspondence, "activity_id");
  const activities = rows(source.activities);
  const activityIds = values(activities, "id");
  const activityActors = new Map(
    activities.flatMap((activity) => {
      const id = text(activity.id);
      return id && activity.actor !== undefined ? [[id, activity.actor] as const] : [];
    }),
  );
  const activitySummaries = new Map(
    activities.flatMap((activity) => {
      const id = text(activity.id);
      return id ? [[id, ports.noteText(activity.summary)] as const] : [];
    }),
  );
  const documents = rows(source.documents);
  const documentIds = values(documents, "id");
  const documentNames = values(documents, "name");
  const items: ActivityItem[] = [];
  for (const note of notes) {
    push(
      items,
      {
        id: text(note.id) ?? "",
        filter: "notes",
        when: note.created_at ?? note.at ?? note.recorded_at,
        who: ports.timelineActor(note.actor),
        title: ports.noteText(note.text),
        ...activityOf(note.id),
      },
      now,
      ports,
      true,
    );
  }
  const seenCorrespondence = new Set<string>();
  for (const entry of correspondence) {
    const kind = text(entry.kind);
    const meeting = kind === "meeting";
    if (!meeting && kind !== "email") continue;
    const id = text(entry.activity_id) ?? "";
    if (id && seenCorrespondence.has(id)) continue;
    if (id) seenCorrespondence.add(id);
    const title = meeting ? text(entry.title)?.trim() || "Untitled meeting" : ports.emailSubject(entry.subject);
    const summary = oneLine((meeting ? activitySummaries.get(id) || text(entry.summary) : text(entry.summary)) ?? "");
    const visited = planTours && meeting ? rows(entry.properties).flatMap(propertyLine) : [];
    push(
      items,
      {
        id,
        filter: meeting ? "calls" : "emails",
        when: entry.happened_at,
        who: meeting
          ? id && activityActors.has(id)
            ? ports.timelineActor(activityActors.get(id))
            : ""
          : text(entry.sender_name) || text(entry.sender) || "Unknown sender",
        title,
        ...(summary ? { summary } : {}),
        ...activityOf(id),
        ...(meeting
          ? { text: [title, activitySummaries.get(id)].filter(Boolean).join("\n") }
          : { email: id, sendMark: filedSendOutcomeHtml(entry.send_outcome, id) }),
        ...(visited.length ? { properties: visited } : {}),
      },
      now,
      ports,
    );
  }
  const seenActivities = new Set<string>();
  for (const activity of activities) {
    const id = text(activity.id) ?? "";
    if (id && (correspondenceIds.has(id) || noteIds.has(id) || seenActivities.has(id))) continue;
    if (id) seenActivities.add(id);
    const raw = ports.noteText(activity.summary).trim() || ports.noteText(activity.detail);
    const email = text(activity.kind) === "email";
    const sender = text(activity.sender_name)?.trim() || text(activity.sender)?.trim() || null;
    const cleaned = email && raw ? fold(raw, sender).text : raw;
    const kind = text(activity.kind);
    push(
      items,
      {
        id,
        filter: email ? "emails" : kind && CALLS.has(kind) ? "calls" : "changes",
        when: activity.occurred_at,
        who: email ? sender || ports.timelineActor(activity.actor) : ports.timelineActor(activity.actor),
        title: cleaned,
        ...activityOf(id),
      },
      now,
      ports,
    );
  }
  for (const file of documents) {
    const name = text(file.name);
    if (!name) continue;
    push(
      items,
      {
        id: text(file.id) ?? "",
        filter: "documents",
        when: file.prepared_at,
        who: ports.timelineActor(file.actor),
        title: name,
      },
      now,
      ports,
    );
  }
  for (const step of rows(source.next_actions)) {
    const status = ENDED_STEPS.get(text(step.status) ?? "");
    const name = text(step.title) || text(step.description);
    if (!status || !name) continue;
    const due = text(step.due_on);
    const updated = text(step.updated_at);
    const dueLabel = updated && due && ports.calendarDay(due) ? `Due ${ports.dateCaption(due)}` : "";
    push(
      items,
      {
        id: text(step.id) ?? "",
        filter: "changes",
        when: step.updated_at ?? step.due_on,
        who: ports.timelineActor(step.actor),
        title: [name, status, dueLabel].filter(Boolean).join(" · "),
      },
      now,
      ports,
    );
  }
  for (const event of rows(source.history)) {
    const activityId = text(event.activity_id);
    if (
      (activityId && (noteIds.has(activityId) || correspondenceIds.has(activityId) || activityIds.has(activityId))) ||
      sameDocument(event, documentIds, documentNames)
    )
      continue;
    const note = text(event.field) === "note";
    const verb = text(event.verb);
    const field = text(event.field);
    push(
      items,
      {
        id: text(event.id) ?? "",
        filter: note ? "notes" : "changes",
        when: event.recorded_at,
        who: ports.timelineActor(event.actor),
        title: note
          ? ports.noteText(event.new_value)
          : ports.changeText(
              { ...(verb ? { verb } : {}), ...(field ? { field } : {}), new_value: event.new_value },
              planTours,
            ),
      },
      now,
      ports,
    );
  }
  for (const event of ports.importedHistoryEntries(source.imported_deal_history)) {
    const facts = event.facts ? event.facts.split("\n") : [];
    push(
      items,
      {
        id: event.id,
        filter: "changes",
        when: event.when,
        who: event.actor,
        title: [event.action, ...facts].filter(Boolean).join(" · "),
        text: [event.action, ...facts].filter(Boolean).join("\n"),
      },
      now,
      ports,
    );
  }
  return items.sort((left, right) => right.day.localeCompare(left.day) || ports.compareInstants(left.when, right.when));
}

function groups(items: ActivityItem[], now: Date, ports: ActivityPorts): { label: string; items: ActivityItem[] }[] {
  const grouped: { label: string; items: ActivityItem[] }[] = [];
  for (const item of items) {
    const label = activityGroupLabel(item.day, now, ports);
    const last = grouped.at(-1);
    if (last?.label === label) last.items.push(item);
    else grouped.push({ label, items: [item] });
  }
  return grouped;
}

export function showActivityFilter(root: ParentNode, filter: string): string {
  const chosen = knownFilter(filter);
  for (const chip of root.querySelectorAll<HTMLElement>("[data-activity-filter]")) {
    chip.setAttribute("aria-pressed", String(chip.dataset.activityFilter === chosen));
  }
  for (const row of root.querySelectorAll<HTMLElement>("[data-activity-kind]")) {
    row.hidden = chosen !== "all" && row.dataset.activityKind !== chosen;
  }
  for (const group of root.querySelectorAll<HTMLElement>("[data-activity-group]")) {
    group.hidden = ![...group.querySelectorAll<HTMLElement>("[data-activity-kind]")].some((row) => !row.hidden);
  }
  const empty = root.querySelector<HTMLElement>(".activity-empty");
  if (empty) {
    const any = [...root.querySelectorAll<HTMLElement>("[data-activity-kind]")].some((row) => !row.hidden);
    empty.hidden = any;
    if (!any && empty.dataset.waiting !== "true") empty.textContent = EMPTY_LINE.get(chosen) ?? "";
  }
  return chosen;
}

export function renderDealActivity(
  detail: unknown,
  options: {
    planTours?: boolean;
    now?: Date;
    fold?: EmailFold;
    filter?: string;
    note?: string;
    canNote?: boolean;
    link?: (text: string) => string;
    /** The key of the open item, if any. */
    open?: string | null;
    /** The open email's suggestions and conversation. */
    emailHtml?: (activityId: string) => string;
    ports: ActivityPorts;
  },
): { html: string; filter: string; open: string | null } {
  const now = options.now ?? new Date();
  const { ports } = options;
  const esc = ports.escapeText;
  const items = activityItems(detail, options);
  const opened = items.find((item) => item.key === options.open) ?? null;
  const selected = knownFilter(options.filter);
  const anyVisible = selected === "all" ? items.length > 0 : items.some((item) => item.filter === selected);
  const source = record(detail);
  const known = Array.isArray(source?.correspondence);
  const waiting = known ? rows(source?.email_follow_ups).filter((row) => row.kind === "file_to_deal").length : 0;
  const waitingLine =
    !items.length && waiting
      ? `No emails or meetings filed yet. ${waiting} email${waiting === 1 ? " is" : "s are"} waiting to be filed on Overview.`
      : "";
  const link = options.link ?? ((value: string) => esc(value));
  const note = options.note ?? "";
  const canNote = options.canNote ?? true;
  const body = groups(items, now, ports)
    .map((group) => {
      const groupHidden = !group.items.some((item) => selected === "all" || item.filter === selected);
      return `<section data-activity-group${groupHidden ? " hidden" : ""}><h3>${esc(group.label)}</h3><ol>${group.items
        .map((item) => {
          const who = item.who ? `<span>${esc(item.who)}</span>` : "";
          const when = item.caption ? `<span>${esc(item.caption)}</span>` : "";
          const meta = who && when ? `${who} · ${when}` : who || when;
          const hidden = selected !== "all" && item.filter !== selected;
          const current = item.key === opened?.key ? ' aria-current="true"' : "";
          return `<li class="activity-row" data-activity-kind="${item.filter}"${hidden ? " hidden" : ""}><button type="button" class="activity-open" data-activity-open="${esc(item.key)}"${current}><span class="activity-title">${esc(item.title)}</span><span class="activity-meta">${item.sendMark ?? ""}${meta}</span></button></li>`;
        })
        .join("")}</ol></section>`;
    })
    .join("");
  const emptyLine =
    known || items.length
      ? `<p class="activity-empty"${anyVisible ? " hidden" : ""}${waitingLine ? ' data-waiting="true"' : ""}>${esc(waitingLine || EMPTY_LINE.get(selected) || "")}</p>`
      : "";
  const pane = opened ? openItemHtml(opened, { esc, link, emailHtml: options.emailHtml ?? (() => "") }) : "";
  const html = `<div class="deal-activity" data-detail-read="activity"${opened ? " data-open" : ""}><div class="activity-side">
    <form id="activityNoteForm" class="activity-note"><label class="sr-only" for="activityNote">Note</label><textarea id="activityNote" name="text" rows="1" maxlength="10000" placeholder="Add a note"${canNote ? "" : " disabled"}>${esc(note)}</textarea><button class="btn" type="submit"${canNote ? "" : " disabled"}>Add note</button><p id="activityNoteStatus" role="status"></p></form>
    <div class="chip-bar" role="group" aria-label="Activity filter">${FILTERS.map(
      ([id, label]) =>
        `<button type="button" class="chip" data-activity-filter="${id}" aria-pressed="${selected === id}">${label}</button>`,
    ).join("")}</div>
    ${known ? "" : '<p>Emails and meetings unavailable.</p><button class="btn" type="button" data-refresh-detail>Retry emails and meetings</button>'}
    <div class="activity-list">${body}${emptyLine}</div></div>${pane}</div>`;
  return { html, filter: selected, open: opened?.key ?? null };
}

/** Overview's note box in main, kept separate from the Communication list on the right. */
export function renderOverviewNoteForm(options: {
  note?: string;
  canNote?: boolean;
  ports: Pick<ActivityPorts, "escapeText">;
}): string {
  const esc = options.ports.escapeText;
  const canNote = options.canNote ?? true;
  return `<form id="overviewNoteForm" class="activity-note deal-overview-note"><label class="sr-only" for="overviewNote">Deal note</label><textarea id="overviewNote" name="text" rows="1" maxlength="10000" placeholder="Add a note" data-detail-focus="overview-note"${canNote ? "" : " disabled"}>${esc(options.note ?? "")}</textarea><p id="overviewNoteStatus" role="status"></p></form>`;
}

/** Overview's Communication list: the newest eight deduplicated items, each opening on Activity. */
export function renderLatestActivity(
  detail: unknown,
  options: { planTours?: boolean; now?: Date; failed?: boolean; ports: ActivityPorts },
): string {
  const esc = options.ports.escapeText;
  const source = record(detail);
  const known = !options.failed && Array.isArray(source?.correspondence);
  const rows = activityItems(detail, options)
    .slice(0, 8)
    .map((item) => {
      const meta = [item.who, item.caption].filter(Boolean).map(esc).join(" · ");
      return `<li class="activity-row"><button type="button" class="activity-open" data-latest-activity="${esc(item.key)}"><span class="activity-title">${esc(item.summary || item.title)}</span><span class="activity-meta">${meta}</span></button></li>`;
    })
    .join("");
  const failed = known
    ? ""
    : '<div class="deal-comm-failed"><p role="status">Communication couldn’t be loaded.</p><button type="button" class="btn" data-refresh-detail>Retry</button></div>';
  const body = rows ? `${failed}<ol>${rows}</ol>` : failed || "<p>No activity yet</p>";
  return `<section class="deal-latest" aria-labelledby="deal-latest-heading"><header><h2 id="deal-latest-heading">Communication</h2><button type="button" class="btn btn-quiet" data-all-activity>All activity</button></header>${body}</section>`;
}

function openItemHtml(
  item: ActivityItem,
  {
    esc,
    link,
    emailHtml,
  }: { esc: (value: unknown) => string; link: (text: string) => string; emailHtml: (id: string) => string },
): string {
  const meta = [item.who, item.caption].filter(Boolean).map(esc).join(" · ");
  const doc = (question?: string) =>
    `/doc-chats?${new URLSearchParams({ email: item.email ?? "" })}${question ? `#${new URLSearchParams({ question })}` : ""}`;
  const actions = item.email
    ? `<a class="btn" href="${esc(doc("Draft a reply to this email."))}">Reply</a><a class="btn btn-quiet" href="${esc(doc())}">Ask Doc</a>`
    : "";
  // The heading is the text's first line, so the body never repeats it.
  const [heading = item.title, ...rest] = item.text.split("\n").filter((line) => line.trim());
  const body = item.email ? emailHtml(item.email) : rest.map((line) => `<p>${link(line)}</p>`).join("");
  const visited = item.properties
    ? `<ul class="activity-visited" aria-label="Visited properties">${item.properties.map((line) => `<li>${esc(line)}</li>`).join("")}</ul>`
    : "";
  const attribution = item.activity
    ? `<button type="button" class="btn btn-quiet" data-attribution-id="${esc(item.activity)}" aria-expanded="false">Show deal attribution</button>`
    : "";
  return `<section class="activity-pane" aria-labelledby="activityPaneTitle"><header class="activity-pane-head"><h3 id="activityPaneTitle" tabindex="-1">${esc(oneLine(heading))}</h3><div class="activity-pane-actions">${actions}<button type="button" class="btn btn-quiet" data-activity-close><span class="activity-close-wide">Close</span><span class="activity-close-narrow">Back</span></button></div></header>
    <p class="activity-meta">${item.sendMark ?? ""}${meta}</p><div class="activity-pane-body">${body}${visited}</div>${attribution}</section>`;
}

const findKind = z.enum(["email", "note", "call"]);
const findField = z.enum(["message", "earlier_text", "summary"]);
const findItem = z.object({ activity_id: z.guid(), kind: findKind, happened_at: z.iso.datetime() });
const findMatch = z.object({
  field: findField,
  occurrence: z.int().positive(),
  offset: z.int().nonnegative(),
  length: z.int().positive(),
  revision: z.string(),
});
const findPage = z.object({
  matches: z.array(findItem.extend({ excerpt: z.string(), match: findMatch })).max(20),
  next_cursor: z.string().nullable(),
});
const findSource = findItem.extend({
  fields: z.array(z.object({ field: findField, text: z.string(), revision: z.string() })),
});
const findThread = z.object({
  thread: z.array(
    findItem.pick({ activity_id: true, happened_at: true }).extend({
      sender_name: z.string().nullable(),
      body: z.string(),
      folded: z.string().nullable(),
    }),
  ),
});
const findLabel = { email: "Email", note: "Note", call: "Call" } as const;

type ActivityHit = z.infer<typeof findPage>["matches"][number];
type ExactActivity = z.infer<typeof findSource>;
type FindRead = (path: string, signal: AbortSignal) => Promise<unknown>;
type FindPorts = Pick<ActivityPorts, "escapeText" | "sourceTime">;

function exactActivityHtml(
  source: ExactActivity,
  hit: ActivityHit,
  messages: z.infer<typeof findThread>["thread"],
  { escapeText: esc, sourceTime }: FindPorts,
) {
  const field = source.fields.find(({ field }) => field === hit.match.field);
  let focused = false;
  const textHtml = (text: string, isTarget: boolean) => {
    if (!isTarget || field?.revision !== hit.match.revision || field.text !== text) return esc(text);
    // The engine counts Unicode code points. String.slice counts UTF-16 code units.
    const chars = Array.from(text);
    const { offset, length } = hit.match;
    if (offset + length > chars.length) return esc(text);
    focused = true;
    return (
      esc(chars.slice(0, offset).join("")) +
      `<mark tabindex="-1">${esc(chars.slice(offset, offset + length).join(""))}</mark>` +
      esc(chars.slice(offset + length).join(""))
    );
  };
  const changed = () => (focused ? "" : '<p role="status" tabindex="-1">This match changed since you searched.</p>');
  const heading = `<h3>${findLabel[source.kind]} · ${esc(sourceTime(source.happened_at))}</h3>`;
  if (source.kind !== "email") {
    const summary = textHtml(source.fields.find(({ field }) => field === "summary")?.text ?? "", true);
    return `${heading}${changed()}<p>${summary}</p>`;
  }
  const thread = messages
    .map((message) => {
      const target = message.activity_id === source.activity_id;
      const body = textHtml(message.body, target && hit.match.field === "message");
      const earlier = message.folded
        ? `<details${target && hit.match.field === "earlier_text" ? " open" : ""}><summary>Show earlier text</summary><p>${textHtml(message.folded, target && hit.match.field === "earlier_text")}</p></details>`
        : "";
      return `<article class="activity-message"><h4>
          From ${esc(message.sender_name || "an unknown sender")} · <time datetime="${esc(message.happened_at)}">${esc(sourceTime(message.happened_at))}</time>
          </h4>${target ? changed() : ""}<p>${body}</p>${earlier}</article>`;
    })
    .join("");
  return heading + thread;
}

export function openActivityFind({
  deal,
  read,
  ports,
  onClose,
}: {
  deal: string;
  read: FindRead;
  ports: FindPorts;
  onClose: (restore: boolean) => void;
}) {
  const dialog = document.createElement("dialog");
  dialog.className = "dialog activity-find";
  dialog.setAttribute("aria-labelledby", "activityFindTitle");
  dialog.innerHTML = `<header>
    <div><h2 id="activityFindTitle">Find in Activity</h2><button class="btn btn-quiet" type="button" data-find-back hidden>Back to results</button></div>
    <button class="btn btn-quiet" type="button" data-find-close>Close Find</button>
    </header>
    <div class="dialog-body">
      <div data-find-search>
        <form class="activity-find-form">
          <label for="activityFindQuery">Search emails, notes and calls</label>
          <input id="activityFindQuery" type="search" name="query" maxlength="120" required autofocus>
          <button class="btn" type="submit">Find</button>
        </form>
        <p role="status" data-find-status></p>
        <ol class="activity-find-results"></ol>
        <button class="btn btn-quiet" type="button" data-find-more hidden>More matches</button>
      </div>
      <div class="activity-find-source" hidden></div>
    </div>`;
  const search = dialog.querySelector<HTMLElement>("[data-find-search]");
  const form = dialog.querySelector("form");
  const query = dialog.querySelector("input");
  const status = dialog.querySelector("[data-find-status]");
  const results = dialog.querySelector("ol");
  const more = dialog.querySelector<HTMLButtonElement>("[data-find-more]");
  const back = dialog.querySelector<HTMLButtonElement>("[data-find-back]");
  const current = dialog.querySelector<HTMLElement>(".activity-find-source");
  if (!search || !form || !query || !status || !results || !more || !back || !current) return;
  const base = `/api/engine/deals/${encodeURIComponent(deal)}`;
  let pending: AbortController | undefined;
  let submitted = "";
  let cursor: string | null = null;
  let openedFrom: HTMLButtonElement | undefined;
  let resultsTop = 0;

  const esc = ports.escapeText;
  async function run<T>(operation: (signal: AbortSignal) => Promise<T>, apply: (value: T) => void, fail: () => void) {
    pending?.abort();
    const request = new AbortController();
    pending = request;
    try {
      const value = await operation(request.signal);
      if (!request.signal.aborted) apply(value);
    } catch {
      if (!request.signal.aborted) fail();
    } finally {
      if (pending === request) pending = undefined;
    }
  }

  const openHit = (hit: ActivityHit, button: HTMLButtonElement) => {
    openedFrom = button;
    resultsTop = dialog.scrollTop;
    search.hidden = true;
    current.hidden = false;
    back.hidden = false;
    if (pending) {
      status.textContent = "";
      more.hidden = cursor === null;
    }
    back.focus();
    current.innerHTML = '<p role="status">Opening the Activity item…</p>';
    const id = encodeURIComponent(hit.activity_id);
    void run(
      async (signal) => {
        const source = findSource.parse(await read(`${base}/activity/${id}`, signal));
        if (source.activity_id !== hit.activity_id || source.kind !== hit.kind)
          throw new Error("Unexpected Activity item");
        const messages =
          source.kind === "email" ? findThread.parse(await read(`${base}/emails/${id}`, signal)).thread : [];
        if (source.kind === "email" && !messages.some(({ activity_id }) => activity_id === source.activity_id))
          throw new Error("Email unavailable");
        return exactActivityHtml(source, hit, messages, ports);
      },
      (html) => {
        current.innerHTML = html;
        const target = current.querySelector<HTMLElement>('mark, [role="status"]');
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: "center" });
      },
      () => {
        current.innerHTML = '<p role="status">Couldn’t open this Activity item.</p>';
      },
    );
  };

  const loadMatches = (text: string, after: string | null) => {
    status.textContent = "Searching…";
    more.hidden = true;
    const params = new URLSearchParams({ query: text });
    if (after !== null) params.set("cursor", after);
    void run(
      async (signal) => findPage.parse(await read(`${base}/activity/find?${params}`, signal)),
      (page) => {
        cursor = page.next_cursor;
        more.hidden = cursor === null;
        const firstNew = results.childElementCount;
        for (const hit of page.matches) {
          const row = document.createElement("li");
          row.innerHTML = `<button class="activity-open" type="button"><span class="activity-meta">${findLabel[hit.kind]} · ${esc(ports.sourceTime(hit.happened_at))}${hit.match.occurrence > 1 ? ` · Match ${hit.match.occurrence}` : ""}</span><span>${esc(hit.excerpt)}</span></button>`;
          const button = row.querySelector("button");
          button?.addEventListener("click", () => openHit(hit, button));
          results.append(row);
        }
        status.textContent = results.childElementCount ? "" : "No matches in this deal’s Activity.";
        if (after !== null) (results.children[firstNew]?.querySelector("button") ?? query).focus();
      },
      () => {
        status.textContent = "Couldn’t search this deal’s Activity.";
        more.hidden = cursor === null;
      },
    );
  };

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = query.value.trim();
    if (!text) {
      status.textContent = "Enter a word or phrase to search.";
      return;
    }
    submitted = text;
    cursor = null;
    results.replaceChildren();
    loadMatches(submitted, null);
  });
  more.addEventListener("click", () => {
    if (cursor !== null) loadMatches(submitted, cursor);
  });
  back.addEventListener("click", () => {
    pending?.abort();
    current.replaceChildren();
    current.hidden = true;
    back.hidden = true;
    search.hidden = false;
    openedFrom?.focus({ preventScroll: true });
    dialog.scrollTop = resultsTop;
  });
  const active = document.activeElement;
  function close(restore = true) {
    pending?.abort();
    dialog.close();
    dialog.remove();
    if (restore && active instanceof HTMLElement) active.focus({ preventScroll: true });
    onClose(restore);
  }
  dialog.querySelector("[data-find-close]")?.addEventListener("click", () => close());
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  document.body.append(dialog);
  dialog.showModal();
  return () => close(false);
}

/** Wires HM11 text selection and Ask Doc quote handoff inside an authorized Deal Activity email pane. */
export function mountActivityEmailQuote(
  pane: HTMLElement,
  {
    dealId,
    emailId,
    subject,
    messages,
  }: {
    dealId: string;
    emailId: string;
    subject: string | null;
    messages: EmailThread["messages"];
  },
): { dispose(): void } {
  const threadHost = pane.querySelector<HTMLElement>("[data-activity-thread]");
  const bodyHost = pane.querySelector<HTMLElement>(".activity-pane-body");
  if (!threadHost || !bodyHost || !messages.length) return { dispose() {} };

  const reviewHref = `/deals?${new URLSearchParams({ deal: dealId, tab: "activity", email: emailId })}`;
  let toolbar: HTMLElement | null = null;

  function dismiss() {
    toolbar?.remove();
    toolbar = null;
  }

  function show(quote: EmailQuoteSelection) {
    dismiss();
    const section = document.createElement("section");
    section.className = "activity-quote-toolbar";
    section.setAttribute("aria-label", "Selected email quote");
    section.addEventListener("mousedown", (event) => event.preventDefault());

    const label = document.createElement("p");
    label.className = "activity-quote-toolbar-label";
    label.textContent = `Selected from ${quote.sender || "this email"}`;

    const excerpt = document.createElement("blockquote");
    excerpt.textContent = sourceExcerptText(quote.quote);

    const actions = document.createElement("div");
    actions.className = "activity-quote-actions";

    const askLink = document.createElement("a");
    askLink.className = "btn";
    askLink.href = buildDocQuoteHref(quote);
    askLink.textContent = "Ask Doc about this";

    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "btn";
    clear.textContent = "Clear";
    clear.addEventListener("click", () => {
      dismiss();
      window.getSelection()?.removeAllRanges();
    });

    actions.append(askLink, clear);
    section.append(label, excerpt, actions);
    bodyHost?.append(section);
    toolbar = section;
  }

  function extract() {
    return extractEmailQuote(window.getSelection(), threadHost, messages, {
      subject,
      dealId,
      reviewHref,
      mapSource: mapConversationParagraphs,
    });
  }

  const onSelectionChange = () => {
    const extracted = extract();
    if (extracted) {
      show(extracted);
      return;
    }
    if (toolbar?.contains(document.activeElement)) return;
    const anchor = window.getSelection()?.anchorNode;
    if (anchor && toolbar?.contains(anchor)) return;
    dismiss();
  };

  const onCapture = () => {
    const extracted = extract();
    if (extracted) show(extracted);
  };

  const onPointerDown = (event: PointerEvent) => {
    const target = event.target instanceof Node ? event.target : null;
    if (!target || toolbar?.contains(target) || threadHost.contains(target)) return;
    dismiss();
  };

  document.addEventListener("selectionchange", onSelectionChange);
  document.addEventListener("pointerdown", onPointerDown);
  threadHost.addEventListener("mouseup", onCapture);
  threadHost.addEventListener("keyup", onCapture);
  threadHost.addEventListener("touchend", onCapture);

  return {
    dispose() {
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("pointerdown", onPointerDown);
      threadHost.removeEventListener("mouseup", onCapture);
      threadHost.removeEventListener("keyup", onCapture);
      threadHost.removeEventListener("touchend", onCapture);
      dismiss();
    },
  };
}
