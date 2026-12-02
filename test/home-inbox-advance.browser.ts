import assert from "node:assert/strict";
import { join } from "node:path";
import test, { after, before, type TestContext } from "node:test";
import type { Page } from "playwright";
import { buildArtifact } from "../scripts/artifact.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium } from "./browser-harness.mjs";
import { ownedFixtureServer } from "./fixture-probe.ts";

let server: Awaited<ReturnType<typeof ownedFixtureServer>>;
before(async () => {
  const outDir = temporaryDirectory("home-inbox-advance-");
  await buildArtifact({ root: process.cwd(), outDir });
  server = await ownedFixtureServer({ root: join(outDir, "site") });
});
after(() => server?.close());

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
type Card = Record<string, unknown> & { item_id: string; suggestions?: { id: string }[] };
const step = (n: number, title: string): Card => ({
  item_id: `next_action:${id(n)}`,
  card_id: `next_action:${id(n)}`,
  source_type: "next_action",
  source_id: id(n),
  source_version: "1",
  base_version: "1:0:inbox",
  source_state: "needs_attention",
  title,
  why: "The practice asked for it",
  primary_action: "Mark done",
  activity_at: "2026-11-24T15:00:00.000Z",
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
});
const suggestion = (n: number, title: string, decisions = 1): Card => ({
  ...step(n, title),
  item_id: `suggestion:${id(n)}`,
  card_id: `suggestion:${id(n)}`,
  source_type: "email_proposal",
  kind_label: "Suggestion",
  primary_action: "Review suggestions",
  action_id: null,
  action_version: null,
  deal_id: null,
  open_url: null,
  suggestions: Array.from({ length: decisions }, (_, index) => ({ id: id(n * 10 + index) })),
  tile: "inbox",
});

const replyTitle = "Send your reply about the sample tour";
const tourSubject = "Sample tour";
const thread = [
  {
    activity_id: id(91),
    happened_at: "2026-11-25T14:00:00Z",
    sender_name: "Maya Example",
    body: "Please confirm the tour.",
    folded: null,
  },
  {
    activity_id: id(92),
    happened_at: "2026-11-25T15:00:00Z",
    sender_name: "Sam Example",
    body: "Could we visit the larger suite?",
    folded: "Earlier tour details.",
  },
];
const replyId = id(40);
const replyDecisions = [
  { id: id(401), kind: "file_to_deal", activity_kind: "email", activity_id: id(91) },
  { id: id(402), kind: "phase_move", activity_kind: "email", activity_id: id(92) },
];
const draftCard = (version: number): Card => ({
  ...suggestion(40, replyTitle),
  card_id: `reply_draft:${replyId}`,
  item_id: `reply_draft:${replyId}`,
  source_type: "email_proposal",
  source_version: String(version),
  base_version: `${version}:0:inbox`,
  kind_label: "Reply draft",
  primary_action: "Open",
  reply_draft_id: replyId,
  reply_draft_status: "pending",
  suggestions: replyDecisions,
  merged_source_ids: [replyId, ...replyDecisions.map(({ id }) => id)],
});
type HomeFixture = {
  cards: Card[];
  attentionSweep?: { scheduled_at: string; label: string; item_count: number; item_ids: string[] };
  thread?: typeof thread;
  draft?: { version: number; subject: string; body: string } & Record<string, unknown>;
  submit?: (args: Record<string, unknown>) => unknown;
  retry?: (args: Record<string, unknown>) => unknown;
};

