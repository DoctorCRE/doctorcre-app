import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { build } from "esbuild";
import type { Page } from "playwright";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium, componentDocument } from "./browser-harness.mjs";

const DEAL_ID = "00000000-0000-4000-8000-00000000d169";
const JOE_ID = "00000000-0000-4000-8000-0000000000a1";
const DELL_ID = "00000000-0000-4000-8000-0000000000a2";
const MARKET_A = "00000000-0000-4000-8000-0000000000b1";
const MARKET_B = "00000000-0000-4000-8000-0000000000b2";
const LEASE_A = "00000000-0000-4000-8000-0000000000c1";
const IMPORTED_ID = "00000000-0000-4000-8000-00000000e101";
const RECEIPT_ACTIVE = "00000000-0000-4000-8000-00000000f101";
const RECEIPT_EXPIRED = "00000000-0000-4000-8000-00000000f104";
const CSRF_TOKEN = "synthetic-csrf-1669";

type MockDealState = {
  values: Record<string, string | number | boolean | null>;
  versions: Record<string, number>;
  nextChangeId: number;
  restores: {
    receipt_id: string;
    deal_id: string;
    source_kind: "change" | "imported_change" | "multi";
    source_ref: string;
    change_id: number;
    actor: string;
    who: string;
    restored_at: string;
    undo_expires_at: string;
    expired_on_server?: boolean;
    undone_at: string | null;
    undo_receipt_id: string | null;
    fields: {
      field: string;
      before: string | number | boolean | null;
      after: string | number | boolean | null;
      before_version: number;
      after_version: number;
      source?: { kind: "change" | "imported_change"; id: string; side: "before" | "after" };
    }[];
  }[];
  idempotencyReceipts: Map<string, unknown>;
  failNextRestoreWith503: boolean;
  failNextUndoWith503: boolean;
  restoreRequests: { idempotency_key: string; fields: unknown[]; csrf: string | null }[];
  undoRequests: { receiptId: string; idempotency_key: string; csrf: string | null }[];
};

