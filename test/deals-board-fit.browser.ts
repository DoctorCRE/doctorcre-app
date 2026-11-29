import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import worker from "../src/worker.js";
import { chromium } from "./browser-harness.mjs";

const phases = ["pending", "research", "site_selection", "negotiation", "legal", "due_diligence", "closing"];
const names = [
  "Example Practitioner, DMD",
  "Example Northfield — Riverbend Purchase",
  "Example Imaging Partners – Second Office",
  "Example Dermatology Group",
  "Example Orthodontics – North / 5 Corners",
];
const deals = Array.from({ length: 70 }, (_, n) => ({
  id: `00000000-0000-4000-8000-${String(n + 1).padStart(12, "0")}`,
  name: `${names[n % names.length]} ${n + 1}`,
  owner: n % 2 ? "joe" : "dell",
  phase: phases[n % phases.length],
  operating_state: "active",
  attention: n % 5 === 0 ? { reason: "A next step is late." } : null,
  ...(n === 7 && {
    phase_change: {
      automatic: true,
      source: "call_capture",
      event_id: "example-phase-move",
      prior_phase: "research",
      phase: "pending",
      evidence_date: "2026-11-16",
      call: { happened_at: "2026-11-16T16:00:00Z" },
    },
  }),
  open_actions: [
    {
      id: `step-${n}`,
      description:
        "Call the landlord about the lease draft and confirm the dates, term, access and handover instructions before sending the revised schedule and proposed inspection times",
      owner: n % 2 ? "joe" : "dell",
      due_on: n % 3 === 0 ? "2026-11-18" : "2026-11-17",
    },
  ],
}));
const parkedDeal = {
  id: "00000000-0000-4000-8000-000000000071",
  name: "Example Parked Practice",
  owner: "joe",
  phase: "research",
  operating_state: "parked",
  parking_reason: "client_paused",
};
const prospects = Array.from({ length: 12 }, (_, n) => ({
  party_id: `00000000-0000-4000-9000-${String(n + 1).padStart(12, "0")}`,
  name: `Example Prospect Practice ${n + 1}`,
  how_found: "referral",
  owner: n % 3 ? "joe" : null,
  needs_attention: n % 4 === 0,
  follow_ups: [],
  latest_note: null,
  change_id: 1,
}));

const accounts = Array.from({ length: 9 }, (_, n) => ({
  account_client_id: `00000000-0000-4000-a000-${String(n + 1).padStart(12, "0")}`,
  account_name: `Example National Dental Partners ${n + 1}`,
  account_owner: n % 2 ? "joe" : "dell",
  open_deals: 12 - n,
  overdue_deals: n % 3,
  parked_deals: n % 2,
}));

async function openBoard(page: Page, view: "board" | "list" | "national" = "board", parked = parkedDeal) {
  const session = { actor: { slug: "joe" }, csrf_token: "synthetic-joe" };
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ENGINE_ROUTING: { get: async () => "on" },
    CARR: { fetch: async () => Response.json(session) },
    ENGINE: {
      fetch: async (request: Request) =>
        new URL(request.url).pathname.endsWith("/prospects")
          ? Response.json({ count: prospects.length, prospects })
          : Response.json({
              schema_version: "local-deals-board.v2",
              actor: "joe",
              deals: [...deals, parked],
              closed_deals: [],
              lost_deals: [],
              accounts,
            }),
    },
  };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env });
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
  await page.goto(`${server.origin}/deals?mode=live&view=${view}`);
  await page
    .locator(
      { list: ".deal-list .kanban-card", board: ".kanban-column[data-column] .kanban-card", national: ".account-card" }[
        view
      ],
    )
    .first()
    .waitFor();
  if (view !== "national") await page.locator("#prospectsLane h3").waitFor();
  return server;
}