async function openHome(
  t: TestContext,
  initial: Card[],
  remote: HomeFixture = { cards: initial },
  viewport = { width: 1440, height: 900 },
  theme: "light" | "dark" = "light",
) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport, colorScheme: theme, timezoneId: "America/Chicago" });
  page.setDefaultTimeout(5000);
  await page.clock.setFixedTime(new Date("2026-11-25T16:00:00Z"));
  await page.addInitScript(
    (theme) =>
      localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } })),
    theme,
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route(
    (url) => url.pathname === "/" && url.searchParams.get("mode") === "live",
    async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace("<html ", "<html data-home-today-from-engine ");
      await route.fulfill({ response, body });
    },
  );
  const group = (tile: string) => {
    const items = remote.cards.filter((card) => card.tile === tile && card.section !== "done");
    return { count: items.length, items };
  };
  await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
    route.fulfill({
      json: {
        ok: true,
        schema_version: "home-inbox.v6",
        home_mark_drop: true,
        home_proposal_drop: true,
        ...(remote.attentionSweep && { attention_sweep: remote.attentionSweep }),
        reminders: group("reminders"),
        inbox: group("inbox"),
        waiting: group("waiting"),
      },
    }),
  );
  await page.route("**/api/engine/home/cards/partner_ask*", (route) => {
    const item = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-1) ?? "");
    return route.fulfill({ json: remote.cards.find((card) => card.item_id === item) ?? null });
  });
  await page.route("**/api/engine/calendar/critical-dates", (route) =>
    route.fulfill({
      json: {
        schema_version: "calendar-critical-dates.v1",
        critical_dates: [
          {
            id: id(70),
            deal_id: id(99),
            deal_name: "Example Dental",
            kind: "Lease signed",
            due_on: "2026-11-30",
            done: false,
          },
        ],
      },
    }),
  );
  await page.route("**/mcp", async (route) => {
    const call = route.request().postDataJSON();
    const { name, arguments: args } = call.params;
    let result: unknown = { ok: true, items: [], deals: [], leads: [], proposals: [] };
    if (name === "read-home-inbox-v5")
      result = {
        ok: true,
        schema_version: "home-inbox.v5",
        truncated: false,
        limit: 1000,
        working_collapsed: true,
        engine_marks: true,
        items: remote.cards.map(({ card_id, ...card }) => card),
      };
    if (name === "end-engine-home-step") {
      remote.cards = remote.cards.map((card) =>
        card.action_id === args.id
          ? { ...card, section: "done", source_state: "done", completed_at: "2026-11-25T16:00:00Z", action_version: 2 }
          : card,
      );
      result = { next_step_id: args.id, status: "done", change_id: 2 };
    }
    if (name === "read-engine-home-card") {
      const grouped = remote.cards.find((card) =>
        card.suggestions?.some(({ id }) => `suggestion:${id}` === args.item_id),
      );
      result =
        remote.cards.find((card) => card.item_id === args.item_id) ??
        (remote.attentionSweep && grouped
          ? { ...grouped, requested_item_id: args.item_id }
          : { state: "done", item_id: args.item_id });
    }
    if (name === "read-engine-home-draft" && args.id === replyId && remote.draft)
      result = {
        draft_id: replyId,
        status: "pending",
        to: "sam@example.test",
        cc: "partner@example.test",
        attachments: [],
        source_activity: { id: id(92), subject: tourSubject },
        thread: remote.thread ?? thread,
        ...remote.draft,
      };
    if (name === "submit-engine-home-draft" && remote.submit) result = remote.submit(args);
    if (name === "retry-engine-home-draft" && remote.retry) result = remote.retry(args);
    const decision = replyDecisions.find(({ id }) => id === args.id);
    if (name === "read-engine-home-proposal" && decision)
      result = {
        proposal_id: decision.id,
        kind: decision.kind,
        target_name: "Example Dental",
        to_phase: "Legal",
        evidence: "The tour moved to the larger suite.",
        reason: "The tour moved to the larger suite.",
        source_activity: { kind: "email", id: decision.activity_id, subject: tourSubject },
        thread: remote.thread ?? thread,
      };
    else if (name === "read-engine-home-proposal")
      result = {
        proposal_id: args.id,
        kind: "next_step",
        target_name: "Example Dental",
        what: "Send the floor plan",
        reason: "The manager asked.",
        evidence: "Can you send the plan?",
        due_on: "2026-11-28",
      };
    if (name === "decide-engine-home-proposal") {
      remote.cards = remote.cards.flatMap((card) => {
        const suggestions = card.suggestions?.filter((row) => row.id !== args.id);
        return suggestions?.length === 0 ? [] : [suggestions ? { ...card, suggestions } : card];
      });
      result = { proposal_id: args.id, status: args.decision === "accept" ? "accepted" : "dismissed" };
    }
    await route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
    });
  });
  await page.goto(`${server.origin}/?mode=live`);
  await page.locator("[data-inbox-row]").first().waitFor();
  await page.waitForFunction(() => !document.querySelector(".home-placeholder"));
  return page;
}

const pane = (page: Page, title: string) => page.getByRole("region", { name: `Details for ${title}` });
async function rowTitles(page: Page, tile: string) {
  return page.getByRole("region", { name: tile, exact: true }).locator("[data-inbox-row] h3").allTextContents();
}

