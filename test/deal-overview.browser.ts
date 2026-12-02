import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Locator } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import worker from "../src/worker.js";
import { chromium } from "./browser-harness.mjs";
import { ownedServer } from "./fixture-probe.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.mjs";

const shots = "out/test-artifacts/deal-overview";
await mkdir(shots, { recursive: true });
const laptops = [
  [1280, 720],
  [1440, 779],
] as const;
const dealId = "00000000-0000-4000-8000-00000000d150";
const otherDealId = "00000000-0000-4000-8000-00000000d151";
const proposedId = "00000000-0000-4000-8000-00000000da01";
const confirmedId = "00000000-0000-4000-8000-00000000da02";
const lateId = "00000000-0000-4000-8000-00000000da03";
const soonId = "00000000-0000-4000-8000-00000000da04";
const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
const instruction =
  "Ask the listing agent for the revised floor plan, the parking count and the signage rules. ".repeat(3);

const step = (n: number, owner: string, description: string, due_on: string, extra = {}) => ({
  id: `00000000-0000-4000-8000-00000000a00${n}`,
  owner,
  description,
  due_on,
  status: "open",
  change_id: 3,
  set_by: owner === "joe" ? "Joe" : "Dell",
  set_at: "2026-11-20T15:00:00Z",
  ...extra,
});

const pastTour = {
  id: "00000000-0000-4000-8000-00000000c001",
  activity_id: "00000000-0000-4000-8000-00000000c002",
  happened_at: "2026-11-21T02:30:00Z",
  properties: [
    { property_id: "00000000-0000-4000-8000-00000000c003", address: "100 Example Way", name: "Example Plaza" },
    { property_id: "00000000-0000-4000-8000-00000000c004", address: "200 Sample Road", name: null },
  ],
};

type CriticalDate = { id: string; kind: string; due_on: string; status: string; note?: string; source?: string };
const fourDates = (): CriticalDate[] => [
  { id: proposedId, kind: "other", due_on: "2029-03-31", status: "proposed", note: "Read from the example lease" },
  { id: confirmedId, kind: "lease_end", due_on: "2030-06-30", status: "open", source: "Example lease, page 2" },
  { id: soonId, kind: "due_diligence", due_on: "2026-11-30", status: "open" },
  { id: lateId, kind: "loi_expiry", due_on: "2026-11-23", status: "open" },
];
const kinds = [
  "loi_expiry",
  "due_diligence",
  "lease_end",
  "rent_start",
  "option_notice",
  "phase_effective_date",
  "other",
];
const days = ["2026-11-23", "2026-11-25", "2026-11-28", "2026-12-04", "2027-01-15", "2027-06-30", "2028-02-29"];
const twelveDates = (): CriticalDate[] =>
  kinds
    .flatMap((kind, n) => days.slice(n, n + 2).map((due_on) => ({ kind, due_on })))
    .slice(0, 12)
    .map((date, n) => ({
      ...date,
      id: `00000000-0000-4000-8000-00000000db${String(n).padStart(2, "0")}`,
      status: n % 3 ? "open" : "proposed",
    }));

async function openDeal(
  t: TestContext,
  width: number,
  height: number,
  planned: { id: string; planned_on: string }[] = [],
  dates = fourDates(),
  extra: {
    thread?: Record<string, unknown>[];
    rejectNote?: () => Promise<Response | undefined>;
    [fact: string]: unknown;
  } = {},
  { engineSignIn = false, theme }: { engineSignIn?: boolean; theme?: "light" | "dark" } = {},
  tourFixture?: { actor(): string; respond(request: Request): Promise<Response | undefined> },
) {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      ...(engineSignIn && { PARTNER_SIGN_IN: "engine", PARTNER_APP: { fetch: partnerFetch } }),
      CARR: { fetch: async () => Response.json(session) },
      ENGINE_ROUTING: { get: async () => "on" },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width, height } });
  t.after(async () => {
    try {
      await page.unrouteAll({ behavior: "ignoreErrors" });
    } finally {
      await browser.close();
    }
  });
  if (theme) {
    await page.addInitScript((theme) => {
      localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
    }, theme);
  }
  await page.clock.setFixedTime(new Date("2026-11-25T17:00:00Z"));
  const writes: [string, unknown][] = [];
  const noteTargets: unknown[] = [];
  const { thread = [], rejectNote, ...facts } = extra;
  const notes = [...thread];
  let ownStep = {
    ...step(1, "joe", "Tour the three shortlisted suites", "2026-11-27"),
    display_title: "Tour the shortlisted suites",
    display_instruction: instruction,
    repeat_cadence: null,
  };
  const deal = () => ({
    id: dealId,
    deal_id: dealId,
    name: "Example Cedar Dental Relocation",
    client_name: "Example Cedar Dental",
    client_id: "00000000-0000-4000-8000-00000000c150",
    phase: "site_selection",
    owner: "joe",
    seen: 4 + writes.length,
    kind: "lease",
    reason: "relocation",
    market: "Example City",
    client_portal_url: "https://example.com/portal/cedar",
    next_deal_saves: true,
    next_actions: [
      ownStep,
      step(2, "dell", "Send the client the market survey", "2026-11-30", { display_instruction: instruction }),
      step(3, "dell", "Call the landlord about the second floor", "2026-12-02"),
    ],
    critical_dates: dates,
    vendors: [],
    email_follow_ups: [],
    correspondence: [
      {
        kind: "email",
        activity_id: "00000000-0000-4000-8000-00000000e001",
        subject: "Example suite floor plan",
        sender_name: "Example Broker",
        happened_at: "2026-11-24T15:00:00Z",
      },
    ],
    documents: [{ id: "00000000-0000-4000-8000-00000000f001", name: "Example lease.pdf", version: 1 }],
    thread: notes,
    ...facts,
  });
  const otherDeal = () => ({
    ...deal(),
    id: otherDealId,
    deal_id: otherDealId,
    name: "Example Maple Practice",
    thread: [],
    correspondence: [],
  });
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ...(engineSignIn && { PARTNER_SIGN_IN: "engine", PARTNER_APP: { fetch: partnerFetch } }),
    ENGINE_ROUTING: { get: async () => "on" },
    CARR: { fetch: async () => Response.json(session) },
    ENGINE: {
      fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        const decided = /^\/api\/engine\/critical-dates\/([^/]+)\/(confirm|resolve)$/.exec(path);
        if (request.method === "POST" && decided) {
          const { idempotency_key: _key, ...body } = await request.json();
          writes.push([path, body]);
          const date = dates.find(({ id }) => id === decided[1]);
          assert.ok(date);
          date.status = body.resolution ?? "open";
          return Response.json({ critical_date_id: date.id, status: date.status });
        }
        if (request.method === "POST" && path === `/api/engine/next-steps/${ownStep.id}/changes`) {
          const { idempotency_key: _key, ...body } = await request.json();
          writes.push([path, body]);
          ownStep = {
            ...ownStep,
            description: body.what,
            display_title: body.what,
            display_instruction: body.what,
            due_on: body.due_on,
            repeat_cadence: body.repeat_cadence,
            change_id: ownStep.change_id + 1,
          };
          return Response.json({ next_step_id: ownStep.id, change_id: ownStep.change_id });
        }
        if (request.method === "POST" && path === `/api/engine/deals/${dealId}/critical-dates`) {
          const body = await request.json();
          writes.push([path, { kind: body.kind, source: body.source }]);
          return Response.json({ critical_date_id: lateId, status: "open" }, { status: 201 });
        }
        if (request.method === "POST" && path === "/api/engine/activities") {
          const body = await request.json();
          writes.push([path, body.summary]);
          noteTargets.push(body.about);
          const refusal = await rejectNote?.();
          if (refusal) return refusal;
          const id = `00000000-0000-4000-8000-0000000ee${String(notes.length).padStart(3, "0")}`;
          notes.push({ id, kind: "note", text: body.summary, actor: "joe", created_at: body.happened_at });
          return Response.json({ activity_id: id }, { status: 201 });
        }
        if (path === `/api/engine/deals/${dealId}`) return Response.json(deal());
        if (rejectNote && path === `/api/engine/deals/${otherDealId}`) return Response.json(otherDeal());
        if (path === `/api/engine/deals/${dealId}/tours`)
          return Response.json({ tours: planned, past_tours: [pastTour] });
        if (path === "/api/engine/deals")
          return Response.json({
            schema_version: "local-deals-board.v2",
            actor: "joe",
            deals: rejectNote ? [deal(), otherDeal()] : [deal()],
          });
        return Response.json({ error: "not_found" }, { status: 404 });
      },
    },
  };
  async function partnerFetch(request: Request) {
    const slug = tourFixture?.actor() ?? session.actor.slug;
    if (new URL(request.url).pathname === "/auth/session") {
      return Response.json({ actor: { slug }, csrf_token: `synthetic-csrf${slug === "joe" ? "" : "-dell"}` });
    }
    return (await tourFixture?.respond(request)) ?? env.ENGINE.fetch(request);
  }
  await page.route(/\/(mcp|api\/engine\/.*)$/, async (route) => {
    const request = route.request();
    const body = request.postData();
    const reply = await worker.fetch(
      new Request(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
        ...(body === null ? {} : { body }),
      }),
      env,
    );
    await route.fulfill({
      status: reply.status,
      headers: Object.fromEntries(reply.headers),
      body: Buffer.from(await reply.arrayBuffer()),
    });
  });
  await page.goto(`${server.origin}/deals?mode=live&deal=${dealId}`);
  await page.getByRole("region", { name: "Critical dates" }).waitFor();
  await page.waitForLoadState("networkidle");
  return { page, writes, noteTargets, origin: server.origin };
}

