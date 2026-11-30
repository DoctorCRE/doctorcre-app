import assert from "node:assert/strict";
import test from "node:test";
import worker from "../../../src/worker.js";

type FieldRequest = {
  deal: string;
  field: string;
  value: string;
  seen_change_id: number;
  phase_from: string;
  idempotency_key: string;
};
const {
  performFieldWrite,
}: {
  performFieldWrite(options: {
    deal: string;
    field: string;
    value: string;
    extra: { seen_change_id: number; phase_from: string };
    patch(request: FieldRequest): Promise<unknown>;
    getState(): Record<string, unknown>;
    setState(next: Record<string, unknown>): void;
    newKey(): string;
  }): Promise<{ status: string; replayed: boolean }>;
} = await import(String("../../../js/field-write-reconciliation.mjs"));
const {
  createLiveClient,
}: {
  createLiveClient(options: { online(): boolean; fetchImpl(path: string, init?: RequestInit): Promise<Response> }): {
    patchDealField(request: FieldRequest): Promise<unknown>;
  };
} = await import(String("../../../js/live-client.js"));

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const dealA = uuid(1);
const dealB = uuid(2);

for (const loss of ["before commit", "after commit"]) {
  for (const interleave of ["before B", "while B is pending", "after B"]) {
    test(`Lost answer ${loss}; A retries ${interleave}`, async () => {
      let online = true;
      let state: Record<string, unknown> = {};
      let key = 10;
      let attemptsA = 0;
      const requests: { deal: string; body: unknown }[] = [];
      const commits = new Map<string, string>();
      const a = { started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
      const b = { started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
      const env = {
        APP_ENV: "fixture",
        GIT_SHA: "0".repeat(40),
        ENGINE_ROUTING: { get: async () => "on" },
        ENGINE: {
          async fetch(request: Request) {
            const deal = new URL(request.url).pathname.split("/").at(-2);
            const body: unknown = await request.json();
            assert.ok(deal === dealA || deal === dealB);
            assert.ok(body && typeof body === "object" && "idempotency_key" in body);
            const key = body.idempotency_key;
            assert.ok(typeof key === "string");
            requests.push({ deal, body });
            const firstA = deal === dealA && ++attemptsA === 1;
            const gate = deal === dealA ? a : b;
            gate.started.resolve();
            await gate.release.promise;
            if (firstA && loss === "before commit") return new Response(null, { status: 503 });
            const replayed = commits.has(key);
            if (!replayed) commits.set(key, deal);
            if (firstA) return new Response(null, { status: 503 });
            return Response.json({ deal_id: deal, change_id: 8, replayed });
          },
        },
      };
      const client = createLiveClient({
        online: () => online,
        fetchImpl: (path, init) => worker.fetch(new Request(new URL(path, "https://example.test"), init), env),
      });
      function save(deal: string, value: string, version: number) {
        return performFieldWrite({
          deal,
          field: "phase",
          value,
          extra: { seen_change_id: version, phase_from: "negotiation" },
          patch: (request) => client.patchDealField(request),
          getState: () => state,
          setState: (next: Record<string, unknown>) => {
            state = next;
          },
          newKey: () => uuid(++key),
        });
      }

      const first = save(dealA, "Legal", 7);
      await a.started.promise;
      try {
        assert.equal((await save(dealA, "Legal", 7)).status, "in_flight");
      } finally {
        a.release.resolve();
      }
      assert.equal((await first).status, "unknown");
      assert.equal((await save(dealA, "Closing", 8)).status, "blocked");
      online = false;
      assert.equal((await save(dealA, "Legal", 8)).status, "unknown");
      online = true;
      assert.equal(requests.length, 1, "Reconnect alone sends nothing");

      async function retryA() {
        const result = await save(dealA, "Legal", 8);
        assert.equal(result.status, "ok");
        assert.equal(result.replayed, loss === "after commit");
      }
      if (interleave === "before B") await retryA();
      const other = save(dealB, "Closing", 9);
      await b.started.promise;
      try {
        if (interleave === "while B is pending") await retryA();
      } finally {
        b.release.resolve();
      }
      assert.equal((await other).status, "ok");
      if (interleave === "after B") await retryA();

      const writesA = requests.filter(({ deal }) => deal === dealA);
      assert.equal(requests.length, 3);
      assert.deepEqual(
        writesA,
        Array(2).fill({
          deal: dealA,
          body: {
            idempotency_key: uuid(11),
            seen_change_id: 7,
            phase: { from: "negotiation", to: "legal" },
          },
        }),
      );
      assert.deepEqual([...commits.values()].sort(), [dealA, dealB]);
    });
  }
}
