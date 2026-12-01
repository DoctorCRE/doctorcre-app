const DAY_MS = 86_400_000;
const isDay = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const addDays = (day: string, days: number) => new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);

export type CriticalDate = Readonly<{ id: string; dealId: string; dealName: string; kind: string; day: string }>;

/** Confirmed dates from Calendar, including legacy rows that omit status. */
export function parseCriticalDates(answer: unknown): CriticalDate[] {
  if (
    !record(answer) ||
    answer.schema_version !== "calendar-critical-dates.v1" ||
    !Array.isArray(answer.critical_dates)
  )
    throw Error("Coming up unavailable");
  return answer.critical_dates.flatMap((row: unknown) => {
    if (
      !record(row) ||
      !text(row.id) ||
      !text(row.deal_id) ||
      !text(row.deal_name) ||
      !text(row.kind) ||
      !isDay(row.due_on) ||
      typeof row.done !== "boolean"
    )
      throw Error("Coming up unavailable");
    return row.done || (row.status !== undefined && row.status !== "confirmed")
      ? []
      : [{ id: row.id, dealId: row.deal_id, dealName: row.deal_name, kind: row.kind, day: row.due_on }];
  });
}

/** Dates from `today` through 14 days later, both included, soonest first. */
export function comingUp(dates: readonly CriticalDate[], today: string): CriticalDate[] {
  const last = addDays(today, 14);
  return dates
    .filter(({ day }) => day >= today && day <= last)
    .sort((a, b) => a.day.localeCompare(b.day) || a.kind.localeCompare(b.kind) || a.dealName.localeCompare(b.dealName));
}

/** The Monday that starts the review week holding `today`. */
export function reviewWeek(today: string) {
  return addDays(today, -((new Date(Date.parse(today)).getUTCDay() + 6) % 7));
}

type ReviewGroup = "parked" | "national" | "prospects" | "closed" | "dropped";
const reviewGroup = (item: Record<string, unknown>): ReviewGroup | null =>
  "party_id" in item
    ? item.state === "open"
      ? "prospects"
      : "dropped"
    : item.state !== "open"
      ? "closed"
      : item.workspace_kind === "national_account"
        ? "national"
        : item.operating_state === "parked"
          ? "parked"
          : null;

/** The Monday review's items by what the Deals heading calls them, and how many carry this week's mark. */
export function reviewCounts(answer: unknown) {
  if (!record(answer) || !Array.isArray(answer.items) || !answer.items.every(record))
    throw Error("Monday review unavailable");
  const counts: Record<ReviewGroup, number> = { parked: 0, national: 0, prospects: 0, closed: 0, dropped: 0 };
  for (const item of answer.items) {
    const group = reviewGroup(item);
    if (group) counts[group]++;
  }
  const count = record(answer.open_deals) ? answer.open_deals.count : null;
  return {
    ...counts,
    open: typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : null,
    reviewed: answer.items.filter((item) => record(item.reviewed)).length,
    total: answer.items.length,
  };
}

type BoardDeal = { id: string; name: unknown; attention?: unknown };
/** The Deals board's own rules, which Home loads from the board's modules at run time. */
export type BoardRules = {
  localDeals: (deals: unknown[]) => BoardDeal[];
  groupByColumn: (deals: BoardDeal[]) => {
    columns: { slug: string; label: string; deals: BoardDeal[] }[];
  };
  attentionReason: (deal: BoardDeal) => string | null;
  missingNextStep: (deal: BoardDeal) => boolean;
  dealName: (name: unknown) => string;
};

/** Local Deals' open deals per phase, those needing attention by name and reason, and how many miss a next step. */
export function dealsAtAGlance(board: unknown, rules: BoardRules) {
  if (!record(board) || !Array.isArray(board.deals)) throw Error("Deals unavailable");
  const { columns } = rules.groupByColumn(rules.localDeals(board.deals));
  const open = columns.flatMap((column) => column.deals);
  const attention = open.flatMap((deal) => {
    const missingNextStep = rules.missingNextStep(deal);
    const reason = rules.attentionReason(deal) ?? (missingNextStep ? "No next step set." : null);
    return reason ? [{ id: deal.id, name: rules.dealName(deal.name), reason, missingNextStep }] : [];
  });
  return {
    phases: columns.map(({ slug, label, deals }) => ({ slug, label, count: deals.length })),
    attention,
    missingNextStep: attention.filter((deal) => deal.missingNextStep).length,
  };
}