// Words in deal names and phase names that the browser split across two lines.
const splitWords = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".kanban-card .card-open, .kanban-column > h3 button > span")].flatMap((element) =>
      [...(element.textContent ?? "").matchAll(/\S+/g)].flatMap((word) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        for (let offset = 0, node = walker.nextNode(); node; node = walker.nextNode()) {
          const length = node.textContent?.length ?? 0;
          if (word.index >= offset && word.index < offset + length) {
            range.setStart(node, word.index - offset);
            range.setEnd(node, Math.min(length, word.index - offset + word[0].length));
          }
          offset += length;
        }
        return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size > 1 ? [word[0]] : [];
      }),
    ),
  );

const phaseLines = (page: Page) =>
  page
    .locator(".kanban-column > h3 button")
    .evaluateAll((buttons) =>
      buttons.map((button) => [
        button.getAttribute("aria-label"),
        [...button.children].every(
          (part) => part.getBoundingClientRect().height < 1.8 * Number.parseFloat(getComputedStyle(part).fontSize),
        ),
      ]),
    );

const todayState = (page: Page) => page.locator(".app-layout").getAttribute("data-today");
const sidewaysFit = (page: Page) =>
  page.evaluate(() => ({
    board:
      (document.getElementById("kanban")?.scrollWidth ?? 0) <= (document.getElementById("kanban")?.clientWidth ?? 0),
    page: document.documentElement.scrollWidth <= innerWidth,
  }));

test("an open Today panel stays open and the board scrolls sideways inside itself", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  t.after(() => context.close());
  await context.addInitScript(() => localStorage.setItem("doctorcre:today:/deals", "open"));
  const page = await context.newPage();
  const server = await openBoard(page);
  t.after(() => server.close());
  assert.equal(await todayState(page), "open", "the partner's own choice is remembered");
  assert.equal((await sidewaysFit(page)).page, true, "the page itself never scrolls sideways");
  await page.locator("#appTodayToggle").click();
  assert.equal(await page.evaluate(() => localStorage.getItem("doctorcre:today:/deals")), "closed");
});

