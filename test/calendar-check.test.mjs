import { hasArtifactPage } from "./artifact-pages-fixture.mjs";
// V5-UX-B04 — the critical-dates Calendar.
//
// The calendar is a READ surface over two verbs the app already pins:
// `deal-room-board` (which deals exist) and `get-deal-room` (each deal's own
// critical_date rows, every horizon — not today-triage's 14-day window). These
// tests pin four things:
//
//   1. the date arithmetic is calendar arithmetic on YYYY-MM-DD, never on a
//      local clock that can slide a date across midnight;
//   2. the read is honest — a deal that could not be read makes the page
//      PARTIAL and names the deal, a row with no readable date is listed as
//      undated instead of being dropped, and a signed-out session shows nothing;
//   3. the URL is the view's memory (view, anchor, selected day);
//   4. the motion rule 9293d609: month/week transitions, approach pulses,
//      hover/press, a staggered entrance under a second, and a reduced-motion
//      fallback that leaves every date visible.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  CALENDAR_VIEWS, addDays, addMonths, approach, calendarHref, calendarPhase,
  criticalDateEntries, daysBetween, entriesByDay, entryWhen, localToday, monthGrid, motionDirection,
  ownerNames, parseCalendarState, readCalendar, recordsFor, settleOpenDay, stepAnchor, timelineBlocks, toDay, UNDATED, weekStrip,
} from "../js/calendar-model.js";
import { carrInterface } from "./carr-contract.mjs";

const ROOT = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, ROOT), "utf8");

/* ------------------------------------------------------------ date arithmetic */

test("toDay accepts a calendar date and node-pg's midnight timestamp, and refuses anything it would have to guess", () => {
  assert.equal(toDay("2026-09-30"), "2026-09-30");
  assert.equal(toDay("2026-09-30T00:00:00.000Z"), "2026-09-30");
  assert.equal(toDay("2026-09-30T00:00:00Z"), "2026-09-30");
  assert.equal(toDay("2026-09-30T00:00:00+00:00"), "2026-09-30");
  assert.equal(toDay("2026-09-30T14:00:00.000Z"), null, "a time of day is not a calendar date");
  assert.equal(toDay("2026-02-30"), null, "an impossible date is refused, not rolled over");
  assert.equal(toDay("next Tuesday"), null);
  assert.equal(toDay(null), null);
  assert.equal(toDay(undefined), null);
  assert.equal(toDay(20260930), null);
});

