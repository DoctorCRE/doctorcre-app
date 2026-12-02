import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { expect as baseExpect } from "@playwright/test";
import { buildArtifact } from "../scripts/artifact.mjs";
import { createQaServer } from "../scripts/qa-fixture-server.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium, WAIT_MS } from "./browser-harness.mjs";

const expect = baseExpect.configure({ timeout: WAIT_MS });
const root = fileURLToPath(new URL("../", import.meta.url));
const app = "https://doctorcre-app-staging.joe-bookout-carr-us.workers.dev";
const today = "2026-10-20";
const stepPath = "/api/engine/next-steps";
const records = {
  Deal: { id: "10000000-0000-4000-8000-000000000001", name: "Example lease", kind: "deal" },
  Lead: { id: "10000000-0000-4000-8000-000000000002", name: "Example lead", kind: "lead" },
  Vendor: { id: "10000000-0000-4000-8000-000000000003", name: "Example vendor", kind: "vendor" },
};
const moveRecord = { id: "10000000-0000-4000-8000-000000000004", name: "Example renewal", kind: "deal" };
const criticalDates = ["proposed", "confirmed"].map((status, index) => ({
  id: `critical-${status}`,
  deal_id: records.Deal.id,
  deal_name: records.Deal.name,
  kind: `${status} option`,
  owner: "joe",
  due_on: `2026-10-${19 + index}`,
  done: false,
  status,
  movable: false,
}));
type RecordChoice = (typeof records)[keyof typeof records];
function step(id: string, record: RecordChoice, what: string, due_on: string, change_id: number) {
  return {
    id,
    what,
    owner: "joe",
    record_kind: record.kind,
    record_label: record.name,
    record_id: record.id,
    open_url:
      record.kind === "deal"
        ? `/deals?deal=${record.id}&focus=next-step&step=${id}`
        : record.kind === "lead"
          ? `/leads?lead=${record.id}`
          : `/relationships?node=party:${record.id}&step=${id}`,
    due_on,
    days_late: 0,
    display_on: due_on,
    change_id,
    movable: true,
  };
}
type Write = { path: string; body: Record<string, unknown> };
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

