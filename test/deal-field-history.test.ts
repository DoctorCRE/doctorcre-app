import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import type {
  createDealFieldHistoryClient as CreateClient,
  DealFieldHistoryClient,
  DealFieldRestoreReceipt,
  DealFieldUndoReceipt,
  DealScalarFieldHistory,
  formatFieldLabel as FormatFieldLabel,
  formatPartnerName as FormatPartnerName,
  formatScalarValue as FormatScalarValue,
  mountDealFieldHistory as MountDealFieldHistory,
  parseFieldHistory as ParseFieldHistory,
  parseFieldHistoryError as ParseFieldHistoryError,
  parseRestoreReceipt as ParseRestoreReceipt,
  parseUndoReceipt as ParseUndoReceipt,
  RestoreDealFieldsBody,
  ScalarDealField,
  SCALAR_DEAL_FIELDS as ScalarDealFieldsList,
  scalarValuesEqual as ScalarValuesEqual,
} from "../src/ui/deal-field-history.tsx";

const DEAL_ID = "00000000-0000-4000-8000-00000000d169";
const JOE_ID = "00000000-0000-4000-8000-0000000000a1";
const DELL_ID = "00000000-0000-4000-8000-0000000000a2";
const MARKET_A = "00000000-0000-4000-8000-0000000000b1";
const MARKET_B = "00000000-0000-4000-8000-0000000000b2";
const LEASE_A = "00000000-0000-4000-8000-0000000000c1";
const IMPORTED_ID = "00000000-0000-4000-8000-00000000e101";
const RECEIPT_ACTIVE = "00000000-0000-4000-8000-00000000f101";
const RECEIPT_NEW = "00000000-0000-4000-8000-00000000f102";
const RECEIPT_UNDO = "00000000-0000-4000-8000-00000000f103";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type FieldHistoryModule = {
  SCALAR_DEAL_FIELDS: typeof ScalarDealFieldsList;
  createDealFieldHistoryClient: typeof CreateClient;
  formatFieldLabel: typeof FormatFieldLabel;
  formatPartnerName: typeof FormatPartnerName;
  formatScalarValue: typeof FormatScalarValue;
  mountDealFieldHistory: typeof MountDealFieldHistory;
  parseFieldHistory: typeof ParseFieldHistory;
  parseFieldHistoryError: typeof ParseFieldHistoryError;
  parseRestoreReceipt: typeof ParseRestoreReceipt;
  parseUndoReceipt: typeof ParseUndoReceipt;
  scalarValuesEqual: typeof ScalarValuesEqual;
};

async function loadModule(): Promise<FieldHistoryModule> {
  const result = await build({
    entryPoints: ["src/ui/deal-field-history.tsx"],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    packages: "external",
    jsx: "automatic",
  });
  const file = result.outputFiles[0];
  assert.ok(file, "esbuild produced output");
  const mod = { exports: {} };
  new Function("require", "module", "exports", file.text)(createRequire(import.meta.url), mod, mod.exports);
  // The CJS bundle comes directly from the typed src/ui/deal-field-history.tsx module above.
  return mod.exports as FieldHistoryModule;
}

const {
  SCALAR_DEAL_FIELDS,
  createDealFieldHistoryClient,
  formatFieldLabel,
  formatPartnerName,
  formatScalarValue,
  mountDealFieldHistory,
  parseFieldHistory,
  parseFieldHistoryError,
  parseRestoreReceipt,
  parseUndoReceipt,
  scalarValuesEqual,
} = await loadModule();

const LABELS = {
  users: { [JOE_ID]: "Joe", [DELL_ID]: "Dell" },
  markets: { [MARKET_A]: "Example North", [MARKET_B]: "Example South" },
  leases: { [LEASE_A]: "Demo Main St Suite 100" },
};