test("the Deals board keeps deals in reach on a phone and fits one screen on laptops", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const shots = "out/test-artifacts/deals-board-fit";
  await mkdir(shots, { recursive: true });

  for (const [width, height] of [
    [390, 844],
    [1200, 800],
    [1280, 800],
    [1440, 900],
    [1920, 1080],
  ] as const)
    for (const theme of ["light", "dark"] as const)
      await t.test(`${width} ${theme}`, async (t) => {
        const context = await browser.newContext({ viewport: { width, height } });
        t.after(() => context.close());
        await context.addInitScript((theme) => localStorage.setItem("dealroom-theme", theme), theme);
        const page = await context.newPage();
        const server = await openBoard(page);
        t.after(() => server.close());
        await page.screenshot({ path: `${shots}/board-${width}-${theme}.png` });

        assert.deepEqual(await splitWords(page), [], "no deal or phase name breaks inside a word");
        assert.equal(
          await page.locator(".kanban-column[data-column] .kanban-card time").count(),
          0,
          "a deal card shows no due date or late count",
        );
        if (width > 760) {
          const headers = await page
            .locator("#prospectsLane > h3, .kanban-column[data-column] > h3")
            .evaluateAll((headers) =>
              headers.map((header) => {
                const count = header.querySelector("small");
                const name = document.createRange();
                name.setStart(header, 0);
                if (count) name.setEndBefore(count);
                const gap = count ? count.getBoundingClientRect().left - name.getBoundingClientRect().right : 0;
                return { bottom: Math.round(header.getBoundingClientRect().bottom), countFollowsName: gap <= 16 };
              }),
            );
          assert.equal(
            new Set(headers.map((h) => h.bottom)).size,
            1,
            "the Prospects header shares the phase headers' line",
          );
          if (width >= 1280)
            assert.deepEqual(
              await page.locator(".kanban-column[data-column] .kanban-card").evaluateAll((cards) =>
                cards.flatMap((card) => {
                  const badge = card.querySelector(".deal-board-badge")?.getBoundingClientRect();
                  const owner = card.querySelector(".owner")?.getBoundingClientRect();
                  return badge && owner && owner.top > badge.bottom ? [card.getAttribute("aria-label")] : [];
                }),
              ),
              [],
              "the badge and the owner share one row",
            );
          assert.ok(
            headers.every((h) => h.countFollowsName),
            "each count sits right after its name, Prospects as the phases",
          );
        }
        assert.ok(
          (await phaseLines(page)).every(([, oneLine]) => oneLine),
          "each phase name and count sit on one line",
        );
        if (width > 760) {
          assert.equal(await todayState(page), "closed", "Today starts collapsed on the Deals board");
          assert.deepEqual(await sidewaysFit(page), { board: true, page: true }, "nothing scrolls sideways");
          assert.equal(
            await page
              .locator('.kanban-column[data-column="pending"] > h3 button > span')
              .evaluate((name) => name.scrollWidth <= name.clientWidth),
            true,
            "Prospective Client shows in full",
          );
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight),
            true,
            "the board fits the screen without page scrolling",
          );
          const column = page.locator('.kanban-column[data-column="pending"]');
          const bottom = await column.evaluate((column) => {
            column.scrollTop = column.scrollHeight;
            return Math.round(column.getBoundingClientRect().bottom);
          });
          assert.ok(bottom <= height, "a full column ends on screen");
          assert.ok(await column.evaluate((column) => column.scrollTop > 0), "a full column scrolls inside itself");
          assert.equal(await column.locator("h3").isVisible(), true, "its phase name stays in view");
          return;
        }

        const lanes = await page
          .locator(".kanban > .kanban-column")
          .evaluateAll((lanes) =>
            lanes.map((lane) => [lane.id || lane.dataset.column, lane.getBoundingClientRect().top]),
          );
        const sorted = [...lanes].sort((a, b) => Number(a[1]) - Number(b[1])).map(([name]) => name);
        assert.equal(sorted.at(-1), "prospectsLane", "the Prospects lane comes after the deal phases");
        const board = await page
          .locator("#kanban")
          .evaluate((board) => ({ scrolls: board.scrollHeight > board.clientHeight + 1 }));
        assert.equal(board.scrolls, false, "the board scrolls with the page, not in its own box");
        const card = await page.locator(".kanban-column[data-column] .kanban-card").first().boundingBox();
        const nav = await page.locator("#appShell").boundingBox();
        assert.ok(card && nav && card.y + card.height <= nav.y, "the first deal is whole on the first screen");
      });
});

test("the board scrolls with no visible bar and a faint thumb shows only while a column scrolls", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const server = await openBoard(page);
  t.after(() => server.close());
  const column = page.locator('.kanban-column[data-column="pending"]');
  assert.deepEqual(
    await page
      .locator("#kanban, .kanban-column[data-column]")
      .evaluateAll((scrollers) => [...new Set(scrollers.map((s) => getComputedStyle(s).scrollbarWidth))]),
    ["none"],
    "neither the board nor a column draws a scroll bar",
  );
  assert.equal(await page.locator(".scroll-thumb").count(), 0, "no thumb before scrolling");

  const box = await column.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 400);
  const thumb = page.locator(".scroll-thumb");
  await thumb.waitFor();
  assert.ok(await column.evaluate((c) => c.scrollTop > 0), "the wheel scrolls the column");
  const shown = await thumb.boundingBox();
  assert.ok(shown && shown.width <= 4, "the thumb is thin");
  assert.ok(shown.x >= box.x && shown.x + shown.width <= box.x + box.width, "the thumb sits on its column");
  assert.ok(shown.y >= box.y && shown.y + shown.height <= box.y + box.height + 1, "the thumb stays inside its column");
  const alpha = await thumb.evaluate((t) =>
    Number(/[\d.]+(?=\)$)/.exec(getComputedStyle(t).backgroundColor)?.[0] ?? 1),
  );
  assert.ok(alpha <= 0.3, `the thumb is faint (${alpha})`);
  await thumb.waitFor({ state: "detached" });
});

