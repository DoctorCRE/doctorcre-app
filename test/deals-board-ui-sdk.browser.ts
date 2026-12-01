import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import worker from "../src/worker.js";
import { chromium } from "./browser-harness.mjs";

const deals = [
  {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Example North Clinic",
    owner: "joe",
    phase: "pending",
    operating_state: "active",
    market: "Example Market",
    next_critical_date: { due_on: "2026-12-01" },
    open_actions: [{ id: "step-1", description: "Confirm suite layout", owner: "joe", due_on: "2026-11-24" }],
  },
  {
    id: "00000000-0000-4000-8000-000000000002",
    name: "Example South Dental",
    owner: "dell",
    phase: "negotiation",
    operating_state: "active",
    market: "Example South",
    open_actions: [{ id: "step-2", description: "Review draft LOI", owner: "dell", due_on: "2026-11-26" }],
  },
  {
    id: "00000000-0000-4000-8000-000000000003",
    name: "Example Parked Practice",
    owner: "joe",
    phase: "research",
    operating_state: "parked",
    parking_reason: "client_paused",
    open_actions: [],
  },
];

const expectedTokenPairs: readonly (readonly [string, string])[] = [
  ["--ui-background", "--surface-1"],
  ["--ui-foreground", "--fg"],
  ["--ui-muted", "--surface-3"],
  ["--ui-muted-foreground", "--fg-muted"],
  ["--ui-border", "--hairline"],
  ["--ui-input", "--hairline-strong"],
  ["--ui-primary", "--accent"],
  ["--ui-primary-foreground", "--on-accent"],
  ["--ui-destructive", "--status-danger-ink"],
  ["--ui-ring", "--focus-ring"],
  ["--ui-ring-border", "--focus-ring"],
  ["--ui-overlay", "--scrim"],
  ["--ui-radius", "--radius-2"],
  ["--ui-spacing", "--space-1"],
  ["--ui-font-size", "--font-size-2"],
  ["--ui-font-sans", "--font-text"],
  ["--ui-font-mono", "--font-mono"],
];

let axeSourcePromise: Promise<string> | undefined;
const axeSource = () => {
  axeSourcePromise ??= readFile("node_modules/axe-core/axe.min.js", "utf8");
  return axeSourcePromise;
};

async function openBoard(page: Page, theme: "light" | "dark", { timelineEnabled = true } = {}) {
  const session = { actor: { slug: "joe" }, csrf_token: "synthetic-joe" };
  const boardPayload = {
    schema_version: "local-deals-board.v2",
    actor: "joe",
    deals,
    closed_deals: [],
    lost_deals: [],
    accounts: [],
  };
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ENGINE_ROUTING: { get: async () => (timelineEnabled ? "on" : "off") },
    CARR: {
      fetch: async (request: Request) => {
        if (new URL(request.url).pathname === "/mcp") {
          const payload: unknown = await request.json();
          const id = typeof payload === "object" && payload !== null && "id" in payload ? payload.id : 1;
          return Response.json({
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(boardPayload) }] },
          });
        }
        return Response.json(session);
      },
    },
    ENGINE: {
      fetch: async (request: Request) =>
        new URL(request.url).pathname.endsWith("/prospects")
          ? Response.json({ count: 0, prospects: [] })
          : Response.json(boardPayload),
    },
  };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (message.text() === "Failed to load resource: net::ERR_FAILED") return;
    errors.push(`console.error: ${message.text()}`);
  });
  await page.addInitScript((mode) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: mode }));
    localStorage.setItem("dealroom-theme", mode);
  }, theme);
  await page.route("https://fonts.googleapis.com/**", (route) => route.fulfill({ status: 200, body: "" }));
  await page.route("**/__test-axe.js", async (route) => {
    await route.fulfill({ contentType: "application/javascript; charset=utf-8", body: await axeSource() });
  });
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
  await page.goto(`${server.origin}/deals?mode=live&view=board`);
  await page.locator(".kanban-column[data-column] .kanban-card").first().waitFor();
  return { server, errors };
}

async function runAxe(page: Page, selector: string) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        if (Reflect.get(window, "axe")) {
          resolve();
          return;
        }
        const script = document.createElement("script");
        script.src = "/__test-axe.js";
        script.onload = () => resolve();
        script.onerror = () => reject(new Error("Could not load axe-core"));
        document.head.append(script);
      }),
  );
  return page.evaluate(async (target) => {
    // Loaded from local node_modules/axe-core bundle.
    const axe = Reflect.get(window, "axe") as {
      run: (context: string) => Promise<{ violations: { id: string; help: string; nodes: { html: string }[] }[] }>;
    };
    const result = await axe.run(target);
    return result.violations.map((item) => ({
      id: item.id,
      help: item.help,
      nodes: item.nodes.map((node) => node.html),
    }));
  }, selector);
}

