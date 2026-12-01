import assert from "node:assert/strict";
import { join } from "node:path";
import test, { after, before, type TestContext } from "node:test";
import type { Page } from "playwright";
import { buildArtifact } from "../scripts/artifact.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium } from "./browser-harness.mjs";
import { ownedFixtureServer } from "./fixture-probe.ts";

let server: Awaited<ReturnType<typeof ownedFixtureServer>>;
let browser: Awaited<ReturnType<typeof chromium.launch>>;

before(async () => {
  const outDir = temporaryDirectory("home-mail-followups-");
  await buildArtifact({ root: process.cwd(), outDir });
  server = await ownedFixtureServer({ root: join(outDir, "site") });
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await server?.close();
});

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const today = "2026-12-01";
const draftId = id(3100);
const dealId = id(99);
const firstEmailId = id(319);
const secondEmailId = id(320);
const att1Id = id(324);
const att2Id = id(323);

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? { ...value } : {};
}

type DraftFixture = {
  draft_id: string;
  status: "pending" | "approved" | "sent" | "failed";
  version: number;
  subject: string;
  body: string;
  to: string;
  cc: string;
  attachments: { document_id: string; name: string; content_type: string }[];
  send_outcome?: Record<string, unknown> | null;
  release?: Record<string, unknown> | null;
};