test("Accepting an Inbox item keeps it open while decisions are left, then removes its row and opens the next one, and the last one closes the pane", async (t) => {
  const page = await openHome(t, [
    suggestion(11, "Choose the deal for Maya's email", 2),
    suggestion(12, "Send the plan to Pat"),
  ]);
  await page
    .getByRole("region", { name: "Action Queue", exact: true })
    .getByRole("link", { name: "Choose the deal for Maya's email" })
    .click();
  const first = pane(page, "Choose the deal for Maya's email");
  const accept = first.getByRole("button", { name: "Accept", exact: true });
  await accept.nth(1).waitFor();
  await accept.first().click();
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll(".home-inline-review button")).filter(
        (button) => button.textContent === "Accept",
      ).length === 1,
  );
  assert.deepEqual(await rowTitles(page, "Action Queue"), ["Choose the deal for Maya's email", "Send the plan to Pat"]);
  await accept.click();
  const second = pane(page, "Send the plan to Pat");
  await second.getByRole("button", { name: "Accept", exact: true }).waitFor();
  assert.equal(await first.count(), 0);
  assert.deepEqual(await rowTitles(page, "Action Queue"), ["Send the plan to Pat"]);
  await second.getByRole("button", { name: "Accept", exact: true }).click();
  await second.waitFor({ state: "detached" });
  assert.deepEqual(await rowTitles(page, "Action Queue"), []);
});

test("Mark done in an opened reminder removes its row and opens the next reminder, and the last one closes the pane", async (t) => {
  const page = await openHome(t, [step(1, "Call the sample practice"), step(2, "Send the sample floor plan")]);
  await page
    .getByRole("region", { name: "Your Moves", exact: true })
    .getByRole("link", { name: "Call the sample practice" })
    .click();
  const first = pane(page, "Call the sample practice");
  await first.getByRole("button", { name: "Mark done", exact: true }).click();
  const second = pane(page, "Send the sample floor plan");
  await second.waitFor();
  assert.equal(await first.count(), 0);
  assert.deepEqual(await rowTitles(page, "Your Moves"), ["Send the sample floor plan"]);
  await second.getByRole("button", { name: "Mark done", exact: true }).click();
  await second.waitFor({ state: "detached" });
  assert.deepEqual(await rowTitles(page, "Your Moves"), []);
});

test("The opened item's heading says where it sits in its tile, and Next walks the rows as drawn, and moves on from an item finished elsewhere", async (t) => {
  const remote = {
    cards: [
      step(1, "Call the sample practice"),
      { ...step(2, "Send the sample floor plan"), due_on: "2026-11-20", days_late: 5 },
      { ...step(3, "Book the sample tour"), due_on: "2026-11-23", days_late: 2 },
    ],
  };
  const page = await openHome(t, remote.cards, remote);
  assert.deepEqual(await rowTitles(page, "Your Moves"), [
    "Send the sample floor plan",
    "Book the sample tour",
    "Call the sample practice",
  ]);
  await page
    .getByRole("region", { name: "Your Moves", exact: true })
    .getByRole("link", { name: "Send the sample floor plan" })
    .click();
  const first = pane(page, "Send the sample floor plan");
  await first.getByText("1 of 3", { exact: true }).waitFor();
  await first.getByRole("button", { name: "Next", exact: true }).click();
  const second = pane(page, "Book the sample tour");
  await second.getByText("2 of 3", { exact: true }).waitFor();
  remote.cards = remote.cards.filter((card) => card.action_id !== id(3));
  await page.clock.fastForward(60_000);
  await second.getByText("This card was finished elsewhere.").waitFor();
  await second.getByRole("button", { name: "Next", exact: true }).click();
  await pane(page, "Call the sample practice").getByText("2 of 2", { exact: true }).waitFor();
});

test("Accepting one decision keeps the card open with the text typed into another decision", async (t) => {
  const page = await openHome(t, [
    suggestion(11, "Choose the deal for Maya's email", 2),
    suggestion(12, "Send the plan to Pat"),
  ]);
  await page
    .getByRole("region", { name: "Action Queue", exact: true })
    .getByRole("link", { name: "Choose the deal for Maya's email" })
    .click();
  const open = pane(page, "Choose the deal for Maya's email");
  const words = open.locator("textarea.home-suggestion-instruction");
  await words.nth(1).fill("Send the revised floor plan");
  await open.getByRole("button", { name: "Accept", exact: true }).first().click();
  await page.waitForFunction(() => document.querySelectorAll(".home-inline-review textarea").length === 1);
  assert.equal(await words.inputValue(), "Send the revised floor plan");
});

