import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCounterofferEmail,
  buildCounterofferNote,
  compareCounterofferScenario,
  computeOfferEstimates,
  type FiledOfferRound,
  formatEstimateValue,
  formatOfferClaimLabel,
  formatTermValue,
  groupAndCompareOfferRounds,
  parseDealOfferRounds,
  parseOptionalNumberInput,
  scenarioInputsFromOffer,
} from "../src/ui/offer-rounds.ts";

const DEAL_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_DEAL_ID = "22222222-2222-4222-8222-222222222222";
const PROP_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROP_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PARTY_CLIENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const PARTY_LANDLORD = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const DOC_1 = "33333333-3333-4333-8333-333333333333";
const DOC_2 = "44444444-4444-4444-8444-444444444444";

function sampleRawOffers() {
  return [
    {
      id: "00000000-0000-4000-8000-000000000003",
      deal_id: DEAL_ID,
      property_id: PROP_A,
      round: 3,
      answers_round: 1,
      from_party_id: PARTY_CLIENT,
      from_party_name: "Example Clinic",
      from_role: "client",
      from_role_label: "Client",
      offered_at: "2026-01-22T15:00:00Z",
      expires_on: "2026-02-10",
      status: "open",
      rent_per_sf_yr: 24.25,
      nnn_per_sf_yr: 6.2,
      term_months: 60,
      ti_per_sf: 12.5,
      free_rent_months: 1.5,
      escalation_pct: 2.75,
      commencement_on: null,
      commencement_days_after_delivery: 0,
      other_terms: "Two 5-year renewal options",
      submarket_condition: "balanced",
      documents: [{ document_id: DOC_2, version: 2 }],
      claims: [],
    },
    {
      id: "00000000-0000-4000-8000-000000000002",
      deal_id: DEAL_ID,
      property_id: PROP_B,
      round: 2,
      answers_round: null,
      from_party_id: PARTY_LANDLORD,
      from_party_name: null,
      from_role: "listing_agent",
      from_role_label: null,
      offered_at: "2026-01-12T15:00:00Z",
      expires_on: "2026-02-01",
      status: "countered",
      rent_per_sf_yr: 31,
      nnn_per_sf_yr: 0,
      term_months: 84,
      ti_per_sf: null,
      free_rent_months: 2,
      escalation_pct: 3,
      commencement_on: null,
      commencement_days_after_delivery: 90,
      other_terms: null,
      submarket_condition: "tight",
      documents: [],
      claims: [
        {
          claim_type: "finality",
          claim_type_label: null,
          floor_rent_per_sf_yr: null,
          quote: "This is our best and final offer.",
          note: null,
        },
      ],
    },
    {
      id: "00000000-0000-4000-8000-000000000001",
      deal_id: DEAL_ID,
      property_id: PROP_A,
      round: 1,
      answers_round: null,
      from_party_id: PARTY_CLIENT,
      from_party_name: "Example Clinic",
      from_role: "client",
      from_role_label: "Client",
      offered_at: "2026-01-02T15:00:00Z",
      expires_on: null,
      status: "countered",
      rent_per_sf_yr: 26.5,
      nnn_per_sf_yr: null,
      term_months: 48,
      ti_per_sf: 0,
      free_rent_months: 0,
      escalation_pct: 0,
      commencement_on: "2026-07-01",
      commencement_days_after_delivery: null,
      other_terms: null,
      submarket_condition: null,
      documents: [{ document_id: DOC_1, version: 1 }],
      claims: [
        {
          claim_type: "rent_floor",
          claim_type_label: "Rent floor",
          floor_rent_per_sf_yr: 25.75,
          quote: "Twenty-five seventy-five is our floor.",
          note: "Heard on Tuesday call.",
        },
      ],
    },
    {
      id: "00000000-0000-4000-8000-000000000004",
      deal_id: DEAL_ID,
      property_id: PROP_B,
      round: 4,
      answers_round: 2,
      from_party_id: PARTY_CLIENT,
      from_party_name: "Example Clinic",
      from_role: "client",
      from_role_label: "Client",
      offered_at: "2026-01-25T15:00:00Z",
      expires_on: null,
      status: "open",
      rent_per_sf_yr: 29.5,
      nnn_per_sf_yr: null,
      term_months: 60,
      ti_per_sf: 0,
      free_rent_months: 0,
      escalation_pct: null,
      commencement_on: null,
      commencement_days_after_delivery: 0,
      other_terms: null,
      submarket_condition: null,
      documents: [],
      claims: [],
    },
    {
      id: "00000000-0000-4000-8000-000000000099",
      deal_id: OTHER_DEAL_ID,
      property_id: PROP_A,
      round: 9,
      answers_round: null,
      from_party_id: PARTY_CLIENT,
      from_party_name: "Other Clinic",
      from_role: "client",
      from_role_label: "Client",
      offered_at: "2026-01-30T15:00:00Z",
      expires_on: null,
      status: "open",
      rent_per_sf_yr: 99,
      nnn_per_sf_yr: 9,
      term_months: 120,
      ti_per_sf: 50,
      free_rent_months: 6,
      escalation_pct: 4,
      commencement_on: null,
      commencement_days_after_delivery: null,
      other_terms: "Must never leak across deals",
      submarket_condition: null,
      documents: [],
      claims: [],
    },
  ];
}

