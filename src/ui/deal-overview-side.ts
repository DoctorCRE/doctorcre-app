import { z } from "zod";
import { mountDateInput } from "./date-input.ts";
import { refreshWhileVisible } from "./visible-refresh.ts";

// Zod probes dynamic code support when it creates object schemas.
z.config({ jitless: true });

type Payment = { sent_on: string | null; paid_on: string | null };
export type DealInvoice = {
  trigger: "lease_signed" | "purchase_closed" | null;
  triggered_on: string | null;
  payments: Payment[];
};
/** A deal read party: `actor` is set for the partners, who are never listed under People. */
type Party = { role: string; name: string; party_id?: string; actor?: string | null };
export type PeopleDeal = { client_id?: string | null; client_name?: string | null };
type Person = { name: string; role: string; href: string };

const esc = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );
const GOES_OUT = { lease_signed: "the lease is signed", purchase_closed: "the purchase closes" } as const;
const ROLES: Record<string, string> = {
  landlord_rep: "Landlord's broker",
  listing_agent: "Listing side",
  listing_side: "Listing side",
};
// Every role a party plays on a deal that is not a vendor's; anything else is a vendor.
const NOT_VENDOR = [
  "client_contact",
  "referring_agent",
  "listing_agent",
  "listing_side",
  "property_owner",
  "investor",
  "capital_partner",
];