test("Finishing the last item on Home closes the pane and puts focus on a tile heading, not the whole page", async (t) => {
  const page = await openHome(t, [suggestion(12, "Send the plan to Pat")]);
  await page
    .getByRole("region", { name: "Action Queue", exact: true })
    .getByRole("link", { name: "Send the plan to Pat" })
    .click();
  const open = pane(page, "Send the plan to Pat");
  await open.getByRole("button", { name: "Accept", exact: true }).click();
  await open.waitFor({ state: "detached" });
  assert.match(
    await page.evaluate(() => `${document.activeElement?.tagName} ${document.activeElement?.textContent}`),
    /^H2 Action Queue/,
  );
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
])
  test(`At ${viewport.width}px an exact reply below the phone preview keeps both sources and its revision's edit`, async (t) => {
    const others = Array.from({ length: 5 }, (_, n) => suggestion(31 + n, `Review sample plan ${n + 1}`));
    const remote = {
      cards: [...others, draftCard(3)],
      draft: { version: 3, subject: `Re: ${tourSubject}`, body: "Here is the larger suite plan." },
    };
    const page = await openHome(t, remote.cards, remote, viewport);
    const inbox = page.getByRole("region", { name: "Action Queue", exact: true });
    if (viewport.width === 390) {
      await inbox.getByRole("button", { name: /Review all 6/ }).waitFor();
      assert.equal(await inbox.getByRole("link", { name: replyTitle, exact: true }).count(), 0);
    }
    const exact = `/inbox/card/${encodeURIComponent(draftCard(3).item_id)}?mode=live`;
    await page.goto(new URL(exact, server.origin).href);
    const reply = pane(page, replyTitle);
    const send = reply.getByRole("button", { name: "Send reply", exact: true });
    await send.waitFor();
    assert.equal(await send.count(), 1);
    assert.equal(await reply.getByText("Your reply to Sam", { exact: true }).count(), 1);
    assert.equal(await reply.getByRole("region", { name: "File this email", exact: true }).count(), 1);
    assert.equal(await reply.getByRole("region", { name: "Deal progress", exact: true }).count(), 1);
    const evidence = reply.getByRole("region", { name: "Email thread" });
    const messages = evidence.getByRole("article");
    assert.deepEqual(await messages.locator("h5").allTextContents(), ["From Maya · Nov 25", "From Sam · Nov 25"]);
    assert.equal(await evidence.getByText("Earlier tour details.", { exact: true }).isVisible(), false);
    await messages.nth(1).getByRole("button", { name: "Show earlier text" }).click();
    assert.equal(await evidence.getByText("Earlier tour details.", { exact: true }).isVisible(), true);

    await reply.getByRole("button", { name: "Edit", exact: true }).click();
    const subject = reply.getByRole("textbox", { name: "Subject", exact: true });
    const body = reply.getByRole("textbox", { name: "Message", exact: true });
    await subject.fill("Unsaved sample subject");
    await body.fill("Unsaved sample reply.");
    await reply.getByRole("button", { name: /^(Close review|Back)$/ }).click();
    await reply.waitFor({ state: "detached" });
    await page.goto(new URL(exact, server.origin).href);
    await subject.waitFor();
    assert.equal(await subject.inputValue(), "Unsaved sample subject");
    await page.reload();
    await body.waitFor();
    assert.equal(await body.inputValue(), "Unsaved sample reply.");

    remote.draft = { version: 4, subject: "Revised saved subject", body: "Here is the revised suite plan." };
    remote.cards = [...others, draftCard(4)];
    await page.reload();
    const recovered = reply.getByRole("region", { name: "Your unsaved edit" });
    await recovered.getByText("Unsaved sample reply.", { exact: true }).waitFor();
    assert.equal(await recovered.getByText("Unsaved sample subject", { exact: true }).count(), 1);
    assert.equal(await reply.getByText(remote.draft.body, { exact: true }).count(), 1);
    assert.equal(await body.count(), 0);
  });

const outcome = (state: string, retry = false) => ({
  outcome: state,
  draft_id: replyId,
  version: 3,
  attempt_id: id(78),
  email_activity_id: state === "confirmed_sent" ? id(79) : null,
  failure_reason: state === "failed" ? "Outlook refused the submission." : null,
  retry_eligible: retry,
});