test("a sideways board scroll shows no thumb", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  const server = await openBoard(page);
  t.after(() => server.close());
  const board = page.locator("#kanban");
  // A short window leaves the board itself scrolling both ways; a fixed height stands in for it.
  await board.evaluate((k) => {
    k.style.flex = "none";
    k.style.minHeight = "0";
    k.style.height = "240px";
  });
  const scroll = (axis: "scrollLeft" | "scrollTop") =>
    board.evaluate(
      (k, axis) =>
        new Promise<number>((resolve) => {
          k.addEventListener("scroll", () => resolve(k[axis]), { once: true });
          k[axis] = 60;
        }),
      axis,
    );
  assert.ok((await scroll("scrollLeft")) > 0, "the board moved sideways");
  assert.equal(await page.locator(".scroll-thumb").count(), 0, "no up-and-down thumb for a sideways scroll");
  assert.ok((await scroll("scrollTop")) > 0, "the board moved down");
  assert.equal(await page.locator(".scroll-thumb").count(), 1, "moving down still shows the thumb");
});

test("with reduced motion the thumb holds, then leaves without fading", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  t.after(() => context.close());
  await context.addInitScript(() =>
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: "light" })),
  );
  const page = await context.newPage();
  const server = await openBoard(page);
  t.after(() => server.close());
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  const box = await page.locator('.kanban-column[data-column="pending"]').boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 400);
  const thumb = page.locator(".scroll-thumb");
  await thumb.waitFor();
  await mkdir("out/test-artifacts/deals-board-fit", { recursive: true });
  await page.screenshot({ path: "out/test-artifacts/deals-board-fit/thumb-light-reduced.png" });
  const opacities = await thumb.evaluate((t) =>
    t
      .getAnimations()
      .flatMap(({ effect }) =>
        effect instanceof KeyframeEffect ? effect.getKeyframes().map((k) => Number(k.opacity ?? 1)) : [],
      ),
  );
  assert.ok(opacities.length > 0 && opacities.every((o) => o === 1), `the thumb never fades (${opacities})`);
  await thumb.waitFor({ state: "detached" });
});

test("the Deals list and the Prospects lane never cover each other", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const shots = "out/test-artifacts/deals-list-fit";
  await mkdir(shots, { recursive: true });

  for (const [width, height, today] of [
    [390, 844, "closed"],
    [1280, 599, "closed"],
    [1280, 599, "open"],
    [1440, 779, "closed"],
    [1440, 779, "open"],
  ] as const)
    await t.test(`${width} Today ${today}`, async (t) => {
      const context = await browser.newContext({ viewport: { width, height } });
      t.after(() => context.close());
      await context.addInitScript((today) => localStorage.setItem("doctorcre:today:/deals", today), today);
      const page = await context.newPage();
      const server = await openBoard(page, "list");
      t.after(() => server.close());
      await page.screenshot({ path: `${shots}/list-${width}-today-${today}.png` });

      const covered = await page.evaluate(() => {
        const lane = document.getElementById("prospectsLane")?.getBoundingClientRect();
        return [...document.querySelectorAll(".deal-list .kanban-card")].flatMap((row) => {
          const box = row.getBoundingClientRect();
          return lane && box.bottom > lane.top && box.top < lane.bottom ? [row.textContent?.trim().slice(0, 40)] : [];
        });
      });
      assert.deepEqual(covered, [], "no deal row sits under the Prospects lane");
      if (width > 760) {
        const row = page.locator(".deal-list .kanban-card").first();
        const size = (selector: string) =>
          row.locator(selector).evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize));
        assert.ok(
          (await size(".deal-list-next-step")) < (await size(".work-card-title")),
          "the next step is caption text under the deal's name size",
        );
        assert.ok(((await row.boundingBox())?.height ?? 99) <= 64, "a list row is at most 64px tall");
      }
      const lane = page.locator("#prospectsLane");
      await lane.scrollIntoViewIfNeeded();
      assert.equal(
        await lane.evaluate((lane) => lane.scrollHeight <= lane.clientHeight + 1),
        true,
        "the Prospects lane shows whole after the last deal",
      );
      assert.equal(await page.getByRole("button", { name: "Add prospect" }).isVisible(), true);
      await page.screenshot({ path: `${shots}/list-${width}-today-${today}-prospects.png` });
      if (width > 760)
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight),
          true,
          "the list fits the screen without page scrolling",
        );
    });
});