test("day arithmetic crosses month and year ends, and a month step clamps to the month's last day", () => {
  assert.equal(addDays("2026-09-30", 1), "2026-10-01");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(addMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(addMonths("2028-01-31", 1), "2028-02-29", "a leap year keeps the 29th");
  assert.equal(addMonths("2026-12-15", 1), "2027-01-15");
  assert.equal(addMonths("2026-01-15", -1), "2025-12-15");
  assert.equal(daysBetween("2026-09-24", "2026-10-01"), 7);
  assert.equal(daysBetween("2026-09-24", "2026-09-20"), -4);
});

test("today follows the Chicago business calendar across UTC midnight", () => {
  assert.equal(localToday(new Date("2026-09-25T04:00:00Z")), "2026-09-24");
  assert.equal(localToday(new Date("2026-09-25T05:00:00Z")), "2026-09-25");
});

test("the month grid is the Sunday-first weeks holding the anchor's month, with the month marked", () => {
  const grid = monthGrid("2026-09-24");
  assert.equal(grid.title, "September 2026");
  assert.equal(grid.days.length, 35, "September 2026 spans five weeks, so no week of only October shows");
  assert.equal(grid.days[0].day, "2026-08-30", "Sep 1 2026 is a Tuesday, so the grid opens on Sunday Aug 30");
  assert.equal(grid.days[2].day, "2026-09-01");
  assert.equal(grid.days[2].inMonth, true);
  assert.equal(grid.days[0].inMonth, false);
  assert.equal(grid.days.filter((cell) => cell.inMonth).length, 30);
  assert.equal(grid.days[34].day, "2026-10-03");
  assert.equal(monthGrid("2026-10-01").days.length, 35, "October 2026 ends on a Saturday row");
  assert.equal(monthGrid("2026-08-01").days.length, 42, "August 2026 opens on a Saturday and needs six weeks");
  assert.equal(monthGrid("2026-02-01").days.length, 28, "February 2026 fills exactly four weeks");
});

test("the week strip is the anchor's Sunday-first week with a readable range title", () => {
  const week = weekStrip("2026-09-24");
  assert.deepEqual(week.days.map((cell) => cell.day), [
    "2026-09-20", "2026-09-21", "2026-09-22", "2026-09-23", "2026-09-24", "2026-09-25", "2026-09-26",
  ]);
  assert.equal(week.title, "Sep 20 – 26, 2026");
  assert.equal(weekStrip("2026-09-30").title, "Sep 27 – Oct 3, 2026");
  assert.equal(weekStrip("2026-12-31").title, "Dec 27, 2026 – Jan 2, 2027");
});

/* ---------------------------------------------------------------- URL memory */

test("the address is the view's memory: view, anchor and selected day round-trip, and junk is dropped", () => {
  const today = "2026-09-24";
  assert.deepEqual(parseCalendarState("", today), { view: "month", anchor: today, day: null });
  const state = parseCalendarState("?view=week&d=2026-10-05&day=2026-10-07", today);
  assert.deepEqual(state, { view: "week", anchor: "2026-10-05", day: "2026-10-07" });
  assert.equal(calendarHref(state), "/calendar?view=week&d=2026-10-05&day=2026-10-07");
  assert.deepEqual(parseCalendarState(calendarHref(state).split("?")[1], today), state);
  assert.deepEqual(parseCalendarState("?view=year&d=soon&day=2026-02-30", today), { view: "month", anchor: today, day: null });
  assert.equal(calendarHref({ view: "month", anchor: today, day: null }), "/calendar?view=month&d=2026-09-24");
  assert.deepEqual(CALENDAR_VIEWS, ["month", "week", "day"]);
  const day = parseCalendarState("?view=day&d=2026-10-05&day=undated", today);
  assert.deepEqual(day, { view: "day", anchor: "2026-10-05", day: UNDATED }, "the undated list survives any move");
  assert.deepEqual(parseCalendarState(calendarHref(day).split("?")[1], today), day);
  assert.equal(stepAnchor(day, 1).anchor, "2026-10-06", "a day view steps one day");
  assert.equal(settleOpenDay({ ...day, day: "2026-10-06" }).day, null, "a day view shows only its own day");
});

test("a day's timeline places meetings by Central minutes and puts overlaps side by side", () => {
  const meeting = (key, at, end, all_day = false) => ({ key, at, end, all_day });
  const blocks = timelineBlocks([
    meeting("a", "2026-10-20T14:00:00Z", "2026-10-20T14:30:00Z"),
    meeting("b", "2026-10-20T15:00:00Z", "2026-10-20T16:00:00Z"),
    meeting("c", "2026-10-20T15:30:00Z", null),
    meeting("d", "2026-10-21T04:30:00Z", "2026-10-21T06:00:00Z"),
    meeting("e", "2026-10-20T05:00:00Z", "2026-10-21T05:00:00Z", true),
    { key: "f", day: "2026-10-20" },
    meeting("g", "2026-10-20T19:00:00Z", "2026-10-20T19:15:00Z"),
  ]);
  assert.deepEqual(blocks.map(({ entry, start, end, column, columns }) => [entry.key, start, end, column, columns]), [
    ["a", 540, 570, 0, 1],
    ["b", 600, 660, 0, 2],
    ["c", 630, 660, 1, 2],
    ["g", 840, 870, 0, 1],
    ["d", 1410, 1440, 0, 1],
  ]);
});

test("the open day stays only while the shown period holds it", () => {
  const open = { view: "month", anchor: "2026-10-01", day: "2026-10-29" };
  assert.deepEqual(settleOpenDay(open), open);
  assert.equal(settleOpenDay(stepAnchor(open, 1)).day, null, "next month closes it");
  assert.equal(settleOpenDay({ ...open, view: "week", anchor: "2026-10-29" }).day, "2026-10-29", "its week keeps it");
  assert.equal(settleOpenDay({ ...open, view: "week" }).day, null, "another week closes it");
  assert.equal(parseCalendarState("?view=month&d=2026-10-01&day=2026-11-12", "2026-10-20").day, null, "an address cannot open a hidden day");
  assert.deepEqual(parseCalendarState("?day=2026-12-15", "2026-10-20"), { view: "month", anchor: "2026-12-15", day: "2026-12-15" },
    "a link with a day and no anchor opens that day's month");
});

test("stepping moves a month or a week, and the motion direction follows the step", () => {
  const month = { view: "month", anchor: "2026-09-24", day: null };
  assert.equal(stepAnchor(month, 1).anchor, "2026-10-24");
  assert.equal(stepAnchor(month, -1).anchor, "2026-08-24");
  const week = { view: "week", anchor: "2026-09-24", day: "2026-09-25" };
  assert.equal(stepAnchor(week, 1).anchor, "2026-10-01");
  assert.equal(stepAnchor(week, 1).day, "2026-09-25", "a step keeps the selected day");
  assert.equal(motionDirection(month, stepAnchor(month, 1)), "forward");
  assert.equal(motionDirection(month, stepAnchor(month, -1)), "back");
  assert.equal(motionDirection(month, { ...month, view: "week" }), "zoom-in");
  assert.equal(motionDirection(week, { ...week, view: "month" }), "zoom-out");
  assert.equal(motionDirection(month, { ...month, day: "2026-09-02" }), "none", "selecting a day moves nothing");
  assert.equal(motionDirection(null, month), "enter");
});

/* ------------------------------------------------------------ approach pulses */

test("a date pulses faster as it approaches, and a settled date never pulses", () => {
  const today = "2026-09-24";
  assert.deepEqual(approach({ day: "2026-09-20", settled: false }, today), { band: "overdue", days: -4, pulse: "urgent", label: "4 days ago" });
  assert.deepEqual(approach({ day: today, settled: false }, today), { band: "today", days: 0, pulse: "urgent", label: "today" });
  assert.deepEqual(approach({ day: "2026-09-25", settled: false }, today), { band: "soon", days: 1, pulse: "attention", label: "tomorrow" });
  assert.equal(approach({ day: "2026-10-01", settled: false }, today).band, "soon", "seven days out is still this week");
  assert.equal(approach({ day: "2026-10-02", settled: false }, today).band, "near");
  assert.equal(approach({ day: "2026-10-02", settled: false }, today).pulse, "calm");
  assert.equal(approach({ day: "2026-10-24", settled: false }, today).band, "near", "thirty days out is near");
  assert.deepEqual(approach({ day: "2026-12-01", settled: false }, today), { band: "later", days: 68, pulse: "still", label: "in 68 days" });
  assert.deepEqual(approach({ day: "2026-09-20", settled: true }, today), { band: "settled", days: -4, pulse: "still", label: "4 days ago" });
  assert.equal(approach({ day: "2026-09-23", settled: false }, today).label, "yesterday");
});

test("a past meeting or tour is settled; a past step is overdue", () => {
  const today = "2026-09-24";
  assert.equal(approach({ day: "2026-09-20", type: "meeting", settled: false }, today).band, "settled");
  assert.equal(approach({ day: "2026-09-20", type: "tour", settled: false }, today).band, "settled");
  assert.equal(approach({ day: "2026-09-20", type: "step", settled: false }, today).band, "overdue");
  assert.equal(approach({ day: today, type: "tour", settled: false }, today).band, "today");
});

/* ------------------------------------------------------------- the entries */

const deal = { id: "d1", name: "Demo Crestview Dental", phase: "Negotiation", owner: "joe", operating_state: "active" };

test("a live get-deal-room row becomes an entry with its label, kind, source and status, and a row with no readable date is kept as undated", () => {
  const detail = {
    critical_dates: [
      { id: "cd-1", kind: "loi_expiry", due_on: "2026-10-02", note: "LOI expires", source: "LOI draft v3", status: "open", label: "LOI expires", date: "2026-10-02" },
      { id: "cd-2", kind: "option_window", due_on: "2026-09-01", note: null, source: "lease §4", status: "done", label: "option_window", date: "2026-09-01" },
      { id: "cd-3", kind: "earnout", due_on: null, note: "Earnout", source: null, status: "open", label: "Earnout", date: null },
    ],
  };
  const { entries, undated } = criticalDateEntries(deal, detail);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0], {
    key: "cd-1", deal_id: "d1", deal_name: "Demo Crestview Dental", day: "2026-10-02", label: "LOI expires",
    kind: "loi_expiry", kind_label: "LOI expiry", source: "LOI draft v3", status: "open", settled: false,
  });
  assert.equal(entries[1].settled, true, "a done date is settled");
  assert.equal(entries[1].label, "Option window", "a bare kind slug is shown as words");
  assert.equal(undated.length, 1);
  assert.equal(undated[0].label, "Earnout");
  assert.equal(undated[0].day, null);
});