for (const [width, height] of [
  [1440, 900],
  [1280, 640],
  [390, 844],
] as const)
  for (const theme of ["light", "dark"] as const) {
    test(`Home retains waiting work with a full queue and after sending at ${width}x${height} in ${theme}`, async (t) => {
      const snoozed = {
        ...step(5, "Send the sample parking study"),
        tile: "waiting",
        section: "snoozed",
        disposition: "snoozed",
        snoozed_until: "2026-12-01T15:00:00Z",
      };
      const queueCards = Array.from({ length: 5 }, (_, n) => suggestion(50 + n, `Review sample plan ${n + 1}`));
      const remote: HomeFixture = {
        cards: [draftCard(3), ...queueCards, snoozed],
        draft: { version: 3, subject: tourSubject, body: "Here are the sample plans." },
        submit: () => {
          remote.cards = [
            ...queueCards,
            {
              ...draftCard(4),
              tile: "waiting",
              section: "working",
              source_state: "working",
              reply_draft_status: "approved",
              send_outcome: { ...outcome("pending"), version: 4 },
            },
            snoozed,
          ];
          return { draft_id: replyId, status: "approved", version: 4 };
        },
      };
      const page = await openHome(t, remote.cards, remote, { width, height }, theme);
      const queue = page.getByRole("region", { name: "Action Queue", exact: true });
      const waiting = page.getByRole("region", { name: "In motion and waiting", exact: true });
      await t.test("Wake stays visible with the queue folded", async () => {
        assert.ok(await waiting.getByRole("button", { name: "Wake", exact: true }).isVisible());
        const activeCount = await queue.locator("[data-inbox-row]").count();
        assert.equal(activeCount, 4);
      });
      await queue.getByRole("link", { name: replyTitle, exact: true }).click();
      await pane(page, replyTitle).getByRole("button", { name: "Send reply", exact: true }).click();
      const next = pane(page, "Review sample plan 1");
      await next.getByRole("button", { name: /^(Close review|Back)$/ }).click();
      await next.waitFor({ state: "detached" });
      const pending = waiting.getByRole("article").filter({ hasText: replyTitle });
      await pending.getByText("Pending", { exact: true }).waitFor();
      assert.ok(await waiting.getByRole("button", { name: "Wake", exact: true }).isVisible());
      await queue.getByRole("button", { name: /Review all/ }).click();
      const modal = page.getByRole("dialog", { name: "Action Queue" });
      await modal.getByRole("button", { name: "Doc", exact: true }).click();
      await modal.getByRole("button", { name: "All", exact: true }).click();
      await page.keyboard.press("Escape");
      await modal.waitFor({ state: "hidden" });
      assert.ok(await pending.getByText("Pending", { exact: true }).isVisible());
    });

    test(`Home places an engine failed delivery in Action Queue at ${width}x${height} in ${theme}`, async (t) => {
      const failed = {
        ...draftCard(3),
        tile: "reminders",
        source_state: "failed",
        primary_action: "Review delivery",
        reply_draft_status: "failed",
        send_outcome: outcome("failed", true),
      };
      const cards = [failed, step(5, "Check the sample lease")];
      const draft = {
        version: 3,
        subject: tourSubject,
        body: "Here are the sample plans.",
        status: "failed",
        send_outcome: failed.send_outcome,
      };
      const page = await openHome(t, cards, { cards, draft }, { width, height }, theme);
      const queue = page.getByRole("region", { name: "Action Queue", exact: true });
      const moves = page.getByRole("region", { name: "Your Moves", exact: true });
      assert.equal(await moves.getByRole("link", { name: replyTitle, exact: true }).count(), 0);
      await queue.getByRole("button", { name: "Open all ↗", exact: true }).click();
      const modal = page.getByRole("dialog", { name: "Action Queue" });
      await modal.getByRole("button", { name: "Replies", exact: true }).click();
      await modal.getByRole("link", { name: replyTitle, exact: true }).click();
      await pane(page, replyTitle).getByRole("button", { name: "Send again", exact: true }).waitFor();
    });
  }

for (const width of [390, 1440])
  for (const theme of ["light", "dark"] as const)
    test(`Home marks only the confirmed outgoing message in a mixed thread at ${width}px in ${theme}`, async (t) => {
      const title = "Review the tour email";
      const cards = [{ ...suggestion(50, title), suggestions: replyDecisions.slice(1) }];
      const outgoing = {
        activity_id: id(79),
        happened_at: "2026-11-25T15:30:00Z",
        sender_name: "Joe",
        body: "The tour is confirmed.",
        folded: null,
        send_outcome: outcome("confirmed_sent"),
      };
      const neighbor = {
        activity_id: id(92),
        happened_at: "2026-11-25T15:00:00Z",
        sender_name: "Sam Example",
        body: "Could we visit the larger suite?",
        folded: null,
      };
      const page = await openHome(t, cards, { cards, thread: [neighbor, outgoing] }, { width, height: 900 }, theme);
      await page.getByRole("link", { name: title, exact: true }).click();
      const evidence = pane(page, title).getByRole("region", { name: "Email thread" });
      const messages = evidence.getByRole("article");
      await evidence.getByText(outgoing.body, { exact: true }).waitFor();

      const confirmed = messages.filter({ hasText: outgoing.body });
      const unmarked = messages.filter({ hasText: neighbor.body });
      assert.equal(await messages.count(), 2);
      assert.ok(
        await confirmed.getByText("Confirmed sent", { exact: true }).isVisible(),
        "Outgoing message has no confirmation badge",
      );
      assert.match(await confirmed.ariaSnapshot(), /text: Confirmed sent/);
      assert.doesNotMatch(await unmarked.ariaSnapshot(), /Confirmed sent|Pending|Failed/);
    });

