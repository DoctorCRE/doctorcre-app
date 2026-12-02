import assert from "node:assert/strict";
import test from "node:test";
import type { Locator, Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.mjs";
import { routeLeads } from "./leads-browser-fixture.mjs";

// Synthetic fixture data only: the seed's demo deals, with one parked so a list
// row carries a second control (Revive) for the menu to offer.
const TILE = { id: "d14", name: "Demo Surgical Practice", labels: ["Open"] };
const PARKED = { id: "d06", name: "Demo Orthodontics South", labels: ["Open", "Revive"] };

async function openDeals(page: Page, origin: string, theme: string, view: "board" | "list") {
  await page.addInitScript(
    (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
    theme,
  );
  await page.route("**/data/board-seed.json", async (route) => {
    const seed = await (await route.fetch()).json();
    const deal = seed.deals.find((row: { id: string }) => row.id === PARKED.id);
    Object.assign(deal, {
      operating_state: "parked",
      parking_reason: "other",
      parking_note: "Waiting on the sample lease",
    });
    await route.fulfill({ json: seed });
  });
  await page.goto(`${origin}/deals?mode=fixture`);
  await page.locator(`#kanban .kanban-card[data-id="${TILE.id}"]`).first().waitFor();
  assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
  if (view === "list") {
    await page.locator("#listView").click();
    await page.locator("#parkedToggle").click();
    await page.locator(`#kanban .deal-row[data-id="${PARKED.id}"]`).waitFor();
  }
}

const menuFor = (page: Page, name: string) => page.getByRole("menu", { name: `Actions for ${name}` });
const focusedText = (page: Page) => page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");

// A point on the card that is the card's own surface, not one of its controls.
async function plainPoint(card: Locator) {
  const point = await card.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const steps = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    const points = steps.flatMap((row) =>
      steps.map((column) => ({
        x: Math.round(box.left + (box.width * column) / 12),
        y: Math.round(box.top + (box.height * row) / 12),
      })),
    );
    const plain = points.find(({ x, y }) => {
      const hit = document.elementFromPoint(x, y);
      return (
        hit &&
        element.contains(hit) &&
        !hit.closest("button,a,input,select,textarea,label,details,.deal-vendor-details")
      );
    });
    return plain ?? null;
  });
  assert.ok(point, "the card has a plain surface to press");
  return point;
}

// A visible point away from the menu, the cards and every control. The space
// around it is clear too, since touch adjustment moves a tap onto a nearby control.
async function outsidePoint(page: Page) {
  const point = await page.evaluate(() => {
    const steps = Array.from({ length: 47 }, (_, i) => i + 1);
    const points = steps.flatMap((row) =>
      steps.map((column) => ({ x: (innerWidth * column) / 48, y: (innerHeight * row) / 48 })),
    );
    const reach = [-24, 0, 24];
    const plain = (x: number, y: number) => {
      const hit = document.elementFromPoint(x, y);
      return (
        hit &&
        !hit.closest(
          '.kanban-card,[data-inbox-row],[role="menu"],button,a,input,select,textarea,summary,label,nav,[role="navigation"],dialog',
        )
      );
    };
    return points.find(({ x, y }) => reach.every((dx) => reach.every((dy) => plain(x + dx, y + dy)))) ?? null;
  });
  assert.ok(point, "the page has a plain surface outside the menu");
  return { x: Math.round(point.x), y: Math.round(point.y) };
}

async function rightClick(page: Page, card: Locator) {
  // A repaint can reset the board's scroll; press only a card that is on screen.
  await card.scrollIntoViewIfNeeded();
  const point = await plainPoint(card);
  await page.mouse.click(point.x, point.y, { button: "right" });
}

async function assertInsideViewport(page: Page, menu: Locator) {
  const box = await menu.boundingBox();
  assert.ok(box, "the menu is rendered");
  const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert.ok(box.x >= 0 && box.y >= 0, `menu starts inside the viewport: ${JSON.stringify(box)}`);
  assert.ok(
    box.x + box.width <= size.width && box.y + box.height <= size.height,
    `menu ends inside the viewport: ${JSON.stringify(box)}`,
  );
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}

