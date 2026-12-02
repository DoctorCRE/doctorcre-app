import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { build } from "esbuild";
import type { Page } from "playwright";
import type { RecordKind, RecordVisitSnapshot, VisitChange, VisitSurface } from "../src/ui/since-last-visit.tsx";
import { chromium } from "./browser-harness.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const origin = "http://127.0.0.1:8967";

const IDS: Record<RecordKind, string> = {
  deal: "00000000-0000-4000-8000-000000000101",
  lead: "00000000-0000-4000-8000-000000000102",
  client: "00000000-0000-4000-8000-000000000103",
  vendor: "00000000-0000-4000-8000-000000000104",
};

const bundlePromise = build({
  stdin: {
    contents: `
      import { mountSinceLastVisit } from "./src/ui/since-last-visit.tsx";
      window.__mountSinceLastVisit = mountSinceLastVisit;
    `,
    resolveDir: root,
    loader: "ts",
  },
  bundle: true,
  write: false,
  format: "iife",
});

const tokensCssPromise = readFile(new URL("../css/tokens.css", import.meta.url), "utf8");
const componentCssPromise = readFile(new URL("../css/since-last-visit.css", import.meta.url), "utf8");
const axeJsPromise = readFile(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8");

function makeChange(overrides: Partial<VisitChange> = {}): VisitChange {
  return {
    change_id: "change:701",
    numeric_change_id: "701",
    source_kind: "change",
    table_name: "deal",
    action: "update",
    field: "closed_value",
    fields: ["closed_value"],
    summary: "set the deal value to $45,000",
    prior_known: true,
    prior_value: 0,
    new_known: true,
    new_value: 45000,
    changed_at: "2026-11-28T19:15:00.000Z",
    who: "Joe",
    job: null,
    source: null,
    open_url: `/deals?deal=${IDS.deal}`,
    ...overrides,
  };
}

const receiptFor = (kind: RecordKind) =>
  ({
    deal: "A",
    lead: "B",
    client: "C",
    vendor: "D",
  })[kind].repeat(42) + "Q";

function makeSnapshot(kind: RecordKind, overrides: Partial<RecordVisitSnapshot> = {}): RecordVisitSnapshot {
  const id = IDS[kind];
  return {
    record_kind: kind,
    record_id: id,
    baseline: false,
    last_seen_change_id: "700",
    last_seen_at: "2026-11-27T18:00:00.000Z",
    baseline_established_at: "2026-11-20T15:00:00.000Z",
    snapshot_change_id: "701",
    snapshot_receipt: receiptFor(kind),
    unseen_count: 1,
    has_more: false,
    changed_fields: ["closed_value"],
    changes: [makeChange({ open_url: `/${kind}s?record=${id}` })],
    ...overrides,
  };
}

function ackPayload(kind: RecordKind, id: string, changeId: string, baseline = false) {
  return {
    ok: true,
    record_kind: kind,
    record_id: id,
    baseline_established: baseline,
    last_seen_change_id: changeId,
    last_seen_at: "2026-11-29T12:00:00.000Z",
    baseline_established_at: "2026-11-20T15:00:00.000Z",
    acknowledged_count: baseline ? 0 : 1,
  };
}

async function openHarness(
  t: TestContext,
  options: { width?: number; theme?: "light" | "dark"; besideContainer?: boolean } = {},
) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: options.width ?? 1440, height: 900 } });
  t.after(() => context.close());
  const page = await context.newPage();
  const [bundle, tokensCss, componentCss] = await Promise.all([bundlePromise, tokensCssPromise, componentCssPromise]);
  assert.ok(bundle.outputFiles[0]);
  const scriptText = bundle.outputFiles[0].text;
  const theme = options.theme ?? "dark";
  const hostStyle = options.besideContainer
    ? "inline-size: min(360px, 100%); margin: 0;"
    : "max-inline-size: 960px; margin: 0 auto;";

  await page.route(`${origin}/**`, async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/harness.js") {
      await route.fulfill({ contentType: "application/javascript", body: scriptText });
      return;
    }
    if (pathname === "/axe.js") {
      await route.fulfill({ contentType: "application/javascript", body: await axeJsPromise });
      return;
    }
    if (pathname.startsWith("/api/engine/")) {
      await route.fallback();
      return;
    }
    await route.fulfill({
      contentType: "text/html",
      body: `<!doctype html>
        <html lang="en" data-theme="${theme}">
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width,initial-scale=1">
          <title>Since last visit fixture</title>
          <style>
            ${tokensCss}
            ${componentCss}
            body {
              margin: 0;
              padding: var(--space-3);
              background: var(--ground);
              color: var(--fg);
              font-family: var(--font-text);
              font-size: var(--font-size-2);
              line-height: var(--line-height-body);
              box-sizing: border-box;
            }
            main { ${hostStyle} }
            h1 { margin: 0 0 var(--space-3); font-size: var(--font-size-3); }
          </style>
        </head>
        <body>
          <main>
            <h1>Demo Record</h1>
            <div id="mount"></div>
          </main>
          <script src="/harness.js"></script>
        </body>
        </html>`,
    });
  });

  await page.goto(`${origin}/fixture`);
  return page;
}