for (const [width, engineSignIn] of [
  [390, false],
  [1440, false],
  [390, true],
  [1440, true],
] as const) {
  test(`a failed note save restores only its original deal draft at ${width} with ${engineSignIn ? "shared" : "legacy"} notes`, async (t) => {
    let refuseSave = true;
    const requestStarted = Promise.withResolvers<void>();
    const finishSave = Promise.withResolvers<void>();
    t.after(() => finishSave.resolve());
    const { page, writes } = await openDeal(
      t,
      width,
      820,
      [],
      [],
      {
        async rejectNote() {
          if (!refuseSave) return;
          requestStarted.resolve();
          await finishSave.promise;
          return engineSignIn
            ? Response.json({ error: "unavailable" }, { status: 503 })
            : Response.json({ error: "invalid_field_value" }, { status: 422 });
        },
      },
      { engineSignIn },
    );
    const note = page.getByRole("textbox", { name: "Deal note", exact: true });
    await note.fill("Unsent cedar note");
    await note.press("Enter");
    await requestStarted.promise;
    await page.locator("#panelClose").click();
    await page.getByRole("button", { name: "Example Maple Practice", exact: true }).click();
    await page.getByRole("heading", { name: "Example Maple Practice", exact: true }).waitFor();
    await note.fill("New maple draft");
    if (engineSignIn) {
      const refused = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/engine/activities" && response.status() === 503,
      );
      finishSave.resolve();
      await refused;
    } else {
      finishSave.resolve();
      await page.locator(`[data-op="activity-note:${dealId}"][data-state="refused"]`).waitFor({ state: "attached" });
    }
    assert.deepEqual(writes, [["/api/engine/activities", "Unsent cedar note"]]);
    assert.equal(await note.inputValue(), "New maple draft");
    await page.locator("#panelClose").click();
    await page.getByRole("button", { name: "Example Cedar Dental Relocation", exact: true }).click();
    await expect(note).toHaveValue("Unsent cedar note");
    if (engineSignIn) {
      await expect(note.locator("xpath=ancestor::form").getByRole("status")).toHaveText(
        "Note couldn’t be confirmed. Retry to check the save.",
      );
    }

    await t.test("Activity resubmits the restored note as edited in Overview", async () => {
      const revised = "Revised cedar note";
      refuseSave = false;
      await note.fill(revised);
      await page.getByRole("tab", { name: "Activity" }).click();
      const activityNote = page.getByRole("textbox", { name: "Note", exact: true });
      const displayed = await activityNote.inputValue();
      const saved = page.waitForResponse((response) =>
        engineSignIn
          ? new URL(response.url()).pathname === "/api/engine/activities" && response.request().method() === "POST"
          : new URL(response.url()).pathname === "/mcp" &&
            response.request().postData()?.includes('"add-deal-note"') === true,
      );
      await page.getByRole("button", { name: "Add note", exact: true }).click();
      await saved;
      assert.deepEqual(writes.at(-1), ["/api/engine/activities", revised]);
      assert.equal(displayed, revised);
      await page.getByRole("button", { name: new RegExp(revised) }).waitFor();
      assert.equal(await activityNote.inputValue(), "");
    });
    if (engineSignIn) {
      await page.locator("#panelClose").click();
      await page.getByRole("button", { name: "Example Maple Practice", exact: true }).click();
      await expect(note).toHaveValue("New maple draft");
      await page.evaluate(`import("/js/pipeline.js").then(async ({ state }) => {
        const read = state.client.getBoard;
        state.client.getBoard = async (...args) => ({ ...(await read(...args)), actor: "dell" });
        await state.boardSync.refreshBoard({ reason: "synthetic-account-change" });
      })`);
      await expect(note).toHaveValue("");
    }
  });
}

const box = async (locator: Locator) => {
  const bounds = await locator.boundingBox();
  assert.ok(bounds, "shown");
  return bounds;
};

test("Next steps opens Ask Doc for this deal's follow-up", async (t) => {
  const { page, writes } = await openDeal(t, 1280, 720, [], fourDates(), {}, { engineSignIn: true });
  const action = page.getByRole("region", { name: "Next steps" }).getByRole("link", { name: "Ask Doc for an update" });
  await action.waitFor({ timeout: 5000 });
  const url = new URL((await action.getAttribute("href")) ?? "", page.url());
  assert.equal(url.pathname, "/doc-chats");
  assert.equal(url.searchParams.get("deal"), dealId);
  assert.equal(url.searchParams.get("workflow"), "deal_follow_up");
  assert.deepEqual(writes, []);
});

const tourStops = [
  ["status", "Current status", "The deal is in Site Selection."],
  ["last_offer", "Last offer", "The owner sent a revised offer."],
  ["late_work", "Late work", "Reviewing the offer is overdue."],
  ["look_closely", "Look closely", "Check the parking terms."],
] as const;
const tourTurn = "00000000-0000-4000-8000-00000000d151";
const rewrittenTurn = "00000000-0000-4000-8000-00000000d152";
const dellTurn = "00000000-0000-4000-8000-00000000d153";
const tourOtherDealId = "00000000-0000-4000-8000-00000000d154";
const tourHref = `/deals?deal=${dealId}`;

for (const [width, height, theme, askStop] of [
  [1440, 900, "light", 0],
  [1440, 900, "dark", 1],
  [390, 844, "light", 2],
  [390, 844, "dark", 3],
] as const) {
  test(`Catch me up keeps the exact deal and each partner's saved tour at ${width}×${height} in ${theme}`, async (t) => {
    let actor: "joe" | "dell" = "joe";
    let newActivity = false;
    const tourWrites: unknown[] = [];
    const asks: unknown[] = [];
    const saved = new Map<string, string>();
    const working = new Map<string, string>();
    const { page, origin, writes } = await openDeal(
      t,
      width,
      height,
      [],
      fourDates(),
      {},
      { engineSignIn: true },
      {
        actor: () => actor,
        async respond(request) {
          const { pathname } = new URL(request.url);
          if (pathname === `/api/engine/deals/${tourOtherDealId}`) {
            return Response.json({
              id: tourOtherDealId,
              deal_id: tourOtherDealId,
              name: "Example Cedar Dental Relocation",
              phase: "site_selection",
              owner: "dell",
              critical_dates: [],
              email_follow_ups: [],
            });
          }
          if (pathname === "/api/engine/doc/conversations")
            return Response.json({ conversations: [], next_before: null });
          if (pathname === "/api/engine/doc/turns") {
            const ask = await request.json();
            asks.push(ask);
            return Response.json({
              conversation_id: dellTurn,
              turn: {
                ...ask,
                id: tourTurn,
                position: 1,
                created_at: "2026-11-25T17:00:00Z",
                state: "queued",
                answer: null,
                confirmation: null,
                draft_review: null,
                waiting_reason: null,
              },
            });
          }
          const match = /^\/api\/engine\/doc\/skill-sessions\/deal\/([^/]+)\/catch_me_up$/.exec(pathname);
          if (!match) return;
          const id = match[1];
          const key = `${actor}/${id}`;
          if (request.method === "POST") {
            const body = await request.json();
            assert.match(body.idempotency_key, /^[\da-f-]{36}$/);
            tourWrites.push({ actor, id, rerun: body.rerun === true });
            assert.equal(id, dealId);
            assert.equal(
              request.headers.get("x-carr-csrf"),
              actor === "joe" ? "synthetic-csrf" : "synthetic-csrf-dell",
            );
            working.set(key, actor === "dell" ? dellTurn : body.rerun ? rewrittenTurn : tourTurn);
          }
          const turn = saved.get(key);
          return Response.json({
            skill: "catch_me_up",
            state: working.has(key) ? "working" : turn ? "done" : "not_started",
            conversation_id: turn || working.get(key) ? dellTurn : null,
            completed_at: turn ? "2026-11-25T17:00:00Z" : null,
            record: { ref: { kind: "deal", id }, label: "Example Cedar Dental Relocation", href: `/deals?deal=${id}` },
            tour: turn
              ? {
                  turn_id: turn,
                  saved_at: "2026-11-25T17:00:00Z",
                  rewrite_suggested: turn === tourTurn && newActivity,
                  stops: tourStops.map(([kind, label, text]) => ({
                    kind,
                    text: `${turn === dellTurn ? "Dell" : turn === rewrittenTurn ? "Updated" : "Joe"}: ${text}`,
                    sources: [{ ref: { kind: "deal", id }, label: `${label} source`, href: tourHref }],
                    ask_about_this: { kind: "deal", id, tour_turn_id: turn, tour_stop: kind },
                  })),
                }
              : null,
          });
        },
      },
    );
    await page.addInitScript((theme) => {
      localStorage.setItem(
        "doctorcre.visual-preferences",
        JSON.stringify({ theme, walkthroughSeen: { joe: true, dell: true } }),
      );
    }, theme);
    const dealUrl = `${origin}/deals?mode=live&deal=${dealId}`;
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const panel = page.getByRole("region", { name: "Catch me up" });
    const status = panel.getByRole("status");
    const start = panel.getByRole("button", { name: "Catch me up", exact: true });
    const rewrite = panel.getByRole("button", { name: "Rewrite", exact: true });
    async function finishTour(turn: string, refresh = true) {
      const key = `${actor}/${dealId}`;
      await expect.poll(() => working.get(key)).toBe(turn);
      saved.set(key, turn);
      working.delete(key);
      if (refresh) await page.getByRole("button", { name: "Refresh deal" }).click();
    }
    async function verifyTour(prefix: string, turn: string) {
      await expect(panel.getByText(`${prefix}: ${tourStops[0][2]}`, { exact: true })).toBeVisible({ timeout: 8500 });
      assert.deepEqual(
        await panel.getByRole("heading", { level: 3 }).allTextContents(),
        tourStops.map(([, label]) => label),
      );
      const followUps = panel.getByRole("link", { name: "Ask about this", exact: true });
      for (const [index, [kind, label, text]] of tourStops.entries()) {
        await expect(panel.getByText(`${prefix}: ${text}`, { exact: true })).toBeVisible();
        await expect(panel.getByRole("link", { name: `${label} source` })).toHaveAttribute("href", tourHref);
        const href = new URL((await followUps.nth(index).getAttribute("href")) ?? "", origin);
        assert.equal(href.pathname, "/doc-chats");
        assert.equal(href.searchParams.get("deal"), dealId);
        assert.equal(href.searchParams.get("tour_turn"), turn);
        assert.equal(href.searchParams.get("tour_stop"), kind);
      }
    }

    await start.click({ timeout: 5000 });
    await expect(status).toHaveText("Preparing your tour…");
    await finishTour(tourTurn, askStop !== 0);
    await verifyTour("Joe", tourTurn);
    await page.reload();
    await verifyTour("Joe", tourTurn);
    await expect(rewrite).toHaveCount(0);
    newActivity = true;
    await page.getByRole("button", { name: "Refresh deal" }).click();
    await rewrite.click();
    await expect(status).toHaveText("Rewriting your tour…");
    await verifyTour("Joe", tourTurn);
    assert.equal(page.url(), dealUrl);
    await finishTour(rewrittenTurn);
    await verifyTour("Updated", rewrittenTurn);

    actor = "dell";
    await page.reload();
    await expect(start).toBeVisible();
    await expect(panel.getByRole("heading", { level: 3 })).toHaveCount(0);
    await start.click();
    await expect(status).toHaveText("Preparing your tour…");
    await finishTour(dellTurn);
    await page.reload();
    await verifyTour("Dell", dellTurn);

    await page.goto(`${origin}/deals?mode=live&deal=${tourOtherDealId}`);
    await expect(start).toBeVisible();
    await expect(panel.getByRole("heading", { level: 3 })).toHaveCount(0);
    await page.goto(dealUrl);
    await verifyTour("Dell", dellTurn);
    await panel.getByRole("link", { name: "Ask about this", exact: true }).nth(askStop).click();
    const [kind, label] = tourStops[askStop];
    const question = `Tell me more about the “${label}” stop on this deal.`;
    await expect(page.getByRole("link", { name: "Open this deal" })).toHaveAttribute("href", `${tourHref}&mode=live`);
    await expect(page.getByRole("textbox", { name: "Question for Doc" })).toHaveValue(question);
    assert.deepEqual(asks, []);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect
      .poll(() => asks)
      .toMatchObject([{ question, context: { kind: "deal", id: dealId, tour_turn_id: dellTurn, tour_stop: kind } }]);
    await expect(page).toHaveURL(new RegExp(`[?&]chat=${dellTurn}`));

    actor = "joe";
    await page.goto(dealUrl);
    await verifyTour("Updated", rewrittenTurn);
    assert.deepEqual(writes, []);
    assert.deepEqual(tourWrites, [
      { actor: "joe", id: dealId, rerun: false },
      { actor: "joe", id: dealId, rerun: true },
      { actor: "dell", id: dealId, rerun: false },
    ]);
  });
}