test("right-click on a Deals card opens a menu of that card's own controls", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { APP_ENV: "fixture", CARR: { fetch: async () => new Response("synthetic") } },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [1440, 390])
    for (const theme of ["light", "dark"] as const)
      for (const view of ["board", "list"] as const) {
        const page = await browser.newPage({
          viewport: { width, height: 900 },
          colorScheme: theme,
          reducedMotion: "reduce",
        });
        try {
          await openDeals(page, server.origin, theme, view);
          const kanban = page.locator("#kanban");
          const subject = view === "board" ? TILE : PARKED;
          const card = kanban.locator(
            `${view === "board" ? ".kanban-card:not(.deal-row)" : ".deal-row"}[data-id="${subject.id}"]`,
          );
          await card.scrollIntoViewIfNeeded();

          if (view === "list") {
            await rightClick(page, kanban.locator(`.deal-row[data-id="${TILE.id}"]`));
            assert.deepEqual(await menuFor(page, TILE.name).getByRole("menuitem").allInnerTexts(), TILE.labels);
            await page.keyboard.press("Escape");
          }

          // Right-click opens the card's menu with its own controls, focused on the first.
          await rightClick(page, card);
          const menu = menuFor(page, subject.name);
          await menu.waitFor();
          assert.equal(await page.getByRole("menu").count(), 1, "only one menu exists");
          assert.deepEqual(await menu.getByRole("menuitem").allInnerTexts(), subject.labels);
          assert.equal(await focusedText(page), "Open");
          await assertInsideViewport(page, menu);
          assert.equal(await kanban.locator('[data-lifted="true"]').count(), 0);

          // Arrow keys move focus and wrap at both ends.
          const labels = subject.labels;
          await page.keyboard.press("ArrowDown");
          assert.equal(await focusedText(page), labels[1 % labels.length]);
          await page.keyboard.press("ArrowDown");
          assert.equal(await focusedText(page), labels[2 % labels.length]);
          await page.keyboard.press("ArrowUp");
          assert.equal(await focusedText(page), labels[1 % labels.length]);
          await page.keyboard.press("Home");
          assert.equal(await focusedText(page), "Open");
          await page.keyboard.press("ArrowUp");
          assert.equal(await focusedText(page), labels.at(-1));
          assert.equal(await kanban.locator('[data-lifted="true"]').count(), 0, "menu keys never lift a card");

          // A repaint while the menu is open waits; the board repaints once it closes.
          await card.evaluate((element) => {
            element.dataset.beforeRepaint = "true";
          });
          await page.evaluate(() =>
            document.querySelector<HTMLButtonElement>('#boardChips [data-filter="all"]')?.click(),
          );
          await page.waitForTimeout(100);
          assert.equal(await menu.isVisible(), true, "the repaint does not remove the menu");
          assert.equal(await kanban.locator('[data-before-repaint="true"]').count(), 1, "the board waits for the menu");

          // Escape closes the menu and returns focus to the card.
          await page.keyboard.press("Escape");
          assert.equal(await page.getByRole("menu").count(), 0);
          await kanban.locator('[data-before-repaint="true"]').waitFor({ state: "detached" });
          assert.equal(
            await page.evaluate(() => {
              const active = document.activeElement;
              return active instanceof HTMLElement && active.matches(".kanban-card") ? active.dataset.id : null;
            }),
            subject.id,
          );

          // A pointer press outside closes it without acting.
          await rightClick(page, card);
          await menu.waitFor();
          const outside = await outsidePoint(page);
          await page.mouse.click(outside.x, outside.y);
          assert.equal(await page.getByRole("menu").count(), 0);
          assert.equal(new URL(page.url()).searchParams.get("deal"), null);

          // Enter on Open opens that deal's workspace, as clicking its name does.
          await rightClick(page, card);
          await menu.waitFor();
          assert.equal(await focusedText(page), "Open");
          await page.keyboard.press("Enter");
          await page.waitForURL((url) => url.searchParams.get("deal") === subject.id);
          await page.locator("#recordPanel").waitFor({ state: "visible" });
          assert.equal(await page.getByRole("menu").count(), 0);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        } finally {
          await page.close();
        }
      }
});

