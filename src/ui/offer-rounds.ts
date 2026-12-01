type OfferStatus = "unknown" | "open" | "countered" | "accepted" | "rejected" | "withdrawn" | "superseded";

type SubmarketCondition = "soft" | "balanced" | "tight";

type OfferDocumentLink = {
  readonly document_id: string;
  readonly version: number;
};

export type OfferClaim = {
  readonly claim_type: string;
  readonly claim_type_label: string | null;
  readonly floor_rent_per_sf_yr: number | null;
  readonly quote: string | null;
  readonly note: string | null;
};

type Commencement =
  | { readonly kind: "date"; readonly date: string }
  | { readonly kind: "days"; readonly days: number }
  | { readonly kind: "unknown" };

export type FiledOfferRound = {
  readonly id: string;
  readonly deal_id: string;
  readonly property_id: string;
  readonly round: number;
  readonly answers_round: number | null;
  readonly from_party_id: string;
  readonly from_party_name: string | null;
  readonly from_role: string;
  readonly from_role_label: string | null;
  readonly offered_at: string;
  readonly expires_on: string | null;
  readonly status: OfferStatus;
  readonly rent_per_sf_yr: number | null;
  readonly nnn_per_sf_yr: number | null;
  readonly term_months: number | null;
  readonly ti_per_sf: number | null;
  readonly free_rent_months: number | null;
  readonly escalation_pct: number | null;
  readonly commencement_on: string | null;
  readonly commencement_days_after_delivery: number | null;
  readonly other_terms: string | null;
  readonly submarket_condition: SubmarketCondition | null;
  readonly documents: readonly OfferDocumentLink[];
  readonly claims: readonly OfferClaim[];
};

export type TermFieldKey =
  | "rent_per_sf_yr"
  | "nnn_per_sf_yr"
  | "term_months"
  | "ti_per_sf"
  | "free_rent_months"
  | "escalation_pct"
  | "commencement"
  | "expires_on"
  | "submarket_condition"
  | "other_terms";

type TermCellChange =
  | { readonly kind: "initial" }
  | { readonly kind: "unchanged" }
  | { readonly kind: "added"; readonly detail: string }
  | { readonly kind: "cleared"; readonly detail: string }
  | { readonly kind: "changed"; readonly delta: number | null; readonly detail: string };

type ComparedOfferRound = {
  readonly offer: FiledOfferRound;
  readonly previousRoundNumber: number | null;
  readonly senderDisplay: string;
  readonly roleDisplay: string;
  readonly statusLabel: string;
  readonly commencement: Commencement;
  readonly changes: Readonly<Record<TermFieldKey, TermCellChange>>;
  readonly changedFieldCount: number;
};

export type PropertyOfferGroup = {
  readonly propertyId: string;
  readonly propertyLabel: string;
  readonly rounds: readonly ComparedOfferRound[];
};

export type OfferScenarioInputs = {
  readonly rent_per_sf_yr: number | null;
  readonly nnn_per_sf_yr: number | null;
  readonly term_months: number | null;
  readonly ti_per_sf: number | null;
  readonly free_rent_months: number | null;
  readonly escalation_pct: number | null;
  readonly square_feet: number | null;
  readonly commission_rate_pct: number | null;
};

export type EstimateValue =
  | { readonly value: number; readonly formula: string }
  | { readonly value: null; readonly missing: readonly string[]; readonly formula: string };

export type EstimateUnit = "currency" | "rate_sf_yr" | "per_sf";

export type CounterofferEstimates = {
  readonly scheduledBaseRentPerSf: EstimateValue;
  readonly scheduledBaseRentTotal: EstimateValue;
  readonly freeRentValue: EstimateValue;
  readonly netBaseRentTotal: EstimateValue;
  readonly nnnTotal: EstimateValue;
  readonly totalLeaseValue: EstimateValue;
  readonly tiTotal: EstimateValue;
  readonly averageBaseRentPerSfYr: EstimateValue;
  readonly netEffectiveRentPerSfYr: EstimateValue;
  readonly estimatedCommission: EstimateValue;
};

type EstimateComparisonRow = {
  readonly key: keyof CounterofferEstimates;
  readonly label: string;
  readonly unit: EstimateUnit;
  readonly base: EstimateValue;
  readonly proposed: EstimateValue;
  readonly delta: number | null;
};

export type CounterofferComparison = {
  readonly baseOffer: FiledOfferRound;
  readonly baseInputs: OfferScenarioInputs;
  readonly proposedInputs: OfferScenarioInputs;
  readonly baseEstimates: CounterofferEstimates;
  readonly proposedEstimates: CounterofferEstimates;
  readonly rows: readonly EstimateComparisonRow[];
  readonly changedTerms: readonly { readonly label: string; readonly from: string; readonly to: string }[];
};

export type CounterofferNotePayload = {
  readonly dealId: string;
  readonly propertyId: string;
  readonly baseOfferId: string;
  readonly baseRound: number;
  readonly sourceDocuments: readonly OfferDocumentLink[];
  readonly proposedTerms: OfferScenarioInputs;
  readonly text: string;
};