const bundled = await build({
  entryPoints: ["src/ui/deal-field-history.tsx"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
});
const bundleOutput = bundled.outputFiles[0];
assert.ok(bundleOutput, "esbuild produced browser bundle");
const bundleBytes = Buffer.from(bundleOutput.contents);
const tokensCss = await readFile(new URL("../css/tokens.css", import.meta.url), "utf8");
const historyCss = await readFile(new URL("../css/deal-field-history.css", import.meta.url), "utf8");

function initialState(): MockDealState {
  return {
    values: {
      name: "Demo Harbor Dental Relocation",
      kind: "lease",
      reason: "relocation",
      owner_user_id: JOE_ID,
      market_id: MARKET_A,
      market_city: "Exampleville",
      closed_value: 250000,
      parking_reason: null,
      parking_note: null,
      needs_attention: false,
      renews_lease_id: LEASE_A,
    },
    versions: {
      name: 22,
      kind: 10,
      reason: 10,
      owner_user_id: 18,
      market_id: 12,
      market_city: 0,
      closed_value: 25,
      parking_reason: 0,
      parking_note: 0,
      needs_attention: 15,
      renews_lease_id: 0,
    },
    nextChangeId: 30,
    restores: [
      {
        receipt_id: RECEIPT_ACTIVE,
        deal_id: DEAL_ID,
        source_kind: "change",
        source_ref: "12:after",
        change_id: 21,
        actor: "dell",
        who: "Dell",
        restored_at: "2026-11-30T10:00:00.000Z",
        undo_expires_at: "2026-12-07T10:00:00.000Z",
        undone_at: null,
        undo_receipt_id: null,
        fields: [
          {
            field: "market_id",
            before: MARKET_B,
            after: MARKET_A,
            before_version: 11,
            after_version: 12,
            source: { kind: "change", id: "12", side: "after" },
          },
        ],
      },
      {
        receipt_id: RECEIPT_EXPIRED,
        deal_id: DEAL_ID,
        source_kind: "change",
        source_ref: "10:after",
        change_id: 11,
        actor: "joe",
        who: "Joe",
        restored_at: "2026-11-20T10:00:00.000Z",
        undo_expires_at: "2026-12-02T10:00:00.000Z",
        expired_on_server: true,
        undone_at: null,
        undo_receipt_id: null,
        fields: [
          {
            field: "kind",
            before: "purchase",
            after: "lease",
            before_version: 9,
            after_version: 10,
            source: { kind: "change", id: "10", side: "after" },
          },
        ],
      },
    ],
    idempotencyReceipts: new Map(),
    failNextRestoreWith503: false,
    failNextUndoWith503: false,
    restoreRequests: [],
    undoRequests: [],
  };
}

function buildHistoryPayload(state: MockDealState) {
  const orderedFields = [
    "name",
    "kind",
    "reason",
    "owner_user_id",
    "market_id",
    "market_city",
    "closed_value",
    "parking_reason",
    "parking_note",
    "needs_attention",
    "renews_lease_id",
  ] as const;

  const historyByField: Record<string, unknown[]> = {
    name: [
      {
        source_kind: "change",
        change_id: "22",
        action: "update",
        changed_at: "2026-11-30T15:00:00.000Z",
        who: "Joe",
        job: null,
        source: { kind: "partner_edit" },
        before: { known: true, value: "Demo Harbor Dental Expansion" },
        after: { known: true, value: "Demo Harbor Dental Relocation" },
        restorable: true,
      },
      {
        source_kind: "change",
        change_id: "14",
        action: "update",
        changed_at: "2026-11-20T12:00:00.000Z",
        who: "Dell",
        job: null,
        source: { kind: "partner_edit" },
        before: { known: true, value: "Demo Merged Clinic" },
        after: { known: true, value: "Demo Harbor Dental Expansion" },
        restorable: false,
      },
    ],
    kind: [
      {
        source_kind: "change",
        change_id: "10",
        action: "update",
        changed_at: "2026-11-28T10:00:00.000Z",
        who: "Dell",
        job: null,
        source: { kind: "partner_edit" },
        before: { known: true, value: "purchase" },
        after: { known: true, value: "lease" },
        restorable: true,
      },
    ],
    owner_user_id: [
      {
        source_kind: "change",
        change_id: "18",
        action: "update",
        changed_at: "2026-11-29T16:00:00.000Z",
        who: "Joe",
        job: null,
        source: { kind: "partner_edit" },
        before: { known: true, value: DELL_ID },
        after: { known: true, value: JOE_ID },
        restorable: true,
      },
    ],
    market_id: [
      {
        source_kind: "change",
        change_id: "12",
        action: "update",
        changed_at: "2026-11-27T11:00:00.000Z",
        who: "Dell",
        job: null,
        source: { kind: "partner_edit" },
        before: { known: true, value: MARKET_B },
        after: { known: true, value: MARKET_A },
        restorable: true,
      },
    ],
    closed_value: [
      {
        source_kind: "change",
        change_id: "25",
        action: "update",
        changed_at: "2026-11-30T18:00:00.000Z",
        who: "Joe",
        job: null,
        source: { kind: "partner_edit" },
        before: { known: true, value: 0 },
        after: { known: true, value: 250000 },
        restorable: true,
      },
      {
        source_kind: "imported_change",
        change_id: IMPORTED_ID,
        action: "imported",
        changed_at: "2026-11-15T09:00:00.000Z",
        who: null,
        job: "old_system",
        source: { kind: "imported", cause: "old_value_absent" },
        before: { known: false, value: null },
        after: { known: true, value: null },
        restorable: true,
      },
    ],
    needs_attention: [
      {
        source_kind: "change",
        change_id: "15",
        action: "update",
        changed_at: "2026-11-26T14:00:00.000Z",
        who: "Joe",
        job: null,
        source: { kind: "partner_edit" },
        before: { known: true, value: true },
        after: { known: true, value: false },
        restorable: true,
      },
    ],
  };

  return {
    deal_id: DEAL_ID,
    fields: orderedFields.map((field) => ({
      field,
      current_value: state.values[field] ?? null,
      current_version: state.versions[field] ?? 0,
      history: historyByField[field] ?? [],
    })),
    recent_restores: state.restores.map((item) => ({
      receipt_id: item.receipt_id,
      deal_id: item.deal_id,
      source_kind: item.source_kind,
      source_ref: item.source_ref,
      change_id: item.change_id,
      actor: item.actor,
      who: item.who,
      restored_at: item.restored_at,
      undo_expires_at: item.undo_expires_at,
      undoable:
        item.undo_receipt_id === null &&
        item.fields.every((entry) => (state.versions[entry.field] ?? 0) === entry.after_version),
      undone_at: item.undone_at,
      undo_receipt_id: item.undo_receipt_id,
      fields: item.fields,
    })),
  };
}

function createEngineHandler(state: MockDealState) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === `/api/engine/deals/${DEAL_ID}/field-history`) {
      return Response.json(buildHistoryPayload(state));
    }
    if (request.method === "POST" && url.pathname === `/api/engine/deals/${DEAL_ID}/field-restore`) {
      const body: {
        idempotency_key: string;
        fields: {
          field: string;
          expected_version: number;
          source: { kind: "change" | "imported_change"; id: string; side: "before" | "after" };
          expected_value?: string | number | boolean | null;
        }[];
      } = await request.json();
      state.restoreRequests.push({
        idempotency_key: body.idempotency_key,
        fields: body.fields,
        csrf: request.headers.get("x-carr-csrf"),
      });
      if (state.failNextRestoreWith503) {
        state.failNextRestoreWith503 = false;
        return Response.json({ error: "database_unavailable" }, { status: 503 });
      }
      const existing = state.idempotencyReceipts.get(`restore:${body.idempotency_key}`);
      if (existing) return Response.json(existing);

      const stale_fields: string[] = [];
      const current_versions: Record<string, number> = {};
      for (const item of body.fields) {
        const current = state.versions[item.field] ?? 0;
        current_versions[item.field] = current;
        if (current !== item.expected_version) stale_fields.push(item.field);
      }
      if (stale_fields.length > 0) {
        return Response.json(
          {
            error: "version_conflict",
            stale_fields,
            current_versions,
            hint: "One or more selected fields changed since you viewed them. Reload and try again.",
          },
          { status: 409 },
        );
      }

      const changeId = state.nextChangeId++;
      const receiptId = `00000000-0000-4000-8000-00000000f${String(changeId).padStart(3, "0")}`;
      const receiptFields = body.fields.map((item) => {
        const before = state.values[item.field] ?? null;
        const after = item.expected_value ?? null;
        const beforeVersion = state.versions[item.field] ?? 0;
        state.values[item.field] = after;
        state.versions[item.field] = changeId;
        return {
          field: item.field,
          before,
          after,
          before_version: beforeVersion,
          after_version: changeId,
          source: item.source,
        };
      });
      const receipt = {
        receipt_id: receiptId,
        deal_id: DEAL_ID,
        kind: "restore",
        source: "restore",
        historical_source: { kind: "multi" as const, ref: "per_field" },
        change_id: changeId,
        actor: "joe",
        who: "Joe",
        restored_at: "2026-12-01T12:00:00.000Z",
        undo_expires_at: "2026-12-08T12:00:00.000Z",
        fields: receiptFields,
      };
      state.restores.unshift({
        receipt_id: receiptId,
        deal_id: DEAL_ID,
        source_kind: "multi",
        source_ref: "per_field",
        change_id: changeId,
        actor: "joe",
        who: "Joe",
        restored_at: receipt.restored_at,
        undo_expires_at: receipt.undo_expires_at,
        undone_at: null,
        undo_receipt_id: null,
        fields: receiptFields,
      });
      state.idempotencyReceipts.set(`restore:${body.idempotency_key}`, receipt);
      return Response.json(receipt);
    }

    const undoMatch = /^\/api\/engine\/deals\/([^/]+)\/field-restore\/([^/]+)\/undo$/.exec(url.pathname);
    if (request.method === "POST" && undoMatch?.[1] === DEAL_ID && undoMatch[2]) {
      const receiptId = undoMatch[2];
      const body: { idempotency_key: string } = await request.json();
      state.undoRequests.push({
        receiptId,
        idempotency_key: body.idempotency_key,
        csrf: request.headers.get("x-carr-csrf"),
      });
      if (state.failNextUndoWith503) {
        state.failNextUndoWith503 = false;
        return Response.json({ error: "database_unavailable" }, { status: 503 });
      }
      const existing = state.idempotencyReceipts.get(`undo:${body.idempotency_key}`);
      if (existing) return Response.json(existing);

      const stored = state.restores.find((item) => item.receipt_id === receiptId);
      if (!stored) return Response.json({ error: "not_found" }, { status: 404 });
      if (stored.undo_receipt_id && stored.undone_at) {
        return Response.json({
          receipt_id: stored.undo_receipt_id,
          deal_id: DEAL_ID,
          kind: "undo",
          source: "restore_undo",
          undoes_restore_id: receiptId,
          change_id: state.nextChangeId - 1,
          actor: "joe",
          who: "Joe",
          undone_at: stored.undone_at,
          already_undone: true,
          fields: stored.fields.map((entry) => ({
            field: entry.field,
            before: entry.after,
            after: entry.before,
            before_version: entry.after_version,
            after_version: state.versions[entry.field] ?? entry.after_version,
          })),
        });
      }
      if (stored.expired_on_server) {
        return Response.json(
          {
            error: "version_conflict",
            expired: true,
            undo_expires_at: stored.undo_expires_at,
            hint: "Undo is only available for 7 days after a restore.",
          },
          { status: 409 },
        );
      }
      const changed_fields: string[] = [];
      const current_versions: Record<string, number> = {};
      for (const entry of stored.fields) {
        const current = state.versions[entry.field] ?? 0;
        current_versions[entry.field] = current;
        if (current !== entry.after_version) changed_fields.push(entry.field);
      }
      if (changed_fields.length > 0) {
        return Response.json(
          {
            error: "version_conflict",
            changed_fields,
            current_versions,
            hint: "One or more restored fields were edited after the restore, so Undo cannot overwrite them.",
          },
          { status: 409 },
        );
      }

      const undoChangeId = state.nextChangeId++;
      const undoReceiptId = `00000000-0000-4000-8000-00000000e${String(undoChangeId).padStart(3, "0")}`;
      const undoFields = stored.fields.map((entry) => {
        state.values[entry.field] = entry.before;
        state.versions[entry.field] = undoChangeId;
        return {
          field: entry.field,
          before: entry.after,
          after: entry.before,
          before_version: entry.after_version,
          after_version: undoChangeId,
        };
      });
      stored.undone_at = "2026-12-01T12:15:00.000Z";
      stored.undo_receipt_id = undoReceiptId;
      const undoReceipt = {
        receipt_id: undoReceiptId,
        deal_id: DEAL_ID,
        kind: "undo",
        source: "restore_undo",
        undoes_restore_id: receiptId,
        change_id: undoChangeId,
        actor: "joe",
        who: "Joe",
        undone_at: stored.undone_at,
        fields: undoFields,
      };
      state.idempotencyReceipts.set(`undo:${body.idempotency_key}`, undoReceipt);
      return Response.json(undoReceipt);
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  };
}