test("a long-press on a phone opens the card menu without opening the deal or dragging", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { APP_ENV: "fixture", CARR: { fetch: async () => new Response("synthetic") } },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const theme of ["light", "dark"] as const)
    for (const view of ["board", "list"] as const) {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      try {
        await openDeals(page, server.origin, theme, view);
        const subject = view === "board" ? TILE : PARKED;
        const card = page.locator(
          `#kanban ${view === "board" ? ".kanban-card:not(.deal-row)" : ".deal-row"}[data-id="${subject.id}"]`,
        );
        await card.scrollIntoViewIfNeeded();
        const point = await plainPoint(card);

        const cdp = await context.newCDPSession(page);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
        await page.waitForTimeout(800);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

        const menu = menuFor(page, subject.name);
        await menu.waitFor();
        await page.waitForTimeout(200);
        assert.equal(await page.getByRole("menu").count(), 1, "one long-press opens exactly one menu");
        assert.deepEqual(await menu.getByRole("menuitem").allInnerTexts(), subject.labels);
        assert.equal(new URL(page.url()).searchParams.get("deal"), null, "the long-press does not open the deal");
        assert.equal(await page.locator("#recordPanel").isVisible(), false);
        assert.equal(await page.locator('#kanban [data-dragging="true"]').count(), 0);
        assert.equal(await page.locator("#completionDialog[open]").count(), 0, "no move dialog");
        await assertInsideViewport(page, menu);

        // A tap outside closes the menu; a short tap on the card still opens the deal.
        // The phone board scrolls with the page and is all cards, so the plain space is above it.
        await page.evaluate(() => scrollTo(0, 0));
        const outside = await outsidePoint(page);
        await page.touchscreen.tap(outside.x, outside.y);
        assert.equal(await page.getByRole("menu").count(), 0);
        // Closing repaints the board, so find the card again before tapping it.
        await card.scrollIntoViewIfNeeded();
        const again = await plainPoint(card);
        await page.touchscreen.tap(again.x, again.y);
        await page.waitForURL((url) => url.searchParams.get("deal") === subject.id);
        assert.equal(await page.getByRole("menu").count(), 0);
      } finally {
        await context.close();
      }
    }
});

// Home's synthetic fixture inbox: two open tasks that can be marked done and snoozed.
const REVIEW = { id: "demo-review", title: "Review the practice tour follow-up" };
const CALL = { id: "demo-call", title: "Confirm next steps from the pipeline call" };

async function openHome(page: Page, origin: string, theme: string) {
  await page.addInitScript(
    (theme) =>
      localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } })),
    theme,
  );
  await page.goto(`${origin}/?mode=fixture`);
  await page.locator(`[data-inbox-row="${REVIEW.id}"] h3 a`).waitFor();
  assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
}

const homeRow = (page: Page, id: string) => page.locator(`[data-inbox-row="${id}"]`);
const rowLabels = (row: Locator) =>
  row
    .locator(":scope > button.home-done:not(:disabled), :scope > .inbox-actions > button:not(:disabled)")
    .evaluateAll((buttons) => buttons.map((button) => button.textContent?.trim() ?? ""));
const focusedIsTitleOf = (page: Page, id: string) =>
  page.evaluate((id) => document.activeElement === document.querySelector(`[data-inbox-row="${id}"] h3 a`), id);