export type CounterofferEmailPayload = {
  readonly dealId: string;
  readonly propertyId: string;
  readonly baseOfferId: string;
  readonly baseRound: number;
  readonly sourceDocuments: readonly OfferDocumentLink[];
  readonly proposedTerms: OfferScenarioInputs;
  readonly subject: string;
  readonly body: string;
};

export const TERM_FIELD_ROWS: readonly { readonly key: TermFieldKey; readonly label: string }[] = [
  { key: "rent_per_sf_yr", label: "Base rent" },
  { key: "nnn_per_sf_yr", label: "Est. NNN" },
  { key: "term_months", label: "Term" },
  { key: "ti_per_sf", label: "TI allowance" },
  { key: "free_rent_months", label: "Free rent" },
  { key: "escalation_pct", label: "Annual escalation" },
  { key: "commencement", label: "Rent start" },
  { key: "expires_on", label: "Offer expires" },
  { key: "submarket_condition", label: "Submarket" },
  { key: "other_terms", label: "Other terms" },
];

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNKNOWN_DISPLAY = "—";

const STATUS_LABELS: Readonly<Record<OfferStatus, string>> = {
  unknown: "Status not recorded",
  open: "Open",
  countered: "Countered",
  accepted: "Accepted",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
  superseded: "Superseded",
};

const SUBMARKET_LABELS: Readonly<Record<SubmarketCondition, string>> = {
  soft: "Soft",
  balanced: "Balanced",
  tight: "Tight",
};

const ROLE_FALLBACK_LABELS: Readonly<Record<string, string>> = {
  client: "Client",
  listing_agent: "Listing agent",
  landlord: "Landlord",
  tenant: "Tenant",
  broker: "Broker",
  attorney: "Attorney",
  owner: "Owner",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function optionalString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function optionalNonNegativeNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  return null;
}

function optionalNonNegativeInteger(value: unknown): number | null {
  const num = optionalNonNegativeNumber(value);
  return num !== null && Number.isSafeInteger(num) ? num : null;
}

function parseOfferStatus(value: unknown): OfferStatus {
  switch (value) {
    case "unknown":
    case "open":
    case "countered":
    case "accepted":
    case "rejected":
    case "withdrawn":
    case "superseded":
      return value;
    default:
      return "unknown";
  }
}

function parseSubmarketCondition(value: unknown): SubmarketCondition | null {
  if (value === "soft" || value === "balanced" || value === "tight") return value;
  return null;
}

function humanizeSlug(slug: string): string {
  const trimmed = slug.trim().toLowerCase();
  if (!trimmed) return "Not named";
  const mapped = ROLE_FALLBACK_LABELS[trimmed];
  if (mapped) return mapped;
  const words = trimmed.replaceAll("_", " ").replaceAll("-", " ").trim();
  if (!words) return "Not named";
  return `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;
}

function parseOfferDocuments(raw: unknown): readonly OfferDocumentLink[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const links: OfferDocumentLink[] = [];
  for (const item of raw) {
    if (
      !isRecord(item) ||
      typeof item.document_id !== "string" ||
      !UUID_PATTERN.test(item.document_id) ||
      typeof item.version !== "number" ||
      !Number.isSafeInteger(item.version) ||
      item.version < 1
    )
      continue;
    links.push(Object.freeze({ document_id: item.document_id.toLowerCase(), version: item.version }));
  }
  return Object.freeze(links);
}

function parseOfferClaims(raw: unknown): readonly OfferClaim[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const claims: OfferClaim[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.claim_type !== "string" || !item.claim_type.trim()) continue;
    claims.push(
      Object.freeze({
        claim_type: item.claim_type.trim(),
        claim_type_label: optionalString(item.claim_type_label),
        floor_rent_per_sf_yr: optionalNonNegativeNumber(item.floor_rent_per_sf_yr),
        quote: optionalString(item.quote),
        note: optionalString(item.note),
      }),
    );
  }
  return Object.freeze(claims);
}

export function parseDealOfferRounds(raw: unknown, dealId: string): readonly FiledOfferRound[] {
  if (!Array.isArray(raw) || !UUID_PATTERN.test(dealId)) return Object.freeze([]);
  const targetDeal = dealId.toLowerCase();
  const offers: FiledOfferRound[] = [];
  for (const item of raw) {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      !UUID_PATTERN.test(item.id) ||
      typeof item.deal_id !== "string" ||
      item.deal_id.toLowerCase() !== targetDeal ||
      typeof item.property_id !== "string" ||
      !UUID_PATTERN.test(item.property_id) ||
      typeof item.round !== "number" ||
      !Number.isSafeInteger(item.round) ||
      item.round < 1 ||
      typeof item.from_party_id !== "string" ||
      !UUID_PATTERN.test(item.from_party_id) ||
      typeof item.from_role !== "string" ||
      typeof item.offered_at !== "string"
    )
      continue;
    offers.push(
      Object.freeze({
        id: item.id.toLowerCase(),
        deal_id: item.deal_id.toLowerCase(),
        property_id: item.property_id.toLowerCase(),
        round: item.round,
        answers_round: optionalNonNegativeInteger(item.answers_round),
        from_party_id: item.from_party_id.toLowerCase(),
        from_party_name: optionalString(item.from_party_name),
        from_role: item.from_role.trim(),
        from_role_label: optionalString(item.from_role_label),
        offered_at: item.offered_at,
        expires_on: optionalString(item.expires_on),
        status: parseOfferStatus(item.status),
        rent_per_sf_yr: optionalNonNegativeNumber(item.rent_per_sf_yr),
        nnn_per_sf_yr: optionalNonNegativeNumber(item.nnn_per_sf_yr),
        term_months: optionalNonNegativeInteger(item.term_months),
        ti_per_sf: optionalNonNegativeNumber(item.ti_per_sf),
        free_rent_months: optionalNonNegativeNumber(item.free_rent_months),
        escalation_pct: optionalNonNegativeNumber(item.escalation_pct),
        commencement_on: optionalString(item.commencement_on),
        commencement_days_after_delivery: optionalNonNegativeInteger(item.commencement_days_after_delivery),
        other_terms: optionalString(item.other_terms),
        submarket_condition: parseSubmarketCondition(item.submarket_condition),
        documents: parseOfferDocuments(item.documents),
        claims: parseOfferClaims(item.claims),
      }),
    );
  }
  return Object.freeze(offers.sort((left, right) => left.round - right.round));
}

function commencementOf(offer: FiledOfferRound): Commencement {
  if (offer.commencement_on !== null) return { kind: "date", date: offer.commencement_on };
  if (offer.commencement_days_after_delivery !== null) {
    return { kind: "days", days: offer.commencement_days_after_delivery };
  }
  return { kind: "unknown" };
}

function formatNumber(value: number, maxDecimals = 2): string {
  const fixed = Number(value.toFixed(maxDecimals));
  return fixed.toLocaleString("en-US", { maximumFractionDigits: maxDecimals });
}

function formatMoneyPerSf(value: number, suffix: string): string {
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${suffix}`;
}