for (const width of [390, 1440])
  for (const theme of ["light", "dark"] as const)
    test(`Home shows exact reply recovery and preserves reapproval evidence at ${width}px in ${theme}`, async (t) => {
      const fallbackTitle = "Review another message";
      const fallback = {
        ...suggestion(50, fallbackTitle),
        suggestions: replyDecisions,
        fallback_reply_draft: {
          id: replyId,
          version: "3",
          status: "sent",
          source_activity_id: id(92),
          send_outcome: outcome("pending"),
        },
      };
      const failed = {
        ...draftCard(3),
        source_state: "failed",
        reply_draft_status: "failed",
        send_outcome: outcome("failed"),
      };
      const draft = { version: 3, subject: tourSubject, body: "Saved sample reply." };
      const submissions: Record<string, unknown>[] = [];
      const remote: HomeFixture = {
        cards: [fallback],
        draft: { ...draft, status: "sent", send_outcome: outcome("pending") },
        submit: (args) => {
          submissions.push(args);
          return { draft_id: replyId, status: "approved", version: 4 };
        },
      };
      const page = await openHome(t, remote.cards, remote, { width, height: 900 }, theme);
      const row = page.locator("[data-inbox-row]", { hasText: fallbackTitle });
      await row.getByText("Pending", { exact: true }).waitFor();
      await row.getByRole("link", { name: fallbackTitle }).click();
      const mixed = pane(page, fallbackTitle);
      await mixed.getByText("Pending", { exact: true }).waitFor();
      await mixed.getByText("Your reply to Sam", { exact: true }).waitFor();

      remote.cards = [failed];
      remote.draft = { ...draft, status: "failed", send_outcome: outcome("failed") };
      await page.goto(new URL("/?mode=live", server.origin).href);
      const failedRow = page.locator("[data-inbox-row]", { hasText: replyTitle });
      await failedRow.getByText("Failed", { exact: true }).waitFor();
      await failedRow.getByRole("link", { name: replyTitle }).click();
      const review = pane(page, replyTitle);
      await review.getByText("Outlook refused the submission.", { exact: true }).waitFor();
      assert.equal(await review.getByRole("button", { name: "Send again", exact: true }).count(), 0);

      remote.cards = [{ ...failed, send_outcome: outcome("failed", true) }];
      remote.draft = { ...draft, status: "failed", send_outcome: outcome("failed", true) };
      const retries: unknown[] = [];
      remote.retry = ({ id: draftId, ...args }) => {
        assert.equal(draftId, replyId);
        retries.push(args);
        remote.cards = [
          { ...draftCard(4), source_state: "working", send_outcome: { ...outcome("pending"), version: 4 } },
        ];
        return { draft_id: replyId, status: "approved", version: 4, attempt_id: args.attempt_id };
      };
      await page.reload();
      await failedRow.getByRole("link", { name: replyTitle }).click();
      const retry = review.getByRole("button", { name: "Send again", exact: true });
      await retry.evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
      });
      await page.getByText("Pending", { exact: true }).first().waitFor();
      assert.equal(retries.length, 1);
      assert.deepEqual(retries[0], {
        version: 3,
        previous_attempt_id: id(78),
        attempt_id: assertUuid(retries[0], "attempt_id"),
        idempotency_key: assertUuid(retries[0], "idempotency_key"),
      });

      remote.cards = [
        {
          ...draftCard(3),
          review_required: true,
          suggestions: [...replyDecisions, { id: id(403) }],
        },
      ];
      remote.draft = {
        ...draft,
        status: "approved",
        review_required: true,
        review_activity_id: id(93),
        review_block: {
          reason: "newer_partner_reply",
          review_activity_id: id(93),
          review_body: "I have already answered the tour question.",
          review_happened_at: "2026-11-25T15:30:00Z",
        },
      };
      await page.goto(new URL("/?mode=live", server.origin).href);
      await page.getByRole("link", { name: replyTitle }).click();
      await review.getByText("I have already answered the tour question.", { exact: true }).waitFor();
      await review.getByRole("button", { name: "Edit", exact: true }).click();
      const body = review.getByRole("textbox", { name: "Message", exact: true });
      await body.fill("Updated after seeing the other reply.");
      await review.getByRole("button", { name: "See it", exact: true }).click();
      assert.equal(await body.inputValue(), "Updated after seeing the other reply.");
      await review.getByLabel("Due date", { exact: true }).fill("2026-11-30");
      assert.equal(await body.inputValue(), "Updated after seeing the other reply.");
      assert.equal(submissions.length, 0);
      await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url().endsWith("/mcp") &&
            response.request().postData()?.includes("submit-engine-home-draft") === true,
        ),
        review.getByRole("button", { name: "Send reply", exact: true }).click(),
      ]);
      assert.equal(submissions[0]?.review_activity_id, id(93));
      assert.equal(submissions[0]?.body, "Updated after seeing the other reply.");
      assert.equal(submissions[0]?.delivery_contract, "managed");
    });

