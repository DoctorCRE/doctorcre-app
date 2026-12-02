import assert from "node:assert/strict";
import { join } from "node:path";
import test, { after, before, type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page, Request, WebSocketRoute } from "playwright";
import { buildArtifact } from "../scripts/artifact.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium } from "./browser-harness.mjs";
import { ownedFixtureServer } from "./fixture-probe.ts";

let server: Awaited<ReturnType<typeof ownedFixtureServer>>;
let browser: Awaited<ReturnType<typeof chromium.launch>>;
before(async () => {
  const outDir = temporaryDirectory("home-bento-");
  await buildArtifact({ root: process.cwd(), outDir });
  server = await ownedFixtureServer({ root: join(outDir, "site") });
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const today = "2026-11-30";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type CardRecord = Record<string, unknown> & {
  item_id: string;
  action_id?: string | null;
  snoozed_until?: string | null;
};

const stepCard = (n: number, title: string, fields: Record<string, unknown> = {}): CardRecord => ({
  item_id: `next_action:${id(n)}`,
  card_id: `next_action:${id(n)}`,
  source_type: "next_action",
  source_id: id(n),
  source_version: "1",
  base_version: "1:0:inbox",
  source_state: "needs_attention",
  title,
  why: "Example Dental · Confirmed during the walkthrough",
  primary_action: "Mark done",
  activity_at: "2026-11-29T15:00:00.000Z",
  completed_at: null,
  due_on: null,
  hold_until: null,
  snoozed_until: null,
  disposition: "inbox",
  section: "inbox",
  unseen: false,
  context_label: "Example Dental",
  open_url: `/deals?deal=${id(99)}&focus=next-step&step=${id(n)}`,
  deal_id: id(99),
  kind_label: "Task",
  action_id: id(n),
  action_version: 1,
  merged_source_ids: [id(n)],
  waiting_version: 0,
  waiting_on: null,
  source_activity: null,
  undo_completion: false,
  returns_at: null,
  waiting_reason: null,
  days_late: null,
  late_label: null,
  tile: "reminders",
  ...fields,
});

const replyDraftCard = (n: number, title: string) => ({
  ...stepCard(n, title, {
    item_id: `reply_draft:${id(n)}`,
    card_id: `reply_draft:${id(n)}`,
    source_type: "email_proposal",
    kind_label: "Reply draft",
    primary_action: "Open",
    action_id: null,
    action_version: null,
    deal_id: null,
    open_url: null,
    reply_draft_id: id(n),
    reply_draft_status: "pending",
    why: "Draft confirms Thursday at 2:00 PM works",
    tile: "inbox",
  }),
});

const partnerAskCard = (n: number, title: string) => ({
  ...stepCard(n, title, {
    item_id: `partner_ask:${id(n)}`,
    card_id: `partner_ask:${id(n)}`,
    source_type: "notification",
    kind: "partner_ask",
    kind_label: "Update",
    primary_action: "Open",
    action_id: null,
    action_version: null,
    open_url: `/deals?deal=${id(101)}&activity=${id(500 + n)}`,
    deal_id: id(101),
    why: "Can we push for $65/sf on the counter?",
    tile: "inbox",
    partner_ask: {
      id: id(n),
      author_id: id(2),
      recipient_id: id(1),
      target: { kind: "deal", id: id(101) },
      source: { kind: "note", activity_id: id(500 + n) },
      first_read_at: null,
      resolution: null,
      destination: {
        target: { kind: "deal", id: id(101) },
        activity_id: id(500 + n),
        open_url: `/deals?deal=${id(101)}&activity=${id(500 + n)}`,
      },
    },
  }),
});

const docSuggestionCard = (n: number, title: string) => ({
  ...stepCard(n, title, {
    item_id: `suggestion:${id(n)}`,
    card_id: `suggestion:${id(n)}`,
    source_type: "email_proposal",
    kind_label: "Suggestion",
    primary_action: "Review suggestions",
    action_id: null,
    action_version: null,
    deal_id: null,
    open_url: null,
    suggestions: [{ id: id(600 + n) }],
    why: "Suggested target: Example Dental",
    tile: "inbox",
  }),
});

const waitingSnoozed = (n: number, title: string, until = "2026-12-02T14:00:00Z") =>
  stepCard(n, title, {
    section: "snoozed",
    disposition: "snoozed",
    snoozed_until: until,
    returns_at: until,
    waiting_reason: "Snoozed",
    primary_action: null,
    tile: "waiting",
  });

const waitingSending = (n: number, title: string) =>
  stepCard(n, title, {
    item_id: `reply_draft:${id(n)}`,
    card_id: `reply_draft:${id(n)}`,
    source_type: "email_proposal",
    source_state: "working",
    kind_label: "Reply draft",
    section: "working",
    disposition: "inbox",
    action_id: null,
    action_version: null,
    deal_id: null,
    open_url: null,
    waiting_reason: "Checking Sent",
    primary_action: null,
    tile: "waiting",
  });

const makeDeal = (n: number, phase: string, fields: Record<string, unknown> = {}) => ({
  id: id(100 + n),
  name: `Example Deal ${n}`,
  phase,
  owner: "joe",
  attention: null,
  operating_state: "active",
  workspace_kind: "team",
  next_step_required: false,
  open_actions: [{ id: id(200 + n), owner: "joe", due_on: "2026-12-04", description: "Call landlord" }],
  ...fields,
});

const criticalDate = (n: number, due_on: string) => ({
  id: id(300 + n),
  deal_id: id(101),
  deal_name: `Example Deal ${n}`,
  owner: "joe",
  kind: "Due diligence ends",
  due_on,
  done: false,
});

const group = (items: unknown[]) => ({ count: items.length, items: [...items] });

type OpenOptions = {
  width: number;
  height: number;
  theme?: "light" | "dark";
  reminders?: CardRecord[];
  inbox?: CardRecord[];
  waiting?: CardRecord[];
  dates?: unknown[];
  deals?: unknown[];
  meetings?: unknown[];
  leadCounts?: unknown;
  onMark?: (body: Record<string, unknown>) => void;
  failMark?: (body: Record<string, unknown>) => number | null;
  beforeDashboardResponse?: () => Promise<void> | undefined;
  prepare?: (page: Page) => Promise<void>;
};

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(Object.entries(value));
}

async function openBentoHome(t: TestContext, options: OpenOptions): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: options.width, height: options.height },
    timezoneId: "America/Chicago",
    ...(options.width <= 420 ? { hasTouch: true, isMobile: true } : {}),
  });
  t.after(() => context.close());
  const page = await context.newPage();
  const theme = options.theme ?? "dark";
  await page.clock.install({ time: new Date("2026-11-30T16:55:00Z") });
  await page.addInitScript(
    ({ selectedTheme }) => {
      localStorage.setItem(
        "doctorcre.visual-preferences",
        JSON.stringify({ theme: selectedTheme, walkthroughSeen: { joe: true } }),
      );
    },
    { selectedTheme: theme },
  );

  const inboxState = options.inbox ?? [
    replyDraftCard(11, "Send reply to Maya Example on tour times"),
    partnerAskCard(12, "Dell asked about Example Vet TI allowance"),
    docSuggestionCard(13, "Confirm deal for Sam Example's intro email"),
    docSuggestionCard(14, "Step may be done: Send parking study"),
    replyDraftCard(15, "Send follow-up to Jordan Example on redlines"),
    docSuggestionCard(16, "Confirm deal for Elena Example's floor plan"),
  ];
  let waitingState = options.waiting ?? [
    waitingSending(31, "Reply to Maya Example is sending"),
    waitingSnoozed(32, "Send parking study to landlord"),
    waitingSnoozed(33, "Confirm insurance certificate wording"),
    waitingSnoozed(34, "Check sign criteria with city planner"),
  ];
  let remindersState = options.reminders ?? [
    stepCard(1, "Call Dr. Lane with second tour times", { due_on: today }),
    stepCard(2, "Send revised counter terms to landlord broker", { due_on: today }),
    stepCard(3, "Review architect test-fit for Suite 300", { due_on: "2026-11-28", days_late: 2 }),
    stepCard(4, "Confirm earnest money wire instructions", { due_on: "2026-11-26", days_late: 4 }),
    stepCard(5, "Call lender rep on appraisal timing"),
    stepCard(6, "Share updated comps deck with client team"),
    stepCard(7, "Follow up on older signage question", { due_on: "2026-11-10", days_late: 20 }),
  ];

  const dealRows = options.deals ?? [
    makeDeal(1, "Research", { attention: { reason: "A suggestion has waited 2 days." } }),
    makeDeal(2, "Legal", {
      attention: { reason: "No next step set." },
      next_step_required: true,
      open_actions: [],
    }),
    makeDeal(3, "Negotiation", { attention: { reason: "Counter step is overdue." } }),
    makeDeal(4, "Site Selection", {
      attention: { reason: "No next step set." },
      next_step_required: true,
      open_actions: [],
    }),
    makeDeal(5, "Due Diligence", { attention: { reason: "Quiet 7 days since last touch." } }),
    makeDeal(6, "Closing", { attention: { reason: "Lease fact review waiting." } }),
  ];

  const meetingRows = options.meetings ?? [
    {
      title: "Weekly Pipeline Strategy Call",
      start: "2026-11-30T16:00:00Z",
      end: "2026-11-30T16:45:00Z",
      attendees: [{ name: "Joe" }, { name: "Dell" }],
    },
    {
      title: "Example Dental Site Visit Prep",
      start: "2026-11-30T17:00:00Z",
      end: "2026-11-30T17:30:00Z",
      location: "Zoom",
      attendees: [{ name: "Maya Example" }],
    },
    {
      title: "Example Vet LOI Terms Call",
      start: "2026-11-30T19:30:00Z",
      end: "2026-11-30T20:00:00Z",
      attendees: [{ name: "Jordan Example" }],
    },
  ];

  const dates = options.dates ?? [];

  await page.route(
    (url) => url.pathname === "/" || url.pathname === "/workspace.html",
    async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(
        "<html ",
        '<html data-home-today-from-engine data-partner-sign-in="engine" ',
      );
      await route.fulfill({ response, body });
    },
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      headers: { "x-doctorcre-partner-sign-in": "engine" },
      json: { actor: { slug: "joe" }, csrf_token: "synthetic" },
    }),
  );
  await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", async (route) => {
    const json = {
      ok: true,
      schema_version: "home-inbox.v6",
      home_mark_drop: true,
      home_proposal_drop: true,
      reminders: group(remindersState),
      inbox: group(inboxState),
      waiting: group(waitingState),
    };
    await options.beforeDashboardResponse?.();
    await route.fulfill({ json });
  });
  await page.route("**/api/engine/home/held-steps", (route) =>
    route.fulfill({ json: { proposals: [], automatic_resolutions: [] } }),
  );
  await page.route("**/api/engine/home/today", (route) =>
    route.fulfill({
      json: {
        ok: true,
        schema_version: "home-today.v1",
        today,
        viewer: "joe",
        meetings: { state: "ready", observed_at: "2026-11-30T16:50:00Z", items: meetingRows, follow_up_reviews: [] },
      },
    }),
  );
  await page.route("**/api/engine/calendar/critical-dates", (route) =>
    route.fulfill({ json: { schema_version: "calendar-critical-dates.v1", critical_dates: dates } }),
  );
  await page.route("**/api/engine/calendar/meetings*", (route) =>
    route.fulfill({ json: { ok: true, schema_version: "calendar-meetings.v1", meetings: [], tours: [] } }),
  );
  await page.route("**/api/engine/leads/counts", (route) =>
    route.fulfill({
      json: options.leadCounts ?? { schema_version: "lead-counts.v1", new_from_email: 9, follow_ups_late: 3 },
    }),
  );
  await page.route("**/api/engine/weekly-reviews*", (route) =>
    route.fulfill({
      json: {
        open_deals: { count: 37 },
        items: [
          {
            deal_id: id(101),
            state: "open",
            workspace_kind: "team",
            operating_state: "active",
            reviewed: { by: "joe" },
          },
          { deal_id: id(102), state: "open", workspace_kind: "team", operating_state: "parked", reviewed: null },
        ],
      },
    }),
  );
  await page.route("**/api/engine/home/marks", async (route) => {
    const body = asRecord(route.request().postDataJSON());
    options.onMark?.(body);
    const failStatus = options.failMark?.(body) ?? null;
    if (failStatus) {
      return route.fulfill({ status: failStatus, json: { error: "temporary_failure" } });
    }
    if (body.action === "unsnooze" && typeof body.item_id === "string") {
      const woken = waitingState.find((entry) => entry.item_id === body.item_id);
      waitingState = waitingState.filter((entry) => entry.item_id !== body.item_id);
      if (woken) {
        remindersState = [
          ...remindersState,
          { ...woken, section: "inbox", disposition: "inbox", snoozed_until: null, tile: "reminders" },
        ];
      }
      return route.fulfill({ json: { ok: true, item_id: body.item_id, base_version: "1:1:inbox" } });
    }
    return route.fulfill({ json: { ok: true, item_id: body.item_id, base_version: "1:1:inbox" } });
  });
  await page.route("**/api/engine/reply-drafts/*", (route) =>
    route.fulfill({
      json: {
        reply_draft: {
          id: id(11),
          version: 1,
          status: "pending",
          subject: "Re: Example Dental site visit",
          body: "Thursday at 2:00 PM works great.",
          to: ["maya@example.com"],
          cc: [],
        },
        thread: [
          {
            activity_id: id(91),
            happened_at: "2026-11-30T14:00:00Z",
            sender_name: "Maya Example",
            body: "Does Thursday at 2:00 PM work?",
            folded: null,
          },
        ],
        proposals: [],
      },
    }),
  );
  await page.route("**/api/engine/home/cards/*", (route) => {
    const raw = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop() ?? "");
    const match = [...inboxState, ...remindersState, ...waitingState].find((entry) => entry.item_id === raw);
    return route.fulfill(match ? { json: match } : { status: 404, json: { error: "not_found" } });
  });
  await page.route("**/api/engine/doc/link/status", (route) => route.fulfill({ json: { status: "ready" } }));
  await page.route("**/mcp", async (route) => {
    const call = route.request().postDataJSON();
    const name = call.params?.name;
    const args = asRecord(call.params?.arguments);
    let payload: unknown = { ok: true };
    if (name === "deal-room-board") payload = { board_from_engine: true, deals: dealRows };
    else if (name === "read-home-inbox-v5") {
      payload = {
        ok: true,
        schema_version: "home-inbox.v5",
        truncated: false,
        limit: 1000,
        working_collapsed: true,
        engine_marks: true,
        items: [...remindersState, ...inboxState, ...waitingState].map(({ card_id: _cardId, ...rest }) => rest),
      };
    } else if (name === "save-engine-home-mark") {
      options.onMark?.(args);
      const failStatus = options.failMark?.(args) ?? null;
      if (failStatus) {
        return route.fulfill({ status: failStatus, json: { error: "temporary_failure" } });
      }
      const woken = waitingState.find((entry) => entry.item_id === args.item_id);
      if (args.action === "unsnooze" && typeof args.item_id === "string") {
        waitingState = waitingState.filter((entry) => entry.item_id !== args.item_id);
        if (woken) {
          remindersState = [
            ...remindersState,
            {
              ...woken,
              section: "inbox",
              disposition: "inbox",
              snoozed_until: null,
              tile: "reminders",
            },
          ];
        }
      }
      payload = {
        ok: true,
        item_id: args.item_id,
        base_version: "1:1:inbox",
        previous: {
          disposition: "snoozed",
          snoozed_until: woken?.snoozed_until ?? null,
        },
      };
    } else if (name === "read-engine-home-card") {
      const match = [...inboxState, ...remindersState, ...waitingState].find((entry) => entry.item_id === args.item_id);
      payload = match ?? { error: "not_found" };
    } else if (name === "read-engine-home-draft") {
      payload = {
        draft_id: args.id ?? id(11),
        version: 1,
        status: "pending",
        subject: "Re: Example Dental site visit",
        body: "Thursday at 2:00 PM works great.",
        to: "maya@example.test",
        cc: "",
        attachments: [],
        source_activity: { id: id(91), subject: "Example Dental site visit" },
        thread: [
          {
            activity_id: id(91),
            happened_at: "2026-11-30T14:00:00Z",
            sender_name: "Maya Example",
            body: "Does Thursday at 2:00 PM work?",
            folded: null,
          },
        ],
      };
    } else if (name === "read-engine-home-proposal") {
      payload = {
        proposal_id: args.id ?? id(635),
        kind: "next_step",
        evidence: "Landlord asked for revised counter by Friday.",
        target_name: "Example Dental",
        what: "Send revised counter terms",
        due_on: "2026-12-04",
      };
    } else if (name === "end-engine-home-step") {
      const actionId = args.action_id;
      remindersState = remindersState.filter((entry) => entry.action_id !== actionId);
      payload = { ok: true, next_step_id: actionId, status: "done", change_id: 99 };
    }
    await route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
    });
  });

  await options.prepare?.(page);
  const response = await page.goto(`${server.origin}/?mode=live`, { waitUntil: "domcontentloaded" });
  assert.equal(response?.status(), 200);
  await page.locator("#homeRoot[data-home-ready]").waitFor();
  await Promise.all([
    page.getByRole("region", { name: "Action Queue", exact: true }).waitFor(),
    page.getByRole("region", { name: "Deals Needing Attention", exact: true }).locator(".home-count-pill").waitFor(),
    page.locator('section[aria-label="Today\'s Schedule"][aria-busy="false"]').waitFor(),
    page
      .getByRole("button", { name: /No critical dates in next 14d/i })
      .or(page.getByRole("region", { name: /Critical Dates/ }))
      .waitFor(),
    page.locator('.home-kpi-tile[href="/leads"] .home-kpi-num:not([title])').waitFor(),
  ]);
  return page;
}

