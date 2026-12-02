import { selectDocRecord, pageDocContext } from './doc-context.js';
import { createLiveClient } from "./live-client.js";
import { resolveDealroomBoot } from "./boot-mode.js";
import { mountNotificationBadge, mountPrefs } from "./shell.js";
import { formatCalendarDate } from "./visual-system.js";
import { fetchRead, mountAutoRefresh, mountLiveRefresh, updatedLabel } from "./auto-refresh.mjs";
import { mountLiveRefresh as subscribeLive } from "./ui-live-channel.generated.js";
import { privateSession } from "./private-session.js";
import { buildFindArguments, queryIsSendable, validSearchRecords } from "./search-model.js";
import {
  addDays, approach, calendarHref, calendarLayout, calendarPhase, centralMinutes, entriesByDay, entryWhen, isCalendarDay, localToday, motionDirection,
  ownerNames, parseCalendarState, readCalendar, readMeetings, recordsFor, settleOpenDay, shortDay, stepAnchor, timelineBlocks, UNDATED, visibleRange,
} from "./calendar-model.js";

const $ = (id) => document.getElementById(id);
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]));

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** css/calendar.css uses `(width > 640px)`, the exact inverse, for the sheet beside the grid. */
const PHONE_SHEET = window.matchMedia("(width <= 640px)");

/** One place holds what this page believes. */
const view = {
  today: localToday(),
  /** `state.day` is the open day and the only thing that opens the sheet. */
  state: null,
  listSearch: "",
  painted: null,
  focusEntry: null,
  /** The day holding the grid's tab stop while no day is open. */
  cursor: null,
  /** Where focus goes back to when the open day closes. */
  opener: null,
  result: { status: "loading" },
  meetings: { range: null, status: "off", entries: [], notes: [] },
  meetingSequence: 0,
  /** Chip lines a month day holds under its number, measured from the grid; "+N more" sits beside the number. */
  monthLines: 3,
  byDay: new Map(),
  /** Every late step; each sits on its own due day and today counts them all in one chip. */
  late: [],
  sequence: 0,
  refreshFailed: false,
  stepNotice: null,
  stepSaving: false,
};

let client = null;
let calendarList = null;
let mountingList = null;

/** The OS setting or the in-app toggle; either one stops programmatic motion. */
function motionReduced() {
  const media = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  return media || document.documentElement.getAttribute("data-motion") === "reduced";
}

function announce(text) {
  const live = $("calLive");
  if (live && live.textContent !== text) live.textContent = text;
}

const KINDS = [
  { type: "step", label: "Next step", one: "next step", many: "next steps" },
  { type: "date", label: "Critical date", one: "critical date", many: "critical dates" },
  { type: "meeting", label: "Meeting", one: "meeting", many: "meetings" },
  { type: "tour", label: "Tour", one: "tour", many: "tours" },
];
const typeLabel = entry => KINDS.find(kind => kind.type === entry.type).label;
const entryTime = entry => entry.type === "meeting" ? entryWhen(entry, view.today) : "";
const entryLabel = entry => entry.status === "proposed" ? `Proposed · ${entry.label}` : entry.label;
const entryText = entry => [entryTime(entry), entryLabel(entry)].filter(Boolean).join(" ");

/** "Deal Example lease", the template's for-line as plain text. */
function forText(entry) {
  const { word, records } = recordsFor(entry);
  return [word, records.map(record => record.name).join(", ")].filter(Boolean).join(" ");
}

function forHtml(entry) {
  const { word, records } = recordsFor(entry);
  const links = records.map(({ name, url }) => url
    ? `<a href="${escapeHtml(url)}" data-entry="${escapeHtml(entry.key)}">${escapeHtml(name)}</a>` : escapeHtml(name)).join(", ");
  return links && [word, links].filter(Boolean).join(" ");
}

/** `day` is the cell the chip sits in, so a late step listed under today opens today. */
function chipHtml(entry, { withDeal, overflow, place, day = entry.day }) {
  const near = approach(entry, view.today);
  const byline = [forText(entry), ownerNames(entry)].filter(Boolean).join(" · ");
  const text = [typeLabel(entry), entryText(entry), byline, near.label].filter(Boolean).join(" · ");
  const draggable = entry.step && view.state.view !== "day" ? ' draggable="true"' : "";
  return `<li${overflow ? ' data-overflow="true"' : ""}${place ? ` data-place="${place}"` : ""}><button class="cal-chip" type="button"${draggable} data-entry="${escapeHtml(entry.key)}" data-day="${escapeHtml(day)}" data-kind="${entry.type}" data-band="${near.band}" aria-label="${escapeHtml(text)}" title="${escapeHtml(entryText(entry))}">`
    + `<span class="cal-mark" data-kind="${entry.type}" aria-hidden="true"></span>`
    + `<span class="cal-chip-label">${escapeHtml(entryText(entry))}</span>`
    + (withDeal && byline ? `<span class="cal-chip-deal">${escapeHtml(byline)}</span>` : "")
    + "</button></li>";
}

const moreHtml = (day, more, readable) => more > 0
  ? `<button class="cal-more" type="button" data-more="${day}" aria-label="${escapeHtml(`${more} more on ${readable}`)}">+${more} more</button>` : "";

/** A day's late group, which only today has, and its own items. */
const dayRows = day => ({ late: day === view.today ? view.late : [], rows: view.byDay.get(day) || [] });

const HOURS = Array.from({ length: 24 }, (_, hour) => `<li data-hour="${hour}"><span>${hour % 12 || 12} ${hour < 12 ? "AM" : "PM"}</span></li>`).join("");