function formatCurrency(value: number): string {
  const rounded = Math.round(value);
  const sign = rounded < 0 ? "-" : "";
  return `${sign}$${Math.abs(rounded).toLocaleString("en-US")}`;
}

export function formatSignedDelta(
  delta: number,
  unit: "rate_sf_yr" | "per_sf" | "months" | "pct" | "days" | "currency",
): string {
  const sign = delta > 0 ? "+" : delta < 0 ? "-" : "";
  const abs = Math.abs(delta);
  switch (unit) {
    case "rate_sf_yr":
      return `${sign}${formatMoneyPerSf(abs, "/SF/yr")}`;
    case "per_sf":
      return `${sign}${formatMoneyPerSf(abs, "/SF")}`;
    case "months":
      return `${sign}${formatNumber(abs, 1)} mo`;
    case "pct":
      return `${sign}${formatNumber(abs, 2)}%`;
    case "days":
      return `${sign}${formatNumber(abs, 0)} d`;
    case "currency":
      return `${sign}$${Math.round(abs).toLocaleString("en-US")}`;
  }
}

function formatCommencement(commencement: Commencement): string {
  switch (commencement.kind) {
    case "date":
      return commencement.date;
    case "days":
      return `${commencement.days} days after delivery`;
    case "unknown":
      return UNKNOWN_DISPLAY;
  }
}

export function formatTermValue(field: TermFieldKey, offer: FiledOfferRound): string {
  switch (field) {
    case "rent_per_sf_yr":
      return offer.rent_per_sf_yr === null ? UNKNOWN_DISPLAY : formatMoneyPerSf(offer.rent_per_sf_yr, "/SF/yr");
    case "nnn_per_sf_yr":
      return offer.nnn_per_sf_yr === null ? UNKNOWN_DISPLAY : formatMoneyPerSf(offer.nnn_per_sf_yr, "/SF/yr");
    case "term_months":
      return offer.term_months === null ? UNKNOWN_DISPLAY : `${offer.term_months} mo`;
    case "ti_per_sf":
      return offer.ti_per_sf === null ? UNKNOWN_DISPLAY : formatMoneyPerSf(offer.ti_per_sf, "/SF");
    case "free_rent_months":
      return offer.free_rent_months === null ? UNKNOWN_DISPLAY : `${formatNumber(offer.free_rent_months, 1)} mo`;
    case "escalation_pct":
      return offer.escalation_pct === null ? UNKNOWN_DISPLAY : `${formatNumber(offer.escalation_pct, 2)}%/yr`;
    case "commencement":
      return formatCommencement(commencementOf(offer));
    case "expires_on":
      return offer.expires_on ?? UNKNOWN_DISPLAY;
    case "submarket_condition":
      return offer.submarket_condition === null ? UNKNOWN_DISPLAY : SUBMARKET_LABELS[offer.submarket_condition];
    case "other_terms":
      return offer.other_terms ?? UNKNOWN_DISPLAY;
  }
}

export function formatOfferClaimLabel(claim: OfferClaim): string {
  return claim.claim_type_label ?? humanizeSlug(claim.claim_type);
}

function compareNumericField(
  previous: number | null,
  current: number | null,
  unit: "rate_sf_yr" | "per_sf" | "months" | "pct",
): TermCellChange {
  if (previous === null && current === null) return { kind: "unchanged" };
  if (previous === null && current !== null) return { kind: "added", detail: "Added" };
  if (previous !== null && current === null) return { kind: "cleared", detail: "Not stated" };
  if (previous === current) return { kind: "unchanged" };
  const delta = Number(((current ?? 0) - (previous ?? 0)).toFixed(4));
  return { kind: "changed", delta, detail: formatSignedDelta(delta, unit) };
}