async function openHomePage(
  t: TestContext,
  options: {
    viewport?: { width: number; height: number };
    theme?: "light" | "dark";
    unreadCount?: number;
    draft?: DraftFixture;
    onSchedulePreview?: (url: URL) => { status: number; json: Record<string, unknown> };
    onSubmit?: (args: Record<string, unknown>) => Record<string, unknown>;
    onSendNow?: (body: Record<string, unknown>) => { status: number; json: Record<string, unknown> };
    onCancel?: (body: Record<string, unknown>) => { status: number; json: Record<string, unknown> };
  } = {},
) {
  const viewport = options.viewport ?? { width: 1440, height: 900 };
  const theme = options.theme ?? "light";
  const page = await browser.newPage({ viewport, timezoneId: "America/Chicago" });
  t.after(() => page.close());
  page.setDefaultTimeout(10_000);
  await page.addInitScript((selectedTheme) => {
    localStorage.setItem(
      "doctorcre.visual-preferences",
      JSON.stringify({ theme: selectedTheme, walkthroughSeen: { joe: true } }),
    );
  }, theme);

  let updatesCountCalls = 0;
  const draft: DraftFixture = options.draft ?? {
    draft_id: draftId,
    status: "pending",
    version: 1,
    subject: "Re: LOI Terms Update",
    body: "Thanks for sending this over.",
    to: "doctor@example.com",
    cc: "blair@example.com",
    attachments: [
      { document_id: att1Id, name: "example-324.pdf", content_type: "application/pdf" },
      { document_id: att2Id, name: "example-323.pdf", content_type: "application/pdf" },
    ],
    release: null,
  };

  const makeCard = () => ({
    item_id: `reply_draft:${draft.draft_id}`,
    card_id: `reply_draft:${draft.draft_id}`,
    source_type: "email_proposal",
    source_id: draft.draft_id,
    source_version: String(draft.version),
    base_version: `${draft.version}:0:${draft.status === "approved" ? "working" : "inbox"}`,
    source_state: draft.status === "approved" ? "working" : "needs_attention",
    title: draft.status === "approved" ? "Reply scheduled to Sam" : "Reply to Sam about LOI Terms Update",
    why: "LOI Terms Update",
    primary_action: "Open",
    activity_at: "2026-12-01T15:00:00.000Z",
    completed_at: null,
    due_on: null,
    hold_until: null,
    snoozed_until: null,
    disposition: "inbox",
    section: draft.status === "approved" ? "working" : "inbox",
    unseen: false,
    context_label: "Example Dental",
    open_url: `/deals?deal=${dealId}`,
    deal_id: null,
    kind_label: "Reply draft",
    action_id: null,
    action_version: null,
    merged_source_ids: [draft.draft_id],
    waiting_version: 0,
    waiting_on: null,
    source_activity: { kind: "email", id: secondEmailId },
    reply_draft_id: draft.draft_id,
    reply_draft_status: draft.status,
    send_outcome: draft.send_outcome ?? null,
    undo_completion: false,
    returns_at: null,
    waiting_reason: draft.status === "approved" ? "Scheduled to send" : null,
    days_late: null,
    late_label: null,
    tile: draft.status === "approved" ? "waiting" : "inbox",
  });

  const thread = [
    {
      activity_id: firstEmailId,
      sender_name: "First Broker",
      happened_at: "2026-11-27T14:00:00.000Z",
      body: "First email body: Base rent is $38/SF.",
      folded: null,
      send_outcome: null,
    },
    {
      activity_id: secondEmailId,
      sender_name: "Sam Example",
      happened_at: "2026-11-28T16:00:00.000Z",
      body: "Second email body: Landlord offers $45/SF TI allowance 🏢.\nParking is free.",
      folded: null,
      send_outcome: null,
    },
  ];

  const appOrigin = "https://app.doctorcre.com";

  await page.route(`${appOrigin}/**`, async (route) => {
    const reqUrl = new URL(route.request().url());
    const pathname = reqUrl.pathname === "/doc-chats" ? "/doc-chats.html" : reqUrl.pathname;
    const response = await route.fetch({ url: `${server.origin}${pathname}${reqUrl.search}`, maxRedirects: 0 });
    if (reqUrl.pathname === "/" || reqUrl.pathname === "/doc-chats") {
      const html = (await response.text()).replace(
        "<html ",
        '<html data-home-today-from-engine data-updates-from-engine data-deals-from-engine data-deals-saves-from-engine data-partner-sign-in="engine" ',
      );
      await route.fulfill({ response, body: html });
      return;
    }
    await route.fulfill({ response });
  });

  await page.route("**/auth/session", (route) =>
    route.fulfill({
      headers: { "x-doctorcre-partner-sign-in": "engine" },
      json: { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" },
    }),
  );
  await page.route("**/api/engine/updates/count", (route) => {
    updatesCountCalls += 1;
    return route.fulfill({ json: { unread_count: options.unreadCount ?? 7 } });
  });
  await page.route("**/api/engine/doc/link/status", (route) => route.fulfill({ json: { status: "ready" } }));
  await page.route("**/api/engine/home/inbox*", (route) => {
    const card = makeCard();
    const waiting = card.tile === "waiting" ? [card] : [];
    const inbox = card.tile === "inbox" ? [card] : [];
    return route.fulfill({
      json: {
        ok: true,
        schema_version: "home-inbox.v6",
        engine_marks: true,
        home_mark_drop: true,
        home_proposal_drop: true,
        reminders: { count: 0, items: [] },
        inbox: { count: inbox.length, items: inbox },
        waiting: { count: waiting.length, items: waiting },
      },
    });
  });
  await page.route("**/api/engine/home/held-steps", (route) => route.fulfill({ json: { automatic_resolutions: [] } }));
  await page.route("**/api/engine/home/today", (route) =>
    route.fulfill({
      json: {
        ok: true,
        schema_version: "home-today.v1",
        viewer: "joe",
        today,
        meetings: { state: "empty", items: [] },
      },
    }),
  );
  await page.route("**/api/engine/calendar/critical-dates", (route) =>
    route.fulfill({ json: { schema_version: "calendar-critical-dates.v1", critical_dates: [] } }),
  );
  await page.route("**/api/engine/leads/counts", (route) =>
    route.fulfill({ json: { schema_version: "lead-counts.v1", new_from_email: 0, follow_ups_late: 0 } }),
  );
  await page.route("**/api/engine/weekly-reviews*", (route) =>
    route.fulfill({ json: { open_deals: { count: 0 }, items: [] } }),
  );
  await page.route("**/api/engine/reply-drafts/*/schedule-preview*", (route) => {
    const url = new URL(route.request().url());
    const result = options.onSchedulePreview?.(url) ?? {
      status: 200,
      json: { scheduled_for: "2099-07-06T13:00:00.000Z", time_zone: "America/Chicago" },
    };
    return route.fulfill({ status: result.status, json: result.json });
  });
  await page.route("**/api/engine/reply-drafts/*/send-now", (route) => {
    const body = asRecord(route.request().postDataJSON());
    const result = options.onSendNow?.(body) ?? {
      status: 200,
      json: { draft_id: draft.draft_id, version: draft.version, attempt_id: null, state: "ready" },
    };
    return route.fulfill({ status: result.status, json: result.json });
  });
  await page.route("**/api/engine/reply-drafts/*/cancel", (route) => {
    const body = asRecord(route.request().postDataJSON());
    const result = options.onCancel?.(body) ?? {
      status: 200,
      json: {
        draft_id: draft.draft_id,
        version: draft.version + 1,
        attempt_id: null,
        state: "cancelled",
        status: "pending",
      },
    };
    return route.fulfill({ status: result.status, json: result.json });
  });
  await page.route("**/mcp", async (route) => {
    const call = route.request().postDataJSON();
    const { name, arguments: args } = call.params;
    let result: unknown = { ok: true, items: [], deals: [], leads: [], proposals: [] };
    if (name === "read-home-inbox-v5") {
      const card = makeCard();
      result = {
        ok: true,
        schema_version: "home-inbox.v5",
        truncated: false,
        limit: 1000,
        working_collapsed: true,
        engine_marks: true,
        items: [card],
      };
    } else if (name === "read-engine-home-draft") {
      result = {
        ...draft,
        source_activity: { id: secondEmailId, kind: "email", subject: "LOI Terms Update" },
        thread,
      };
    } else if (name === "submit-engine-home-draft") {
      result = options.onSubmit?.(args) ?? {
        draft_id: draft.draft_id,
        version: draft.version + 1,
        status: "approved",
        scheduled_for: args.scheduled_for,
      };
    } else if (name === "deal-room-board") {
      result = { actor: "joe", deals: [] };
    }
    await route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
    });
  });

  await page.goto(`${appOrigin}/`);
  await page.locator("#homeRoot[data-home-ready]").waitFor();
  return { page, draft, getUpdatesCountCalls: () => updatesCountCalls };
}