test("parseDealOfferRounds excludes foreign deals and preserves zero vs null", () => {
  const parsed = parseDealOfferRounds(sampleRawOffers(), DEAL_ID);
  assert.equal(parsed.length, 4);
  assert.ok(parsed.every((offer) => offer.deal_id === DEAL_ID));

  const r1 = parsed.find((offer) => offer.round === 1);
  assert.ok(r1);
  assert.equal(r1.nnn_per_sf_yr, null);
  assert.equal(r1.ti_per_sf, 0);
  assert.equal(r1.free_rent_months, 0);
  assert.equal(r1.escalation_pct, 0);

  const r3 = parsed.find((offer) => offer.round === 3);
  assert.ok(r3);
  assert.equal(r3.commencement_days_after_delivery, 0);
  assert.equal(r3.commencement_on, null);
});

test("groupAndCompareOfferRounds compares only consecutive rounds within the same property (Q17)", () => {
  const parsed = parseDealOfferRounds(sampleRawOffers(), DEAL_ID);
  const labels = new Map([
    [PROP_A, "100 Example Road"],
    [PROP_B, "200 Example Avenue"],
  ]);
  const groups = groupAndCompareOfferRounds(parsed, DEAL_ID, labels);
  assert.equal(groups.length, 2);

  const groupA = groups[0];
  const groupB = groups[1];
  assert.ok(groupA && groupB);
  assert.equal(groupA.propertyId, PROP_A);
  assert.equal(groupA.propertyLabel, "100 Example Road");
  assert.deepEqual(
    groupA.rounds.map((entry) => entry.offer.round),
    [1, 3],
  );
  assert.equal(groupB.propertyId, PROP_B);
  assert.equal(groupB.propertyLabel, "200 Example Avenue");
  assert.deepEqual(
    groupB.rounds.map((entry) => entry.offer.round),
    [2, 4],
  );

  // First round on each property has no predecessor and never compares across properties.
  const a1 = groupA.rounds[0];
  const a3 = groupA.rounds[1];
  const b2 = groupB.rounds[0];
  const b4 = groupB.rounds[1];
  assert.ok(a1 && a3 && b2 && b4);

  assert.equal(a1.previousRoundNumber, null);
  assert.equal(a1.changes.rent_per_sf_yr.kind, "initial");
  assert.equal(b2.previousRoundNumber, null);
  assert.equal(b2.changes.rent_per_sf_yr.kind, "initial");
  assert.equal(b2.changedFieldCount, 0);

  // Property A Round 3 compares against Round 1 (not Property B Round 2).
  assert.equal(a3.previousRoundNumber, 1);
  assert.equal(a3.changes.rent_per_sf_yr.kind, "changed");
  assert.equal(a3.changes.rent_per_sf_yr.delta, -2.25);
  assert.equal(a3.changes.nnn_per_sf_yr.kind, "added"); // null -> 6.2
  assert.equal(a3.changes.term_months.kind, "changed");
  assert.equal(a3.changes.term_months.delta, 12);
  assert.equal(a3.changes.ti_per_sf.kind, "changed"); // 0 -> 12.5
  assert.equal(a3.changes.ti_per_sf.delta, 12.5);
  assert.equal(a3.changes.commencement.kind, "changed"); // 2026-07-01 -> 0 days after delivery

  // Property B Round 4 compares against Round 2: 0 vs null transitions are distinct changes!
  assert.equal(b4.previousRoundNumber, 2);
  assert.equal(b4.changes.nnn_per_sf_yr.kind, "cleared"); // 0 -> null
  assert.equal(b4.changes.ti_per_sf.kind, "added"); // null -> 0
  assert.equal(b4.changes.free_rent_months.kind, "changed"); // 2 -> 0
  assert.equal(b4.changes.free_rent_months.delta, -2);
  assert.equal(b4.changes.escalation_pct.kind, "cleared"); // 3 -> null
  assert.equal(b4.changes.commencement.kind, "changed"); // 90 days -> 0 days
  assert.equal(b4.changes.commencement.delta, -90);

  // Labels fall back cleanly when optional engine labels are null.
  assert.equal(a1.senderDisplay, "Example Clinic");
  assert.equal(a1.roleDisplay, "Client");
  assert.equal(b2.senderDisplay, "Listing agent");
  assert.equal(b2.roleDisplay, "Listing agent");
  const claimA1 = a1.offer.claims[0];
  const claimB2 = b2.offer.claims[0];
  assert.ok(claimA1 && claimB2);
  assert.equal(formatOfferClaimLabel(claimA1), "Rent floor");
  assert.equal(formatOfferClaimLabel(claimB2), "Finality");
});