test("right-click on a Home card opens a menu of that card's own actions", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { APP_ENV: "fixture", CARR: { fetch: async () => new Response("synthetic") } },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [1440, 390])
    for (const theme of ["light", "dark"] as const) {
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      try {
        await openHome(page, server.origin, theme);
        const row = homeRow(page, REVIEW.id);
        const labels = await rowLabels(row);
        assert.deepEqual(labels, ["Mark done", "Snooze"]);

        // Right-click opens the row's own actions, in its order, focused on the first.
        await rightClick(page, row);
        const menu = menuFor(page, REVIEW.title);
        await menu.waitFor();
        assert.equal(await page.getByRole("menu").count(), 1);
        assert.deepEqual(await menu.getByRole("menuitem").allInnerTexts(), labels);
        assert.equal(await focusedText(page), "Mark done");
        await assertInsideViewport(page, menu);

        // Arrow keys move inside the menu and wrap; they never move between rows.
        await page.keyboard.press("ArrowDown");
        assert.equal(await focusedText(page), "Snooze");
        await page.keyboard.press("ArrowDown");
        assert.equal(await focusedText(page), "Mark done");
        await page.keyboard.press("ArrowUp");
        assert.equal(await focusedText(page), "Snooze");
        assert.equal(await menu.isVisible(), true);

        // Escape closes the menu and focuses the row's title link.
        await page.keyboard.press("Escape");
        assert.equal(await page.getByRole("menu").count(), 0);
        assert.equal(await focusedIsTitleOf(page, REVIEW.id), true);

        // The keyboard menu key opens the same menu from a focused row control.
        await row.getByRole("button", { name: "Mark done", exact: true }).focus();
        await page.keyboard.press("ContextMenu");
        await menu.waitFor();
        assert.deepEqual(await menu.getByRole("menuitem").allInnerTexts(), labels);

        // A press outside closes it without acting.
        const outside = await outsidePoint(page);
        await page.mouse.click(outside.x, outside.y);
        assert.equal(await page.getByRole("menu").count(), 0);
        assert.equal(await page.getByRole("dialog", { name: "Snooze cards" }).count(), 0);

        // Enter on Snooze opens the snooze dialog; closing it returns to the row's Snooze button.
        await rightClick(page, row);
        await menu.waitFor();
        await page.keyboard.press("End");
        assert.equal(await focusedText(page), "Snooze");
        await page.keyboard.press("Enter");
        const snooze = page.getByRole("dialog", { name: "Snooze cards" });
        await snooze.waitFor();
        await page.keyboard.press("Escape");
        await snooze.waitFor({ state: "detached" });
        assert.equal(
          await row.getByRole("button", { name: "Snooze", exact: true }).evaluate((b) => b === document.activeElement),
          true,
        );

        // Enter on Mark done completes the card with the same Undo confirmation as a click.
        const call = homeRow(page, CALL.id);
        await rightClick(page, call);
        await menuFor(page, CALL.title).waitFor();
        assert.equal(await focusedText(page), "Mark done");
        await page.keyboard.press("Enter");
        const toast = page.locator(".toast").filter({ hasText: `Marked done: ${CALL.title}.` });
        await toast.getByRole("button", { name: "Undo", exact: true }).waitFor();
        assert.equal(await page.getByRole("menu").count(), 0);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      } finally {
        await page.close();
      }
    }
});

test("a long-press on a Home card opens its menu without opening, completing or snoozing it", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { APP_ENV: "fixture", CARR: { fetch: async () => new Response("synthetic") } },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const theme of ["light", "dark"] as const) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      colorScheme: theme,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    try {
      await openHome(page, server.origin, theme);
      const row = homeRow(page, REVIEW.id);
      await row.scrollIntoViewIfNeeded();
      const point = await plainPoint(row);
      const start = page.url();

      const cdp = await context.newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      await page.waitForTimeout(800);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

      const menu = menuFor(page, REVIEW.title);
      await menu.waitFor();
      await page.waitForTimeout(200);
      assert.equal(await page.getByRole("menu").count(), 1, "one long-press opens exactly one menu");
      assert.deepEqual(await menu.getByRole("menuitem").allInnerTexts(), await rowLabels(row));
      assert.equal(page.url(), start, "the long-press does not open the card");
      assert.equal(await row.locator("h3 a").getAttribute("aria-expanded"), "false");
      assert.equal(await page.getByRole("dialog", { name: "Snooze cards" }).count(), 0);
      assert.equal(await page.getByText(/^Marked done:/).count(), 0);
      await assertInsideViewport(page, menu);

      // A tap outside closes the menu; a short tap on the title still opens the card.
      const outside = await outsidePoint(page);
      await page.touchscreen.tap(outside.x, outside.y);
      assert.equal(await page.getByRole("menu").count(), 0);
      const title = row.locator("h3 a");
      const box = await title.boundingBox();
      assert.ok(box);
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await row.locator('h3 a[aria-expanded="true"]').waitFor();
      assert.equal(await page.getByRole("menu").count(), 0);

      // A quick left swipe still opens Snooze rather than the menu.
      await page.goto(start);
      const call = homeRow(page, CALL.id);
      await call.locator("h3 a").waitFor();
      await call.scrollIntoViewIfNeeded();
      const { y } = await plainPoint(call);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 260, y }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 120, y }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.getByRole("dialog", { name: "Snooze cards" }).waitFor();
      assert.equal(await page.getByRole("menu").count(), 0);

      // Once a long-press opens the menu, the same finger sliding 100 px left and lifting is no swipe.
      // The press lands on the detail line, clear of the links that touch adjustment snaps to.
      await page.keyboard.press("Escape");
      await page.getByRole("dialog", { name: "Snooze cards" }).waitFor({ state: "detached" });
      const detail = await call.locator(".inbox-why").boundingBox();
      assert.ok(detail);
      const line = Math.round(detail.y + detail.height / 2);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 340, y: line }] });
      await menuFor(page, CALL.title).waitFor();
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 240, y: line }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.waitForTimeout(300);
      assert.equal(await page.getByRole("dialog", { name: "Snooze cards" }).count(), 0, "the slide does not snooze");
      assert.equal(await page.getByRole("menu").count(), 1, "the menu stays open");
    } finally {
      await context.close();
    }
  }
});