async function openHistoryPage(
  t: TestContext,
  state: MockDealState,
  options: { width?: number; height?: number; theme?: "dark" | "light" } = {},
): Promise<Page> {
  const { width = 1440, height = 900, theme = "dark" } = options;
  const server = await startWorkerFixture({
    assets: new Map([
      ["/css/tokens.css", { body: tokensCss, contentType: "text/css; charset=utf-8" }],
      ["/css/deal-field-history.css", { body: historyCss, contentType: "text/css; charset=utf-8" }],
      ["/js/ui-deal-field-history.generated.js", { body: bundleBytes, contentType: "text/javascript; charset=utf-8" }],
    ]),
    env: {
      CARR: { fetch: async () => Response.json({ actor: { slug: "joe" }, csrf_token: CSRF_TOKEN }) },
      ENGINE_ROUTING: { get: async () => "on" },
      ENGINE: { fetch: createEngineHandler(state) },
    },
  });
  t.after(() => server.close());

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height }, colorScheme: theme });
  await page.clock.setFixedTime(new Date("2026-12-01T12:00:00Z"));
  await componentDocument(page, server.origin, {
    html: `<!doctype html><html lang="en" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Deal field history fixture</title><link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/deal-field-history.css"><style>body{margin:0;padding:16px;background:var(--ground);color:var(--fg);font-family:var(--font-text);}</style><script type="module">import { mountDealFieldHistory } from "/js/ui-deal-field-history.generated.js"; window.__mountDealFieldHistory = mountDealFieldHistory;</script></head><body><main></main></body></html>`,
    dispose: (currentPage) =>
      currentPage.evaluate(() => {
        const holder = Reflect.get(window, "__dealFieldHistoryPanel");
        if (holder && typeof holder === "object" && "dispose" in holder && typeof holder.dispose === "function") {
          holder.dispose();
        }
      }),
  });
  await page.waitForFunction(() => typeof Reflect.get(window, "__mountDealFieldHistory") === "function");
  await page.evaluate(
    ({ dealId, csrf, labels }) => {
      const mount = Reflect.get(window, "__mountDealFieldHistory");
      if (typeof mount !== "function") throw new Error("Missing mountDealFieldHistory");
      const target = document.querySelector("main");
      if (!target) throw new Error("Missing main container");
      const panel = mount(target, {
        dealId,
        csrfToken: csrf,
        labels,
      });
      Reflect.set(window, "__dealFieldHistoryPanel", panel);
    },
    {
      dealId: DEAL_ID,
      csrf: CSRF_TOKEN,
      labels: {
        users: { [JOE_ID]: "Joe", [DELL_ID]: "Dell" },
        markets: { [MARKET_A]: "Example North", [MARKET_B]: "Example South" },
        leases: { [LEASE_A]: "Demo Main St Suite 100" },
      },
    },
  );
  await page.locator('[data-field="closed_value"]').waitFor();
  return page;
}