test("formatTermValue distinguishes zero from unknown on every typed field", () => {
  const parsed = parseDealOfferRounds(sampleRawOffers(), DEAL_ID);
  const r1 = parsed.find((offer) => offer.round === 1);
  const r2 = parsed.find((offer) => offer.round === 2);
  const r3 = parsed.find((offer) => offer.round === 3);
  assert.ok(r1 && r2 && r3);

  assert.equal(formatTermValue("nnn_per_sf_yr", r1), "—");
  assert.equal(formatTermValue("nnn_per_sf_yr", r2), "$0.00/SF/yr");
  assert.equal(formatTermValue("ti_per_sf", r1), "$0.00/SF");
  assert.equal(formatTermValue("ti_per_sf", r2), "—");
  assert.equal(formatTermValue("free_rent_months", r1), "0 mo");
  assert.equal(formatTermValue("escalation_pct", r1), "0%/yr");
  assert.equal(formatTermValue("commencement", r3), "0 days after delivery");
  assert.equal(formatTermValue("commencement", r1), "2026-07-01");
});

test("computeOfferEstimates computes deterministic worked examples and preserves unknown when inputs are blank (Q18)", () => {
  // Worked example 1: 0% escalation, 5-year term, 2,000 SF, 4% commission.
  const flat = computeOfferEstimates({
    rent_per_sf_yr: 28,
    nnn_per_sf_yr: 6,
    term_months: 60,
    ti_per_sf: 15,
    free_rent_months: 3,
    escalation_pct: 0,
    square_feet: 2000,
    commission_rate_pct: 4,
  });
  assert.equal(flat.scheduledBaseRentPerSf.value, 140);
  assert.equal(flat.scheduledBaseRentTotal.value, 280000);
  assert.equal(flat.freeRentValue.value, 14000);
  assert.equal(flat.netBaseRentTotal.value, 266000);
  assert.equal(flat.nnnTotal.value, 60000);
  assert.equal(flat.totalLeaseValue.value, 326000);
  assert.equal(flat.tiTotal.value, 30000);
  assert.equal(flat.averageBaseRentPerSfYr.value, 28);
  assert.equal(flat.netEffectiveRentPerSfYr.value, 23.6);
  assert.equal(flat.estimatedCommission.value, 10640);

  // Worked example 2: 3% annual escalation over 60 months, 3,000 SF, 1.5 free months, $0 TI, 0% commission.
  const escalated = computeOfferEstimates({
    rent_per_sf_yr: 30,
    nnn_per_sf_yr: 0,
    term_months: 60,
    ti_per_sf: 0,
    free_rent_months: 1.5,
    escalation_pct: 3,
    square_feet: 3000,
    commission_rate_pct: 0,
  });
  // 30 * (1 + 1.03 + 1.0609 + 1.092727 + 1.12550881) = 159.2740743
  assert.ok(escalated.scheduledBaseRentPerSf.value !== null);
  assert.ok(Math.abs(escalated.scheduledBaseRentPerSf.value - 159.2740743) < 1e-6);
  assert.equal(escalated.nnnTotal.value, 0);
  assert.equal(escalated.tiTotal.value, 0);
  assert.equal(escalated.estimatedCommission.value, 0);
  assert.equal(formatEstimateValue(escalated.tiTotal, "currency"), "$0");
  assert.equal(formatEstimateValue(escalated.estimatedCommission, "currency"), "$0");

  // Worked example 3: missing escalation on >12mo term, missing TI, missing SF -> unknown, NEVER invented zeros!
  const missing = computeOfferEstimates({
    rent_per_sf_yr: 28,
    nnn_per_sf_yr: null,
    term_months: 60,
    ti_per_sf: null,
    free_rent_months: null,
    escalation_pct: null,
    square_feet: null,
    commission_rate_pct: null,
  });
  assert.equal(missing.scheduledBaseRentPerSf.value, null);
  assert.equal(missing.freeRentValue.value, null);
  assert.equal(missing.nnnTotal.value, null);
  assert.equal(missing.totalLeaseValue.value, null);
  assert.equal(missing.tiTotal.value, null);
  assert.equal(missing.netEffectiveRentPerSfYr.value, null);
  assert.equal(missing.estimatedCommission.value, null);
  assert.equal(formatEstimateValue(missing.tiTotal, "currency"), "—");

  // Worked example 4: zero term avoids division by zero (NaN/Infinity).
  const zeroTerm = computeOfferEstimates({
    rent_per_sf_yr: 28,
    nnn_per_sf_yr: 6,
    term_months: 0,
    ti_per_sf: 10,
    free_rent_months: 0,
    escalation_pct: 0,
    square_feet: 2000,
    commission_rate_pct: 4,
  });
  assert.equal(zeroTerm.averageBaseRentPerSfYr.value, null);
  assert.equal(zeroTerm.netEffectiveRentPerSfYr.value, null);
  assert.equal(zeroTerm.totalLeaseValue.value, 0);
});