test("Calendar moves and adds exact open steps", async (t) => {
  const outDir = await temporaryDirectory("calendar-step-actions-", t);
  await buildArtifact({ root, outDir, commit: "0".repeat(40) });
  const server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [1440, 390]) {
    for (const theme of ["light", "dark"]) {
      await t.test(`${width} ${theme}`, async (t) => {
        const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
        t.after(() => page.close());
        await page.clock.setFixedTime(new Date(`${today}T15:00:00Z`));
        await page.addInitScript((theme) => {
          localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
          localStorage.setItem("doctorcre:today", "closed");
        }, theme);
        await page.request.post(`${server.origin}/api/test/seed`, {
          data: { namespace: `calendar-step-actions-${width}-${theme}`, reset: true },
        });

        const moving = step("open-step", moveRecord, "Check the example lease", today, 0);
        const building = {
          ...step(
            "building-step",
            {
              id: "10000000-0000-4000-8000-000000000005",
              name: "Example building",
              kind: "building",
            },
            "Confirm the building tour",
            "2026-10-30",
            0,
          ),
          open_url: `/deals?deal=${records.Deal.id}`,
        };
        const saved = [moving, building];
        const writes: Write[] = [];
        let emptyCalendar = true;
        let reads = 0;
        let change = 10;
        await page.route(`${app}/**/*`, async (route) => {
          const request = route.request();
          const { pathname, search } = new URL(request.url());
          if (pathname === "/api/engine/calendar/critical-dates") {
            reads += 1;
            return route.fulfill({
              json: {
                schema_version: "calendar-critical-dates.v1",
                critical_dates: emptyCalendar ? [] : criticalDates,
                next_steps: emptyCalendar ? [] : saved,
              },
            });
          }
          if (pathname === "/mcp" && request.postDataJSON()?.params?.name === "find") {
            assert.equal(request.headers()["x-doctorcre-search"], "search.v1");
            const id = request.postDataJSON().id;
            return route.fulfill({
              json: {
                jsonrpc: "2.0",
                id,
                result: {
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify({
                        schema_version: "search.v1",
                        deals: [{ ...records.Deal, phase: "diligence", owner: "joe" }],
                        parties: [
                          {
                            ...records.Lead,
                            kind: "person",
                            roles: ["lead"],
                            city: null,
                            lead_id: records.Lead.id,
                            deals: [],
                          },
                          {
                            ...records.Vendor,
                            kind: "company",
                            roles: ["vendor"],
                            city: null,
                            lead_id: null,
                            deals: [],
                          },
                        ],
                        files: [],
                      }),
                    },
                  ],
                },
              },
            });
          }
          if (pathname === stepPath || (pathname.startsWith(`${stepPath}/`) && pathname.endsWith("/changes"))) {
            const body: unknown = request.postDataJSON();
            assert.ok(isRecord(body));
            writes.push({ path: pathname, body });
            assert.match(String(body.idempotency_key), /^[0-9a-f-]{36}$/i);
            assert.ok(request.headers()["x-carr-csrf"]);
            assert.ok(typeof body.due_on === "string");
            if (pathname !== stepPath) {
              const changed = saved.find(({ id }) => pathname === `${stepPath}/${id}/changes`);
              assert.ok(changed);
              assert.equal(body.strict_version, true);
              if (body.seen_change_id !== changed.change_id) {
                return route.fulfill({
                  status: 409,
                  json: { error: "version_conflict", current_version: changed.change_id },
                });
              }
              changed.due_on = body.due_on;
              changed.display_on = body.due_on;
              changed.change_id = ++change;
              return route.fulfill({ json: { next_step_id: changed.id, change_id: changed.change_id } });
            }
            assert.equal(body.replaces, undefined);
            const target = Object.values(records).find(({ id }) => id === (body.deal_id ?? body.party_id));
            assert.ok(target);
            assert.equal(target.id, target.kind === "deal" ? body.deal_id : body.party_id);
            const existing = saved.find(({ record_id }) => record_id === target.id);
            if (existing)
              return route.fulfill({ status: 409, json: { error: "open_step_exists", next_step_id: existing.id } });
            assert.ok(typeof body.what === "string");
            const created = step(`added-${target.kind}`, target, body.what, body.due_on, ++change);
            saved.push(created);
            return route.fulfill({ status: 201, json: { next_step_id: created.id, change_id: created.change_id } });
          }
          const response = await page.request.fetch(`${server.origin}${pathname}${search}`, {
            method: request.method(),
            data: request.postData() ?? undefined,
            headers: { "content-type": "application/json" },
          });
          return route.fulfill({ response });
        });

        const cell = (day: string) => page.locator(`#calGrid [role="gridcell"][data-day="${day}"]`);
        const chip = (day: string, text: string) => cell(day).getByRole("button", { name: new RegExp(text) });
        const openDay = (day: string) => cell(day).locator(".cal-day-open").click();
        const closeDay = () => page.getByRole("button", { name: "Close day" }).click();
        const week = "2026-10-21";
        const newer = "2026-10-22";
        const changed = "2026-10-23";
        const movingChip = (day: string) => chip(day, moving.what);
        const undo = () => page.getByRole("button", { name: "Undo", exact: true }).click();
        const assertChange = (index: number, day: string, version: number, undo = false) => {
          assert.equal(writes.length, index + 1);
          assert.deepEqual(
            { ...writes[index]?.body, idempotency_key: undefined },
            {
              due_on: day,
              seen_change_id: version,
              strict_version: true,
              idempotency_key: undefined,
              ...(undo ? { undo_move: true } : {}),
            },
          );
        };
        async function editDate(from: string, to: string, what = moving.what) {
          const mover = chip(from, what);
          if (width === 390) await mover.tap();
          else await mover.press("Enter");
          const button = page.getByRole("button", { name: "Move step", exact: true });
          if (width === 390) await button.tap();
          else await button.press("Enter");
          const editor = page.getByRole("dialog", { name: "Move step" });
          await expect(editor.getByLabel("Due date")).toHaveValue(from);
          await editor.getByLabel("Due date").fill(to);
          await editor.getByRole("button", { name: "Save date" }).press("Enter");
          await expect(editor).toBeHidden();
        }

        await page.goto(`${app}/calendar?view=month&d=${today}`);
        await expect(page.locator("#calAsOf")).toContainText("Updated");
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await openDay(today);
        await expect(page.getByText("No events scheduled.")).toBeVisible();
        await expect(page.getByRole("button", { name: "Add step" })).toBeVisible();
        await closeDay();
        emptyCalendar = false;
        await page.getByRole("button", { name: "Refresh Calendar" }).click();
        await expect(movingChip(today)).toHaveCount(1);

        for (const [index, critical] of criticalDates.entries()) {
          const dateChip = chip(critical.due_on, critical.kind);
          assert.equal(await dateChip.evaluate((node) => (node instanceof HTMLElement ? node.draggable : null)), false);
          await dateChip.click();
          const sheet = page.getByRole("dialog", { name: /Oct/ });
          const row = sheet
            .locator("li")
            .filter({ has: page.getByRole("heading", { name: new RegExp(critical.kind) }) });
          if (critical.status === "proposed")
            await expect(row.getByRole("heading")).toHaveText(`Proposed · ${critical.kind}`);
          await expect(row.getByRole("button", { name: "Move step" })).toHaveCount(0);
          assert.equal(await row.count(), 1, `critical date ${index} remains in the day list`);
          await closeDay();
        }

        await editDate(today, today);
        await expect(movingChip(today)).toHaveCount(1);
        assert.equal(writes.length, 0, "same-day move never saves");
        await closeDay();

        if (width === 1440) await movingChip(today).dragTo(cell(today).locator(".cal-day-open"));
        if (width === 1440) await movingChip(today).dragTo(cell(week).locator(".cal-day-open"));
        else await editDate(today, week);
        await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
        assertChange(0, week, 0);
        await expect(movingChip(week)).toHaveCount(1);
        await undo();
        await expect(movingChip(today)).toHaveCount(1);
        await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveCount(0);
        assertChange(1, today, 11, true);
        await closeDay();

        await page.getByRole("button", { name: "Week", exact: true }).click();
        if (width === 1440) await movingChip(today).dragTo(cell(newer).locator(".cal-day-open"));
        else await editDate(today, newer);
        await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
        assertChange(2, newer, 12);
        moving.due_on = changed;
        moving.display_on = changed;
        moving.change_id = 14;
        await undo();
        await expect(page.getByText(/step changed.*Oct 23/i)).toBeVisible();
        await expect(movingChip(changed)).toHaveCount(1);
        await expect(movingChip(today)).toHaveCount(0);
        assertChange(3, today, 13, true);
        await closeDay();

        await page.getByRole("button", { name: "Month", exact: true }).click();
        async function add(day: string, kind: keyof typeof records, what: string) {
          await openDay(day);
          await expect(page.getByText("No events scheduled.")).toBeVisible();
          await page.getByRole("button", { name: "Add step" }).click();
          const editor = page.getByRole("dialog", { name: "Add step" });
          await editor.getByLabel("Record type").selectOption({ label: kind });
          await editor.getByLabel("Record name").fill(records[kind].name);
          await editor.getByRole("button", { name: "Search", exact: true }).click();
          await editor.getByRole("button", { name: new RegExp(`^${records[kind].name}`) }).click();
          await editor.getByLabel("Next step").fill(what);
          await expect(editor.getByLabel("Due date")).toHaveValue(day);
          const before = reads;
          await editor.getByRole("button", { name: "Save next step" }).click();
          await expect(editor).toBeHidden();
          assert.ok(reads > before, "Calendar rereads after the save");
        }

        for (const [kind, day] of [
          ["Lead", "2026-10-26"],
          ["Vendor", "2026-10-27"],
          ["Deal", "2026-10-28"],
        ] satisfies [keyof typeof records, string][]) {
          const wording = `Add the example ${kind.toLowerCase()} step`;
          await add(day, kind, wording);
          const created = chip(day, wording);
          await expect(created).toHaveAttribute("draggable", "true");
          await expect(created).toHaveAccessibleName(new RegExp(`${kind} ${records[kind].name}`));
          const expected = {
            Deal: `/deals?deal=${records.Deal.id}&focus=next-step&step=added-deal`,
            Lead: `/leads?lead=${records.Lead.id}`,
            Vendor: `/relationships?node=party:${records.Vendor.id}&step=added-vendor`,
          };
          await expect(page.getByRole("link", { name: records[kind].name })).toHaveAttribute("href", expected[kind]);
          assert.equal(writes.at(-1)?.body.due_on, day);
          await closeDay();
        }

        await add("2026-10-29", "Deal", "Try a second lease step");
        await expect(page.getByText(/already.*step.*Oct 28/i)).toBeVisible();
        await expect(chip("2026-10-28", "Add the example deal step")).toHaveCount(1);
        await expect(chip("2026-10-29", "Try a second lease step")).toHaveCount(0);
        const existing = saved.filter(({ record_id }) => record_id === records.Deal.id);
        assert.deepEqual(
          existing.map(({ id, due_on }) => ({ id, due_on })),
          [{ id: "added-deal", due_on: "2026-10-28" }],
        );
      });
    }
  }
});
