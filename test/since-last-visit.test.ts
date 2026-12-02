import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import type {
  AcknowledgeVisitResult,
  buildVisitRequestUrl as BuildVisitRequestUrl,
  createSinceLastVisitController as CreateSinceLastVisitController,
  formatVisitActor as FormatVisitActor,
  formatVisitFieldLabel as FormatVisitFieldLabel,
  formatVisitValue as FormatVisitValue,
  mountSinceLastVisit as MountSinceLastVisit,
  parseAcknowledgeVisitResult as ParseAcknowledgeVisitResult,
  parseRecordVisitSnapshot as ParseRecordVisitSnapshot,
  RecordKind,
  RecordVisitSnapshot,
  safeVisitUrl as SafeVisitUrl,
  SinceLastVisitHandle,
  SinceLastVisitOptions,
  VisitChange,
} from "../src/ui/since-last-visit.tsx";

const built = await build({
  entryPoints: ["src/ui/since-last-visit.tsx"],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  packages: "external",
});
const output = built.outputFiles[0];
assert.ok(output);
const mod: { exports: unknown } = { exports: {} };
new Function("require", "module", "exports", output.text)(createRequire(import.meta.url), mod, mod.exports);
type VisitModule = {
  buildVisitRequestUrl: typeof BuildVisitRequestUrl;
  createSinceLastVisitController: typeof CreateSinceLastVisitController;
  formatVisitActor: typeof FormatVisitActor;
  formatVisitFieldLabel: typeof FormatVisitFieldLabel;
  formatVisitValue: typeof FormatVisitValue;
  mountSinceLastVisit: typeof MountSinceLastVisit;
  parseAcknowledgeVisitResult: typeof ParseAcknowledgeVisitResult;
  parseRecordVisitSnapshot: typeof ParseRecordVisitSnapshot;
  safeVisitUrl: typeof SafeVisitUrl;
};
// Built directly from the typed src/ui/since-last-visit.tsx module in this checkout.
const visitModule = mod.exports as VisitModule;
const {
  buildVisitRequestUrl,
  createSinceLastVisitController,
  formatVisitActor,
  formatVisitFieldLabel,
  formatVisitValue,
  mountSinceLastVisit,
  parseAcknowledgeVisitResult,
  parseRecordVisitSnapshot,
  safeVisitUrl,
} = visitModule;

assert.equal(typeof mountSinceLastVisit, "function");