test("a long-press never turns into a swipe, a slow one included, and lets later keys act", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { APP_ENV: "fixture", CARR: { fetch: async () => new Response("synthetic") } },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    reducedMotion: "reduce",
  });
  t.after(() => context.close());
  const page = await context.newPage();
  await openHome(page, server.origin, "light");

  // Drifting down cancels the pointer on a pan-y row; the finger then rests past
  // the settle time and slides left before it lifts.
  const call = homeRow(page, CALL.id);
  await call.scrollIntoViewIfNeeded();
  const detail = await call.locator(".inbox-why").boundingBox();
  assert.ok(detail);
  const line = Math.round(detail.y + detail.height / 2);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 340, y: line }] });
  await menuFor(page, CALL.title).waitFor();
  for (let drift = 5; drift <= 30; drift += 5)
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 340, y: line + drift }] });
  await page.waitForTimeout(900);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 230, y: line + 25 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(300);
  assert.equal(await page.getByRole("dialog", { name: "Snooze cards" }).count(), 0, "the slow slide does not snooze");

  // A browser that starts a touch drag cancels the pointer and then fires
  // dragstart; the menu opens there, and the finger lifts after.
  const row = homeRow(page, REVIEW.id);
  await row.scrollIntoViewIfNeeded();
  await row.locator(".inbox-why").evaluate((target) => {
    const pointer = { bubbles: true, pointerId: 41, pointerType: "touch", isPrimary: true };
    target.dispatchEvent(new PointerEvent("pointerdown", pointer));
    target.dispatchEvent(new PointerEvent("pointercancel", pointer));
    target.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true }));
    target.dispatchEvent(new TouchEvent("touchend", { bubbles: true, cancelable: true }));
  });
  await menuFor(page, REVIEW.title).waitFor();
  await page.waitForTimeout(800);
  await page.keyboard.press("Escape");
  assert.equal(await focusedIsTitleOf(page, REVIEW.id), true);
  await page.keyboard.press("Enter");
  await row.locator('h3 a[aria-expanded="true"]').waitFor({ timeout: 2000 });

  // The open review is the partner's to read and copy: no card menu inside it.
  const review = row.locator(".home-inline-review p").first();
  await review.click({ button: "right" });
  assert.equal(await page.getByRole("menu").count(), 0, "right-click in the review opens no card menu");
  const box = await review.boundingBox();
  assert.ok(box);
  const inside = { x: Math.round(box.x + 10), y: Math.round(box.y + box.height / 2) };
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [inside] });
  await page.waitForTimeout(800);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(200);
  assert.equal(await page.getByRole("menu").count(), 0, "a long-press in the review opens no card menu");
});

// Drop shows only on engine cards, and the fixture inbox is not an engine inbox,
// so this card comes from a synthetic engine snapshot served in place of the server.
const DROPPABLE = { id: "00000000-0000-0000-0000-000000000001", title: "Send the sample terms" };

async function openEngineHome(page: Page, origin: string) {
  const card = {
    item_id: `next_action:${DROPPABLE.id}`,
    source_type: "next_action",
    source_id: DROPPABLE.id,
    source_version: "7",
    source_state: "needs_attention",
    title: DROPPABLE.title,
    activity_at: "2026-11-03T12:00:00Z",
    hold_until: null,
    due_on: null,
    unseen: false,
    disposition: "inbox",
    snoozed_until: null,
    section: "inbox",
    base_version: "7:0:inbox",
    context_label: "Example Dental",
    open_url: null,
    kind_label: "Task",
    merged_source_ids: [DROPPABLE.id],
    action_id: DROPPABLE.id,
    action_version: 7,
    deal_id: null,
    completed_at: null,
    waiting_version: 0,
    waiting_on: null,
  };
  await page.addInitScript(() =>
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } })),
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route("**/mcp", (route) => {
    const { name } = route.request().postDataJSON().params;
    const payload =
      name === "read-home-inbox-v5"
        ? {
            ok: true,
            schema_version: "home-inbox.v5",
            engine_marks: true,
            working_collapsed: true,
            truncated: false,
            limit: 1000,
            items: [card],
          }
        : { items: [] };
    return route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(payload) }] } } });
  });
  await page.goto(`${origin}/?mode=live`);
  const row = homeRow(page, card.item_id);
  // Snooze and Drop show while the pointer is on the row.
  await row.hover();
  await row.getByRole("button", { name: "Drop", exact: true }).waitFor();
  return row;
}