test("Home live notices refresh matching tiles and preserve an open draft until Home unmounts", async (t) => {
  const inbox = [replyDraftCard(11, "Send reply on tour times")];
  const steps = [stepCard(100, "Check the first tour plan")];
  const { promise: connected, resolve: connect } = Promise.withResolvers<WebSocketRoute>();
  const dashboard = "/api/engine/home/inbox";
  const meetings = "/api/engine/home/today";
  const tours = "/api/engine/calendar/meetings";
  const deals = "/api/engine/weekly-reviews";
  const leads = "/api/engine/leads/counts";
  const dates = "/api/engine/calendar/critical-dates";
  const tiles = [dashboard, meetings, tours, deals, leads, dates];
  const reads: string[] = [];
  let inboxReads = 0;
  const { promise: snapshotTaken, resolve: confirmSnapshot } = Promise.withResolvers<void>();
  const { promise: holdRead, resolve: releaseRead } = Promise.withResolvers<void>();
  let holdNextDashboard = false;
  const isInboxRead = (request: Request) =>
    new URL(request.url()).pathname === "/mcp" && request.postDataJSON()?.params?.name === "read-home-inbox-v5";
  const page = await openBentoHome(t, {
    width: 1440,
    height: 900,
    inbox,
    reminders: steps,
    beforeDashboardResponse: () => {
      if (!holdNextDashboard) return;
      holdNextDashboard = false;
      confirmSnapshot();
      return holdRead;
    },
    prepare: async (page) => {
      await page.routeWebSocket("**/api/engine/live", connect);
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (tiles.includes(path)) reads.push(path);
        if (isInboxRead(request)) inboxReads++;
      });
    },
  });
  const socket = await connected;
  function readResponse(path: string) {
    return page.waitForResponse((response) => new URL(response.url()).pathname === path, { timeout: 5000 });
  }
  const rereads = tiles.map(readResponse);
  reads.length = 0;
  socket.send(JSON.stringify({ type: "hello", epoch: "test", seq: 0 }));
  await Promise.all(rereads);
  assert.deepEqual(reads.sort(), [...tiles].sort());

  const queue = page.getByRole("region", { name: "Action Queue", exact: true });
  await queue.getByRole("link", { name: "Send reply on tour times" }).click();
  const dialog = page.getByRole("dialog", { name: "Action Queue" });
  await dialog.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = dialog.getByRole("textbox", { name: "Message", exact: true });
  await editor.fill("Unsaved reply");
  await expect(editor).toBeFocused();

  function sendNotice(seq: number, topic: string) {
    socket.send(JSON.stringify({ type: "notice", seq, topic, id: id(100), version: seq }));
  }
  holdNextDashboard = true;
  reads.length = 0;
  sendNotice(1, "reply_draft");
  try {
    await snapshotTaken;
    inbox.push(replyDraftCard(101, "Review revised availability"));
    const refreshedDates = readResponse(dates);
    sendNotice(2, "reply_draft");
    sendNotice(3, "reply_draft");
    sendNotice(4, "critical_date");
    await refreshedDates;
    assert.deepEqual(reads, [dashboard, dates]);
  } finally {
    releaseRead();
  }
  await dialog.getByRole("link", { name: "Review revised availability" }).waitFor({ timeout: 5000 });
  assert.deepEqual(reads, [dashboard, dates, dashboard]);
  await expect(editor).toHaveValue("Unsaved reply");
  await expect(editor).toBeFocused();

  for (const [seq, topic, expected] of [
    [5, "deal", [dashboard, deals]],
    [6, "calendar_agenda", [dashboard, meetings]],
    [7, "tour_plan", [tours]],
    [8, "lead", [dashboard, leads]],
  ] as const) {
    reads.length = 0;
    const responses = expected.map(readResponse);
    sendNotice(seq, topic);
    await Promise.all((await Promise.all(responses)).map((response) => response.finished()));
    assert.deepEqual(reads.sort(), [...expected].sort(), topic);
  }
  await page.keyboard.press("Escape");
  steps.push(stepCard(102, "Send updated tour plan"));
  sendNotice(9, "next_step");
  await page
    .getByRole("region", { name: "Your Moves", exact: true })
    .getByRole("link", { name: "Send updated tour plan" })
    .waitFor({ timeout: 5000 });

  await page.evaluate(() => {
    history.pushState(null, "", "/inbox?mode=live");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await page.locator(".inbox-footer").waitFor({ state: "attached" });
  const inboxResponse = page.waitForResponse((response) => isInboxRead(response.request()), { timeout: 5000 });
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await (await inboxResponse).finished();
  await page.locator("#homeRoot [data-inbox-row]").first().waitFor();
  const readsAfterUnmount = inboxReads;
  assert.ok(readsAfterUnmount > 0);
  sendNotice(10, "home_update");
  await page.clock.runFor(1000);
  assert.equal(inboxReads, readsAfterUnmount);
});