const DEAL_ID = "00000000-0000-4000-8000-000000000011";
const LEAD_ID = "00000000-0000-4000-8000-000000000022";
const CLIENT_ID = "00000000-0000-4000-8000-000000000033";
const VENDOR_ID = "00000000-0000-4000-8000-000000000044";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function makeChange(overrides: Partial<VisitChange> = {}): VisitChange {
  return {
    change_id: "change:401",
    numeric_change_id: "401",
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
    open_url: `/deals?deal=${DEAL_ID}`,
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<RecordVisitSnapshot> = {}): RecordVisitSnapshot {
  const kind = overrides.record_kind ?? "deal";
  const id = overrides.record_id ?? DEAL_ID;
  return {
    record_kind: kind,
    record_id: id,
    baseline: false,
    last_seen_change_id: "400",
    last_seen_at: "2026-11-27T18:00:00.000Z",
    baseline_established_at: "2026-11-20T15:00:00.000Z",
    snapshot_change_id: "401",
    snapshot_receipt: "receipt-exact-401",
    unseen_count: 1,
    has_more: false,
    changed_fields: ["closed_value"],
    changes: [makeChange()],
    ...overrides,
  };
}

function ackResponse(kind: RecordKind, id: string, changeId: string, baseline = false) {
  return Response.json({
    ok: true,
    record_kind: kind,
    record_id: id,
    baseline_established: baseline,
    last_seen_change_id: changeId,
    last_seen_at: "2026-11-29T12:00:00.000Z",
    baseline_established_at: "2026-11-20T15:00:00.000Z",
    acknowledged_count: baseline ? 0 : 1,
  });
}

test("buildVisitRequestUrl formats all 4 record kinds and optional limit", () => {
  const kinds: [RecordKind, string][] = [
    ["deal", DEAL_ID],
    ["lead", LEAD_ID],
    ["client", CLIENT_ID],
    ["vendor", VENDOR_ID],
  ];
  for (const [kind, id] of kinds) {
    assert.equal(buildVisitRequestUrl(kind, id), `/api/engine/records/${kind}/${id}/visits`);
    assert.equal(buildVisitRequestUrl(kind, id, 25), `/api/engine/records/${kind}/${id}/visits?limit=25`);
  }
  assert.throws(() => buildVisitRequestUrl("deal", DEAL_ID, 0));
  assert.throws(() => buildVisitRequestUrl("deal", DEAL_ID, 201));
});

test("parseRecordVisitSnapshot validates all 4 kinds and rejects mismatched or malformed payloads", () => {
  for (const [kind, id] of [
    ["deal", DEAL_ID],
    ["lead", LEAD_ID],
    ["client", CLIENT_ID],
    ["vendor", VENDOR_ID],
  ] as const) {
    const snap = makeSnapshot({ record_kind: kind, record_id: id });
    const parsed = parseRecordVisitSnapshot(snap, { recordKind: kind, recordId: id });
    assert.equal(parsed.record_kind, kind);
    assert.equal(parsed.record_id, id);
    assert.equal(parsed.snapshot_receipt, snap.snapshot_receipt);
  }

  assert.throws(() =>
    parseRecordVisitSnapshot(makeSnapshot({ record_kind: "lead", record_id: LEAD_ID }), {
      recordKind: "deal",
      recordId: DEAL_ID,
    }),
  );
  assert.throws(() =>
    parseRecordVisitSnapshot(makeSnapshot({ snapshot_receipt: "" }), { recordKind: "deal", recordId: DEAL_ID }),
  );
  assert.throws(() =>
    parseRecordVisitSnapshot(makeSnapshot({ snapshot_change_id: "-1" }), { recordKind: "deal", recordId: DEAL_ID }),
  );
  assert.throws(() =>
    parseRecordVisitSnapshot(makeSnapshot({ unseen_count: -2 }), { recordKind: "deal", recordId: DEAL_ID }),
  );
});

test("parseAcknowledgeVisitResult rejects mismatched record identity", () => {
  const valid = parseAcknowledgeVisitResult(
    {
      ok: true,
      record_kind: "vendor",
      record_id: VENDOR_ID,
      baseline_established: true,
      last_seen_change_id: "0",
      last_seen_at: "2026-11-29T12:00:00.000Z",
      baseline_established_at: "2026-11-29T12:00:00.000Z",
      acknowledged_count: 0,
    },
    { recordKind: "vendor", recordId: VENDOR_ID },
  );
  assert.equal(valid.baseline_established, true);
  assert.throws(() =>
    parseAcknowledgeVisitResult(
      {
        ok: true,
        record_kind: "client",
        record_id: CLIENT_ID,
        baseline_established: false,
        last_seen_change_id: "5",
        last_seen_at: "2026-11-29T12:00:00.000Z",
        baseline_established_at: "2026-11-20T12:00:00.000Z",
        acknowledged_count: 1,
      },
      { recordKind: "vendor", recordId: VENDOR_ID },
    ),
  );
});

test("formatVisitValue keeps 0, known null, and unknown strictly distinct", () => {
  assert.equal(formatVisitValue(true, 0, "closed_value"), "$0");
  assert.equal(formatVisitValue(true, "0", "closed_value"), "$0");
  assert.equal(formatVisitValue(true, 0, "count"), "0");
  assert.equal(formatVisitValue(true, null, "closed_value"), "None");
  assert.equal(formatVisitValue(false, null, "closed_value"), "Unknown");
  assert.equal(formatVisitValue(false, 0, "closed_value"), "Unknown");
  assert.equal(formatVisitValue(true, true, "needs_attention"), "Yes");
  assert.equal(formatVisitValue(true, false, "needs_attention"), "No");
  assert.equal(formatVisitValue(true, "2026-12-04", "due_on"), "Dec 4, 2026");
  assert.equal(
    formatVisitValue(true, { due_on: "2026-12-04", resolution: "done" }, null),
    "Due date: Dec 4, 2026, Step status: Done",
  );
});

test("formatVisitFieldLabel and formatVisitActor produce plain partner-friendly words", () => {
  assert.equal(formatVisitFieldLabel("closed_value"), "Deal value");
  assert.equal(formatVisitFieldLabel("owner_user_id"), "Owner");
  assert.equal(formatVisitFieldLabel("estimated_lease_on"), "Estimated lease");
  assert.equal(formatVisitFieldLabel("relationship_level"), "Relationship");
  assert.equal(formatVisitFieldLabel("custom_field"), "Custom field");

  assert.equal(formatVisitActor(makeChange({ who: "joe", job: null, source: null })), "Joe");
  assert.equal(formatVisitActor(makeChange({ who: "dell", job: null, source: null })), "Dell");
  assert.equal(formatVisitActor(makeChange({ who: null, job: "call_capture", source: null })), "Call capture");
  assert.equal(
    formatVisitActor(makeChange({ who: null, job: null, source: { kind: "invoice_email", id: "inv-1" } })),
    "Invoice email",
  );
});

test("safeVisitUrl allows relative app paths and blocks external or unsafe URLs", () => {
  assert.equal(safeVisitUrl(`/deals?deal=${DEAL_ID}&email=abc`), `/deals?deal=${DEAL_ID}&email=abc`);
  assert.equal(safeVisitUrl("//evil.example/steal"), null);
  assert.equal(safeVisitUrl("https://evil.example/steal"), null);
  assert.equal(safeVisitUrl("javascript:alert(1)"), null);
  assert.equal(safeVisitUrl(null), null);
});

test("controller does not fetch or acknowledge while hidden, then fetches and acknowledges once visible", async () => {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const options: SinceLastVisitOptions = {
    recordKind: "deal",
    recordId: DEAL_ID,
    visible: false,
    request: async (path, init) => {
      const method = init.method ?? "GET";
      calls.push({ method, path, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
      if (method === "GET") return Response.json(makeSnapshot());
      return ackResponse("deal", DEAL_ID, "401");
    },
  };
  const controller = createSinceLastVisitController(options);
  const handleShape: Pick<SinceLastVisitHandle, "update" | "setVisible" | "refresh" | "clear" | "dispose"> = controller;
  assert.equal(typeof handleShape.setVisible, "function");

  await Promise.resolve();
  assert.equal(calls.length, 0);
  assert.equal(controller.getState().status, "hidden");

  controller.setVisible(true);
  await controller.whenSettled();

  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.method, "GET");
  assert.equal(calls[0]?.path, `/api/engine/records/deal/${DEAL_ID}/visits`);
  assert.equal(calls[1]?.method, "POST");
  assert.equal(calls[1]?.path, `/api/engine/records/deal/${DEAL_ID}/visits`);
  const postBody = calls[1]?.body;
  assert.ok(typeof postBody === "object" && postBody !== null);
  assert.equal(Reflect.get(postBody, "snapshot_receipt"), "receipt-exact-401");
  assert.equal(Reflect.get(postBody, "snapshot_change_id"), "401");
  assert.match(String(Reflect.get(postBody, "idempotency_key")), UUID_RE);
  assert.equal(controller.getState().status, "ready");
  controller.dispose();
});

test("first-visible baseline sends POST ack with exact receipt and surfaces zero unseen changes", async () => {
  const calls: { method: string; body?: unknown }[] = [];
  const acked: AcknowledgeVisitResult[] = [];
  const highlights: (readonly string[])[] = [];
  const controller = createSinceLastVisitController({
    recordKind: "lead",
    recordId: LEAD_ID,
    visible: true,
    onAcknowledge: (result) => acked.push(result),
    onHighlightFields: (fields) => highlights.push(fields),
    request: async (_path, init) => {
      const method = init.method ?? "GET";
      calls.push({ method, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
      if (method === "GET") {
        return Response.json(
          makeSnapshot({
            record_kind: "lead",
            record_id: LEAD_ID,
            baseline: true,
            last_seen_change_id: "0",
            last_seen_at: null,
            baseline_established_at: null,
            snapshot_change_id: "88",
            snapshot_receipt: "receipt-baseline-88",
            unseen_count: 0,
            has_more: false,
            changed_fields: [],
            changes: [],
          }),
        );
      }
      return ackResponse("lead", LEAD_ID, "88", true);
    },
  });

  await controller.whenSettled();
  assert.equal(calls.length, 2);
  assert.equal(calls[1]?.method, "POST");
  const body = calls[1]?.body;
  assert.ok(typeof body === "object" && body !== null);
  assert.equal(Reflect.get(body, "snapshot_receipt"), "receipt-baseline-88");
  assert.equal(Reflect.get(body, "snapshot_change_id"), "88");
  assert.equal(acked.length, 1);
  assert.deepEqual(highlights.at(-1), []);
  const state = controller.getState();
  assert.equal(state.status, "quiet");
  controller.dispose();
});

test("switching records aborts stale fetch and never acknowledges record A against B", async () => {
  const signals: AbortSignal[] = [];
  const posts: { path: string; body: unknown }[] = [];
  let releaseA!: () => void;
  const gateA = new Promise<void>((resolve) => {
    releaseA = resolve;
  });

  const controller = createSinceLastVisitController({
    recordKind: "client",
    recordId: CLIENT_ID,
    visible: true,
    request: async (path, init) => {
      const method = init.method ?? "GET";
      if (init.signal) signals.push(init.signal);
      if (method === "POST") {
        posts.push({ path, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
        return ackResponse("vendor", VENDOR_ID, "902");
      }
      if (path.includes(CLIENT_ID)) {
        await gateA;
        return Response.json(
          makeSnapshot({
            record_kind: "client",
            record_id: CLIENT_ID,
            snapshot_change_id: "501",
            snapshot_receipt: "receipt-client-501",
            changes: [makeChange({ change_id: "change:501", numeric_change_id: "501" })],
          }),
        );
      }
      return Response.json(
        makeSnapshot({
          record_kind: "vendor",
          record_id: VENDOR_ID,
          snapshot_change_id: "902",
          snapshot_receipt: "receipt-vendor-902",
          changed_fields: ["relationship_level"],
          changes: [
            makeChange({
              change_id: "change:902",
              numeric_change_id: "902",
              field: "relationship_level",
              fields: ["relationship_level"],
              summary: "updated relationship level",
            }),
          ],
        }),
      );
    },
  });

  controller.update({ recordKind: "vendor", recordId: VENDOR_ID });
  await controller.whenSettled();
  releaseA();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(signals[0]?.aborted, true);
  assert.equal(posts.length, 1);
  assert.equal(posts[0]?.path, `/api/engine/records/vendor/${VENDOR_ID}/visits`);
  const postBody = posts[0]?.body;
  assert.ok(typeof postBody === "object" && postBody !== null);
  assert.equal(Reflect.get(postBody, "snapshot_receipt"), "receipt-vendor-902");
  const state = controller.getState();
  assert.equal(state.status, "ready");
  if (state.status === "ready") {
    assert.equal(state.snapshot.record_id, VENDOR_ID);
  }
  controller.dispose();
});

test("has_more pagination loads next page after acknowledging current page", async () => {
  let getCount = 0;
  const receiptsPosted: string[] = [];
  const controller = createSinceLastVisitController({
    recordKind: "deal",
    recordId: DEAL_ID,
    visible: true,
    limit: 1,
    request: async (path, init) => {
      const method = init.method ?? "GET";
      if (method === "GET") {
        getCount += 1;
        assert.equal(path, `/api/engine/records/deal/${DEAL_ID}/visits?limit=1`);
        if (getCount === 1) {
          return Response.json(
            makeSnapshot({
              snapshot_change_id: "402",
              snapshot_receipt: "receipt-page-1",
              unseen_count: 2,
              has_more: true,
              changes: [makeChange({ change_id: "change:402", numeric_change_id: "402" })],
            }),
          );
        }
        return Response.json(
          makeSnapshot({
            snapshot_change_id: "401",
            snapshot_receipt: "receipt-page-2",
            unseen_count: 1,
            has_more: false,
            changes: [makeChange({ change_id: "change:401", numeric_change_id: "401" })],
          }),
        );
      }
      const parsed: unknown = typeof init.body === "string" ? JSON.parse(init.body) : null;
      assert.ok(typeof parsed === "object" && parsed !== null);
      receiptsPosted.push(String(Reflect.get(parsed, "snapshot_receipt")));
      return ackResponse("deal", DEAL_ID, receiptsPosted.length === 1 ? "402" : "401");
    },
  });

  await controller.whenSettled();
  const page1 = controller.getState();
  assert.equal(page1.status, "ready");
  if (page1.status === "ready") {
    assert.equal(page1.snapshot.has_more, true);
    assert.equal(page1.snapshot.unseen_count, 2);
  }

  controller.loadNextPage();
  await controller.whenSettled();
  const page2 = controller.getState();
  assert.equal(page2.status, "ready");
  if (page2.status === "ready") {
    assert.equal(page2.snapshot.has_more, false);
    assert.equal(page2.snapshot.changes[0]?.change_id, "change:401");
  }
  assert.deepEqual(receiptsPosted, ["receipt-page-1", "receipt-page-2"]);
  controller.dispose();
});

test("transient POST failure keeps changes visible and reuses exact idempotency_key on retry", async () => {
  const keys: string[] = [];
  let postAttempts = 0;
  const controller = createSinceLastVisitController({
    recordKind: "deal",
    recordId: DEAL_ID,
    visible: true,
    request: async (_path, init) => {
      const method = init.method ?? "GET";
      if (method === "GET") return Response.json(makeSnapshot());
      postAttempts += 1;
      const body: unknown = typeof init.body === "string" ? JSON.parse(init.body) : null;
      assert.ok(typeof body === "object" && body !== null);
      keys.push(String(Reflect.get(body, "idempotency_key")));
      if (postAttempts === 1) return new Response("Server error", { status: 503 });
      return ackResponse("deal", DEAL_ID, "401");
    },
  });

  await controller.whenSettled();
  const failed = controller.getState();
  assert.equal(failed.status, "ready");
  if (failed.status === "ready") {
    assert.equal(failed.ackStatus, "failed");
    assert.equal(failed.snapshot.unseen_count, 1);
  }

  controller.resendAck();
  await controller.whenSettled();
  const recovered = controller.getState();
  assert.equal(recovered.status, "ready");
  if (recovered.status === "ready") {
    assert.equal(recovered.ackStatus, "acknowledged");
  }
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  controller.dispose();
});

test("403/404 show unavailable, 500 recovers on reload, and 401 wipes private state", async () => {
  let mode: "403" | "404" | "500" | "ok" | "401" = "403";
  const controller = createSinceLastVisitController({
    recordKind: "deal",
    recordId: DEAL_ID,
    visible: true,
    request: async (_path, init) => {
      const method = init.method ?? "GET";
      if (mode === "403") return new Response("Forbidden", { status: 403 });
      if (mode === "404") return new Response("Not found", { status: 404 });
      if (mode === "500") return new Response("Error", { status: 500 });
      if (mode === "401") return new Response("Unauthorized", { status: 401 });
      if (method === "GET") return Response.json(makeSnapshot());
      return ackResponse("deal", DEAL_ID, "401");
    },
  });

  await controller.whenSettled();
  assert.equal(controller.getState().status, "unavailable");

  mode = "404";
  controller.refresh();
  await controller.whenSettled();
  assert.equal(controller.getState().status, "unavailable");

  mode = "500";
  controller.refresh();
  await controller.whenSettled();
  assert.equal(controller.getState().status, "error");

  mode = "ok";
  controller.refresh();
  await controller.whenSettled();
  assert.equal(controller.getState().status, "ready");

  mode = "401";
  controller.refresh();
  await controller.whenSettled();
  assert.equal(controller.getState().status, "expired");
  controller.dispose();
});

test("an expired opaque receipt reloads the visible record and acknowledges only the new snapshot", async () => {
  const expired = "A".repeat(43);
  const current = "B".repeat(42) + "Q";
  let reads = 0;
  const posted: string[] = [];
  const controller = createSinceLastVisitController({
    recordKind: "deal",
    recordId: DEAL_ID,
    visible: true,
    request: async (_path, init) => {
      if (init.method === "GET") {
        reads += 1;
        return Response.json(makeSnapshot({ snapshot_receipt: reads === 1 ? expired : current }));
      }
      const { snapshot_receipt } = JSON.parse(String(init.body));
      posted.push(snapshot_receipt);
      if (snapshot_receipt === expired)
        return Response.json({ error: "invalid_field_value", fields: ["snapshot_receipt"] }, { status: 400 });
      return ackResponse("deal", DEAL_ID, "401");
    },
  });
  await controller.whenSettled();
  assert.deepEqual(posted, [expired, current]);
  assert.equal(reads, 2);
  controller.dispose();
});