for (const [width, height] of laptops) {
  test(`the overview's first screen shows the deal's facts and next step at ${width}`, async (t) => {
    const { page } = await openDeal(t, width, height);
    await page.screenshot({ path: `${shots}/overview-${width}.png` });
    const firstStep = await box(page.locator(".deal-open-steps .deal-step-owner").first());
    assert.ok(firstStep.y + firstStep.height <= height, "the deal owner's next step is on the first screen");
    const facts = page.locator("#workspaceFacts");
    assert.deepEqual(await facts.locator("dd").allTextContents(), [
      "Example Cedar Dental",
      "Site Selection",
      "Joe",
      "Lease",
      "Relocation",
      "Example City",
    ]);
    assert.equal(
      await facts.getByRole("link", { name: "Example Cedar Dental" }).getAttribute("href"),
      "/clients?record=00000000-0000-4000-8000-00000000c150",
      "the client's name opens the client",
    );
    assert.equal(await page.locator(".deal-snapshot-facts dt").getByText("Market").count(), 0, "facts show once");
  });

  test(`critical dates are one row of tiles, soonest first, at the top of Overview at ${width}`, async (t) => {
    const { page, writes } = await openDeal(t, width, height);
    const row = page.getByRole("region", { name: "Critical dates" });
    await page.screenshot({ path: `${shots}/critical-dates-${width}.png` });
    const tiles = row.locator(".critical-date");
    assert.deepEqual(
      (await tiles.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim()),
      [
        "LOI expiry Mon, Nov 23 2 days late",
        "Due diligence Mon, Nov 30 in 5 days",
        "Other proposed Mar 31, 2029 in 28 months Confirm",
        "Lease expiration Jun 30, 2030 in 43 months",
      ],
      "each tile has its name, the date in words and how far off it is",
    );
    assert.deepEqual(await tiles.evaluateAll((all) => all.map((tile) => tile.getAttribute("data-state"))), [
      "overdue",
      "soon",
      "upcoming",
      "upcoming",
    ]);
    const tops = await tiles.evaluateAll((all) => all.map((tile) => Math.round(tile.getBoundingClientRect().top)));
    assert.equal(new Set(tops).size, 1, "the tiles never wrap");
    const add = row.getByRole("button", { name: "Add date" });
    assert.equal(Math.round((await box(add)).y), tops[0], "the add tile ends the row");
    const overview = page.getByRole("tabpanel", { name: "Overview" });
    assert.equal(
      await overview.evaluate((panel) => panel.firstElementChild?.getAttribute("aria-label")),
      "Critical dates",
      "the dates are the Overview tab's first content",
    );
    assert.ok((await box(row)).y < (await box(page.locator(".deal-opening-snapshot"))).y, "dates come first");
    const rowBox = await box(row);
    assert.ok(
      (await box(overview.locator(".deal-freshness"))).y >= rowBox.y + rowBox.height,
      "freshness sits inside Overview under the row",
    );

    await row.getByRole("button", { name: "Lease expiration" }).click();
    const panel = page.getByRole("dialog", { name: "Lease expiration" });
    assert.match((await panel.textContent()) ?? "", /Jun 30, 2030 · Confirmed\s*Example lease, page 2/);
    assert.deepEqual(await panel.getByRole("button").allTextContents(), ["Mark done", "Drop", "Mark passed"]);
    await page.keyboard.press("Escape");

    await tiles.nth(2).getByRole("button", { name: "Confirm" }).click();
    await row.locator(`[data-date-id="${proposedId}"] .date-confirm`).waitFor({ state: "detached" });
    assert.deepEqual(writes, [[`/api/engine/critical-dates/${proposedId}/confirm`, {}]], "Confirm on the tile saves");

    await row.getByRole("button", { name: "LOI expiry" }).click();
    const late = page.getByRole("dialog", { name: "LOI expiry" });
    await late.getByRole("button", { name: "Drop", exact: true }).click();
    const reason = late.getByLabel("Reason");
    assert.equal(await reason.evaluate((input) => input === document.activeElement), true, "Drop asks its reason");
    await reason.fill("The example LOI was withdrawn");
    await page.getByRole("button", { name: "Refresh deal" }).evaluate((button: HTMLElement) => button.click());
    await page.waitForLoadState("networkidle");
    assert.equal(await reason.inputValue(), "The example LOI was withdrawn", "the open date survives a refresh");
    await page.screenshot({ path: `${shots}/critical-date-drop-${width}.png` });
    await reason.press("Enter");
    await row.locator(`[data-date-id="${lateId}"]`).waitFor({ state: "detached" });
    assert.deepEqual(writes.at(-1), [
      `/api/engine/critical-dates/${lateId}/resolve`,
      { resolution: "dropped", reason: "The example LOI was withdrawn" },
    ]);

    await add.click();
    await page.getByRole("dialog", { name: "Add critical date" }).getByLabel("Kind").waitFor();
  });

  test(`a full row of critical dates scrolls sideways and never clips a tile's text at ${width}`, async (t) => {
    const { page } = await openDeal(t, width, height, [], twelveDates());
    const row = page.getByRole("region", { name: "Critical dates" });
    await page.screenshot({ path: `${shots}/critical-dates-full-${width}.png` });
    assert.equal(await row.locator(".critical-date").count(), 12);
    assert.ok(await row.evaluate((node) => node.scrollWidth > node.clientWidth), "the row scrolls");
    const clipped = await row.locator(".critical-date").evaluateAll((tiles) =>
      tiles.flatMap((tile) => {
        const edge = tile.getBoundingClientRect().right;
        return [...tile.querySelectorAll(":scope > h3 > *, :scope > p > *, :scope > p > span > *")]
          .filter((part) => part.scrollWidth > part.clientWidth || part.getBoundingClientRect().right > edge)
          .map((part) => `${tile.querySelector(".date-open")?.textContent}: ${part.textContent}`);
      }),
    );
    assert.deepEqual(clipped, [], "every tile fits its text");
  });

  test(`a deal with no critical dates says so on one line with Add date at ${width}`, async (t) => {
    const { page } = await openDeal(t, width, height, [], []);
    const row = page.getByRole("region", { name: "Critical dates" });
    assert.equal(await row.textContent(), "No critical dates+ Add date");
    assert.ok((await box(row)).height <= 48, "one line");
    await row.getByRole("button", { name: "+ Add date" }).click();
    await page.getByRole("dialog", { name: "Add critical date" }).getByLabel("Kind").waitFor();
  });
}

for (const [width, height] of laptops)
  test(`the vendor drawer leaves out office research and target lines at ${width}`, async (t) => {
    const server = await ownedServer();
    t.after(() => server.stop());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height } });
    await page.route("https://**", (route) => route.abort());
    await page.route("**/api/v1/business/**", (route) => {
      const url = route.request().url();
      const json = directoryFixture(url);
      if (json.record) Object.assign(json.record, { is_target: false });
      return route.fulfill({ json });
    });
    await page.goto(`${server.url}/vendors?all=true`);
    await page.locator(".record-row").first().click();
    const contacts = page.getByRole("region", { name: "Vendor contacts" });
    await contacts.getByText("Demo Contact Alpha", { exact: true }).waitFor();
    await page.screenshot({ path: `${shots}/vendor-drawer-${width}.png` });
    const drawer = page.locator("#recordPanel");
    for (const line of ["Office research", "Not researched", "Needs review", "Office verified", "Target"])
      assert.equal(await drawer.getByText(line, { exact: true }).count(), 0, `no "${line}" line`);
    await contacts.getByText("1 Demo Plaza", { exact: false }).waitFor();
  });

for (const [width, height] of laptops)
  test(`Tours lists past tours under the planned ones at ${width}`, async (t) => {
    const planned = [{ id: "00000000-0000-4000-8000-00000000c005", planned_on: "2026-12-03" }];
    for (const plans of [[], planned]) {
      const { page } = await openDeal(t, width, height, plans);
      await page.getByRole("tab", { name: "Tours" }).click();
      const past = page.getByRole("region", { name: "Past tours" });
      await past.getByRole("heading", { name: "November 20, 2026", exact: true }).waitFor();
      await page.screenshot({ path: `${shots}/tours-${plans.length}-planned-${width}.png` });
      assert.deepEqual(await past.getByRole("listitem").allTextContents(), [
        "November 20, 2026Example Plaza, 100 Example Way200 Sample Road",
        "Example Plaza, 100 Example Way",
        "200 Sample Road",
      ]);
      assert.equal(await past.getByRole("button").count(), 0, "past tours are read-only");
      assert.equal(await page.getByText("No planned tours.").count(), 0, "a past tour means the list is not empty");
      const plan = await box(page.getByRole("button", { name: "Plan tour" }));
      const heading = await box(past.getByRole("heading", { name: "Past tours" }));
      assert.ok(heading.y - (plan.y + plan.height) >= 16, "Past tours has room under Plan tour");
      if (plans.length) {
        const plannedRow = await box(page.getByText("December 3, 2026", { exact: true }));
        assert.ok(plannedRow.y < (await box(past)).y, "past tours sit under the planned ones");
      }
    }
  });

for (const [width, height] of laptops)
  test(`the deal page's header, headings and rows stay compact at ${width}`, async (t) => {
    const { page } = await openDeal(t, width, height);
    const header = await box(page.locator(".workspace-header"));
    const tabs = await box(page.locator("#workspaceTabs"));
    assert.ok(tabs.y - header.y <= 8, "the tabs open the header, the deal's name being in the top bar");
    const factTops = await page
      .locator(".workspace-facts dd")
      .evaluateAll((all) => all.map((fact) => Math.round(fact.getBoundingClientRect().top)));
    assert.equal(new Set(factTops).size, 1, "the header's facts share one line");

    const step = await box(page.locator(".deal-open-steps li strong").first());
    const done = await box(page.locator(".deal-open-steps").getByRole("button", { name: "Done" }).first());
    assert.ok(done.x + done.width <= step.x, "the Done circle opens the step's row");

    const body = await page.locator("body").evaluate((body) => getComputedStyle(body).fontSize);
    const refresh = page.getByRole("button", { name: "Refresh deal" });
    for (const [tab, heading] of [
      ["Activity", "Activity"],
      ["Documents", "Documents"],
    ] as const) {
      await page.getByRole("tab", { name: tab }).click();
      const title = page.getByRole("tabpanel").getByRole("heading", { name: heading, exact: true });
      assert.equal(await title.evaluate((title) => getComputedStyle(title).fontSize), body, `${heading} is body size`);
      const [a, b] = [await box(title), await box(refresh)];
      assert.ok(Math.abs(a.y + a.height / 2 - (b.y + b.height / 2)) <= 1, `Refresh shares ${heading}'s row`);
      assert.equal(
        await page.getByRole("region", { name: "Critical dates" }).isVisible(),
        false,
        `${tab} hides the dates`,
      );
    }
    await page.screenshot({ path: `${shots}/documents-${width}.png` });
    const file = await box(page.getByRole("link", { name: "Example lease.pdf, Version 1" }));
    const open = await box(page.getByRole("button", { name: "Open text for Example lease.pdf, Version 1" }));
    assert.ok(open.y < file.y + file.height && open.x > file.x + file.width, "Open text sits on the file's row");

    await page.getByRole("tab", { name: "Activity" }).click();
    const email = page
      .getByRole("tabpanel", { name: "Activity" })
      .locator(".activity-row")
      .filter({ hasText: "Example suite floor plan" });
    const [title, meta] = [await box(email.locator(".activity-title")), await box(email.locator(".activity-meta"))];
    assert.ok(meta.y >= title.y + title.height - 1, "the sender and time sit on the row's second line");
    assert.match((await email.locator(".activity-meta").textContent()) ?? "", /Example Broker · Nov 24, 9:00 AM/);

    const event = await box(email);
    assert.ok(event.height <= 64 && event.height >= 34, `a two-line activity row is 34 to 64px, not ${event.height}`);
  });