for (const [event, frame] of [
  ["day notice", { type: "notice", seq: 1, topic: "day", id: "2026-11-30", version: null }],
  ["reset", { type: "reset", epoch: "reset", seq: 1 }],
] as const) {
  test(`Home live ${event} reads the new Central day and review week`, async (t) => {
    const { promise: connected, resolve: connect } = Promise.withResolvers<WebSocketRoute>();
    const page = await openBentoHome(t, {
      width: 1440,
      height: 900,
      prepare: async (page) => {
        await page.clock.setSystemTime(new Date("2026-11-30T05:55:00Z"));
        await page.routeWebSocket("**/api/engine/live", connect);
      },
    });
    const socket = await connected;
    const read = (path: string) =>
      page.waitForRequest((request) => new URL(request.url()).pathname === path, { timeout: 5000 });
    const beforeMidnight = read("/api/engine/calendar/meetings");
    socket.send(JSON.stringify({ type: "hello", epoch: "test", seq: 0 }));
    const first = await beforeMidnight;
    assert.equal(new URL(first.url()).searchParams.get("from"), "2026-11-29");
    await (await first.response())?.finished();

    await page.clock.setSystemTime(new Date("2026-11-30T06:00:00Z"));
    const afterMidnight = Promise.all([read("/api/engine/calendar/meetings"), read("/api/engine/weekly-reviews")]);
    socket.send(JSON.stringify(frame));
    const [tours, deals] = await afterMidnight;
    const range = new URL(tours.url()).searchParams;
    assert.equal(range.get("from"), "2026-11-30");
    assert.equal(range.get("to"), "2026-11-30");
    assert.equal(new URL(deals.url()).searchParams.get("week_of"), "2026-11-30");
  });
}