test("the fixture adapter's {label, date} rows read the same way, with stable keys", () => {
  const { entries } = criticalDateEntries(deal, { critical_dates: [{ label: "Lease commencement", date: "2026-11-01" }] });
  assert.equal(entries[0].key, "d1:0");
  assert.equal(entries[0].day, "2026-11-01");
  assert.equal(entries[0].status, null, "a missing status is unknown, not open");
  assert.equal(entries[0].settled, false);
  assert.equal(entries[0].source, null);
});

test("entriesByDay groups by day and orders open before settled, then by label", () => {
  const rows = [
    { key: "b", day: "2026-10-02", label: "Zeta", settled: false },
    { key: "a", day: "2026-10-02", label: "Alpha", settled: true },
    { key: "c", day: "2026-10-02", label: "Beta", settled: false },
    { key: "d", day: "2026-10-03", label: "Gamma", settled: false },
  ];
  const map = entriesByDay(rows);
  assert.deepEqual(map.get("2026-10-02").map((row) => row.key), ["c", "b", "a"]);
  assert.equal(map.get("2026-10-03").length, 1);
});

/* ------------------------------------------------------------------ the read */

function stubClient({ board, details = {}, boardError = null, detailErrors = {} } = {}) {
  const calls = [];
  return {
    calls,
    async getBoard(options) {
      calls.push(["getBoard", options]);
      if (boardError) throw boardError;
      return board;
    },
    async getDeal(id) {
      calls.push(["getDeal", id]);
      if (detailErrors[id]) throw detailErrors[id];
      return details[id];
    },
  };
}

