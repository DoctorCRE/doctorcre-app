type Status = "complete" | "received" | "not_recorded" | "due" | "overdue" | "upcoming" | "skipped";
type Todo = {
  id: string;
  label: string;
  status: Status;
  due_on?: string | null;
  evidence_ref?: string | null;
  position?: number;
};
type Phase = { slug: string; label: string };
type Place = "done" | "current" | "ahead";
export type PathView = {
  phases: readonly Phase[];
  current: string | null;
  checklist: unknown;
  showTodos?: boolean;
  today: string;
  canMove: boolean;
  focusedItem: string | null;
};

const STATUSES = new Set<unknown>(["complete", "received", "not_recorded", "due", "overdue", "upcoming", "skipped"]);
const FINISHED = new Set<Status>(["complete", "received"]);
const esc = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isTodo = (v: unknown): v is Todo =>
  record(v) && typeof v.id === "string" && typeof v.label === "string" && STATUSES.has(v.status);

/** Each checklist group's to-dos under the phase of the same meaning; Invoice's go under Closed. */
export function todosByPhase(checklist: unknown): Map<string, Todo[]> | null {
  if (!record(checklist) || checklist.schema_version !== "deal-checklist.v1" || !Array.isArray(checklist.phases))
    return null;
  if (checklist.template_state === "unavailable" || checklist.template_state === "source_changed") return null;
  const byPhase = new Map<string, Todo[]>();
  for (const group of checklist.phases) {
    if (!record(group) || typeof group.id !== "string" || !Array.isArray(group.items)) return null;
    const phase = group.id === "invoice" ? "closed" : group.id;
    // Critical dates have their own row above the path.
    const todos = group.items.filter(isTodo).filter((todo) => !todo.id.startsWith("critical-date:"));
    byPhase.set(phase, [...(byPhase.get(phase) ?? []), ...todos]);
  }
  return byPhase;
}