test("Deals List groups each open deal once in Board phase order and keeps Parked collapsed", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 779 } });
  const server = await openBoard(page, "list");
  t.after(() => server.close());
  const list = page.locator(".deal-list");
  const headings = list.getByRole("heading", { level: 3 });
  assert.deepEqual(
    (await headings.allTextContents()).map((name) => name.trim().replace(/\s+/g, " ")),
    [
      "Prospective Client",
      "Research",
      "Site Selection",
      "Negotiating",
      "Legal",
      "Due Diligence",
      "Closing",
      "Parked",
    ].map((name) => (name === "Parked" ? "Parked 1" : `${name} 10`)),
  );
  const ids = await list.locator(".deal-row").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-id")));
  assert.deepEqual([...ids].sort(), deals.map((deal) => deal.id).sort());
  for (const [index, phase] of phases.entries()) {
    const section = headings.nth(index).locator("..");
    assert.deepEqual(
      (await section.locator(".deal-row").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-id")))).sort(),
      deals
        .filter((deal) => deal.phase === phase)
        .map((deal) => deal.id)
        .sort(),
    );
  }
  const research = list.getByRole("button", { name: "Research 10" });
  assert.equal(await research.getAttribute("aria-expanded"), "true");
  await research.press("Space");
  assert.equal(await research.getAttribute("aria-expanded"), "false");
  assert.equal(await list.locator(".deal-row:visible").count(), 60);
  assert.equal(await research.evaluate((button) => button === document.activeElement), true);
  await research.press("Enter");
  assert.equal(await list.locator(".deal-row:visible").count(), 70);

  const parked = list.getByRole("button", { name: "Parked 1" });
  assert.equal(await parked.getAttribute("aria-expanded"), "false");
  await parked.press("Enter");
  assert.equal(await page.getByRole("button", { name: "Parked", exact: true }).getAttribute("aria-pressed"), "true");
  const row = list.locator(".deal-row").last();
  assert.equal(await row.getByRole("button", { name: parkedDeal.name }).count(), 1);
  await row.getByRole("button", { name: "Parking", exact: true }).press("Enter");
  assert.equal(await row.getByRole("button", { name: "Revive" }).isVisible(), true);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Parked", exact: true }).click();
  assert.equal(await parked.getAttribute("aria-expanded"), "false");

  await page.locator("#boardView").click();
  const boardColors = await page
    .locator(".kanban-column[data-column]")
    .evaluateAll((columns) => columns.map((column) => getComputedStyle(column).getPropertyValue("--phase")));
  await page.locator("#listView").click();
  const listColors = await headings
    .locator("button:not([data-collapse-stage='parked'])")
    .evaluateAll((buttons) => buttons.map((button) => getComputedStyle(button, "::before").backgroundColor));
  const tokenColors = await page.evaluate((colors) => {
    const sample = document.createElement("span");
    document.body.append(sample);
    const resolved = colors.map((color) => {
      sample.style.color = color;
      return getComputedStyle(sample).color;
    });
    sample.remove();
    return resolved;
  }, boardColors);
  assert.deepEqual(listColors, tokenColors, "List dots use the matching Board phase colors");
});