test("the Home menu's Drop opens the same drop dialog as the card's Drop button", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { APP_ENV: "fixture", CARR: { fetch: async () => new Response("synthetic") } },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    try {
      const row = await openEngineHome(page, server.origin);
      const drop = row.getByRole("button", { name: "Drop", exact: true });
      const dialog = page.getByRole("dialog", { name: "Drop with a reason" });
      const dropIsFocused = () => drop.evaluate((button) => button === document.activeElement);

      await drop.click();
      const direct = await dialog.textContent();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await dropIsFocused(), true);

      await rightClick(page, row);
      const menu = menuFor(page, DROPPABLE.title);
      await menu.waitFor();
      const labels = await rowLabels(row);
      assert.ok(labels.includes("Drop"), `the card offers Drop: ${labels}`);
      assert.deepEqual(await menu.getByRole("menuitem").allInnerTexts(), labels);
      await menu.getByRole("menuitem", { name: "Drop", exact: true }).click();
      await dialog.waitFor();
      assert.equal(await page.getByRole("menu").count(), 0);
      assert.equal(await dialog.textContent(), direct);
      assert.equal(await dialog.getByRole("button", { name: "Drop", exact: true }).isDisabled(), true);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await dropIsFocused(), true, "closing the dialog returns focus to the card's Drop button");
    } finally {
      await page.close();
    }
  }
});

test("directory row menus copy the exact record link without opening the row", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { APP_ENV: "fixture", CARR: { fetch: async () => new Response("synthetic") } },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const kind of ["clients", "vendors"]) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    try {
      const copied: string[] = [];
      await page.exposeFunction("captureCopiedLink", (value: string) => copied.push(value));
      await page.addInitScript(() =>
        Object.defineProperty(navigator, "clipboard", {
          value: { writeText: Reflect.get(window, "captureCopiedLink") },
        }),
      );
      await page.route("https://**", (route) => route.abort());
      await page.route("**/api/v1/business/**", (route) =>
        route.fulfill({ json: directoryFixture(route.request().url()) }),
      );
      await page.goto(`${server.origin}/${kind}?all=true&owner=joe`);
      const row = page.locator(".record-item").first();
      const id = await row.locator("[data-record-id]").getAttribute("data-record-id");
      const trigger = row.getByRole("button", { name: "Quick actions" });
      await trigger.tap({ timeout: 5000 });
      const menu = page.getByRole("menu");
      assert.deepEqual(await menu.getByRole("menuitem").allInnerTexts(), ["Open beside", "Open as page", "Copy link"]);
      await page.keyboard.press("Escape");
      assert.equal(await trigger.evaluate((node) => node === document.activeElement), true);
      await trigger.press("Shift+F10");
      await menu.getByRole("menuitem", { name: "Copy link" }).click();
      assert.deepEqual(copied, [`${server.origin}/${kind}?record=${id}`]);
      assert.equal(new URL(page.url()).searchParams.has("record"), false);
      assert.equal(new URL(page.url()).searchParams.has("beside"), false);
      assert.equal(await trigger.evaluate((node) => node === document.activeElement), true);
      await row.locator(".row-fact:visible .fact-value").first().click({ button: "right" });
      await menu.waitFor();
      await page.locator("#searchInput").click();
      await menu.waitFor({ state: "hidden" });
    } finally {
      await page.close();
    }
  }
});