test("Deals board ui-sdk controls match app tokens, navigate by keyboard, avoid overlap, and pass axe-core", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    for (const theme of ["light", "dark"] as const) {
      await t.test(`${width}px ${theme}`, async (t) => {
        const context = await browser.newContext({
          viewport: { width, height },
          hasTouch: width < 768,
          isMobile: width < 768,
        });
        t.after(() => context.close());
        const page = await context.newPage();
        const { server, errors } = await openBoard(page, theme);
        t.after(() => server.close());

        assert.equal(await page.locator("html").getAttribute("data-theme"), theme);

        const tokenCheck = await page.evaluate((pairs) => {
          const styles = getComputedStyle(document.documentElement);
          const probe = document.createElement("div");
          document.body.append(probe);
          const resolveColor = (variable: string) => {
            probe.style.color = "";
            probe.style.color = `var(${variable})`;
            return getComputedStyle(probe).color;
          };
          const mismatches: { ui: string; app: string; actual: string; expected: string }[] = [];
          for (const [uiToken, appToken] of pairs) {
            const actualRaw = styles.getPropertyValue(uiToken).trim();
            const expectedRaw = styles.getPropertyValue(appToken).trim();
            const isColor = !uiToken.includes("radius") && !uiToken.includes("spacing") && !uiToken.includes("font");
            const actual = isColor ? resolveColor(uiToken) : actualRaw;
            const expected = isColor ? resolveColor(appToken) : expectedRaw;
            if (!actualRaw || actual !== expected) {
              mismatches.push({ ui: uiToken, app: appToken, actual, expected });
            }
          }
          probe.remove();
          return mismatches;
        }, expectedTokenPairs);
        assert.deepEqual(tokenCheck, [], "--ui-* tokens must resolve to existing css/tokens.css values");

        const ownerGroup = page.locator('#boardChips[data-slot="toggle-group"]');
        await ownerGroup.waitFor();

        const toolbarOverlap = await page.evaluate(() => {
          const controls = [...document.querySelectorAll('.board-toolbar [data-slot="toggle"]')]
            .filter((el) => el.checkVisibility())
            .map((el) => ({ label: el.textContent?.trim() ?? "", rect: el.getBoundingClientRect() }));
          const clipped = controls.filter(
            ({ rect }) => rect.left < -1 || rect.right > window.innerWidth + 1 || rect.height <= 0,
          );
          const overlaps: string[] = [];
          for (let i = 0; i < controls.length; i++) {
            const first = controls[i];
            if (!first) continue;
            for (let j = i + 1; j < controls.length; j++) {
              const second = controls[j];
              if (!second) continue;
              if (
                first.rect.left + 1 < second.rect.right &&
                second.rect.left + 1 < first.rect.right &&
                first.rect.top + 1 < second.rect.bottom &&
                second.rect.top + 1 < first.rect.bottom
              ) {
                overlaps.push(`${first.label} <> ${second.label}`);
              }
            }
          }
          return { count: controls.length, clipped, overlaps };
        });
        assert.ok(toolbarOverlap.count >= 6, "toolbar renders owner, view, and parked toggles");
        assert.deepEqual(toolbarOverlap.clipped, [], "no toolbar control clips past the viewport");
        assert.deepEqual(toolbarOverlap.overlaps, [], "no toolbar controls overlap");

        const allToggle = page.locator('#boardChips [data-slot="toggle"]', { hasText: "All" });
        const joeToggle = page.locator('#boardChips [data-slot="toggle"]', { hasText: "Joe" });
        await allToggle.focus();
        await page.keyboard.press("ArrowRight");
        assert.equal(await joeToggle.evaluate((el) => el === document.activeElement), true);
        await page.keyboard.press("Space");
        assert.equal(await joeToggle.getAttribute("aria-pressed"), "true");
        assert.equal(await page.getByRole("button", { name: "Example North Clinic", exact: true }).count(), 1);
        assert.equal(await page.getByRole("button", { name: "Example South Dental", exact: true }).count(), 0);

        await page.keyboard.press("ArrowLeft");
        await page.keyboard.press("Space");
        assert.equal(await allToggle.getAttribute("aria-pressed"), "true");

        const listToggle = page.locator('#listView[data-slot="toggle"]');
        await listToggle.click();
        await page.locator(".deal-list .deal-row").first().waitFor();

        const optionsTrigger = page.locator('#dealListOptionsOpen[data-slot="popover-trigger"]');
        await optionsTrigger.waitFor();
        await optionsTrigger.focus();
        await page.keyboard.press("Enter");

        const popover = page.locator('#dealListOptions[data-slot="popover-content"]');
        await popover.waitFor();

        const popoverBounds = await popover.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          return {
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
            width: window.innerWidth,
            height: window.innerHeight,
            overflowX: node.scrollWidth - node.clientWidth,
          };
        });
        assert.ok(popoverBounds.left >= 0, `popover left (${popoverBounds.left}) stays in viewport`);
        assert.ok(
          popoverBounds.right <= popoverBounds.width + 1,
          `popover right (${popoverBounds.right}) fits within ${popoverBounds.width}`,
        );
        assert.ok(popoverBounds.top >= 0, `popover top (${popoverBounds.top}) stays in viewport`);
        assert.ok(
          popoverBounds.bottom <= popoverBounds.height + 1,
          `popover bottom (${popoverBounds.bottom}) fits within ${popoverBounds.height}`,
        );
        assert.equal(popoverBounds.overflowX, 0, "popover has zero horizontal overflow");

        const marketBox = popover.getByRole("checkbox", { name: "Market", exact: true });
        await marketBox.focus();
        await page.keyboard.press("Space");
        assert.equal(await marketBox.getAttribute("aria-checked"), "true");
        assert.equal(await page.locator(".deal-list").getByText("Example Market", { exact: true }).isVisible(), true);

        assert.deepEqual(errors, [], "zero console errors or CSP violations");

        // axe-core measures painted contrast, so wait until the entrance fade finishes.
        await page.waitForFunction(() => {
          const el = document.getElementById("dealListOptions");
          return el !== null && !el.hasAttribute("data-starting-style") && getComputedStyle(el).opacity === "1";
        });
        assert.deepEqual(await runAxe(page, ".board-toolbar"), [], "Deals board toolbar has zero axe-core violations");
        assert.deepEqual(
          await runAxe(page, "#dealListOptions"),
          [],
          "Open List options popover has zero axe-core violations",
        );

        await page.keyboard.press("Escape");
        await popover.waitFor({ state: "hidden" });
        assert.equal(await optionsTrigger.evaluate((el) => el === document.activeElement), true);
      });
    }
  }
});