async function mountInPage(
  page: Page,
  opts: {
    recordKind: RecordKind;
    recordId: string;
    mode?: VisitSurface;
    visible?: boolean;
    limit?: number;
  },
) {
  await page.evaluate((mountOpts) => {
    const mount = document.getElementById("mount");
    if (!mount) throw new Error("Missing #mount");
    const fn: unknown = Reflect.get(window, "__mountSinceLastVisit");
    if (typeof fn !== "function") throw new Error("Missing __mountSinceLastVisit");
    const highlights: string[][] = [];
    const acks: unknown[] = [];
    const handle: unknown = Reflect.apply(fn, undefined, [
      mount,
      {
        ...mountOpts,
        onHighlightFields: (fields: readonly string[]) => highlights.push([...fields]),
        onAcknowledge: (result: unknown) => acks.push(result),
      },
    ]);
    Reflect.set(window, "__visitHandle", handle);
    Reflect.set(window, "__visitHighlights", highlights);
    Reflect.set(window, "__visitAcks", acks);
  }, opts);
}

test("all 4 record kinds render summary, details, and exact ack in both overview and beside modes", async (t) => {
  const page = await openHarness(t);
  const requests: { method: string; path: string; body: unknown }[] = [];

  await page.route(`${origin}/api/engine/records/**`, async (route) => {
    const url = new URL(route.request().url());
    const match = url.pathname.match(/^\/api\/engine\/records\/(deal|lead|client|vendor)\/([^/]+)\/visits$/);
    assert.ok(match);
    const rawKind = match[1];
    assert.ok(rawKind === "deal" || rawKind === "lead" || rawKind === "client" || rawKind === "vendor");
    const kind: RecordKind = rawKind;
    const id = match[2] ?? "";
    const method = route.request().method();
    const rawBody = route.request().postData();
    requests.push({ method, path: url.pathname, body: rawBody ? JSON.parse(rawBody) : null });
    if (method === "GET") {
      await route.fulfill({ json: makeSnapshot(kind) });
      return;
    }
    await route.fulfill({ json: ackPayload(kind, id, "701") });
  });

  for (const kind of ["deal", "lead", "client", "vendor"] as const) {
    for (const mode of ["overview", "beside"] as const) {
      await page.evaluate(() => {
        const handle: unknown = Reflect.get(window, "__visitHandle");
        if (handle && typeof handle === "object" && "dispose" in handle && typeof handle.dispose === "function") {
          handle.dispose();
        }
      });
      await mountInPage(page, { recordKind: kind, recordId: IDS[kind], mode });
      const region = page.locator("section.since-last-visit");
      await expect(region).toBeVisible();
      await expect(region).toHaveAttribute("data-surface", mode);
      await expect(region).toHaveAttribute("data-record-kind", kind);
      await expect(region.getByRole("heading", { name: "Since your last visit" })).toBeVisible();
      await expect(region.getByText("1 change")).toBeVisible();
      await expect(region.locator('[data-changed-field="closed_value"]')).toHaveText("Deal value");

      const toggle = region.getByRole("button", { name: "Show changes" });
      await toggle.click();
      await expect(region.getByText("set the deal value to $45,000")).toBeVisible();
      await expect(region.locator("[data-visit-prior]")).toHaveText("$0");
      await expect(region.locator("[data-visit-new]")).toHaveText("$45,000");
    }
  }

  const posts = requests.filter((r) => r.method === "POST");
  assert.equal(posts.length, 8);
  for (const kind of ["deal", "lead", "client", "vendor"] as const) {
    assert.ok(
      posts.some(
        (post) =>
          post.path === `/api/engine/records/${kind}/${IDS[kind]}/visits` &&
          typeof post.body === "object" &&
          post.body !== null &&
          Reflect.get(post.body, "snapshot_receipt") === receiptFor(kind) &&
          Reflect.get(post.body, "snapshot_change_id") === "701",
      ),
    );
  }
});

