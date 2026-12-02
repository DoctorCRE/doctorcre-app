// The Clients and Vendors browser model: URL state, session state, payload
// validation and presentation, with no DOM in it.
//
// THIS FILE COUNTS NOTHING AND FILTERS NOTHING. The total, the page window and
// the filtered set are the server's answers; everything here either validates
// them or decides how to say them. That is deliberate — a browser-side count
// would be a second definition of "how many clients match", and the two would
// eventually disagree in front of a partner. The one exception is a vendor
// category: the server answers every vendor in it at once, so its relationship
// counts and filter are over that whole answer (see relationshipCounts).
//
// It also never fills a blank. A missing value reads "Not recorded", never 0,
// never an empty string that reads as "none", and never a guessed label.

import { isLegacyDirectoryRef } from "./routes.js";
import { partnerName } from "./visual-system.js";

const DATASETS = ["clients", "vendors"];
export const DATASET_ROUTE = { clients: "/clients", vendors: "/vendors" };
export const DATASET_LABEL = { clients: "Clients", vendors: "Vendors" };
export const DATASET_SINGULAR = { clients: "Client", vendors: "Vendor" };
export const SOURCE_LABEL = { clients: "Client records", vendors: "Vendor records" };
const API_PREFIX = "/api/v1/business/";
const SCOPES = ["team", "mine"];
const DEFAULT_SCOPE = "team";
const SCOPE_LABEL = { team: "Team", mine: "My work" };
const SORTS = ["name", "recent", "vertical", "deal_type", "last_deal_desc", "last_deal_asc", "territory", "relationship", "status", "owner"];
/** Vendors are ordered by relationship, then name, unless a column heading says otherwise. */
export const defaultSort = (dataset) => dataset === "vendors" ? "relationship" : "name";
export const PAGE_SIZE = 25;
const MAX_PAGE = 200;
export const MAX_QUERY_LENGTH = 80;
const NOT_RECORDED = "Not recorded";
const SIGNED_OUT_CODE = "AUTHENTICATION_REQUIRED";

