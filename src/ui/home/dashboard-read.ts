import {
  askConflictStep,
  type CoveredCard,
  type CoveredStep,
  type DashboardSnapshot,
  type HomeTileName,
  type InboxItem,
  object,
  type PartnerAsk,
  parseAskReadReceipt,
  parseAskReceipt,
  parseCoveredCard,
  parseEngineDashboardCard,
} from "./inbox";

const dashboardTiles: readonly HomeTileName[] = ["reminders", "inbox", "waiting"];
type DashboardCard = Record<string, unknown> & { card_id: string; item_id: string };
const unavailable = "Reminders and Inbox unavailable.";

function isDashboardCard(item: unknown): item is DashboardCard {
  return (
    object(item) &&
    typeof item.card_id === "string" &&
    Boolean(item.card_id.trim()) &&
    typeof item.item_id === "string" &&
    Boolean(item.item_id.trim())
  );
}

function cards(group: unknown): DashboardCard[] {
  if (
    !object(group) ||
    !Array.isArray(group.items) ||
    group.count !== group.items.length ||
    !group.items.every(isDashboardCard)
  )
    throw Error(unavailable);
  return group.items;
}

async function request(path: string, init: RequestInit): Promise<Response> {
  const { sessionFetch } = await import(new URL("./private-session.js", import.meta.url).href);
  return sessionFetch(path, {
    ...init,
    signal: AbortSignal.any([AbortSignal.timeout(10_000), ...(init.signal ? [init.signal] : [])]),
  });
}

export async function readDashboardGroups(signal: AbortSignal, cover?: "other") {
  const path = "/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6";
  const response = await request(cover ? `${path}&cover=other` : path, { signal });
  const answer: unknown = await response.json().catch(() => null);
  if (!response.ok || !object(answer) || answer.ok !== true || answer.schema_version !== "home-inbox.v6")
    throw Error(unavailable);
  const reminders = cards(answer.reminders);
  const inbox = cards(answer.inbox);
  const waiting = cards(answer.waiting);
  const all = [...reminders, ...inbox, ...waiting];
  if (
    new Set(all.map((card) => card.card_id)).size !== all.length ||
    new Set(all.map((card) => card.item_id)).size !== all.length
  )
    throw Error(unavailable);
  return { ...answer, cover: answer.cover, reminders, inbox, waiting };
}

export async function readDashboard(signal: AbortSignal): Promise<DashboardSnapshot> {
  const groups = await readDashboardGroups(signal);
  const items = dashboardTiles.flatMap((tile) =>
    groups[tile].map((item): InboxItem => {
      const parsed = parseEngineDashboardCard(item, groups);
      return { ...parsed, dashboard_tile: tile };
    }),
  );
  return { grouped: true, engine_marks: true, items };
}

export async function readCoveredDashboard(signal: AbortSignal, itemId: string | null) {
  const groups = await readDashboardGroups(signal, "other");
  const partner = groups.cover;
  if (
    !object(partner) ||
    typeof partner.user_id !== "string" ||
    typeof partner.name !== "string" ||
    !partner.name.trim()
  )
    throw Error("Covered Home is unavailable.");
  function covered(cards: DashboardCard[]): CoveredCard[] {
    return cards.map(parseCoveredCard).filter((card) => card !== null);
  }
  if (itemId === null)
    return {
      partner: partner.name,
      reminders: covered(groups.reminders),
      waiting: covered(groups.waiting),
      missing: false,
    };

  if (!itemId.startsWith("next_action:")) return { partner: partner.name, reminders: [], waiting: [], missing: true };

  const response = await request(`/api/engine/home/cards/${encodeURIComponent(itemId)}?cover=other`, { signal });
  if (!response.ok && response.status !== 404) throw Error("This shared step could not be loaded.");
  const card = response.ok ? parseCoveredCard(await response.json()) : null;
  const exact = card?.item_id === itemId ? card : null;
  return {
    partner: partner.name,
    reminders: exact && exact.section === "inbox" ? [exact] : [],
    waiting: exact && exact.section === "held" ? [exact] : [],
    missing: !exact,
  };
}

export type TakeRequest = Readonly<{ step: CoveredStep; idempotencyKey: string }>;

export async function takeCoveredStep({ step, idempotencyKey }: TakeRequest) {
  const response = await request(`/api/engine/next-steps/${encodeURIComponent(step.action_id)}/take`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idempotency_key: idempotencyKey, base_version: step.action_version }),
  });
  const answer: unknown = await response.json().catch(() => null);
  if (
    response.ok &&
    object(answer) &&
    answer.next_step_id === step.action_id &&
    typeof answer.owner_party_id === "string" &&
    typeof answer.change_id === "number"
  )
    return null;
  if (response.status === 409) {
    if (object(answer) && answer.error === "open_step_exists")
      return "You already have an open step on this record. Both steps stayed as they were.";
    return "This step changed before you could take it. Check the latest work and try again.";
  }
  if (response.status === 404) return "This shared step is no longer available to take.";
  if (response.status >= 400 && response.status < 500) return "This shared step could not be taken.";
  throw Error("The take could not be confirmed. Retry the same request to check it.");
}

export async function readPartnerAskCard(itemId: string, signal: AbortSignal) {
  const response = await request(`/api/engine/home/cards/${encodeURIComponent(itemId)}`, { signal });
  if (!response.ok) throw Error("This ask is no longer available.");
  const item = parseEngineDashboardCard(await response.json(), {});
  if (item.item_id !== itemId || !item.partnerAsk) throw Error("This ask could not be read.");
  const { cover } = await readDashboardGroups(signal, "other").catch(() => ({ cover: null }));
  const name =
    object(cover) && cover.user_id === item.partnerAsk.author_id && typeof cover.name === "string"
      ? cover.name.trim().split(/\s+/, 1)[0]
      : null;
  const author = name === "Joe" || name === "Dell" ? name : "the other partner";
  return { item, ask: item.partnerAsk, author };
}

export type AskAction =
  | { kind: "read" }
  | { kind: "reply"; summary: string }
  | { kind: "make-step"; what: string; due_on: string };

export async function savePartnerAsk(ask: PartnerAsk, action: AskAction, key: string) {
  const { kind, ...fields } = action;
  const response = await request(`/api/engine/home/partner-asks/${encodeURIComponent(ask.id)}/${kind}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idempotency_key: key, ...(kind !== "read" && { target: ask.target, ...fields }) }),
  });
  const answer: unknown = await response.json().catch(() => null);
  if (response.ok && kind === "read") {
    const firstReadAt = parseAskReadReceipt(answer, ask);
    if (firstReadAt) return { kind: "read" as const, firstReadAt };
  }
  const alreadyDecided = response.status === 409 && object(answer) && answer.error === "already_decided";
  if (kind !== "read" && (response.ok || alreadyDecided)) {
    const receipt = parseAskReceipt(answer, ask);
    const expected = kind === "reply" ? "reply" : "step";
    if (receipt && (alreadyDecided || receipt.resolution.kind === expected))
      return { kind: "resolved" as const, receipt, alreadyDecided };
  }
  if (response.status === 409) {
    const nextStepId = askConflictStep(answer);
    if (kind === "make-step" && nextStepId) return { kind: "open-step" as const, nextStepId };
  }
  if (response.status === 404) throw Error("This ask is no longer available.");
  throw Error("The change couldn’t be confirmed. Retry to check the save.");
}
