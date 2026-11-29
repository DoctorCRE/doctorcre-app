import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { appAssetSnapshot } from "../../../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../../../scripts/fixture-http.mjs";
import { chromium } from "../../../test/browser-harness.mjs";

const dealId = "00000000-0000-4000-8000-000000000001";
const changePath = `/api/engine/deals/${dealId}/changes`;
const assets = await appAssetSnapshot();
const dealVersion = 7;

type PhaseReceipt = { change_id: number } | { rebased: true; intervening_change_ids: number[] };

async function openBoard(t: TestContext, moveReceipt: PhaseReceipt = { change_id: dealVersion }) {
  let phase = "negotiation";
  let holdNextReply = false;
  let holdBoard = false;
  const moved = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  const refreshed = Promise.withResolvers<void>();
  const writes: { seen_change_id: number; phase: { from: string; to: string }; idempotency_key: string }[] = [];
  const server = await startWorkerFixture({
    assets,
    env: {
      ENGINE_ROUTING: { get: async () => "on" },
      CARR: { fetch: async () => Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" }) },
      ENGINE: {
        async fetch(request: Request) {
          const path = new URL(request.url).pathname;
          if (request.method === "POST" && path === changePath) {
            const write: unknown = await request.json();
            assert.ok(
              write &&
                typeof write === "object" &&
                "phase" in write &&
                "seen_change_id" in write &&
                "idempotency_key" in write,
            );
            const { phase: move, seen_change_id, idempotency_key } = write;
            assert.ok(
              move &&
                typeof move === "object" &&
                "from" in move &&
                "to" in move &&
                typeof move.from === "string" &&
                typeof move.to === "string",
            );
            assert.ok(typeof seen_change_id === "number" && typeof idempotency_key === "string");
            writes.push({ phase: { from: move.from, to: move.to }, seen_change_id, idempotency_key });
            if (phase !== move.from) {
              return Response.json({ error: "version_conflict" }, { status: 409 });
            }
            phase = move.to;
            const receipt = { deal_id: dealId, ...moveReceipt };
            if (holdNextReply) {
              moved.resolve();
              await reply.promise;
            }
            return Response.json(receipt);
          }
          if (path === "/api/engine/deals") {
            if (holdBoard) await refreshed.promise;
            return Response.json({
              schema_version: "local-deals-board.v2",
              actor: "joe",
              deals: [
                { id: dealId, name: "Example deal", owner: "joe", phase, operating_state: "active", seen: dealVersion },
              ],
              closed_deals: [],
              lost_deals: [],
              accounts: [],
            });
          }
          if (path.endsWith("/prospects")) return Response.json({ count: 0, prospects: [] });
          return Response.json({ error: "not_found" }, { status: 404 });
        },
      },
    },
  });
  t.after(async () => {
    reply.resolve();
    refreshed.resolve();
    await server.close();
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${server.origin}/deals?mode=live`);
  const card = page.locator(`.kanban-card[data-id="${dealId}"]`);
  await card.waitFor();
  const dialog = page.getByRole("dialog", { name: "Move this deal to Legal?" });
  await card.dragTo(page.locator('.kanban-column[data-column="legal"]'));
  await dialog.waitFor();

  return {
    page,
    dialog,
    writes,
    phaseCard: (slug: string) => page.locator(`.kanban-column[data-column="${slug}"]`).locator(card),
    confirm: () => dialog.getByRole("button", { name: "Move to Legal" }).click(),
    newerMove: () => {
      phase = "closing";
    },
    holdMove: () => {
      holdNextReply = true;
      return moved.promise;
    },
    finishMove: () => {
      holdBoard = true;
      reply.resolve();
    },
  };
}

test("Cancel leaves the reviewed phase in place and sends no write", async (t) => {
  const board = await openBoard(t);
  assert.equal(board.writes.length, 0);
  await board.dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await board.dialog.waitFor({ state: "hidden" });
  assert.equal(await board.phaseCard("negotiation").count(), 1);
  assert.equal(board.writes.length, 0);
});

for (const newer of [false, true]) {
  test(`Undo uses the version returned by the move with ${newer ? "a newer" : "no newer"} engine change`, async (t) => {
    const board = await openBoard(t, { change_id: 9 });
    assert.equal(board.writes.length, 0);
    await board.confirm();
    const undo = board.page.locator(".toast").getByRole("button", { name: "Undo", exact: true });
    await undo.waitFor();
    if (newer) board.newerMove();
    await Promise.all([
      board.page.waitForResponse((response) => {
        if (new URL(response.url()).pathname !== "/mcp") return false;
        const request = response.request().postDataJSON();
        return request?.params?.name === "patch-deal-field";
      }),
      undo.click(),
    ]);
    assert.deepEqual(
      board.writes.map(({ seen_change_id, phase }) => [seen_change_id, phase]),
      [
        [7, { from: "negotiation", to: "legal" }],
        [9, { from: "legal", to: "negotiation" }],
      ],
    );
    assert.notEqual(board.writes[0]?.idempotency_key, board.writes[1]?.idempotency_key);
    await board.phaseCard(newer ? "closing" : "negotiation").waitFor();
  });
}

test("A rebased phase save offers no Undo without a returned version", async (t) => {
  const board = await openBoard(t, { rebased: true, intervening_change_ids: [8] });
  await board.confirm();
  const toast = board.page.locator(".toast").filter({ hasText: "Example deal moved to Legal" });
  await toast.waitFor();
  assert.equal(await toast.getByRole("button", { name: "Undo", exact: true }).count(), 0);
  await board.phaseCard("legal").waitFor();
});

test("An older move reply leaves a newer visible board phase in place", async (t) => {
  const board = await openBoard(t);
  const moved = board.holdMove();
  await board.confirm();
  await moved;
  board.newerMove();
  await board.page.evaluate(async () => {
    const app = "/js/pipeline.js";
    const { state } = await import(app);
    await state.boardSync.refreshBoard({ reason: "formal-check" });
  });
  await board.phaseCard("closing").waitFor();
  board.finishMove();
  await board.dialog.waitFor({ state: "hidden" });
  assert.deepEqual(
    [await board.phaseCard("closing").count(), await board.phaseCard("legal").count()],
    [1, 0],
    "Closing is already visible when the earlier Legal acknowledgement returns",
  );
});
