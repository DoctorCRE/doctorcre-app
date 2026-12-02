import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { expect as baseExpect, type Locator, type Page } from "@playwright/test";
import { buildArtifact } from "../scripts/artifact.mjs";
import { createQaServer } from "../scripts/qa-fixture-server.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium, WAIT_MS } from "./browser-harness.mjs";

const expect = baseExpect.configure({ timeout: WAIT_MS });
const root = fileURLToPath(new URL("../", import.meta.url));
const app = "https://doctorcre-app-staging.joe-bookout-carr-us.workers.dev";

// Oct 20 is CDT, five hours behind UTC.
const utc = (day: number, hour: number, minute = 0) =>
  new Date(Date.UTC(2026, 9, day, hour, minute)).toISOString().replace(".000", "");
const dates = {
  schema_version: "calendar-critical-dates.v1",
  critical_dates: [
    {
      id: "d1",
      deal_id: "qa-deal-1",
      deal_name: "Example lease",
      kind: "LOI expiry",
      owner: "joe",
      due_on: "2026-10-20",
      done: false,
    },
  ],
  next_steps: [
    {
      id: "s1",
      what: "Send the synthetic proposal",
      owner: "dell",
      record_label: "Example clinic",
      due_on: "2026-10-20",
      display_on: "2026-10-20",
      days_late: 0,
      open_url: null,
    },
  ],
};
const meeting = (title: string, day: number, [hour, minute]: [number, number], length: number) => ({
  title,
  start: utc(day, hour, minute),
  end: utc(day, hour, minute + length),
});
const meetings = {
  ok: true,
  schema_version: "calendar-meetings.v1",
  meetings: [
    {
      partner: "joe",
      name: "Example Partner One",
      state: "ready",
      reason: null,
      notes: [],
      items: [
        meeting("Short call", 20, [14, 0], 30),
        meeting("Lease review", 20, [15, 0], 60),
        meeting("Lender call", 20, [15, 30], 60),
        meeting("Tomorrow sync", 21, [14, 0], 60),
      ],
    },
  ],
  tours: {
    state: "ready",
    reason: null,
    items: [
      {
        id: "t1",
        deal_id: "qa-deal-2",
        deal_name: "Example expansion",
        owner: "dell",
        planned_on: "2026-10-20",
        stop_count: 2,
      },
    ],
  },
};

async function route(page: Page, origin: string, answers: Record<string, object>) {
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== app) return route.abort();
    if (answers[url.pathname]) return route.fulfill({ json: answers[url.pathname] });
    const response = await page.request.fetch(`${origin}${url.pathname}${url.search}`, {
      method: request.method(),
      data: request.postData() ?? undefined,
      headers: { "content-type": "application/json" },
    });
    return route.fulfill({ response });
  });
}

const box = (page: Page, selector: string) =>
  page.locator(selector).evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
  });

async function expectOwnerLine(chip: Locator) {
  const owner = chip.locator(".cal-chip-deal");
  await expect(owner).toBeVisible({ timeout: 1000 });
  await expect(owner).toHaveText("Joe");
  assert.ok(
    await owner.evaluate((byline) => {
      const button = byline.closest("button");
      const name = button?.querySelector(".cal-chip-label");
      if (!button || !name) return false;
      const { top, bottom, height } = byline.getBoundingClientRect();
      const chipStyle = getComputedStyle(button);
      const contentBottom =
        button.getBoundingClientRect().bottom -
        Number.parseFloat(chipStyle.borderBottomWidth) -
        Number.parseFloat(chipStyle.paddingBottom);
      return (
        top >= name.getBoundingClientRect().bottom &&
        bottom <= contentBottom &&
        height >= Number.parseFloat(getComputedStyle(byline).lineHeight) &&
        byline.scrollWidth <= byline.clientWidth
      );
    }),
    "the meeting shows a complete owner line below its name",
  );
}

