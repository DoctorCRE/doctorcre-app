import assert from "node:assert/strict";
import test from "node:test";
import {
  relationshipChange,
  type VendorRole,
  vendorOutreachAction,
  vendorRole,
} from "../src/ui/vendor-relationship.ts";

const building: VendorRole = { relationship_level: 1, disposition: null, disposition_reason: null, is_target: false };
const parked: VendorRole = { ...building, disposition: "parked", disposition_reason: "Slow to reply" };

test("Choosing a level saves only the level when no ruling stands", () => {
  assert.deepEqual(relationshipChange(building, { level: 2 }), { relationship_level: { from: 1, to: 2 } });
  assert.deepEqual(relationshipChange(building, { level: null }), { relationship_level: { from: 1, to: null } });
  assert.deepEqual(relationshipChange(building, { level: 1 }), {});
});

test("Choosing a level on a parked vendor lifts the ruling and its reason", () => {
  assert.deepEqual(relationshipChange(parked, { level: 1 }), {
    disposition: { from: "parked", to: null },
    disposition_reason: { from: "Slow to reply", to: null },
  });
});

test("Park and Avoid save the ruling with the reason as typed, trimmed", () => {
  assert.deepEqual(relationshipChange(building, { ruling: "avoid", reason: "  Poor service " }), {
    disposition: { from: null, to: "avoid" },
    disposition_reason: { from: null, to: "Poor service" },
  });
  assert.deepEqual(relationshipChange(parked, { ruling: "parked", reason: "Moved away" }), {
    disposition_reason: { from: "Slow to reply", to: "Moved away" },
  });
});

test("Want to meet turns the target flag on and off", () => {
  assert.deepEqual(relationshipChange(building, { wantToMeet: true }), { is_target: { from: false, to: true } });
  assert.deepEqual(relationshipChange({ ...building, is_target: true }, { wantToMeet: false }), {
    is_target: { from: true, to: false },
  });
});

test("A party read's vendor role reads as stored, and a party with none reads as null", () => {
  assert.deepEqual(
    vendorRole({ vendor: { relationship_level: 3, disposition: "avoid", disposition_reason: "Why", is_target: true } }),
    { relationship_level: 3, disposition: "avoid", disposition_reason: "Why", is_target: true },
  );
  assert.deepEqual(vendorRole({ vendor: { relationship_level: null, disposition: null } }), {
    relationship_level: null,
    disposition: null,
    disposition_reason: null,
    is_target: false,
  });
  assert.equal(vendorRole({ vendor: null }), null);
});

const vendorId = "00000000-0000-4000-8000-000000000001";
const chatId = "00000000-0000-4000-8000-000000000002";
const contacts = [{ contact_id: vendorId, name: "Example Vendor", email: "vendor@example.test" }] as const;
const ready = { readiness: "ready", hold_reason: null, eligible_contacts: contacts };
const idle = { state: "idle", conversation_id: null, completed_at: null };

test("Vendor outreach uses the Engine state and canonical party ID", () => {
  const action = (outreach: unknown) => vendorOutreachAction({ id: chatId, party_id: vendorId, outreach });
  assert.deepEqual(action({ ...ready, ...idle }), { kind: "launch", vendorId });
  for (const state of ["idle", "working", "needs_input", "done"]) {
    const completed_at = state === "done" ? "2026-10-01T16:30:00Z" : null;
    assert.deepEqual(action({ ...ready, state, completed_at, conversation_id: chatId }), {
      kind: "reopen",
      state,
      completedAt: completed_at,
      chatId,
    });
  }
  assert.equal(action({ ...ready, ...idle, state: "working" }), undefined);
  assert.equal(action({ ...ready, ...idle, eligible_contacts: [] }), undefined);
  assert.equal(vendorOutreachAction({ id: vendorId, email: contacts[0].email }), undefined);
});

test("A hold or missing email takes precedence over an existing vendor chat", () => {
  const action = (readiness: string, hold_reason: string | null) =>
    vendorOutreachAction({
      id: vendorId,
      outreach: { ...idle, state: "working", conversation_id: chatId, readiness, hold_reason, eligible_contacts: [] },
    });
  assert.deepEqual(action("blocked", "Example hold"), { kind: "blocked", reason: "Example hold" });
  assert.deepEqual(action("no_email", null), { kind: "add_email" });
});