/** Day view: untimed items in a band over an hour-by-hour timeline, meetings placed by start and length. */
function timelineHtml(day, rows) {
  const timed = timelineBlocks(rows);
  const slot = Math.min(30, ...timed.map(({ start, end }) => end - start));
  const blocks = timed.map(({ entry, start, end, column, columns }) =>
    chipHtml(entry, { withDeal: true, place: [start, end, column, columns].join(" ") })).join("");
  const now = day === view.today ? `<div class="cal-now" aria-hidden="true"></div>` : "";
  return `<div class="cal-timeline" data-slot="${slot}"><ol class="cal-hours" aria-hidden="true">${HOURS}</ol><ul class="cal-blocks">${blocks}</ul>${now}</div>`;
}

/** A month cell shows the chips that fit and "+N more"; the rest stay for the phone agenda. A week shows every chip; a day puts timed ones on its timeline. */
function dayHtml(cell) {
  const state = view.state;
  const { late, rows } = cell.inMonth ? dayRows(cell.day) : { late: [], rows: [] };
  const shape = state.view;
  const dated = [...late, ...rows.filter(entry => shape !== "day" || !entry.at || entry.all_day)];
  const selected = (state.day || view.today) === cell.day && cell.inMonth;
  const isToday = cell.day === view.today;
  const readable = formatCalendarDate(cell.day);
  const count = late.length + rows.length ? ` · ${itemCount([...late, ...rows])}` : "";
  const chips = dated.map((entry, at) => chipHtml(entry, { withDeal: shape !== "month", overflow: shape === "month" && at >= view.monthLines, day: cell.day })).join("");
  const band = dated.length ? `<ul class="cal-chips">${chips}</ul>` : "";
  return `<div class="cal-day" role="gridcell" data-day="${cell.day}" data-today="${isToday}" data-out-month="${!cell.inMonth}" aria-selected="${selected}">`
    + `<button class="cal-day-open" type="button" data-select-day="${cell.day}" tabindex="${selected ? 0 : -1}" aria-label="${escapeHtml(`${readable}${isToday ? " · today" : ""}${count}`)}">`
    + `<span class="cal-day-weekday">${WEEKDAYS[new Date(cell.day).getUTCDay()]}</span><span class="cal-day-num">${Number(cell.day.slice(8))}</span>`
    + "</button>"
    + (shape === "month" ? moreHtml(cell.day, dated.length - view.monthLines, readable) : "")
    + band
    + (shape === "day" ? timelineHtml(cell.day, rows) : "")
    + "</div>";
}

const placeNow = () => $("calGrid").querySelector(".cal-now")?.style.setProperty("--at", String(centralMinutes(Date.now())));

/** Fit whole title lines first, then show the byline if another line fits. */
function fitBlockText(timeline) {
  const fits = [...timeline.querySelectorAll(".cal-blocks .cal-chip-label")].map(label => {
    const chip = label.parentElement;
    const style = getComputedStyle(chip);
    const room = Number.parseFloat(style.height)
      - Number.parseFloat(style.borderTopWidth) - Number.parseFloat(style.borderBottomWidth)
      - Number.parseFloat(style.paddingTop) - Number.parseFloat(style.paddingBottom);
    const lines = Math.max(1, Math.floor(room / Number.parseFloat(getComputedStyle(label).lineHeight)));
    return { label, room, lines };
  });
  fits.forEach(({ label, lines }) => label.style.setProperty("--lines", String(lines)));
  const bylines = fits.flatMap(({ label, room }) => {
    const byline = label.parentElement.querySelector(".cal-chip-deal");
    if (!byline) return [];
    const needed = Number.parseFloat(getComputedStyle(label).height) + Number.parseFloat(getComputedStyle(byline).lineHeight);
    return [{ byline, hidden: needed > room }];
  });
  bylines.forEach(({ byline, hidden }) => { byline.hidden = hidden; });
}

/**
 * Places each meeting and the now-line, ends each meeting's name on its last
 * whole line, then scrolls: a day opens near 7 AM, or up to 135 minutes before
 * Now. A repaint of the same day keeps its scroll unless the timeline changed
 * height or scale. Positions go through CSSOM because the Worker's CSP refuses
 * a `style` attribute in markup.
 */
function placeTimeline(grid, kept) {
  const timeline = grid.querySelector(".cal-timeline");
  if (!timeline) return;
  timeline.closest(".cal-day").style.setProperty("--cal-slot", timeline.dataset.slot);
  for (const block of timeline.querySelectorAll("[data-place]")) {
    const [start, end, column, columns] = block.dataset.place.split(" ");
    Object.entries({ start, end, col: column, cols: columns }).forEach(([name, value]) => block.style.setProperty(`--${name}`, value));
  }
  fitBlockText(timeline);
  placeNow();
  if (kept?.height === timeline.clientHeight && kept.slot === timeline.dataset.slot) { timeline.scrollTop = kept.top; return; }
  const perMinute = timeline.querySelector(".cal-hours").offsetHeight / (24 * 60);
  const now = view.state.anchor === view.today ? centralMinutes(Date.now()) : null;
  const shown = timeline.clientHeight / perMinute;
  // Leave room below Now for a meeting that starts there.
  const lookBack = Math.min(135, Math.max(0, shown - 15));
  const start = now !== null && (now < 7 * 60 || now > 7 * 60 + shown - 60) ? now - lookBack : 7 * 60 - 15;
  timeline.scrollTop = Math.max(0, start) * perMinute;
}