test("A busy phone Day opens with Now and the starting meeting in view", async (t) => {
  const outDir = temporaryDirectory("calendar-phone-now-", t);
  await buildArtifact({ root, outDir, commit: "0".repeat(40) });
  const server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const theme of ["light", "dark"]) {
    await t.test(theme, async (t) => {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        reducedMotion: "reduce",
      });
      t.after(() => page.close());
      await page.clock.setFixedTime(new Date(utc(20, 19, 30)));
      await page.addInitScript((theme) => {
        localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
        localStorage.setItem("doctorcre:today", "closed");
      }, theme);
      await route(page, server.origin, {
        "/api/engine/calendar/critical-dates": dates,
        "/api/engine/calendar/meetings": {
          ...meetings,
          meetings: [
            {
              ...meetings.meetings[0],
              items: [meeting("Site call", 20, [19, 30], 15), meeting("Lease call", 20, [19, 45], 15)],
            },
          ],
        },
      });
      await page.request.post(`${server.origin}/api/test/seed`, {
        data: { namespace: `calendar-phone-now-${theme}`, reset: true },
      });
      await page.goto(`${app}/calendar?view=day&d=2026-10-20`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(page.locator(".cal-day > .cal-chips")).toContainText("LOI expiry");
      await expect(page.locator(".cal-blocks button")).toHaveCount(2);

      const timeline = await box(page, ".cal-timeline");
      const now = await box(page, ".cal-now");
      const starting = await box(page, '.cal-blocks [title*="Site call"]');
      const bottom = timeline.top + timeline.height;
      assert.deepEqual(
        {
          now: now.top >= timeline.top && now.top + now.height <= bottom,
          meeting: starting.top >= timeline.top && starting.top < bottom,
        },
        { now: true, meeting: true },
        `Timeline ${timeline.top}–${bottom}, Now at ${now.top}, starting meeting at ${starting.top}`,
      );
    });
  }
});

