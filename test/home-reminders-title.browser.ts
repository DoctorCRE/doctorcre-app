import assert from "node:assert/strict";
import { join } from "node:path";
import test, { after, before, type TestContext } from "node:test";
import { buildArtifact } from "../scripts/artifact.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium } from "./browser-harness.mjs";
import { ownedFixtureServer } from "./fixture-probe.ts";

let server: Awaited<ReturnType<typeof ownedFixtureServer>>;
before(async () => {
  const outDir = temporaryDirectory("home-reminders-title-");
  await buildArtifact({ root: process.cwd(), outDir });
  server = await ownedFixtureServer({ root: join(outDir, "site") });
});
after(() => server?.close());

const today = "2026-11-25";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const title = "Ask the sample landlord to confirm terms and the parking options before Friday";

const reminderAt = (n: number) => ({
  item_id: `next_action:${id(n)}`,
  card_id: `next_action:${id(n)}`,
  source_type: "next_action",
  source_id: id(n),
  source_version: "1",
  base_version: "1:0:inbox",
  source_state: "needs_attention",
  title: n === 1 ? title : `${title}, item ${n}`,
  why: "The sample practice asked for it",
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
const reminder = reminderAt(1);

const inboxItem = {
  ...reminder,
  item_id: `suggestion:${id(2)}`,
  card_id: `suggestion:${id(2)}`,
  source_type: "email_proposal",
  source_id: id(2),
  title: "Send your reply to the sample practice",
  action_id: null,
  action_version: null,
  deal_id: null,
  open_url: null,
  kind_label: "Suggestion",
  primary_action: "Review suggestions",
  tile: "inbox",
  merged_source_ids: [id(2)],
};

const dashboardWith = (reminders: (typeof reminder)[]) => ({
  ok: true,
  schema_version: "home-inbox.v6",
  home_mark_drop: true,
  home_proposal_drop: true,
  reminders: { count: reminders.length, items: reminders },
  inbox: { count: 1, items: [inboxItem] },
  waiting: { count: 0, items: [] },
});

const firstLineCharacterCount = (root: Element) => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let firstTop: number | undefined;
  let count = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.nodeValue ?? "";
    for (let i = 0; i < value.length; i += 1) {
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (firstTop === undefined) firstTop = rect.top;
      if (rect.top > firstTop + 1) return count;
      count += 1;
    }
  }
  return count;
};

async function openHome(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  { reminders = 1, hasTouch = false, width = 1024, timezoneId = "America/Chicago", time = "2026-11-25T16:00:00Z" } = {},
) {
  const items = Array.from({ length: reminders }, (_, n) => reminderAt(n + 1));
  const context = await browser.newContext({
    viewport: { width, height: 768 },
    timezoneId,
    hasTouch,
  });
  const page = await context.newPage();
  await page.clock.setFixedTime(new Date(time));
  await page.addInitScript(() =>
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } })),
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
  await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
    route.fulfill({ json: dashboardWith(items) }),
  );
  await page.route("**/api/engine/home/today", (route) =>
    route.fulfill({
      json: {
        ok: true,
        schema_version: "home-today.v1",
        today,
        viewer: null,
        meetings: {
          state: "ready",
          items: [{ title: "Sample site visit", start: "2026-11-25T20:00:00Z", end: "2026-11-25T21:00:00Z" }],
        },
      },
    }),
  );
  await page.route("**/api/engine/weekly-reviews?week_of=2026-11-23", (route) =>
    route.fulfill({ json: { items: [] } }),
  );
  await page.route("**/api/engine/calendar/critical-dates", (route) =>
    route.fulfill({ json: { schema_version: "calendar-critical-dates.v1", critical_dates: [] } }),
  );
  await page.route("**/mcp", async (route) => {
    const call = route.request().postDataJSON();
    const payload =
      call.params.name === "deal-room-board"
        ? { board_from_engine: true, deals: [] }
        : call.params.name === "lead-board"
          ? { schema_version: "lead-workspace.v1", generated_at: "2026-11-25T15:00:00Z", leads: [] }
          : {
              schema_version: "quiet-follow-ups.v1",
              cadence: { lead_days: 45, vendor_days: 90 },
              proposals: [],
              sent: false,
              tasks_created: false,
            };
    await route.fulfill({
      json: {
        jsonrpc: "2.0",
        id: call.id,
        result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
      },
    });
  });
  await page.goto(`${server.origin}/?mode=live`);
  const region = page.getByRole("region", { name: "Your Moves", exact: true });
  await region.waitFor();
  await page.waitForFunction(() => !document.querySelector(".home-placeholder"));
  return { page, region };
}