function paintGrid(layout) {
  const grid = $("calGrid");
  if (!grid) return;
  const state = view.state;
  const header = state.view !== "month" ? "" : `<div class="cal-week" role="row">${WEEKDAYS.map((name) => `<div class="cal-weekday" role="columnheader">${name}</div>`).join("")}</div>`;
  const weeks = [];
  // eslint-disable-next-line no-restricted-syntax -- Calendar rendering advances seven days per iteration and will stop at layout.days.length; 0 reads.
  for (let start = 0; start < layout.days.length; start += 7) {
    const cells = layout.days.slice(start, start + 7).map(dayHtml).join("");
    weeks.push(`<div class="cal-week" role="row">${cells}</div>`);
  }
  const direction = motionDirection(view.painted, state);
  const shownDay = grid.dataset.view === "day" && grid.querySelector(".cal-day")?.dataset.day;
  const timeline = shownDay === state.anchor && state.view === "day" && grid.querySelector(".cal-timeline");
  const kept = timeline ? { top: timeline.scrollTop, height: timeline.clientHeight, slot: timeline.dataset.slot } : null;
  grid.dataset.view = state.view;
  grid.innerHTML = header + weeks.join("");
  const period = $("calPeriod");
  if (period) period.textContent = layout.title;
  placeTimeline(grid, kept);
  // Restart the transition on every paint: removing the attribute and reading
  // layout lets the same direction play twice in a row.
  grid.removeAttribute("data-enter");
  if (!motionReduced() && direction !== "none") {
    void grid.offsetWidth;
    grid.setAttribute("data-enter", direction === "enter" ? "zoom-in" : direction);
  }
  view.painted = { ...state };

  $("calPrev")?.setAttribute("aria-label", `Previous ${state.view}`);
  $("calNext")?.setAttribute("aria-label", `Next ${state.view}`);
}

function paintSelection() {
  const chosen = view.state.day || view.cursor || view.today;
  const cells = [...$("calGrid").querySelectorAll(".cal-day[data-out-month='false']")];
  const selected = cells.find(cell => cell.dataset.day === chosen);
  cells.forEach(cell => {
    cell.setAttribute("aria-selected", String(cell === selected));
    cell.querySelector(".cal-day-open").tabIndex = cell === (selected || cells[0]) ? 0 : -1;
  });
  paintSheet();
}

function measureMonthLines() {
  const cell = $("calGrid").querySelector(".cal-day");
  if (!cell || view.state.view !== "month" || PHONE_SHEET.matches) return view.monthLines;
  const style = getComputedStyle(cell);
  const room = cell.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - cell.querySelector(".cal-day-open").offsetHeight;
  const line = parseFloat(style.getPropertyValue("--cal-chip")) + parseFloat(style.rowGap);
  return Math.max(1, Math.floor(room / line));
}

const sheetMode = () => !view.state.day ? "closed" : PHONE_SHEET.matches ? "modal" : "beside";

/** The sheet follows the open day and the phone query; nothing else opens, closes or swaps it. */
function paintSheet() {
  paintDayPanel(view.state.day);
  const sheet = $("dayPanel");
  const want = sheetMode();
  const shown = !sheet.open ? "closed" : sheet.matches(":modal") ? "modal" : "beside";
  if (want === shown) return;
  const focused = document.activeElement;
  if (sheet.open) sheet.close();
  if (want === "modal") sheet.showModal();
  else if (want === "beside") {
    // show() moves focus into the sheet; beside the grid, focus stays where it was so the arrows keep moving days.
    sheet.show();
    if (focused && focused !== document.body) focused.focus({ preventScroll: true });
    else document.activeElement?.blur();
  }
}

function itemCount(rows) {
  return KINDS.map(kind => {
    const count = rows.filter(entry => entry.type === kind.type).length;
    return count && `${count} ${count === 1 ? kind.one : kind.many}`;
  }).filter(Boolean).join(" · ") || "0 items";
}

/** The one entry template: what it is and whose, what to do, what it is for, and when. */
function dayList(rows) {
  return `<ol class="cal-day-entries">${rows.map(entry => {
    const near = approach(entry, view.today);
    const owner = ownerNames(entry);
    const record = forHtml(entry);
    const when = entryWhen(entry, view.today);
    const whenHtml = entry.type === "meeting" ? `<time datetime="${escapeHtml(entry.at)}">${escapeHtml(when)}</time>` : escapeHtml(when);
    return `<li class="cal-day-entry" data-focus="${entry.key === view.focusEntry}" data-band="${near.band}">
      <small><span class="cal-pulse" data-pulse="${near.pulse}" aria-hidden="true"></span> ${[typeLabel(entry), owner].filter(Boolean).join(" · ")}</small>
      <h3>${escapeHtml(entryLabel(entry))}</h3>
      ${entry.why ? `<p>${escapeHtml(entry.why)}</p>` : ""}
      ${record ? `<p class="cal-entry-for">${record}</p>` : ""}
      ${when ? `<p class="cal-entry-when">${whenHtml}</p>` : ""}
      ${entry.step && view.state.view !== "day"
        ? `<button class="btn cal-move-step" type="button" data-entry="${escapeHtml(entry.key)}">Move step</button>`
        : ""}</li>`;
  }).join("")}</ol>`;
}

const undatedText = count => `${count} without a date`;

function paintDayPanel(day) {
  $("dayPanelTitle").textContent = day === UNDATED ? "Without a date" : day ? formatCalendarDate(day) : "Choose a day";
  const body = $("dayPanelBody");
  const phase = calendarPhase(view.result);
  paintStepActions(day, phase);
  if (day === UNDATED) {
    body.innerHTML = `<ul class="cal-undated" id="calUndatedList">${(view.result.undated || []).map(entry =>
      `<li><b>${escapeHtml(entry.label)}</b> · ${forHtml(entry)} · Date unavailable</li>`).join("")}</ul>`;
    return;
  }
  const { late, rows } = dayRows(day);
  if (phase === "unauthorized" || phase === "unavailable") {
    body.textContent = "Calendar temporarily unavailable.";
  } else if (late.length || rows.length) {
    body.innerHTML = (phase === "partial" ? "<p>This day may be incomplete. Refresh to try again.</p>" : "") + (late.length
      ? `<section class="cal-day-late" aria-labelledby="calLateTitle"><h3 id="calLateTitle">Late</h3>${dayList(late)}</section>`
      : "") + (rows.length ? dayList(rows) : "");
  } else {
    body.textContent = phase === "loading" || phase === "reading" ? "Reading Calendar…"
      : !day ? "Select a day to see its items."
      : phase === "partial" ? "This day may be incomplete. Refresh to try again." : "No events scheduled.";
  }
}