test("Today opens a one-day timeline that fits the screen", async (t) => {
  const outDir = await temporaryDirectory("calendar-day-view-");
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root, outDir, commit: "0".repeat(40) });
  const server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const [width, height] of [
    [1280, 640],
    [1440, 900],
    [641, 844],
    [700, 844],
    [390, 844],
  ] as const)
    await t.test(`${width}x${height}`, async () => {
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
      try {
        await page.clock.install({ time: new Date("2026-10-20T15:00:00Z") });
        await page.addInitScript(() => localStorage.setItem("doctorcre:today", "closed"));
        await route(page, server.origin, {
          "/api/engine/calendar/critical-dates": dates,
          "/api/engine/calendar/meetings": meetings,
        });
        await page.request.post(`${server.origin}/api/test/seed`, {
          data: { namespace: `calendar-day-view-${width}`, reset: true },
        });
        await page.goto(`${app}/calendar?view=month&d=2026-09-01`);
        await expect(page.locator("#calAsOf")).toContainText("Updated");

        await page.getByRole("button", { name: "Today", exact: true }).click();
        await expect(page).toHaveURL(/\/calendar\?view=day&d=2026-10-20$/);
        await expect(page.getByRole("button", { name: "Day", exact: true })).toHaveAttribute("aria-pressed", "true");
        await expect(page.locator("#calPeriod")).toHaveText("Tuesday, Oct 20, 2026");
        await expect(page.locator(".cal-day-open")).toBeFocused();

        const band = page.locator(".cal-day > .cal-chips");
        const blocks = page.locator(".cal-blocks");
        for (const name of ["Send the synthetic proposal", "LOI expiry", "2 stops"]) {
          await expect(band).toContainText(name);
          await expect(blocks).not.toContainText(name);
        }
        await expect(blocks.locator("li")).toHaveCount(3);

        const nine = await box(page, '.cal-hours [data-hour="9"]');
        const short = await box(page, '.cal-blocks li:has([title*="Short call"])');
        assert.ok(
          Math.abs(short.top - nine.top) <= 1,
          `a 9:00 meeting starts on the 9 AM line: ${short.top} vs ${nine.top}`,
        );
        assert.ok(
          Math.abs(short.height - nine.height / 2) <= 1,
          `a 30-minute meeting is half an hour tall: ${short.height}`,
        );
        const shortChip = await box(page, '.cal-blocks [title*="Short call"]');
        assert.ok(
          Math.abs(shortChip.height - (short.height - 2)) <= 1,
          `a 30-minute meeting's chip fills its half hour: ${shortChip.height} in ${short.height}`,
        );
        if (width < 760) assert.ok(shortChip.height >= 44, `a phone chip is a 44px tap target: ${shortChip.height}`);
        const lane = await box(page, ".cal-blocks");
        const review = await box(page, '.cal-blocks li:has([title*="Lease review"])');
        const lender = await box(page, '.cal-blocks li:has([title*="Lender call"])');
        assert.ok(Math.abs(short.width - lane.width) <= 1, "a meeting with no overlap takes the full width");
        for (const half of [review, lender])
          assert.ok(Math.abs(half.width - lane.width / 2) <= 1, "overlapping meetings share the width");
        assert.ok(Math.abs(lender.left - review.left - lane.width / 2) <= 1, "overlapping meetings sit side by side");
        assert.ok(
          Math.abs(lender.top - review.top - nine.height / 2) <= 1,
          "the 10:30 meeting starts half an hour below 10:00",
        );

        const timeline = await box(page, ".cal-timeline");
        const now = await box(page, ".cal-now");
        assert.ok(now.top >= timeline.top && now.top <= timeline.top + timeline.height, "the now-line is on screen");
        const ten = await box(page, '.cal-hours [data-hour="10"]');
        assert.ok(Math.abs(now.top - ten.top) <= 2, `the now-line sits at 10:00 AM Central: ${now.top} vs ${ten.top}`);
        const page_ = await page.evaluate(() => ({
          height: document.documentElement.scrollHeight,
          width: document.documentElement.scrollWidth,
        }));
        assert.ok(page_.height <= height && page_.width <= width, `the page does not scroll: ${JSON.stringify(page_)}`);

        await page.locator('.cal-blocks [title*="Lease review"]').click();
        await expect(page.locator("#dayPanel")).toBeVisible();
        await expect(page.locator('#dayPanelBody [data-focus="true"] h3')).toHaveText("Lease review");
        const month = page.getByRole("button", { name: "Month", exact: true });
        if (width > 640) {
          const [switchBox, sheetBox, toolbarBox] = await Promise.all([
            page.getByRole("group", { name: "Calendar view", exact: true }).boundingBox(),
            page.locator("#dayPanel").boundingBox(),
            page.locator(".cal-toolbar").boundingBox(),
          ]);
          assert.ok(switchBox && sheetBox && toolbarBox, "the toolbar, view switch and sheet are visible");
          const switchEnd = switchBox.x + switchBox.width;
          assert.ok(
            switchEnd <= Math.min(sheetBox.x, toolbarBox.x + toolbarBox.width),
            `the view switch fits in the toolbar beside the sheet at ${width}px`,
          );
          await expect(month.locator("span")).toBeInViewport({ ratio: 1 });
        } else {
          await page.keyboard.press("Escape");
          await expect(page.locator("#dayPanel")).toBeHidden();
        }
        await month.click();
        await expect(page.locator("#calGrid")).toHaveAttribute("data-view", "month");
        await page.getByRole("button", { name: "Day", exact: true }).click();
        await expect(page.locator("#calGrid")).toHaveAttribute("data-view", "day");
        if (width > 640) {
          await page.keyboard.press("Escape");
          await expect(page.locator("#dayPanel")).toBeHidden();
        }

        await page.getByRole("button", { name: "Next day" }).click();
        await expect(page.locator("#calPeriod")).toHaveText("Wednesday, Oct 21, 2026");
        await expect(page).toHaveURL(/view=day&d=2026-10-21$/);
        await expect(blocks).toContainText("Tomorrow sync");
        await page.getByRole("button", { name: "Previous day" }).click();
        await expect(page.locator("#calPeriod")).toHaveText("Tuesday, Oct 20, 2026");
        await page.locator(".cal-day-open").focus();
        await page.keyboard.press("ArrowDown");
        await expect(page.locator('.cal-day-open[data-select-day="2026-10-21"]')).toBeFocused();
        await page.keyboard.press("ArrowUp");
        await expect(page.locator('.cal-day-open[data-select-day="2026-10-20"]')).toBeFocused();
        await page.keyboard.press("ArrowRight");
        await expect(page.locator('.cal-day-open[data-select-day="2026-10-21"]')).toBeFocused();
        await page.goBack();
        await expect(page.locator("#calPeriod")).toHaveText("Tuesday, Oct 20, 2026");
      } finally {
        await page.close();
      }
    });
});