async function selectSubstringInLocator(page: Page, selector: string, substring: string) {
  await page.evaluate(
    ({ selector, substring }) => {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`Missing element ${selector}`);
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node: Text | null = null;
      let start = -1;
      while (walker.nextNode()) {
        const current = walker.currentNode;
        if (!(current instanceof Text)) continue;
        const idx = (current.nodeValue ?? "").indexOf(substring);
        if (idx !== -1) {
          node = current;
          start = idx;
          break;
        }
      }
      if (!node || start === -1) throw new Error(`Substring not found: ${substring}`);
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + substring.length);
      const sel = window.getSelection();
      if (!sel) throw new Error("No selection");
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    },
    { selector, substring },
  );
}

for (const theme of ["light", "dark"] as const) {
  test(`#1856 Home sidebar shows live Updates unread badge once with zero duplicate fetches (${theme})`, async (t) => {
    const { page, getUpdatesCountCalls } = await openHomePage(t, { theme, unreadCount: 7 });
    const more = page.getByRole("navigation", { name: "Primary navigation" }).getByRole("button", { name: "More" });
    await more.waitFor();
    if ((await more.getAttribute("aria-expanded")) !== "true") await more.click();
    const badge = page.locator("#navUnreadBadge");
    await badge.waitFor({ state: "visible" });
    assert.equal((await badge.textContent())?.trim(), "7");
    assert.equal(getUpdatesCountCalls(), 1);
  });
}