const COMING_UP_DAYS = 14;

function paintComingUp() {
  const last = addDays(view.today, COMING_UP_DAYS);
  const dates = [...view.byDay.keys()].filter(date => date > view.today && date <= last).sort().slice(0, 5);
  $("calComing").hidden = dates.length === 0;
  $("calAgenda").innerHTML = dates.map(date => {
    const items = view.byDay.get(date).map(entry => `<span class="cal-agenda-detail">
      ${escapeHtml(entryText(entry))}<small>${escapeHtml([forText(entry), ownerNames(entry)].filter(Boolean).join(" · "))}</small>
    </span>`).join("");
    return `<li><button class="cal-agenda-item" type="button" data-day="${date}">
      <time datetime="${date}">${shortDay(date, view.today)}</time>
      <span class="cal-agenda-details">${items}</span>
    </button></li>`;
  }).join("");
  const missing = view.result.undated?.length ?? 0;
  $("calUndated").hidden = missing === 0;
  $("calUndated").textContent = undatedText(missing);
}

const STATE_COPY = {
  loading: "Reading Calendar…",
  reading: "Reading deal dates…",
  unauthorized: "Your session has ended.",
  unavailable: "Calendar temporarily unavailable. Refresh to try again.",
};

function paintState(phase, periodRows) {
  const block = $("calState");
  const unit = view.state.view;
  const empty = ["ready", "empty"].includes(phase) && periodRows.length === 0;
  const message = empty ? `Nothing this ${unit}.` : STATE_COPY[phase];
  block.hidden = !message;
  const signIn = phase === "unauthorized"
    ? ` <a href="/auth/login?return_to=${encodeURIComponent(location.pathname + location.search)}">Sign in</a>` : "";
  block.innerHTML = message ? `<p>${escapeHtml(message)}${signIn}</p>` : "";
}

function paintNotices(phase) {
  const region = $("calNotices");
  if (!region) return;
  const notes = view.meetings.notes;
  const notices = (view.refreshFailed
    ? `<div class="notice" role="status"><p>Calendar could not refresh. Try again.</p><button type="button" id="calRetry">Retry</button></div>` : "")
    + (notes.length ? `<div class="notice notice-partial" role="status">${notes.map(note => `<p class="notice-copy">${escapeHtml(note)}</p>`).join("")}</div>` : "");
  if (phase !== "partial" && !(phase === "reading" && view.result.failed.length)) { region.innerHTML = notices; return; }
  const failed = view.result.failed;
  const names = failed.slice(0, 6).map((row) => escapeHtml(row.deal_name)).join(", ");
  const rest = failed.length > 6 ? ` and ${failed.length - 6} more` : "";
  region.innerHTML = notices + `<div class="notice notice-partial" role="status"><p class="notice-title">${failed.length} of ${view.result.dealCount} deals temporarily unavailable</p>`
    + `<p class="notice-copy">Their dates are not on this calendar: ${names}${rest}.</p></div>`;
}

const FOCUS_KEYS = { selectDay: "data-select-day", entry: "data-entry", more: "data-more", day: "data-day" };

/** A selector that finds the same control again after a repaint replaces it. */
function focusAddress(node) {
  if (node?.id === "calUndated") return "#calUndated";
  const scope = node?.closest?.("#calGrid, #dayPanelBody, #calAgenda");
  const keys = Object.entries(FOCUS_KEYS).filter(([key]) => node?.dataset?.[key])
    .map(([key, attribute]) => `[${attribute}="${CSS.escape(node.dataset[key])}"]`);
  return scope && keys.length ? `#${scope.id} ${node.localName}${keys.join("")}` : null;
}

function showList() {
  if (calendarList || mountingList) return mountingList;
  const status = $("calListStatus");
  status.textContent = "Reading Calendar List…";
  mountingList = (async () => {
    const session = privateSession();
    const [identity, { mountCalendarList }] = await Promise.all([
      session?.verify(), import("./ui-calendar-side-panel.generated.js"),
    ]);
    if (view.state.view !== "list") return;
    if (!identity || session.revoked) throw new Error("Calendar List unavailable");
    calendarList = mountCalendarList({
      partner: identity.actor.slug,
      formatDay: formatCalendarDate,
      request: fetchRead,
      onHistoryWrite: rememberListSearch,
      updated: asOf => {
        view.today = asOf;
        $("calAsOf").textContent = updatedLabel(new Date().toISOString());
      },
    });
  })().catch(() => {
    if (view.state.view === "list") status.textContent = "Calendar List could not load. Refresh to try again.";
  }).finally(() => { mountingList = null; });
  return mountingList;
}

function render() {
  const list = view.state.view === "list";
  $("calListLayout").hidden = !list;
  for (const id of ["calPrev", "calNext", "calGrid", "calState", "calNotices"]) $(id).hidden = list;
  document.querySelectorAll("#calViewSwitch [data-view]").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.view === view.state.view));
  });
  if (list) {
    $("calGrid").dataset.view = "list";
    $("calPeriod").textContent = "Calendar List";
    $("calCount").textContent = "";
    $("calUndated").hidden = $("calComing").hidden = true;
    paintSheet();
    if (!calendarList) $("calAsOf").textContent = "";
    void showList();
    return;
  }
  if (calendarList) {
    calendarList.dispose();
    calendarList = null;
  }
  const focused = focusAddress(document.activeElement);
  const phase = calendarPhase(view.result);
  const layout = calendarLayout(view.state);
  const shown = ["ready", "partial", "reading", "empty"].includes(phase);
  view.byDay = shown ? entriesByDay([...(view.result.entries || []), ...view.meetings.entries]) : new Map();
  view.late = shown ? (view.result.entries || []).filter(entry => entry.days_late > 0) : [];
  paintNotices(phase);
  // A late step due before the period still counts once while today's chip shows it.
  const periodRows = [...new Set(layout.days.flatMap(cell => {
    if (!cell.inMonth) return [];
    const { late, rows } = dayRows(cell.day);
    return [...late, ...rows];
  }))];
  const count = $("calCount");
  const total = ["ready", "partial", "empty"].includes(phase) ? itemCount(periodRows) : "";
  if (count.textContent !== total) count.textContent = total;
  paintState(phase, periodRows);
  paintComingUp();
  $("calAsOf").textContent = ["ready", "partial"].includes(view.result.status) ? updatedLabel(view.updatedAt) : "";
  const gridNode = $("calGrid");
  gridNode.setAttribute("aria-busy", String(phase === "loading" || phase === "reading"));
  if (phase === "unauthorized" || phase === "unavailable") {
    if (gridNode) gridNode.innerHTML = "";
    view.painted = null;
  } else {
    paintGrid(layout);
  }
  paintSelection();
  if (focused) document.querySelector(focused)?.focus({ preventScroll: true });
}