for (const [width, height] of [
  [1440, 900],
  [1280, 640],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`Home Bento tiles have zero inner scrollbars, clean top bar, and 4-tile KPI strip at ${width}x${height} in ${theme}`, async (t) => {
      const page = await openBentoHome(t, { width, height, theme });

      // 1. Compact utility bar: full Central date, NO duplicate "Home" heading, quiet Critical Dates pill when empty.
      const utility = page.getByRole("region", { name: "Home actions" });
      assert.equal(await utility.getByRole("heading", { name: "Home", exact: true }).count(), 0);
      await utility.getByRole("heading", { name: /Monday, Nov 30/ }).waitFor();
      await utility.getByRole("button", { name: /No critical dates in next 14d/i }).waitFor();
      await utility.getByRole("button", { name: "Cover Dell", exact: true }).waitFor();
      await utility.getByRole("link", { name: "Ask Doc: Catch me up" }).waitFor();
      await utility.getByRole("button", { name: "+ Add", exact: true }).waitFor();

      // 2. Top 4-tile KPI strip with zero clipping and zero inner scrollbars.
      const kpiStrip = page.getByRole("region", { name: "Home summary" });
      const kpiTiles = kpiStrip.locator(":scope > *");
      assert.equal(await kpiTiles.count(), 4);
      const kpiMetrics = await kpiTiles.evaluateAll((nodes) =>
        nodes.map((node) => ({
          text: node.textContent?.trim(),
          noVerticalScroll: node.scrollHeight <= node.clientHeight + 1,
          noHorizontalScroll: node.scrollWidth <= node.clientWidth + 1,
        })),
      );
      for (const tile of kpiMetrics) {
        assert.equal(tile.noVerticalScroll, true, `KPI tile clips vertically: ${tile.text}`);
        assert.equal(tile.noHorizontalScroll, true, `KPI tile clips horizontally: ${tile.text}`);
      }

      // 3. ZERO inner scrollbars on EVERY Home preview tile.
      const tileChecks = await page.locator(".home-bento-grid .home-slice").evaluateAll((tiles) =>
        tiles.map((tile) => {
          const style = getComputedStyle(tile);
          return {
            label: tile.ariaLabel,
            scrollHeight: tile.scrollHeight,
            clientHeight: tile.clientHeight,
            scrollWidth: tile.scrollWidth,
            clientWidth: tile.clientWidth,
            overflowY: style.overflowY,
          };
        }),
      );
      assert.ok(tileChecks.length >= 5, `expected at least 5 bento tiles, got ${tileChecks.length}`);
      for (const tile of tileChecks) {
        assert.ok(
          tile.scrollHeight <= tile.clientHeight + 1,
          `${tile.label} has inner vertical scroll (${tile.scrollHeight} > ${tile.clientHeight})`,
        );
        assert.ok(
          tile.scrollWidth <= tile.clientWidth + 1,
          `${tile.label} has inner horizontal overflow (${tile.scrollWidth} > ${tile.clientWidth})`,
        );
        assert.notEqual(tile.overflowY, "auto", `${tile.label} should not use overflow-y: auto`);
        assert.notEqual(tile.overflowY, "scroll", `${tile.label} should not use overflow-y: scroll`);
      }

      // 4. Empty Critical Dates tile is NOT drawn (collapsed into quiet top-bar pill).
      assert.equal(await page.getByRole("region", { name: /Critical Dates/ }).count(), 0);
      assert.equal(await page.getByRole("alert").count(), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    });
  }
}