test("a long Reminders title shows at least 40 characters on its first line at 1024x768 in the workspace, and hovering the row does not change its height", {
  timeout: 180_000,
}, async (t: TestContext) => {
  assert.ok(title.length >= 60, "the seeded title is long enough to wrap");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, region: reminders } = await openHome(browser);

  const inbox = page.getByRole("region", { name: "Action Queue", exact: true });
  const side = page.getByRole("region", { name: "Today's Schedule", exact: true });
  const left = (await reminders.boundingBox()) ?? assert.fail("Reminders is not drawn");
  const middle = (await inbox.boundingBox()) ?? assert.fail("Inbox is not drawn");
  const right = (await side.boundingBox()) ?? assert.fail("the day column is not drawn");
  assert.ok(middle.x + middle.width <= right.x, "Action Queue sits beside Today's Schedule");
  assert.ok(middle.y + middle.height <= left.y, "Action Queue sits above Your Moves");

  const row = reminders.locator("article.inbox-row").filter({ hasText: title });
  await row.getByRole("button", { name: "Snooze", exact: true }).waitFor();
  await row.getByRole("button", { name: "Drop", exact: true }).waitFor();

  const heading = row.locator("h3");
  const firstLine = await heading.evaluate(firstLineCharacterCount);
  assert.ok(firstLine >= 40, `the first line shows ${firstLine} characters, expected at least 40`);

  const heightBefore = await row.evaluate((node) => node.getBoundingClientRect().height);
  await row.hover();
  const heightAfter = await row.evaluate((node) => node.getBoundingClientRect().height);
  assert.equal(heightAfter, heightBefore, "hovering the row does not change its height");
});

test("with a pointer, hidden Snooze and Drop take no clicks and the keyboard-focused overlay matches its row", {
  timeout: 180_000,
}, async (t: TestContext) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, region } = await openHome(browser);
  const row = region.locator("article.inbox-row").filter({ hasText: title });
  const actions = row.locator(".inbox-actions");
  await page.mouse.move(0, 0);

  const hiddenHit = await actions.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return (
      document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest(".inbox-actions") !== null
    );
  });
  assert.equal(hiddenHit, false, "a click where hidden Snooze and Drop sit does not reach them");

  await row.getByRole("button", { name: "Snooze", exact: true }).focus();
  await row.evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished)));
  const overlay = await actions.evaluate((node) => {
    const style = getComputedStyle(node);
    return { background: style.backgroundColor, shadow: style.boxShadow, radius: style.borderRadius };
  });
  const rowStyle = await row.evaluate((node) => {
    const style = getComputedStyle(node);
    return { background: style.backgroundColor, radius: style.borderRadius };
  });
  assert.equal(
    overlay.background,
    rowStyle.background,
    "focus without hover paints the overlay in the row's own background",
  );
  assert.ok(
    overlay.shadow.startsWith(rowStyle.background) && /-\d+px 0px [1-9]\d*px/.test(overlay.shadow),
    "the overlay feathers its left edge in the row's background",
  );
  assert.equal(overlay.radius, rowStyle.radius, "the overlay keeps the row's corner radius");
});

test("a click on the right of a Reminders title opens it, and the sticky header stays over a focused row's actions", {
  timeout: 180_000,
}, async (t: TestContext) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, region } = await openHome(browser, { reminders: 30 });
  const row = region.locator("article.inbox-row").first();
  const link = row.locator("h3 a");
  const linkBox = (await link.boundingBox()) ?? assert.fail("the title link is not drawn");
  const actionsBox = (await row.locator(".inbox-actions").boundingBox()) ?? assert.fail("actions are not drawn");
  const clickX = actionsBox.x - 4;
  assert.ok(clickX > linkBox.x + linkBox.width / 2, "the click lands on the right half of the title");
  const y = linkBox.y + 8;
  await page.mouse.move(clickX, y);
  const hit = await page.evaluate(
    ({ x, top }) => document.elementFromPoint(x, top)?.closest("h3 a")?.getAttribute("href"),
    { x: clickX, top: y },
  );
  assert.match(hit ?? "", /^\/inbox\/card\//, "a click there lands on the title link, not on Snooze");
  assert.equal(
    await region.evaluate((node) => node.scrollHeight <= node.clientHeight + 1),
    true,
    "preview tile has no inner scroll",
  );
  await region.getByRole("button", { name: /View all 30/ }).click();
  const dialog = page.getByRole("dialog", { name: "Your Moves" });
  await dialog.waitFor();
  const list = dialog.locator(".home-focus-list");
  const header = dialog.locator(".home-focus-head");
  const target = dialog.locator("article.inbox-row").nth(10);
  const headerBox = (await header.boundingBox()) ?? assert.fail("the modal header is not drawn");
  const targetTop = (await target.boundingBox())?.y ?? assert.fail("the tenth row is not drawn");
  await list.evaluate(
    (node, delta) => node.scrollTo({ top: node.scrollTop + delta, behavior: "instant" }),
    targetTop - (headerBox.y + headerBox.height) + 20,
  );
  await page.mouse.move(0, 0);
  const beforeFocus = await list.evaluate((node) => node.scrollTop);
  await target.getByRole("button", { name: "Snooze", exact: true }).evaluate((node) => {
    if (node instanceof HTMLElement) node.focus({ preventScroll: true });
  });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await list.evaluate((node) => node.scrollTop), beforeFocus);
  const stuck = (await header.boundingBox()) ?? assert.fail("the modal header is not drawn");
  assert.ok(stuck.height > 0, "the modal header stays pinned above the scrollable list");
});