/* -------------------------------------------------------------- step actions */

const STEP_PATH = "/api/engine/next-steps";
const RECORD_CHOICES = { deal: "Deal", lead: "Lead", vendor: "Vendor" };
const entryByKey = key => view.result.entries?.find(entry => entry.key === key);
const STEP_DRAG_TYPE = "application/x-doctorcre-calendar-step";

function paintStepActions(day, phase) {
  const canAdd = isCalendarDay(day) && view.result.stepActions && client?.savePartnerRecord;
  $("calAddStep").hidden = !canAdd;
  const { message, undo, unconfirmed } = phase === "unauthorized" ? {} : view.stepNotice || {};
  $("calStepStatus").textContent = message || "";
  $("calUndoStep").hidden = !undo;
  $("calCheckStep").hidden = !unconfirmed;
}

function stepDateCommand(kind, id, version, dueOn, priorDay) {
  return {
    kind,
    path: `${STEP_PATH}/${encodeURIComponent(id)}/changes`,
    id,
    priorDay,
    fields: { due_on: dueOn, seen_change_id: version, strict_version: true, ...(kind === "undo" ? { undo_move: true } : {}) },
  };
}

function moveStep(entry, day) {
  if (!entry?.step || !isCalendarDay(day) || view.stepSaving || view.stepNotice?.unconfirmed) return;
  if (entry.day === day) {
    $("calStepEditor").close();
    return;
  }
  const { id, version } = entry.step;
  void saveStep(stepDateCommand("move", id, version, day, entry.day));
}

async function saveStep(command, checkingOutcome = false) {
  if (view.stepSaving || (view.stepNotice?.unconfirmed && !checkingOutcome)) return;
  view.stepSaving = true;
  const editor = $("calStepEditor");
  const fieldset = editor.querySelector("fieldset");
  const cancel = editor.querySelector(".cal-step-cancel button");
  if (fieldset) fieldset.disabled = true;
  if (cancel) cancel.disabled = true;
  const result = await client.savePartnerRecord(
    command.path, "calendar-step", "next_step_id", checkingOutcome ? undefined : command.fields,
  );
  const problem = result.problem;
  const conflict = problem?.error === "version_conflict";
  const duplicate = problem?.error === "open_step_exists";
  if (!result.ok && !conflict && !duplicate && !result.pending && editor.open) {
    view.stepSaving = false;
    fieldset.disabled = false;
    cancel.disabled = false;
    editor.querySelector("[role=alert]").textContent = "Could not save the next step. Try again.";
    return;
  }

  const id = result.ok ? result.data.next_step_id : duplicate ? problem.next_step_id : command.id;
  const version = result.data?.write_change_id ?? result.data?.change_id;
  const confirmed = result.ok && (!command.id || command.id === id) && Number.isSafeInteger(version) && version >= 0;
  if (view.state.view === "list") {
    ++view.sequence;
    view.result = { status: "loading" };
  }
  const previous = view.result;
  await refreshCalendar();
  const entry = view.result !== previous && id ? entryByKey(`step:${id}`) : null;
  const target = command.fields.deal_id ?? command.fields.party_id;
  const readBack = target && entry?.records[0]?.id !== target ? null : entry;
  const current = readBack ? ` It is due ${formatCalendarDate(readBack.day)}.` : "";
  const day = command.fields.due_on;
  let notice;
  if (conflict) {
    const action = command.kind === "undo" ? "Undo could not restore the date." : "The move could not be saved.";
    notice = { message: `This step changed. ${action}${current}` };
  } else if (duplicate) {
    notice = { message: `You already have an open step for this record.${current}` };
  } else if (result.pending) {
    notice = { message: `The save could not be confirmed.${current}`, unconfirmed: command };
  } else if (!confirmed) {
    notice = { message: `The save could not be confirmed.${current}` };
  } else if (readBack && readBack.day !== day) {
    notice = { message: `The next step changed after the save.${current}` };
  } else {
    const action = { add: "Added next step for", move: "Moved next step to", undo: "Restored next step to" }[command.kind];
    notice = { message: `${action} ${formatCalendarDate(day)}.` };
    if (!readBack) notice.message += " Refresh to see the saved step.";
    if (command.kind === "move") notice.undo = stepDateCommand("undo", id, version, command.priorDay);
  }
  view.stepNotice = notice;
  view.stepSaving = false;
  if (editor.open) editor.close();
  if (view.state.view === "list") return;
  if (calendarPhase(view.result) === "unauthorized") {
    view.stepNotice = null;
    closeDay();
    return;
  }
  const destination = readBack?.day || (confirmed ? day : view.state.day || day);
  openDay(destination, { entry: readBack?.key });
  const status = notice.undo ? $("calUndoStep") : $("calStepStatus");
  status.focus();
}