test("Critical Dates tile renders when non-empty and collapses to top-bar pill when empty", async (t) => {
  const emptyPage = await openBentoHome(t, { width: 1440, height: 900, dates: [] });
  assert.equal(await emptyPage.getByRole("region", { name: /Critical Dates/ }).count(), 0);
  const pill = emptyPage.getByRole("button", { name: /No critical dates in next 14d/i });
  await pill.click();
  const emptyDialog = emptyPage.getByRole("dialog", { name: /Critical Dates/ });
  await emptyDialog.waitFor();
  await emptyDialog.getByText(/No critical dates in the next 14 days/i).waitFor();
  await emptyPage.keyboard.press("Escape");
  await emptyDialog.waitFor({ state: "hidden" });

  const activePage = await openBentoHome(t, {
    width: 1440,
    height: 900,
    dates: [criticalDate(1, "2026-12-03"), criticalDate(2, "2026-12-09")],
  });
  assert.equal(await activePage.getByRole("button", { name: /No critical dates in next 14d/i }).count(), 0);
  const datesTile = activePage.getByRole("region", { name: /Critical Dates/ });
  await datesTile.waitFor();
  await datesTile.getByText(/Example Deal 1/).waitFor();
  await datesTile.getByText(/Example Deal 2/).waitFor();
});

test("In motion and waiting shows all items at once in a multi-column grid with inline Wake and hides when empty", async (t) => {
  const marks: Record<string, unknown>[] = [];
  const page = await openBentoHome(t, {
    width: 1440,
    height: 900,
    onMark: (body) => marks.push(body),
  });

  const waiting = page.getByRole("region", { name: "In motion and waiting", exact: true });
  await waiting.waitFor();
  const rows = waiting.locator("[data-inbox-row]");
  assert.equal(await rows.count(), 4);

  // Verify multi-column layout on desktop (at least two cards share a top row at different x coordinates).
  const boxes = await rows.evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      return { x: Math.round(rect.x), y: Math.round(rect.y) };
    }),
  );
  const uniqueX = new Set(boxes.map((b) => b.x));
  assert.ok(uniqueX.size >= 2, `expected multi-column grid on desktop, got x positions: ${JSON.stringify(boxes)}`);

  // Inline Wake button works immediately on a snoozed item without opening a modal.
  const snoozedRow = rows.filter({ hasText: "Send parking study to landlord" });
  await snoozedRow.getByRole("button", { name: "Wake", exact: true }).click();
  await snoozedRow.waitFor({ state: "detached" });
  assert.equal(marks.at(-1)?.action, "unsnooze");
  assert.equal(await rows.count(), 3);

  // When empty, In motion and waiting is omitted cleanly.
  const emptyPage = await openBentoHome(t, { width: 1440, height: 900, waiting: [] });
  assert.equal(await emptyPage.getByRole("region", { name: "In motion and waiting", exact: true }).count(), 0);
});

test("Focus Modal opens with full scrollable list, filters, inline actions, live-refresh retention, and Escape close", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900 });

  // Action Queue preview shows capped rows; clicking footer opens full Focus Modal.
  const queueTile = page.getByRole("region", { name: "Action Queue", exact: true });
  assert.equal(await queueTile.locator("[data-inbox-row]").count(), 4);
  await queueTile.getByRole("button", { name: /Review all 6/ }).click();

  const dialog = page.getByRole("dialog", { name: "Action Queue" });
  await dialog.waitFor();
  assert.equal(await dialog.getAttribute("aria-modal"), "true");
  assert.equal(await dialog.locator("[data-inbox-row]").count(), 6);

  // Section filter chips work inside the Focus Modal.
  await dialog.getByRole("button", { name: "Replies", exact: true }).click();
  assert.equal(await dialog.locator("[data-inbox-row]").count(), 2);
  await dialog.getByRole("button", { name: "From Dell", exact: true }).click();
  assert.equal(await dialog.locator("[data-inbox-row]").count(), 1);
  await dialog.getByRole("button", { name: "All", exact: true }).click();
  assert.equal(await dialog.locator("[data-inbox-row]").count(), 6);

  // Select a reply draft, start editing, trigger 1-minute refresh -> modal, selection, and unsaved draft survive!
  await dialog.getByRole("link", { name: "Send reply to Maya Example on tour times" }).click();
  await dialog.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = dialog.getByRole("textbox", { name: "Message", exact: true });
  await editor.fill("Unsaved edit survives refresh");
  await page.clock.fastForward(61_000);
  await dialog.waitFor();
  assert.equal(await editor.inputValue(), "Unsaved edit survives refresh");

  // Escape closes Focus Modal.
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });

  // Your Moves Focus Modal has Late / Today / No date filters + folded >14d toggle.
  const movesTile = page.getByRole("region", { name: "Your Moves", exact: true });
  await movesTile.getByRole("button", { name: /View all 7/ }).click();
  const movesDialog = page.getByRole("dialog", { name: "Your Moves" });
  await movesDialog.waitFor();
  await movesDialog.getByRole("button", { name: "Late", exact: true }).click();
  assert.equal(await movesDialog.locator("[data-inbox-row]").count(), 2);
  await movesDialog.getByRole("button", { name: "Today", exact: true }).click();
  assert.equal(await movesDialog.locator("[data-inbox-row]").count(), 2);
  await movesDialog.getByRole("button", { name: "No date", exact: true }).click();
  assert.equal(await movesDialog.locator("[data-inbox-row]").count(), 2);
  await movesDialog.getByRole("button", { name: "All", exact: true }).click();
  await movesDialog.getByRole("button", { name: /1 more than two weeks late/ }).click();
  await movesDialog.getByText("Follow up on older signage question").waitFor();
  await page.keyboard.press("Escape");
  await movesDialog.waitFor({ state: "hidden" });

  // Clicking a tile header title opens its Focus Modal, and clicking the backdrop closes it.
  await movesTile.getByRole("heading", { level: 2 }).getByRole("button").click();
  await movesDialog.waitFor();
  await page.mouse.click(5, 5);
  await movesDialog.waitFor({ state: "hidden" });
});

for (const theme of ["light", "dark"] as const) {
  test(`Mobile 390x844 in ${theme} stacks cleanly with 16px touch text, 44px targets, and zero horizontal overflow`, async (t) => {
    const page = await openBentoHome(t, { width: 390, height: 844, theme });
    assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    // Waiting cards stack into a single column on mobile.
    const waiting = page.getByRole("region", { name: "In motion and waiting", exact: true });
    const xs = await waiting
      .locator("[data-inbox-row]")
      .evaluateAll((nodes) => [...new Set(nodes.map((node) => Math.round(node.getBoundingClientRect().x)))]);
    assert.equal(xs.length, 1, `expected single column on mobile, got x positions: ${JSON.stringify(xs)}`);

    // Touch controls meet 16px font and 44px touch targets.
    const utility = page.getByRole("region", { name: "Home actions" });
    for (const control of [
      utility.getByRole("button", { name: "Cover Dell", exact: true }),
      utility.getByRole("button", { name: "+ Add", exact: true }),
    ]) {
      assert.equal(await control.evaluate((node) => getComputedStyle(node).fontSize), "16px");
      const box = await control.boundingBox();
      assert.ok(box && box.width >= 44 && box.height >= 44);
    }

    // Mobile Focus Modal for Deals Needing Attention shows the list first, then detail with Back.
    const attention = page.getByRole("region", { name: "Deals Needing Attention", exact: true });
    await attention.getByRole("button", { name: "Open all ↗", exact: true }).click();
    const attentionDialog = page.getByRole("dialog", { name: "Deals Needing Attention" });
    await attentionDialog.waitFor();
    const dealButton = attentionDialog.getByRole("button", { name: /Example Deal 1/ });
    assert.equal(await dealButton.isVisible(), true);
    await dealButton.click();
    const back = attentionDialog.getByRole("button", { name: "Back", exact: true });
    await back.waitFor();
    await back.click();
    assert.equal(await dealButton.isVisible(), true);
    await page.keyboard.press("Escape");
    await attentionDialog.waitFor({ state: "hidden" });
  });
}