function assertUuid(request: unknown, key: string) {
  assert.ok(request && typeof request === "object");
  const value = Object.getOwnPropertyDescriptor(request, key)?.value;
  assert.match(String(value), /^[a-f0-9-]{36}$/);
  return String(value);
}

test("Home keeps private delivery details out of Cover and shows confirmation on the exact review", async (t) => {
  const confirmed = {
    ...draftCard(3),
    source_state: "done",
    section: "done",
    reply_draft_status: "sent",
    send_outcome: outcome("confirmed_sent"),
  };
  const draft = {
    version: 3,
    subject: tourSubject,
    body: "Private sample delivery.",
    status: "sent",
    send_outcome: outcome("confirmed_sent"),
  };
  const cards = [step(5, "Check a shared sample"), confirmed];
  const page = await openHome(t, cards, { cards, draft });
  const grouped = (items: Card[]) => ({ count: items.length, items });
  await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6&cover=other", (route) =>
    route.fulfill({
      json: {
        ok: true,
        schema_version: "home-inbox.v6",
        cover: { user_id: id(10), name: "Dell" },
        reminders: grouped([]),
        inbox: grouped([confirmed]),
        waiting: grouped([]),
      },
    }),
  );
  let exactCoverReads = 0;
  await page.route("**/api/engine/home/cards/*?cover=other", (route) => {
    exactCoverReads += 1;
    return route.fulfill({ json: confirmed });
  });
  await page.getByRole("button", { name: "Cover Dell" }).click();
  const cover = page.getByRole("region", { name: "Covered Home" });
  await cover.getByText("No shared steps to cover.").waitFor();
  assert.equal(await cover.getByText("Confirmed sent", { exact: true }).count(), 0);
  await page.goto(new URL(`/?mode=live&cover=other&card=${encodeURIComponent(confirmed.item_id)}`, server.origin).href);
  await cover.getByText("This shared step is unavailable.").waitFor();
  assert.equal(exactCoverReads, 0);
  assert.equal(await cover.getByText(draft.body, { exact: true }).count(), 0);

  await page.goto(new URL(`/inbox/card/${encodeURIComponent(confirmed.item_id)}?mode=live`, server.origin).href);
  const exact = pane(page, replyTitle);
  await exact.getByText("Confirmed sent", { exact: true }).waitFor();
  await exact.getByText(draft.body, { exact: true }).waitFor();
  assert.equal(await exact.getByRole("button", { name: "Send again", exact: true }).count(), 0);
});

test("A live stale-reply refusal keeps the local edit and cannot approve unseen evidence", async (t) => {
  const submissions: Record<string, unknown>[] = [];
  const cards = [draftCard(3)];
  const remote: HomeFixture = {
    cards,
    draft: { version: 3, subject: tourSubject, body: "Saved sample reply." },
    submit: (args) => {
      submissions.push(args);
      return {
        error: "draft_changed",
        version: 3,
        reason: "newer_partner_reply",
        review_activity_id: id(93),
        review_happened_at: "2026-11-25T15:30:00Z",
      };
    },
  };
  const page = await openHome(t, cards, remote);
  await page.getByRole("link", { name: replyTitle }).click();
  const review = pane(page, replyTitle);
  await review.getByRole("button", { name: "Edit", exact: true }).click();
  const body = review.getByRole("textbox", { name: "Message", exact: true });
  await body.fill("Unsaved sample reply.");
  const send = review.getByRole("button", { name: "Send reply", exact: true });
  await send.click();
  await review.getByText("The evidence needed to send this reply is unavailable.").waitFor();
  assert.equal(await body.inputValue(), "Unsaved sample reply.");
  assert.equal(await review.getByRole("button", { name: "See it", exact: true }).count(), 0);
  assert.equal(await send.isDisabled(), true);
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0]?.review_activity_id, undefined);
});