function editStep(day, entry) {
  if (view.stepSaving || view.stepNotice?.unconfirmed) return;
  const editor = $("calStepEditor");
  const moving = Boolean(entry);
  editor.innerHTML = `
    <header><h2 id="calStepTitle">${moving ? "Move step" : "Add step"}</h2></header>
    ${moving ? "" : `<form class="cal-step-form" id="calStepSearch">
      <label>Record type<select name="kind">${Object.entries(RECORD_CHOICES).map(([kind, label]) =>
        `<option value="${kind}">${label}</option>`).join("")}</select></label>
      <label>Record name<input name="query" required maxlength="200"></label>
      <button class="btn" type="submit">Search</button>
      <p role="status"></p>
      <div id="calStepMatches"></div>
    </form>`}
    <form class="cal-step-form" id="calStepForm"${moving ? "" : " hidden"}>
      <fieldset>
        <p id="calStepSubject">${entry ? escapeHtml(entry.label) : ""}</p>
        ${moving ? "" : '<label>Next step<textarea name="what" required maxlength="10000"></textarea></label>'}
        <label>Due date<input name="due" type="date" required value="${day}"></label>
        <p role="alert"></p>
        <button class="btn btn-primary" type="submit">${moving ? "Save date" : "Save next step"}</button>
      </fieldset>
    </form>
    <form method="dialog" class="cal-step-cancel"><button class="btn" type="submit">Cancel</button></form>`;
  const form = $("calStepForm");
  let picked = null;
  if (!moving) wireRecordPicker(record => {
    picked = record;
    $("calStepSubject").textContent = record.name;
    $("calStepSearch").hidden = true;
    form.hidden = false;
    form.elements.what.focus();
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    const data = new FormData(form);
    const dueOn = data.get("due");
    if (!isCalendarDay(dueOn)) return;
    if (moving) {
      moveStep(entry, dueOn);
      return;
    }
    const what = data.get("what")?.trim();
    if (picked && what) {
      const target = picked.kind === "deal" ? "deal_id" : "party_id";
      void saveStep({ kind: "add", path: STEP_PATH, fields: { [target]: picked.id, what, due_on: dueOn } });
    }
  });
  editor.showModal();
  if (moving) form.elements.due.focus();
}

function wireRecordPicker(pick) {
  const form = $("calStepSearch");
  const matches = $("calStepMatches");
  const status = form.querySelector("[role=status]");
  let search = 0;
  form.addEventListener("input", () => {
    search += 1;
    matches.replaceChildren();
    status.textContent = "";
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const kind = form.elements.kind.value;
    const query = form.elements.query.value.trim();
    if (!queryIsSendable(query)) return;
    const sequence = ++search;
    matches.replaceChildren();
    status.textContent = "Searching…";
    try {
      const data = await client.find(buildFindArguments(query), { searchRecords: true });
      if (sequence !== search || !form.isConnected) return;
      if (!validSearchRecords(data)) throw Error("Record search unavailable");
      const rows = kind === "deal" ? data.deals : data.parties.filter(row => row.roles.includes(kind));
      for (const row of rows) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "btn";
        button.textContent = row.name;
        const detail = row.city || [row.phase, row.owner && ownerNames(row)].filter(Boolean).join(" · ");
        if (detail) {
          const note = document.createElement("small");
          note.textContent = detail;
          button.append(note);
        }
        button.addEventListener("click", () => pick({ id: row.id, name: row.name, kind }));
        matches.append(button);
      }
      status.textContent = rows.length ? "" : "No matching records.";
    } catch {
      if (sequence === search) status.textContent = "Records could not be loaded. Try again.";
    }
  });
}

function wireStepActions(sheet) {
  sheet.querySelector("header").insertAdjacentHTML("afterend", `
    <div class="cal-step-actions">
      <p id="calStepStatus" role="status" tabindex="-1"></p>
      <button class="btn" type="button" id="calUndoStep" hidden>Undo</button>
      <button class="btn" type="button" id="calCheckStep" hidden>Check outcome</button>
      <button class="btn" type="button" id="calAddStep" hidden>Add step</button>
    </div>`);
  $("main").insertAdjacentHTML("beforeend",
    '<dialog class="dialog cal-step-editor" id="calStepEditor" aria-labelledby="calStepTitle"></dialog>');
  $("calStepEditor").addEventListener("cancel", event => {
    if (view.stepSaving) event.preventDefault();
  });
  $("calAddStep").addEventListener("click", () => editStep(view.state.day));
  $("calUndoStep").addEventListener("click", () => {
    if (view.stepNotice?.undo) void saveStep(view.stepNotice.undo);
  });
  $("calCheckStep").addEventListener("click", () => {
    if (view.stepNotice?.unconfirmed) void saveStep(view.stepNotice.unconfirmed, true);
  });
  $("dayPanelBody").addEventListener("click", event => {
    const button = event.target.closest(".cal-move-step");
    const entry = button && entryByKey(button.dataset.entry);
    if (entry?.step) editStep(entry.day, entry);
  });

  const grid = $("calGrid");
  let dragged = null;
  const cellAt = event => event.target.closest('.cal-day[data-out-month="false"]');
  const dropDay = event => dragged && event.dataTransfer.types.includes(STEP_DRAG_TYPE) && cellAt(event);
  const clearTarget = () => grid.querySelector("[data-drop-step]")?.removeAttribute("data-drop-step");
  grid.addEventListener("dragstart", event => {
    const chip = event.target.closest('.cal-chip[draggable="true"]');
    const entry = chip && entryByKey(chip.dataset.entry);
    if (!entry?.step || view.stepSaving || view.stepNotice?.unconfirmed) return;
    dragged = entry;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(STEP_DRAG_TYPE, "step");
  });
  grid.addEventListener("dragover", event => {
    const cell = dropDay(event);
    if (!cell) return;
    event.preventDefault();
    if (!cell.hasAttribute("data-drop-step")) {
      clearTarget();
      cell.setAttribute("data-drop-step", "");
    }
    event.dataTransfer.dropEffect = "move";
  });
  grid.addEventListener("dragleave", event => {
    const cell = cellAt(event);
    if (cell && !cell.contains(event.relatedTarget)) cell.removeAttribute("data-drop-step");
  });
  grid.addEventListener("drop", event => {
    const cell = dropDay(event);
    if (!cell) return;
    event.preventDefault();
    moveStep(dragged, cell.dataset.day);
    dragged = null;
    clearTarget();
  });
  grid.addEventListener("dragend", () => {
    dragged = null;
    clearTarget();
  });
}