function compareTextField(previous: string | null, current: string | null): TermCellChange {
  if (previous === null && current === null) return { kind: "unchanged" };
  if (previous === null && current !== null) return { kind: "added", detail: "Added" };
  if (previous !== null && current === null) return { kind: "cleared", detail: "Not stated" };
  if (previous === current) return { kind: "unchanged" };
  return { kind: "changed", delta: null, detail: "Updated" };
}

function compareCommencement(previous: Commencement, current: Commencement): TermCellChange {
  if (previous.kind === "unknown" && current.kind === "unknown") return { kind: "unchanged" };
  if (previous.kind === "unknown" && current.kind !== "unknown") return { kind: "added", detail: "Added" };
  if (previous.kind !== "unknown" && current.kind === "unknown") return { kind: "cleared", detail: "Not stated" };
  if (previous.kind === "date" && current.kind === "date") {
    return previous.date === current.date ? { kind: "unchanged" } : { kind: "changed", delta: null, detail: "Updated" };
  }
  if (previous.kind === "days" && current.kind === "days") {
    if (previous.days === current.days) return { kind: "unchanged" };
    const delta = current.days - previous.days;
    return { kind: "changed", delta, detail: formatSignedDelta(delta, "days") };
  }
  return { kind: "changed", delta: null, detail: "Updated" };
}

function buildRoundChanges(
  previous: FiledOfferRound | null,
  current: FiledOfferRound,
): Record<TermFieldKey, TermCellChange> {
  if (!previous) {
    return {
      rent_per_sf_yr: { kind: "initial" },
      nnn_per_sf_yr: { kind: "initial" },
      term_months: { kind: "initial" },
      ti_per_sf: { kind: "initial" },
      free_rent_months: { kind: "initial" },
      escalation_pct: { kind: "initial" },
      commencement: { kind: "initial" },
      expires_on: { kind: "initial" },
      submarket_condition: { kind: "initial" },
      other_terms: { kind: "initial" },
    };
  }
  return {
    rent_per_sf_yr: compareNumericField(previous.rent_per_sf_yr, current.rent_per_sf_yr, "rate_sf_yr"),
    nnn_per_sf_yr: compareNumericField(previous.nnn_per_sf_yr, current.nnn_per_sf_yr, "rate_sf_yr"),
    term_months: compareNumericField(previous.term_months, current.term_months, "months"),
    ti_per_sf: compareNumericField(previous.ti_per_sf, current.ti_per_sf, "per_sf"),
    free_rent_months: compareNumericField(previous.free_rent_months, current.free_rent_months, "months"),
    escalation_pct: compareNumericField(previous.escalation_pct, current.escalation_pct, "pct"),
    commencement: compareCommencement(commencementOf(previous), commencementOf(current)),
    expires_on: compareTextField(previous.expires_on, current.expires_on),
    submarket_condition: compareTextField(previous.submarket_condition, current.submarket_condition),
    other_terms: compareTextField(previous.other_terms, current.other_terms),
  };
}

export function groupAndCompareOfferRounds(
  offers: readonly FiledOfferRound[],
  dealId: string,
  propertyLabels?: ReadonlyMap<string, string>,
): readonly PropertyOfferGroup[] {
  const targetDeal = dealId.toLowerCase();
  const byProperty = new Map<string, FiledOfferRound[]>();
  for (const offer of offers) {
    if (offer.deal_id.toLowerCase() !== targetDeal) continue;
    const key = offer.property_id.toLowerCase();
    const list = byProperty.get(key) ?? [];
    list.push(offer);
    byProperty.set(key, list);
  }
  const entries = [...byProperty.entries()].map(([propertyId, list]) => ({
    propertyId,
    sorted: [...list].sort((left, right) => left.round - right.round),
  }));
  entries.sort((left, right) => {
    const leftFirst = left.sorted[0]?.round ?? 0;
    const rightFirst = right.sorted[0]?.round ?? 0;
    return leftFirst !== rightFirst ? leftFirst - rightFirst : left.propertyId.localeCompare(right.propertyId);
  });

  return entries.map(({ propertyId, sorted }, groupIndex) => {
    const label =
      propertyLabels?.get(propertyId) ??
      propertyLabels?.get(sorted[0]?.property_id ?? propertyId) ??
      (entries.length === 1 ? "Deal property" : `Property ${groupIndex + 1}`);
    const rounds: ComparedOfferRound[] = sorted.map((offer, index) => {
      const previous = index > 0 ? (sorted[index - 1] ?? null) : null;
      const changes = buildRoundChanges(previous, offer);
      const changedFieldCount = Object.values(changes).filter(
        (change) => change.kind !== "initial" && change.kind !== "unchanged",
      ).length;
      const roleDisplay = offer.from_role_label ?? humanizeSlug(offer.from_role);
      const senderDisplay = offer.from_party_name ?? roleDisplay;
      return {
        offer,
        previousRoundNumber: previous?.round ?? null,
        senderDisplay,
        roleDisplay,
        statusLabel: STATUS_LABELS[offer.status],
        commencement: commencementOf(offer),
        changes,
        changedFieldCount,
      };
    });
    return { propertyId, propertyLabel: label, rounds };
  });
}