function roleLabel(role: string): string {
  const words = ROLES[role] ?? role.replaceAll("_", " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** People in the owner's order: client, client contact, vendors, referring agent, listing side, then any other party. */
function rank(role: string): number {
  if (role === "client_contact") return 0;
  if (!NOT_VENDOR.includes(role)) return 1;
  if (role === "referring_agent") return 2;
  return role === "listing_agent" || role === "listing_side" ? 3 : 4;
}

/** A vendor opens its vendor record; anyone else opens the relationships card the app uses for a contact. */
function partyHref(place: number, partyId: string | undefined): string {
  if (!partyId) return "";
  const id = encodeURIComponent(partyId);
  return place === 1 ? `/vendors?record=${id}` : `/relationships?node=party:${id}`;
}

export function dealPeople(deal: PeopleDeal, parties: readonly Party[]): Person[] {
  const client = deal.client_name?.trim();
  const people: Person[] = client
    ? [
        {
          name: client,
          role: "Client",
          href: deal.client_id ? `/clients?record=${encodeURIComponent(deal.client_id)}` : "",
        },
      ]
    : [];
  const seen = new Set<string>();
  const listed = parties
    .filter((party) => !party.actor && party.name.trim())
    .map((party, order) => ({ party, order, place: rank(party.role) }))
    .sort((left, right) => left.place - right.place || left.order - right.order);
  for (const { party, place } of listed) {
    const person = {
      name: party.name.trim(),
      role: roleLabel(party.role),
      href: partyHref(place, party.party_id),
    };
    const identity = party.party_id ? `id:${party.party_id}` : `name:${person.name.toLowerCase()}`;
    const key = `${identity}|${party.role}`;
    if (seen.has(key)) continue;
    seen.add(key);
    people.push(person);
  }
  return people;
}

function isParty(value: unknown): value is Party {
  return (
    typeof value === "object" &&
    value !== null &&
    "role" in value &&
    typeof value.role === "string" &&
    "name" in value &&
    typeof value.name === "string"
  );
}

export function dealPeopleHtml(deal: PeopleDeal, parties: unknown): string {
  const rows = dealPeople(deal, Array.isArray(parties) ? parties.filter(isParty) : [])
    .map(({ name, role, href }) => {
      const label = `<span class="deal-person-name">${esc(name)}</span> <span class="deal-person-role">${esc(role)}</span>`;
      return `<li>${href ? `<a href="${esc(href)}">${label}</a>` : label}</li>`;
    })
    .join("");
  return `<section class="deal-side-tile deal-people" aria-labelledby="deal-people-heading"><h2 id="deal-people-heading">People</h2>${
    rows ? `<ul>${rows}</ul>` : "<p>No one recorded on this deal.</p>"
  }</section>`;
}

function isInvoice(value: unknown): value is DealInvoice {
  return typeof value === "object" && value !== null && "payments" in value && Array.isArray(value.payments);
}

/** The three marks, or one line before any happens or once every payment is in. */
export function dealInvoiceHtml(invoice: unknown, dateWords: (day: string) => string): string {
  if (!isInvoice(invoice)) return "";
  const { trigger, triggered_on, payments } = invoice;
  // Payments invoiced or paid on the same day show that day once.
  const days = (key: keyof Payment) =>
    [...new Set(payments.map((payment) => payment[key]).filter((day): day is string => !!day))].sort();
  const paid = days("paid_on");
  const sent = days("sent_on");
  const head = (line: string) =>
    `<section class="deal-side-tile deal-invoice" aria-labelledby="deal-invoice-heading"><h2 id="deal-invoice-heading">Invoice</h2>${line}`;
  if (payments.length && payments.every((payment) => payment.paid_on))
    return `${head(`<p>Invoice paid on ${esc(dateWords(paid.at(-1) ?? ""))}</p>`)}</section>`;
  const waiting = !triggered_on && !sent.length;
  const mark = (label: string, days: string[]) =>
    `<div><dt>${label}</dt>${days.length ? days.map((day) => `<dd>${esc(dateWords(day))}</dd>`).join("") : "<dd>Not yet</dd>"}</div>`;
  const line = waiting && trigger ? `<p>Goes out when ${GOES_OUT[trigger]}</p>` : "";
  return `${head(line)}<dl class="deal-invoice-marks">${mark("Triggered", triggered_on ? [triggered_on] : [])}${mark("Sent", sent)}${mark("Paid", paid)}</dl></section>`;
}

const stopKind = z.enum(["status", "last_offer", "late_work", "look_closely"]);
export const tourStopLabels: Record<z.infer<typeof stopKind>, string> = {
  status: "Current status",
  last_offer: "Last offer",
  late_work: "Late work",
  look_closely: "Look closely",
};
const dealRef = z.object({ kind: z.literal("deal"), id: z.guid() });
export const tourAskContext = dealRef.extend({ tour_turn_id: z.guid(), tour_stop: stopKind });
const tourSource = z.object({ ref: dealRef, label: z.string(), href: z.string() });
const savedTour = z.object({
  turn_id: z.guid(),
  rewrite_suggested: z.boolean(),
  stops: z.array(
    z.object({ kind: stopKind, text: z.string(), sources: z.array(tourSource), ask_about_this: tourAskContext }),
  ),
});
const tourSession = z.object({
  record: z.object({ ref: dealRef }),
  state: z.enum(["not_started", "working", "waiting_on_you", "done"]),
  conversation_id: z.guid().nullable(),
  tour: savedTour.nullable(),
});
type Tour = z.infer<typeof savedTour>;
type TourView = Pick<Tour, "stops" | "rewrite_suggested">;
type TourStatus = "loading" | "ready" | "working" | "failed" | "unavailable";
const tourStatus = {
  loading: "Loading your tour…",
  ready: "",
  failed: "Your tour couldn’t be loaded. Try again.",
  unavailable: "Catch me up is unavailable for this deal.",
};

export function dealTourHtml(tour: TourView | null, status: TourStatus, live = false): string {
  const action = status === "ready" ? (tour ? (tour.rewrite_suggested ? "Rewrite" : "") : "Catch me up") : "";
  const stops = tour?.stops
    .map(({ kind, text, sources, ask_about_this: context }) => {
      const query = new URLSearchParams({
        deal: context.id,
        tour_turn: context.tour_turn_id,
        tour_stop: context.tour_stop,
      });
      if (live) query.set("mode", "live");
      const citations = sources
        .map(
          ({ label, href }) =>
            `<li>${
              href.startsWith("/") && !href.startsWith("//") && !/[\\\s]/.test(href)
                ? `<a href="${esc(href)}">${esc(label)}</a>`
                : esc(label)
            }</li>`,
        )
        .join("");
      return `<li class="deal-tour-stop"><h3>${tourStopLabels[kind]}</h3><p>${esc(text)}</p>
        <ul aria-label="Sources">${citations}</ul><a href="/doc-chats?${esc(query.toString())}">Ask about this</a></li>`;
    })
    .join("");
  return `${action ? `<button type="button" class="btn" data-tour-action>${action}</button>` : ""}
    ${status === "failed" ? '<button type="button" class="btn" data-tour-retry>Retry</button>' : ""}
    ${stops ? `<ol class="deal-tour-stops">${stops}</ol>` : ""}`;
}

export function mountDealCatchUp(
  host: HTMLElement,
  dealId: string,
  request: (path: string, init: RequestInit) => Promise<Response>,
) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const path = `/api/engine/doc/skill-sessions/deal/${encodeURIComponent(dealId)}/catch_me_up`;
  const live = new URLSearchParams(location.search).get("mode") === "live";
  let session: z.infer<typeof tourSession> | undefined;
  let status: TourStatus = "loading";
  let reading = false;
  let writing = false;
  let revision = 0;
  let pending: { idempotency_key: string; rerun: boolean } | undefined;
  let rendered = "";
  const statusLine = document.createElement("p");
  statusLine.setAttribute("role", "status");
  const content = document.createElement("div");
  host.append(statusLine, content);

  function render(next: TourStatus) {
    status = next;
    const tour = session?.tour ?? null;
    const message =
      status === "working" ? (tour ? "Rewriting your tour…" : "Preparing your tour…") : tourStatus[status];
    if (statusLine.textContent !== message) statusLine.textContent = message;
    const html = dealTourHtml(tour, status, live);
    if (html === rendered) return;
    const active = document.activeElement;
    const focused = content.contains(active);
    const href = active?.getAttribute("href");
    rendered = html;
    content.innerHTML = html;
    if (focused) {
      const target = href
        ? [...content.querySelectorAll("a")].find((link) => link.getAttribute("href") === href)
        : null;
      (target ?? content.querySelector("button") ?? host).focus({ preventScroll: true });
    }
  }

  async function load(body?: typeof pending) {
    const response = await request(path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
      ...(body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error("Could not read the deal tour");
    const result = tourSession.parse(await response.json());
    const { record, tour } = result;
    if (
      record.ref.id !== dealId ||
      (tour &&
        (tour.stops.length !== stopKind.options.length ||
          tour.stops.some(
            ({ kind, sources, ask_about_this: ask }, index) =>
              kind !== stopKind.options[index] ||
              ask.id !== dealId ||
              ask.tour_turn_id !== tour.turn_id ||
              ask.tour_stop !== kind ||
              !sources.length ||
              sources.some(({ ref }) => ref.id !== dealId),
          )))
    )
      throw new Error("Deal tour does not match this deal");
    return result;
  }

  function apply(result: Awaited<ReturnType<typeof load>>) {
    if (!result) {
      session = undefined;
      pending = undefined;
      render("unavailable");
      return;
    }
    session = result;
    if (result.state === "working" || (result.tour && !result.tour.rewrite_suggested)) pending = undefined;
    render(result.state === "working" ? "working" : "ready");
  }

  async function refresh() {
    if (signal.aborted || reading || writing || host.closest("[hidden]")) return;
    reading = true;
    const current = revision;
    try {
      const result = await load();
      if (!signal.aborted && current === revision) apply(result);
    } catch {
      if (!signal.aborted && current === revision) render("failed");
    } finally {
      reading = false;
    }
  }

  async function start() {
    if (writing || signal.aborted) return;
    writing = true;
    ++revision;
    pending ??= { idempotency_key: crypto.randomUUID(), rerun: Boolean(session?.conversation_id) };
    render("working");
    try {
      const result = await load(pending);
      if (!signal.aborted) {
        pending = undefined;
        apply(result);
      }
    } catch {
      if (!signal.aborted) render("failed");
    } finally {
      writing = false;
    }
  }

  host.addEventListener(
    "click",
    (event) => {
      if (!(event.target instanceof Element)) return;
      if (event.target.closest("[data-tour-action]")) void start();
      if (event.target.closest("[data-tour-retry]")) void (pending ? start() : refresh());
    },
    { signal },
  );
  render("loading");
  const stop = refreshWhileVisible(
    async () => {
      if (status === "working") await refresh();
    },
    { immediate: false },
  );
  return {
    refresh,
    dispose() {
      stop();
      lifetime.abort();
    },
  };
}

export function mountDealDate(input: HTMLInputElement, label: string, changed?: (raw: string) => void) {
  const doc = input.ownerDocument;
  const host = doc.createElement("fieldset");
  host.className = "deal-date-input field";
  host.disabled = input.disabled;
  let day: string | null | undefined = input.value || null;
  let syncing = false;
  let notify = () => {};
  mountDateInput(host, {
    label,
    value: day,
    required: input.required,
    onChange(value) {
      day = value;
      if (!syncing) notify();
    },
  });
  host.querySelector('[role="group"]')?.classList.add("field-row");
  for (const chip of host.querySelectorAll("button")) chip.classList.add("secondary");
  const field = host.querySelector('input[type="text"]');
  if (!(field instanceof HTMLInputElement)) throw new Error("Date input unavailable");
  if (changed) notify = () => changed(field.value);
  field.id = input.id;
  field.name = input.name;
  field.disabled = input.disabled;
  if (input.min) {
    field.min = input.min;
    const calendar = host.querySelector('input[type="date"]');
    if (calendar instanceof HTMLInputElement) calendar.min = input.min;
  }
  field.defaultValue = input.defaultValue;
  field.value = input.value;
  if (input.dataset.detailFocus) field.dataset.detailFocus = input.dataset.detailFocus;
  const labels = Array.from(input.labels ?? []);
  (labels.find((node) => node.contains(input)) ?? input).replaceWith(host);
  for (const node of labels) node.remove();
  return {
    field,
    get day() {
      return day;
    },
    setValue(raw: string) {
      syncing = true;
      try {
        field.value = raw;
        field.dispatchEvent(new Event("input"));
      } finally {
        syncing = false;
      }
    },
    setDisabled(disabled: boolean) {
      host.disabled = disabled;
    },
  };
}
