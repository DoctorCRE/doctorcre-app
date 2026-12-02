import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Locator, WebSocketRoute } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";

const dealId = "00000000-0000-4000-8000-000000000021";
const stepId = "00000000-0000-4000-8000-000000000022";
const dateId = "00000000-0000-4000-8000-000000000023";
const suggestionId = "00000000-0000-4000-8000-000000000024";
const filingId = "00000000-0000-4000-8000-000000000026";
const email = {
  activity_id: "00000000-0000-4000-8000-000000000027",
  sender_name: "Example Broker",
  subject: "Revised floor plan",
  happened_at: "2026-11-30T15:00:00Z",
};
const emailBody = "The updated floor plan includes the new exam room.";
const filingTitle = "File the floor plan email";
const filingHolder = {
  proposal_id: filingId,
  user_id: "00000000-0000-4000-8000-000000000030",
  display_name: "Example Partner",
  routing_revision: "1",
};
const otherFilingId = "00000000-0000-4000-8000-000000000028";
const otherEmail = { ...email, activity_id: "00000000-0000-4000-8000-000000000029", subject: "Parking plan" };
const otherBody = "The parking plan shows two reserved spaces.";
const otherFilingTitle = "File the parking plan email";
const name = "Example Dental Relocation";
const client = "Example Dental";
const initialStep = "Review the floor plan";
const nextStep = "Send the revised floor plan";
const draft = "Keep this unsent edit";
const immediate = { timeout: 2500 };
const boardPosition = 140;

async function scrollBoard(scroller: Locator) {
  await expect
    .poll(() =>
      scroller.evaluate((node, position) => {
        node.scrollTop = position;
        return node.scrollTop;
      }, boardPosition),
    )
    .toBe(boardPosition);
}