export function scenarioInputsFromOffer(
  offer: FiledOfferRound,
  defaults?: { readonly squareFeet?: number | null; readonly commissionRatePct?: number | null },
): OfferScenarioInputs {
  return {
    rent_per_sf_yr: offer.rent_per_sf_yr,
    nnn_per_sf_yr: offer.nnn_per_sf_yr,
    term_months: offer.term_months,
    ti_per_sf: offer.ti_per_sf,
    free_rent_months: offer.free_rent_months,
    escalation_pct: offer.escalation_pct,
    square_feet: defaults?.squareFeet ?? null,
    commission_rate_pct: defaults?.commissionRatePct ?? null,
  };
}

export function parseOptionalNumberInput(
  raw: string,
  options?: { readonly integer?: boolean; readonly positiveOnly?: boolean },
): { readonly ok: true; readonly value: number | null } | { readonly ok: false; readonly message: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return { ok: false, message: "Enter a number or leave blank." };
  if (options?.positiveOnly ? parsed <= 0 : parsed < 0) {
    return {
      ok: false,
      message: options?.positiveOnly ? "Enter a number greater than 0." : "Enter 0 or a positive number.",
    };
  }
  if (options?.integer && !Number.isSafeInteger(parsed)) {
    return { ok: false, message: "Enter a whole number." };
  }
  return { ok: true, value: parsed };
}

function unknownEstimate(missing: readonly string[], formula: string): EstimateValue {
  return { value: null, missing, formula };
}

function steppedRentPerSf(rentPerSfYr: number, termMonths: number, escalationPct: number): number {
  if (termMonths <= 0) return 0;
  const fullYears = Math.ceil(termMonths / 12);
  const rate = escalationPct / 100;
  return Array.from({ length: fullYears }, (_, yearIndex) => {
    const startMonth = yearIndex * 12;
    const monthsInYear = Math.min(12, termMonths - startMonth);
    const annualRate = rentPerSfYr * (1 + rate) ** yearIndex;
    return annualRate * (monthsInYear / 12);
  }).reduce((sum, part) => sum + part, 0);
}

function abatedRentPerSf(
  rentPerSfYr: number,
  freeRentMonths: number,
  termMonths: number | null,
  escalationPct: number | null,
): number | null {
  const effectiveFree = termMonths === null ? freeRentMonths : Math.min(freeRentMonths, termMonths);
  if (effectiveFree <= 0) return 0;
  if (effectiveFree <= 12) return (rentPerSfYr / 12) * effectiveFree;
  if (escalationPct === null) return null;
  const yearsCovered = Math.ceil(effectiveFree / 12);
  const rate = escalationPct / 100;
  return Array.from({ length: yearsCovered }, (_, yearIndex) => {
    const startMonth = yearIndex * 12;
    const monthsInYear = Math.min(12, effectiveFree - startMonth);
    const annualRate = rentPerSfYr * (1 + rate) ** yearIndex;
    return annualRate * (monthsInYear / 12);
  }).reduce((sum, part) => sum + part, 0);
}

