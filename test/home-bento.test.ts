import assert from "node:assert/strict";
import test from "node:test";
import {
  attentionBreakdown,
  type BentoInboxItem,
  dealsKpiSubtext,
  filterMoves,
  formatFullCentralDate,
  isReplyQueueItem,
  movesKpiSubtext,
  movesSummary,
  queueBreakdown,
  queueTagForItem,
} from "../src/ui/home/bento.ts";

const baseItem = (overrides: Partial<BentoInboxItem> = {}): BentoInboxItem => ({
  item_id: "next_action:1",
  source_state: "needs_attention",
  title: "Call Dr. Lane",
  due_on: null,
  kind_label: "Task",
  ...overrides,
});

test("formatFullCentralDate formats YYYY-MM-DD as full weekday with short month and day", () => {
  assert.equal(formatFullCentralDate("2026-11-30"), "Monday, Nov 30");
  assert.equal(formatFullCentralDate("2026-11-25"), "Wednesday, Nov 25");
});

test("queueTagForItem classifies replies, partner asks, failed deliveries, filing, and Doc items", () => {
  assert.deepEqual(queueTagForItem(baseItem({ kind_label: "Reply draft", title: "Send reply to Maya" }), "Dell"), {
    label: "Draft ready",
    tone: "reply",
  });
  assert.deepEqual(
    queueTagForItem(
      baseItem({
        kind_label: "Update",
        partnerAsk: {
          id: "p1",
          author_id: "a1",
          recipient_id: "r1",
          target: { kind: "deal", id: "d1" },
          source: { kind: "note", activity_id: "act1" },
          first_read_at: null,
          resolution: null,
          destination: { target: { kind: "deal", id: "d1" }, open_url: "/deals?deal=d1" },
        },
      }),
      "Dell",
    ),
    { label: "From Dell", tone: "partner" },
  );
  assert.deepEqual(queueTagForItem(baseItem({ source_state: "failed", kind_label: "Reply draft" }), "Dell"), {
    label: "Reply",
    tone: "danger",
  });
  assert.deepEqual(
    queueTagForItem(
      baseItem({
        kind_label: "Update",
        fallback_reply_draft: { id: "d1", version: "1", status: "approved" },
      }),
      "Dell",
    ),
    { label: "Draft ready", tone: "reply" },
  );
  assert.equal(
    isReplyQueueItem(
      baseItem({ kind_label: "Update", fallback_reply_draft: { id: "d1", version: "1", status: "failed" } }),
    ),
    true,
  );
  assert.deepEqual(
    queueTagForItem(
      baseItem({
        kind_label: "Update",
        fallback_reply_draft: { id: "d1", version: "1", status: "failed" },
      }),
      "Dell",
    ),
    { label: "Reply", tone: "danger" },
  );
  assert.deepEqual(
    queueTagForItem(
      baseItem({
        source_state: "failed",
        kind_label: "Update",
        partnerAsk: { id: "p2" },
      }),
      "Dell",
    ),
    { label: "From Dell", tone: "partner" },
  );
  assert.deepEqual(
    queueTagForItem(baseItem({ kind_label: "Suggestion", title: "Confirm deal for Maya's email" }), "Dell"),
    { label: "File email", tone: "file" },
  );
  assert.deepEqual(queueTagForItem(baseItem({ kind_label: "Suggestion", title: "Step may be done" }), "Dell"), {
    label: "Doc",
    tone: "doc",
  });
});

test("queueBreakdown omits zero counts and includes meeting outcomes under Doc", () => {
  const items = [
    baseItem({ kind_label: "Reply draft" }),
    baseItem({ kind_label: "Suggestion", title: "Confirm deal for Sam" }),
  ];
  assert.equal(queueBreakdown(items, "Dell", 1), "1 reply ready · 1 file email · 1 Doc");
  assert.equal(queueBreakdown([], "Joe", 0), "");
});

test("movesSummary and filterMoves separate late, today, no date, and >14d folded items", () => {
  const items = [
    baseItem({ item_id: "a", days_late: 3, due_on: "2026-11-27" }),
    baseItem({ item_id: "b", days_late: 14, due_on: "2026-11-16" }),
    baseItem({ item_id: "c", days_late: 15, due_on: "2026-11-15" }),
    baseItem({ item_id: "d", due_on: "2026-11-30" }),
    baseItem({ item_id: "e", due_on: null }),
  ];
  const summary = movesSummary(items);
  assert.deepEqual(summary, { total: 5, late: 2, today: 1, undated: 1, folded: 1 });
  assert.equal(movesKpiSubtext(summary), "2 late · 1 no date · 1 >2w late");
  assert.deepEqual(
    filterMoves(items, "all", false).map((item) => item.item_id),
    ["a", "b", "d", "e"],
  );
  assert.deepEqual(
    filterMoves(items, "all", true).map((item) => item.item_id),
    ["a", "b", "c", "d", "e"],
  );
  assert.deepEqual(
    filterMoves(items, "late", false).map((item) => item.item_id),
    ["a", "b"],
  );
  assert.deepEqual(
    filterMoves(items, "today", false).map((item) => item.item_id),
    ["d"],
  );
  assert.deepEqual(
    filterMoves(items, "no_date", false).map((item) => item.item_id),
    ["e"],
  );
});

test("attentionBreakdown and dealsKpiSubtext omit zeroes cleanly", () => {
  assert.equal(attentionBreakdown(6, 2), "2 missing next step · 4 need attention");
  assert.equal(attentionBreakdown(2, 1), "1 missing next step · 1 needs attention");
  assert.equal(attentionBreakdown(1, 0), "1 needs attention");
  assert.equal(attentionBreakdown(0, 0), "");
  assert.equal(dealsKpiSubtext(4, 3), "4 parked · 3 need attention");
  assert.equal(dealsKpiSubtext(0, 1), "1 needs attention");
  assert.equal(dealsKpiSubtext(0, 0), "Open Deals board");
});