for (const [width, height] of [
  [390, 844],
  [1440, 900],
] as const)
  for (const theme of ["light", "dark"] as const)
    test(`Deal Activity marks the exact outgoing message at ${width}x${height} in ${theme}`, async (t) => {
      const neighbor = {
        activity_id: "00000000-0000-4000-8000-00000000e010",
        sender_name: "Example Broker",
        happened_at: "2026-11-24T15:00:00Z",
        body: "Can we tour the larger suite?",
        folded: null,
      };
      const outgoingId = "00000000-0000-4000-8000-00000000e011";
      const outgoing = {
        activity_id: outgoingId,
        sender_name: "Joe",
        happened_at: "2026-11-24T15:30:00Z",
        body: "The tour is confirmed.",
        folded: null,
        send_outcome: {
          outcome: "confirmed_sent",
          draft_id: "00000000-0000-4000-8000-00000000e012",
          version: 3,
          attempt_id: "00000000-0000-4000-8000-00000000e013",
          email_activity_id: outgoingId,
          failure_reason: null,
          retry_eligible: false,
        },
      };
      const correspondence = [
        { ...neighbor, kind: "email", subject: "Suite tour request" },
        { ...outgoing, kind: "email", subject: "Suite tour reply", direction: "outbound" },
      ];
      const { page } = await openDeal(t, width, height, [], fourDates(), { correspondence }, { theme });
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      for (const { activity_id } of correspondence) {
        await page.route(`**/api/engine/deals/${dealId}/emails/${activity_id}`, (route) =>
          route.fulfill({ json: { thread: [neighbor, outgoing] } }),
        );
      }
      await page.getByRole("tab", { name: "Activity" }).click();
      const activity = page.getByRole("tabpanel", { name: "Activity" });
      for (const { subject } of correspondence) {
        await activity.getByRole("button", { name: new RegExp(`^${subject}`) }).click();
        const pane = activity.getByRole("region", { name: subject });
        await pane.getByText(outgoing.body, { exact: true }).waitFor();
        const messages = pane.getByRole("article");
        const confirmed = messages.filter({ hasText: outgoing.body });
        const unmarked = messages.filter({ hasText: neighbor.body });
        const mark = confirmed.getByText("Confirmed sent", { exact: true });
        assert.equal(await messages.count(), 2);
        assert.equal(await mark.count(), 1, "the outgoing message has exactly one confirmation mark");
        assert.ok(await mark.isVisible());
        assert.match(await confirmed.ariaSnapshot(), /text: Confirmed sent/);
        assert.equal(await unmarked.getByText(/^(Confirmed sent|Pending|Failed)$/).count(), 0);
        await pane.getByRole("button", { name: /^(Close|Back)$/ }).click();
      }
    });

const noteAt = (n: number) => ({
  id: `00000000-0000-4000-8000-0000000e10${String(n).padStart(2, "0")}`,
  kind: "note",
  text: `Example note ${n}`,
  actor: n % 2 ? "dell" : "joe",
  created_at: `2026-11-${String(10 + n).padStart(2, "0")}T15:00:00Z`,
});
const sideFacts = {
  participants: [
    { role: "referring_agent", name: "Rae Example", party_id: "00000000-0000-4000-8000-00000000b003" },
    { role: "landlord_rep", name: "Avery Sample", party_id: "00000000-0000-4000-8000-00000000b001" },
    { role: "attorney", name: "Example Law", party_id: "00000000-0000-4000-8000-00000000b002" },
    { role: "client_contact", name: "Dr. Example", party_id: "00000000-0000-4000-8000-00000000b004" },
  ],
  invoice: {
    trigger: "lease_signed",
    triggered_on: "2026-11-20",
    payments: [{ id: "p1", sent_on: "2026-11-23", paid_on: null }],
  },
};

for (const [width, height] of laptops)
  test(`Overview puts main work left, Communication on the right, and no watch or context controls at ${width}`, async (t) => {
    const thread = Array.from({ length: 10 }, (_, n) => noteAt(n));
    const { page, writes } = await openDeal(t, width, height, [], fourDates(), { ...sideFacts, thread });
    await page.screenshot({ path: `${shots}/overview-side-${width}.png`, fullPage: true });
    const overview = page.getByRole("tabpanel", { name: "Overview" });
    for (const gone of ["Deal watch settings", "Client & vendor context", "Updates"])
      assert.equal(await page.locator("#recordPanel").getByText(gone, { exact: true }).count(), 0, `no "${gone}"`);

    const comm = overview.getByRole("region", { name: "Communication" });
    const rows = comm.locator(".activity-title");
    assert.equal(await rows.count(), 8, "the last eight things");
    assert.deepEqual(
      (await rows.allTextContents()).slice(0, 2),
      ["Example suite floor plan", "Example note 9"],
      "newest first",
    );
    const note = overview.getByLabel("Deal note", { exact: true });
    assert.equal(await comm.getByLabel("Deal note", { exact: true }).count(), 0, "the note box stays in main");
    const [steps, noteBox, invoiceBox, commBox] = [
      await box(overview.locator(".deal-next-steps")),
      await box(note),
      await box(overview.getByRole("region", { name: "Invoice" })),
      await box(comm),
    ];
    assert.ok(noteBox.y >= steps.y + steps.height - 2, "the note box follows Next steps in main");
    assert.ok(commBox.x >= steps.x + steps.width, "Communication sits right of Next steps");
    assert.ok(commBox.x >= invoiceBox.x + invoiceBox.width, "Communication sits right of Invoice and People");

    const slot = overview.locator('[data-overview-slot="pre-call-catch-up"]');
    assert.equal(await slot.getAttribute("data-deal-id"), dealId, "empty catch-up slot carries the exact deal id");
    assert.equal(
      await slot.getAttribute("data-deal-name"),
      "Example Cedar Dental Relocation",
      "empty catch-up slot carries the exact deal name",
    );

    const people = overview.getByRole("region", { name: "People" });
    assert.deepEqual(await people.getByRole("listitem").allTextContents(), [
      "Example Cedar Dental Client",
      "Dr. Example Client contact",
      "Avery Sample Landlord's broker",
      "Example Law Attorney",
      "Rae Example Referring agent",
    ]);
    assert.equal(
      await people.getByRole("link", { name: /Avery Sample/ }).getAttribute("href"),
      "/vendors?record=00000000-0000-4000-8000-00000000b001",
    );
    for (const [name, id] of [
      [/Dr. Example/, "b004"],
      [/Rae Example/, "b003"],
    ] as const)
      assert.equal(
        await people.getByRole("link", { name }).getAttribute("href"),
        `/relationships?node=party:00000000-0000-4000-8000-00000000${id}`,
      );
    const invoice = overview.getByRole("region", { name: "Invoice" });
    assert.deepEqual(await invoice.locator("dl > div").allInnerTexts(), [
      "Triggered\nNov 20, 2026",
      "Sent\nNov 23, 2026",
      "Paid\nNot yet",
    ]);

    await note.fill("Example landlord called back");
    await note.press("Enter");
    await rows.first().filter({ hasText: "Example landlord called back" }).waitFor();
    assert.deepEqual(writes.at(-1), ["/api/engine/activities", "Example landlord called back"], "Enter saves the note");

    await rows.nth(2).click();
    const activity = page.getByRole("tabpanel", { name: "Activity" });
    await activity.getByRole("heading", { name: "Example note 9" }).waitFor();
    await page.getByRole("tab", { name: "Overview" }).click();
    await comm.getByRole("button", { name: "All activity" }).click();
    assert.equal(await activity.isVisible(), true, "All activity opens Activity");
  });

// Eight to-dos in the current phase, as on a real deal well into site selection.
const longChecklist = {
  schema_version: "deal-checklist.v1",
  template_state: "current",
  due_items: [],
  phases: [
    {
      id: "site_selection",
      label: "Site selection",
      items: Array.from({ length: 8 }, (_, n) => ({
        id: `site_todo_${n}`,
        label: [
          "Market survey",
          "Representation agreement",
          "Terms comparison",
          "Agreed business terms",
          "Lease draft to attorney",
          "Executed lease",
          "Invoice",
          "Commission received",
        ][n],
        status: n < 2 ? "complete" : n === 2 ? "overdue" : "not_recorded",
        due_on: n === 2 ? "2026-11-24" : null,
      })),
    },
  ],
};

const signingPlan = {
  phases: [{ phase: "site_selection", from_on: "2026-11-23", expected_to_on: "2026-12-05" }],
  rows: Array.from({ length: 25 }, (_, i) => ({
    id: `date-${i}`,
    kind: "critical_date",
    phase: "site_selection",
    label: `Example date ${i}`,
    status: "open",
    on: "2026-12-05",
  })),
  arrows: [],
  expected_signing_on: "2026-12-05",
  stale: null,
};
test("the Plan header uses the singular for one step", async (t) => {
  const { page } = await openDeal(t, 1440, 900, [], [], {
    plan: {
      ...signingPlan,
      rows: [
        { id: "todo-example", kind: "todo", phase: "site_selection", label: "Confirm the shortlist", state: "undated" },
        {
          id: "step:example",
          kind: "step",
          phase: "site_selection",
          label: "Call the broker",
          state: "open",
          owner: "joe",
          from_on: "2026-11-24",
          to_on: "2026-11-27",
        },
      ],
    },
  });
  await page.getByRole("tab", { name: "Plan" }).click();
  const plan = page.getByRole("tabpanel", { name: "Plan" });
  await plan.getByText("Call the broker", { exact: true }).first().waitFor();
  assert.equal(await plan.getByText("1 to-do · 1 step", { exact: true }).isVisible(), true);
});

for (const width of [390, 1440]) {
  test(`Overview opens both same-name, same-role People records at ${width}px`, async (t) => {
    const parties = ["b011", "b012"].map((suffix) => ({
      role: "client_contact",
      name: "Sample Contact",
      party_id: `00000000-0000-4000-8000-00000000${suffix}`,
    }));
    const { page } = await openDeal(t, width, 900, [], fourDates(), { participants: parties });
    const dealUrl = page.url();
    await page.route(/\/relationships\?node=party:/, (route) => route.fulfill({ body: "Sample relationship" }));
    const people = page.getByRole("tabpanel", { name: "Overview" }).getByRole("region", { name: "People" });
    const links = people.getByRole("link", { name: /Sample Contact/ });
    await links.first().waitFor();
    assert.equal(await links.count(), 2);
    for (const [index, party] of parties.entries()) {
      const target = `/relationships?node=party:${party.party_id}`;
      await links.nth(index).click();
      await page.waitForURL((url) => url.pathname + url.search === target);
      await page.goto(dealUrl);
      await links.first().waitFor();
    }
  });
}