test("Deals List row density follows the pointer and keeps move receipts reachable", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height] of [
    [1280, 640],
    [390, 844],
  ] as const)
    for (const hasTouch of [false, true])
      await t.test(`${width}x${height}, ${hasTouch ? "coarse" : "fine"} pointer`, async (t) => {
        const page = await browser.newPage({ viewport: { width, height }, hasTouch, isMobile: width === 390 });
        t.after(() => page.close());
        await page.clock.setFixedTime(new Date("2026-11-18T18:00:00Z"));
        const server = await openBoard(page, "list");
        t.after(() => server.close());

        assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), hasTouch);
        const desktop = width >= 1024;
        const list = page.locator(".deal-list");
        const rows = list.locator(".deal-row");
        const plain = rows.filter({ has: page.getByRole("button", { name: `${names[0]} 1`, exact: true }) });
        const moved = rows.filter({ hasText: "Moved automatically" });
        const [plainBox, movedBox] = await Promise.all([plain.boundingBox(), moved.boundingBox()]);
        assert.ok(plainBox && movedBox);
        t.diagnostic(`Row heights in CSS px: plain ${plainBox.height}, automatic move ${movedBox.height}`);
        const maxHeight = desktop ? (hasTouch ? 45 : 40) : hasTouch ? 76 : 64;
        const minHeight = hasTouch ? 44 : 34;
        for (const box of [plainBox, movedBox])
          assert.ok(
            box.height >= minHeight && box.height <= maxHeight,
            `row height ${box.height} outside ${minHeight}–${maxHeight}`,
          );

        if (desktop && !hasTouch) {
          const board = await page.locator("#kanban").boundingBox();
          assert.ok(board);
          const visible = await rows.evaluateAll(
            (rows, { y, height }) =>
              rows.filter((row) => {
                const box = row.getBoundingClientRect();
                return box.top >= y && box.bottom <= y + height;
              }).length,
            board,
          );
          t.diagnostic(`${visible} deal rows fit without scrolling`);
          assert.ok(visible >= 11);
        }
        const targets = list.locator("h3 button, .deal-row :is(button, summary):visible");
        assert.deepEqual(
          await targets.evaluateAll(
            (buttons, coarse) =>
              buttons.flatMap((button) => {
                const { width, height } = button.getBoundingClientRect();
                const fits = coarse ? width >= 44 && height >= 44 : height >= 28 && height <= 32;
                return fits ? [] : [{ label: button.textContent?.trim(), width, height }];
              }),
            hasTouch,
          ),
          [],
          "phase toggles, deal names and details controls follow pointer sizing",
        );

        const receipt = moved.locator("summary").filter({ hasText: "Moved automatically" });
        const evidence = moved.getByText("Mon, Nov 16, 2026", { exact: true });
        assert.equal(await evidence.isVisible(), false);
        await receipt.press("Enter");
        assert.equal(await evidence.isVisible(), true);
        assert.equal(await moved.getByText(/Call on/).isVisible(), true);
        assert.equal(await moved.getByRole("button", { name: "Undo", exact: true }).count(), 0);
        assert.equal((await moved.boundingBox())?.height, movedBox.height);
        await receipt.press("Enter");
        assert.equal(await evidence.isVisible(), false);
        assert.equal(await receipt.evaluate((button) => button === document.activeElement), true);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      });
});