test("first-visible baseline sends POST ack and renders no fake unseen wall", async (t) => {
  const page = await openHarness(t);
  const posts: unknown[] = [];

  await page.route(`${origin}/api/engine/records/**`, async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        json: makeSnapshot("deal", {
          baseline: true,
          last_seen_change_id: "0",
          last_seen_at: null,
          baseline_established_at: null,
          snapshot_change_id: "55",
          snapshot_receipt: "receipt-baseline-55",
          unseen_count: 0,
          has_more: false,
          changed_fields: [],
          changes: [],
        }),
      });
      return;
    }
    posts.push(JSON.parse(route.request().postData() ?? "{}"));
    await route.fulfill({ json: ackPayload("deal", IDS.deal, "55", true) });
  });

  await mountInPage(page, { recordKind: "deal", recordId: IDS.deal, mode: "overview" });
  await expect.poll(() => posts.length).toBe(1);
  const firstPost = posts[0];
  assert.ok(typeof firstPost === "object" && firstPost !== null);
  assert.equal(Reflect.get(firstPost, "snapshot_receipt"), "receipt-baseline-55");
  assert.equal(Reflect.get(firstPost, "snapshot_change_id"), "55");
  await expect(page.locator("section.since-last-visit")).toHaveCount(0);
});

test("hidden panel does not fetch or acknowledge until visible becomes true", async (t) => {
  const page = await openHarness(t);
  const methods: string[] = [];

  await page.route(`${origin}/api/engine/records/**`, async (route) => {
    methods.push(route.request().method());
    if (route.request().method() === "GET") {
      await route.fulfill({ json: makeSnapshot("lead") });
      return;
    }
    await route.fulfill({ json: ackPayload("lead", IDS.lead, "701") });
  });

  await mountInPage(page, { recordKind: "lead", recordId: IDS.lead, mode: "beside", visible: false });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
  assert.deepEqual(methods, []);
  await expect(page.locator("section.since-last-visit")).toHaveCount(0);

  await page.evaluate(() => {
    const handle: unknown = Reflect.get(window, "__visitHandle");
    if (handle && typeof handle === "object" && "setVisible" in handle && typeof handle.setVisible === "function") {
      handle.setVisible(true);
    }
  });

  await expect(page.locator("section.since-last-visit")).toBeVisible();
  await expect.poll(() => methods).toEqual(["GET", "POST"]);
});

test("closed dialog container does not fetch or acknowledge until opened", async (t) => {
  const page = await openHarness(t);
  const methods: string[] = [];

  await page.route(`${origin}/api/engine/records/**`, async (route) => {
    methods.push(route.request().method());
    if (route.request().method() === "GET") {
      await route.fulfill({ json: makeSnapshot("deal") });
      return;
    }
    await route.fulfill({ json: ackPayload("deal", IDS.deal, "701") });
  });

  await page.evaluate((dealId) => {
    const dialog = document.createElement("dialog");
    dialog.id = "closed-panel";
    const slot = document.createElement("div");
    dialog.append(slot);
    document.body.append(dialog);
    const fn: unknown = Reflect.get(window, "__mountSinceLastVisit");
    if (typeof fn !== "function") throw new Error("Missing __mountSinceLastVisit");
    const handle: unknown = Reflect.apply(fn, undefined, [
      slot,
      { recordKind: "deal", recordId: dealId, mode: "beside", visible: true },
    ]);
    Reflect.set(window, "__dialogHandle", handle);
  }, IDS.deal);

  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
  assert.deepEqual(methods, []);

  await page.evaluate(() => {
    const dialog = document.getElementById("closed-panel");
    if (!(dialog instanceof HTMLDialogElement)) throw new Error("Missing #closed-panel");
    dialog.show();
    const handle: unknown = Reflect.get(window, "__dialogHandle");
    if (handle && typeof handle === "object" && "setVisible" in handle && typeof handle.setVisible === "function") {
      handle.setVisible(true);
    }
  });

  await expect(page.locator("#closed-panel section.since-last-visit")).toBeVisible();
  await expect.poll(() => methods).toEqual(["GET", "POST"]);
});