test("browser flow: atomic restore, replay idempotency, 409 conflict, 7-day Undo, same-field block, expired Undo, and session cleanup", async (t) => {
  const state = initialState();
  const page = await openHistoryPage(t, state);
  try {
    // 1. All 11 eligible scalar fields render, distinguishing $0 vs Empty vs Unknown and non-restorable merge.
    assert.equal(await page.locator("[data-field]").count(), 11);
    const closedText = await page.locator('[data-field="closed_value"]').textContent();
    assert.match(closedText ?? "", /\$0/);
    assert.match(closedText ?? "", /Empty/);
    assert.match(closedText ?? "", /Unknown/);
    assert.equal(await page.locator(`[data-select-change="imported_change:${IMPORTED_ID}:before"]`).count(), 0);
    assert.equal(await page.locator('[data-select-change="change:14:before"]').count(), 0);

    // 2. Select Deal name -> Expansion and Closed value -> $0, trigger transient 503, then replay with same idempotency_key.
    state.failNextRestoreWith503 = true;
    await page.locator('[data-select-change="change:22:before"]').click();
    await page.locator('[data-select-change="change:25:before"]').click();
    await page.locator('[data-action="review-restore"]').click();
    await page.locator('[data-action="confirm-restore"]').click();
    await page.getByText(/could not be confirmed|try again/i).waitFor();

    await page.locator('[data-action="confirm-restore"]').click();
    await page.locator('[role="status"]').getByText("Restored 2 fields.", { exact: true }).waitFor();

    assert.equal(state.restoreRequests.length, 2);
    assert.equal(state.restoreRequests[0]?.csrf, CSRF_TOKEN);
    assert.equal(state.restoreRequests[1]?.idempotency_key, state.restoreRequests[0]?.idempotency_key);
    assert.equal(state.values.name, "Demo Harbor Dental Expansion");
    assert.equal(state.values.closed_value, 0);

    // 3. Undo the newly created restore receipt with transient 503 replay idempotency.
    const newReceiptId = state.restores[0]?.receipt_id;
    assert.ok(newReceiptId);
    state.failNextUndoWith503 = true;
    await page.locator(`[data-undo-receipt="${newReceiptId}"]`).click();
    await page.getByText(/could not be confirmed|try again/i).waitFor();
    await page.locator(`[data-undo-receipt="${newReceiptId}"]`).click();
    await page.getByText(/Restore undone/i).waitFor();

    assert.equal(state.undoRequests.length, 2);
    assert.equal(state.undoRequests[0]?.csrf, CSRF_TOKEN);
    assert.equal(state.undoRequests[1]?.idempotency_key, state.undoRequests[0]?.idempotency_key);
    assert.equal(state.values.name, "Demo Harbor Dental Relocation");
    assert.equal(state.values.closed_value, 250000);

    // 4. Stale-version 409 conflict: simulate server edit while partner selects an earlier value.
    await page.locator('[data-select-change="change:22:before"]').click();
    state.values.name = "Demo Changed Elsewhere";
    state.versions.name = 99;
    await page.locator('[data-action="review-restore"]').click();
    await page.locator('[data-action="confirm-restore"]').click();
    await page
      .locator('[role="alert"]')
      .getByText(/Deal name/i)
      .waitFor();
    assert.equal(state.values.name, "Demo Changed Elsewhere");
    await page.locator('[role="alert"] [data-action="reload-history"]').click();
    await page.locator('[data-field="name"]').getByText("Demo Changed Elsewhere").waitFor();

    // 5. Undo blocked on subsequent same-field edit (409 changed_fields).
    state.versions.market_id = 77;
    await page.locator(`[data-undo-receipt="${RECEIPT_ACTIVE}"]`).click();
    await page
      .locator('[role="alert"]')
      .getByText(/Market/i)
      .waitFor();

    // 6. Expired Undo rejected (409 expired: true).
    await page.locator(`[data-undo-receipt="${RECEIPT_EXPIRED}"]`).click();
    await page
      .locator('[role="alert"]')
      .getByText(/7-day|expired|window/i)
      .waitFor();
    assert.equal(await page.locator(`[data-undo-receipt="${RECEIPT_EXPIRED}"]`).count(), 0);

    // 7. Keyboard navigation selects and cancels cleanly without mouse input.
    const attentionBtn = page.locator('[data-select-change="change:15:before"]');
    await attentionBtn.focus();
    await page.keyboard.press("Enter");
    assert.equal(await attentionBtn.getAttribute("aria-pressed"), "true");
    const reviewBtn = page.locator('[data-action="review-restore"]');
    await reviewBtn.focus();
    await page.keyboard.press("Space");
    await page.locator('[data-action="cancel-restore"]').waitFor();
    await page.locator('[data-action="cancel-restore"]').focus();
    await page.keyboard.press("Enter");
    assert.equal(await page.locator('[data-action="confirm-restore"]').count(), 0);

    // 8. Session invalidation clears private values from DOM.
    await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
    await page.getByText(/Session expired/i).waitFor();
    assert.equal(await page.locator("[data-field]").count(), 0);
    assert.doesNotMatch((await page.locator("main").textContent()) ?? "", /Demo Changed Elsewhere/);
  } finally {
    await page.close();
  }
});