test("Overview People omits website setup when the deal has no site", async (t) => {
  const { page } = await openDeal(t, 1440, 900, [], [], { client_portal_url: null });
  const overview = page.getByRole("tabpanel", { name: "Overview" });
  await overview.getByRole("heading", { name: "People", exact: true }).waitFor();
  assert.equal(await overview.getByText("Set up client website", { exact: true }).count(), 0);
});

const automaticMove = {
  source: "call_capture",
  automatic: true,
  event_id: "00000000-0000-4000-8000-00000000e160",
  evidence_date: "2026-11-23",
  undoable: true,
  prior_phase: "research",
  phase: "site_selection",
  call: { happened_at: "2026-11-23T18:00:00Z" },
};

test("at 320x568 the move receipt, Undo and forecast each have their own tap target", async (t) => {
  const { page } = await openDeal(t, 320, 568, [], [], { plan: signingPlan, phase_change: automaticMove });
  const status = page.locator("#workspaceStatus");
  const receipt = status.locator("summary");
  const undo = status.getByRole("button", { name: "Undo" });
  await receipt.tap({ timeout: 3000 });
  await status
    .locator("details[open]")
    .getByText(/Call on /)
    .waitFor();
  await receipt.tap();
  await undo.tap({ trial: true });
  await status.getByRole("button", { name: "Lease signing expected Dec 5" }).tap();
  assert.equal(await page.getByRole("tabpanel", { name: "Plan" }).isVisible(), true);
});

test("at 320x568 the Plan list keeps the owner controls in reach", async (t) => {
  const { page } = await openDeal(t, 320, 568, [], [], { plan: signingPlan });
  await page.getByRole("tab", { name: "Plan" }).tap();
  const plan = page.getByRole("tabpanel", { name: "Plan" });
  await plan.getByRole("list", { name: "Plan items" }).waitFor();
  for (const name of ["Both", "Dell", "Joe"]) {
    const owner = plan.getByRole("button", { name, exact: true });
    await owner.tap();
    assert.equal(await owner.getAttribute("aria-pressed"), "true");
  }
  assert.equal(await plan.getByRole("group", { name: "Zoom" }).count(), 0);
  assert.equal(await plan.getByRole("button", { name: "Today", exact: true }).count(), 0);
});

for (const [width, height] of [
  [390, 844],
  [1024, 768],
  [1280, 599],
  [1280, 640],
  [1440, 900],
] as const)
  test(`at ${width}x${height} deal header and Plan toolbar items fit without overlap`, async (t) => {
    const { page } = await openDeal(t, width, height, [], fourDates(), {
      ...sideFacts,
      plan: { ...signingPlan, own_dates: { review: "2026-12-05" }, base_version: 1 },
      phase_change: automaticMove,
    });
    await page.getByRole("tab", { name: "Plan" }).click();
    const item = page
      .locator("#workspace-plan :is(.timeline-name, .deal-plan-item > button)")
      .filter({ hasText: "Example date 0" });
    await item.waitFor();
    const geometryProblems = (state: "top" | "item" | "reset") =>
      page.evaluate((state) => {
        const checkRequired = state === "top";
        const scope = ":is(#appTopbar, #recordPanel)";
        const buttons = "button, a[href], summary, input, select, textarea, [role=button]";
        const viewport = new DOMRect(0, 0, innerWidth, innerHeight);
        const visible = (node: Element) =>
          node.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true });
        const clientBounds = (node: Element) => {
          const { left, top } = node.getBoundingClientRect();
          return new DOMRect(left + node.clientLeft, top + node.clientTop, node.clientWidth, node.clientHeight);
        };
        const overlap = (a: DOMRect, b: DOMRect) =>
          Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
          Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
        const inside = (a: DOMRect, b: DOMRect) =>
          a.left >= b.left - 1 && a.top >= b.top - 1 && a.right <= b.right + 1 && a.bottom <= b.bottom + 1;
        const controlName = (node: Element) =>
          node.getAttribute("aria-label") ?? node.textContent?.trim() ?? node.tagName;
        const issues: string[] = [];
        const scrollers = [
          ...document.querySelectorAll(`${scope} :is(.timeline-scroll, .deal-plan-list, .deal-plan-details)`),
        ].filter((node) => visible(node) && /auto|scroll/.test(getComputedStyle(node).overflowY));
        for (const node of scrollers)
          if (node.clientHeight < 160) issues.push(`${node.className} scroller is ${node.clientHeight}px tall`);
        const listLayout = matchMedia("(width < 1280px)").matches;
        const required = "#appTopbar, .workspace-header, .timeline-filters, .timeline-tools";
        const beyondInline = (rect: DOMRect) => rect.left < -1 || rect.right > innerWidth + 1;
        const chartPane = (node: Element) => node.closest(".timeline-scroll, .deal-plan-list");
        const clipAncestor = (node: Element, rect: DOMRect) => {
          for (let ancestor: Element | null = node; ancestor; ancestor = ancestor.parentElement) {
            const style = getComputedStyle(ancestor);
            if (style.clipPath !== "none") return ancestor;
            const clip = clientBounds(ancestor);
            if (/hidden|clip/.test(style.overflowX) && (rect.left < clip.left - 1 || rect.right > clip.right + 1))
              return ancestor;
            if (/hidden|clip/.test(style.overflowY) && (rect.top < clip.top - 1 || rect.bottom > clip.bottom + 1))
              return ancestor;
          }
          return null;
        };
        const topbarBottom = document.getElementById("appTopbar")?.getBoundingClientRect().bottom ?? 0;
        const controls = [...document.querySelectorAll(`${scope} :is(${buttons})`)]
          .filter(visible)
          .map((node) => ({ node, rect: node.getBoundingClientRect() }))
          .filter(({ node, rect }) => {
            const pane = chartPane(node);
            if (
              !pane &&
              (beyondInline(rect) ||
                (checkRequired && (!listLayout || node.closest(required)) && !overlap(rect, viewport)))
            ) {
              issues.push(`${controlName(node)} is outside the viewport`);
              return false;
            }
            if (!overlap(rect, viewport)) return false;
            // Rows at the edges of a scrolling page move into view as the partner scrolls.
            if (
              listLayout &&
              !node.closest("#appTopbar") &&
              (rect.top < topbarBottom - 1 || rect.bottom > innerHeight + 1)
            )
              return false;
            return pane ? inside(rect, clientBounds(pane)) : true;
          });
        for (const [index, { node, rect }] of controls.entries()) {
          const name = controlName(node);
          if (!inside(rect, viewport)) issues.push(`${name} is outside the viewport`);
          const clip = clipAncestor(node, rect);
          if (clip) issues.push(`${name} control is clipped by ${clip.id || clip.className || clip.tagName}`);
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          const layer = hit?.closest(".deal-plan-details, [popover]:popover-open");
          if (layer && !layer.contains(node)) issues.push(`${name} is covered by the opened item`);
          for (const { node: other, rect: otherRect } of controls.slice(index + 1)) {
            if (!overlap(rect, otherRect) || node.contains(other) || other.contains(node)) continue;
            const track = node.closest(".timeline-track");
            if (track && track === other.closest(".timeline-track")) continue;
            if (node.closest(".timeline-scroll") || other.closest(".timeline-scroll")) continue;
            issues.push(`${name} overlaps ${controlName(other)}`);
          }
        }
        const range = document.createRange();
        for (const root of document.querySelectorAll("#appTopbar, #recordPanel")) {
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          for (let text = walker.nextNode(); text; text = walker.nextNode()) {
            const value = text.textContent?.trim();
            const node = text.parentElement;
            if (!node || !value || !visible(node) || node.closest("style, script, .sr-only, .timeline-sr, dt"))
              continue;
            if (node.closest("details:not([open])") && !node.closest("summary")) continue;
            range.selectNodeContents(text);
            const rect = range.getBoundingClientRect();
            if (!rect.width || !rect.height) continue;
            const pane = chartPane(node);
            if (
              !pane &&
              (beyondInline(rect) ||
                (checkRequired && (!listLayout || node.closest(required)) && !overlap(rect, viewport)))
            ) {
              issues.push(`${value} text is outside the viewport`);
              continue;
            }
            if (!overlap(rect, viewport) || (pane && !inside(rect, clientBounds(pane)))) continue;
            const style = getComputedStyle(node);
            if (style.whiteSpace === "nowrap" && node.clientWidth > 0 && node.scrollWidth > node.clientWidth + 1)
              issues.push(`${value} overflows its line`);
            const clip = clipAncestor(node, rect);
            if (clip) issues.push(`${value} text is clipped by ${clip.id || clip.className || clip.tagName}`);
          }
        }
        if (state === "reset") {
          const confirm = document.querySelector("#workspacePlanStatus [data-plan-confirm]");
          if (!confirm || !inside(confirm.getBoundingClientRect(), viewport))
            issues.push("Reset confirmation is outside the viewport");
        }
        return issues;
      }, state);
    const receipt = page.locator("#workspacePhaseMove summary");
    const closed = await geometryProblems("top");
    await receipt.click();
    const open = await geometryProblems("top");
    await receipt.click();
    await item.click();
    const itemOpen = await geometryProblems("item");
    const reset = page.getByRole("button", { name: "Reset to typical", exact: true });
    let confirming: string[] = [];
    if (width >= 1280 && (await reset.isVisible())) {
      await reset.click();
      confirming = await geometryProblems("reset");
    }
    assert.deepEqual({ closed, open, itemOpen, confirming }, { closed: [], open: [], itemOpen: [], confirming: [] });
  });

for (const height of [599, 640])
  test(`at 1280x${height} the deal status stays clear of the path and Plan fits`, async (t) => {
    const { page } = await openDeal(t, 1280, height, [], fourDates(), {
      ...sideFacts,
      checklist: longChecklist,
      plan: signingPlan,
      phase_change: automaticMove,
    });
    const tabs = page.getByRole("tablist");
    assert.deepEqual(await tabs.getByRole("tab").allTextContents(), [
      "Overview",
      "Plan",
      "Activity",
      "Tours",
      "Documents",
      "Client website",
    ]);
    const outer = page.locator("#appMainSlot");
    const fits = () => outer.evaluate((node) => node.scrollHeight <= node.clientHeight && node.scrollTop === 0);
    const signing = page.getByRole("button", { name: "Lease signing expected Dec 5" });
    await signing.waitFor();
    const controlHeight = await signing.evaluate((node) => node.getBoundingClientRect().height);
    assert.ok(
      controlHeight >= 28 && controlHeight <= 32,
      `the forecast button is ${controlHeight}px high with a mouse`,
    );
    assert.equal(await fits(), true, "the forecast and all six tabs fit with Overview");
    const status = page.locator("#workspaceStatus");
    const receipt = status.locator("summary");
    await receipt.getByText("Moved automatically", { exact: true }).waitFor();
    const statusHeight = await status.evaluate((node) => node.clientHeight);
    await receipt.click();
    assert.equal(
      await status.evaluate((node) => node.clientHeight),
      statusHeight,
      "reading the receipt keeps the status height",
    );
    await receipt.click();
    const tile = page.locator('.deal-path-tile[data-place="current"]');
    const more = tile.getByText("6 more", { exact: true });
    assert.ok(
      await more.evaluate((node) => {
        const tile = node.closest(".deal-path-tile");
        return tile !== null && node.getBoundingClientRect().bottom <= tile.getBoundingClientRect().bottom;
      }),
    );
    await more.click();
    await tile.getByRole("button", { name: "Show less" }).click();
    await signing.click();
    await page.getByRole("button", { name: "Example date 0", exact: true }).first().waitFor();
    assert.equal(await fits(), true, "the outer page does not scroll on Plan");
    for (const selector of [".timeline-scroll", ".deal-plan-list"]) {
      const column = page.locator(`#workspace-plan ${selector}`);
      assert.ok(
        await column.evaluate((node) => node.scrollHeight > node.clientHeight),
        `${selector} scrolls inside Plan`,
      );
    }
  });