async function openDeals(
  t: TestContext,
  query = "",
  { viewport = { width: 1440, height: 800 }, suggestFromEmail = false } = {},
) {
  const data = { phase: "research", step: initialStep, date: "", attention: "", pendingAsk: false };
  const counts = { board: 0, detail: 0, concurrentBoard: 0 };
  const emailReads: string[] = [];
  const otherEmailReady = Promise.withResolvers<void>();
  let boardPending = 0;
  let heldBoard: PromiseWithResolvers<void> | undefined;
  const deal = () => ({
    id: dealId,
    deal_id: dealId,
    name,
    client_id: "00000000-0000-4000-8000-000000000025",
    client_name: client,
    phase: data.phase,
    owner: "joe",
    seen: 1,
    operating_state: "active",
    attention: data.attention ? { reason: data.attention } : null,
  });
  const step = () => ({
    id: data.step === initialStep ? "00000000-0000-4000-8000-000000000020" : stepId,
    owner: "dell",
    description: data.step,
    status: "open",
    change_id: 1,
  });
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: {
        async fetch(request: Request) {
          const { pathname } = new URL(request.url);
          if (pathname === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
          if (pathname.endsWith("/prospects")) return Response.json({ count: 0, prospects: [] });
          if (pathname === "/api/engine/deals") {
            const snapshot = { ...deal(), open_actions: [step()] };
            counts.board++;
            counts.concurrentBoard = Math.max(counts.concurrentBoard, ++boardPending);
            await heldBoard?.promise;
            boardPending--;
            return Response.json({
              schema_version: "local-deals-board.v2",
              actor: "joe",
              deals: [
                snapshot,
                ...Array.from({ length: 18 }, (_, index) => ({
                  ...snapshot,
                  id: `sample-${index}`,
                  name: `Example Practice ${index + 1}`,
                  phase: "research",
                })),
              ],
              closed_deals: [],
              lost_deals: [],
            });
          }
          if ([`/api/engine/proposals/${suggestionId}`, `/api/engine/proposals/${filingId}`].includes(pathname)) {
            emailReads.push(pathname);
            return Response.json({
              thread: [{ ...email, body: emailBody }],
              ...(data.pendingAsk &&
                pathname.endsWith(filingId) && {
                  proposal_id: filingId,
                  ball_user_id: filingHolder.user_id,
                  routing_revision: filingHolder.routing_revision,
                  partner_ask_id: "00000000-0000-4000-8000-000000000031",
                }),
            });
          }
          if (pathname === `/api/engine/proposals/${otherFilingId}`) {
            emailReads.push(pathname);
            await otherEmailReady.promise;
            return Response.json({ thread: [{ ...otherEmail, body: otherBody }] });
          }
          if (pathname === `/api/engine/deals/${dealId}`) {
            counts.detail++;
            return Response.json({
              ...deal(),
              next_actions: [step()],
              critical_dates: data.date ? [{ id: dateId, kind: "lease_end", due_on: data.date, status: "open" }] : [],
              email_follow_ups: suggestFromEmail
                ? [
                    { proposal_id: suggestionId, kind: "next_step", title: nextStep, what: nextStep, email },
                    {
                      proposal_id: filingId,
                      kind: "file_to_deal",
                      title: filingTitle,
                      email,
                      ball_user_id: filingHolder.user_id,
                    },
                    { proposal_id: otherFilingId, kind: "file_to_deal", title: otherFilingTitle, email: otherEmail },
                  ]
                : [],
              workflow_suggestions: [{ proposal_id: suggestionId, what: nextStep, due_on: "2027-03-31" }],
              ...(data.pendingAsk && { proposal_ball_holders: [filingHolder] }),
            });
          }
          return new Response(null, { status: 404 });
        },
      },
    },
  });
  t.after(async () => {
    heldBoard?.resolve();
    otherEmailReady.resolve();
    await server.close();
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  const connected = Promise.withResolvers<WebSocketRoute>();
  const sockets: WebSocketRoute[] = [];
  const closed = new Set<WebSocketRoute>();
  const heartbeat = Promise.withResolvers<void>();
  await page.routeWebSocket(/\/api\/engine\/live(?:\?|$)/, (socket) => {
    sockets.push(socket);
    socket.onClose(async (code = 1000, reason = "") => {
      if (closed.has(socket)) return;
      closed.add(socket);
      await socket.close({ code, reason });
    });
    socket.onMessage((message) => {
      if (message === "ping") {
        socket.send("pong");
        heartbeat.resolve();
      }
    });
    connected.resolve(socket);
  });
  await page.goto(`${server.origin}/deals?mode=live${query}`);
  const socket = await connected.promise;
  socket.send(JSON.stringify({ type: "hello", epoch: "synthetic", seq: 0 }));
  let seq = 0;
  return {
    page,
    data,
    counts,
    emailReads,
    releaseOtherEmail: otherEmailReady.resolve,
    sockets,
    closed,
    heartbeat: heartbeat.promise,
    holdBoard() {
      heldBoard = Promise.withResolvers<void>();
      return () => {
        heldBoard?.resolve();
        heldBoard = undefined;
      };
    },
    notice(topic: "deal" | "next_step" | "critical_date", id: string) {
      socket.send(JSON.stringify({ type: "notice", topic, id, seq: ++seq, version: seq + 1 }));
    },
  };
}

test("Deals board moves a card and refreshes attention from live notices while a dialog is open", async (t) => {
  const { page, data, notice } = await openDeals(t);
  const research = page.locator('.kanban-column[data-column="research"]');
  await expect(research.getByRole("button", { name, exact: true })).toBeVisible();
  await page.locator("#addDealOpen").click();
  const input = page.getByLabel("Deal name", { exact: true });
  await input.fill(draft);
  await scrollBoard(research);
  data.phase = "legal";
  notice("deal", dealId);
  const moved = page.locator(`.kanban-column[data-column="legal"] [data-id="${dealId}"]`);
  await expect(moved).toBeVisible(immediate);
  assert.equal(await research.evaluate((column) => column.scrollTop), boardPosition);
  data.attention = "A next step is late.";
  notice("next_step", stepId);
  await expect(moved.getByRole("button", { name: /needs attention/i })).toBeVisible(immediate);
  data.attention = "";
  notice("critical_date", dateId);
  await expect(moved.getByRole("button", { name: /needs attention/i })).toHaveCount(0, immediate);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(draft);
});

test("a matching saved step leaves the open suggestion draft and keyboard selection intact", async (t) => {
  const { page, data, notice } = await openDeals(t, `&deal=${dealId}`);
  const suggestion = page.getByRole("listitem", { name: nextStep });
  await suggestion.getByRole("button", { name: "Edit" }).click();
  const date = suggestion.getByLabel("Due date", { exact: true });
  await date.fill("2027-04-01");
  const wording = suggestion.getByLabel("Next step");
  await wording.fill(draft);
  await wording.evaluate((input: HTMLInputElement) => input.setSelectionRange(2, 8, "backward"));

  data.step = nextStep;
  notice("next_step", stepId);
  const saved = page.getByRole("list", { name: "Open steps" });
  await expect(saved).toContainText(nextStep, immediate);
  await expect(wording).toHaveValue(draft, immediate);
  await expect(date).toHaveValue("2027-04-01");
  await expect(wording).toBeFocused();
  assert.deepEqual(
    await wording.evaluate((input: HTMLInputElement) => [
      input.selectionStart,
      input.selectionEnd,
      input.selectionDirection,
    ]),
    [2, 8, "backward"],
  );

  await suggestion.getByRole("button", { name: "Accept" }).click();
  await expect(page.getByText("This suggestion changed while you were editing.", { exact: true })).toBeVisible();
  await wording.focus();
  await page.keyboard.press("Escape");
  await expect(suggestion).toHaveCount(0, immediate);
  await expect(saved).toContainText(nextStep);
});

test("canceling a deferred suggestion edit loads the remaining filing suggestion's email", async (t) => {
  const { page, data, notice, emailReads, releaseOtherEmail } = await openDeals(t, `&deal=${dealId}`, {
    suggestFromEmail: true,
  });
  const suggestion = page.getByRole("listitem", { name: nextStep });
  const filing = page.getByRole("listitem", { name: filingTitle });
  const other = page.getByRole("listitem", { name: otherFilingTitle });
  await expect(suggestion.getByText(emailBody)).toBeVisible();
  await expect(filing.getByText(emailBody)).toHaveCount(0);
  await suggestion.getByRole("button", { name: "Edit" }).click();
  await suggestion.getByLabel("Next step").fill(draft);

  data.step = nextStep;
  notice("next_step", stepId);
  await expect(page.getByRole("list", { name: "Open steps" })).toContainText(nextStep, immediate);
  releaseOtherEmail();
  await expect(other.getByText(otherBody)).toBeVisible(immediate);
  await suggestion.getByRole("button", { name: "Cancel" }).click();

  await expect(suggestion).toHaveCount(0, immediate);
  await expect(filing.getByText(emailBody)).toBeVisible(immediate);
  await expect(other.getByText(otherBody)).toBeVisible();
  assert.deepEqual(
    emailReads.sort(),
    [suggestionId, filingId, otherFilingId].map((id) => `/api/engine/proposals/${id}`),
  );
});

test("canceling a deferred edit shows the remaining suggestion's pending handoff", async (t) => {
  const { page, data, notice, releaseOtherEmail } = await openDeals(t, `&deal=${dealId}`, { suggestFromEmail: true });
  releaseOtherEmail();
  const suggestion = page.getByRole("listitem", { name: nextStep });
  await suggestion.getByRole("button", { name: "Edit" }).click();
  data.step = nextStep;
  data.pendingAsk = true;
  notice("next_step", stepId);
  await expect(page.getByRole("list", { name: "Open steps" })).toContainText(nextStep, immediate);
  await suggestion.getByRole("button", { name: "Cancel" }).click();
  const filing = page.getByRole("listitem", { name: filingTitle });
  await expect(filing.getByText("With Example Partner", { exact: true })).toBeVisible(immediate);
  await expect(filing.getByText("Pending partner ask", { exact: true })).toBeVisible(immediate);
});

test("a saved next step keeps keyboard focus on the unchanged client link", async (t) => {
  const { page, data, notice } = await openDeals(t, `&deal=${dealId}`);
  const link = page.locator("#workspaceFacts").getByRole("link", { name: client, exact: true });
  await link.focus();
  data.step = nextStep;
  notice("next_step", stepId);
  await expect(page.getByRole("list", { name: "Open steps" })).toContainText(nextStep, immediate);
  await expect(link).toBeFocused(immediate);
});

test("the first live critical date keeps keyboard focus on Add date", async (t) => {
  const { page, data, notice } = await openDeals(t, `&deal=${dealId}`);
  const addDate = page.getByRole("button", { name: "Add date" });
  await addDate.focus();
  data.date = "2027-03-31";
  notice("critical_date", dateId);
  await expect(page.getByRole("button", { name: "Lease expiration" })).toBeVisible(immediate);
  await expect(addDate).toBeFocused(immediate);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Add critical date" })).toBeVisible();
});

test("a Deals reconnect resumes the cursor and rereads the board and open deal on reset", async (t) => {
  const { page, data, sockets, notice } = await openDeals(t, `&deal=${dealId}`);
  const facts = page.locator("#workspaceFacts");
  await expect(facts).toContainText("Research");
  data.phase = "legal";
  notice("deal", dealId);
  await expect(facts).toContainText("Legal", immediate);
  await expect(page.locator(`.kanban-column[data-column="legal"] [data-id="${dealId}"]`)).toHaveCount(1, immediate);

  const first = sockets[0];
  assert.ok(first);
  await page.clock.install();
  await first.close({ code: 4000 });
  data.phase = "closing";
  await page.clock.fastForward(1500);
  await expect.poll(() => sockets.length).toBe(2);
  const socket = sockets[1];
  assert.ok(socket);
  assert.equal(new URL(socket.url()).searchParams.get("after"), "synthetic:1");
  await expect(facts).toContainText("Legal");
  socket.send(JSON.stringify({ type: "reset", epoch: "restored", seq: 3 }));
  await expect(facts).toContainText("Closing", immediate);
  await expect(page.locator(`.kanban-column[data-column="closing"] [data-id="${dealId}"]`)).toHaveCount(1, immediate);
});

test("Deals tears down live reads on a non-persisted page exit", async (t) => {
  const { page, data, counts, sockets, closed, heartbeat, notice } = await openDeals(t, `&deal=${dealId}`);
  await page.clock.install();
  data.phase = "legal";
  notice("deal", dealId);
  const facts = page.locator("#workspaceFacts");
  await expect(facts).toContainText("Legal", immediate);
  await expect(page.locator(`.kanban-column[data-column="legal"] [data-id="${dealId}"]`)).toHaveCount(1, immediate);
  const { board, detail } = counts;
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
  await expect.poll(() => closed.size).toBe(1);

  // Wake the shared channel in the old document to check that Deals itself unsubscribed.
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow")));
  await expect.poll(() => sockets.length).toBe(2);
  const socket = sockets[1];
  assert.ok(socket);
  data.phase = "closing";
  socket.send(JSON.stringify({ type: "reset", epoch: "restored", seq: 3 }));
  await page.evaluate(() => undefined);
  await page.clock.fastForward(30_000);
  await heartbeat;
  assert.equal(counts.board, board);
  assert.equal(counts.detail, detail);
});

test("Deals List refreshes each topic and coalesces notices during a board read", async (t) => {
  const { page, data, counts, holdBoard, notice } = await openDeals(t, "&view=list");
  const row = page.locator(`.deal-row[data-id="${dealId}"]`);
  await expect(row).toContainText(initialStep);
  const list = page.locator("#kanban");
  await scrollBoard(list);
  data.phase = "legal";
  notice("deal", dealId);
  await expect(page.locator('.deal-list-phase[data-column="legal"]').locator(row)).toBeVisible(immediate);
  assert.equal(await list.evaluate((main) => main.scrollTop), boardPosition);

  const started = counts.board;
  const release = holdBoard();
  data.step = nextStep;
  notice("next_step", stepId);
  try {
    await expect.poll(() => counts.board, immediate).toBe(started + 1);
    data.attention = "A critical date is near.";
    notice("critical_date", dateId);
    notice("critical_date", dateId);
    await page.evaluate(() => undefined);
  } finally {
    release();
  }
  await expect(row).toContainText(nextStep, immediate);
  await expect(row).toContainText("Needs attention", immediate);
  assert.equal(counts.board, started + 2);
  assert.equal(counts.concurrentBoard, 1);
});

test("an open deal refreshes phase, new steps and dates while keeping the selected tab and unsent input", async (t) => {
  const { page, data, counts, notice } = await openDeals(t, `&deal=${dealId}`);
  const notes = page.locator("#overviewNoteForm textarea");
  await notes.fill(draft);
  const activity = page.getByRole("tab", { name: "Activity" });
  await activity.click();
  const started = counts.detail;
  data.phase = "legal";
  notice("deal", "another-deal");
  await expect(page.locator(`.kanban-column[data-column="legal"] [data-id="${dealId}"]`)).toHaveCount(1, immediate);
  await expect(page.locator("#workspaceFacts")).toContainText("Research");
  notice("deal", dealId);
  await expect(page.locator("#workspaceFacts")).toContainText("Legal", immediate);
  await expect(activity).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Overview" }).click();
  await expect(notes).toHaveValue(draft);
  data.step = nextStep;
  data.attention = "A next step is late.";
  notice("next_step", stepId);
  await expect(page.getByRole("list", { name: "Open steps" })).toContainText(nextStep, immediate);
  await expect(page.getByRole("region", { name: "Next steps" })).toContainText("A next step is late.", immediate);
  await page.getByRole("button", { name: "Add date" }).click();
  const dialog = page.getByRole("dialog", { name: "Add critical date" });
  const source = dialog.getByLabel("Where did this date come from?");
  await source.fill(draft);
  data.date = "2027-03-31";
  notice("critical_date", dateId);
  await expect(page.getByRole("button", { name: "Lease expiration" })).toBeVisible(immediate);
  await expect(dialog).toBeVisible();
  await expect(source).toHaveValue(draft);
  await expect(source).toBeFocused();
  assert.equal(counts.detail, started + 3);
});

test("a live phase move keeps the open deal's path scroll position on a phone", async (t) => {
  const { page, data, notice } = await openDeals(t, `&deal=${dealId}`, { viewport: { width: 390, height: 844 } });
  const path = page.locator(".deal-path");
  const current = path.locator("[aria-current=step]");
  await expect(current).toContainText("Research");
  data.phase = "legal";
  notice("deal", dealId);
  await expect(current).toContainText("Legal", immediate);
  const position = await path.evaluate((node) => {
    node.scrollLeft = node.scrollWidth;
    return node.scrollLeft;
  });
  assert.ok(position > 0);
  data.phase = "due_diligence";
  notice("deal", dealId);
  await expect(current).toContainText("Due Diligence", immediate);
  assert.equal(await path.evaluate((node) => node.scrollLeft), position);
});