test("List options Escape exit transition does not collide with non-exact List options button query", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  t.after(() => context.close());
  const page = await context.newPage();
  const { server, errors } = await openBoard(page, "light");
  t.after(() => server.close());

  await page.locator('#listView[data-slot="toggle"]').click();
  await page.locator(".deal-list .deal-row").first().waitFor();

  const listOptionsButton = page.getByRole("button", { name: "List options" });
  const popover = page.locator('#dealListOptions[data-slot="popover-content"]');

  await listOptionsButton.click();
  await popover.waitFor();
  await page.waitForFunction(() => {
    const el = document.getElementById("dealListOptions");
    return el !== null && !el.hasAttribute("data-starting-style") && getComputedStyle(el).opacity === "1";
  });

  await page.keyboard.press("Escape");
  assert.equal(await listOptionsButton.count(), 1, "only the trigger matches non-exact 'List options' during exit");
  await listOptionsButton.click();
  await popover.waitFor();
  assert.equal(await popover.isVisible(), true);
  assert.deepEqual(errors, []);
});

test("View ToggleGroup omits timeline and keeps arrow navigation unblocked when timeline is disabled", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  t.after(() => context.close());
  const page = await context.newPage();
  const { server, errors } = await openBoard(page, "light", { timelineEnabled: false });
  t.after(() => server.close());

  assert.equal(await page.locator("#timelineView").count(), 0, "omits #timelineView when timeline is disabled");

  const listToggle = page.locator('#listView[data-slot="toggle"]');
  const closedToggle = page.locator('#closedView[data-slot="toggle"]');
  const lostToggle = page.locator('#lostView[data-slot="toggle"]');

  await listToggle.focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await closedToggle.evaluate((el) => el === document.activeElement), true);
  assert.equal(await closedToggle.getAttribute("tabindex"), "0");

  await page.keyboard.press("ArrowRight");
  assert.equal(await lostToggle.evaluate((el) => el === document.activeElement), true);
  assert.deepEqual(errors, []);
});