for (const [width, height] of [
  [1280, 599],
  [1280, 640],
  [1440, 900],
] as const)
  test(`Overview is one screen at ${width}x${height}: dates on top, a short path, columns scroll inside`, async (t) => {
    const thread = Array.from({ length: 10 }, (_, n) => noteAt(n));
    const { page } = await openDeal(t, width, height, [], fourDates(), {
      ...sideFacts,
      thread,
      checklist: longChecklist,
    });
    await page.screenshot({ path: `${shots}/overview-fit-${width}x${height}.png` });
    const dates = page.locator(".critical-dates");
    assert.ok(
      await dates.evaluate((node) => node.clientHeight >= 44 && node.clientHeight >= node.scrollHeight),
      "the dates row shows whole",
    );
    const scroller = page.locator("#appMainSlot");
    assert.ok(
      await scroller.evaluate((node) => node.scrollHeight <= node.clientHeight),
      "the page itself does not scroll",
    );
    assert.equal(
      await scroller.evaluate((node) => getComputedStyle(node).scrollbarWidth),
      "none",
      "the page shows no bar",
    );
    const path = page.locator(".deal-path-section");
    assert.ok((await path.evaluate((node) => node.getBoundingClientRect().height)) <= 200, "the path stays short");
    const current = page.locator('.deal-path-tile[data-place="current"]');
    assert.equal(await current.locator(":scope > ul [data-todo]").count(), 2);
    await current.getByText("6 more").click();
    assert.equal(
      await current.locator(".deal-path-list-panel [data-todo]").count(),
      6,
      "6 more opens the remaining list",
    );
    await current.getByText("6 more").click();
    const columns = page.locator(".deal-overview-grid > *");
    for (const box of await columns.evaluateAll((all) => all.map((node) => node.getBoundingClientRect())))
      assert.ok(
        box.bottom <= height && box.height >= 180,
        `a column is on screen and usable, not ${box.top}-${box.bottom}`,
      );
    const steps = columns.first();
    assert.ok(await steps.evaluate((node) => node.scrollHeight > node.clientHeight), "the long Next steps scroll");
    assert.equal(await steps.evaluate((node) => getComputedStyle(node).scrollbarWidth), "none", "no bar at rest");
  });

for (const [width, height] of [
  [1280, 599],
  [1100, 600],
  [1279, 600],
] as const) {
  test(`Overview stays on screen at ${width}x${height} with more to-dos open`, async (t) => {
    const { page } = await openDeal(t, width, height, [], fourDates(), {
      ...sideFacts,
      thread: Array.from({ length: 10 }, (_, n) => noteAt(n)),
      checklist: {
        ...longChecklist,
        phases: longChecklist.phases.map((phase) => ({
          ...phase,
          items: [
            ...phase.items,
            ...Array.from({ length: 4 }, (_, i) => ({
              id: `more-${i}`,
              label: `Example unfinished checklist item ${i}`,
              status: "not_recorded",
              due_on: null,
            })),
          ],
        })),
      },
    });
    {
      await page.screenshot({ path: `${shots}/polish-${width}x${height}-closed.png` });
      const current = page.locator('.deal-path-tile[data-place="current"]');
      const more = current.getByText("10 more");
      const columns = page.locator(".deal-overview-grid");
      const before = await columns.boundingBox();
      for (const list of await current.locator(":scope > ul").all()) {
        assert.equal(await list.evaluate((n) => n.scrollHeight <= n.clientHeight), true, "tile to-dos are not clipped");
      }
      await more.focus();
      await page.keyboard.press("Enter");
      await page.screenshot({ path: `${shots}/polish-${width}x${height}-open.png` });
      const panel = current.locator(".deal-path-list-panel");
      assert.equal(await panel.locator("[data-todo]").count(), 10);
      assert.equal(await current.locator("[data-todo]").count(), 12);
      await page.keyboard.press("Tab");
      assert.equal(
        await panel.getByRole("button", { name: "Show less" }).evaluate((n) => n === document.activeElement),
        true,
      );
      await page.waitForFunction(
        () =>
          !!document.querySelector<HTMLElement>('.deal-path-tile[data-place="current"] .deal-path-list-panel')?.style
            .top,
      );
      const box = await panel.boundingBox();
      const tile = await current.boundingBox();
      assert.ok(box && tile && box.y >= tile.y + tile.height && box.y + box.height <= height);
      assert.deepEqual(await columns.boundingBox(), before, "opening does not resize columns");
      assert.equal(
        await panel.evaluate((n) => n.scrollHeight > n.clientHeight),
        true,
        "the remaining list scrolls inside the panel",
      );
      await panel.evaluate((n) => {
        n.scrollTop = n.scrollHeight;
      });
      const last = await panel.locator('[data-todo="site_todo_1"]').boundingBox();
      const scrolledPanel = await panel.boundingBox();
      assert.ok(last && scrolledPanel && last.y + last.height <= scrolledPanel.y + scrolledPanel.height);
      await panel.evaluate((n) => {
        n.scrollTop = 0;
      });
      await page.screenshot({ path: `${shots}/polish-${width}x${height}-open.png` });
      await panel.getByRole("button", { name: "Show less" }).click();
      assert.equal(await panel.isVisible(), false);
      assert.equal(await more.evaluate((n) => n === document.activeElement), true);
      await page.keyboard.press("Space");
      await page.evaluate(() => {
        const dialog = document.createElement("dialog");
        dialog.id = "test-dialog";
        document.body.append(dialog);
        dialog.show();
      });
      await page.keyboard.press("Escape");
      assert.equal(await panel.isVisible(), true, "Escape leaves the panel open while a dialog is open");
      await page.evaluate(() => document.querySelector("#test-dialog")?.remove());
      await page.keyboard.press("Escape");
      assert.equal(await panel.isVisible(), false);
      assert.equal(await more.evaluate((n) => n === document.activeElement), true);
      await more.click();
      const note = page.getByRole("textbox", { name: "Deal note" });
      await note.click({ position: { x: 10, y: 10 } });
      assert.equal(await panel.isVisible(), false);
      assert.equal(await note.evaluate((n) => n === document.activeElement), true);
      await more.click();
      await page.locator(".deal-path > .deal-path-tile").first().getByText("Nothing listed").click();
      assert.equal(await more.evaluate((n) => n === document.activeElement), true);
      assert.deepEqual(await columns.boundingBox(), before, "closing preserves columns");
      await more.click();
    }
    await page.screenshot({ path: `${shots}/polish-${width}x${height}.png` });
    assert.equal(
      await page.locator("#appMainSlot").evaluate((n) => n.scrollHeight === n.clientHeight),
      true,
      "page does not scroll",
    );
    for (const box of await page
      .locator(".deal-overview-grid > *")
      .evaluateAll((all) => all.map((n) => n.getBoundingClientRect())))
      assert.ok(box.bottom <= height && box.height >= 180, "columns remain visible and usable");
  });
}

const denseChecklist = {
  schema_version: "deal-checklist.v1",
  template_state: "current",
  due_items: [],
  phases: ["pending", "research", "site_selection", "negotiation", "legal", "due_diligence", "closing", "closed"].map(
    (id) => ({
      id,
      label: id,
      items: [
        "Commencement letter and possession dates",
        "Executed lease / amendment",
        "RFP / LOI versions and submission",
      ].map((label, n) => ({ id: `${id}_${n}`, label, status: "not_recorded" })),
    }),
  ),
};

for (const [width, height] of [
  [1280, 599],
  [1100, 600],
  [1279, 600],
] as const) {
  test(`long phase labels fit the Overview at ${width}x${height}`, async (t) => {
    const { page } = await openDeal(t, width, height, [], fourDates(), {
      ...sideFacts,
      thread: Array.from({ length: 10 }, (_, n) => noteAt(n)),
      checklist: denseChecklist,
    });
    const path = page.locator(".deal-path");
    await page.screenshot({ path: `${shots}/long-labels-${width}x${height}.png` });
    assert.ok((await path.evaluate((n) => n.getBoundingClientRect().height)) <= 160, "the path remains compact");
    assert.equal(await page.locator("#appMainSlot").evaluate((n) => n.scrollHeight === n.clientHeight), true);
    for (const box of await page
      .locator(".deal-overview-grid > *")
      .evaluateAll((all) => all.map((n) => n.getBoundingClientRect())))
      assert.ok(box.bottom <= height && box.height >= 180);
    const names = path.locator(".deal-path-name");
    assert.equal(
      await names.evaluateAll((all) => all.every((n) => n.getAttribute("title") === n.textContent)),
      true,
      "the full phase name remains available",
    );
    assert.equal(
      await path
        .locator("button.deal-path-name")
        .evaluateAll((all) =>
          all.every(
            (n) =>
              Math.round(n.getBoundingClientRect().height) ===
              Number.parseFloat(getComputedStyle(n).getPropertyValue("--touch")),
          ),
        ),
      true,
      "phase buttons stay at the control height",
    );
    const current = path.locator('[data-place="current"]');
    const label = current.locator(":scope > ul [data-todo]").first().locator("summary");
    assert.equal(await label.getAttribute("title"), "Commencement letter and possession dates");
    assert.equal(await label.textContent(), "Commencement letter and possession dates");
    assert.ok(
      await label.locator("span").evaluate((n) => n.clientHeight <= 32),
      "the tile label is limited to two lines",
    );
    await current.getByText("1 more").click();
    const panelLabel = current.locator(".deal-path-list-panel").getByText("RFP / LOI versions and submission");
    assert.equal(await panelLabel.count(), 1);
    assert.equal(
      await panelLabel.evaluate((n) => n.scrollHeight <= n.clientHeight),
      true,
      "the panel label is complete",
    );
    assert.equal(await page.locator("#appMainSlot").evaluate((n) => n.scrollHeight === n.clientHeight), true);
  });
}

test("narrow Overview uses only one scrollbar", async (t) => {
  const { page } = await openDeal(t, 1000, 700, [], fourDates(), { ...sideFacts, checklist: longChecklist });
  const scroller = page.locator("#appMainSlot");
  await scroller.evaluate((n) => {
    n.scrollTop = 100;
  });
  await page.screenshot({ path: `${shots}/polish-1000x700.png` });
  assert.equal(await scroller.evaluate((n) => getComputedStyle(n).scrollbarWidth), "none", "native bar is hidden");
  assert.equal(await page.locator(".scroll-thumb").count(), 1, "the custom thumb is visible");
});