/* -------------------------------------------------------------- navigation */

function rememberListSearch() {
  if (view.state?.view === "list") view.listSearch = location.search;
}

function go(target, { push = true } = {}) {
  const before = view.state;
  const next = settleOpenDay(target);
  rememberListSearch();
  view.state = next;
  const href = calendarHref(next, view.listSearch);
  if (`${location.pathname}${location.search}` !== href) {
    if (push) history.pushState({ calendar: true }, "", href);
    else history.replaceState({ calendar: true }, "", href);
    rememberListSearch();
  }
  const moved = !before || before.view !== next.view || before.anchor !== next.anchor;
  if (moved) {
    showView();
  }
  else paintSelection();
  const periodText = $("calPeriod")?.textContent || "";
  if (moved) announce(`${periodText}. ${next.view[0].toUpperCase()}${next.view.slice(1)} view.`);
}

function showView() {
  if (view.state.view === "list") render();
  else if (client && view.result.status === "loading") void load();
  else {
    void loadMeetings();
    render();
  }
}

const inPeriod = day => settleOpenDay({ ...view.state, day }).day === day;

function announceDay(day) {
  if (day === UNDATED) { announce(`${undatedText(view.result.undated?.length ?? 0)}.`); return; }
  const { late, rows } = dayRows(day);
  const incomplete = calendarPhase(view.result) === "partial" ? " This day may be incomplete." : "";
  announce(`${formatCalendarDate(day)}: ${itemCount([...late, ...rows])}.${incomplete}`);
}

/** Every control that opens a day comes here. Opening replaces history unless the period moves. */
function openDay(day, { entry = null } = {}) {
  view.opener = focusAddress(document.activeElement);
  view.focusEntry = entry;
  if (day !== UNDATED) view.cursor = day;
  const currentEntry = view.result?.entries?.find(row => row.key === entry);
  selectDocRecord(currentEntry?.deal_id ? "deal" : null, currentEntry?.deal_id);
  if (currentEntry?.deal_id) void client.getDeal(currentEntry.deal_id).catch(() => {});
  const shown = inPeriod(day);
  go({ ...view.state, day, anchor: shown ? view.state.anchor : day }, { push: !shown });
  if (entry) $("dayPanel").querySelector('[data-focus="true"] a[data-entry]')?.focus();
  announceDay(day);
}

/** Arrow keys move the grid's tab stop, turning the period when they leave it. */
function moveCursor(day) {
  view.cursor = day;
  if (inPeriod(day)) paintSelection();
  else go({ ...view.state, anchor: day });
  $("calGrid").querySelector(`.cal-day-open[data-select-day="${day}"]`)?.focus();
  announceDay(day);
}

/** Today opens the Day view of today and puts the tab stop on it without opening its sheet. */
function showToday() {
  view.opener = null;
  view.focusEntry = null;
  view.cursor = view.today;
  go({ view: "day", day: null, anchor: view.today });
  $("calGrid").querySelector(`.cal-day-open[data-select-day="${view.today}"]`)?.focus();
  announceDay(view.today);
}

/** Closing hands focus back to the control that opened the day, else to a day still shown. */
function closeDay() {
  const day = view.state.day;
  if (!day) return;
  const opener = view.opener;
  view.opener = null;
  view.focusEntry = null;
  view.cursor = null;
  go({ ...view.state, day: null }, { push: false });
  const days = [...$("calGrid").querySelectorAll(".cal-day[data-out-month='false'] .cal-day-open")].filter(button => button.checkVisibility());
  const fromOpener = opener && document.querySelector(opener);
  const target = (fromOpener?.checkVisibility() && fromOpener)
    || days.find(button => button.dataset.selectDay === day) || days.find(button => button.dataset.selectDay === view.today) || days[0];
  if (target?.matches(".cal-day-open")) {
    view.cursor = target.dataset.selectDay;
    paintSelection();
  }
  target?.focus();
}

/** Days an arrow key moves the cursor; Up and Down move a row, and a Day view row is one day. */
const arrowStep = (key, shown) => {
  const row = shown === "day" ? 1 : 7;
  return { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -row, ArrowDown: row }[key];
};