for (const primary of [true, false]) {
  test(`Home sweep opens only the released ${primary ? "primary" : "secondary"} proposal`, async (t) => {
    const first = suggestion(51, "First sample proposal");
    const second = suggestion(52, "Second sample proposal");
    const selected = primary ? first : second;
    const cards = [
      {
        ...first,
        suggestions: [{ id: id(51) }, { id: id(52) }],
        merged_source_ids: [id(51), id(52)],
      },
    ];
    const page = await openHome(t, cards, {
      cards,
      attentionSweep: {
        scheduled_at: "2026-11-25T14:00:00Z",
        label: "Sweep",
        item_count: 1,
        item_ids: [selected.item_id],
      },
    });
    await page.getByText(/Sweep · 8:00 AM Central/).click();
    const link = page
      .locator("details")
      .filter({ hasText: /Sweep · 8:00 AM Central/ })
      .getByRole("link", { name: primary ? "First sample proposal" : "Open proposal", exact: true });
    const path = await link.getAttribute("href");
    assert.ok(path);
    assert.equal(new URL(path, server.origin).pathname, `/inbox/card/${encodeURIComponent(selected.item_id)}`);
    const reads: string[] = [];
    page.on("request", (request) => {
      if (!request.url().endsWith("/mcp")) return;
      const { params } = request.postDataJSON();
      if (params.name === "read-engine-home-proposal") reads.push(params.arguments.id);
    });
    const destination = new URL(path, server.origin);
    await page.route(destination.href, async (route) => {
      destination.searchParams.set("mode", "live");
      await route.fulfill({ status: 302, headers: { location: destination.href } });
    });
    await link.click();
    await page.getByRole("button", { name: "Accept", exact: true }).waitFor();
    assert.deepEqual(reads, [id(primary ? 51 : 52)]);
  });
}

test("Home opens the decisions for a deal-targeted call handoff alongside ordinary work", async (t) => {
  const proposal = id(83);
  const target = { kind: "deal", id: id(99) };
  const open_url = `/api/engine/proposals/${proposal}`;
  const ask = {
    ...suggestion(82, "Sample proposal handoff"),
    item_id: `partner_ask:${id(82)}`,
    card_id: `partner_ask:${id(82)}`,
    kind: "partner_ask",
    source_type: "notification",
    kind_label: "Update",
    open_url,
    partner_ask: {
      id: id(82),
      author_id: id(6),
      recipient_id: id(7),
      target,
      source: { kind: "proposal", proposal_id: proposal },
      first_read_at: null,
      resolution: null,
      destination: { target, proposal_id: proposal, open_url },
    },
  };
  const page = await openHome(t, [ask, step(81, "Ordinary sample reminder")]);
  await page.getByText("Ordinary sample reminder", { exact: true }).waitFor();
  await page.getByRole("link", { name: "Sample proposal handoff" }).click();
  const exactCard = {
    ...suggestion(83, "Sample call proposal"),
    source_type: "capture_session",
    kind_label: "Call",
    suggestions: [{ id: proposal, kind: "log_call" }],
  };
  await page.route("**/mcp", (route) => {
    const call = route.request().postDataJSON();
    let result: unknown;
    if (call.params.name === "read-engine-home-card" && call.params.arguments.item_id === exactCard.item_id)
      result = exactCard;
    else if (call.params.name === "read-engine-home-proposal" && call.params.arguments.id === proposal)
      result = { proposal_id: proposal, kind: "log_call", deal_id: target.id, evidence: "Sample call notes." };
    else return route.fallback();
    return route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
    });
  });
  const link = page.getByRole("link", { name: "Open proposal" });
  const exact = `/inbox/card/${encodeURIComponent(exactCard.item_id)}?exact=1`;
  assert.equal(await link.getAttribute("href"), exact);
  const destination = new URL(exact, server.origin);
  await page.route(destination.href, async (route) => {
    destination.searchParams.set("mode", "live");
    await route.fulfill({ status: 302, headers: { location: destination.href } });
  });
  await link.click();
  const call = page.getByRole("region", { name: "Log a call", exact: true });
  await call.getByRole("button", { name: "Accept", exact: true }).waitFor();
  await call.getByRole("button", { name: "Drop", exact: true }).waitFor();
});