const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status });

test("readCalendar reads the board once and every deal's own record, and reports ready with every entry", async () => {
  const client = stubClient({
    board: { actor: "joe", deals: [deal, { ...deal, id: "d2", name: "Demo Bayside Ortho" }] },
    details: {
      d1: { critical_dates: [{ id: "x", kind: "loi_expiry", due_on: "2026-10-02", note: "LOI", source: "s", status: "open" }] },
      d2: { critical_dates: [] },
    },
  });
  const result = await readCalendar(client);
  assert.equal(result.status, "ready");
  assert.equal(result.dealCount, 2);
  assert.equal(result.readCount, 2);
  assert.equal(result.entries.length, 1);
  assert.deepEqual(result.failed, []);
  assert.deepEqual(client.calls[0], ["getBoard", { workspace: "all" }]);
  assert.deepEqual(client.calls.slice(1).map((call) => call[1]).sort(), ["d1", "d2"]);
  assert.equal(calendarPhase(result), "ready");
});

test("every entry reads in one template: what to do, the kind and name of its record, its owner, and when it is due or how late", async () => {
  const step = (id, record_kind, record_label, due_on, owner = "joe") => ({
    id, what: `Example step ${id}`, why: null, owner, record_kind, record_label, due_on, display_on: due_on,
    days_late: Math.max(0, daysBetween(due_on, "2026-10-20")), open_url: `/relationships?node=party:${id}`,
  });
  const { entries } = await readCalendar({
    getCalendarItems: async () => ({
      critical_dates: [{ id: "c1", deal_id: "d1", deal_name: "Example lease", owner: "dell", kind: "LOI expiry", due_on: "2026-10-25", done: false }],
      next_steps: [
        step("s1", "deal", "Example lease", "2026-10-17"),
        step("s2", "vendor", "Example Supply", "2026-10-19", "dell"),
        step("s3", "building", "Example Tower", "2026-10-20"),
        // An engine from before record_kind still names the record.
        { ...step("s4", undefined, "Example Clinic", "2026-10-21"), record_kind: undefined },
      ],
    }),
  });
  const template = entry => {
    const { word, records } = recordsFor(entry);
    return [entry.label, word, records.map(record => `${record.name} ${record.url}`).join(", "), ownerNames(entry), entryWhen(entry, "2026-10-20")];
  };
  assert.deepEqual(entries.map(template), [
    ["LOI expiry", "Deal", "Example lease /deals?deal=d1", "Dell", "Due Oct 25"],
    ["Example step s1", "Deal", "Example lease /relationships?node=party:s1", "Joe", "3 days late · Due Oct 17"],
    ["Example step s2", "Vendor", "Example Supply /relationships?node=party:s2", "Dell", "1 day late · Due Oct 19"],
    ["Example step s3", "Building", "Example Tower /relationships?node=party:s3", "Joe", "Due Oct 20"],
    ["Example step s4", "", "Example Clinic /relationships?node=party:s4", "Joe", "Due Oct 21"],
  ]);
  const meeting = {
    type: "meeting", day: "2026-10-20", at: "2026-10-20T15:00:00.000Z", owners: ["joe", "dell"],
    records: [{ kind: "deal", name: "Example lease", url: null }, { kind: null, name: "Example Person", url: null }],
  };
  assert.deepEqual([recordsFor(meeting).word, ownerNames(meeting), entryWhen(meeting, "2026-10-20")], ["", "Joe and Dell", "10:00 AM"]);
  assert.equal(recordsFor({ records: [{ kind: "deal", name: "A" }, { kind: "deal", name: "B" }] }).word, "Deals");
  assert.equal(entryWhen({ type: "tour", day: "2026-10-18" }, "2026-10-20"), "");
});