for (const hasTouch of [true, false])
  test(`a parked List row keeps all its actions reachable with a ${hasTouch ? "coarse" : "fine"} pointer at 390px`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch, isMobile: true });
    const parked = {
      ...parkedDeal,
      phase_change: deals[7]?.phase_change,
      client_portal_url: "https://example.invalid/client",
      vendors: [{ role: "lender", contact: { name: "Example Vendor Contact" } }],
    };
    const server = await openBoard(page, "list", parked);
    t.after(() => server.close());
    await page.getByRole("button", { name: "Parked", exact: true }).click();
    const row = page.locator(".deal-list").getByRole("article").filter({ hasText: parked.name });
    const controls = row.locator(":is(button, summary):visible");
    assert.deepEqual(
      await controls.evaluateAll(
        (nodes, coarse) =>
          nodes.flatMap((node) => {
            const { left, right, width, height } = node.getBoundingClientRect();
            const fits = coarse ? width >= 44 && height >= 44 : height >= 28 && height <= 32;
            return left >= 0 && right <= innerWidth && fits
              ? []
              : [{ label: node.textContent, left, right, width, height }];
          }),
        hasTouch,
      ),
      [],
    );
    assert.equal(await controls.count(), 6);
    if (!hasTouch) assert.ok(((await row.boundingBox())?.height ?? Infinity) <= 64);
    await row.locator(".deal-row-next").click({ button: "right" });
    const menu = page.getByRole("menu", { name: `Actions for ${parkedDeal.name}` });
    await menu.waitFor();
    assert.deepEqual(await menu.getByRole("menuitem").allTextContents(), ["Open", "Revive", "Client website"]);
  });

test("Deals List keeps dates, attention, owner and keyboard opening visible in both themes", async (t) => {
  const [todayDeal, lateDeal] = deals;
  assert.ok(todayDeal && lateDeal);
  const [step] = todayDeal.open_actions;
  assert.ok(step);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height] of [
    [390, 844],
    [1024, 720],
    [1280, 599],
    [1440, 779],
  ] as const)
    for (const theme of ["light", "dark"] as const)
      await t.test(`${width}x${height} ${theme}`, async (t) => {
        const context = await browser.newContext({
          viewport: { width, height },
          reducedMotion: "reduce",
          hasTouch: width === 390,
          isMobile: width === 390,
        });
        t.after(() => context.close());
        await context.addInitScript(
          (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
          theme,
        );
        const page = await context.newPage();
        await page.clock.setFixedTime(new Date("2026-11-18T18:00:00Z"));
        const server = await openBoard(page, "list");
        t.after(() => server.close());
        assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
        const row = page.locator(`.deal-row[data-id="${todayDeal.id}"]`);
        const nextStep = row.getByText(step.description, { exact: true });
        assert.equal(await nextStep.getAttribute("title"), step.description);
        assert.equal(
          await nextStep.evaluate((step) => {
            const style = getComputedStyle(step);
            return (
              style.textOverflow === "ellipsis" && style.whiteSpace === "nowrap" && step.scrollWidth > step.clientWidth
            );
          }),
          true,
          "the full step is available with an ellipsis in the row",
        );
        const name = row.getByRole("button", { name: todayDeal.name, exact: true });
        const due = row.getByText("Due today", { exact: true });
        const late = page.locator(`.deal-row[data-id="${lateDeal.id}"]`).getByText("Due Nov 17", { exact: true });
        const attention = row.getByText("Needs attention", { exact: true });
        const owner = row.getByTitle("Owner: Dell", { exact: true });
        assert.equal(await owner.getByText("Owner: Dell", { exact: true }).getAttribute("aria-hidden"), null);
        assert.equal(await owner.locator("[aria-hidden=true]").textContent(), "D");
        assert.equal(await owner.evaluate((stamp) => getComputedStyle(stamp).borderRadius), "50%");
        for (const [label, ink] of [
          [due, "--status-warn-ink"],
          [late, "--status-danger-ink"],
        ] as const)
          assert.equal(
            await label.evaluate((element, token) => {
              const style = getComputedStyle(element);
              const sample = document.createElement("span");
              sample.style.color = `var(${token})`;
              element.append(sample);
              const matches = style.color === getComputedStyle(sample).color;
              sample.remove();
              return matches;
            }, ink),
            true,
          );

        const boxes = await Promise.all(
          [name, nextStep, due, attention, owner].map((element) => element.boundingBox()),
        );
        for (const box of boxes) assert.ok(box && box.x >= 0 && box.x + box.width <= width);
        const [nameBox, stepBox, dueBox, attentionBox, ownerBox] = boxes;
        assert.ok(nameBox && stepBox && dueBox && attentionBox && ownerBox);
        const center = (box: { y: number; height: number }) => Math.round(box.y + box.height / 2);
        if (width === 390) assert.ok(nameBox.width >= 44 && nameBox.height >= 44);
        assert.equal(center(stepBox), center(dueBox));
        if (width >= 1024) {
          assert.equal(new Set(boxes.map((box) => box && center(box))).size, 1, "all row fields share one line");
          assert.ok(
            nameBox.x < stepBox.x && stepBox.x < dueBox.x && dueBox.x < attentionBox.x && attentionBox.x < ownerBox.x,
            JSON.stringify({ nameBox, stepBox, dueBox, attentionBox, ownerBox }),
          );
          assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), true);
        } else {
          assert.equal(center(nameBox), center(ownerBox));
          assert.ok(stepBox.y >= nameBox.y + nameBox.height, "the next step is on the second line");
          assert.equal(center(attentionBox), center(stepBox));
        }
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        assert.equal(await row.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
        const appearance = () =>
          row.evaluate((el) => {
            const style = getComputedStyle(el);
            return {
              background: style.backgroundColor,
              edges: [style.borderTopWidth, style.borderLeftWidth, style.borderRightWidth, style.borderBottomWidth],
              transition: style.transitionDuration,
              transform: style.transform,
            };
          });
        const resting = await appearance();
        assert.deepEqual(resting.edges, ["1px", "0px", "0px", "0px"]);
        assert.equal(resting.transition, "0s");
        if (width > 390) {
          await row.hover();
          const hovered = await appearance();
          assert.notEqual(hovered.background, resting.background);
          assert.equal(hovered.transform, "none");
        }
        const shots = "out/test-artifacts/deals-list-fit";
        await mkdir(shots, { recursive: true });
        await page.screenshot({ path: `${shots}/grouped-${width}-${theme}.png` });
        await name.press("Enter");
        await page.locator("#recordPanel").waitFor();
        assert.equal(await page.locator("#panelTitle").textContent(), todayDeal.name);
      });
});