test("#1730 selecting text in the second same-subject email quotes into reply and hands off exact span to Doc", async (t) => {
  const { page } = await openHomePage(t);
  await page.getByRole("link", { name: "Reply to Sam about LOI Terms Update" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Second email body: Landlord offers $45/SF TI allowance 🏢.").waitFor();

  const quote = "Landlord offers $45/SF TI allowance 🏢.";
  await selectSubstringInLocator(page, `[data-email-quote-source="${secondEmailId}"]`, quote);

  const quoteInReply = dialog.getByRole("button", { name: "Quote in reply", exact: true });
  const askDoc = dialog.getByRole("link", { name: "Ask Doc about quote", exact: true });
  await quoteInReply.waitFor();
  await askDoc.waitFor();

  // Verify Quote in reply inserts exact text with source metadata while keeping existing draft body.
  await quoteInReply.click();
  const bodyField = dialog.getByRole("textbox", { name: "Message", exact: true });
  await bodyField.waitFor();
  const bodyValue = await bodyField.inputValue();
  assert.ok(bodyValue.includes("Thanks for sending this over."));
  assert.ok(bodyValue.includes(`> ${quote}`));
  await dialog.getByRole("button", { name: /Jump to quoted email/i }).waitFor();

  // Re-select in message #2 and hand off to Doc.
  await selectSubstringInLocator(page, `[data-email-quote-source="${secondEmailId}"]`, quote);
  await askDoc.waitFor();
  const docHref = await askDoc.getAttribute("href");
  assert.ok(docHref);
  const parsedDocUrl = new URL(docHref, server.origin);
  assert.equal(parsedDocUrl.pathname, "/doc-chats");
  assert.equal(parsedDocUrl.searchParams.get("email"), secondEmailId);
  assert.equal(parsedDocUrl.searchParams.get("deal"), dealId);
  assert.equal(parsedDocUrl.searchParams.has("quote"), false);

  // Set up Doc API mocks and navigate via the Ask Doc link.
  const postedAsks: Record<string, unknown>[] = [];
  const convId = id(901);
  const turnId = id(902);
  let turnContextResponse: Record<string, unknown> = {
    kind: "email",
    id: secondEmailId,
    quote,
    deal_id: dealId,
    source: {
      ref: { kind: "email", id: secondEmailId },
      label: "LOI Terms Update",
      href: `/deals?deal=${dealId}&email=${secondEmailId}`,
      sender: "Sam Example",
      happened_at: "2026-11-28T16:00:00.000Z",
    },
  };

  await page.route("**/api/engine/doc/link/status", (route) => route.fulfill({ json: { status: "ready" } }));
  await page.route("**/api/engine/doc/model-choice", (route) =>
    route.fulfill({
      json: { choice: { first: { provider: "claude", model: "sonnet", effort: "medium" }, second: null } },
    }),
  );
  await page.route("**/api/engine/doc/conversations**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith(`/${convId}`)) {
      return route.fulfill({
        json: {
          conversation: { id: convId, title: "LOI Terms Update", created_at: "2026-12-01T16:00:00.000Z" },
          turns: [
            {
              id: turnId,
              position: 1,
              created_at: "2026-12-01T16:00:00.000Z",
              question: "Should we counter on TI?",
              idempotency_key: id(903),
              context: turnContextResponse,
              draft_review: null,
              state: "answered",
              answer: { kind: "answer", text: "Yes, counter at $50/SF.", sources: [], proposal: null },
              confirmation: null,
              waiting_reason: null,
            },
          ],
          child_jobs: [],
        },
      });
    }
    return route.fulfill({ json: { conversations: [], next_before: null } });
  });
  await page.route("**/api/engine/doc/shares*", (route) => route.fulfill({ json: { shares: [] } }));
  await page.route("**/api/engine/doc/turns", (route) => {
    const body = asRecord(route.request().postDataJSON());
    postedAsks.push(body);
    return route.fulfill({
      status: 202,
      json: {
        conversation_id: convId,
        turn: {
          id: turnId,
          position: 1,
          created_at: "2026-12-01T16:00:00.000Z",
          question: body.question,
          idempotency_key: body.idempotency_key,
          context: turnContextResponse,
          draft_review: null,
          state: "answered",
          answer: { kind: "answer", text: "Yes, counter at $50/SF.", sources: [], proposal: null },
          confirmation: null,
          waiting_reason: null,
        },
      },
    });
  });

  await askDoc.click();
  await page.waitForURL("**/doc-chats*");
  const composerQuote = page.getByRole("region", { name: "Quoted email", exact: true });
  await composerQuote.waitFor();
  assert.ok((await composerQuote.textContent())?.includes(quote));

  const questionInput = page.getByLabel("Question for Doc");
  assert.equal(await questionInput.inputValue(), "");
  await questionInput.fill("Should we counter on TI?");
  await page.getByRole("button", { name: "Send", exact: true }).click();

  await page.getByText("Yes, counter at $50/SF.").waitFor();
  assert.equal(postedAsks.length, 1);
  assert.equal(postedAsks[0]?.question, "Should we counter on TI?");
  assert.deepEqual(postedAsks[0]?.context, {
    kind: "email",
    id: secondEmailId,
    quote,
    deal_id: dealId,
  });

  // Projected source chip returns to exact message and shows exact quote.
  const sourceLink = page.getByRole("link", { name: /LOI Terms Update/ });
  await sourceLink.waitFor();
  assert.equal(await sourceLink.getAttribute("href"), `/deals?deal=${dealId}&email=${secondEmailId}`);
  await page.getByText(quote, { exact: true }).waitFor();

  // Access removed: Engine returns { kind: "email", unavailable: true } -> no quote text or link leaked.
  turnContextResponse = { kind: "email", unavailable: true };
  await page.reload();
  await page.getByText("Quoted email unavailable.").waitFor();
  assert.equal(await page.getByText(quote, { exact: true }).count(), 0);
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
]) {
  test(`#1739 Send later presets, frozen attachments, Send now, Cancel back to editing, and 409/422 handling at ${viewport.width}px`, async (t) => {
    const previewCalls: string[] = [];
    const submissions: Record<string, unknown>[] = [];
    const sendNowCalls: Record<string, unknown>[] = [];
    const cancelCalls: Record<string, unknown>[] = [];
    let cancelMode: "ok" | "started" | "conflict" = "ok";

    const ctx = await openHomePage(t, {
      viewport,
      theme: viewport.width === 390 ? "dark" : "light",
      onSchedulePreview(url) {
        previewCalls.push(url.search);
        const choice = url.searchParams.get("choice");
        const localTime = url.searchParams.get("local_time");
        if (choice === "tomorrow")
          return { status: 200, json: { scheduled_for: "2026-12-02T14:00:00.000Z", time_zone: "America/Chicago" } };
        if (choice === "monday")
          return { status: 200, json: { scheduled_for: "2026-12-07T14:00:00.000Z", time_zone: "America/Chicago" } };
        if (choice === "pick" && localTime === "2026-03-08T02:30")
          return { status: 422, json: { error: "pick_another_send_time" } };
        return { status: 200, json: { scheduled_for: "2099-07-06T13:00:00.000Z", time_zone: "America/Chicago" } };
      },
      onSubmit(args) {
        submissions.push(args);
        ctx.draft.version += 1;
        ctx.draft.status = "approved";
        ctx.draft.release = {
          attempt_id: null,
          outcome: "pending",
          ready_at: args.scheduled_for,
          scheduled_for: args.scheduled_for,
          dispatched_at: null,
          review_required_at: null,
          failure_reason: null,
          failed_at: null,
          sent_item_id: null,
          sent_at: null,
          confirmed_at: null,
          email_activity_id: null,
        };
        ctx.draft.send_outcome = {
          draft_id: draftId,
          version: ctx.draft.version,
          outcome: "pending",
          retry_eligible: false,
          attempt_id: null,
          failure_reason: null,
        };
        return {
          draft_id: draftId,
          version: ctx.draft.version,
          status: "approved",
          scheduled_for: args.scheduled_for,
        };
      },
      onCancel(body) {
        cancelCalls.push(body);
        if (cancelMode === "conflict")
          return { status: 409, json: { error: "version_conflict", version: ctx.draft.version + 1 } };
        if (cancelMode === "started") {
          ctx.draft.release = { ...ctx.draft.release, dispatched_at: "2099-07-06T13:00:05.000Z" };
          return {
            status: 200,
            json: { draft_id: draftId, version: ctx.draft.version, attempt_id: id(325), state: "started" },
          };
        }
        ctx.draft.version += 1;
        ctx.draft.status = "pending";
        ctx.draft.release = null;
        ctx.draft.send_outcome = null;
        return {
          status: 200,
          json: {
            draft_id: draftId,
            version: ctx.draft.version,
            attempt_id: null,
            state: "cancelled",
            status: "pending",
          },
        };
      },
      onSendNow(body) {
        sendNowCalls.push(body);
        ctx.draft.release = { ...ctx.draft.release, ready_at: "2026-12-01T16:05:00.000Z" };
        return {
          status: 200,
          json: { draft_id: draftId, version: ctx.draft.version, attempt_id: null, state: "ready" },
        };
      },
    });
    const { page } = ctx;

    await page.getByRole("link", { name: "Reply to Sam about LOI Terms Update" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Send later", exact: true }).click();

    // Tomorrow 8 AM preset
    await dialog.getByRole("button", { name: "Tomorrow 8 AM", exact: true }).click();
    await dialog.getByText(/Wed, Dec 2.*8:00 AM/).waitFor();

    // Monday 8 AM preset
    await dialog.getByRole("button", { name: "Monday 8 AM", exact: true }).click();
    await dialog.getByText(/Mon, Dec 7.*8:00 AM/).waitFor();

    // Pick a time: invalid DST gap returns 422, then valid future time returns 200
    await dialog.getByRole("button", { name: "Pick a time", exact: true }).click();
    const picker = dialog.getByLabel("Send date and time");
    await picker.fill("2026-03-08T02:30");
    await dialog.getByText(/Pick another send time/i).waitFor();
    assert.equal(await dialog.getByRole("button", { name: "Approve scheduled send", exact: true }).isDisabled(), true);

    await picker.fill("2099-07-06T08:00");
    await dialog.getByText(/Mon, Jul 6.*8:00 AM/).waitFor();
    await dialog.getByRole("button", { name: "Approve scheduled send", exact: true }).click();

    // Verify Engine #1764 payload: managed contract, scheduled_for, frozen ordered document_ids!
    await dialog.getByText(/Scheduled for Mon, Jul 6.*8:00 AM/).waitFor();
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0]?.delivery_contract, "managed");
    assert.equal(submissions[0]?.scheduled_for, "2099-07-06T13:00:00.000Z");
    assert.deepEqual(submissions[0]?.document_ids, [att1Id, att2Id]);

    // Check responsive zero overflow
    const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    assert.equal(noOverflow, true);

    // Cancel before dispatch returns draft cleanly to editing!
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await dialog.getByText(/Scheduled send cancelled/i).waitFor();
    await dialog.getByRole("button", { name: "Edit", exact: true }).waitFor();
    assert.equal(cancelCalls.length, 1);
    assert.equal(cancelCalls[0]?.version, 2);

    // Re-schedule and test Send now!
    await dialog.getByRole("button", { name: "Send later", exact: true }).click();
    await dialog.getByRole("button", { name: "Tomorrow 8 AM", exact: true }).click();
    await dialog.getByText(/Wed, Dec 2.*8:00 AM/).waitFor();
    await dialog.getByRole("button", { name: "Approve scheduled send", exact: true }).click();
    await dialog.getByText(/Scheduled for Wed, Dec 2.*8:00 AM/).waitFor();

    await dialog.getByRole("button", { name: "Send now", exact: true }).click();
    await dialog.getByText("Sending now. Delivery is pending.").waitFor();
    assert.equal(sendNowCalls.length, 1);

    // Test Cancel race when dispatch already started
    cancelMode = "started";
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await dialog.getByText(/Sending already started/i).waitFor();
    assert.equal(await dialog.getByRole("button", { name: "Cancel", exact: true }).count(), 0);
  });
}

