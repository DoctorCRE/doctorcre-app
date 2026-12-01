import assert from "node:assert/strict";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { expect as baseExpect, type Page } from "@playwright/test";
import { buildArtifact } from "../scripts/artifact.mjs";
import { createQaServer } from "../scripts/qa-fixture-server.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium, WAIT_MS } from "./browser-harness.mjs";

const expect = baseExpect.configure({ timeout: WAIT_MS });
const root = fileURLToPath(new URL("../", import.meta.url));
const app = "https://doctorcre-app-staging.joe-bookout-carr-us.workers.dev";
const listPath = "/api/engine/calendar/list";
const today = "2026-10-20";
const id = (value: number) => `10000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const deal = id(900);
const lead = id(901);
const party = id(902);
const step = (value: number, additions = {}) => ({
  source_kind: "next_step",
  id: id(value),
  owner: "joe",
  title: `Example step ${value}`,
  instruction: null,
  due_on: today,
  hold_until: null,
  record_kind: "deal",
  record_id: deal,
  record_label: "Example renewal",
  beside: `deal:${deal}`,
  beside_source: `next_step:${id(value)}`,
  open_url: `/deals?deal=${deal}&focus=next-step&step=${id(value)}`,
  ...additions,
});
const initialDueOn = "2026-10-22";
const movable = step(109, {
  title: "Call the example lead",
  owner: "dell",
  due_on: initialDueOn,
  record_kind: "lead",
  record_id: lead,
  record_label: "Example lead",
  beside: `lead:${lead}`,
  open_url: `/leads?lead=${lead}`,
});
const movePath = `/api/engine/next-steps/${movable.id}/changes`;
const records = [
  ...Array.from({ length: 104 }, (_, index) => step(index + 1)),
  step(1, {
    source_kind: "critical_date",
    beside_source: `critical_date:${id(1)}`,
    open_url: `/deals?deal=${deal}`,
    title: "Confirmed option deadline",
    due_on: "2026-10-22",
  }),
  step(105, { due_on: "2026-10-19" }),
  step(106, { due_on: "2026-10-27", hold_until: "infinity" }),
  step(107, { due_on: "2026-11-09", owner: "dell" }),
  step(108, { due_on: null, owner: null }),
  movable,
  step(110, {
    title: "Call the example contact",
    owner: "dell",
    record_kind: "party",
    record_id: party,
    record_label: "Example contact",
    beside: null,
    open_url: `/relationships?node=party:${party}&step=${id(110)}`,
  }),
];
const groupLabels = ["Late", "Today", "This week", "Next week", "Later", "No date"];
const groupKeys = ["late", "today", "this_week", "next_week", "later", "no_date"];
const timeRank = (day: string | null, asOf: string) =>
  !day ? 5 : day < asOf ? 0 : day === asOf ? 1 : day <= "2026-10-23" ? 2 : day <= "2026-10-30" ? 3 : 4;

async function open(page: Page, server: { origin: string }, theme: string) {
  await page.clock.setFixedTime(new Date("2026-10-21T04:59:59Z"));
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
    localStorage.setItem("doctorcre:today", "closed");
  }, theme);
  await page.request.post(`${server.origin}/api/test/seed`, { data: { namespace: "calendar-list", reset: true } });
  const queries: URLSearchParams[] = [];
  const writes: Record<string, unknown>[] = [];
  let day = initialDueOn;
  let version = 0;
  let asOf = today;
  await page.route(`${app}/**/*`, async (route) => {
    const request = route.request();
    const { pathname, search, searchParams } = new URL(request.url());
    if (pathname === listPath) {
      queries.push(searchParams);
      const owner = searchParams.get("owner") ?? "both";
      const group = searchParams.get("group") ?? "time";
      const cursor = searchParams.get("cursor");
      const source = searchParams.get("source");
      const cursorScope = `${owner}:${group}:${asOf}:`;
      if (cursor && !cursor.startsWith(cursorScope))
        return route.fulfill({
          status: 409,
          json: { error: "invalid_field_value", fields: ["cursor"], reason: "cursor_scope_changed" },
        });
      const rows = records
        .filter((row) => owner === "both" || owner === row.owner)
        .map((row) => {
          const dueOn = row === movable ? day : row.due_on;
          const time = timeRank(dueOn, asOf);
          const label =
            group === "time"
              ? groupLabels[time]
              : !row.owner
                ? "Unassigned"
                : row.record_kind === "deal"
                  ? row.record_label
                  : "Other records";
          const group_key =
            group === "time"
              ? groupKeys[time]
              : !row.owner
                ? "unassigned"
                : row.record_kind === "deal"
                  ? `deal:${row.record_id}`
                  : "other_records";
          return {
            ...row,
            due_on: dueOn,
            group_key,
            group_label: label,
            rank: group === "time" ? time : !row.owner ? 1 : row.record_kind === "deal" ? 0 : 2,
          };
        })
        .sort(
          (a, b) =>
            a.rank - b.rank ||
            (a.due_on ?? "infinity").localeCompare(b.due_on ?? "infinity") ||
            a.source_kind.localeCompare(b.source_kind) ||
            a.id.localeCompare(b.id),
        );
      const offset = cursor ? Number(cursor.slice(cursorScope.length)) : 0;
      const items = source ? rows.filter((row) => row.beside_source === source) : rows.slice(offset, offset + 50);
      if (source && !items.length) return route.fulfill({ status: 404, json: { error: "not_found" } });
      return route.fulfill({
        json: {
          schema_version: "calendar-list.v1",
          as_of: asOf,
          items,
          next_cursor: !source && rows.length > offset + 50 ? `${cursorScope}${offset + 50}` : null,
        },
      });
    }
    if (pathname === "/api/engine/calendar/critical-dates") {
      return route.fulfill({
        json: {
          schema_version: "calendar-critical-dates.v1",
          critical_dates: [],
          next_steps: [
            {
              ...movable,
              what: "Move the example step",
              due_on: day,
              display_on: day,
              days_late: 0,
              change_id: version,
              movable: true,
            },
          ],
        },
      });
    }
    if (pathname === movePath) {
      const body: unknown = request.postDataJSON();
      assert.ok(body && typeof body === "object" && "due_on" in body && typeof body.due_on === "string");
      writes.push(body);
      day = body.due_on;
      version += 1;
      return route.fulfill({ json: { next_step_id: movable.id, change_id: version } });
    }
    const response = await page.request.fetch(`${server.origin}${pathname}${search}`, {
      method: request.method(),
      data: request.postData() ?? undefined,
      headers: { "content-type": "application/json" },
    });
    return route.fulfill({ response });
  });
  await page.goto(`${app}/calendar?view=month&d=${today}`);
  await expect(page.locator("#calAsOf")).toContainText("Updated");
  return {
    queries,
    writes,
    crossMidnight: () => {
      asOf = "2026-10-21";
    },
  };
}

async function more(page: Page, count: number) {
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(page.locator("#calList li")).toHaveCount(count);
}

async function list(page: Page) {
  await page.getByRole("button", { name: "List", exact: true }).click({ timeout: 4_000 });
}

test("Calendar List and move Undo", async (t) => {
  const outDir = temporaryDirectory("calendar-list-", t);
  await buildArtifact({ root, outDir, commit: "0".repeat(40) });
  const server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  async function newPage(t: TestContext, width = 1440, height = 900, theme = "dark") {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
    t.after(() => page.close());
    return { page, ...(await open(page, server, theme)) };
  }

  await t.test("time and deal groups, owner scope, typed pagination and Central rollover", async (t) => {
    const { page, queries, crossMidnight } = await newPage(t);
    await list(page);
    const rows = page.locator("#calList li");
    const headings = page.locator("#calList h3");
    await expect(rows).toHaveCount(50);
    await expect(headings).toHaveText(groupLabels.slice(0, 2));
    const scroller = page.locator("#calList");
    await scroller.evaluate((node) => {
      node.scrollTop = 400;
    });
    await more(page, 100);
    assert.equal(await scroller.evaluate((node) => node.scrollTop), 400);
    await more(page, records.length);
    await expect(headings).toHaveText(groupLabels);
    assert.equal(new Set(await rows.allTextContents()).size, records.length);
    await expect(page.getByText("Confirmed option deadline", { exact: true })).toBeVisible();
    await expect(page.getByText(/· On hold$/)).toBeVisible();

    await page.getByRole("button", { name: "By deal" }).click();
    await expect(rows).toHaveCount(50);
    await more(page, 100);
    await more(page, records.length);
    await expect(headings).toHaveText(["Example renewal", "Unassigned", "Other records"]);
    await expect(page.getByRole("link", { name: /Call the example contact/ })).toHaveAttribute("href", /relationships/);

    await page.getByRole("button", { name: "Dell", exact: true }).click();
    await expect(rows).toHaveCount(3);
    await expect(headings).toHaveText(["Example renewal", "Other records"]);
    assert.equal(queries.at(-1)?.get("owner"), "dell");
    assert.equal(queries.at(-1)?.get("group"), "deal");
    assert.equal(queries.at(-1)?.has("cursor"), false);

    await page.getByRole("button", { name: "Both", exact: true }).click();
    await page.getByRole("button", { name: "By time" }).click();
    await expect(rows).toHaveCount(50);
    await expect(headings).toHaveText(["Late", "Today"]);
    crossMidnight();
    await page.clock.setFixedTime(new Date("2026-10-21T05:00:00Z"));
    await page.getByRole("button", { name: "Show more" }).click();
    await expect(headings).toHaveText(["Late"]);
    await expect(rows).toHaveCount(50);
    assert.equal(queries.at(-2)?.get("cursor"), "both:time:2026-10-20:50");
    assert.equal(queries.at(-1)?.has("cursor"), false);
    await more(page, 100);
    await page.getByRole("button", { name: "Refresh Calendar" }).click();
    await expect(rows).toHaveCount(50);
    assert.equal(queries.at(-1)?.has("cursor"), false);

    await page.getByRole("button", { name: "Month", exact: true }).click();
    await expect(page.getByRole("grid")).toBeVisible();
    await page.getByRole("button", { name: /Move the example step/ }).click();
    await expect(page.getByRole("button", { name: "Move step", exact: true })).toBeVisible();
  });

  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    for (const theme of ["light", "dark"]) {
      await t.test(`${width}×${height} ${theme}: exact open beside returns focus and scroll`, async (t) => {
        const { page, queries } = await newPage(t, width, height, theme);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await list(page);
        await page.getByRole("button", { name: "By deal" }).click();
        await page.getByRole("button", { name: "Joe", exact: true }).click();
        await expect(page.locator("#calList li")).toHaveCount(50);
        await more(page, 100);
        const trigger = page.getByRole("button", { name: /^Example step 74\b/ });
        await trigger.scrollIntoViewIfNeeded();
        const y = () => trigger.evaluate((node) => node.getBoundingClientRect().y);
        const original = await y();
        await trigger.click();
        const panel = page.getByRole("dialog", { name: "Example renewal" });
        await expect(panel).toBeVisible();
        await expect(panel.getByText("Example step 74", { exact: true })).toBeVisible();
        assert.equal(new URL(page.url()).searchParams.get("beside-source"), `next_step:${id(74)}`);
        assert.ok(
          queries.some((query) => query.get("source") === `next_step:${id(74)}` && query.get("owner") === "joe"),
        );
        if (width === 1440)
          assert.ok(await panel.evaluate((node) => node.getBoundingClientRect().left > innerWidth / 2));
        else assert.ok(await panel.evaluate((node) => node.matches(":modal")));
        await page.keyboard.press("Escape");
        await expect(panel).toBeHidden();
        await expect(trigger).toBeFocused();
        assert.ok(Math.abs((await y()) - original) <= 1);
        await expect(page.getByRole("button", { name: "By deal" })).toHaveAttribute("aria-pressed", "true");
        await expect(page.getByRole("button", { name: "Joe", exact: true })).toHaveAttribute("aria-pressed", "true");

        await more(page, 107);
        const critical = page.getByRole("button", { name: /^Confirmed option deadline/ });
        await critical.scrollIntoViewIfNeeded();
        const criticalY = await critical.evaluate((node) => node.getBoundingClientRect().y);
        await critical.click();
        await expect(panel.getByText("Confirmed option deadline", { exact: true })).toBeVisible();
        assert.equal(new URL(page.url()).searchParams.get("beside-source"), `critical_date:${id(1)}`);
        await panel.getByRole("button", { name: "Close record" }).click();
        await expect(critical).toBeFocused();
        assert.ok(Math.abs((await critical.evaluate((node) => node.getBoundingClientRect().y)) - criticalY) <= 1);

        await page.getByRole("button", { name: "Dell", exact: true }).click();
        await page.getByRole("button", { name: /^Call the example lead/ }).click();
        const leadPanel = page.getByRole("dialog", { name: "Example lead" });
        await expect(leadPanel.getByRole("link", { name: "Open lead" })).toHaveAttribute("href", `/leads?lead=${lead}`);
        assert.equal(new URL(page.url()).searchParams.get("beside"), `lead:${lead}`);
      });
    }
  }

  await t.test("the exact source survives Back, Forward and reload under the same filter", async (t) => {
    const { page } = await newPage(t);
    await list(page);
    await page.getByRole("button", { name: "Joe", exact: true }).click();
    await expect(page.locator("#calList li")).toHaveCount(50);
    await more(page, 100);
    const row = page.getByRole("button", { name: /^Example step 74\b/ });
    await row.click();
    const panel = page.getByRole("dialog", { name: "Example renewal" });
    const source = panel.getByText("Example step 74", { exact: true });
    await expect(source).toBeVisible();
    const selected = new URL(page.url());

    await page.goBack();
    await expect(row).toBeFocused();
    await page.goForward();
    await expect(source).toBeVisible();
    await page.reload();
    await expect(source).toBeVisible();
    await expect(page.locator("#calList li")).toHaveCount(100);
    await panel.getByRole("button", { name: "Close record" }).click();
    await expect(row).toBeFocused();
    await expect(page.getByRole("button", { name: "Joe", exact: true })).toHaveAttribute("aria-pressed", "true");

    selected.searchParams.set("beside", `deal:${id(999)}`);
    await page.goto(selected.href);
    await expect(page.getByRole("dialog", { name: "Record unavailable" })).toBeVisible();
  });

  await t.test("a delayed Month move refreshes both views and keeps List filters when switching views", async (t) => {
    const { page, writes } = await newPage(t);
    const release = Promise.withResolvers<void>();
    await page.route(`${app}${movePath}`, async (route) => {
      await release.promise;
      await route.fallback();
    });
    const target = page.locator('#calGrid [role="gridcell"][data-day="2026-10-23"] .cal-day-open');
    const row = page.getByRole("button", { name: /^Call the example lead/ });
    const byDeal = page.getByRole("button", { name: "By deal" });
    const dell = page.getByRole("button", { name: "Dell", exact: true });
    const month = page.getByRole("button", { name: "Month", exact: true });
    const chip = page.getByRole("button", { name: /Move the example step/ });
    const filters = () => {
      const params = new URL(page.url()).searchParams;
      return [params.get("view"), params.get("group"), params.get("owner")];
    };
    const expectFilteredList = async (date: string) => {
      assert.deepEqual(filters(), ["list", "deal", "dell"]);
      await expect(byDeal).toHaveAttribute("aria-pressed", "true");
      await expect(dell).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("#calList h3")).toHaveText(["Example renewal", "Other records"]);
      await expect(row).toContainText(date);
    };

    await list(page);
    await byDeal.click();
    await dell.click();
    await expectFilteredList("Thu, Oct 22, 2026");
    const listUrl = page.url();
    await month.click();
    assert.deepEqual(filters(), ["month", null, null]);
    try {
      await Promise.all([page.waitForRequest(`${app}${movePath}`), chip.dragTo(target)]);
      await list(page);
      await expectFilteredList("Thu, Oct 22, 2026");
    } finally {
      release.resolve();
    }
    await expectFilteredList("Fri, Oct 23, 2026");
    await month.click();
    assert.deepEqual(filters(), ["month", null, null]);
    await expect(chip).toHaveAttribute("data-day", "2026-10-23", { timeout: 5000 });
    await Promise.all([
      page.waitForResponse(`${app}${movePath}`),
      chip.dragTo(page.locator('#calGrid [role="gridcell"][data-day="2026-10-24"] .cal-day-open')),
    ]);
    assert.deepEqual(writes[1], {
      idempotency_key: writes[1]?.idempotency_key,
      due_on: "2026-10-24",
      strict_version: true,
      seen_change_id: 1,
    });
    await expect(page.getByText("Moved next step to Sat, Oct 24, 2026.", { exact: true })).toBeVisible();
    await list(page);
    await expectFilteredList("Sat, Oct 24, 2026");
    await page.goBack();
    await expect(chip).toHaveAttribute("data-day", "2026-10-24");
    await page.goBack();
    await expect(page).toHaveURL(listUrl);
    await page.reload();
    await expectFilteredList("Sat, Oct 24, 2026");
  });

  await t.test("remembers the List owner restored by browser history", async (t) => {
    const { page } = await newPage(t);
    const month = page.getByRole("button", { name: "Month", exact: true });
    const dell = page.getByRole("button", { name: "Dell", exact: true });
    const joe = page.getByRole("button", { name: "Joe", exact: true });

    await list(page);
    await dell.click();
    await expect(dell).toHaveAttribute("aria-pressed", "true");
    await month.click();
    await list(page);
    await joe.click();
    await expect(joe).toHaveAttribute("aria-pressed", "true");
    await month.click();

    for (let step = 0; step < 4; step++) await page.goBack();
    await expect(dell).toHaveAttribute("aria-pressed", "true");
    await page.goForward();
    await expect(month).toHaveAttribute("aria-pressed", "true");
    await list(page);
    assert.equal(new URL(page.url()).searchParams.get("owner"), "dell");
    await expect(dell).toHaveAttribute("aria-pressed", "true");
  });

  await t.test("keeps cleared List filters after jumping back to Month", async (t) => {
    const { page } = await newPage(t);
    const month = page.getByRole("button", { name: "Month", exact: true });
    const both = page.getByRole("button", { name: "Both", exact: true });
    const byTime = page.getByRole("button", { name: "By time" });

    await list(page);
    await page.getByRole("button", { name: "Dell", exact: true }).click();
    await page.getByRole("button", { name: "By deal" }).click();
    await month.click();
    await list(page);
    await both.click();
    await byTime.click();
    await expect(both).toHaveAttribute("aria-pressed", "true");
    await expect(byTime).toHaveAttribute("aria-pressed", "true");

    await page.evaluate(() => history.go(-3));
    await expect(month).toHaveAttribute("aria-pressed", "true");
    await list(page);
    const restored = new URL(page.url()).searchParams;
    assert.deepEqual([restored.get("owner"), restored.get("group")], ["both", "time"]);
    await expect(both).toHaveAttribute("aria-pressed", "true");
    await expect(byTime).toHaveAttribute("aria-pressed", "true");
  });

  await t.test("only Undo sends the flag with the version returned by the move", async (t) => {
    const { page, writes } = await newPage(t);
    await page.getByRole("button", { name: /Move the example step/ }).click();
    await page.getByRole("button", { name: "Move step", exact: true }).click();
    const editor = page.getByRole("dialog", { name: "Move step" });
    await editor.getByLabel("Due date").fill("2026-10-23");
    await editor.getByRole("button", { name: "Save date" }).click();
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(page.getByText(/Restored next step/)).toBeVisible();
    assert.deepEqual(writes, [
      { idempotency_key: writes[0]?.idempotency_key, due_on: "2026-10-23", strict_version: true, seen_change_id: 0 },
      {
        idempotency_key: writes[1]?.idempotency_key,
        due_on: initialDueOn,
        strict_version: true,
        seen_change_id: 1,
        undo_move: true,
      },
    ]);
  });

  await t.test(
    "SP-V9: two steps and a critical date on one deal keep distinct URLs, handle access loss, and keep unsupported parents native",
    async (t) => {
      const { page } = await newPage(t);
      let denySource: string | null = null;
      await page.route(`${app}${listPath}**`, async (route) => {
        const source = new URL(route.request().url()).searchParams.get("source");
        if (denySource && source === denySource) {
          return route.fulfill({ status: 404, json: { error: "not_found" } });
        }
        await route.fallback();
      });

      await list(page);
      await page.getByRole("button", { name: "By deal" }).click();
      await page.getByRole("button", { name: "Joe", exact: true }).click();
      await expect(page.locator("#calList li")).toHaveCount(50);

      const step1 = page.getByRole("button", { name: /^Example step 1\b/ });
      const step2 = page.getByRole("button", { name: /^Example step 2\b/ });
      const panel = page.getByRole("dialog", { name: "Example renewal" });

      await step1.click();
      await expect(panel.getByText("Example step 1", { exact: true })).toBeVisible();
      const step1Url = new URL(page.url());
      assert.equal(step1Url.searchParams.get("beside"), `deal:${deal}`);
      assert.equal(step1Url.searchParams.get("beside-source"), `next_step:${id(1)}`);
      await panel.getByRole("button", { name: "Close record" }).click();
      await expect(step1).toBeFocused();

      await step2.click();
      await expect(panel.getByText("Example step 2", { exact: true })).toBeVisible();
      const step2Url = new URL(page.url());
      assert.equal(step2Url.searchParams.get("beside"), `deal:${deal}`);
      assert.equal(step2Url.searchParams.get("beside-source"), `next_step:${id(2)}`);
      assert.notEqual(step2Url.href, step1Url.href);

      await page.reload();
      await expect(panel.getByText("Example step 2", { exact: true })).toBeVisible();
      await page.goBack();
      await expect(panel).toBeHidden();
      await expect(step2).toBeFocused();
      await page.goForward();
      await expect(panel.getByText("Example step 2", { exact: true })).toBeVisible();
      await panel.getByRole("button", { name: "Close record" }).click();
      await expect(step2).toBeFocused();

      await more(page, 100);
      await more(page, 107);
      const critical = page.getByRole("button", { name: /^Confirmed option deadline/ });
      await critical.scrollIntoViewIfNeeded();
      await critical.click();
      await expect(panel.getByText("Confirmed option deadline", { exact: true })).toBeVisible();
      const criticalUrl = new URL(page.url());
      assert.equal(criticalUrl.searchParams.get("beside"), `deal:${deal}`);
      assert.equal(criticalUrl.searchParams.get("beside-source"), `critical_date:${id(1)}`);
      assert.notEqual(criticalUrl.href, step1Url.href);
      assert.notEqual(criticalUrl.href, step2Url.href);

      await page.reload();
      await expect(panel.getByText("Confirmed option deadline", { exact: true })).toBeVisible();
      await page.goBack();
      await expect(critical).toBeFocused();
      await page.goForward();
      await expect(panel.getByText("Confirmed option deadline", { exact: true })).toBeVisible();

      denySource = `critical_date:${id(1)}`;
      await page.reload();
      const unavailablePanel = page.getByRole("dialog", { name: "Record unavailable" });
      await expect(unavailablePanel).toBeVisible();
      assert.equal(await unavailablePanel.getByText("Confirmed option deadline").count(), 0);
      assert.equal(await unavailablePanel.getByRole("button", { name: "Retry" }).count(), 0);
      await unavailablePanel.getByRole("button", { name: "Close record" }).click();
      await expect(unavailablePanel).toBeHidden();
      assert.equal(new URL(page.url()).searchParams.has("beside"), false);
      assert.equal(new URL(page.url()).searchParams.has("beside-source"), false);
      await expect(critical).toBeFocused();
      denySource = null;

      await page.getByRole("button", { name: "Dell", exact: true }).click();
      const contactLink = page.getByRole("link", { name: /Call the example contact/ });
      await expect(contactLink).toHaveAttribute("href", `/relationships?node=party:${party}&step=${id(110)}`);
      const crafted = new URL(page.url());
      crafted.searchParams.set("beside", `deal:${deal}`);
      crafted.searchParams.set("beside-source", `next_step:${id(110)}`);
      await page.goto(crafted.href);
      await expect(unavailablePanel).toBeVisible();
      await unavailablePanel.getByRole("button", { name: "Close record" }).click();
      await expect(unavailablePanel).toBeHidden();
      assert.equal(new URL(page.url()).searchParams.has("beside"), false);
    },
  );
});