function dayWords(day: string, today: string) {
  const date = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return day;
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

function todoHtml(todo: Todo, today: string, focused: boolean) {
  const finished = FINISHED.has(todo.status);
  if (todo.position != null) {
    const status = finished ? "done" : todo.status === "overdue" ? "late" : "open";
    return `<li data-todo="${esc(todo.id)}" data-state="${status}"><button class="workflow-open" type="button" data-workflow-todo="${esc(todo.id)}" title="${esc(todo.label)}"><span>${esc(todo.label)}</span>${todo.status === "skipped" ? "<small>Skipped</small>" : ""}</button></li>`;
  }
  const when = todo.due_on && !finished ? dayWords(todo.due_on, today) : "";
  const line = !when ? "" : todo.status === "overdue" ? `Was due ${when}` : `Due ${when}`;
  const detail = todo.evidence_ref || (finished ? "Recorded." : "Not filed yet.");
  return `<li data-todo="${esc(todo.id)}" data-state="${finished ? "done" : todo.status === "overdue" ? "late" : "open"}"><details${focused ? " open data-focused" : ""}><summary title="${esc(todo.label)}"><span>${esc(todo.label)}</span>${line ? `<small>${esc(line)}</small>` : ""}</summary><p>${esc(detail)}</p></details></li>`;
}

// A tile shows its first unfinished to-dos; the rest fold under a count so the path stays one short row.
const SHOWN = 2;

function todoListHtml(todos: Todo[], view: PathView) {
  const items = (list: Todo[]) =>
    list.length
      ? `<ul>${list.map((todo) => todoHtml(todo, view.today, todo.id === view.focusedItem)).join("")}</ul>`
      : "";
  const unfinished = todos.filter((todo) => !FINISHED.has(todo.status));
  const workflow = todos.some((todo) => todo.position != null);
  const ordered = workflow ? todos : [...unfinished, ...todos.filter((todo) => FINISHED.has(todo.status))];
  const shown = (workflow ? unfinished : ordered).slice(0, SHOWN);
  const rest = ordered.filter((todo) => !shown.includes(todo));
  if (!rest.length) return items(shown);
  const open = rest.some((todo) => todo.id === view.focusedItem) ? " open" : "";
  return `${items(shown)}<details class="deal-path-more"${open}><summary>${rest.length} more</summary><div class="deal-path-list-panel"><button type="button" data-path-less>Show less</button>${items(rest)}</div></details>`;
}

function tileHtml(phase: Phase, place: Place, todos: Todo[] | undefined, view: PathView) {
  const name =
    view.canMove && place !== "current"
      ? `<button type="button" class="deal-path-name" data-path-phase="${esc(phase.slug)}" title="${esc(phase.label)}" aria-expanded="false">${esc(phase.label)}</button>`
      : `<span class="deal-path-name" title="${esc(phase.label)}">${esc(phase.label)}</span>`;
  const done = todos?.filter((todo) => FINISHED.has(todo.status)).length ?? 0;
  const count = place === "current" && todos?.length ? `<small>${done} of ${todos.length}</small>` : "";
  const check = place === "done" ? '<span class="deal-path-check" aria-label="Finished">✓</span>' : "";
  const list = todos?.length ? todoListHtml(todos, view) : todos ? '<p class="deal-path-empty">Nothing listed</p>' : "";
  return `<li class="deal-path-tile" data-phase="${esc(phase.slug)}" data-place="${place}"${place === "current" ? ' aria-current="step"' : ""}><div class="deal-path-head">${name}${check}${count}</div>${list}</li>`;
}

function phaseFold(tiles: string[], timing: "earlier" | "later", open: boolean) {
  if (!tiles.length) return "";
  return `<li class="deal-path-fold"><details name="deal-path-phases"${open ? " open" : ""}><summary>${tiles.length} ${timing} ${tiles.length === 1 ? "phase" : "phases"}</summary><ol>${tiles.join("")}</ol></details></li>`;
}
export function dealPathHtml(view: PathView) {
  const showTodos = view.showTodos !== false;
  const byPhase = showTodos ? todosByPhase(view.checklist) : null;
  const at = view.phases.findIndex((phase) => phase.slug === view.current);
  const tiles = view.phases.map((phase, i) => {
    const place: Place = i === at ? "current" : at >= 0 && i < at ? "done" : "ahead";
    return tileHtml(phase, place, byPhase ? (byPhase.get(phase.slug) ?? []) : undefined, view);
  });
  const pending = record(view.checklist) && view.checklist.template_state === "approval_pending";
  const unread = !showTodos
    ? ""
    : pending
      ? '<p class="deal-path-note" role="status">Workflow is waiting for approval.</p>'
      : !byPhase
        ? '<p class="deal-path-note" role="status">Checklist is unavailable. Refresh the deal.</p>'
        : "";
  const first = Math.max(0, at - 1);
  const last = Math.min(tiles.length, Math.max(0, at) + 2);
  const focused = view.phases.findIndex((phase) =>
    byPhase?.get(phase.slug)?.some((todo) => todo.id === view.focusedItem),
  );
  return `<section class="deal-path-section" aria-label="Deal path"><ol class="deal-path">${phaseFold(tiles.slice(0, first), "earlier", focused >= 0 && focused < first)}${tiles.slice(first, last).join("")}${phaseFold(tiles.slice(last), "later", focused >= last)}</ol>${unread}</section>`;
}

/** The question a phase click asks. Closed asks the outcome instead. */
export function pathQuestionHtml(phase: Phase, today: string) {
  const buttons = (submit: string) =>
    `<p role="status" data-path-status></p><div class="deal-path-actions"><button class="btn btn-primary" type="submit">${esc(submit)}</button><button class="btn btn-quiet" type="button" data-path-cancel>Cancel</button></div>`;
  if (phase.slug === "closed")
    return `<form class="deal-path-ask" data-path-move="closed" aria-label="Close this deal" novalidate><p class="deal-path-ask-title">Close this deal</p><fieldset class="deal-path-outcome"><legend class="sr-only">Outcome</legend><label class="chip"><input type="radio" name="outcome" value="won"> <span>Won</span></label><label class="chip"><input type="radio" name="outcome" value="lost"> <span>Lost</span></label></fieldset><label>Closed on<input type="date" name="closedOn" value="${esc(today)}" max="${esc(today)}"></label><label data-when="won">Closed value (optional)<input type="number" name="wonValue" min="0" step="any" inputmode="decimal" autocomplete="off"></label><label data-when="lost">Reason the deal was lost<input name="lostReason" maxlength="500" autocomplete="off"></label>${buttons("Close deal")}</form>`;
  return `<form class="deal-path-ask" data-path-move="${esc(phase.slug)}" aria-label="Move this deal to ${esc(phase.label)}?" novalidate><p class="deal-path-ask-title">Move this deal to ${esc(phase.label)}?</p><input name="reason" maxlength="500" autocomplete="off" placeholder="What changed (optional)" aria-label="What changed (optional)">${buttons(`Move to ${phase.label}`)}</form>`;
}