test("by touch, Snooze and Drop stay reachable without hovering", { timeout: 180_000 }, async (t: TestContext) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, region } = await openHome(browser, { hasTouch: true });
  const none = await page.evaluate(() => matchMedia("(hover: none)").matches);
  assert.ok(none, "the emulated device cannot hover");
  const row = region.locator("article.inbox-row").filter({ hasText: title });
  for (const name of ["Snooze", "Drop"]) {
    const button = row.getByRole("button", { name, exact: true });
    assert.equal(
      await button.evaluate((node) => getComputedStyle(node.closest(".inbox-actions") ?? node).opacity),
      "1",
    );
    assert.ok(await button.isVisible(), `${name} is visible`);
    assert.ok(
      await button.evaluate((node) => {
        const box = node.getBoundingClientRect();
        return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === node;
      }),
      `${name} takes the tap`,
    );
  }
});

async function verifyTypedSnooze(t: TestContext, width: number) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, region } = await openHome(browser, {
    width,
    timezoneId: "Asia/Tokyo",
    time: "2027-03-14T05:59:59Z",
  });
  const writes: unknown[] = [];
  const until = "2027-03-14T13:00:00.000Z";
  const item = {
    ...reminder,
    snoozed_until: until,
    disposition: "snoozed",
    section: "snoozed",
    tile: "waiting",
    base_version: "1:1:snoozed",
  };
  await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
    writes.length
      ? route.fulfill({ json: { ...dashboardWith([]), waiting: { count: 1, items: [item] } } })
      : route.fallback(),
  );
  await page.route("**/mcp", (route) => {
    const call = route.request().postDataJSON();
    let payload: unknown;
    if (call.params.name === "save-engine-home-mark") {
      writes.push(call.params.arguments);
      payload = {
        ok: true,
        item_id: item.item_id,
        base_version: item.base_version,
        previous: { disposition: null, snoozed_until: null },
      };
    } else if (call.params.name === "read-home-inbox-v5" && writes.length) {
      payload = {
        ok: true,
        schema_version: "home-inbox.v5",
        truncated: false,
        limit: 1000,
        working_collapsed: true,
        engine_marks: true,
        items: [item],
      };
    } else return route.fallback();
    return route.fulfill({
      json: {
        jsonrpc: "2.0",
        id: call.id,
        result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
      },
    });
  });
  await region.locator("article").first().hover();
  await region.getByRole("button", { name: "Snooze", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Snooze cards" });
  await dialog.getByText("Pick a time", { exact: true }).click({ timeout: 10_000 });
  const input = dialog.getByRole("textbox", { name: "Type a date" });
  const save = dialog.getByRole("button", { name: "Snooze until this day" });

  await dialog.getByRole("group", { name: "Quick dates" }).getByRole("button", { name: "Tomorrow" }).click();
  assert.equal(await dialog.getByRole("status").textContent(), "Sunday, March 14, 2027");
  await input.fill("fri");
  assert.equal(await dialog.getByRole("status").textContent(), "Choose or type a specific date.");
  assert.equal(await save.isDisabled(), true);
  await input.fill("mar 14");
  assert.equal(await dialog.getByRole("status").textContent(), "Sunday, March 14, 2027");
  assert.equal(writes.length, 0);

  await save.click();
  await page
    .getByRole("button", { name: "Undo", exact: true })
    .waitFor({ timeout: 10_000 })
    .catch(async () => {
      assert.fail(
        `Snooze did not complete. Writes: ${writes.length}. ${await page.getByRole("alert").allTextContents()}`,
      );
    });
  assert.equal(writes.length, 1);
  const [write] = writes;
  assert.ok(write && typeof write === "object" && "until" in write && "action" in write && "item_id" in write);
  assert.equal(write.until, until);
  assert.equal(write.action, "snooze");
  assert.equal(write.item_id, reminder.item_id);
}

for (const width of [390, 1440]) {
  test(`Home previews a typed Snooze day and saves its 8 AM return at ${width}px`, { timeout: 90_000 }, (t) =>
    verifyTypedSnooze(t, width),
  );
}