test("directory row actions open beside and as page while preserving linked-name preview", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { APP_ENV: "fixture", CARR: { fetch: async () => new Response("synthetic") } },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const kind of ["clients", "vendors"] as const) {
    const singular = kind === "clients" ? "client" : "vendor";
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      hasTouch: true,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    try {
      await page.route("https://**", (route) => route.abort());
      await page.route("**/api/v1/business/**", (route) =>
        route.fulfill({ json: directoryFixture(route.request().url()) }),
      );
      await page.goto(`${server.origin}/${kind}?all=true&owner=joe`);
      const row = page.locator(".record-item").first();
      const rowLink = row.locator("a.record-row");
      await rowLink.waitFor();
      const id = await rowLink.getAttribute("data-record-id");
      const nameText = (await row.locator(".row-name").textContent())?.trim() ?? "";
      assert.ok(id && nameText);
      const trigger = row.getByRole("button", { name: "Quick actions" });
      const menu = page.getByRole("menu");

      // Linked-name right-click and touch long-press stay out of Quick actions (Q14).
      const name = row.locator(".row-name");
      await name.click({ button: "right" });
      assert.equal(await menu.count(), 0, "right-click on linked name preserves native menu");
      const nameBox = await name.boundingBox();
      assert.ok(nameBox);
      const cdp = await context.newCDPSession(page);
      const namePoint = { x: Math.round(nameBox.x + nameBox.width / 2), y: Math.round(nameBox.y + nameBox.height / 2) };
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [namePoint] });
      await page.waitForTimeout(700);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      assert.equal(await menu.count(), 0, "long-press on linked name preserves preview");

      // Keyboard ContextMenu / Shift+F10 on the focused row link itself opens Quick actions.
      await rowLink.focus();
      await page.keyboard.press("Shift+F10");
      await menu.waitFor();
      assert.deepEqual(await menu.getByRole("menuitem").allInnerTexts(), ["Open beside", "Open as page", "Copy link"]);
      await page.keyboard.press("Escape");
      assert.equal(await menu.count(), 0);
      assert.equal(await trigger.evaluate((node) => node === document.activeElement), true);

      // Open beside preserves exact kind/ID and host query, opens panel beside table, and focuses title.
      await trigger.click();
      await menu.getByRole("menuitem", { name: "Open beside", exact: true }).click();
      await page.waitForURL((url) => url.searchParams.get("beside") === `${singular}:${id}`);
      assert.equal(new URL(page.url()).searchParams.get("owner"), "joe");
      const title = page.locator("#recordTitle");
      await title.waitFor();
      await page.waitForFunction(
        (expected) => document.querySelector("#recordTitle")?.textContent === expected,
        nameText,
      );
      assert.equal(await title.evaluate((node) => node === document.activeElement), true);
      assert.equal(await page.locator("body").getAttribute("data-record-view"), null);
      await page.locator("#recordClose").click();
      await page.locator("#recordPanel").waitFor({ state: "hidden" });
      assert.equal(await trigger.evaluate((node) => node === document.activeElement), true);

      // Open as page uses the exact full-page route and returns cleanly on Back.
      await trigger.click();
      await menu.getByRole("menuitem", { name: "Open as page", exact: true }).click();
      await page.waitForURL(
        (url) => url.searchParams.get("record") === id && url.searchParams.get("record-view") === "page",
      );
      await page.waitForFunction(
        (expected) => document.querySelector("#recordTitle")?.textContent === expected,
        nameText,
      );
      assert.equal(await page.locator("body").getAttribute("data-record-view"), "page");
      assert.equal(await title.evaluate((node) => node === document.activeElement), true);
      await page.goBack();
      await page.waitForURL((url) => url.searchParams.get("all") === "true" && !url.searchParams.has("record"));
      await page.locator("#recordPanel").waitFor({ state: "hidden" });
    } finally {
      await context.close();
    }
  }
});