export function computeOfferEstimates(inputs: OfferScenarioInputs): CounterofferEstimates {
  const scheduledFormula = "Sum of yearly base rent per SF escalated annually over the lease term";
  const scheduledTotalFormula = "Scheduled base rent/SF × square feet";
  const freeFormula = "Opening abated base rent months × monthly base rent × square feet";
  const netBaseFormula = "Scheduled base rent total − free rent value";
  const nnnFormula = "Est. NNN/SF/yr × (term months ÷ 12) × square feet";
  const totalLeaseFormula = "Net base rent total + total NNN";
  const tiFormula = "TI/SF × square feet";
  const avgRentFormula = "Scheduled base rent/SF ÷ (term months ÷ 12)";
  const effectiveFormula = "(Scheduled base rent/SF − free rent/SF − TI/SF) ÷ (term months ÷ 12)";
  const commissionFormula = "Net base rent total × commission %";

  const needsEscalation = inputs.term_months !== null && inputs.term_months > 12;
  const scheduledMissing: string[] = [];
  if (inputs.rent_per_sf_yr === null) scheduledMissing.push("base rent");
  if (inputs.term_months === null) scheduledMissing.push("term");
  if (needsEscalation && inputs.escalation_pct === null) scheduledMissing.push("escalation %");

  const scheduledBaseRentPerSf: EstimateValue = scheduledMissing.length
    ? unknownEstimate(scheduledMissing, scheduledFormula)
    : {
        value: steppedRentPerSf(inputs.rent_per_sf_yr ?? 0, inputs.term_months ?? 0, inputs.escalation_pct ?? 0),
        formula: scheduledFormula,
      };

  const freePerSfMissing: string[] = [];
  if (inputs.rent_per_sf_yr === null) freePerSfMissing.push("base rent");
  if (inputs.free_rent_months === null) freePerSfMissing.push("free rent");
  if ((inputs.free_rent_months ?? 0) > 12 && inputs.escalation_pct === null) freePerSfMissing.push("escalation %");
  const freePerSfValue =
    freePerSfMissing.length === 0
      ? abatedRentPerSf(
          inputs.rent_per_sf_yr ?? 0,
          inputs.free_rent_months ?? 0,
          inputs.term_months,
          inputs.escalation_pct,
        )
      : null;

  const scheduledBaseRentTotal: EstimateValue =
    scheduledBaseRentPerSf.value !== null && inputs.square_feet !== null
      ? { value: scheduledBaseRentPerSf.value * inputs.square_feet, formula: scheduledTotalFormula }
      : unknownEstimate(
          [
            ...(scheduledBaseRentPerSf.value === null ? scheduledBaseRentPerSf.missing : []),
            ...(inputs.square_feet === null ? ["square feet"] : []),
          ],
          scheduledTotalFormula,
        );

  const freeRentValue: EstimateValue =
    freePerSfValue !== null && inputs.square_feet !== null
      ? { value: freePerSfValue * inputs.square_feet, formula: freeFormula }
      : unknownEstimate([...freePerSfMissing, ...(inputs.square_feet === null ? ["square feet"] : [])], freeFormula);

  const netBaseRentTotal: EstimateValue =
    scheduledBaseRentTotal.value !== null && freeRentValue.value !== null
      ? { value: scheduledBaseRentTotal.value - freeRentValue.value, formula: netBaseFormula }
      : unknownEstimate(
          [
            ...new Set([
              ...(scheduledBaseRentTotal.value === null ? scheduledBaseRentTotal.missing : []),
              ...(freeRentValue.value === null ? freeRentValue.missing : []),
            ]),
          ],
          netBaseFormula,
        );

  const nnnMissing: string[] = [];
  if (inputs.nnn_per_sf_yr === null) nnnMissing.push("NNN");
  if (inputs.term_months === null) nnnMissing.push("term");
  if (inputs.square_feet === null) nnnMissing.push("square feet");
  const nnnTotal: EstimateValue = nnnMissing.length
    ? unknownEstimate(nnnMissing, nnnFormula)
    : {
        value: (inputs.nnn_per_sf_yr ?? 0) * ((inputs.term_months ?? 0) / 12) * (inputs.square_feet ?? 0),
        formula: nnnFormula,
      };

  const totalLeaseValue: EstimateValue =
    netBaseRentTotal.value !== null && nnnTotal.value !== null
      ? { value: netBaseRentTotal.value + nnnTotal.value, formula: totalLeaseFormula }
      : unknownEstimate(
          [
            ...new Set([
              ...(netBaseRentTotal.value === null ? netBaseRentTotal.missing : []),
              ...(nnnTotal.value === null ? nnnTotal.missing : []),
            ]),
          ],
          totalLeaseFormula,
        );

  const tiMissing: string[] = [];
  if (inputs.ti_per_sf === null) tiMissing.push("TI/SF");
  if (inputs.square_feet === null) tiMissing.push("square feet");
  const tiTotal: EstimateValue = tiMissing.length
    ? unknownEstimate(tiMissing, tiFormula)
    : { value: (inputs.ti_per_sf ?? 0) * (inputs.square_feet ?? 0), formula: tiFormula };

  const years = inputs.term_months !== null && inputs.term_months > 0 ? inputs.term_months / 12 : null;
  const averageBaseRentPerSfYr: EstimateValue =
    scheduledBaseRentPerSf.value !== null && years !== null
      ? { value: scheduledBaseRentPerSf.value / years, formula: avgRentFormula }
      : unknownEstimate(
          [
            ...new Set([
              ...(scheduledBaseRentPerSf.value === null ? scheduledBaseRentPerSf.missing : []),
              ...(years === null ? ["term > 0"] : []),
            ]),
          ],
          avgRentFormula,
        );

  const effectiveMissing = [
    ...new Set([
      ...(scheduledBaseRentPerSf.value === null ? scheduledBaseRentPerSf.missing : []),
      ...(freePerSfValue === null ? freePerSfMissing : []),
      ...(inputs.ti_per_sf === null ? ["TI/SF"] : []),
      ...(years === null ? ["term > 0"] : []),
    ]),
  ];
  const netEffectiveRentPerSfYr: EstimateValue =
    effectiveMissing.length === 0 && scheduledBaseRentPerSf.value !== null && freePerSfValue !== null && years !== null
      ? {
          value: (scheduledBaseRentPerSf.value - freePerSfValue - (inputs.ti_per_sf ?? 0)) / years,
          formula: effectiveFormula,
        }
      : unknownEstimate(effectiveMissing, effectiveFormula);

  const estimatedCommission: EstimateValue =
    netBaseRentTotal.value !== null && inputs.commission_rate_pct !== null
      ? { value: netBaseRentTotal.value * (inputs.commission_rate_pct / 100), formula: commissionFormula }
      : unknownEstimate(
          [
            ...new Set([
              ...(netBaseRentTotal.value === null ? netBaseRentTotal.missing : []),
              ...(inputs.commission_rate_pct === null ? ["commission %"] : []),
            ]),
          ],
          commissionFormula,
        );

  return {
    scheduledBaseRentPerSf,
    scheduledBaseRentTotal,
    freeRentValue,
    netBaseRentTotal,
    nnnTotal,
    totalLeaseValue,
    tiTotal,
    averageBaseRentPerSfYr,
    netEffectiveRentPerSfYr,
    estimatedCommission,
  };
}