test("Your Moves Focus Modal matches Home Bento checkbox and row styling without double checkboxes", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900 });
  const movesTile = page.getByRole("region", { name: "Your Moves", exact: true });
  const tileStyle = await movesTile
    .locator("[data-inbox-row]")
    .first()
    .evaluate((row) => {
      const label = row.querySelector<HTMLElement>(".home-done");
      const input = label?.querySelector<HTMLInputElement>("input");
      const heading = row.querySelector<HTMLElement>(".inbox-copy h3");
      if (!label || !input || !heading) return null;
      const inputStyle = getComputedStyle(input);
      const beforeStyle = getComputedStyle(label, "::before");
      const headingStyle = getComputedStyle(heading);
      return {
        inputOpacity: inputStyle.opacity,
        inputPosition: inputStyle.position,
        beforeBorderRadius: beforeStyle.borderRadius,
        headingFontSize: headingStyle.fontSize,
      };
    });
  assert.ok(tileStyle, "expected Home Your Moves preview row");

  await movesTile.getByRole("button", { name: /View all 7/ }).click();
  const dialog = page.getByRole("dialog", { name: "Your Moves" });
  await dialog.waitFor();

  const modalRow = dialog.locator("[data-inbox-row]").first();
  const modalStyle = await modalRow.evaluate((row) => {
    const label = row.querySelector<HTMLElement>(".home-done");
    const input = label?.querySelector<HTMLInputElement>("input");
    const heading = row.querySelector<HTMLElement>(".inbox-copy h3");
    if (!label || !input || !heading) return null;
    const inputStyle = getComputedStyle(input);
    const beforeStyle = getComputedStyle(label, "::before");
    const headingStyle = getComputedStyle(heading);
    return {
      inputOpacity: inputStyle.opacity,
      inputPosition: inputStyle.position,
      beforeBorderRadius: beforeStyle.borderRadius,
      headingFontSize: headingStyle.fontSize,
    };
  });
  assert.deepEqual(modalStyle, tileStyle, "Focus Modal rows must match preview tile checkbox and heading styles");

  const checkbox = modalRow.getByRole("checkbox", { name: "Mark done" });
  await checkbox.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  const focusRing = await modalRow.locator(".home-done").evaluate((el) => getComputedStyle(el).outlineStyle);
  assert.notEqual(focusRing, "none", "focused checkbox inside Focus Modal must show focus-visible ring");
});

test("Failed-save alerts and Retry/Dismiss stay visible and clickable inside an open Focus Modal", async (t) => {
  let failNext = true;
  let attempts = 0;
  const page = await openBentoHome(t, {
    width: 1440,
    height: 900,
    failMark: () => {
      attempts++;
      return failNext ? 500 : null;
    },
  });

  const queueTile = page.getByRole("region", { name: "Action Queue", exact: true });
  await queueTile.getByRole("button", { name: /Review all 6/ }).click();
  const dialog = page.getByRole("dialog", { name: "Action Queue" });
  await dialog.waitFor();

  await dialog.locator(".home-focus-detail").getByRole("button", { name: "Snooze", exact: true }).click();
  const snoozeDialog = page.getByRole("dialog", { name: "Snooze cards" });
  await snoozeDialog.waitFor();
  await snoozeDialog.getByRole("button", { name: /^Tomorrow/ }).click();

  const alert = dialog.locator(".inbox-notice");
  await dialog.getByRole("alert").waitFor();
  const retry = alert.getByRole("button", { name: "Retry same request", exact: true });
  const dismiss = alert.getByRole("button", { name: "Dismiss and refresh", exact: true });
  await retry.waitFor();
  await dismiss.waitFor();

  const hitCheck = await retry.evaluate((button) => {
    const rect = button.getBoundingClientRect();
    const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return {
      insideNotice: Boolean(top?.closest(".inbox-notice")),
      topClass: top?.className ?? "",
      dismissDisabled:
        button.parentElement?.querySelector<HTMLButtonElement>("button:nth-of-type(2)")?.disabled ?? true,
    };
  });
  assert.equal(hitCheck.insideNotice, true, `Retry button covered by ${hitCheck.topClass}`);
  assert.equal(hitCheck.dismissDisabled, false, "Dismiss and refresh must be enabled inside Focus Modal");

  failNext = false;
  await retry.click();
  await retry.waitFor({ state: "detached" });
  assert.equal(await dialog.getByRole("alert").count(), 0);
  assert.equal(attempts, 2);

  failNext = true;
  await dialog.locator(".home-focus-detail").getByRole("button", { name: "Snooze", exact: true }).click();
  await snoozeDialog.waitFor();
  await snoozeDialog.getByRole("button", { name: /^Tomorrow/ }).click();
  await dialog.getByRole("alert").waitFor();
  await dismiss.click();
  await retry.waitFor({ state: "detached" });
  await alert.getByText(/Request dismissed/i).waitFor();
});