test("the lead quick menu offers Open beside and Open as page alongside existing actions", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    hasTouch: true,
    reducedMotion: "reduce",
  });
  t.after(() => context.close());
  const page = await context.newPage();
  const copied: string[] = [];
  await page.exposeFunction("captureCopiedLink", (value: string) => copied.push(value));
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", { value: { writeText: Reflect.get(window, "captureCopiedLink") } }),
  );
  await routeLeads(page);
  await page.goto("http://localhost/leads");
  const card = page.locator(".lead-card").first();
  const id = await card.getAttribute("data-lead-id");
  assert.ok(id);
  const trigger = card.getByRole("button", { name: "Quick actions" });
  const menu = page.getByRole("menu");

  // Keyboard shortcut on trigger opens menu with Open beside, Open as page, Copy link, Move phase.
  await trigger.press("Shift+F10", { timeout: 5000 });
  assert.deepEqual(await menu.getByRole("menuitem").allInnerTexts(), [
    "Open beside",
    "Open as page",
    "Copy link",
    "Move phase",
  ]);
  await page.keyboard.press("Escape");
  assert.equal(await menu.count(), 0);
  assert.equal(await trigger.evaluate((node) => node === document.activeElement), true);

  // Copy link copies exact URL without opening detail.
  await trigger.press("Shift+F10");
  await menu.getByRole("menuitem", { name: "Copy link" }).click();
  assert.deepEqual(copied, [`http://localhost/leads?lead=${id}`]);
  assert.equal(await page.locator("#leadDetail").isVisible(), false);

  // Open beside opens the lead beside the board with exact URL and title focus, Escape closes and restores trigger focus.
  await trigger.tap();
  await menu.getByRole("menuitem", { name: "Open beside", exact: true }).click();
  await page.waitForURL((url) => url.searchParams.get("beside") === `lead:${id}`);
  const detail = page.locator("#leadDetail");
  await detail.waitFor({ state: "visible" });
  assert.equal(await detail.getAttribute("data-view"), "beside");
  assert.equal(await detail.evaluate((node) => node.matches(":modal")), false);
  await page.locator("#detailStage").waitFor();
  assert.equal(await page.locator("#detailTitle").evaluate((node) => node === document.activeElement), true);
  await page.keyboard.press("Escape");
  await detail.waitFor({ state: "hidden" });
  assert.equal(new URL(page.url()).searchParams.has("beside"), false);
  assert.equal(await trigger.evaluate((node) => node === document.activeElement), true);

  // Open as page opens the lead in full-page mode with exact URL and returns to board on Back.
  await trigger.click();
  await menu.getByRole("menuitem", { name: "Open as page", exact: true }).click();
  await page.waitForURL((url) => url.searchParams.get("lead") === id && url.searchParams.get("record-view") === "page");
  await detail.waitFor({ state: "visible" });
  assert.equal(await detail.getAttribute("data-view"), "page");
  assert.equal(await detail.evaluate((node) => node.matches(":modal")), false);
  assert.equal(await page.locator("#detailTitle").evaluate((node) => node === document.activeElement), true);
  await page.goBack();
  await detail.waitFor({ state: "hidden" });
  assert.equal(new URL(page.url()).searchParams.has("record-view"), false);

  // Move phase still focuses #detailStage and opens the existing stage review.
  await trigger.click();
  await menu.getByRole("menuitem", { name: "Move phase" }).click();
  const stage = page.locator("#detailStage");
  await stage.waitFor();
  assert.equal(await stage.evaluate((node) => node === document.activeElement), true);
  assert.equal(await stage.inputValue(), "new");
  await stage.selectOption("qualified");
  await page.locator("#stageDialog").waitFor();
  await page.getByRole("button", { name: "Cancel stage change" }).click();
  await detail.waitFor({ state: "hidden" });

  // Linked-name right-click and touch long-press stay out of Quick actions (Q14).
  const name = card.locator(".lead-open span");
  await name.click({ button: "right" });
  assert.equal(await menu.count(), 0, "a press on the linked name stays out of Quick actions");
  const nameBox = await name.boundingBox();
  assert.ok(nameBox);
  const cdp = await context.newCDPSession(page);
  const namePoint = { x: Math.round(nameBox.x + nameBox.width / 2), y: Math.round(nameBox.y + nameBox.height / 2) };
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [namePoint] });
  await page.waitForTimeout(700);
  assert.equal(await menu.count(), 0, "a touch long-press on the linked name stays out of Quick actions");
  await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
  await page.evaluate(() => window.getSelection()?.removeAllRanges());

  // Click-away dismisses menu without opening the lead, and normal card click still opens the lead.
  const meta = await card.locator(".work-card-meta").boundingBox();
  assert.ok(meta);
  await page.mouse.click(meta.x + meta.width / 2, meta.y + meta.height / 2, { button: "right" });
  await menu.waitFor();
  await page.locator("#leadSearch").click();
  await menu.waitFor({ state: "hidden" });
  assert.equal(await detail.isVisible(), false);
  await page.mouse.click(meta.x + meta.width / 2, meta.y + meta.height / 2);
  await detail.waitFor({ state: "visible" });
});