export function formatEstimateValue(estimate: EstimateValue, unit: EstimateUnit): string {
  if (estimate.value === null) return UNKNOWN_DISPLAY;
  switch (unit) {
    case "currency":
      return formatCurrency(estimate.value);
    case "rate_sf_yr":
      return formatMoneyPerSf(estimate.value, "/SF/yr");
    case "per_sf":
      return formatMoneyPerSf(estimate.value, "/SF");
  }
}

const COMPARISON_ROW_SPECS: readonly {
  readonly key: keyof CounterofferEstimates;
  readonly label: string;
  readonly unit: EstimateUnit;
}[] = [
  { key: "averageBaseRentPerSfYr", label: "Average base rent", unit: "rate_sf_yr" },
  { key: "netEffectiveRentPerSfYr", label: "Net effective rent", unit: "rate_sf_yr" },
  { key: "tiTotal", label: "TI allowance total", unit: "currency" },
  { key: "freeRentValue", label: "Free rent value", unit: "currency" },
  { key: "netBaseRentTotal", label: "Net base rent total", unit: "currency" },
  { key: "nnnTotal", label: "Total est. NNN", unit: "currency" },
  { key: "totalLeaseValue", label: "Total lease cost", unit: "currency" },
  { key: "estimatedCommission", label: "Estimated commission", unit: "currency" },
];

function formatScenarioField(key: keyof OfferScenarioInputs, value: number | null): string {
  if (value === null) return "Not stated";
  switch (key) {
    case "rent_per_sf_yr":
    case "nnn_per_sf_yr":
      return formatMoneyPerSf(value, "/SF/yr");
    case "term_months":
      return `${value} mo`;
    case "ti_per_sf":
      return formatMoneyPerSf(value, "/SF");
    case "free_rent_months":
      return `${formatNumber(value, 1)} mo`;
    case "escalation_pct":
      return `${formatNumber(value, 2)}%/yr`;
    case "square_feet":
      return `${formatNumber(value, 0)} SF`;
    case "commission_rate_pct":
      return `${formatNumber(value, 2)}%`;
  }
}

const EDITABLE_TERM_LABELS: readonly { readonly key: keyof OfferScenarioInputs; readonly label: string }[] = [
  { key: "rent_per_sf_yr", label: "Base rent" },
  { key: "nnn_per_sf_yr", label: "Est. NNN" },
  { key: "term_months", label: "Term" },
  { key: "ti_per_sf", label: "TI allowance" },
  { key: "free_rent_months", label: "Free rent" },
  { key: "escalation_pct", label: "Annual escalation" },
];

export function compareCounterofferScenario(
  baseOffer: FiledOfferRound,
  proposedInputs: OfferScenarioInputs,
  defaults?: { readonly squareFeet?: number | null; readonly commissionRatePct?: number | null },
): CounterofferComparison {
  const sharedSquareFeet = proposedInputs.square_feet ?? defaults?.squareFeet ?? null;
  const sharedCommission = proposedInputs.commission_rate_pct ?? defaults?.commissionRatePct ?? null;
  const baseInputs: OfferScenarioInputs = {
    rent_per_sf_yr: baseOffer.rent_per_sf_yr,
    nnn_per_sf_yr: baseOffer.nnn_per_sf_yr,
    term_months: baseOffer.term_months,
    ti_per_sf: baseOffer.ti_per_sf,
    free_rent_months: baseOffer.free_rent_months,
    escalation_pct: baseOffer.escalation_pct,
    square_feet: sharedSquareFeet,
    commission_rate_pct: sharedCommission,
  };
  const baseEstimates = computeOfferEstimates(baseInputs);
  const proposedEstimates = computeOfferEstimates(proposedInputs);
  const rows: EstimateComparisonRow[] = COMPARISON_ROW_SPECS.map((spec) => {
    const base = baseEstimates[spec.key];
    const proposed = proposedEstimates[spec.key];
    const delta = base.value !== null && proposed.value !== null ? proposed.value - base.value : null;
    return { key: spec.key, label: spec.label, unit: spec.unit, base, proposed, delta };
  });
  const changedTerms = EDITABLE_TERM_LABELS.filter(({ key }) => baseInputs[key] !== proposedInputs[key]).map(
    ({ key, label }) => ({
      label,
      from: formatScenarioField(key, baseInputs[key]),
      to: formatScenarioField(key, proposedInputs[key]),
    }),
  );
  return {
    baseOffer,
    baseInputs,
    proposedInputs,
    baseEstimates,
    proposedEstimates,
    rows,
    changedTerms,
  };
}

function formatSourceDocumentsLine(
  documents: readonly OfferDocumentLink[],
  documentNames?: ReadonlyMap<string, string>,
): string | null {
  if (!documents.length) return null;
  const parts = documents.map((doc) => {
    const name = documentNames?.get(doc.document_id) ?? "Document";
    return `${name} (v${doc.version})`;
  });
  return `Source files: ${parts.join(", ")}`;
}

