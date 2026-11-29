import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";

const session = { actor: { slug: "joe" }, csrf_token: "synthetic-joe" };

const phases = [
  ["pending", "Prospective Client"],
  ["research", "Research"],
  ["site_selection", "Site Selection"],
  ["negotiation", "Negotiating"],
  ["legal", "Legal"],
  ["due_diligence", "Due Diligence"],
  ["closing", "Closing"],
] satisfies [string, string][];

const dealPhases = [...Array<string>(12).fill("pending"), ...phases.map(([phase]) => phase), "pending"];
const deals = dealPhases.map((phase, n) => ({
  id: `00000000-0000-4000-8000-${String(n + 1).padStart(12, "0")}`,
  name: `Example Practice ${n + 1}`,
  owner: "joe",
  phase,
  operating_state: "active",
  attention: n === 0 ? { reason: "A next step is late." } : null,
  open_actions: [
    {
      id: `step-${n}`,
      description:
        "Call the landlord to confirm the inspection date, access arrangements and handover instructions before sending the plan",
      owner: "joe",
      due_on: n === 0 ? "2026-11-17" : "2026-11-18",
    },
  ],
  ...(n === 11 && {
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
}));

const [plainDeal] = deals;
const movedDeal = deals.find((deal) => deal.phase_change);
assert.ok(plainDeal && movedDeal);
const [plainStep] = plainDeal.open_actions;
assert.ok(plainStep);

const parked = {
  id: "00000000-0000-4000-8000-000000000021",
  name: "Example Parked Practice",
  owner: "dell",
  phase: "research",
  operating_state: "parked",
  parking_reason: "client_paused",
  parking_note: "Waiting for the example lease.",
  client_portal_url: "https://example.invalid/client",
};

const vendor = {
  party_id: "00000000-0000-4000-9000-000000000001",
  role: "lender",
  company: { name: "Example Finance" },
  contact: { name: "Example Representative", email: "example@example.invalid" },
};

const dimensions = [
  { width: 1280, height: 599, hasTouch: false },
  { width: 1280, height: 640, hasTouch: false },
  { width: 1280, height: 640, hasTouch: true },
  { width: 1440, height: 779, hasTouch: false },
  { width: 390, height: 844, hasTouch: false },
  { width: 390, height: 844, hasTouch: true },
].flatMap((viewport) => ["light", "dark"].map((theme) => ({ ...viewport, theme })));

async function openList(page: Page, origin: string, theme: string, mode = "live") {
  await page.addInitScript(
    (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
    theme,
  );
  await page.clock.setFixedTime(new Date("2026-11-18T18:00:00Z"));
  await page.goto(`${origin}/deals?mode=${mode}&view=list`);
  const list = page.locator(".deal-list");
  await list.locator(".deal-row").first().waitFor();
  return list;
}

test("Deals List groups rows in board order and keeps move receipts and Parked actions visible", async (t) => {
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ENGINE_ROUTING: { get: async () => "on" },
    CARR: { fetch: async () => Response.json(session) },
    ENGINE: {
      fetch: async (request: Request) =>
        new URL(request.url).pathname.endsWith("/prospects")
          ? Response.json({ count: 0, prospects: [] })
          : Response.json({
              schema_version: "local-deals-board.v2",
              actor: "joe",
              deals: [...deals, parked],
              closed_deals: [],
              lost_deals: [],
            }),
    },
  };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const { width, height, hasTouch, theme } of dimensions) {
    await t.test(`${width}x${height} ${theme}, ${hasTouch ? "coarse" : "fine"} pointer`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height }, hasTouch, reducedMotion: "reduce" });
      t.after(() => page.close());
      const list = await openList(page, server.origin, theme);
      const headings = list.getByRole("heading", { level: 3 });
      const counts = phases.map(([slug, name]) => `${name} ${deals.filter((deal) => deal.phase === slug).length}`);
      assert.deepEqual(
        (await headings.allTextContents()).map((name) => name.trim().replace(/\s+/g, " ")),
        [...counts, "Parked 1"],
      );
      assert.equal(await list.locator(".deal-row").count(), deals.length);
      const plain = list
        .locator(".deal-row")
        .filter({ has: page.getByRole("button", { name: plainDeal.name, exact: true }) });
      const next = plain.getByText(plainStep.description, { exact: true });
      assert.equal(await next.getAttribute("title"), plainStep.description);
      assert.equal(await next.evaluate((el) => getComputedStyle(el).textOverflow), "ellipsis");
      assert.equal(await plain.getByText("Due Nov 17", { exact: true }).getAttribute("data-tone"), "late");
      assert.equal(await plain.getByText("Needs attention", { exact: true }).isVisible(), true);
      assert.equal(await plain.locator(".owner [aria-hidden]").textContent(), "J");
      assert.match(await plain.ariaSnapshot(), /Owner: Joe/);
      assert.equal(await list.getByText("Due today", { exact: true }).first().getAttribute("data-tone"), "today");

      const moved = list
        .locator(".deal-row")
        .filter({ has: page.getByRole("button", { name: movedDeal.name, exact: true }) });
      const receipt = moved.locator(".auto-move");
      assert.equal(await receipt.getByText("Moved automatically", { exact: true }).isVisible(), true);
      assert.equal(await receipt.getByText("Mon, Nov 16, 2026", { exact: true }).isVisible(), true);
      assert.equal(await receipt.getByText(/Call on/).isVisible(), true);
      assert.equal(await moved.getByRole("button", { name: "Undo" }).count(), 0);
      const [summaryBox, moveBox, plainBox] = await Promise.all([
        moved.getByRole("button", { name: movedDeal.name, exact: true }).boundingBox(),
        receipt.boundingBox(),
        plain.boundingBox(),
      ]);
      assert.ok(summaryBox && moveBox && plainBox);
      assert.ok(moveBox.y >= summaryBox.y + summaryBox.height, "the receipt follows the summary");
      if (width >= 1024 && !hasTouch) assert.ok(moveBox.height < 26, "the receipt fits on the second line");
      if (!hasTouch) assert.ok(plainBox.height >= 34 && plainBox.height <= (width === 390 ? 64 : 40));
      const nextBox = await next.boundingBox();
      const nameBox = await plain.getByRole("button", { name: plainDeal.name, exact: true }).boundingBox();
      assert.ok(nextBox && nameBox);
      if (width === 390) assert.ok(nextBox.y >= nameBox.y + nameBox.height);
      else assert.ok(Math.abs(nextBox.y + nextBox.height / 2 - nameBox.y - nameBox.height / 2) < 1);
      if (width === 1280 && height === 640 && !hasTouch) {
        const visible = await list.locator(".deal-row").evaluateAll((rows) => {
          const area = rows[0]?.closest("#kanban")?.getBoundingClientRect();
          return rows.filter((row) => {
            const box = row.getBoundingClientRect();
            return area && box.top >= area.top && box.bottom <= area.bottom;
          }).length;
        });
        assert.ok(visible >= 11, `${visible} rows fit`);
      }

      const phase = headings.first().getByRole("button");
      await phase.press("Space");
      assert.equal(await phase.getAttribute("aria-expanded"), "false");
      assert.equal(await plain.count(), 0);
      await phase.press("Enter");
      assert.equal(await plain.count(), 1);

      const parkedToggle = headings.last().getByRole("button");
      assert.equal(await parkedToggle.getAttribute("aria-expanded"), "false");
      await parkedToggle.press("Enter");
      const parkedRow = list.locator(".deal-row").filter({ hasText: parked.name });
      assert.equal(await parkedRow.getByText(parked.parking_note, { exact: true }).isVisible(), true);
      assert.equal(await parkedRow.getByRole("button", { name: "Revive" }).isVisible(), true);
      if (!hasTouch && width === 390) {
        await parkedRow.getByRole("button", { name: parked.name, exact: true }).click({ button: "right" });
        const menu = page.getByRole("menu", { name: `Actions for ${parked.name}` });
        assert.deepEqual(await menu.getByRole("menuitem").allTextContents(), ["Open", "Revive", "Client website"]);
        await page.keyboard.press("Escape");
      }

      assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), hasTouch);
      const targets = await list.getByRole("button").evaluateAll((buttons) =>
        buttons.map((button) => {
          const { width, height } = button.getBoundingClientRect();
          return { name: button.textContent, width, height };
        }),
      );
      assert.deepEqual(
        targets.filter((target) =>
          hasTouch ? target.width < 44 || target.height < 44 : target.height < 28 || target.height > 32,
        ),
        [],
      );
      const fit = await page.evaluate(() => ({
        horizontal: document.documentElement.scrollWidth <= innerWidth,
        pageFits: document.documentElement.scrollHeight <= innerHeight,
      }));
      assert.equal(fit.horizontal, true);
      if (width >= 1024) {
        assert.equal(fit.pageFits, true);
        const today = page.getByRole("button", { name: "Today sidebar", exact: true });
        assert.equal(await today.getAttribute("aria-expanded"), "false");
        await today.click();
        assert.equal(await today.getAttribute("aria-expanded"), "true");
        assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), true);
      }
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
    });
  }
});