function makeFixtureHistory(): DealScalarFieldHistory {
  return {
    deal_id: DEAL_ID,
    fields: [
      {
        field: "name",
        current_value: "Demo Harbor Dental Relocation",
        current_version: 22,
        history: [
          {
            source_kind: "change",
            change_id: "22",
            action: "update",
            changed_at: "2026-11-30T15:00:00.000Z",
            who: "joe",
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
            who: "dell",
            job: null,
            source: { kind: "partner_edit" },
            before: { known: true, value: "Demo Merged Clinic" },
            after: { known: true, value: "Demo Harbor Dental Expansion" },
            restorable: false,
          },
        ],
      },
      {
        field: "kind",
        current_value: "lease",
        current_version: 10,
        history: [
          {
            source_kind: "change",
            change_id: "10",
            action: "update",
            changed_at: "2026-11-28T10:00:00.000Z",
            who: "dell",
            job: null,
            source: { kind: "partner_edit" },
            before: { known: true, value: "purchase" },
            after: { known: true, value: "lease" },
            restorable: true,
          },
        ],
      },
      {
        field: "reason",
        current_value: "relocation",
        current_version: 10,
        history: [],
      },
      {
        field: "owner_user_id",
        current_value: JOE_ID,
        current_version: 18,
        history: [
          {
            source_kind: "change",
            change_id: "18",
            action: "update",
            changed_at: "2026-11-29T16:00:00.000Z",
            who: "joe",
            job: null,
            source: { kind: "partner_edit" },
            before: { known: true, value: DELL_ID },
            after: { known: true, value: JOE_ID },
            restorable: true,
          },
        ],
      },
      {
        field: "market_id",
        current_value: MARKET_A,
        current_version: 12,
        history: [
          {
            source_kind: "change",
            change_id: "12",
            action: "update",
            changed_at: "2026-11-27T11:00:00.000Z",
            who: "dell",
            job: null,
            source: { kind: "partner_edit" },
            before: { known: true, value: MARKET_B },
            after: { known: true, value: MARKET_A },
            restorable: true,
          },
        ],
      },
      {
        field: "market_city",
        current_value: "Exampleville",
        current_version: 0,
        history: [],
      },
      {
        field: "closed_value",
        current_value: 250000,
        current_version: 25,
        history: [
          {
            source_kind: "change",
            change_id: "25",
            action: "update",
            changed_at: "2026-11-30T18:00:00.000Z",
            who: "joe",
            job: null,
            source: { kind: "partner_edit" },
            before: { known: true, value: 0 },
            after: { known: true, value: 250000 },
            restorable: true,
          },
          {
            source_kind: "change",
            change_id: "19",
            action: "update",
            changed_at: "2026-11-29T18:00:00.000Z",
            who: "dell",
            job: null,
            source: { kind: "partner_edit" },
            before: { known: true, value: null },
            after: { known: true, value: 0 },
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
      },
      {
        field: "parking_reason",
        current_value: null,
        current_version: 0,
        history: [],
      },
      {
        field: "parking_note",
        current_value: null,
        current_version: 0,
        history: [],
      },
      {
        field: "needs_attention",
        current_value: false,
        current_version: 15,
        history: [
          {
            source_kind: "change",
            change_id: "15",
            action: "update",
            changed_at: "2026-11-26T14:00:00.000Z",
            who: "joe",
            job: null,
            source: { kind: "partner_edit" },
            before: { known: true, value: true },
            after: { known: true, value: false },
            restorable: true,
          },
        ],
      },
      {
        field: "renews_lease_id",
        current_value: LEASE_A,
        current_version: 0,
        history: [],
      },
    ],
    recent_restores: [
      {
        receipt_id: RECEIPT_ACTIVE,
        deal_id: DEAL_ID,
        source_kind: "change",
        source_ref: "18:before",
        change_id: 21,
        actor: "dell",
        who: "Dell",
        restored_at: "2026-11-30T10:00:00.000Z",
        undo_expires_at: "2026-12-07T10:00:00.000Z",
        undoable: true,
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
    ],
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

function setupDom(t: TestContext) {
  const dom = new JSDOM("<main></main>", { url: "http://localhost" });
  Reflect.set(globalThis, "window", dom.window);
  Reflect.set(globalThis, "document", dom.window.document);
  Reflect.set(globalThis, "HTMLElement", dom.window.HTMLElement);
  const container = dom.window.document.querySelector("main");
  assert.ok(container);
  t.after(() => {
    dom.window.close();
  });
  return { dom, container };
}

test("contract parsers validate Engine 2b5992d4 payloads and reject malformed data", () => {
  assert.equal(SCALAR_DEAL_FIELDS.length, 11);
  const parsed = parseFieldHistory(makeFixtureHistory());
  assert.equal(parsed.deal_id, DEAL_ID);
  assert.equal(parsed.fields.length, 11);
  assert.equal(parsed.recent_restores.length, 1);

  assert.throws(() => parseFieldHistory({ deal_id: "not-a-uuid", fields: [], recent_restores: [] }));
  assert.throws(() =>
    parseFieldHistory({
      deal_id: DEAL_ID,
      fields: [{ field: "phase", current_value: "closing", current_version: 1, history: [] }],
      recent_restores: [],
    }),
  );

  const restoreReceipt: DealFieldRestoreReceipt = {
    receipt_id: RECEIPT_NEW,
    deal_id: DEAL_ID,
    kind: "restore",
    source: "restore",
    historical_source: { kind: "multi", ref: "per_field" },
    change_id: 30,
    actor: "joe",
    who: "Joe",
    restored_at: "2026-12-01T12:00:00.000Z",
    undo_expires_at: "2026-12-08T12:00:00.000Z",
    fields: [
      {
        field: "closed_value",
        before: 250000,
        after: 0,
        before_version: 25,
        after_version: 30,
        source: { kind: "change", id: "25", side: "before" },
      },
    ],
  };
  assert.equal(parseRestoreReceipt(restoreReceipt).receipt_id, RECEIPT_NEW);

  const undoReceipt: DealFieldUndoReceipt = {
    receipt_id: RECEIPT_UNDO,
    deal_id: DEAL_ID,
    kind: "undo",
    source: "restore_undo",
    undoes_restore_id: RECEIPT_ACTIVE,
    change_id: 31,
    actor: "joe",
    who: "Joe",
    undone_at: "2026-12-01T12:05:00.000Z",
    already_undone: true,
    fields: [
      {
        field: "market_id",
        before: MARKET_A,
        after: MARKET_B,
        before_version: 12,
        after_version: 31,
      },
    ],
  };
  assert.equal(parseUndoReceipt(undoReceipt).already_undone, true);

  const staleConflict = parseFieldHistoryError(409, {
    error: "version_conflict",
    stale_fields: ["name", "closed_value"],
    current_versions: { name: 23, closed_value: 26 },
  });
  assert.deepEqual(staleConflict.staleFields, ["name", "closed_value"]);
  assert.deepEqual(staleConflict.currentVersions, { name: 23, closed_value: 26 });

  const expiredConflict = parseFieldHistoryError(409, {
    error: "version_conflict",
    expired: true,
    undo_expires_at: "2026-11-24T10:00:00.000Z",
  });
  assert.equal(expiredConflict.expired, true);

  const changedConflict = parseFieldHistoryError(409, {
    error: "version_conflict",
    changed_fields: ["market_id"],
    current_versions: { market_id: 19 },
  });
  assert.deepEqual(changedConflict.changedFields, ["market_id"]);
});

test("value formatters keep 0, known null, and unknown distinct and use glossary/partner names", () => {
  assert.equal(formatFieldLabel("name"), "Deal name");
  assert.equal(formatFieldLabel("closed_value"), "Closed value");
  assert.equal(formatFieldLabel("owner_user_id"), "Deal owner");
  assert.equal(formatFieldLabel("needs_attention"), "Needs attention");
  assert.equal(formatPartnerName("joe"), "Joe");
  assert.equal(formatPartnerName("dell"), "Dell");
  assert.equal(formatPartnerName("Joe Example"), "Joe");
  assert.equal(formatPartnerName("Dell Sample"), "Dell");
  assert.equal(formatPartnerName(null), "System");

  assert.equal(formatScalarValue("closed_value", { known: true, value: 0 }, LABELS), "$0");
  assert.equal(formatScalarValue("closed_value", { known: true, value: null }, LABELS), "Empty");
  assert.equal(formatScalarValue("closed_value", { known: false, value: null }, LABELS), "Unknown");
  assert.equal(formatScalarValue("closed_value", { known: true, value: 250000 }, LABELS), "$250,000");
  assert.equal(formatScalarValue("needs_attention", { known: true, value: false }, LABELS), "No");
  assert.equal(formatScalarValue("needs_attention", { known: true, value: true }, LABELS), "Yes");
  assert.equal(formatScalarValue("owner_user_id", { known: true, value: DELL_ID }, LABELS), "Dell");
  assert.equal(formatScalarValue("market_id", { known: true, value: MARKET_B }, LABELS), "Example South");

  assert.equal(scalarValuesEqual("closed_value", 0, null), false);
  assert.equal(scalarValuesEqual("closed_value", 0, 0), true);
  assert.equal(scalarValuesEqual("owner_user_id", JOE_ID.toUpperCase(), JOE_ID.toLowerCase()), true);
});

test("HTTP client uses exact Engine wire routes, CSRF header, and error parsing", async () => {
  const calls: { url: string; method: string; csrf: string | null; body: unknown }[] = [];
  const client = createDealFieldHistoryClient({
    csrfToken: () => "synthetic-csrf-token",
    fetchImpl: async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      const rawBody = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      calls.push({ url, method: init?.method ?? "GET", csrf: headers.get("x-carr-csrf"), body: rawBody });
      if (url.includes("/field-history")) return Response.json(makeFixtureHistory());
      if (url.endsWith("/field-restore")) {
        return Response.json(
          { error: "version_conflict", stale_fields: ["name"], current_versions: { name: 99 } },
          { status: 409 },
        );
      }
      return Response.json(
        {
          receipt_id: RECEIPT_UNDO,
          deal_id: DEAL_ID,
          kind: "undo",
          source: "restore_undo",
          undoes_restore_id: RECEIPT_ACTIVE,
          change_id: 35,
          actor: "joe",
          who: "Joe",
          undone_at: "2026-12-01T12:10:00.000Z",
          fields: [],
        },
        { status: 200 },
      );
    },
  });

  const controller = new AbortController();
  const fields: ScalarDealField[] = ["name", "closed_value"];
  await client.readFieldHistory(DEAL_ID, { fields, signal: controller.signal });
  assert.equal(calls[0]?.url, `/api/engine/deals/${DEAL_ID}/field-history?field=name&field=closed_value`);
  assert.equal(calls[0]?.method, "GET");

  await assert.rejects(
    () =>
      client.restoreFields(
        DEAL_ID,
        {
          idempotency_key: "00000000-0000-4000-8000-000000000901",
          fields: [
            {
              field: "name",
              expected_version: 22,
              source: { kind: "change", id: "22", side: "before" },
              expected_value: "Demo Harbor Dental Expansion",
            },
          ],
        },
        { signal: controller.signal },
      ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal("status" in error && error.status, 409);
      return true;
    },
  );
  assert.equal(calls[1]?.url, `/api/engine/deals/${DEAL_ID}/field-restore`);
  assert.equal(calls[1]?.method, "POST");
  assert.equal(calls[1]?.csrf, "synthetic-csrf-token");

  await client.undoRestore(
    DEAL_ID,
    RECEIPT_ACTIVE,
    { idempotency_key: "00000000-0000-4000-8000-000000000902" },
    { signal: controller.signal },
  );
  assert.equal(calls[2]?.url, `/api/engine/deals/${DEAL_ID}/field-restore/${RECEIPT_ACTIVE}/undo`);
  assert.equal(calls[2]?.method, "POST");
  assert.equal(calls[2]?.csrf, "synthetic-csrf-token");
});

test("mounted UI distinguishes $0 vs Empty vs Unknown, blocks merge restore, restores atomically, and reuses idempotency key on replay", async (t) => {
  const { container } = setupDom(t);
  let history = makeFixtureHistory();
  const restoreCalls: RestoreDealFieldsBody[] = [];
  let failNextRestore = true;

  const client: DealFieldHistoryClient = {
    readFieldHistory: async () => structuredClone(history),
    restoreFields: async (_dealId, body) => {
      restoreCalls.push(structuredClone(body));
      if (failNextRestore) {
        failNextRestore = false;
        throw new Error("Temporary network timeout");
      }
      const receipt: DealFieldRestoreReceipt = {
        receipt_id: RECEIPT_NEW,
        deal_id: DEAL_ID,
        kind: "restore",
        source: "restore",
        historical_source: { kind: "multi", ref: "per_field" },
        change_id: 30,
        actor: "joe",
        who: "Joe",
        restored_at: "2026-12-01T12:00:00.000Z",
        undo_expires_at: "2026-12-08T12:00:00.000Z",
        fields: [
          {
            field: "name",
            before: "Demo Harbor Dental Relocation",
            after: "Demo Harbor Dental Expansion",
            before_version: 22,
            after_version: 30,
            source: { kind: "change", id: "22", side: "before" },
          },
          {
            field: "closed_value",
            before: 250000,
            after: 0,
            before_version: 25,
            after_version: 30,
            source: { kind: "change", id: "25", side: "before" },
          },
        ],
      };
      history = {
        ...history,
        fields: history.fields.map((f) => {
          if (f.field === "name") return { ...f, current_value: "Demo Harbor Dental Expansion", current_version: 30 };
          if (f.field === "closed_value") return { ...f, current_value: 0, current_version: 30 };
          return f;
        }),
        recent_restores: [
          {
            receipt_id: RECEIPT_NEW,
            deal_id: DEAL_ID,
            source_kind: "multi",
            source_ref: "per_field",
            change_id: 30,
            actor: "joe",
            who: "Joe",
            restored_at: receipt.restored_at,
            undo_expires_at: receipt.undo_expires_at,
            undoable: true,
            undone_at: null,
            undo_receipt_id: null,
            fields: receipt.fields,
          },
          ...history.recent_restores,
        ],
      };
      return receipt;
    },
    undoRestore: async () => {
      throw new Error("Unused");
    },
  };

  let mutatedCount = 0;
  const panel = mountDealFieldHistory(container, {
    dealId: DEAL_ID,
    client,
    labels: LABELS,
    now: () => Date.parse("2026-12-01T12:00:00.000Z"),
    onMutated: () => {
      mutatedCount += 1;
    },
  });
  t.after(() => panel.dispose());
  await settle();

  // Closed value section distinguishes $0, Empty (known null), and Unknown (old_value_absent).
  const closedCard = container.querySelector('[data-field="closed_value"]');
  assert.ok(closedCard);
  assert.match(closedCard.textContent ?? "", /\$0/);
  assert.match(closedCard.textContent ?? "", /Empty/);
  assert.match(closedCard.textContent ?? "", /Unknown/);
  // Unknown side is never selectable as a restore button.
  assert.equal(closedCard.querySelector(`[data-select-change="imported_change:${IMPORTED_ID}:before"]`), null);
  // Known null side IS selectable.
  const selectKnownNull = closedCard.querySelector<HTMLButtonElement>(
    `[data-select-change="imported_change:${IMPORTED_ID}:after"]`,
  );
  assert.ok(selectKnownNull);
  // Known $0 side IS selectable.
  const selectZero = closedCard.querySelector<HTMLButtonElement>('[data-select-change="change:25:before"]');
  assert.ok(selectZero);

  // Merge entry on Deal name is marked non-restorable and has no select button.
  const nameCard = container.querySelector('[data-field="name"]');
  assert.ok(nameCard);
  assert.match(nameCard.textContent ?? "", /merge/i);
  assert.equal(nameCard.querySelector('[data-select-change="change:14:before"]'), null);
  const selectName = nameCard.querySelector<HTMLButtonElement>('[data-select-change="change:22:before"]');
  assert.ok(selectName);

  // Select two fields atomically (Deal name -> Expansion, Closed value -> $0).
  selectName.click();
  selectZero.click();
  await settle();

  const reviewBtn = container.querySelector<HTMLButtonElement>('[data-action="review-restore"]');
  assert.ok(reviewBtn);
  reviewBtn.click();
  await settle();

  const confirmBtn = container.querySelector<HTMLButtonElement>('[data-action="confirm-restore"]');
  assert.ok(confirmBtn);
  // First attempt fails transiently; second attempt MUST reuse the exact same idempotency_key.
  confirmBtn.click();
  await settle();
  assert.equal(restoreCalls.length, 1);
  assert.match(container.textContent ?? "", /could not be confirmed|try again/i);

  const confirmAgain = container.querySelector<HTMLButtonElement>('[data-action="confirm-restore"]');
  assert.ok(confirmAgain);
  confirmAgain.click();
  await settle();
  assert.equal(restoreCalls.length, 2);
  assert.match(restoreCalls[0]?.idempotency_key ?? "", UUID_PATTERN);
  assert.equal(restoreCalls[1]?.idempotency_key, restoreCalls[0]?.idempotency_key);
  assert.deepEqual(restoreCalls[1]?.fields, [
    {
      field: "name",
      expected_version: 22,
      source: { kind: "change", id: "22", side: "before" },
      expected_value: "Demo Harbor Dental Expansion",
    },
    {
      field: "closed_value",
      expected_version: 25,
      source: { kind: "change", id: "25", side: "before" },
      expected_value: 0,
    },
  ]);
  assert.equal(mutatedCount, 1);
  assert.ok(container.querySelector(`[data-restore-receipt="${RECEIPT_NEW}"]`));
});

test("stale-version 409 conflict names changed field, preserves preview, and reloads cleanly without silent overwrite", async (t) => {
  const { container } = setupDom(t);
  let reads = 0;
  const client: DealFieldHistoryClient = {
    readFieldHistory: async () => {
      reads += 1;
      const base = makeFixtureHistory();
      if (reads > 1) {
        base.fields = base.fields.map((f) =>
          f.field === "name" ? { ...f, current_value: "Demo Updated By Dell", current_version: 23 } : f,
        );
      }
      return base;
    },
    restoreFields: async () => {
      throw parseFieldHistoryError(409, {
        error: "version_conflict",
        stale_fields: ["name"],
        current_versions: { name: 23 },
        hint: "One or more selected fields changed since you viewed them. Reload and try again.",
      });
    },
    undoRestore: async () => {
      throw new Error("Unused");
    },
  };

  const panel = mountDealFieldHistory(container, {
    dealId: DEAL_ID,
    client,
    labels: LABELS,
    now: () => Date.parse("2026-12-01T12:00:00.000Z"),
  });
  t.after(() => panel.dispose());
  await settle();

  container.querySelector<HTMLButtonElement>('[data-select-change="change:22:before"]')?.click();
  await settle();
  container.querySelector<HTMLButtonElement>('[data-action="review-restore"]')?.click();
  await settle();
  container.querySelector<HTMLButtonElement>('[data-action="confirm-restore"]')?.click();
  await settle();

  const alert = container.querySelector('[role="alert"]');
  assert.ok(alert);
  assert.match(alert.textContent ?? "", /Deal name/);
  assert.match(alert.textContent ?? "", /changed/i);
  // Selection preview is preserved so partner can see what they tried to restore before reloading.
  assert.ok(container.querySelector('[data-selected-field="name"]'));

  const reloadBtn = alert.querySelector<HTMLButtonElement>('[data-action="reload-history"]');
  assert.ok(reloadBtn);
  // Stale confirmation prompt closes after 409 so a stale version cannot be blindly re-confirmed.
  assert.equal(container.querySelector('[data-action="confirm-restore"]'), null);
  reloadBtn.click();
  await settle();

  assert.equal(reads, 2);
  assert.match(container.textContent ?? "", /Demo Updated By Dell/);
});

test("7-day receipt Undo handles replay idempotency, already_undone, same-field 409 block, expired 409, and session expiry cleanup", async (t) => {
  const { dom, container } = setupDom(t);
  const undoKeys: string[] = [];
  let undoMode: "transient-then-ok" | "already-undone" | "changed-field" | "expired" = "transient-then-ok";
  let transientFailed = false;
  const pendingReads: (() => void)[] = [];
  let pauseNextRead = false;

  const client: DealFieldHistoryClient = {
    readFieldHistory: async () => {
      if (pauseNextRead) {
        pauseNextRead = false;
        await new Promise<void>((resolve) => {
          pendingReads.push(resolve);
        });
      }
      return makeFixtureHistory();
    },
    restoreFields: async () => {
      throw new Error("Unused");
    },
    undoRestore: async (_dealId, receiptId, body) => {
      undoKeys.push(body.idempotency_key);
      if (undoMode === "transient-then-ok") {
        if (!transientFailed) {
          transientFailed = true;
          throw new Error("Gateway timeout");
        }
        return {
          receipt_id: RECEIPT_UNDO,
          deal_id: DEAL_ID,
          kind: "undo",
          source: "restore_undo",
          undoes_restore_id: receiptId,
          change_id: 35,
          actor: "joe",
          who: "Joe",
          undone_at: "2026-12-01T12:15:00.000Z",
          fields: [
            {
              field: "market_id",
              before: MARKET_A,
              after: MARKET_B,
              before_version: 12,
              after_version: 35,
            },
          ],
        } satisfies DealFieldUndoReceipt;
      }
      if (undoMode === "already-undone") {
        return {
          receipt_id: RECEIPT_UNDO,
          deal_id: DEAL_ID,
          kind: "undo",
          source: "restore_undo",
          undoes_restore_id: receiptId,
          change_id: 35,
          actor: "joe",
          who: "Joe",
          undone_at: "2026-12-01T12:15:00.000Z",
          already_undone: true,
          fields: [
            {
              field: "market_id",
              before: MARKET_A,
              after: MARKET_B,
              before_version: 12,
              after_version: 35,
            },
          ],
        } satisfies DealFieldUndoReceipt;
      }
      if (undoMode === "changed-field") {
        throw parseFieldHistoryError(409, {
          error: "version_conflict",
          changed_fields: ["market_id"],
          current_versions: { market_id: 40 },
        });
      }
      throw parseFieldHistoryError(409, {
        error: "version_conflict",
        expired: true,
        undo_expires_at: "2026-11-30T10:00:00.000Z",
      });
    },
  };

  const panel = mountDealFieldHistory(container, {
    dealId: DEAL_ID,
    client,
    labels: LABELS,
    now: () => Date.parse("2026-12-01T12:00:00.000Z"),
  });
  t.after(() => panel.dispose());
  await settle();

  // 1. Transient failure + replay reuses exact same idempotency_key.
  const undoBtn = container.querySelector<HTMLButtonElement>(`[data-undo-receipt="${RECEIPT_ACTIVE}"]`);
  assert.ok(undoBtn);
  undoBtn.click();
  await settle();
  assert.equal(undoKeys.length, 1);
  assert.match(container.textContent ?? "", /could not be confirmed|try again/i);

  container.querySelector<HTMLButtonElement>(`[data-undo-receipt="${RECEIPT_ACTIVE}"]`)?.click();
  await settle();
  assert.equal(undoKeys.length, 2);
  assert.equal(undoKeys[1], undoKeys[0]);
  assert.match(container.textContent ?? "", /Restore undone/i);

  // 2. Same-field 409 conflict names the field that changed afterward.
  undoMode = "changed-field";
  await panel.refresh();
  await settle();
  container.querySelector<HTMLButtonElement>(`[data-undo-receipt="${RECEIPT_ACTIVE}"]`)?.click();
  await settle();
  assert.match(container.querySelector('[role="alert"]')?.textContent ?? "", /Market/);
  assert.match(container.querySelector('[role="alert"]')?.textContent ?? "", /edited|changed/i);

  // 3. Expired 409 reports 7-day window expiration cleanly.
  undoMode = "expired";
  await panel.refresh();
  await settle();
  container.querySelector<HTMLButtonElement>(`[data-undo-receipt="${RECEIPT_ACTIVE}"]`)?.click();
  await settle();
  assert.match(container.querySelector('[role="alert"]')?.textContent ?? "", /7-day|expired|window/i);
  assert.equal(container.querySelector(`[data-undo-receipt="${RECEIPT_ACTIVE}"]`), null);

  // 4. already_undone: true converges cleanly without clobbering current field values before refresh.
  undoMode = "already-undone";
  await panel.refresh();
  await settle();
  assert.equal(container.querySelector('[data-field="market_id"] .dfh-value-pill')?.textContent, "Example North");
  pauseNextRead = true;
  container.querySelector<HTMLButtonElement>(`[data-undo-receipt="${RECEIPT_ACTIVE}"]`)?.click();
  await settle();
  assert.match(container.textContent ?? "", /already undone/i);
  assert.equal(container.querySelector('[data-field="market_id"] .dfh-value-pill')?.textContent, "Example North");
  for (const resolve of pendingReads.splice(0)) resolve();
  await settle();

  // 5. Session invalidation clears all private deal values from DOM immediately.
  dom.window.dispatchEvent(new dom.window.Event("doctorcre-session-invalidated"));
  await settle();
  assert.match(container.textContent ?? "", /Session expired/i);
  assert.doesNotMatch(container.textContent ?? "", /Demo Harbor Dental/);
  assert.equal(container.querySelector("[data-field]"), null);
  assert.equal(container.querySelector("[data-restore-receipt]"), null);
});