test("on a phone Overview is one column in the design's order with 16px text", async (t) => {
  const { page } = await openDeal(t, 390, 844, [], fourDates(), sideFacts, { engineSignIn: true });
  const order = await page
    .locator(
      '.deal-overview-grid :is(#deal-next-steps-heading, #overviewNote, #deal-latest-heading, [aria-label="Ask Doc about this deal"] > h2, #deal-invoice-heading, #deal-people-heading)',
    )
    .evaluateAll((all) =>
      all.map((node) => ({
        name: node.id === "overviewNote" ? "Deal note" : node.textContent,
        left: Math.round(node.getBoundingClientRect().left),
        top: Math.round(node.getBoundingClientRect().top),
      })),
    );
  assert.deepEqual(
    order.map(({ name }) => name),
    ["Next steps", "Deal note", "Communication", "Ask Doc to", "Invoice", "People"],
  );
  for (let index = 1; index < order.length; index++) {
    const current = order[index];
    const previous = order[index - 1];
    assert.ok(current && previous && current.top > previous.top, `${current?.name} follows ${previous?.name}`);
  }
  assert.equal(new Set(order.map(({ left }) => left)).size <= 3, true, "one column");
  assert.equal(
    await page
      .locator(".deal-latest .activity-title")
      .first()
      .evaluate((n) => getComputedStyle(n).fontSize),
    "16px",
  );
});

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`Quick add saves a step and note on the open Deal at ${width}px in ${theme}`, async (t) => {
      const { page, writes, noteTargets } = await openDeal(t, width, height, [], fourDates(), {}, { theme });
      await page.locator(`html[data-theme=${theme}]`).waitFor();
      const plus = page.getByRole("button", { name: "Quick add" });
      const picker = page.getByRole("dialog", { name: "Add a record" });
      const choose = async (name: string) => {
        await plus.click();
        await picker.getByRole("button", { name, exact: true }).click();
        await picker.waitFor({ state: "detached" });
      };

      await choose("Step");
      const step = page.locator("#dealUpdateStep");
      assert.equal(await step.evaluate((el) => el === document.activeElement), true);
      await step.fill("Send the example survey");
      await page.getByLabel("Repeat", { exact: true }).selectOption("every_week");
      await page.getByRole("button", { name: "Save next step" }).click();
      await page.getByText("Repeats · Every week", { exact: true }).waitFor();
      assert.deepEqual(writes[0], [
        "/api/engine/next-steps/00000000-0000-4000-8000-00000000a001/changes",
        {
          seen_change_id: 3,
          strict_version: true,
          due_on: "2026-11-27",
          repeat_cadence: "every_week",
          what: "Send the example survey",
        },
      ]);

      await choose("Note");
      const note = page.getByRole("textbox", { name: "Deal note", exact: true });
      assert.equal(await note.evaluate((el) => el === document.activeElement), true);
      await note.fill("Copied from the example file");
      await note.press("Enter");
      await page.getByText("Copied from the example file", { exact: true }).locator("visible=true").waitFor();
      assert.deepEqual(noteTargets, [[{ deal_id: dealId }]]);
    });
  }
}

test("Quick add saves a critical date on the open Deal", async (t) => {
  const { page, writes } = await openDeal(t, 1440, 900);
  await page.getByRole("button", { name: "Quick add" }).click();
  await page.getByRole("dialog", { name: "Add a record" }).getByRole("button", { name: "Critical date" }).click();
  const date = page.getByRole("dialog", { name: "Add critical date" });
  await date.getByLabel("Kind", { exact: true }).selectOption("other");
  await date.locator('input[name="due_on"]').fill("2027-05-17");
  await date.getByLabel("Where did this date come from?").fill("Example letter");
  await date.getByRole("button", { name: "Save critical date" }).click();
  await date.waitFor({ state: "hidden" });
  assert.deepEqual(writes.at(-1), [
    `/api/engine/deals/${dealId}/critical-dates`,
    { kind: "other", source: "Example letter" },
  ]);
});

const docSkillFixtures = [
  ["client_website", "Build client website", "Build client website", "00000000-0000-4000-8000-000000000081"],
  ["compare_lois", "Compare LOIs", "Compare LOIs", "00000000-0000-4000-8000-000000000082"],
  ["requirement_email", "Draft requirement email", "Draft requirement email", "00000000-0000-4000-8000-000000000083"],
] as const;

async function openDealWithDocSkills(
  t: TestContext,
  skills: readonly (typeof docSkillFixtures)[number][],
  clientPortalUrl: string | null = null,
) {
  const launches: string[] = [];
  const states = new Map<string, "working" | "waiting_on_you" | "done">();
  const created_at = "2026-11-25T17:00:00Z";
  const { page, origin } = await openDeal(
    t,
    1440,
    900,
    [],
    [],
    { client_portal_url: clientPortalUrl },
    { engineSignIn: true },
    {
      actor: () => "joe",
      async respond(request) {
        const { pathname } = new URL(request.url);
        if (pathname === "/api/engine/doc/conversations")
          return Response.json({ conversations: [], next_before: null });
        for (const [skill, title, , chat] of skills) {
          if (pathname === `/api/engine/doc/conversations/${chat}`)
            return Response.json({
              conversation: { id: chat, title, created_at },
              turns: [
                {
                  id: proposedId,
                  position: 1,
                  created_at,
                  question: title,
                  idempotency_key: confirmedId,
                  context: { kind: "deal", id: dealId, skill },
                  draft_review: null,
                  state: "answered",
                  answer: { kind: "answer", text: `Exact ${title} chat`, sources: [], proposal: null },
                  confirmation: null,
                  waiting_reason: null,
                },
              ],
            });
          if (pathname !== `/api/engine/doc/skill-sessions/deal/${dealId}/${skill}`) continue;
          if (request.method === "POST") {
            assert.equal(request.headers.get("x-carr-csrf"), "synthetic-csrf");
            assert.match((await request.json()).idempotency_key, /^[\da-f-]{36}$/);
            launches.push(skill);
            states.set(skill, "working");
          }
          const state = states.get(skill);
          return Response.json({
            skill,
            title,
            record: { ref: { kind: "deal", id: dealId }, label: "Example Cedar Dental Relocation" },
            conversation_id: state ? chat : null,
            state: state ?? "not_started",
            completed_at: state === "done" ? created_at : null,
          });
        }
      },
    },
  );
  return { page, origin, launches, states };
}

test("Deal Overview launches and reopens all three exact Doc skill sessions", async (t) => {
  const skills = docSkillFixtures;
  const { page, origin, launches, states } = await openDealWithDocSkills(t, skills);
  const dealPage = `${origin}/deals?mode=live&deal=${dealId}`;
  const actions = page.getByRole("region", { name: "Ask Doc about this deal" });
  await page.getByText("Draft requirement email", { exact: true }).first().waitFor();
  for (const [skill, title, doneTitle, chat] of skills) {
    await actions.getByRole("button", { name: title, exact: true }).click({ timeout: 5000 });
    await page.waitForURL(`**/doc-chats?*chat=${chat}*`);
    await expect(page.getByText(`Exact ${title} chat`)).toBeVisible();
    for (const [state, label] of [
      ["working", /Started/],
      ["waiting_on_you", /Needs your input/],
      ["done", new RegExp(`${doneTitle}.*Nov 25`)],
    ] as const) {
      states.set(skill, state);
      await page.goto(dealPage);
      const link = actions.getByRole("link", { name: label });
      await link.click();
      await page.waitForURL(`**/doc-chats?*chat=${chat}*`);
      await expect(page.getByText(`Exact ${title} chat`)).toBeVisible();
    }
    await page.goto(dealPage);
  }
  assert.deepEqual(
    launches,
    skills.map(([skill]) => skill),
  );
  await page.locator("#requirementEmail summary").click();
  await expect(page.getByRole("button", { name: "Copy email draft" })).toBeVisible();
});

for (const [tab, name] of [
  ["client-portal", "Client website"],
  ["tours", "Tours"],
] as const) {
  test(`${name} launches and reopens the exact client website skill session`, async (t) => {
    const website = docSkillFixtures[0];
    const [skill, title, , chat] = website;
    const { page, origin, launches, states } = await openDealWithDocSkills(t, [website]);
    const panel = page.getByRole("tabpanel", { name });
    await page.getByRole("tab", { name, exact: true }).click();
    if (tab === "tours") await expect(panel.getByRole("button", { name: "Plan tour" })).toBeVisible();
    await panel.getByRole("button", { name: title, exact: true }).click({ timeout: 5000 });
    await page.waitForURL(`**/doc-chats?*chat=${chat}*`);
    await expect(page.getByText(`Exact ${title} chat`)).toBeVisible();
    for (const [state, label] of [
      ["working", "Started"],
      ["waiting_on_you", "Needs your input"],
      ["done", "Built Nov 25"],
    ] as const) {
      states.set(skill, state);
      await page.goto(`${origin}/deals?mode=live&deal=${dealId}&tab=${tab}`);
      await panel.getByRole("link", { name: `${title} · ${label}`, exact: true }).click({ timeout: 5000 });
      await page.waitForURL(`**/doc-chats?*chat=${chat}*`);
      await expect(page.getByText(`Exact ${title} chat`)).toBeVisible();
    }
    await page.goto(`${origin}/deals?mode=live&deal=${dealId}`);
    await expect(page.getByRole("link", { name: `${title} · Built Nov 25`, exact: true })).toBeVisible();
    states.set(skill, "waiting_on_you");
    await page.getByRole("tab", { name, exact: true }).click();
    await expect(panel.getByRole("link", { name: `${title} · Needs your input`, exact: true })).toBeVisible();
    assert.deepEqual(launches, [skill]);
  });
}

test("a deal with a published website offers the update skill only in Overview", async (t) => {
  const { page } = await openDealWithDocSkills(t, [docSkillFixtures[0]], "https://example.com/portal/cedar");
  await expect(page.getByRole("button", { name: "Update client website", exact: true })).toBeEnabled();
  for (const name of ["Client website", "Tours"]) {
    await page.getByRole("tab", { name, exact: true }).click();
    const panel = page.getByRole("tabpanel", { name });
    await expect(
      panel.getByRole("button", { name: name === "Tours" ? "Plan tour" : "Copy client link" }),
    ).toBeVisible();
    await expect(panel.getByRole("button", { name: /client website/i })).toHaveCount(0);
  }
});