test("Calendar uses individual deal reads only when the engine read is missing", async () => {
  for (const [status, expected] of [[404, "empty"], [401, "unauthorized"], [403, "unauthorized"], [429, "unavailable"], [503, "unavailable"]]) {
    const client = stubClient({ board: { deals: [deal] }, details: { d1: { critical_dates: [] } } });
    client.getCalendarItems = async () => { throw httpError(status); };
    assert.equal(calendarPhase(await readCalendar(client)), expected);
    assert.deepEqual(client.calls.map(([method]) => method), status === 404 ? ["getBoard", "getDeal"] : []);
  }
});

test("a deal whose record cannot be read makes the page PARTIAL and names it; its dates are not guessed", async () => {
  const client = stubClient({
    board: { deals: [deal, { ...deal, id: "d2", name: "Demo Bayside Ortho" }] },
    details: { d1: { critical_dates: [{ id: "x", due_on: "2026-10-02", kind: "loi_expiry", status: "open" }] } },
    detailErrors: { d2: httpError(502) },
  });
  const result = await readCalendar(client);
  assert.equal(result.status, "ready");
  assert.deepEqual(result.failed, [{ deal_id: "d2", deal_name: "Demo Bayside Ortho" }]);
  assert.equal(result.entries.length, 1);
  assert.equal(calendarPhase(result), "partial");
});

test("a malformed deal answer counts as unread, never as a deal with no dates", async () => {
  for (const detail of [{ critical_dates: "soon" }, {}, null]) {
    const client = stubClient({ board: { deals: [deal] }, details: { d1: detail } });
    const result = await readCalendar(client);
    assert.deepEqual(result.failed.map((row) => row.deal_id), ["d1"], JSON.stringify(detail));
    assert.equal(result.readCount, 0);
    assert.equal(calendarPhase(result), "partial");
  }
});

test("an ended session on any read shows nothing at all", async () => {
  const onBoard = await readCalendar(stubClient({ boardError: httpError(401) }));
  assert.equal(onBoard.status, "unauthorized");
  assert.equal(calendarPhase(onBoard), "unauthorized");
  const onDeal = await readCalendar(stubClient({
    board: { deals: [deal] }, detailErrors: { d1: httpError(403) },
  }));
  assert.equal(onDeal.status, "unauthorized");
  assert.deepEqual(onDeal.entries, [], "no half-read dates survive a sign-out");
});