function wire() {
  $("calViewSwitch")?.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-view]");
    if (!button || button.dataset.view === view.state.view) return;
    const selected = $("calGrid")?.querySelector('[aria-selected="true"][data-out-month="false"]');
    go({ ...view.state, view: button.dataset.view, anchor: selected?.dataset.day || view.state.anchor });
  });
  $("calPrev")?.addEventListener("click", () => go(stepAnchor(view.state, -1)));
  $("calNext")?.addEventListener("click", () => go(stepAnchor(view.state, 1)));
  $("calToday")?.addEventListener("click", showToday);
  $("calUndated")?.addEventListener("click", () => openDay(UNDATED));
  // eslint-disable-next-line no-restricted-syntax -- Moves the now-line once a minute; it reads nothing.
  setInterval(placeNow, 60_000);
  $("calRefresh")?.addEventListener("click", () => refreshCalendar());
  const sheet = $("dayPanel");
  $("dayPanelClose")?.addEventListener("click", closeDay);
  wireStepActions(sheet);
  // A phone's back gesture asks the modal sheet to close; the open day decides, so the dialog never closes itself.
  sheet.addEventListener("cancel", (event) => { event.preventDefault(); closeDay(); });
  sheet.addEventListener("click", (event) => { if (event.target === sheet) closeDay(); });
  // Escape inside the page, or with nothing focused, closes the open day and goes no further, so a menu outside it keeps its own Escape.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || !view.state.day || $("calStepEditor").open) return;
    if (event.target !== document.body && !$("main").contains(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    closeDay();
  });
  PHONE_SHEET.addEventListener("change", paintSheet);
  new ResizeObserver(() => {
    if (view.state.view === "list") return;
    const timeline = $("calGrid").querySelector(".cal-timeline");
    if (timeline) { fitBlockText(timeline); return; }
    const lines = measureMonthLines();
    if (lines !== view.monthLines) { view.monthLines = lines; render(); }
  }).observe($("calGrid"));
  $("calNotices")?.addEventListener("click", (event) => {
    if (event.target.closest("#calRetry")) refreshCalendar();
  });

  $("calGrid")?.addEventListener("click", (event) => {
    const chip = event.target.closest(".cal-chip");
    if (chip) { openDay(chip.dataset.day, { entry: chip.dataset.entry }); return; }
    const more = event.target.closest(".cal-more");
    if (more) { openDay(more.dataset.more); return; }
    // Anywhere on a day opens it, empty or not; its number button stays the keyboard's way in.
    const cell = event.target.closest(".cal-day");
    if (cell) openDay(cell.dataset.day);
  });
  $("calGrid")?.addEventListener("keydown", (event) => {
    const open = event.target.closest(".cal-day-open");
    const step = arrowStep(event.key, view.state.view);
    if (!open || !step) return;
    event.preventDefault();
    moveCursor(addDays(open.dataset.selectDay, step));
  });
  $("calAgenda")?.addEventListener("click", (event) => {
    const item = event.target.closest(".cal-agenda-item");
    if (item) openDay(item.dataset.day);
  });

  window.addEventListener("popstate", () => {
    view.state = parseCalendarState(location.search, view.today);
    rememberListSearch();
    view.opener = null;
    showView();
  });
}

const sameRange = (a, b) => a?.from === b.from && a?.to === b.to;

/** A newly shown period's meetings. */
async function loadMeetings() {
  const range = visibleRange(calendarLayout(view.state).days);
  if (!client || calendarPhase(view.result) === "unauthorized" || sameRange(view.meetings.range, range)) return;
  const sequence = ++view.meetingSequence;
  view.meetings = { ...view.meetings, range, entries: [], notes: [] };
  const read = await readMeetings(client, range);
  if (sequence !== view.meetingSequence) return;
  view.meetings = { ...read, range };
  render();
}

async function load() {
  if (view.state.view === "list") {
    if (calendarList) return calendarList.refresh();
    await showList();
    return Boolean(calendarList);
  }
  const sequence = ++view.sequence;
  const showingResults = ["ready", "partial"].includes(view.result.status);
  // Every load reads the shown period's meetings alongside the dates, so the page paints once.
  const range = visibleRange(calendarLayout(view.state).days);
  const meetingSequence = ++view.meetingSequence;
  const shownMeetings = sameRange(view.meetings.range, range) && ["ready", "partial"].includes(view.meetings.status)
    ? view.meetings : null;
  if (!sameRange(view.meetings.range, range)) view.meetings = { ...view.meetings, range, entries: [], notes: [] };
  if (!showingResults) {
    view.result = { status: "loading" };
    render();
  }
  view.today = localToday();
  const [result, meetings] = await Promise.all([readCalendar(client, { onProgress: result => {
    if (sequence !== view.sequence || (showingResults && result.status === "reading")) return;
    view.result = result;
    render();
  } }), readMeetings(client, range)]);
  const current = meetingSequence === view.meetingSequence;
  // A failed refresh keeps the meetings already on screen, like the dates.
  const meetingsFailed = current && shownMeetings !== null && meetings.status === "unavailable";
  if (current && !meetingsFailed) view.meetings = { ...meetings, range };
  if (sequence !== view.sequence) return;
  if (showingResults && (result.status === "unavailable" ||
      (result.status === "ready" && result.failed.length > 0 && result.readCount === 0))) {
    view.refreshFailed = true;
    render();
    announce("Calendar could not refresh. Try again.");
    return false;
  }
  view.refreshFailed = meetingsFailed;
  view.result = result;
  if (result.status === "unauthorized") view.stepNotice = null;
  const selected = pageDocContext?.snapshot().selected;
  if(selected?.kind === "deal" && result.status === "ready") void client.getDeal(selected.id).catch(() => {});
  if (["ready", "partial"].includes(result.status) && !meetingsFailed) view.updatedAt = new Date().toISOString();
  view.painted = null;
  render();
  announce(meetingsFailed ? "Calendar could not refresh. Try again." : STATE_COPY[calendarPhase(result)] || "");
  return result.status === "ready" && !meetingsFailed;
}

async function boot() {
  const resolved = resolveDealroomBoot(globalThis.location || { hostname: "", search: "" });
  mountPrefs();

  view.state = parseCalendarState(location.search, view.today);
  rememberListSearch();
  if (view.state.view !== "list") history.replaceState({ calendar: true }, "", calendarHref(view.state));
  wire();
  render();
  client = resolved.mode === "live" ? createLiveClient() : await (await import("./fixture-client.js")).createFixtureClient(resolved.options);
  mountNotificationBadge(client);
  mountAutoRefresh({
    document, window: globalThis.window, refresh: refreshCalendar,
    shouldRefresh: () => view.state.view !== "list" || view.today !== localToday(),
  });
  await refreshCalendar();
}

const { refresh: refreshCalendar } = mountLiveRefresh({
  document, subscribe: subscribeLive, keys: ["calendar"], refresh: () => client && load(),
});

boot();

export { view };