// Controls and the labels and stamps a partner taps, by name, when shorter than a 44px touch target.
const shortTargets = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("button, a, input, select, label, [tabindex='0']")].flatMap((node) => {
      const box = node.getBoundingClientRect();
      return node.checkVisibility() && box.height > 0 && box.height < 44 ? [node.textContent?.trim()] : [];
    }),
  );

test("on a phone National Accounts names itself once and every tap target is full size", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  t.after(() => context.close());
  const page = await context.newPage();
  const server = await openBoard(page, "national");
  t.after(() => server.close());
  await page.locator("#syncStatus", { hasText: "Updated" }).waitFor();
  await page.screenshot({ path: "out/test-artifacts/deals-board-fit/national-390.png" });
  const names = await page.evaluate(
    () =>
      [...document.querySelectorAll("body *")].filter(
        (node) =>
          node.checkVisibility() &&
          node.getBoundingClientRect().width > 1 &&
          [...node.childNodes].some(
            (child) => child.nodeType === 3 && /^\s*National( Accounts)?\s*$/.test(child.textContent ?? ""),
          ),
      ).length,
  );
  assert.equal(names, 1, "the page names itself once");
  assert.deepEqual(await shortTargets(page), [], "the list's controls and Updated are full touch targets");
  await page.getByRole("button", { name: "Add national account" }).click();
  assert.deepEqual(await shortTargets(page), [], "the form's labels are full touch targets");
  await page.keyboard.press("Escape");
  await page.locator(".account-card").first().click();
  await page.locator("#dealFilter").waitFor();
  assert.deepEqual(await shortTargets(page), [], "an account's Show label is a full touch target");
});