test("#1739 stale 409 conflict on Cancel surfaces Review updated card and Doc reply preview supports Send later / Send now / Cancel", async (t) => {
  const ctx = await openHomePage(t, {
    draft: {
      draft_id: draftId,
      status: "approved",
      version: 2,
      subject: "Re: LOI Terms Update",
      body: "Thanks for sending this over.",
      to: "doctor@example.com",
      cc: "blair@example.com",
      attachments: [{ document_id: att1Id, name: "example-324.pdf", content_type: "application/pdf" }],
      release: {
        attempt_id: null,
        outcome: "pending",
        ready_at: "2099-07-06T13:00:00.000Z",
        scheduled_for: "2099-07-06T13:00:00.000Z",
        dispatched_at: null,
        review_required_at: null,
        failure_reason: null,
        failed_at: null,
        sent_item_id: null,
        sent_at: null,
        confirmed_at: null,
        email_activity_id: null,
      },
      send_outcome: {
        draft_id: draftId,
        version: 2,
        outcome: "pending",
        retry_eligible: false,
        attempt_id: null,
        failure_reason: null,
      },
    },
    onCancel() {
      return { status: 409, json: { error: "version_conflict", version: 3 } };
    },
  });
  const { page } = ctx;
  await page.getByRole("link", { name: "Reply scheduled to Sam" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/Scheduled for Mon, Jul 6.*8:00 AM/).waitFor();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog.getByRole("button", { name: "Review updated card", exact: true }).waitFor();

  // Now verify Doc reply preview scheduling on /doc-chats?draft=<draftId>&version=1!
  let docDraftState: DraftFixture = {
    draft_id: draftId,
    status: "pending",
    version: 1,
    subject: "Re: LOI Terms Update",
    body: "Thanks for sending this over.",
    to: "doctor@example.com",
    cc: "blair@example.com",
    attachments: [{ document_id: att1Id, name: "example-324.pdf", content_type: "application/pdf" }],
    release: null,
  };
  await page.route("**/api/engine/doc/conversations*", (route) =>
    route.fulfill({ json: { conversations: [], next_before: null } }),
  );
  await page.route("**/api/engine/doc/shares*", (route) => route.fulfill({ json: { shares: [] } }));
  await page.route("**/api/engine/doc/model-choice", (route) =>
    route.fulfill({
      json: { choice: { first: { provider: "claude", model: "sonnet", effort: "medium" }, second: null } },
    }),
  );
  await page.route(`**/api/engine/reply-drafts/${draftId}`, (route) => route.fulfill({ json: docDraftState }));
  await page.route(`**/api/engine/reply-drafts/${draftId}/submission`, (route) => {
    const body = asRecord(route.request().postDataJSON());
    assert.equal(body.delivery_contract, "managed");
    assert.equal(body.scheduled_for, "2099-07-06T13:00:00.000Z");
    assert.deepEqual(body.document_ids, [att1Id]);
    docDraftState = {
      ...docDraftState,
      version: 2,
      status: "approved",
      release: {
        attempt_id: null,
        outcome: "pending",
        ready_at: "2099-07-06T13:00:00.000Z",
        scheduled_for: "2099-07-06T13:00:00.000Z",
        dispatched_at: null,
        review_required_at: null,
        failure_reason: null,
        failed_at: null,
        sent_item_id: null,
        sent_at: null,
        confirmed_at: null,
        email_activity_id: null,
      },
    };
    return route.fulfill({
      json: { draft_id: draftId, version: 2, status: "approved", scheduled_for: "2099-07-06T13:00:00.000Z" },
    });
  });
  await page.route(`**/api/engine/reply-drafts/${draftId}/cancel`, (route) => {
    docDraftState = { ...docDraftState, version: 3, status: "pending", release: null };
    return route.fulfill({
      json: { draft_id: draftId, version: 3, attempt_id: null, state: "cancelled", status: "pending" },
    });
  });

  await page.goto(`https://app.doctorcre.com/doc-chats?draft=${draftId}&version=1`);
  const docReplyPreview = page.getByRole("region", { name: "Reply draft preview", exact: true });
  await docReplyPreview.waitFor();
  await docReplyPreview.getByRole("button", { name: "Send later", exact: true }).click();
  await docReplyPreview.getByRole("button", { name: "Monday 8 AM", exact: true }).click();
  await docReplyPreview.getByText(/Mon, Jul 6.*8:00 AM/).waitFor();
  await docReplyPreview.getByRole("button", { name: "Approve scheduled send", exact: true }).click();
  await docReplyPreview.getByText(/Scheduled for Mon, Jul 6.*8:00 AM/).waitFor();
  await docReplyPreview.getByRole("button", { name: "Send now", exact: true }).waitFor();
  await docReplyPreview.getByRole("button", { name: "Cancel", exact: true }).click();
  await docReplyPreview.getByText(/Scheduled send cancelled/i).waitFor();
});