test("A meeting's name fills its block, and a resize refits it", async (t) => {
  const outDir = await temporaryDirectory("calendar-day-names-");
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root, outDir, commit: "0".repeat(40) });
  const server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const long = "Quarterly planning with the lender, the landlord's broker and both partners about the second building";
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  t.after(() => page.close());
  await page.clock.install({ time: new Date("2026-10-22T13:00:00Z") });
  await page.addInitScript(() => localStorage.setItem("doctorcre:today", "closed"));
  await route(page, server.origin, {
    "/api/engine/calendar/critical-dates": { ...dates, critical_dates: [], next_steps: [] },
    "/api/engine/calendar/meetings": {
      ...meetings,
      meetings: [
        { ...meetings.meetings[0], items: [meeting(long, 22, [14, 0], 60), meeting("Quick call", 22, [16, 0], 15)] },
      ],
    },
  });
  await page.request.post(`${server.origin}/api/test/seed`, { data: { namespace: "calendar-day-names", reset: true } });
  await page.goto(`${app}/calendar?view=day&d=2026-10-22`);
  await expect(page.locator("#calAsOf")).toContainText("Updated");

  const nine = await box(page, '.cal-hours [data-hour="9"]');
  const quick = await box(page, '.cal-blocks li:has([title*="Quick call"])');
  assert.ok(
    Math.abs(quick.height - nine.height / 2) <= 1,
    `a 15-minute meeting takes half an hour so its name fits: ${quick.height}`,
  );

  const fit = () =>
    page.locator('.cal-blocks [title*="Quarterly planning"] .cal-chip-label').evaluate((label) => {
      const block = label.parentElement;
      if (!block) return "no block";
      const chip = getComputedStyle(block);
      const line = Number.parseFloat(getComputedStyle(label).lineHeight);
      const inner = block.clientHeight - Number.parseFloat(chip.paddingTop) - Number.parseFloat(chip.paddingBottom);
      const room = Math.floor(inner / line);
      const shown = Math.round(label.getBoundingClientRect().height / line);
      return shown === Math.min(room, Math.round(label.scrollHeight / line)) ? "fits" : `${shown} of ${room} lines`;
    });
  expect(await fit()).toBe("fits");
  const quickChip = page.getByRole("button", { name: /Quick call/ });
  const owner = quickChip.locator(".cal-chip-deal");
  await expect(owner).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(fit, { message: "a phone's taller hour shows more of the name" }).toBe("fits");
  await expectOwnerLine(quickChip);
  await page.setViewportSize({ width: 1280, height: 640 });
  await expect.poll(fit, { message: "back on a computer the name ends on its block's last line" }).toBe("fits");
  await expect(owner).toBeHidden();
});