for (const viewport of [
  { label: "phone-390", width: 390, height: 844 },
  { label: "desktop-1440", width: 1440, height: 900 },
] as const) {
  for (const theme of ["dark", "light"] as const) {
    test(`responsive and theme fit: ${viewport.label} ${theme}`, async (t) => {
      const state = initialState();
      const page = await openHistoryPage(t, state, { width: viewport.width, height: viewport.height, theme });
      try {
        // Select one field so the confirmation bar is also measured for fit.
        await page.locator('[data-select-change="change:25:before"]').click();
        await page.locator('[data-action="review-restore"]').waitFor();

        const metrics = await page.evaluate(() => {
          const root = document.documentElement;
          const bodyStyle = getComputedStyle(document.body);
          const panel = document.querySelector(".deal-field-history");
          const panelStyle = panel ? getComputedStyle(panel) : null;
          const buttons = [...document.querySelectorAll(".deal-field-history button")];
          const minButtonHeight = buttons.reduce(
            (min, button) => Math.min(min, button.getBoundingClientRect().height),
            Number.POSITIVE_INFINITY,
          );
          const outOfBounds = buttons.filter((button) => {
            const rect = button.getBoundingClientRect();
            return rect.width > 0 && (rect.left < -1 || rect.right > root.clientWidth + 1);
          }).length;
          return {
            overflow: root.scrollWidth - root.clientWidth,
            bodyBg: bodyStyle.backgroundColor,
            bodyFg: bodyStyle.color,
            panelBg: panelStyle?.backgroundColor ?? "",
            minButtonHeight,
            outOfBounds,
            buttonCount: buttons.length,
          };
        });

        assert.ok(metrics.buttonCount > 0, "controls rendered");
        assert.ok(metrics.overflow <= 1, `unexpected horizontal overflow (${metrics.overflow}px)`);
        assert.equal(metrics.outOfBounds, 0, "all controls stay within viewport");
        assert.notEqual(metrics.bodyBg, metrics.bodyFg, "foreground differs from background");
        if (viewport.width <= 390) {
          assert.ok(
            metrics.minButtonHeight >= 43.5,
            `touch targets must be >= 44px on 390px viewport, got ${metrics.minButtonHeight}px`,
          );
        }
      } finally {
        await page.close();
      }
    });
  }
}