test("displays 0 vs unknown vs cleared null, actors/sources, and blocks unsafe open_url", async (t) => {
  const page = await openHarness(t);
  await page.route(`${origin}/api/engine/records/**`, async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        json: makeSnapshot("deal", {
          unseen_count: 3,
          changed_fields: ["closed_value", "phase", "needs_attention"],
          changes: [
            makeChange({
              change_id: "change:801",
              numeric_change_id: "801",
              field: "closed_value",
              fields: ["closed_value"],
              summary: "set the deal value to $0",
              prior_known: false,
              prior_value: null,
              new_known: true,
              new_value: 0,
              who: "Joe",
              source: { kind: "call", id: "call-1" },
              open_url: `/deals?deal=${IDS.deal}&email=em-1`,
            }),
            makeChange({
              change_id: "change:802",
              numeric_change_id: "802",
              field: "closed_value",
              fields: ["closed_value"],
              summary: "cleared the deal value",
              prior_known: true,
              prior_value: 0,
              new_known: true,
              new_value: null,
              who: "Dell",
              open_url: "//evil.example/nope",
            }),
            makeChange({
              change_id: "imported:00000000-0000-4000-8000-000000000999",
              numeric_change_id: null,
              source_kind: "imported",
              action: "imported",
              field: "phase",
              fields: ["phase"],
              summary: "changed the stage",
              prior_known: false,
              prior_value: null,
              new_known: false,
              new_value: null,
              who: null,
              job: "call_capture",
              open_url: null,
            }),
          ],
        }),
      });
      return;
    }
    await route.fulfill({ json: ackPayload("deal", IDS.deal, "802") });
  });

  await mountInPage(page, { recordKind: "deal", recordId: IDS.deal, mode: "overview" });
  const region = page.locator("section.since-last-visit");
  await expect(region.getByText("3 changes")).toBeVisible();
  await region.getByRole("button", { name: "Show changes" }).click();

  const items = region.locator("li.slv-item");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0).locator("[data-visit-prior]")).toHaveText("Unknown");
  await expect(items.nth(0).locator("[data-visit-new]")).toHaveText("$0");
  await expect(items.nth(0)).toContainText("Joe");
  await expect(items.nth(0)).toContainText("Call");
  await expect(items.nth(0).getByRole("link", { name: "Open" })).toHaveAttribute(
    "href",
    `/deals?deal=${IDS.deal}&email=em-1`,
  );

  await expect(items.nth(1).locator("[data-visit-prior]")).toHaveText("$0");
  await expect(items.nth(1).locator("[data-visit-new]")).toHaveText("None");
  await expect(items.nth(1)).toContainText("Dell");
  await expect(items.nth(1).getByRole("link")).toHaveCount(0);

  await expect(items.nth(2).locator("[data-visit-unknown]")).toHaveText("Earlier and new values unknown");
  await expect(items.nth(2)).toContainText("Call capture");
});

test("record switch cancels stale fetch and never acknowledges record A against record B", async (t) => {
  const page = await openHarness(t);
  let releaseDeal!: () => void;
  const dealGate = new Promise<void>((resolve) => {
    releaseDeal = resolve;
  });
  const posts: string[] = [];

  await page.route(`${origin}/api/engine/records/**`, async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (route.request().method() === "POST") {
      posts.push(pathname);
      await route.fulfill({ json: ackPayload("client", IDS.client, "901") });
      return;
    }
    if (pathname.includes(IDS.deal)) {
      await dealGate;
      await route.fulfill({ json: makeSnapshot("deal") });
      return;
    }
    await route.fulfill({
      json: makeSnapshot("client", {
        snapshot_change_id: "901",
        snapshot_receipt: "receipt-client-901",
        changed_fields: ["status"],
        changes: [
          makeChange({
            change_id: "change:901",
            numeric_change_id: "901",
            field: "status",
            fields: ["status"],
            summary: "changed client status to active",
          }),
        ],
      }),
    });
  });

  await mountInPage(page, { recordKind: "deal", recordId: IDS.deal, mode: "beside" });
  await page.evaluate((clientId) => {
    const handle: unknown = Reflect.get(window, "__visitHandle");
    if (handle && typeof handle === "object" && "update" in handle && typeof handle.update === "function") {
      handle.update({ recordKind: "client", recordId: clientId });
    }
  }, IDS.client);

  await expect(page.locator('[data-changed-field="status"]')).toBeVisible();
  releaseDeal();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));

  await expect(page.locator("section.since-last-visit")).toHaveAttribute("data-record-kind", "client");
  await expect(page.locator('[data-changed-field="closed_value"]')).toHaveCount(0);
  assert.deepEqual(posts, [`/api/engine/records/client/${IDS.client}/visits`]);
});