test("A busy Day fits back-to-back meetings and true overlaps", async (t) => {
  const outDir = await temporaryDirectory("calendar-busy-day-");
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root, outDir, commit: "0".repeat(40) });
  const server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  const busy = [
    meeting("Discuss the construction schedule with the site team", 20, [14, 0], 15),
    meeting("Review the latest lease changes with the broker", 20, [14, 15], 15),
    meeting("Review timeline", 20, [15, 0], 60),
    meeting("Call the landlord", 20, [15, 30], 60),
    meeting("Site visit", 20, [14, 30], 30),
  ] as const;
  for (const [width, height] of [
    [390, 844],
    [1280, 640],
    [1440, 900],
  ] as const) {
    for (const theme of ["light", "dark"]) {
      await t.test(`${width}x${height} ${theme}`, async (t) => {
        const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
        t.after(() => page.close());
        await page.clock.setFixedTime(new Date("2026-10-20T15:00:00Z"));
        await page.addInitScript((theme) => {
          localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
          localStorage.setItem("doctorcre:today", "closed");
        }, theme);
        await route(page, server.origin, {
          "/api/engine/calendar/critical-dates": { ...dates, critical_dates: [], next_steps: [] },
          "/api/engine/calendar/meetings": { ...meetings, meetings: [{ ...meetings.meetings[0], items: busy }] },
        });
        await page.request.post(`${server.origin}/api/test/seed`, {
          data: { namespace: `calendar-busy-day-${width}-${theme}`, reset: true },
        });
        await page.goto(`${app}/calendar?view=day&d=2026-10-20`);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

        const blocks = page.locator(".cal-blocks");
        const chipFor = ({ title }: { title: string }) => blocks.getByRole("button", { name: new RegExp(title) });
        const [firstChip, secondChip, overlapChip, otherChip] = [
          chipFor(busy[0]),
          chipFor(busy[1]),
          chipFor(busy[2]),
          chipFor(busy[3]),
        ];
        await expect(blocks.getByRole("button")).toHaveCount(busy.length);
        await expect(firstChip).toBeInViewport({ ratio: 1, timeout: 1000 });
        const bounds = async (chip: typeof firstChip) =>
          (await chip.boundingBox()) ?? assert.fail("the meeting has no visible block");
        const [first, second, overlap, other] = await Promise.all([
          bounds(firstChip),
          bounds(secondChip),
          bounds(overlapChip),
          bounds(otherChip),
        ]);
        const lane = await box(page, ".cal-blocks");
        const hour = await box(page, '.cal-hours [data-hour="9"]');
        for (const short of [first, second]) {
          assert.ok(short.width >= lane.width - 4, "a back-to-back meeting uses the full lane");
          assert.ok(Math.abs(short.height + 2 - hour.height / 4) <= 1, "a block takes 15 minutes on the timeline");
          if (width === 390) assert.ok(short.height >= 44, "the short meeting is a touch target");
        }
        if (width === 390) {
          for (const short of [firstChip, secondChip]) await expect(short.locator(".cal-chip-deal")).toBeHidden();
          await expectOwnerLine(chipFor(busy[4]));
        }
        assert.ok(first.y + first.height <= second.y, "back-to-back blocks fit one above the other");
        assert.ok(overlap.y + overlap.height > other.y, "truly overlapping blocks occupy the same time");
        assert.ok(overlap.x + overlap.width <= other.x, "truly overlapping blocks sit side by side");
        for (const chip of [firstChip, secondChip, overlapChip, otherChip]) {
          assert.ok(
            await chip.locator(".cal-chip-label").evaluate((label) => {
              const text = label.getBoundingClientRect();
              const button = label.parentElement?.getBoundingClientRect();
              return (
                button &&
                text.bottom <= button.bottom &&
                Number.parseFloat(getComputedStyle(label).fontSize) >= 12 &&
                label.scrollWidth <= label.clientWidth &&
                label.scrollHeight <= label.clientHeight
              );
            }),
            "the time and meeting name fit at readable size",
          );
        }
        assert.ok(await page.locator(".cal-timeline").evaluate((node) => node.scrollWidth <= node.clientWidth));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      });
    }
  }
});