test("parseOptionalNumberInput distinguishes blank from 0 and rejects invalid input", () => {
  assert.deepEqual(parseOptionalNumberInput(""), { ok: true, value: null });
  assert.deepEqual(parseOptionalNumberInput("   "), { ok: true, value: null });
  assert.deepEqual(parseOptionalNumberInput("0"), { ok: true, value: 0 });
  assert.deepEqual(parseOptionalNumberInput("0", { positiveOnly: true }).ok, false);
  assert.deepEqual(parseOptionalNumberInput("-5").ok, false);
  assert.deepEqual(parseOptionalNumberInput("12.5", { integer: true }).ok, false);
  assert.deepEqual(parseOptionalNumberInput("60", { integer: true }), { ok: true, value: 60 });
});

test("compareCounterofferScenario and handoff builders keep filed round immutable and cite source versions", () => {
  const parsed = parseDealOfferRounds(sampleRawOffers(), DEAL_ID);
  const baseOffer: FiledOfferRound | undefined = parsed.find((offer) => offer.round === 3);
  assert.ok(baseOffer);
  const snapshot = JSON.stringify(baseOffer);

  const initialInputs = scenarioInputsFromOffer(baseOffer, { squareFeet: 2500, commissionRatePct: 4 });
  const proposedInputs = { ...initialInputs, rent_per_sf_yr: 22.5, ti_per_sf: 18 };
  const comparison = compareCounterofferScenario(baseOffer, proposedInputs, {
    squareFeet: 2500,
    commissionRatePct: 4,
  });

  // Filed round is untouched.
  assert.equal(JSON.stringify(baseOffer), snapshot);
  assert.equal(comparison.baseOffer.rent_per_sf_yr, 24.25);
  assert.equal(comparison.proposedInputs.rent_per_sf_yr, 22.5);
  assert.ok(comparison.changedTerms.some((change) => change.label === "Base rent"));
  assert.ok(comparison.changedTerms.some((change) => change.label === "TI allowance"));

  const docNames = new Map([[DOC_2, "Demo Counter LOI.pdf"]]);
  const note = buildCounterofferNote(comparison, {
    dealName: "Demo Dental Lease",
    propertyLabel: "100 Example Road",
    documentNames: docNames,
  });
  assert.equal(note.dealId, DEAL_ID);
  assert.equal(note.baseRound, 3);
  assert.deepEqual(note.sourceDocuments, baseOffer.documents);
  assert.match(note.text, /Proposed counteroffer/i);
  assert.match(note.text, /Round 3/);
  assert.match(note.text, /Demo Counter LOI\.pdf \(v2\)/);
  assert.match(note.text, /\$22\.50\/SF\/yr/);

  const email = buildCounterofferEmail(comparison, {
    dealName: "Demo Dental Lease",
    propertyLabel: "100 Example Road",
    documentNames: docNames,
  });
  assert.equal(email.dealId, DEAL_ID);
  assert.equal(email.baseRound, 3);
  assert.match(email.subject, /Counteroffer.*100 Example Road/i);
  assert.match(email.body, /Proposed terms/i);
  assert.match(email.body, /Round 3/);
  assert.match(email.body, /\$18\.00\/SF/);
});