test("Overview Communication enforces partner-scoped summaries, deduplication, exact thread access, empty vs failed states, and recovery Retry", async (t) => {
  let actor: "joe" | "dell" = "joe";
  let mode: "many" | "empty" | "missing-correspondence" | "fail-detail" = "many";
  let detailReads = 0;
  const finishBoard = Promise.withResolvers<void>();
  let boardReleased = false;
  t.after(() => finishBoard.resolve());
  const joeEmailId = "00000000-0000-4000-8000-00000000e101";
  const dellEmailId = "00000000-0000-4000-8000-00000000e102";
  const callId = "00000000-0000-4000-8000-00000000c103";
  const buildDetail = (readMode: typeof mode) => {
    if (readMode === "empty") {
      return {
        id: dealId,
        deal_id: dealId,
        name: "Example Cedar Dental Relocation",
        phase: "site_selection",
        owner: "joe",
        seen: 4,
        next_deal_saves: true,
        next_actions: [],
        critical_dates: [],
        email_follow_ups: [],
        correspondence: [],
        activities: [],
        thread: [],
        documents: [],
      };
    }
    const correspondence = [
      {
        kind: "email",
        activity_id: joeEmailId,
        sender_name: "Pat Example",
        sender: "pat@example.test",
        subject: "Example Joe mailbox subject",
        summary: actor === "joe" ? "Joe summary: Pat sent the floor plan." : null,
        happened_at: "2026-11-25T16:00:00Z",
      },
      {
        kind: "email",
        activity_id: dellEmailId,
        sender_name: "Sam Example",
        sender: "sam@example.test",
        subject: "Example Dell mailbox subject",
        summary: actor === "dell" ? "Dell summary: Sam confirmed tour time." : null,
        happened_at: "2026-11-25T15:00:00Z",
      },
    ];
    return {
      id: dealId,
      deal_id: dealId,
      name: "Example Cedar Dental Relocation",
      phase: "site_selection",
      owner: "joe",
      seen: 4,
      next_deal_saves: true,
      next_actions: [],
      critical_dates: [],
      email_follow_ups: [],
      ...(readMode === "missing-correspondence" ? {} : { correspondence }),
      activities: [
        // Overlapping activity/correspondence ID before the cut of 8.
        {
          id: dellEmailId,
          kind: "email",
          summary: "Foreign mailbox body that must never leak",
          occurred_at: "2026-11-25T15:00:00Z",
        },
        {
          id: callId,
          kind: "call",
          actor: "joe",
          summary: "Called landlord about parking ratio",
          occurred_at: "2026-11-25T14:00:00Z",
        },
      ],
      thread: Array.from({ length: 6 }, (_, index) => ({
        id: `00000000-0000-4000-8000-0000000e20${String(index).padStart(2, "0")}`,
        kind: "note",
        text: index === 0 && boardReleased ? "Note from the background refresh" : `Distinct event note ${index}`,
        actor: index % 2 ? "dell" : "joe",
        created_at: `2026-11-${String(24 - index).padStart(2, "0")}T12:00:00Z`,
      })),
      documents: [],
    };
  };

  const { page, origin } = await openDeal(
    t,
    1440,
    900,
    [],
    [],
    {},
    { engineSignIn: true },
    {
      actor: () => actor,
      async respond(request): Promise<Response | undefined> {
        const { pathname } = new URL(request.url);
        if (pathname === "/api/engine/deals" && mode === "missing-correspondence") {
          await finishBoard.promise;
          boardReleased = true;
        }
        if (pathname === `/api/engine/deals/${dealId}`) {
          detailReads++;
          const requestedMode = mode;
          const retryClicked =
            (requestedMode === "missing-correspondence" || requestedMode === "fail-detail") &&
            (await page.evaluate(() => document.documentElement.hasAttribute("data-fixture-retry-clicked")));
          const readMode = retryClicked ? "many" : requestedMode;
          if (readMode === "fail-detail") return Response.json({ error: "unavailable" }, { status: 503 });
          return Response.json(buildDetail(readMode));
        }
        if (pathname === `/api/engine/deals/${dealId}/emails/${joeEmailId}`) {
          return Response.json({
            thread:
              actor === "joe"
                ? [
                    {
                      activity_id: joeEmailId,
                      sender_name: "Pat Example",
                      happened_at: "2026-11-25T16:00:00Z",
                      body: "Joe mailbox body: floor plan attached.",
                      folded: null,
                    },
                  ]
                : [],
          });
        }
        if (pathname === `/api/engine/deals/${dealId}/emails/${dellEmailId}`) {
          return Response.json({
            thread:
              actor === "dell"
                ? [
                    {
                      activity_id: dellEmailId,
                      sender_name: "Sam Example",
                      happened_at: "2026-11-25T15:00:00Z",
                      body: "Dell mailbox body: tour confirmed for Tuesday.",
                      folded: null,
                    },
                  ]
                : [],
          });
        }
        if (pathname.startsWith(`/api/engine/doc/skill-sessions/deal/${dealId}/`)) {
          return Response.json({ error: "not_found" }, { status: 404 });
        }
        return undefined;
      },
    },
  );

  const overview = page.getByRole("tabpanel", { name: "Overview" });
  const comm = overview.getByRole("region", { name: "Communication" });
  await comm.getByText("Joe summary: Pat sent the floor plan.", { exact: true }).waitFor();
  assert.deepEqual(await comm.locator(".activity-title").allTextContents(), [
    "Joe summary: Pat sent the floor plan.",
    "Example Dell mailbox subject",
    "Called landlord about parking ratio",
    "Distinct event note 0",
    "Distinct event note 1",
    "Distinct event note 2",
    "Distinct event note 3",
    "Distinct event note 4",
  ]);
  assert.equal(await comm.getByText(/Foreign mailbox body/).count(), 0);

  // Joe opens his own email thread and sees its body; opening Dell's email shows no foreign body.
  await comm.getByRole("button", { name: /Joe summary: Pat sent the floor plan/ }).click();
  const activity = page.getByRole("tabpanel", { name: "Activity" });
  await activity.getByText("Joe mailbox body: floor plan attached.", { exact: true }).waitFor();
  await page.getByRole("tab", { name: "Overview" }).click();
  await comm.getByRole("button", { name: /Example Dell mailbox subject/ }).click();
  await activity.getByText("This email's text isn't in your mailbox.", { exact: true }).waitFor();
  assert.equal(await activity.getByText(/Dell mailbox body/).count(), 0);

  // Switch to Dell: Dell gets Dell's saved summary, Joe's subject fallback, and no Joe body.
  actor = "dell";
  await page.goto(`${origin}/deals?mode=live&deal=${dealId}`);
  await comm.getByText("Dell summary: Sam confirmed tour time.", { exact: true }).waitFor();
  assert.deepEqual(await comm.locator(".activity-title").allTextContents(), [
    "Example Joe mailbox subject",
    "Dell summary: Sam confirmed tour time.",
    "Called landlord about parking ratio",
    "Distinct event note 0",
    "Distinct event note 1",
    "Distinct event note 2",
    "Distinct event note 3",
    "Distinct event note 4",
  ]);
  await comm.getByRole("button", { name: /Dell summary: Sam confirmed tour time/ }).click();
  await activity.getByText("Dell mailbox body: tour confirmed for Tuesday.", { exact: true }).waitFor();
  await page.getByRole("tab", { name: "Overview" }).click();
  await comm.getByRole("button", { name: /Example Joe mailbox subject/ }).click();
  await activity.getByText("This email's text isn't in your mailbox.", { exact: true }).waitFor();
  assert.equal(await activity.getByText(/Joe mailbox body/).count(), 0);

  // Empty state says No activity yet and has no Retry button.
  mode = "empty";
  await page.goto(`${origin}/deals?mode=live&deal=${dealId}`);
  await comm.getByText("No activity yet", { exact: true }).waitFor();
  assert.equal(await comm.getByRole("button", { name: "Retry", exact: true }).count(), 0);

  // Only an actual Retry click lets the fixture recover.
  await page.addInitScript(() => {
    document.addEventListener(
      "click",
      ({ target }) => {
        if (
          target instanceof HTMLButtonElement &&
          target.matches("[data-refresh-detail]") &&
          target.textContent === "Retry"
        ) {
          document.documentElement.dataset.fixtureRetryClicked = "";
        }
      },
      { capture: true },
    );
  });

  // Failed correspondence read differs from empty and Retry performs a real recovery read.
  mode = "missing-correspondence";
  await page.goto(`${origin}/deals?mode=live&deal=${dealId}`);
  await comm.getByText("Communication couldn’t be loaded.", { exact: true }).waitFor();
  assert.equal(await comm.getByText("No activity yet", { exact: true }).count(), 0);
  const retry = comm.getByRole("button", { name: "Retry", exact: true });
  // A late startup board response can trigger a second detail read.
  finishBoard.resolve();
  await comm.getByText("Note from the background refresh", { exact: true }).waitFor();
  assert.equal(await retry.count(), 1, "the background read leaves Retry available");
  const readsBeforeRetry = detailReads;
  await retry.click();
  await comm.getByText("Dell summary: Sam confirmed tour time.", { exact: true }).waitFor();
  assert.ok(detailReads > readsBeforeRetry, "Retry performed a new read");

  // Full initial detail read failure also offers a real recovery Retry.
  mode = "fail-detail";
  await page.goto(`${origin}/deals?mode=live&deal=${dealId}`);
  const failRetry = page.locator("#panelBody").getByRole("button", { name: "Retry", exact: true });
  await failRetry.waitFor();
  const readsBeforeFailRetry = detailReads;
  await failRetry.click();
  await comm.getByText("Dell summary: Sam confirmed tour time.", { exact: true }).waitFor();
  assert.ok(detailReads > readsBeforeFailRetry, "initial failure Retry performed a new read");
});

test("a long client name fits a 360px screen", async (t) => {
  const client = "Example Exceptionally Long Dental Practice and Medical Group";
  const { page } = await openDeal(t, 360, 780, [], fourDates(), { client_name: client });
  const name = page.locator("#workspaceFacts").getByRole("link", { name: client });
  await name.waitFor();
  assert.equal(
    await name.evaluate((element) => {
      const parent = element.parentElement;
      return parent !== null && parent.scrollWidth <= parent.clientWidth && parent.scrollHeight <= parent.clientHeight;
    }),
    true,
    "the entire client name is visible",
  );
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

for (const width of [360, 1280]) {
  test(`Activity's controls align beside its heading at ${width}px`, async (t) => {
    const { page } = await openDeal(t, width, 780);
    await page.getByRole("tab", { name: "Activity" }).click();
    const activity = page.getByRole("tabpanel", { name: "Activity" });
    const find = activity.getByRole("button", { name: "Find in Activity" });
    const refresh = activity.getByRole("button", { name: "Refresh deal" });
    await refresh.waitFor();
    const [findBox, refreshBox, titleBox, freshnessBox, headingBox] = await Promise.all([
      find.boundingBox(),
      refresh.boundingBox(),
      activity.getByRole("heading", { name: "Activity", exact: true }).boundingBox(),
      activity.locator(".deal-freshness").boundingBox(),
      activity.locator(".workspace-tab-heading").boundingBox(),
    ]);
    assert.ok(
      findBox && refreshBox && titleBox && freshnessBox && headingBox,
      "the heading, Find and Refresh all show",
    );
    assert.ok(titleBox.x + titleBox.width <= findBox.x, "Find stays beside the heading");
    const gap = freshnessBox.x - (findBox.x + findBox.width);
    assert.ok(gap >= 0 && gap <= 12, `the refresh controls sit next to Find with a small gap, measured ${gap}px`);
    assert.ok(
      Math.abs(findBox.y + findBox.height / 2 - (refreshBox.y + refreshBox.height / 2)) <= 1,
      "Find and Refresh align vertically",
    );
    const refreshRight = refreshBox.x + refreshBox.width;
    assert.ok(refreshRight <= width, "Refresh stays within the page");
    assert.ok(Math.abs(refreshRight - (headingBox.x + headingBox.width)) <= 1, "Refresh aligns with the right edge");
  });
}