test("Deals List shows copied moves and vendor links on the same row", async (t) => {
  const seed = JSON.parse(await readFile("data/board-seed.json", "utf8"));
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { CARR: { fetch: async () => Response.json(session) } },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.route("**/data/board-seed.json", (route) =>
    route.fulfill({
      json: {
        ...seed,
        seed_events: [
          ...seed.seed_events,
          {
            id: "example-loi-move",
            actor: "claude",
            verb: "patch-deal-field",
            subject_type: "deal",
            subject_id: "d14",
            field: "phase",
            old_value: "Research",
            new_value: "Negotiation",
            automatic: true,
            change_reason: "LOI sent",
            evidence_date: "2026-10-03",
            recorded_at: "2026-10-03T12:00:00Z",
          },
        ],
        deals: seed.deals.map((deal: { id: string }) =>
          deal.id === "d14"
            ? { ...deal, phase: "Negotiation", vendors: [vendor] }
            : deal.id === "d06"
              ? { ...deal, vendors: [vendor] }
              : deal,
        ),
      },
    }),
  );
  const list = await openList(page, server.origin, "dark", "demo");
  const row = list.locator('[data-id="d14"]');
  assert.equal(await row.getByText("Moved automatically: LOI sent", { exact: true }).isVisible(), true);
  const vendorLink = row.getByRole("link", { name: vendor.company.name });
  assert.equal(await vendorLink.count(), 1);
  assert.equal(await vendorLink.isVisible(), true);
  const linkBox = await vendorLink.boundingBox();
  assert.ok(linkBox && linkBox.width >= 44 && linkBox.height >= 44);
  await row.getByText("Contact details", { exact: true }).click();
  assert.equal(await row.getByRole("link", { name: vendor.contact.email }).isVisible(), true);
  assert.equal(await page.locator("#recordPanel").isVisible(), false);
  await page.getByRole("button", { name: "Parked", exact: true }).click();
  assert.equal(
    await list.locator('[data-id="d06"]').getByRole("link", { name: vendor.company.name }).isVisible(),
    true,
  );
  await page.route("**/vendors?*", (route) => route.fulfill({ body: "Example vendor" }));
  await vendorLink.click();
  assert.equal(new URL(page.url()).pathname, "/vendors");
  assert.equal(new URL(page.url()).searchParams.get("record"), vendor.party_id);
  assert.equal(new URL(page.url()).searchParams.get("q"), vendor.company.name);
});