test("an unreadable board is unavailable, and an empty book is empty — the two are never confused", async () => {
  assert.equal(calendarPhase(await readCalendar(stubClient({ boardError: httpError(502) }))), "unavailable");
  assert.equal(calendarPhase(await readCalendar(stubClient({ board: { deals: "none" } }))), "unavailable");
  assert.equal(calendarPhase(await readCalendar(stubClient({ board: { deals: [] } }))), "empty");
  const noDates = await readCalendar(stubClient({ board: { deals: [deal] }, details: { d1: { critical_dates: [] } } }));
  assert.equal(calendarPhase(noDates), "empty");
  assert.equal(calendarPhase({ status: "loading" }), "loading");
});

test("the per-deal reads are bounded: never more than the concurrency limit in flight", async () => {
  let inFlight = 0;
  let peak = 0;
  const deals = Array.from({ length: 12 }, (_, index) => ({ ...deal, id: `d${index}` }));
  const client = {
    async getBoard() { return { deals }; },
    async getDeal() {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1;
      return { critical_dates: [] };
    },
  };
  const result = await readCalendar(client, { concurrency: 3 });
  assert.equal(result.readCount, 12);
  assert.ok(peak <= 3, `peak ${peak} exceeded the limit`);
});

test("the calendar reads through the fixture adapter's real getBoard/getDeal shapes", async () => {
  const { createFixtureClient } = await import("../js/fixture-client.js");
  const seedText = await read("data/board-seed.json");
  const client = await createFixtureClient({ seedUrl: `data:application/json;base64,${Buffer.from(seedText).toString("base64")}` });
  const result = await readCalendar(client);
  assert.equal(result.status, "ready");
  assert.ok(result.dealCount > 0);
  assert.deepEqual(result.entries.map(({ key, day, kind }) => ({ key, day, kind })), [
    { key: "demo-option-notice", day: "2026-10-15", kind: "option_notice" },
  ]);
});

/* ----------------------------------------------------------------- the page */