test("Clicking a Home preview item after filtering or unfolding keeps it visible in Focus Modal with Next", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900 });

  const queueTile = page.getByRole("region", { name: "Action Queue", exact: true });
  await queueTile.getByRole("button", { name: /Review all 6/ }).click();
  const queueDialog = page.getByRole("dialog", { name: "Action Queue" });
  await queueDialog.waitFor();
  await queueDialog.getByRole("button", { name: "Replies", exact: true }).click();
  assert.equal(await queueDialog.locator("[data-inbox-row]").count(), 2);
  await page.keyboard.press("Escape");
  await queueDialog.waitFor({ state: "hidden" });

  await queueTile.getByRole("link", { name: "Confirm deal for Sam Example's intro email" }).click();
  await queueDialog.waitFor();
  const clickedRow = queueDialog.locator("[data-inbox-row]", {
    hasText: "Confirm deal for Sam Example's intro email",
  });
  await clickedRow.waitFor();
  assert.equal(await clickedRow.getAttribute("data-selected"), "true");
  const detail = queueDialog.getByRole("region", { name: "Details for Confirm deal for Sam Example's intro email" });
  await detail.waitFor();
  await detail.getByText(/^\d+ of 6$/).waitFor();
  await detail.getByRole("button", { name: "Next", exact: true }).click();
  await queueDialog.getByRole("region", { name: "Details for Step may be done: Send parking study" }).waitFor();
  await page.keyboard.press("Escape");
  await queueDialog.waitFor({ state: "hidden" });

  const movesTile = page.getByRole("region", { name: "Your Moves", exact: true });
  await movesTile.getByRole("button", { name: /View all 7/ }).click();
  const movesDialog = page.getByRole("dialog", { name: "Your Moves" });
  await movesDialog.waitFor();
  await movesDialog.getByRole("button", { name: "Today", exact: true }).click();
  assert.equal(await movesDialog.locator("[data-inbox-row]").count(), 2);
  await page.keyboard.press("Escape");
  await movesDialog.waitFor({ state: "hidden" });

  await movesTile.getByRole("link", { name: "Review architect test-fit for Suite 300" }).click();
  await movesDialog.waitFor();
  const overdueRow = movesDialog.locator("[data-inbox-row]", {
    hasText: "Review architect test-fit for Suite 300",
  });
  await overdueRow.waitFor();
  assert.equal(await overdueRow.getAttribute("data-selected"), "true");
  await page.keyboard.press("Escape");
  await movesDialog.waitFor({ state: "hidden" });

  await movesTile.getByRole("button", { name: /1 more than two weeks late/ }).click();
  await movesTile.getByRole("link", { name: "Follow up on older signage question" }).click();
  await movesDialog.waitFor();
  const foldedRow = movesDialog.locator("[data-inbox-row]", {
    hasText: "Follow up on older signage question",
  });
  await foldedRow.waitFor();
  assert.equal(await foldedRow.getAttribute("data-selected"), "true");
  const foldedDetail = movesDialog.getByRole("region", { name: "Details for Follow up on older signage question" });
  await foldedDetail.waitFor();
  await foldedDetail.getByText(/^\d+ of 7$/).waitFor();
  await foldedDetail.getByRole("button", { name: "Next", exact: true }).waitFor();
});

test("Focus Modal traps Tab and Shift+Tab inside the dialog and restores focus on close", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900 });
  const trigger = page.getByRole("region", { name: "Deals Needing Attention", exact: true }).getByRole("button", {
    name: "Open all ↗",
    exact: true,
  });
  await trigger.click();

  const dialog = page.getByRole("dialog", { name: "Deals Needing Attention" });
  await dialog.waitFor();

  const closeButton = dialog.getByRole("button", { name: "Close focus window", exact: true });
  await closeButton.focus();
  await page.keyboard.press("Shift+Tab");
  const afterShiftTab = await page.evaluate(() => {
    const active = document.activeElement;
    const modal = document.querySelector(".home-focus-modal");
    return {
      insideModal: Boolean(active && modal?.contains(active)),
      tag: active?.tagName,
      text: active?.textContent?.trim(),
    };
  });
  assert.equal(afterShiftTab.insideModal, true, `Shift+Tab escaped modal to ${JSON.stringify(afterShiftTab)}`);

  await page.keyboard.press("Tab");
  const afterWrapTab = await page.evaluate(() => {
    const active = document.activeElement;
    const modal = document.querySelector(".home-focus-modal");
    return {
      insideModal: Boolean(active && modal?.contains(active)),
      ariaLabel: active?.getAttribute("aria-label"),
    };
  });
  assert.equal(afterWrapTab.insideModal, true, "Tab from last modal control must wrap inside modal");
  assert.equal(afterWrapTab.ariaLabel, "Close focus window");

  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await trigger.evaluate((node) => node === document.activeElement), true);
});

