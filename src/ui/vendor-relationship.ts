import { z } from "zod";

z.config({ jitless: true });

// A vendor's relationship as the engine stores it, and the save one choice on the card makes.

type Ruling = "parked" | "avoid";
type Level = 0 | 1 | 2 | 3;
export type VendorRole = {
  relationship_level: Level | null;
  disposition: Ruling | null;
  disposition_reason: string | null;
  is_target: boolean;
};
export type RelationshipChoice = { level: Level | null } | { ruling: Ruling; reason: string } | { wantToMeet: boolean };
type Change = { from: unknown; to: unknown };

const FIELDS = ["relationship_level", "disposition", "disposition_reason", "is_target"] as const;
const isLevel = (value: unknown): value is Level => value === 0 || value === 1 || value === 2 || value === 3;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The vendor role a party read answers, or null when it holds none. */
export function vendorRole(party: unknown): VendorRole | null {
  const role = isRecord(party) ? party.vendor : null;
  if (!isRecord(role)) return null;
  const { relationship_level: level, disposition, disposition_reason: reason } = role;
  return {
    relationship_level: isLevel(level) ? level : null,
    disposition: disposition === "parked" || disposition === "avoid" ? disposition : null,
    disposition_reason: typeof reason === "string" ? reason : null,
    is_target: role.is_target === true,
  };
}

/** The fields one choice changes, each naming the value the partner saw. Choosing a level lifts a ruling. */
export function relationshipChange(role: VendorRole, choice: RelationshipChoice): Record<string, Change> {
  const to: Partial<VendorRole> =
    "level" in choice
      ? { relationship_level: choice.level, disposition: null, disposition_reason: null }
      : "ruling" in choice
        ? { disposition: choice.ruling, disposition_reason: choice.reason.trim() }
        : { is_target: choice.wantToMeet };
  const changes: Record<string, Change> = {};
  for (const field of FIELDS)
    if (field in to && to[field] !== role[field]) changes[field] = { from: role[field], to: to[field] };
  return changes;
}

const outreachContact = z.object({ contact_id: z.guid(), name: z.string(), email: z.string().min(1) });
const outreachReadiness = z.object({
  readiness: z.enum(["ready", "blocked", "no_email"]),
  hold_reason: z.string().nullable(),
  eligible_contacts: z.array(outreachContact),
});
const outreachStatus = z.object({
  state: z.enum(["idle", "working", "needs_input", "done"]),
  conversation_id: z.guid().nullable(),
  completed_at: z.iso.datetime({ offset: true }).nullable(),
});
const vendorRef = z.object({ kind: z.literal("vendor"), id: z.guid() });
export const vendorOutreachSession = outreachReadiness.extend({
  ...outreachStatus.shape,
  skill: z.literal("vendor_outreach"),
  title: z.string(),
  record: z.object({ ref: vendorRef, label: z.string() }),
});
const vendorOutreachRead = z.object({
  party_id: z.guid().optional(),
  id: z.guid(),
  outreach: outreachReadiness.extend(outreachStatus.shape),
});

export function vendorOutreachAction(record: unknown) {
  const parsed = vendorOutreachRead.safeParse(record);
  if (!parsed.success) return;
  const { id, party_id, outreach } = parsed.data;
  if (outreach.readiness === "blocked") return { kind: "blocked", reason: outreach.hold_reason } as const;
  if (outreach.readiness === "no_email") return { kind: "add_email" } as const;
  if (!outreach.eligible_contacts.length) return;
  if (outreach.state === "idle" && !outreach.conversation_id) {
    return { kind: "launch", vendorId: party_id ?? id } as const;
  }
  if (outreach.conversation_id) {
    return {
      kind: "reopen",
      state: outreach.state,
      completedAt: outreach.completed_at,
      chatId: outreach.conversation_id,
    } as const;
  }
}
