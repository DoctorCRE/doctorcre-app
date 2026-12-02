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
  review_required?: boolean;
  review_activity_id?: string | null;
  review_block?: Record<string, unknown> | null;
};

async function openHomePage(
  t: TestContext,
  options: {
    viewport?: { width: number; height: number };
    theme?: "light" | "dark";
    unreadCount?: number;
    draft?: DraftFixture;
    thread?: {
      activity_id: string;
      sender_name: string;
      happened_at: string;
      body: string;
      folded: string | null;
      send_outcome: Record<string, unknown> | null;
    }[];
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

  const makeCard = () => {
    const isWaiting = draft.status === "approved" && !draft.review_required;
    return {
      item_id: `reply_draft:${draft.draft_id}`,
      card_id: `reply_draft:${draft.draft_id}`,
      source_type: "email_proposal",
      source_id: draft.draft_id,
      source_version: String(draft.version),
      base_version: `${draft.version}:0:${isWaiting ? "working" : "inbox"}`,
      source_state: isWaiting ? "working" : "needs_attention",
      title: isWaiting ? "Reply scheduled to Sam" : "Reply to Sam about LOI Terms Update",
      why: "LOI Terms Update",
      primary_action: "Open",
      activity_at: "2026-12-01T15:00:00.000Z",
      completed_at: null,
      due_on: null,
      hold_until: null,
      snoozed_until: null,
      disposition: "inbox",
      section: isWaiting ? "working" : "inbox",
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
      review_required: draft.review_required === true,
      undo_completion: false,
      returns_at: null,
      waiting_reason: isWaiting ? "Scheduled to send" : null,
      days_late: null,
      late_label: null,
      tile: isWaiting ? "waiting" : "inbox",
    };
  };

  const thread = options.thread ?? [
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
    } else if (name === "edit-engine-home-draft") {
      draft.version += 1;
      draft.subject = String(args.subject ?? draft.subject);
      draft.body = String(args.body ?? draft.body);
      result = {
        draft_id: draft.draft_id,
        version: draft.version,
        status: "pending",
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

test("#1730 quoting email with HTML entities preserves exact raw source text and clicking away dismisses toolbar", async (t) => {
  const rawBody = "\uFEFFAT&amp;T&#39;s &quot;Suite A&quot;&nbsp;rent is $42/SF.";
  const { page } = await openHomePage(t, {
    thread: [
      {
        activity_id: secondEmailId,
        sender_name: "Sam Example",
        happened_at: "2026-11-28T16:00:00.000Z",
        body: rawBody,
        folded: null,
        send_outcome: null,
      },
    ],
  });
  await page.getByRole("link", { name: "Reply to Sam about LOI Terms Update" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText('AT&T\'s "Suite A"\u00A0rent is $42/SF.').waitFor();

  await selectSubstringInLocator(page, `[data-email-quote-source="${secondEmailId}"]`, 'AT&T\'s "Suite A"\u00A0rent');
  const toolbar = dialog.getByRole("region", { name: "Selected email quote", exact: true });
  await toolbar.waitFor();
  const docHref = await toolbar.getByRole("link", { name: "Ask Doc about quote", exact: true }).getAttribute("href");
  assert.ok(docHref);
  const hash = new URLSearchParams(new URL(docHref, server.origin).hash.slice(1));
  const rawQuote = hash.get("quote");
  assert.equal(rawQuote, "AT&amp;T&#39;s &quot;Suite A&quot;&nbsp;rent");
  assert.equal(rawBody.includes(rawQuote ?? ""), true, "raw quote must be an exact substring of Engine source");

  // Collapsing selection / clicking away outside toolbar dismisses it cleanly.
  await page.evaluate(() => {
    window.getSelection()?.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
  });
  await toolbar.waitFor({ state: "detached" });
});

test("#1739 HM12 newer_partner_reply on Send now exits waiting read-only state on Home and recovers cleanly in Doc", async (t) => {
  const newerActivityId = id(399);
  const newerHappenedAt = "2026-12-01T17:00:00.000Z";
  const newerBody = "Dell already sent the counterproposal to Sam.";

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
    onSendNow() {
      ctx.draft.review_required = true;
      ctx.draft.review_activity_id = newerActivityId;
      ctx.draft.review_block = {
        reason: "newer_partner_reply",
        review_happened_at: newerHappenedAt,
        review_body: newerBody,
      };
      ctx.draft.release = {
        ...ctx.draft.release,
        review_required_at: "2026-12-01T17:05:00.000Z",
      };
      return {
        status: 409,
        json: {
          error: "draft_changed",
          version: 2,
          reason: "newer_partner_reply",
          review_activity_id: newerActivityId,
          review_happened_at: newerHappenedAt,
          review_body: newerBody,
        },
      };
    },
  });
  const { page } = ctx;
  await page.getByRole("link", { name: "Reply scheduled to Sam" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Send now", exact: true }).click();

  // Home card exits waiting read-only state, surfaces newer reply evidence, removes dead Send now/Cancel, and re-enables Edit/Send reply.
  await dialog.getByText(newerBody).waitFor();
  assert.equal(await dialog.getByRole("button", { name: "Send now", exact: true }).count(), 0);
  assert.equal(await dialog.getByRole("button", { name: "Cancel", exact: true }).count(), 0);
  await dialog.getByRole("button", { name: "Edit", exact: true }).waitFor();
  const sendReply = dialog.getByRole("button", { name: "Send reply", exact: true });
  await sendReply.waitFor();
  assert.equal(await sendReply.isDisabled(), false);

  // DocReplySchedulePreview HM12 recovery on Send now.
  let docDraft: DraftFixture = {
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
  await page.route(`**/api/engine/reply-drafts/${draftId}`, (route) => route.fulfill({ json: docDraft }));
  await page.route(`**/api/engine/reply-drafts/${draftId}/send-now`, (route) => {
    docDraft = {
      ...docDraft,
      review_required: true,
      review_activity_id: newerActivityId,
      review_block: {
        reason: "newer_partner_reply",
        review_happened_at: newerHappenedAt,
        review_body: newerBody,
      },
      release: { ...docDraft.release, review_required_at: "2026-12-01T17:05:00.000Z" },
    };
    return route.fulfill({
      status: 409,
      json: {
        error: "draft_changed",
        version: 2,
        reason: "newer_partner_reply",
        review_activity_id: newerActivityId,
        review_happened_at: newerHappenedAt,
        review_body: newerBody,
      },
    });
  });

  await page.goto(`https://app.doctorcre.com/doc-chats?draft=${draftId}&version=2`);
  const docReplyPreview = page.getByRole("region", { name: "Reply draft preview", exact: true });
  await docReplyPreview.getByRole("button", { name: "Send now", exact: true }).click();
  await docReplyPreview.getByText(newerBody).waitFor();
  assert.equal(await docReplyPreview.getByRole("button", { name: "Send now", exact: true }).count(), 0);
  await docReplyPreview.getByRole("button", { name: "Reload draft", exact: true }).waitFor();
});

test("#1739/#1730 Home single primary button in Send later, replyQuote clears on Discard/Save/Send, and 422 attachment refusal names file", async (t) => {
  let failAttachment = false;
  const ctx = await openHomePage(t, {
    onSubmit() {
      if (failAttachment) {
        return { error: "reply_attachment_unavailable", document_id: att1Id, http_status: 422 };
      }
      ctx.draft.version += 1;
      ctx.draft.status = "approved";
      return { draft_id: draftId, version: ctx.draft.version, status: "approved" };
    },
  });
  const { page } = ctx;
  await page.getByRole("link", { name: "Reply to Sam about LOI Terms Update" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Second email body: Landlord offers $45/SF TI allowance 🏢.").waitFor();

  // Note #6: opening Send later keeps only Send reply as the single primary button.
  await dialog.getByRole("button", { name: "Send later", exact: true }).click();
  const primaryButtons = await dialog.locator("button.inbox-primary, button.btn-primary").allTextContents();
  assert.deepEqual(
    primaryButtons.map((text) => text.trim()),
    ["Send reply"],
  );
  await dialog.getByRole("button", { name: "Close", exact: true }).click();

  // Note #7: replyQuote chip clears on Discard and on Save draft.
  const quote = "Landlord offers $45/SF TI allowance 🏢.";
  await selectSubstringInLocator(page, `[data-email-quote-source="${secondEmailId}"]`, quote);
  await dialog.getByRole("button", { name: "Quote in reply", exact: true }).click();
  await dialog.getByRole("button", { name: /Jump to quoted email/i }).waitFor();
  await dialog.getByRole("button", { name: "Discard", exact: true }).click();
  assert.equal(await dialog.getByRole("button", { name: /Jump to quoted email/i }).count(), 0);

  await selectSubstringInLocator(page, `[data-email-quote-source="${secondEmailId}"]`, quote);
  await dialog.getByRole("button", { name: "Quote in reply", exact: true }).click();
  await dialog.getByRole("button", { name: /Jump to quoted email/i }).waitFor();
  await dialog.getByRole("button", { name: "Save draft", exact: true }).click();
  await dialog.getByText("Saved as a draft. Nothing was sent.").waitFor();
  await dialog.getByRole("button", { name: "Edit", exact: true }).click();
  assert.equal(await dialog.getByRole("button", { name: /Jump to quoted email/i }).count(), 0);
  await dialog.getByRole("button", { name: "Discard", exact: true }).click();

  // Note #8: 422 reply_attachment_unavailable renders clear refusal naming the file instead of generic uncertain retry.
  failAttachment = true;
  await dialog.getByRole("button", { name: "Send reply", exact: true }).click();
  await dialog.getByText(/example-324\.pdf/i).waitFor();
  assert.equal(await dialog.getByRole("button", { name: "Retry same review request" }).count(), 0);
});

test("#1739 DocReplySchedulePreview reloads after Save revision to submit v2, and 403 does not revoke session", async (t) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, timezoneId: "America/Chicago" });
  t.after(() => page.close());
  page.setDefaultTimeout(10_000);
  const appOrigin = "https://app.doctorcre.com";
  await page.route(`${appOrigin}/**`, async (route) => {
    const reqUrl = new URL(route.request().url());
    const pathname = reqUrl.pathname === "/doc-chats" ? "/doc-chats.html" : reqUrl.pathname;
    const response = await route.fetch({ url: `${server.origin}${pathname}${reqUrl.search}`, maxRedirects: 0 });
    if (reqUrl.pathname === "/doc-chats") {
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
  await page.route("**/api/engine/doc/link/status", (route) => route.fulfill({ json: { status: "ready" } }));
  await page.route("**/api/engine/doc/model-choice", (route) =>
    route.fulfill({
      json: { choice: { first: { provider: "claude", model: "sonnet", effort: "medium" }, second: null } },
    }),
  );
  await page.route("**/api/engine/doc/shares*", (route) => route.fulfill({ json: { shares: [] } }));

  const convId = id(910);
  const turnId = id(911);
  let draftVersion = 1;
  let draftSubject = "Re: Original v1 Subject";
  let draftBody = "Original v1 body.";
  const submissions: Record<string, unknown>[] = [];
  let forbiddenDraft = false;

  await page.route("**/api/engine/doc/conversations**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith(`/${convId}`)) {
      return route.fulfill({
        json: {
          conversation: { id: convId, title: "Revise reply", created_at: "2026-12-01T16:00:00.000Z" },
          turns: [
            {
              id: turnId,
              position: 1,
              created_at: "2026-12-01T16:00:00.000Z",
              question: "Tighten the wording.",
              idempotency_key: id(912),
              context: {
                kind: "reply_draft",
                id: draftId,
                version: 1,
                activity_id: secondEmailId,
                mailbox_user_id: id(1),
              },
              draft_review: { draft_id: draftId, version: draftVersion, current: "pending_same" },
              state: "answered",
              answer: {
                kind: "answer",
                text: "Here is a tighter draft.",
                sources: [],
                proposal: {
                  kind: "reply_revision",
                  target: {
                    ref: { kind: "reply_draft", id: draftId },
                    label: "Re: Original v1 Subject",
                    href: "",
                    version: 1,
                  },
                  subject: "Re: Updated v2 Subject",
                  body: "Updated v2 body from Doc.",
                },
              },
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

  await page.route(`**/api/engine/doc/turns/${turnId}/confirmation`, (route) => {
    draftVersion = 2;
    draftSubject = "Re: Updated v2 Subject";
    draftBody = "Updated v2 body from Doc.";
    return route.fulfill({
      json: {
        result: { kind: "reply_revision", id: draftId, href: "", version: 2 },
      },
    });
  });

  await page.route(`**/api/engine/reply-drafts/${draftId}`, (route) => {
    if (forbiddenDraft) {
      return route.fulfill({ status: 403, json: { error: "not_mailbox_owner" } });
    }
    return route.fulfill({
      json: {
        draft_id: draftId,
        status: "pending",
        version: draftVersion,
        subject: draftSubject,
        body: draftBody,
        to: "doctor@example.com",
        cc: "blair@example.com",
        attachments: [{ document_id: att1Id, name: "example-324.pdf", content_type: "application/pdf" }],
        release: null,
      },
    });
  });

  await page.route(`**/api/engine/reply-drafts/${draftId}/schedule-preview*`, (route) =>
    route.fulfill({ json: { scheduled_for: "2099-07-06T13:00:00.000Z", time_zone: "America/Chicago" } }),
  );
  await page.route(`**/api/engine/reply-drafts/${draftId}/submission`, (route) => {
    const body = asRecord(route.request().postDataJSON());
    submissions.push(body);
    return route.fulfill({
      json: { draft_id: draftId, version: 3, status: "approved", scheduled_for: body.scheduled_for },
    });
  });

  // Part A: Save revision bumps draft v1 -> v2; DocReplySchedulePreview reloads and submits v2!
  await page.goto(`${appOrigin}/doc-chats?chat=${convId}`);
  const preview = page.getByRole("region", { name: "Reply draft preview", exact: true });
  await preview.getByText("Re: Original v1 Subject").waitFor();

  await page.getByRole("button", { name: "Save revision", exact: true }).click();
  await preview.getByText("Re: Updated v2 Subject").waitFor();

  await preview.getByRole("button", { name: "Send later", exact: true }).click();
  await preview.getByRole("button", { name: "Monday 8 AM", exact: true }).click();
  await preview.getByText(/Mon, Jul 6.*8:00 AM/).waitFor();
  const submissionDone = page.waitForResponse(`**/api/engine/reply-drafts/${draftId}/submission`);
  const reloadAfterSubmit = page.waitForResponse(`**/api/engine/reply-drafts/${draftId}`);
  await preview.getByRole("button", { name: "Approve scheduled send", exact: true }).click();
  await submissionDone;
  await reloadAfterSubmit;
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0]?.version, 2);
  assert.equal(submissions[0]?.subject, "Re: Updated v2 Subject");
  assert.equal(submissions[0]?.body, "Updated v2 body from Doc.");

  // Part B: 403 not_mailbox_owner on another partner's draft fails quietly without revoking session!
  forbiddenDraft = true;
  const forbiddenResponse = page.waitForResponse(
    (response) => response.url().includes(`/api/engine/reply-drafts/${draftId}`) && response.status() === 403,
  );
  await page.goto(`${appOrigin}/doc-chats?draft=${draftId}&version=1`);
  await forbiddenResponse;
  await page.getByLabel("Question for Doc").waitFor();
  assert.equal(await page.getByText(/Session ended/i).count(), 0);
  assert.equal(await page.getByRole("region", { name: "Reply draft preview", exact: true }).count(), 0);
});

test("#1730 Doc allows sending attached emailQuote with blank optional comment and rejects untrusted source_href", async (t) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, timezoneId: "America/Chicago" });
  t.after(() => page.close());
  page.setDefaultTimeout(10_000);
  const appOrigin = "https://app.doctorcre.com";
  await page.route(`${appOrigin}/**`, async (route) => {
    const reqUrl = new URL(route.request().url());
    const pathname = reqUrl.pathname === "/doc-chats" ? "/doc-chats.html" : reqUrl.pathname;
    const response = await route.fetch({ url: `${server.origin}${pathname}${reqUrl.search}`, maxRedirects: 0 });
    if (reqUrl.pathname === "/doc-chats") {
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
  await page.route("**/api/engine/doc/link/status", (route) => route.fulfill({ json: { status: "ready" } }));
  await page.route("**/api/engine/doc/model-choice", (route) =>
    route.fulfill({
      json: { choice: { first: { provider: "claude", model: "sonnet", effort: "medium" }, second: null } },
    }),
  );
  await page.route("**/api/engine/doc/conversations**", (route) =>
    route.fulfill({ json: { conversations: [], next_before: null } }),
  );
  await page.route("**/api/engine/doc/shares*", (route) => route.fulfill({ json: { shares: [] } }));

  const postedAsks: Record<string, unknown>[] = [];
  const convId = id(920);
  const turnId = id(921);
  const quote = "Landlord offers $45/SF TI allowance.";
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
          context: { kind: "email", id: secondEmailId, quote, deal_id: dealId },
          draft_review: null,
          state: "answered",
          answer: { kind: "answer", text: "Looks solid.", sources: [], proposal: null },
          confirmation: null,
          waiting_reason: null,
        },
      },
    });
  });

  // Untrusted source_href must not render an anchor link, while blank comment still allows Send!
  const hash = new URLSearchParams({
    quote,
    sender: "Sam Example",
    subject: "LOI Terms Update",
    source_href: "/untrusted-open-redirect?next=https://evil.example",
  });
  await page.goto(`${appOrigin}/doc-chats?email=${secondEmailId}&deal=${dealId}#${hash}`);
  const quoteRegion = page.getByRole("region", { name: "Quoted email", exact: true });
  await quoteRegion.waitFor();
  assert.equal(await quoteRegion.locator("a").count(), 0, "untrusted source_href must not render a link");

  const sendButton = page.getByRole("button", { name: "Send", exact: true });
  assert.equal(await sendButton.isDisabled(), false, "Send must be enabled with attached quote and blank comment");
  await sendButton.click();
  await page.getByText("Looks solid.").waitFor();
  assert.equal(postedAsks.length, 1);
  assert.equal(typeof postedAsks[0]?.question, "string");
  assert.ok(String(postedAsks[0]?.question).trim().length > 0);
  assert.deepEqual(postedAsks[0]?.context, {
    kind: "email",
    id: secondEmailId,
    quote,
    deal_id: dealId,
  });
});