function buildProposedTermsLines(comparison: CounterofferComparison): string[] {
  const { proposedInputs } = comparison;
  const lines = [
    `- Base rent: ${formatScenarioField("rent_per_sf_yr", proposedInputs.rent_per_sf_yr)}`,
    `- Est. NNN: ${formatScenarioField("nnn_per_sf_yr", proposedInputs.nnn_per_sf_yr)}`,
    `- Term: ${formatScenarioField("term_months", proposedInputs.term_months)}`,
    `- TI allowance: ${formatScenarioField("ti_per_sf", proposedInputs.ti_per_sf)}`,
    `- Free rent: ${formatScenarioField("free_rent_months", proposedInputs.free_rent_months)}`,
    `- Annual escalation: ${formatScenarioField("escalation_pct", proposedInputs.escalation_pct)}`,
  ];
  if (proposedInputs.square_feet !== null) {
    lines.push(`- Assumed size: ${formatScenarioField("square_feet", proposedInputs.square_feet)}`);
  }
  if (proposedInputs.commission_rate_pct !== null) {
    lines.push(`- Commission rate: ${formatScenarioField("commission_rate_pct", proposedInputs.commission_rate_pct)}`);
  }
  return lines;
}

function buildEstimateSummaryLines(comparison: CounterofferComparison): string[] {
  return comparison.rows.map((row) => {
    const value = formatEstimateValue(row.proposed, row.unit);
    if (row.proposed.value === null) {
      return `- ${row.label}: Not stated (needs ${row.proposed.missing.join(", ")})`;
    }
    const deltaText =
      row.delta !== null && Math.abs(row.delta) > 1e-9
        ? ` (${formatSignedDelta(row.delta, row.unit)} vs Round ${comparison.baseOffer.round})`
        : "";
    return `- ${row.label}: ${value}${deltaText}`;
  });
}

export function buildCounterofferNote(
  comparison: CounterofferComparison,
  options?: {
    readonly dealName?: string;
    readonly propertyLabel?: string;
    readonly documentNames?: ReadonlyMap<string, string>;
  },
): CounterofferNotePayload {
  const { baseOffer, proposedInputs } = comparison;
  const headerParts = [
    `Proposed counteroffer (not filed) based on Round ${baseOffer.round}`,
    options?.propertyLabel ? `for ${options.propertyLabel}` : null,
    options?.dealName ? `(${options.dealName})` : null,
  ].filter(Boolean);
  const sourceLine = formatSourceDocumentsLine(baseOffer.documents, options?.documentNames);
  const changeLines = comparison.changedTerms.length
    ? [
        `Changes from filed Round ${baseOffer.round}:`,
        ...comparison.changedTerms.map((item) => `- ${item.label}: ${item.from} -> ${item.to}`),
      ]
    : [`No term changes from filed Round ${baseOffer.round}.`];
  const lines = [
    headerParts.join(" "),
    ...(sourceLine ? [sourceLine] : []),
    "",
    "Proposed terms:",
    ...buildProposedTermsLines(comparison),
    "",
    ...changeLines,
    "",
    "Estimates:",
    ...buildEstimateSummaryLines(comparison),
  ];
  return {
    dealId: baseOffer.deal_id,
    propertyId: baseOffer.property_id,
    baseOfferId: baseOffer.id,
    baseRound: baseOffer.round,
    sourceDocuments: baseOffer.documents,
    proposedTerms: { ...proposedInputs },
    text: lines.join("\n"),
  };
}

export function buildCounterofferEmail(
  comparison: CounterofferComparison,
  options?: {
    readonly dealName?: string;
    readonly propertyLabel?: string;
    readonly documentNames?: ReadonlyMap<string, string>;
  },
): CounterofferEmailPayload {
  const { baseOffer, proposedInputs } = comparison;
  const subjectTarget = options?.propertyLabel ?? options?.dealName ?? "Lease";
  const subject = `Proposed Counteroffer — ${subjectTarget} (Response to Round ${baseOffer.round})`;
  const sourceLine = formatSourceDocumentsLine(baseOffer.documents, options?.documentNames);
  const lines = [
    "Hello,",
    "",
    `Following up on Round ${baseOffer.round}${options?.propertyLabel ? ` for ${options.propertyLabel}` : ""}, here are our proposed counteroffer terms for review:`,
    "",
    "Proposed terms:",
    ...buildProposedTermsLines(comparison),
    ...(comparison.changedTerms.length
      ? [
          "",
          `Changes from Round ${baseOffer.round}:`,
          ...comparison.changedTerms.map((item) => `- ${item.label}: ${item.from} -> ${item.to}`),
        ]
      : []),
    ...(sourceLine ? ["", sourceLine] : []),
    "",
    "Please let us know if these terms work as the basis for the next draft.",
  ];
  return {
    dealId: baseOffer.deal_id,
    propertyId: baseOffer.property_id,
    baseOfferId: baseOffer.id,
    baseRound: baseOffer.round,
    sourceDocuments: baseOffer.documents,
    proposedTerms: { ...proposedInputs },
    subject,
    body: lines.join("\n"),
  };
}
