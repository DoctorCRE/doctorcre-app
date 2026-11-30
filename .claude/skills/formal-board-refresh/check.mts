import assert from "node:assert/strict";
import test from "node:test";

type Board = { deals: { id: string; phase: string }[] };
type BoardSync = {
  refreshBoard(options?: { force: boolean }): Promise<unknown>;
  noteLocalWrite(id: string, patch: { phase: string }): void;
};
const {
  createBoardSync,
}: {
  createBoardSync(options: {
    readBoard(): Promise<Board>;
    readChanges(): Promise<never>;
    applyBoard(board: Board): void;
  }): BoardSync;
} = await import(String("../../../js/board-sync.mjs"));

const steps = [
  ["start", []],
  ["replace", ["start"]],
  ["oldReply", ["start"]],
  ["newReply", ["replace"]],
  ["saveA", []],
  ["saveB", []],
] as const;

type Step = (typeof steps)[number][0];

function* schedules(prefix: Step[] = []): Generator<Step[]> {
  if (prefix.length === steps.length) {
    yield prefix;
    return;
  }
  for (const [step, after] of steps) {
    if (!prefix.includes(step) && after.every((needed) => prefix.includes(needed))) {
      yield* schedules([...prefix, step]);
    }
  }
}

test("Every bounded refresh order preserves confirmed writes and ignores abandoned reads", async () => {
  let cases = 0;
  for (const schedule of schedules()) {
    const visible = new Map<string, string>();
    const committed = new Map([
      ["a", "Research"],
      ["b", "Negotiation"],
    ]);
    const reads: (() => void)[] = [];
    let oldRead: ReturnType<ReturnType<typeof createBoardSync>["refreshBoard"]> | undefined;
    let newRead: typeof oldRead;
    let paints = 0;
    const sync = createBoardSync({
      readBoard() {
        const deals = [...committed].map(([id, phase]) => ({ id, phase }));
        const reply = Promise.withResolvers<Board>();
        reads.push(() => reply.resolve({ deals }));
        return reply.promise;
      },
      readChanges: async () => assert.fail("No changes feed in this schedule"),
      applyBoard(board) {
        paints += 1;
        visible.clear();
        for (const { id, phase } of board.deals) visible.set(id, phase);
      },
    });
    for (const step of schedule) {
      if (step === "start") oldRead = sync.refreshBoard();
      if (step === "replace") newRead = sync.refreshBoard({ force: true });
      if (step === "saveA" || step === "saveB") {
        const [id, phase] = step === "saveA" ? ["a", "Legal"] : ["b", "Closing"];
        committed.set(id, phase);
        visible.set(id, phase);
        sync.noteLocalWrite(id, { phase });
      }
      if (step === "oldReply" || step === "newReply") {
        const before = paints;
        const old = step === "oldReply";
        const abandoned = old && Boolean(newRead);
        const release = reads[old ? 0 : 1];
        const read = old ? oldRead : newRead;
        assert.ok(release && read);
        release();
        await read;
        const trace = schedule.slice(0, schedule.indexOf(step) + 1).join(" → ");
        assert.equal(paints, before + Number(!abandoned), trace);
        if (!abandoned) assert.deepEqual(visible, committed, trace);
      }
    }
    cases += 1;
  }
  assert.equal(cases, 90);
});