test("has_more indicator renders and opens the next page", async (t) => {
  const page = await openHarness(t);
  let reads = 0;
  const firstReceipt = "A".repeat(43);
  const nextReceipt = "B".repeat(42) + "Q";
  const acknowledgments: unknown[] = [];

  await page.route(`${origin}/api/engine/records/**`, async (route) => {
    if (route.request().method() === "GET") {
      reads += 1;
      if (reads === 1) {
        await route.fulfill({
          json: makeSnapshot("deal", {
            unseen_count: 5,
            has_more: true,
            snapshot_change_id: "702",
            snapshot_receipt: firstReceipt,
            changes: [
              makeChange({ change_id: "change:702", numeric_change_id: "702", summary: "first page edit" }),
              makeChange({ change_id: "change:701", numeric_change_id: "701", summary: "second edit" }),
            ],
          }),
        });
        return;
      }
      await route.fulfill({
        json: makeSnapshot("deal", {
          unseen_count: 1,
          has_more: false,
          snapshot_change_id: "700",
          snapshot_receipt: nextReceipt,
          changes: [makeChange({ change_id: "change:700", numeric_change_id: "700", summary: "next page edit" })],
        }),
      });
      return;
    }
    acknowledgments.push(route.request().postDataJSON().snapshot_receipt);
    await route.fulfill({ json: ackPayload("deal", IDS.deal, reads === 1 ? "702" : "700") });
  });

  await mountInPage(page, { recordKind: "deal", recordId: IDS.deal, mode: "overview", limit: 2 });
  const region = page.locator("section.since-last-visit");
  await expect(region.getByText("Showing first 2 of 5 changes.")).toBeVisible();
  await expect.poll(() => acknowledgments).toEqual([firstReceipt]);
  assert.equal(reads, 1);
  await page.evaluate(() => {
    let visibility = "hidden";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
    document.dispatchEvent(new Event("visibilitychange"));
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(region.getByText("Showing first 2 of 5 changes.")).toBeVisible();
  assert.equal(reads, 1);
  assert.deepEqual(acknowledgments, [firstReceipt]);
  await region.getByRole("button", { name: "Open next page" }).click();
  await expect(region.getByText("next page edit")).toBeVisible();
  await expect(region.getByRole("button", { name: "Open next page" })).toHaveCount(0);
  await expect.poll(() => acknowledgments).toEqual([firstReceipt, nextReceipt]);
});

test("error retry, 403/404 unavailable, and session invalidation clear private state", async (t) => {
  const page = await openHarness(t);
  let phase: "fail" | "ok" | "denied" = "fail";

  await page.route(`${origin}/api/engine/records/**`, async (route) => {
    if (phase === "fail") {
      await route.fulfill({ status: 500, body: "Server error" });
      return;
    }
    if (phase === "denied") {
      await route.fulfill({ status: 403, body: "Forbidden" });
      return;
    }
    if (route.request().method() === "GET") {
      await route.fulfill({ json: makeSnapshot("vendor") });
      return;
    }
    await route.fulfill({ json: ackPayload("vendor", IDS.vendor, "701") });
  });

  await mountInPage(page, { recordKind: "vendor", recordId: IDS.vendor, mode: "overview" });
  const region = page.locator("section.since-last-visit");
  await expect(region.getByText("Could not load recent changes.")).toBeVisible();

  phase = "ok";
  await region.getByRole("button", { name: "Try again" }).click();
  await expect(region.getByText("1 change")).toBeVisible();

  await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
  await expect(page.locator("section.since-last-visit")).toHaveCount(0);

  phase = "denied";
  await page.evaluate(() => {
    const handle: unknown = Reflect.get(window, "__visitHandle");
    if (handle && typeof handle === "object" && "refresh" in handle && typeof handle.refresh === "function") {
      handle.refresh();
    }
  });
  await expect(region.getByText("Visit history is unavailable for this record.")).toBeVisible();
  await expect(region.getByRole("button", { name: "Try again" })).toHaveCount(0);
});

for (const width of [390, 1440]) {
  for (const theme of ["light", "dark"] as const) {
    for (const mode of ["overview", "beside"] as const) {
      test(`fits ${width}px ${theme} ${mode} with keyboard access and zero axe violations`, async (t) => {
        const page = await openHarness(t, { width, theme, besideContainer: mode === "beside" });
        await page.route(`${origin}/api/engine/records/**`, async (route) => {
          if (route.request().method() === "GET") {
            await route.fulfill({
              json: makeSnapshot("deal", {
                unseen_count: 4,
                has_more: true,
                changed_fields: ["closed_value", "phase", "next_step", "needs_attention"],
                changes: [
                  makeChange({
                    change_id: "change:910",
                    numeric_change_id: "910",
                    field: "closed_value",
                    fields: ["closed_value"],
                    summary: "set the deal value to $45,000",
                    prior_known: true,
                    prior_value: 0,
                    new_known: true,
                    new_value: 45000,
                    who: "Joe",
                    source: { kind: "call", id: "call-9" },
                  }),
                  makeChange({
                    change_id: "change:909",
                    numeric_change_id: "909",
                    field: "phase",
                    fields: ["phase"],
                    summary: "moved the deal to Legal",
                    prior_known: false,
                    prior_value: null,
                    new_known: true,
                    new_value: "legal",
                    who: "Dell",
                  }),
                ],
              }),
            });
            return;
          }
          await route.fulfill({ json: ackPayload("deal", IDS.deal, "910") });
        });

        await mountInPage(page, { recordKind: "deal", recordId: IDS.deal, mode });
        const toggle = page.getByRole("button", { name: "Show changes" });
        await expect(toggle).toBeVisible();
        await toggle.focus();
        await page.keyboard.press("Enter");
        await expect(page.getByRole("button", { name: "Hide changes" })).toBeVisible();
        await expect(page.locator("li.slv-item")).toHaveCount(2);

        const overflow = await page.evaluate(() => ({
          doc: document.documentElement.scrollWidth > window.innerWidth,
          mount:
            (document.getElementById("mount")?.scrollWidth ?? 0) >
            (document.getElementById("mount")?.clientWidth ?? 0) + 1,
        }));
        assert.deepEqual(overflow, { doc: false, mount: false });

        await page.addScriptTag({ url: `${origin}/axe.js` });
        const violations = await page.evaluate(async () => {
          const axe: unknown = Reflect.get(window, "axe");
          if (typeof axe !== "object" || axe === null || !("run" in axe) || typeof axe.run !== "function") {
            throw new Error("axe did not load");
          }
          const result: { violations: unknown[] } = await axe.run(document.querySelector("main"));
          return result.violations;
        });
        assert.deepEqual(violations, []);
      });
    }
  }
}

test("Q08: hidden background browser tab sends zero GET or POST /visits until visibilityState becomes visible", async (t) => {
  const page = await openHarness(t);
  const requests: string[] = [];
  await page.route(`${origin}/api/engine/records/**`, async (route) => {
    requests.push(route.request().method());
    if (route.request().method() === "GET") {
      await route.fulfill({ json: makeSnapshot("deal") });
      return;
    }
    await route.fulfill({ json: ackPayload("deal", IDS.deal, "701") });
  });

  await page.evaluate(() => {
    let state: DocumentVisibilityState = "hidden";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => state,
    });
    Reflect.set(window, "__setVisibilityState", (next: DocumentVisibilityState) => {
      state = next;
      document.dispatchEvent(new Event("visibilitychange"));
    });
  });

  await mountInPage(page, { recordKind: "deal", recordId: IDS.deal, mode: "overview", visible: true });

  await page.waitForTimeout(150);
  assert.deepEqual(requests, [], "Hidden browser tab must send zero GET or POST /visits requests");

  await page.evaluate(() => {
    const setVisibility = Reflect.get(window, "__setVisibilityState");
    if (typeof setVisibility !== "function") throw new Error("Missing visibility helper");
    setVisibility("visible");
  });

  await expect(page.getByText("Since your last visit")).toBeVisible();
  await expect.poll(() => requests).toEqual(["GET", "POST"]);
});