test("the Calendar is a routed, shipped surface that reads only pinned verbs", async () => {
  const routes = (await import("../js/routes.js")).routeContract;
  const carr = carrInterface;
  const summary = await read("SUMMARY.md");
  assert.equal(routes.routes["/calendar"], "calendar.html");
  for (const verb of ["deal-room-board", "get-deal-room"]) assert.ok(carr.mcp_operations.includes(verb), `${verb} must stay pinned`);
  assert.match(summary, /calendar\.html/);

  const js = await read("js/calendar.js");
  const model = await read("js/calendar-model.js");
  // Reads only: no write verb, no idempotency key, no fixture on the live path.
  for (const source of [js, model]) {
    assert.doesNotMatch(source, /addCriticalDate|patchDealField|idempotency_key|setNextStep/);
  }
  assert.match(js, /resolveDealroomBoot/, "live or fixture is decided by the reviewed boot rule, never by the page");
  assert.doesNotMatch(model, /fixture-client|createFixtureClient|board-seed/, "the model has no fixture branch");
  assert.match(js, /mountNotificationBadge\(/);
  assert.match(js, /history\.(pushState|replaceState)/, "the address carries the view");
});

test("the Calendar page carries the shared shell, an accessible grid and an agenda that never waits on motion", async () => {
  const html = await read("calendar.html");
  assert.match(html, /<html lang="en" data-theme="dark" data-density="comfortable" data-motion="full">/);
  assert.match(html, /<a class="skip" href="#main">/);
  assert.match(html, /<link rel="stylesheet" href="\/css\/system\.css">/);
  assert.match(html, /<link rel="stylesheet" href="\/css\/calendar\.css">/);
  assert.match(html, /id="appShell"/);
  assert.doesNotMatch(html, /<button class="doc-fab" type="button" id="docFab"/);
  assert.doesNotMatch(html, /id="docReading">Doc is reading: Calendar</);
  assert.match(html, /id="receiptDock"/);
  assert.match(html, /id="calGrid"[^>]*role="grid"/);
  assert.match(html, /data-view="month"[^>]*aria-pressed="true"/);
  assert.match(html, /data-view="week"[^>]*aria-pressed="false"/);
  assert.match(html, /id="calPrev"/);
  assert.match(html, /id="calToday"/);
  assert.match(html, /id="calNext"/);
  assert.match(html, /id="calPeriod"[^>]*aria-live="polite"/);
  assert.match(html, /id="calAgenda"/, "the Coming up list provides shortcuts to upcoming days");
  assert.match(html, /id="calUndated"/, "undated rows have a place, so missing is not shown as empty");
  assert.match(html, /id="dayPanel"/);
  assert.match(html, /<script type="module" src="\/js\/calendar\.js"><\/script>/);
  assert.doesNotMatch(html, /<p class="(?:intro|lede|description)"/);
});

/* ------------------------------------------------------------------- motion */

const css = await read("css/calendar.css");

test("month and week transitions move once, on transform and opacity, with the V2 panel duration", () => {
  const frames = { forward: "cal-slide-forward", back: "cal-slide-back", "zoom-in": "cal-zoom-in", "zoom-out": "cal-zoom-out" };
  for (const [direction, frame] of Object.entries(frames)) {
    assert.match(css, new RegExp(`\\.cal-grid\\[data-enter="${direction}"\\] \\{ animation: ${frame} var\\(--duration-panel\\) var\\(--ease-out\\); \\}`), direction);
    const body = css.match(new RegExp(`@keyframes ${frame} \\{([^@]*?)\\}\\s*\\}`))?.[1] || "";
    assert.match(body, /transform: (?:translateX|scale)\(/, `${frame} moves`);
    assert.doesNotMatch(body.replace(/opacity:[^;]+;|transform:[^;]+;/g, ""), /[a-z-]+:/, `${frame} animates only transform and opacity`);
  }
});

test("a date's nearness is a still shape: no marker loops", () => {
  assert.doesNotMatch(css, /infinite/, "nothing on the calendar loops");
  assert.doesNotMatch(css, /breathe|receipt-in/, "the V1 pulse and entrance keyframes are gone");
  assert.match(css, /\.cal-pulse\[data-pulse="urgent"\][^{]*\{[^}]*border: 3px double/, "urgent is a double ring");
  assert.match(css, /\.cal-pulse\[data-pulse="attention"\][^{]*\{[^}]*content-box/, "attention is a ringed dot");
  assert.match(css, /\.cal-pulse\[data-pulse="still"\][^{]*\{[^}]*background: transparent/, "still is a hollow ring");
});

test("every interactive calendar element answers hover and press with a surface step, never a lift", () => {
  for (const selector of ["\\.cal-day", "\\.cal-chip", "\\.cal-agenda-item"]) {
    assert.match(css, new RegExp(`${selector}:hover \\{[^}]*background:`), `${selector} hover`);
    assert.match(css, new RegExp(`${selector}:active \\{[^}]*background:`), `${selector} press`);
    assert.doesNotMatch(css, new RegExp(`${selector}:(?:hover|active) \\{[^}]*transform`), `${selector} does not move`);
  }
});

test("no staggered entrance: every cell is painted whole", async () => {
  assert.doesNotMatch(css, /--stagger|animation-delay/);
  const js = await read("js/calendar.js");
  assert.doesNotMatch(js, /data-stagger-index|\.style\.(?!setProperty\(["`]--)/, "the calendar writes no inline style beyond the timeline's custom properties");
  const durations = [...css.matchAll(/var\((--(?:motion|duration)-[a-z]+)\)/g)].map((match) => match[1]);
  for (const token of durations) assert.match(token, /^--duration-(press|hover|menu|panel)$/, "only the V2 duration tokens");
});

/**
 * The reduced-motion fallback, FORCED rather than read. The shared floor in
 * css/system.css strips every animation and transition under
 * prefers-reduced-motion: reduce (and data-motion="reduced"). This test does
 * the same to the page sheet — removes every animation and transition
 * declaration — and then checks that what is left shows every date: no rule
 * leaves a cell, chip or agenda row invisible, collapsed or off-screen, which is
 * what a `from { opacity: 0 }` start state would do if a page relied on the
 * animation to reveal content.
 */
test("reduced motion: forcing the fallback leaves every date visible and every state legible", () => {
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/, "the page has its own reduced-motion block");
  assert.match(css, /:root\[data-motion="reduced"\]/, "the in-app motion preference is honoured too");

  const reducedBlock = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/)?.[1] || "";
  assert.match(reducedBlock, /animation: none/, "the period move is dropped outright");

  const forced = css
    .replace(/@keyframes[^{]+\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g, "")
    .replace(/(?:animation|transition)(?:-[a-z]+)?\s*:[^;}]+;?/g, "");
  const rules = [...forced.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  // `display: none` is not in this list on purpose: the sheet uses it for
  // layout (the deal name inside a month cell, the weekday header on a phone),
  // which is identical with motion on or off, and the same text is in the day
  // panel and the cell's label. The fallback risk is a START state — something
  // at zero opacity or hidden that only an animation would have revealed.
  const hides = /opacity:\s*0(?![.\d])|visibility:\s*hidden|transform:\s*scale\(0\)/;
  for (const [, selector, body] of rules) {
    if (!/cal-(day|chip|agenda|grid|pulse|week|undated)/.test(selector)) continue;
    if (/\[hidden\]|:not\(|\.sr-only/.test(selector)) continue;
    assert.doesNotMatch(body, hides, `${selector.trim()} hides content once motion is gone`);
  }
  // The marker shape carries the state; it never depended on motion.
  assert.match(css, /\.cal-pulse\[data-pulse="urgent"\][^{]*\{[^}]*double/, "urgent is a double ring, readable still");
  assert.match(css, /\.cal-pulse\[data-pulse="still"\][^{]*\{[^}]*background: transparent/, "still is a hollow dot");
});

test("reduced motion is honoured by the script too: no programmatic scroll animation or timed reveal", async () => {
  const js = await read("js/calendar.js");
  assert.match(js, /prefers-reduced-motion: reduce/);
  assert.match(js, /data-motion/);
  assert.doesNotMatch(js, /behavior:\s*["']smooth["']\s*}/, "smooth scrolling is chosen per preference, never hard-coded");
});

test('Calendar bounds its batch read and reports the remaining deals as unread', async () => {
  let reads = 0;
  const result = await readCalendar({
    getBoard: async () => ({ deals: Array.from({length: 120}, (_, i) => ({id: `demo-${i}`, name: `Demo ${i}`})) }),
    getDeal: async () => { reads++; return { critical_dates: [] }; },
  });
  assert.equal(reads, 100);
  assert.equal(result.failed.length, 20);
  assert.equal(calendarPhase(result), 'partial');
});

test("a calendar entry's owner byline names a partner by first name", () => {
  assert.equal(ownerNames({ owners: ["joe", "dell"] }), "Joe and Dell");
  assert.equal(ownerNames({ owner: "Quinn Sample" }), "Quinn");
});

const exampleDeal = { id: "example-deal", name: "Example lease", owner: "joe" };

test("a proposed critical date stays active", () => {
  const { entries } = criticalDateEntries(exampleDeal, {
    critical_dates: [{ id: "proposed-date", kind: "lease_expiration", due_on: "2026-11-01", status: "proposed" }],
  });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].status, "proposed");
  assert.equal(entries[0].settled, false);
});

test("the per-deal fallback reads open and proposed dates but not done dates", async () => {
  const result = await readCalendar({
    async getBoard() {
      return { deals: [exampleDeal] };
    },
    async getDeal() {
      return {
        critical_dates: [
          { id: "open-date", kind: "loi_expiry", due_on: "2026-10-02", status: "open" },
          { id: "proposed-date", kind: "lease_expiration", due_on: "2026-11-02", status: "proposed" },
          { id: "done-date", kind: "earnout", due_on: "2026-12-02", status: "done" },
        ],
      };
    },
  });
  assert.equal(result.status, "ready");
  assert.deepEqual(
    result.entries.map(({ key, status }) => [key, status]),
    [
      ["open-date", "open"],
      ["proposed-date", "proposed"],
    ],
  );
});