test("Deals Needing Attention labels non-quiet reasons accurately and matches Missing next step counts with modal filter", async (t) => {
  const page = await openBentoHome(t, {
    width: 1440,
    height: 900,
    deals: [
      makeDeal(1, "Research", {
        attention: { reason: "A suggestion has waited 2 days." },
        next_step_required: true,
        open_actions: [],
      }),
      makeDeal(2, "Legal", {
        attention: { reason: "A next step is late." },
        next_step_required: false,
      }),
    ],
  });

  const kpi = page.getByRole("region", { name: "Home summary" }).getByRole("button", { name: /Active Deals/ });
  const kpiText = (await kpi.textContent()) ?? "";
  assert.equal(/quiet/i.test(kpiText), false, `Active Deals KPI should not mislabel as quiet: ${kpiText}`);

  const attentionTile = page.getByRole("region", { name: "Deals Needing Attention", exact: true });
  const footText = (await attentionTile.locator(".home-tile-foot").textContent()) ?? "";
  assert.match(footText, /1 missing next step/);
  assert.equal(/quiet/i.test(footText), false, `Footer should not mislabel as quiet: ${footText}`);

  const badges = await attentionTile.locator(".home-deal-badge").allTextContents();
  assert.deepEqual(badges, ["Missing step", "Needs attention"]);

  await attentionTile.getByRole("button", { name: "Open all ↗", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Deals Needing Attention" });
  await dialog.waitFor();

  await dialog.getByRole("button", { name: "Missing next step", exact: true }).click();
  assert.deepEqual(await dialog.locator(".home-modal-attention-list .home-deal-name").allTextContents(), [
    "Example Deal 1",
  ]);

  await dialog.getByRole("button", { name: "Needs attention", exact: true }).click();
  assert.deepEqual(await dialog.locator(".home-modal-attention-list .home-deal-name").allTextContents(), [
    "Example Deal 2",
  ]);
  const kicker = (await dialog.locator(".home-detail-kicker").textContent()) ?? "";
  assert.equal(kicker, "Needs attention");
});

test("Stacked 900px Focus Modal hides list while detail is open instead of rendering Back beside a split list", async (t) => {
  const page = await openBentoHome(t, { width: 900, height: 700 });
  const attention = page.getByRole("region", { name: "Deals Needing Attention", exact: true });
  await attention.getByRole("button", { name: "Open all ↗", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Deals Needing Attention" });
  await dialog.waitFor();

  const dealButton = dialog.getByRole("button", { name: /Example Deal 1/ });
  assert.equal(await dealButton.isVisible(), true);
  await dealButton.click();

  const back = dialog.getByRole("button", { name: "Back", exact: true });
  await back.waitFor();
  assert.equal(await dialog.locator(".home-focus-list").isVisible(), false);
  await back.click();
  assert.equal(await dialog.locator(".home-focus-list").isVisible(), true);
});

test("Schedule Focus Modal retains answered ended meetings after Outlook drops them, matching Schedule tile", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900 });
  let reads = 0;
  await page.route("**/api/engine/home/today", (route) => {
    reads++;
    const items =
      reads === 1
        ? [
            {
              key: "a1b2c3d4e5f60708",
              title: "Answered Morning Sync",
              start: "2026-11-30T15:00:00Z",
              end: "2026-11-30T15:30:00Z",
            },
            {
              key: "1122334455667788",
              title: "Afternoon Site Walk",
              start: "2026-11-30T18:00:00Z",
              end: "2026-11-30T18:30:00Z",
            },
          ]
        : [
            {
              key: "1122334455667788",
              title: "Afternoon Site Walk",
              start: "2026-11-30T18:00:00Z",
              end: "2026-11-30T18:30:00Z",
            },
          ];
    const follow_up_reviews =
      reads === 1
        ? [
            {
              key: "a1b2c3d4e5f60708",
              state: "needs_review",
              title: "Answered Morning Sync",
              start: "2026-11-30T15:00:00Z",
              end: "2026-11-30T15:30:00Z",
              prompt: "Did it happen?",
            },
          ]
        : [];
    return route.fulfill({
      json: {
        ok: true,
        schema_version: "home-today.v1",
        today,
        viewer: "joe",
        meetings: { state: "ready", observed_at: "2026-11-30T16:50:00Z", items, follow_up_reviews },
      },
    });
  });

  await page.clock.fastForward(61_000);
  const scheduleTile = page.getByRole("region", { name: "Today's Schedule", exact: true });
  await scheduleTile.locator(".home-today-title", { hasText: "Answered Morning Sync" }).waitFor();
  await page.clock.fastForward(61_000);
  await scheduleTile.locator(".home-today-title", { hasText: "Afternoon Site Walk" }).waitFor();
  await scheduleTile.locator(".home-today-title", { hasText: "Answered Morning Sync" }).waitFor();

  await scheduleTile.getByRole("button", { name: "Full day ↗", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Today's Schedule" });
  await dialog.waitFor();
  await dialog.getByRole("button", { name: /Answered Morning Sync/ }).waitFor();
  await dialog.getByRole("button", { name: /Afternoon Site Walk/ }).waitFor();
});

test("Focus Modal traps Tab cleanly on read-only waiting cards with fieldset disabled controls", async (t) => {
  const snoozedSuggestion = {
    ...docSuggestionCard(35, "Send revised counter terms for Example Dental"),
    section: "snoozed",
    disposition: "snoozed",
    snoozed_until: "2026-12-02T14:00:00Z",
    returns_at: "2026-12-02T14:00:00Z",
    waiting_reason: "Snoozed",
    primary_action: null,
    tile: "waiting",
  };
  const page = await openBentoHome(t, { width: 1440, height: 900, waiting: [snoozedSuggestion] });

  const waiting = page.getByRole("region", { name: "In motion and waiting", exact: true });
  await waiting.getByRole("button", { name: "Open all ↗", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "In motion and waiting" });
  await dialog.waitFor();

  const detail = dialog.locator(".home-focus-detail");
  await detail.locator("fieldset:disabled textarea").first().waitFor();
  await detail.locator("fieldset:disabled input").first().waitFor();
  const wakeButton = detail.getByRole("button", { name: "Wake", exact: true });
  await wakeButton.waitFor();

  const closeButton = dialog.getByRole("button", { name: "Close focus window", exact: true });
  await closeButton.focus();
  await page.keyboard.press("Shift+Tab");
  const afterShiftTab = await page.evaluate(() => {
    const active = document.activeElement;
    const modal = document.querySelector(".home-focus-modal");
    return {
      insideModal: Boolean(active && modal?.contains(active)),
      ariaLabel: active?.getAttribute("aria-label"),
      text: active?.textContent?.trim(),
      disabled: active instanceof HTMLElement ? active.matches(":disabled") : false,
    };
  });
  assert.equal(afterShiftTab.insideModal, true);
  assert.equal(afterShiftTab.disabled, false);
  assert.notEqual(
    afterShiftTab.ariaLabel,
    "Close focus window",
    "Shift+Tab from Close must land on the last enabled control rather than stalling on fieldset-disabled fields",
  );
  assert.equal(afterShiftTab.text, "Wake");

  await wakeButton.focus();
  await page.keyboard.press("Tab");
  const afterTab = await page.evaluate(() => {
    const active = document.activeElement;
    const modal = document.querySelector(".home-focus-modal");
    return {
      insideModal: Boolean(active && modal?.contains(active)),
      ariaLabel: active?.getAttribute("aria-label"),
      tag: active?.tagName,
    };
  });
  assert.equal(afterTab.insideModal, true, `Tab from Wake escaped modal to ${JSON.stringify(afterTab)}`);
  assert.equal(afterTab.ariaLabel, "Close focus window");
});

test("Focus Modal yields Tab to a nested modal dialog even when non-modal #homeDealRecord is open", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900 });

  const queueTile = page.getByRole("region", { name: "Action Queue", exact: true });
  await queueTile.getByRole("button", { name: /Review all 6/ }).click();
  const dialog = page.getByRole("dialog", { name: "Action Queue" });
  await dialog.waitFor();

  const detail = dialog.locator(".home-focus-detail");
  await detail.getByRole("button", { name: "Open item", exact: true }).click();
  await page.locator("dialog#homeDealRecord[open]").waitFor();

  await detail.getByRole("button", { name: "Snooze", exact: true }).click();
  const snoozeDialog = page.getByRole("dialog", { name: "Snooze cards" });
  await snoozeDialog.waitFor();

  const dialogs = await page.evaluate(() =>
    Array.from(document.querySelectorAll("dialog[open]")).map((el) => ({
      id: el.id,
      modal: el.matches(":modal"),
    })),
  );
  assert.equal(dialogs.length, 2);
  assert.deepEqual(dialogs[0], { id: "homeDealRecord", modal: false });
  assert.equal(dialogs[1]?.modal, true);

  const beforeTab = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
  assert.match(beforeTab, /^Tomorrow/);
  await page.keyboard.press("Tab");
  const afterTab = await page.evaluate(() => {
    const active = document.activeElement;
    const snooze = document.querySelector("dialog.inbox-snooze[open]");
    return {
      insideSnooze: Boolean(active && snooze?.contains(active)),
      text: active?.textContent?.trim() ?? "",
    };
  });
  assert.equal(afterTab.insideSnooze, true, "Tab must stay inside the nested Snooze modal dialog");
  assert.notEqual(afterTab.text, beforeTab, "Tab must advance inside Snooze instead of freezing on the first button");
});

test("Your Moves Focus Modal closes the open detail pane when filtering or folding hides it", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900 });

  const movesTile = page.getByRole("region", { name: "Your Moves", exact: true });
  await movesTile.getByRole("button", { name: /View all 7/ }).click();
  const movesDialog = page.getByRole("dialog", { name: "Your Moves" });
  await movesDialog.waitFor();

  await movesDialog.getByRole("link", { name: "Review architect test-fit for Suite 300" }).click();
  const overdueDetail = movesDialog.getByRole("region", {
    name: "Details for Review architect test-fit for Suite 300",
  });
  await overdueDetail.waitFor();

  await movesDialog.getByRole("button", { name: "Late", exact: true }).click();
  await overdueDetail.waitFor();

  await movesDialog.getByRole("button", { name: "Today", exact: true }).click();
  assert.equal(await overdueDetail.count(), 0, "Switching MovesFilters must close a hidden open detail pane");

  await movesDialog.getByRole("button", { name: "All", exact: true }).click();
  await movesDialog.getByRole("button", { name: /1 more than two weeks late/ }).click();
  await movesDialog.getByRole("link", { name: "Follow up on older signage question" }).click();
  const foldedDetail = movesDialog.getByRole("region", {
    name: "Details for Follow up on older signage question",
  });
  await foldedDetail.waitFor();

  await movesDialog.getByRole("button", { name: "Hide >2w late", exact: true }).click();
  assert.equal(await foldedDetail.count(), 0, "Clicking Hide >2w late must close a hidden folded detail pane");
});