const VIEWERS = new Set(["joe", "dell"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const FILTER_KEYS = { clients: ["status", "practice_type", "not_set", "national_account"], vendors: ["category", "no_category", "stage", "disposition", "quiet"] };
const SOURCE_FOR = { clients: "client", vendors: "vendor" };

export const LIST_ROW_KEYS = {
  clients: ["id", "ref", "name", "party_kind", "city", "state", "recorded_status", "recorded_status_label",
    "recorded_status_active_pipeline", "recorded_etl_status", "recorded_client_type", "recorded_client_type_label",
    "vertical", "owner_label", "owned_by_viewer", "updated_at"],
  vendors: ["id", "ref", "name", "party_kind", "city", "state", "recorded_category", "recorded_category_label",
    "recorded_stage", "recorded_stage_label", "recorded_disposition", "recorded_disposition_label",
    "relationship_level", "relationship_level_label", "referral_active",
    "is_target", "out_of_market", "last_touch", "owner_label", "owned_by_viewer", "updated_at"],
};

// The engine adds these to vendor rows; an engine without them still answers a valid list.
const NEW_VENDOR_ROW_KEYS = ["categories", "quiet", "quiet_days", "markets", "revision"];

export const RECORD_KEYS = {
  clients: ["id", "ref", "name", "party_kind", "city", "state", "county", "title", "specialty", "npi", "phone",
    "cell", "email", "contact_state", "contact_state_reason", "contact_state_until", "contact_state_cadence",
    "recorded_status", "recorded_status_label", "recorded_status_active_pipeline", "recorded_status_note",
    "recorded_etl_status", "recorded_client_type", "recorded_client_type_label", "vertical", "subtype",
    "acquisition_source", "acquisition_detail", "contact_label", "deal_type_label", "specialty_type_label",
    "possible_duplicate_label", "notes", "owner_label", "owned_by_viewer", "record_version", "created_at", "updated_at"],
  vendors: ["id", "ref", "name", "party_kind", "city", "state", "county", "title", "phone", "cell", "email",
    "contact_state", "contact_state_reason", "contact_state_until", "contact_state_cadence", "recorded_category",
    "recorded_category_label", "recorded_stage", "recorded_stage_label", "recorded_disposition",
    "recorded_disposition_label", "relationship_level", "relationship_level_label",
    "relationship_level_note", "verticals", "territory", "offers", "seeking", "rivalry_group", "originated",
    "referral_active", "is_target", "out_of_market", "last_touch", "intro_notes", "links_label", "owner_label",
    "owned_by_viewer", "record_version", "created_at", "updated_at"],
};

// ------------------------------------------------------------------ URL state

export function datasetForPath(pathname) {
  return DATASETS.find((dataset) => DATASET_ROUTE[dataset] === pathname) || null;
}

export function defaultQuery(dataset) {
  const base = { dataset, scope: DEFAULT_SCOPE, owner: "all", territory: "", q: "", sort: defaultSort(dataset), page: 1, all: "" };
  return dataset === "clients"
    ? { ...base, status: "", practice_type: "", not_set: "", national_account: "", accounts: "" }
    : { ...base, category: "", no_category: "", stage: "", disposition: "", quiet: "", relationship: "" };
}

function readSlug(params, key) {
  const raw = params.get(key) || "";
  return SLUG.test(raw) ? raw : "";
}

function readPage(params) {
  const raw = params.get("page") || "";
  const value = Number(raw);
  return /^[1-9][0-9]{0,3}$/.test(raw) && value <= MAX_PAGE ? value : 1;
}

/**
 * The URL is the view's memory: search text, every filter, the sort, the page
 * and the open record all live in it, which is what makes Back restore a place
 * rather than reload a default. Anything unrecognised is dropped and the URL is
 * rewritten to its canonical form, so what is on screen and what is in the
 * address bar are the same thing.
 */
export function parseViewState(pathname, search) {
  const dataset = datasetForPath(pathname);
  if (!dataset) return null;
  const params = new URLSearchParams(search || "");
  const scope = SCOPES.includes(params.get("scope")) ? params.get("scope") : DEFAULT_SCOPE;
  const sort = SORTS.includes(params.get("sort")) ? params.get("sort") : defaultSort(dataset);
  const rawQuery = (params.get("q") || "").trim().slice(0, MAX_QUERY_LENGTH);
  const query = { ...defaultQuery(dataset), scope, sort, q: rawQuery, page: readPage(params) };
  if (dataset === "clients") {
    query.status = readSlug(params, "status");
    query.practice_type = (params.get("practice_type") || "").trim().slice(0, MAX_QUERY_LENGTH);
    query.not_set = params.get("not_set") === "true" && !query.practice_type ? "true" : "";
    const account = params.get("national_account") || "";
    query.national_account = account === "any" || UUID.test(account) ? account.toLowerCase() : "";
    // The tile per national account, before one is chosen.
    query.accounts = params.get("accounts") === "true" && !query.q && !query.national_account && !query.practice_type && !query.not_set ? "true" : "";
  } else {
    query.category = readSlug(params, "category");
    query.stage = readSlug(params, "stage");
    query.disposition = readSlug(params, "disposition");
    query.quiet = params.get("quiet") === "true" ? "true" : "";
    query.no_category = params.get("no_category") === "true" && !query.category ? "true" : "";
    query.relationship = params.get("relationship") in RELATIONSHIP_WORDS ? params.get("relationship") : "";
    const market = params.get("market");
    if (market === "elsewhere" || market === "no_territory" || UUID.test(market ?? "")) query.market = market.toLowerCase();
  }
  query.all = params.get("all") === "true" ? "true" : "";
  query.owner = ["joe", "dell"].includes(params.get("owner")) ? params.get("owner") : "all";
  query.territory = dataset === "vendors" ? (params.get("territory") || "").slice(0,80) : "";
  const record = params.get("record") ?? (dataset === "vendors" ? params.get("id") : null);
  if (record && (UUID.test(record) || isLegacyDirectoryRef(dataset, record))) {
    return {
      dataset,
      query,
      recordId: UUID.test(record) ? record.toLowerCase() : record,
      recordView: params.get("record-view") === "page" ? "page" : "native",
    };
  }
  const besideRaw = params.get("beside") || "";
  const besideKind = SOURCE_FOR[dataset];
  const besideId = besideRaw.startsWith(`${besideKind}:`) ? besideRaw.slice(besideKind.length + 1) : null;
  if (besideId && UUID.test(besideId)) {
    return { dataset, query, recordId: besideId.toLowerCase(), recordView: "beside" };
  }
  return { dataset, query, recordId: null, recordView: null };
}

function queryPairs(query) {
  const pairs = [];
  if (query.scope !== DEFAULT_SCOPE) pairs.push(["scope", query.scope]);
  if (query.q) pairs.push(["q", query.q]);
  if (query.owner && query.owner !== "all") pairs.push(["owner", query.owner]);
  if (query.territory) pairs.push(["territory", query.territory]);
  for (const key of FILTER_KEYS[query.dataset]) {
    const value = query[key];
    if (value) pairs.push([key, value]);
  }
  if (query.sort !== defaultSort(query.dataset)) pairs.push(["sort", query.sort]);
  if (query.page > 1) pairs.push(["page", String(query.page)]);
  return pairs;
}

/** The address a partner keeps. Defaults are omitted so the common URL stays short. */
export function viewHref(query, recordId = null, { recordView = null } = {}) {
  if (recordId && recordView === "page") {
    const params = new URLSearchParams({ record: recordId, "record-view": "page" });
    return `${DATASET_ROUTE[query.dataset]}?${params.toString()}`;
  }
  const params = new URLSearchParams(queryPairs(query));
  if (query.all) params.set("all", "true");
  if (query.accounts) params.set("accounts", "true");
  // Filtered in the browser over the whole category, so it never reaches the read.
  if (query.relationship) params.set("relationship", query.relationship);
  if (query.market) params.set("market", query.market);
  if (recordId) {
    if (recordView === "beside") params.set("beside", `${SOURCE_FOR[query.dataset]}:${recordId}`);
    else params.set("record", recordId);
  }
  const search = params.toString();
  return `${DATASET_ROUTE[query.dataset]}${search ? `?${search}` : ""}`;
}

/** The read the server answers. `record` is a UI concern and never travels here. */
export function listRequestUrl(query) {
  const params = new URLSearchParams(queryPairs(query));
  // The engine names Not set as an empty practice type.
  if (params.has("not_set")) {
    params.delete("not_set");
    params.set("practice_type", "");
  }
  if (showsTiles(query)) params.set("tiles", "true");
  if (query.markets) params.set("markets", "true");
  params.set("contract", query.dataset === "clients" ? "vendor-directory.v2" : "vendor-directory.v1");
  const search = params.toString();
  return `${API_PREFIX}${query.dataset}${search ? `?${search}` : ""}`;
}

/**
 * Vendors and Clients open on tiles. A search, any filter, All or My work shows the
 * list instead. The vendor summary counts by owner chip, not by the signed-in partner.
 */
export function showsTiles(query) {
  const base = defaultQuery(query.dataset);
  return !query.all && ["scope", "q", "territory", ...FILTER_KEYS[query.dataset]].every((key) => query[key] === base[key]);
}

function summaryRequestUrl(owner) {
  return `${API_PREFIX}vendors/summary${owner && owner !== "all" ? `?owner=${owner}` : ""}`;
}

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const validMarket = (market) => isRecord(market) && typeof market.name === "string" && typeof market.id === "string" && UUID.test(market.id);
const validMarkets = (markets) => Array.isArray(markets) && markets.every(validMarket);
const validMarketCounts = (counts) => validMarkets(counts.markets)
  && counts.markets.every(({ count }) => counted(count)) && counted(counts.elsewhere) && counted(counts.no_territory);
const validCounts = (counts) => isRecord(counts) && Number.isInteger(counts.count) && Number.isInteger(counts.quiet)
  && isRecord(counts.relationship) && Object.keys(RELATIONSHIP_WORDS).every((key) => Number.isInteger(counts.relationship[key]))
  && (!("markets" in counts) || validMarketCounts(counts));

/** Whether an answer is the vendor summary the tiles draw. */
function validSummary(payload) {
  return isRecord(payload) && validCounts(payload.all) && validCounts(payload.no_category)
    && Array.isArray(payload.categories)
    && payload.categories.every((tile) => validCounts(tile) && SLUG.test(tile.slug) && typeof tile.label === "string");
}

/** Vendors read a summary; Clients ride the list read, which carries their tiles. */
export const tilesRequestUrl = (query) => query.dataset === "vendors" ? summaryRequestUrl(query.owner) : listRequestUrl({ ...query, page: 1 });

/** The counts the tiles draw from an answer, or null when the answer is not one. */
export function tilesFrom(dataset, body) {
  if (dataset === "vendors") return validSummary(body) ? body : null;
  return validListPayload(body, dataset) && body.tiles ? body.tiles : null;
}

export function recordRequestUrl(dataset, id, { people = false } = {}) {
  return `${API_PREFIX}${dataset}/${id}?contract=vendor-directory.${dataset === 'clients' || people ? 'v2' : 'v1'}`;
}

export function sameQuery(left, right) {
  if (!left || !right || left.dataset !== right.dataset) return false;
  const keys = ["scope", "owner", "territory", "q", "sort", "page", "all", "accounts", ...FILTER_KEYS[left.dataset]];
  return keys.every((key) => left[key] === right[key]);
}

const TILE_COUNTS = ["total", "open_deal", "past_client", "no_deal_yet"];
const tileCounts = (tile, extra = []) => exactKeys(tile, [...TILE_COUNTS, ...extra])
  && TILE_COUNTS.every((key) => counted(tile[key])) && tile.total === tile.open_deal + tile.past_client + tile.no_deal_yet;

function tilesValid(tiles) {
  return exactKeys(tiles, ["all", "national_accounts", "practice_types", "not_set"])
    && tileCounts(tiles.all) && tileCounts(tiles.not_set)
    && tileCounts(tiles.national_accounts, ["accounts"]) && counted(tiles.national_accounts.accounts)
    && Array.isArray(tiles.practice_types)
    && tiles.practice_types.every((tile) => tileCounts(tile, ["practice_type"]) && typeof tile.practice_type === "string" && tile.practice_type.trim() !== "");
}

export function hasActiveFilters(query) {
  const base = defaultQuery(query.dataset);
  return ["scope", "owner", "territory", "q", "sort", "relationship", "market", ...FILTER_KEYS[query.dataset]].some((key) => query[key] !== base[key]);
}

/** Every national account and its location counts from the grouped engine read, or null when malformed. */
export function accountsFrom(payload) {
  const accounts = isRecord(payload) ? payload.accounts : null;
  const valid = Array.isArray(accounts) && accounts.every((account) => isRecord(account)
    && typeof account.account_client_id === "string" && UUID.test(account.account_client_id)
    && typeof account.account_name === "string"
    && (account.account_owner === null || typeof account.account_owner === "string")
    && tileCounts(account.counts, ["accounts"]) && counted(account.counts.accounts));
  return valid ? accounts.map(({ account_client_id, account_name, account_owner, counts }) =>
    ({ id: account_client_id.toLowerCase(), name: account_name, owner: account_owner, counts })) : null;
}

/** Every national account's locations counted the way the tiles count, for this owner chip. */
export const accountCountsUrl = (owner) =>
  `/api/engine/clients/account-counts${owner && owner !== "all" ? `?owner=${encodeURIComponent(owner)}` : ""}`;

/** The one word the Clients screen uses for a client's state, the same as its tiles and chips. */
export function clientStatusWord(status) {
  if (!status) return null;
  return status === "active_deal" ? "Open deal" : status === "past_client" ? "Past client" : "No deal yet";
}

/** The status chips inside a Clients tile: the engine's status filter and the tile count each one shows. */
export const CLIENT_STATUS_CHIPS = [
  { status: "active_deal", word: "Open deal", count: "open_deal" },
  { status: "past_client", word: "Past client", count: "past_client" },
  { status: "no_deal_yet", word: "No deal yet", count: "no_deal_yet" },
];

/** The Clients tile a list was opened from, or null for a search across every tile. */
export function clientPlace(query, accounts = null) {
  if (query.dataset !== "clients") return null;
  if (query.all) return "All clients";
  if (query.accounts) return "National Accounts";
  if (query.national_account === "any") return "All locations";
  if (query.national_account) return accounts?.find((account) => account.id === query.national_account)?.name ?? "National Accounts";
  if (query.not_set) return "Not set";
  return query.practice_type || null;
}

/** That tile's counts from the tiles answer, so the chips count what the tile counted. */
export function placeCounts(tiles, query, accounts = null) {
  if (query.national_account && query.national_account !== "any")
    return accounts?.find((account) => account.id === query.national_account)?.counts ?? null;
  if (!tiles) return null;
  if (query.all) return tiles.all;
  if (query.national_account) return tiles.national_accounts;
  if (query.not_set) return tiles.not_set;
  const type = query.practice_type.toLowerCase();
  return type ? tiles.practice_types.find((tile) => tile.practice_type.toLowerCase() === type) ?? null : null;
}

/** Visible chips: every narrowing currently applied, each removable on its own. */
export function filterChips(query, facets = {}) {
  const chips = [];
  if (query.owner && query.owner !== 'all') chips.push({ key: 'owner', label: 'Owner', value: query.owner === 'joe' ? 'Joe' : 'Dell', reset: 'all' });
  if (query.territory) chips.push({ key: 'territory', label: 'Territory', value: query.territory, reset: '' });
  if (query.scope === "mine") chips.push({ key: "scope", label: "Scope", value: SCOPE_LABEL.mine, reset: DEFAULT_SCOPE });
  if (query.q) chips.push({ key: "q", label: "Search", value: query.q, reset: "" });
  const labelFor = (list, slug) => (list || []).find((option) => option.slug === slug)?.label || slug;
  if (query.dataset === "clients") {
    // The tile a list was opened from stays visible at every width, and removing it returns to the tiles.
    if (query.all) chips.push({ key: "all", label: "Showing", value: "All clients", reset: "", tile: true });
    if (query.practice_type) chips.push({ key: "practice_type", label: "Practice type", value: query.practice_type, reset: "", tile: true });
    if (query.not_set) chips.push({ key: "not_set", label: "Practice type", value: "Not set", reset: "", tile: true });
    if (query.national_account) chips.push({ key: "national_account", label: "Showing", value: "National account locations", reset: "", tile: true });
  } else {
    if (query.category) chips.push({ key: "category", label: "Category", value: labelFor(facets.categories, query.category), reset: "" });
    if (query.no_category) chips.push({ key: "no_category", label: "Showing", value: "No category", reset: "" });
    if (query.stage) chips.push({ key: "stage", label: "Stage", value: labelFor(facets.stages, query.stage), reset: "" });
    if (query.disposition) chips.push({ key: "disposition", label: "Disposition", value: labelFor(facets.dispositions, query.disposition), reset: "" });
  }
  return chips;
}

// ------------------------------------------------------ navigation intent
//
// Three small decisions the view used to make inline, and got wrong. They are
// here because they are decisions, not drawing: each one is a rule about what
// the reader should experience, and each is now checkable without a browser.

/**
 * Opening, closing or swapping a record leaves the SAME list underneath, so the
 * reader keeps their exact place. Changing the list itself — filter, sort,
 * page, dataset — is a different list and starts at the top.
 */
export function scrollIntent(currentQuery, href) {
  if (!currentQuery) return "top";
  const [pathname, search = ""] = String(href).split("?");
  const parsed = parseViewState(pathname, search);
  return parsed && sameQuery(parsed.query, currentQuery) ? "keep" : "top";
}

/**
 * What the search box should say, or null to leave it alone. A LOCATION change
 * (first load, a link, Back, forward) is authoritative even while the box has
 * focus — otherwise Back restores the chips and rows but leaves stale text in
 * the input. An ordinary repaint is not authoritative and never overwrites a
 * draft someone is still typing.
 */
export function searchBoxValue({ current, query, editing = false, fromLocation = false }) {
  const wanted = query || "";
  if (String(current ?? "") === wanted) return null;
  if (fromLocation) return wanted;
  return editing ? null : wanted;
}

/**
 * Where a Tab inside the phone dialog must land, or null to let the browser
 * move focus itself. Total on purpose: the heading the panel opens on carries
 * `tabindex="-1"`, so it is INSIDE the dialog but is not one of the tab stops,
 * and "inside but not a stop" was the case that fell through to the browser —
 * the very first Shift+Tab after opening then walked out into the background
 * wherever `inert` is not supported, which is the only place this trap matters.
 * Anything inside that is not a stop clamps: back to the last stop, forward to
 * the first, which is also where the heading's own forward Tab already goes.
 */
export function panelTabTarget({ inside, stopIndex, stopCount, shiftKey = false }) {
  if (stopCount === 0) return "title";
  if (!inside) return "first";
  if (stopIndex === -1) return shiftKey ? "last" : "first";
  if (!shiftKey && stopIndex === stopCount - 1) return "first";
  if (shiftKey && stopIndex === 0) return "last";
  return null;
}

// ----------------------------------------------------------- session state
//
// A KNOWN SIGN-OUT IS NOT A FAILED READ. When the server says the session has
// ended, everything this view is holding stops being showable: the list, the
// open record, the remembered answers Back would repaint, and any read still in
// flight. The two sequence numbers are bumped so a reply that left before the
// expiry cannot land after it. Ordinary failures — unreachable, refused filter,
// disagreeing counts, offline — are NOT this, and deliberately keep the
// remembered answers so Back and refresh still work once the trouble passes.

export function createBusinessState() {
  return {
    dataset: null, query: null, recordId: null, facets: {}, signedOut: false,
    list: { key: null, status: "loading", payload: null, code: null, sequence: 0 },
    record: { id: null, status: "idle", payload: null, code: null, sequence: 0 },
    cache: new Map(),
  };
}

/** True only for the answer that means "this session is over". */
export function isSessionExpiry(status, code) {
  return status === 401 || status === "unauthorized" || code === SIGNED_OUT_CODE;
}

/**
 * The whole erasure, in one place: cleared cache, cleared list, cleared record,
 * cleared filter options, and both sequences moved past anything in flight.
 * Returns the replacement state and empties the caller's cache.
 */
export function expireSession(state) {
  if (state.cache instanceof Map) state.cache.clear();
  return {
    ...state,
    signedOut: true,
    facets: {},
    list: { key: null, status: "unauthorized", payload: null, code: SIGNED_OUT_CODE, sequence: state.list.sequence + 1 },
    record: { id: null, status: "unauthorized", payload: null, code: SIGNED_OUT_CODE, sequence: state.record.sequence + 1 },
  };
}

/** A verified answer proves the session is back; nothing else may clear it. */
export function restoreSession(state) {
  return state.signedOut ? { ...state, signedOut: false } : state;
}

/**
 * The only door to a remembered answer. While signed out it opens onto nothing,
 * which is what stops Back and forward from repainting records the reader is no
 * longer entitled to see.
 */
export function cachedPayload(state, key) {
  if (!state || state.signedOut || !(state.cache instanceof Map)) return null;
  return state.cache.get(key) || null;
}

export function rememberPayload(state, key, payload, limit = 8) {
  if (!state || state.signedOut || !(state.cache instanceof Map)) return;
  state.cache.set(key, payload);
  // eslint-disable-next-line no-restricted-syntax -- Cache eviction deletes 1 oldest key per iteration until state.cache.size is at most limit; 0 reads.
  while (state.cache.size > limit) state.cache.delete(state.cache.keys().next().value);
}

// -------------------------------------------------------------- freshness

function iso(value) {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function sourceValid(source, dataset) {
  const keys = ["source", "source_ref", "observed_at", "valid_until", "freshness", "correlation_id", "safe_explanation"];
  return Boolean(source) && typeof source === "object" &&
    Object.keys(source).length === keys.length && keys.every((key) => key in source) &&
    source.source === SOURCE_FOR[dataset] && ["fresh", "stale", "missing", "unknown"].includes(source.freshness) &&
    iso(source.observed_at) && iso(source.valid_until) && Date.parse(source.valid_until) > Date.parse(source.observed_at) &&
    typeof source.correlation_id === "string" && source.correlation_id.length > 0;
}

export function sourceIsFresh(source, dataset, now = () => Date.now()) {
  return sourceValid(source, dataset) && source.freshness === "fresh" && Date.parse(source.valid_until) > now();
}

/** What the read is against the CURRENT clock, not what it claimed when stamped. */
export function displayedFreshness(source, dataset, now = () => Date.now()) {
  if (!sourceValid(source, dataset)) return "unknown";
  if (source.freshness !== "fresh") return source.freshness;
  return Date.parse(source.valid_until) > now() ? "fresh" : "expired";
}

// ------------------------------------------------------------- validation

function exactKeys(value, keys) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).sort().join(",") === keys.slice().sort().join(",");
}

function extendedKeys(value, required, optional) {
  return value && typeof value === 'object' && required.every(k => k in value) && Object.keys(value).every(k => required.includes(k) || optional.includes(k));
}

function counted(value) {
  return Number.isInteger(value) && value >= 0;
}

function facetList(value) {
  return Array.isArray(value) && value.every((option) => option && typeof option.slug === "string" &&
    typeof option.label === "string");
}

function partialValid(value) {
  return value === null || (exactKeys(value, ["kind", "count", "fields", "note"]) &&
    value.kind === "unlabelled_recorded_codes" && counted(value.count) && value.count > 0 &&
    Array.isArray(value.fields) && value.fields.every((field) => typeof field === "string") &&
    typeof value.note === "string");
}

function activeDealsValid(deals) {
  return deals === undefined || (Array.isArray(deals) && deals.every(deal =>
    exactKeys(deal, ["id", "name"]) && typeof deal.id === "string" && UUID.test(deal.id) &&
    typeof deal.name === "string" && deal.name.trim()));
}

const validRevision = revision => revision === undefined || (typeof revision === "string" && revision.length > 0);

function rowValid(row, dataset) {
  return extendedKeys(row, LIST_ROW_KEYS[dataset], dataset === "vendors" ? ["relationship", "vertical", "deal_type", "last_deal_at", "territory", ...NEW_VENDOR_ROW_KEYS] : ["deal_type", "last_deal_at", "active_deals"]) && typeof row.id === "string" && UUID.test(row.id) &&
    typeof row.name === "string" && row.name.length > 0 && validRevision(row.revision) && relationshipValid(row.relationship) && activeDealsValid(row.active_deals) && (row.markets === undefined || validMarkets(row.markets));
}

export function relationshipValid(value) {
  if (value === undefined) return true; // prior directory contract
  const text = v => v === null || typeof v === 'string';
  const date = v => v === null || (typeof v === 'string' && Number.isFinite(Date.parse(v)));
  const count = v => v === null || counted(v);
  if (!exactKeys(value, ['coverage_verified_at','deals_referred','deals_worked','won','lost','first_worked_at','last_contacted_at','last_contact_note','override','recent_entries','introductions','win_rate','computed_tier','formula_version'])) return false;
  if (!['Unrated','Trial','Established','Proven'].includes(value.computed_tier) || value.formula_version !== 'vendor-trust.v1') return false;
  if (![value.coverage_verified_at,value.first_worked_at,value.last_contacted_at].every(date) || !text(value.last_contact_note)) return false;
  if (![value.deals_referred,value.deals_worked,value.won,value.lost].every(count)) return false;
  if (!(value.win_rate === null || (Number.isFinite(value.win_rate) && value.win_rate >= 0 && value.win_rate <= 1))) return false;
  if (value.override !== null && (!exactKeys(value.override,['tier','reason','recorded_by','recorded_at']) || !['Trial','Established','Proven'].includes(value.override.tier) || !['joe','dell'].includes(value.override.recorded_by) || typeof value.override.reason !== 'string' || !value.override.reason.trim() || !date(value.override.recorded_at) || !value.override.recorded_at)) return false;
  return Array.isArray(value.recent_entries) && value.recent_entries.length <= 20 && value.recent_entries.every(entry => exactKeys(entry,['id','kind','when','summary','detail']) && typeof entry.id === 'string' && typeof entry.kind === 'string' && date(entry.when) && typeof entry.summary === 'string' && text(entry.detail)) &&
    Array.isArray(value.introductions) && value.introductions.every(entry => exactKeys(entry,['id','kind','from_name','to_name','note','occurred_at','via_party']) && typeof entry.id === 'string' && ['introduced','intro','intro_received','can_introduce','intro_requested'].includes(entry.kind) && typeof entry.from_name === 'string' && typeof entry.to_name === 'string' && text(entry.note) && date(entry.occurred_at) && text(entry.via_party));
}

/** The echoed query must be the query that was asked, or the answer is not this view's answer. */
export function echoesQuery(payload, query) {
  const echo = payload?.query;
  if (!echo || typeof echo !== "object" || echo.dataset !== query.dataset) return false;
  const searched = query.q ? query.q : null;
  if ((echo.q ?? null) !== searched) return false;
  if (query.markets && (echo.markets !== true || !holdsWholeList(payload) || !payload.rows.every((row) => row.markets))) return false;
  if ((echo.owner || "all") !== (query.owner || "all") || (echo.territory || "") !== (query.territory || "")) return false;
  // An engine that predates relationship order answers the vendor default by name.
  const sorted = echo.sort === query.sort || (query.dataset === "vendors" && query.sort === "relationship" && echo.sort === "name");
  if (echo.scope !== query.scope || !sorted || echo.page !== query.page || echo.page_size !== PAGE_SIZE) return false;
  return FILTER_KEYS[query.dataset].every((key) => {
    const wanted = query[key];
    if (key === "practice_type") return (echo.practice_type ?? null) === (query.not_set ? "" : wanted || null);
    if (key === "not_set") return true;
    if (key === "quiet" || key === "no_category") return (echo[key] === true) === (wanted === "true");
    return (echo[key] ?? null) === (wanted || null);
  });
}

export function validListPayload(payload, dataset) {
  if (!extendedKeys(payload, ["viewer", "dataset", "query", "total", "page", "page_size", "page_count", "out_of_range",
    "rows", "facets", "partial", "recorded_field_note", "source"], dataset === "clients" ? ["tiles"] : [])) return false;
  if ("tiles" in payload && !tilesValid(payload.tiles)) return false;
  if (!VIEWERS.has(payload.viewer) || payload.dataset !== dataset || !sourceValid(payload.source, dataset)) return false;
  if (!counted(payload.total) || !Number.isInteger(payload.page) || payload.page < 1) return false;
  // A vendor category comes whole: one page as large as its total.
  const whole = dataset === "vendors" && payload.page_size === Math.max(payload.total, 1) && payload.page_count === 1;
  const size = payload.page_size;
  if ((size !== PAGE_SIZE && !whole) || !Number.isInteger(payload.page_count) || payload.page_count < 1) return false;
  if (typeof payload.out_of_range !== "boolean" || typeof payload.recorded_field_note !== "string") return false;
  if (!Array.isArray(payload.rows) || payload.rows.length > size) return false;
  if (!payload.rows.every((row) => rowValid(row, dataset))) return false;
  // The page and the total have to be able to coexist: a page of rows that
  // reaches past its own total is a disagreement, not a rounding difference.
  // An empty page past the end is the one honest exception.
  if (payload.rows.length > 0 && (payload.page - 1) * size + payload.rows.length > payload.total) return false;
  if (payload.page_count !== Math.max(1, Math.ceil(payload.total / size))) return false;
  if (payload.out_of_range !== (payload.page > payload.page_count)) return false;
  if (!partialValid(payload.partial)) return false;
  // "N records use codes with no name" is a claim about the rows on screen, so
  // it cannot exceed them. Enforced here rather than trusted from the server:
  // the sentence is rendered by this file and must be true in this file.
  if (payload.partial && payload.partial.count > payload.rows.length) return false;
  const facets = payload.facets;
  if (!facets || typeof facets !== "object") return false;
  return dataset === "clients"
    ? exactKeys(facets, ["statuses", "types"]) && facetList(facets.statuses) && facetList(facets.types)
    : extendedKeys(facets, ["categories", "stages", "dispositions"], ['territories']) && facetList(facets.categories) &&
      facetList(facets.stages) && facetList(facets.dispositions) && (facets.territories === undefined || facetList(facets.territories));
}

function peopleValid(people) {
  const named = value => typeof value === 'string' && value.trim().length > 0;
  const identity = value => typeof value === 'string' && UUID.test(value);
  const nullableText = value => value === null || typeof value === 'string';
  const nullableDate = value => value === null || iso(value);
  return Array.isArray(people) && people.every(person => {
    if (!exactKeys(person, ['company', 'contact', 'office', 'research'])) return false;
    const { company, contact, office, research } = person;
    if (company !== null && (!exactKeys(company, ['id', 'name']) || !identity(company.id) || typeof company.name !== 'string')) return false;
    if (!exactKeys(contact, ['id', 'name', 'email', 'phone', 'cell']) || !identity(contact.id) || !named(contact.name) || ![contact.email, contact.phone, contact.cell].every(nullableText)) return false;
    if (!exactKeys(research, ['status', 'finding_id', 'observed_at', 'expires_on']) || !['not_researched', 'needs_review', 'office_verified'].includes(research.status)) return false;
    if (!(research.finding_id === null || identity(research.finding_id)) || !nullableDate(research.observed_at) || !nullableDate(research.expires_on)) return false;
    if (research.status === 'not_researched' && [research.finding_id, research.observed_at, research.expires_on].some(value => value !== null)) return false;
    if (research.status !== 'not_researched' && (!research.finding_id || !research.observed_at)) return false;
    if (research.status !== 'office_verified') return office === null;
    return exactKeys(office, ['street_address', 'city', 'state', 'finding_id', 'source', 'observed_at', 'expires_on']) &&
      [office.street_address, office.city, office.state, office.source].every(named) &&
      office.finding_id === research.finding_id && office.observed_at === research.observed_at && office.expires_on === research.expires_on;
  });
}

export function validRecordPayload(payload, dataset, id = null, { people = false } = {}) {
  if (!exactKeys(payload, ["viewer", "dataset", "record", "partial", "not_in_this_read", "recorded_field_note", "source"])) return false;
  if (!VIEWERS.has(payload.viewer) || payload.dataset !== dataset || !sourceValid(payload.source, dataset)) return false;
  if (!Array.isArray(payload.not_in_this_read) || !payload.not_in_this_read.every((item) => typeof item === "string")) return false;
  if (typeof payload.recorded_field_note !== "string" || !partialValid(payload.partial)) return false;
  // One record is one record: the same bound as the list, at its smallest size.
  if (payload.partial && payload.partial.count > 1) return false;
  const record = payload.record;
  const withPeople = dataset === 'vendors' && people;
  if (!extendedKeys(record, [...RECORD_KEYS[dataset], ...(withPeople ? ['people'] : [])], ["party_id", ...(dataset === "vendors" ? ["relationship", "loan_programs", "loan_program_details", "revision", "outreach"] : ["deal_type", "last_deal_at", "active_deals", "record_links", "practice_type", "practice_stage"])]) || typeof record.id !== "string" || !UUID.test(record.id)) return false;
  if (record.party_id !== undefined && (typeof record.party_id !== "string" || !UUID.test(record.party_id))) return false;
  if ([record.practice_type, record.practice_stage].some(value => value != null && typeof value !== "string")) return false;
  const programs = record.loan_program_details;
  if (programs != null && (!Number.isSafeInteger(programs.deals_chosen) || !Number.isSafeInteger(programs.deals_closed) ||
    !Array.isArray(programs.programs) || !programs.programs.every(program =>
      typeof program?.loan_program === "string" && Array.isArray(program.terms) && program.terms.every(term =>
        typeof term?.title === "string" && typeof term.item_id === "string" && Number.isInteger(term.version) && Array.isArray(term.sources) &&
        term.sources.every(source => source && (source.locator == null || typeof source.locator === "string")))))) return false;
  if (!activeDealsValid(record.active_deals)) return false;
  if (withPeople && !peopleValid(record.people)) return false;
  if (typeof record.name !== "string" || !record.name) return false;
  if (!validRevision(record.revision) || !relationshipValid(record.relationship) || (record.loan_programs !== undefined && record.loan_programs !== null && (!Array.isArray(record.loan_programs) || !record.loan_programs.every(program => typeof program === 'string')))) return false;
  return id === null || record.id.toLowerCase() === id.toLowerCase() || isLegacyDirectoryRef(dataset, id);
}

// ------------------------------------------------------------ presentation

/** A missing value stays missing. Nothing here turns an absent value into a fact. */
export function recordedValue(value) {
  if (value === null || value === undefined) return { known: false, text: NOT_RECORDED };
  if (typeof value === "boolean") return { known: true, text: value ? "Yes" : "No" };
  if (Array.isArray(value)) return value.length ? { known: true, text: value.join(", ") } : { known: false, text: NOT_RECORDED };
  const text = String(value).trim();
  return text ? { known: true, text } : { known: false, text: NOT_RECORDED };
}

/**
 * A stored code and the name for it are two different facts. When the code is
 * not in the current list of options, the code itself is shown and marked —
 * never renamed, never blanked.
 */
export function recordedCode(code, label) {
  if (code === null || code === undefined || code === "") return { known: false, resolved: false, text: NOT_RECORDED, code: null };
  if (label === null || label === undefined || label === "") return { known: true, resolved: false, text: String(code), code: String(code) };
  return { known: true, resolved: true, text: String(label), code: String(code) };
}

/** People and organisations, said the way a person would say them. */
export function partyKindText(value) {
  if (value === "org") return { known: true, text: "Organisation" };
  if (value === "person") return { known: true, text: "Person" };
  return recordedValue(value);
}

export const RELATIONSHIP_LEVELS = ["prospective", "building", "established", "core"];
export const RELATIONSHIP_WORDS = {
  core: "Core", established: "Established", building: "Building", prospective: "Prospective",
  not_rated: "Not rated", parked: "Parked", avoid: "Avoid",
};

/** Whether a list answer holds every vendor it counts, as a category answers. */
export const holdsWholeList = (payload) => payload.page_count === 1 && payload.rows.length === payload.total;

/** How many vendors of a whole answer hold each relationship, in screen order. */
export function relationshipCounts(rows) {
  const counts = Object.fromEntries(Object.keys(RELATIONSHIP_WORDS).map((key) => [key, 0]));
  for (const row of rows) counts[vendorRelationship(row).key]++;
  return counts;
}

/** A vendor's relationship, from its ruling, level and target flag. A ruling outranks the level. */
export function vendorRelationship(row) {
  const ruling = ["avoid", "parked"].includes(row.recorded_disposition) ? row.recorded_disposition : null;
  const key = ruling ?? RELATIONSHIP_LEVELS[row.relationship_level] ?? "not_rated";
  return { key, word: RELATIONSHIP_WORDS[key], wantToMeet: row.is_target === true && key !== "avoid" };
}

/**
 * The owner shown is the partner written on the record, by first name. It is never what decides
 * whose work this is: that is `owned_by_viewer`, which the server works out
 * from the signed-in account rather than from this text.
 */
export function ownerPresentation(row) {
  const label = recordedValue(partnerName(row?.owner_label));
  return {
    text: label.text,
    known: label.known,
    ownedByViewer: row?.owned_by_viewer === true,
    note: "Owner is shown as written on the record.",
  };
}

export function pageSummary(payload) {
  const total = payload.total;
  const first = total === 0 ? 0 : (payload.page - 1) * PAGE_SIZE + 1;
  const last = (payload.page - 1) * PAGE_SIZE + payload.rows.length;
  return {
    total, page: payload.page, pageCount: payload.page_count,
    from: payload.rows.length ? first : 0, to: last,
    hasPrevious: payload.page > 1,
    hasNext: payload.page < payload.page_count,
    text: total === 0
      ? "0 records"
      : payload.rows.length === 0
        ? `No records on page ${payload.page} · ${total} match this filter`
        : `${first}–${last} of ${total}`,
  };
}

/**
 * Loading, refreshing, not current, empty-because-nothing-exists,
 * empty-because-the-filter-excludes-everything, past-the-last-page, signed out
 * and unavailable are eight different situations and must render as eight
 * different things.
 */
export function listPhase({ status, payload, query, dataset, signedOut = false, now = () => Date.now() }) {
  if (signedOut || status === "unauthorized") return "unauthorized";
  if (status === "error") return "unavailable";
  // Refreshing means an earlier verified answer is still on screen. Without one
  // there is nothing to refresh and this is simply a first read.
  if (!payload || !validListPayload(payload, dataset)) return "loading";
  if (status === "refreshing") return "refreshing";
  if (!sourceIsFresh(payload.source, dataset, now)) return "stale";
  if (payload.out_of_range) return "out-of-range";
  if (payload.total > 0) return "ready";
  return hasActiveFilters(query) ? "empty-no-matches" : "empty-no-records";
}

export function emptyCopy(dataset, phase) {
  const plural = DATASET_LABEL[dataset].toLowerCase();
  if (phase === "empty-no-matches") return `No ${plural} match these filters`;
  if (phase === "out-of-range") return "Nothing on this page";
  return `No ${plural} yet`;
}

const REFUSAL_COPY = {
  AUTHENTICATION_REQUIRED: "Your session has ended. Sign in again to see these records.",
  AUTHORIZATION_REFUSED: "This account is not allowed to see these records.",
  TENANT_SCOPE_REFUSED: "These records are outside this account.",
  QUERY_INVALID: "Choose another filter.",
  RECORD_NOT_FOUND: "This entry is no longer available.",
  VIEWER_OWNER_UNKNOWN: "Your list is temporarily unavailable.",
  FRESHNESS_UNKNOWN: "Updating…",
  DEPENDENCY_UNAVAILABLE: "These records cannot be reached right now.",
  // Not a failure of the read and not a statement about the records: this
  // deployment has not been given access to them yet.
  DEPENDENCY_NOT_PROVISIONED: "This list is temporarily unavailable.",
  // The installed service worker answers an unreachable read with this exact
  // code rather than a cached list, so it is a reachable state here.
  offline: "You are offline.",
  METHOD_NOT_ALLOWED: "This action is unavailable.",
  INTERNAL_ERROR: "Temporarily unavailable",
};

export function refusalCopy(code) {
  return REFUSAL_COPY[code] || REFUSAL_COPY.INTERNAL_ERROR;
}

// -------------------------------------------------------------- detail view

const CLIENT_SECTIONS = [
  { title: "Status and type", fields: [
    ["recorded_status", "Status"],
    ["recorded_status_note", "What this status means"],
    ["recorded_etl_status", "ETL status"],
    ["recorded_client_type", "Client type", "recorded_client_type_label"],
    ["vertical", "Practice type"],
    ["practice_stage", "Practice stage"],
    ["subtype", "Subtype"],
    ["specialty_type_label", "Specialty type"],
    ["deal_type_label", "Deal type"],
  ] },
  { title: "Who they are", fields: [
    ["ref", "Client reference"],
    ["title", "Title"],
    ["specialty", "Specialty"],
    ["npi", "NPI"],
  ] },
  { title: "Where", fields: [
    ["city", "Territory"], ["state", "State"], ["county", "County"],
  ] },
  { title: "Contact", fields: [
    ["contact_label", "Main contact"],
    ["phone", "Phone"], ["cell", "Mobile"], ["email", "Email"],
    ["contact_state", "Contact status"],
    ["contact_state_reason", "Why"],
    ["contact_state_until", "Until"],
    ["contact_state_cadence", "How often to reach out"],
  ] },
  { title: "How it started", fields: [
    ["acquisition_source", "How found"],
    ["acquisition_detail", "Source details"],
    ["possible_duplicate_label", "Possible duplicate"],
  ] },
  { title: "About this record", fields: [
    ["owner_label", "Owner"],
    ["record_version", "Version"],
    ["created_at", "Added"], ["updated_at", "Last updated"],
  ] },
];

const VENDOR_SECTIONS = [
  { title: "Category", fields: [
    ["recorded_category", "Category", "recorded_category_label"],
    ["verticals", "Verticals"],
  ] },
  { title: "Who they are", fields: [
    ["ref", "Vendor reference"], ["title", "Title"],
  ] },
  { title: "Contact", fields: [
    ["phone", "Phone"], ["cell", "Mobile"], ["email", "Email"],
    ["contact_state", "Contact status"],
    ["contact_state_reason", "Why"],
    ["contact_state_until", "Until"],
    ["contact_state_cadence", "How often to reach out"],
  ] },
  { title: "Working together", fields: [
    ["referral_active", "Sending referrals"],
    ["last_touch", "Last touch"],
    ["offers", "What they offer"], ["seeking", "What they are looking for"],
    ["rivalry_group", "Competes with"], ["originated", "Where we met"],
    ["links_label", "Links"],
  ] },
  { title: "Notes", fields: [["intro_notes", "Intro notes"]] },
  { title: "Where", fields: [
    ["city", "City"], ["state", "State"], ["county", "County"], ["territory", "Territory"],
    ["out_of_market", "Out of market"],
  ] },
  { title: "About this record", fields: [
    ["owner_label", "Owner"],
    ["record_version", "Version"],
    ["created_at", "Added"], ["updated_at", "Last updated"],
  ] },
];

export const clientNoteText = value => typeof value === "string"
  ? value.replace(/[ \t]*\((?:[\w .-]+\/)+[\w .-]+\.[a-z0-9]{1,8}\)/gi, "").trim()
  : "";

const HOW_FOUND = new Map([
  ["referral", "Referral"], ["vendor", "Vendor"], ["marketing_post", "Marketing post"],
  ["public_records", "Public records"], ["cold_outreach", "Cold outreach"], ["own_research", "Own research"],
  ["inbound", "Inbound"], ["national_account", "National account or corporate lead"],
  ["existing_relationship", "Existing relationship"], ["event", "Event"], ["not_recorded", "Not recorded"],
  ["old_system", "Old system"], ["agent", "Assistant"],
]);

const CONTACT_STATES = new Map([
  ["active", "Active"], ["nurture", "Nurture"], ["paused", "Paused"], ["do_not_contact", "Do not contact"],
]);

function clientField(key, value) {
  if (typeof value !== "string") return value;
  if (key === "practice_stage") return value.replaceAll("_", " ").replace(/^./, letter => letter.toUpperCase());
  if (key === "acquisition_source") return HOW_FOUND.get(value.trim().toLowerCase()) ?? value;
  if (key === "acquisition_detail" && /^Existing active Salesforce opportunity imported; original acquisition source unavailable\.?$/i.test(value.trim()))
    return "Imported from Salesforce. Original source not recorded.";
  if (key === "phone" || key === "cell") {
    const parts = /^(?:\+?1[ .-]?)?(?:\(([2-9]\d{2})\)|([2-9]\d{2}))[ .-]?([2-9]\d{2})[ .-]?(\d{4})( x\d+)?$/.exec(value);
    if (parts) return `(${parts[1] || parts[2]}) ${parts[3]}-${parts[4]}${parts[5] || ""}`;
  }
  return value;
}

/**
 * The detail panel's whole content, derived once. Every field in the read model
 * appears exactly once, and a field with nothing in it still appears — as
 * "Not recorded", because "we do not know" is information a partner needs.
 */
export function recordSections(dataset, record) {
  const groups = dataset === "clients" ? CLIENT_SECTIONS : VENDOR_SECTIONS;
  return groups.map((group) => ({
    title: group.title,
    fields: group.fields.filter(([key]) => key !== "practice_stage" || Object.hasOwn(record ?? {}, key)).map(([key, label, labelKey]) => {
      // A vendor's card says Contact status only when it is not Active, so it never reads "Active" beside its relationship.
      const value = key === "contact_state" && dataset === "vendors" && record?.[key] === "active" ? null
        : key === "contact_state" ? CONTACT_STATES.get(record?.[key]) ?? record?.[key]
        : key === "owner_label" ? partnerName(record?.[key])
        : key === "recorded_status" && dataset === "clients" ? clientStatusWord(record?.[key])
        : dataset === "clients" ? clientField(key, record?.[key]) : record?.[key];
      const presented = labelKey ? recordedCode(value, record?.[labelKey]) : recordedValue(value);
      return {
        key, label, text: presented.text, known: presented.known,
        resolved: presented.resolved !== false,
        code: presented.code ?? null,
      };
    }),
  }));
}

/** A response is only allowed to paint if no newer read has started since it left. */
export function acceptsResponse(currentSequence, responseSequence) {
  return Number.isInteger(currentSequence) && Number.isInteger(responseSequence) && responseSequence === currentSequence;
}

/** Everything whose rendering can change purely because the clock moved. */
export function freshnessSignature(payload, dataset, now = () => Date.now()) {
  if (!validListPayload(payload, dataset)) return "invalid";
  return [dataset, payload.page, displayedFreshness(payload.source, dataset, now)].join("|");
}
