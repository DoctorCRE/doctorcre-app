import assert from "node:assert/strict";
import test from "node:test";
import { type ActivityPorts, renderLatestActivity, renderOverviewNoteForm } from "../src/ui/deal-activity.ts";
import { dealInvoiceHtml, dealOverviewCatchUpSlotHtml, dealPeople } from "../src/ui/deal-overview-side.ts";

const words = (day: string) => day;
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

test("before the trigger, Invoice says when it goes out and shows no amounts", () => {
  const html = dealInvoiceHtml({ trigger: "lease_signed", triggered_on: null, payments: [] }, words);
  assert.equal(text(html), "Invoice Goes out when the lease is signed Triggered Not yet Sent Not yet Paid Not yet");
  assert.doesNotMatch(html, /\$/);
});

test("once every payment is in, Invoice is one paid line on the last payment's day", () => {
  const invoice = {
    trigger: "purchase_closed" as const,
    triggered_on: "2026-10-01",
    payments: [
      { sent_on: "2026-10-02", paid_on: "2026-11-28" },
      { sent_on: "2026-10-02", paid_on: "2026-11-03" },
    ],
  };
  assert.equal(text(dealInvoiceHtml(invoice, words)), "Invoice Invoice paid on 2026-11-28");
});

test("a deal read without an invoice shows no Invoice tile", () => {
  assert.equal(dealInvoiceHtml(undefined, words), "");
});

test("same-day payments show each date once", () => {
  const sameDay = { sent_on: "2026-11-02", paid_on: "2026-11-20" };
  const invoice = { trigger: "lease_signed" as const, triggered_on: "2026-11-01", payments: [sameDay, sameDay] };
  assert.equal(text(dealInvoiceHtml(invoice, words)), "Invoice Invoice paid on 2026-11-20");
  const sent = {
    ...invoice,
    payments: [
      { ...sameDay, paid_on: null },
      { ...sameDay, paid_on: null },
    ],
  };
  assert.equal(text(dealInvoiceHtml(sent, words)), "Invoice Triggered 2026-11-01 Sent 2026-11-02 Paid Not yet");
});

test("a partly paid deal shows its paid day under Paid, not the paid line", () => {
  const invoice = {
    trigger: "lease_signed" as const,
    triggered_on: "2026-10-01",
    payments: [
      { sent_on: "2026-10-02", paid_on: "2026-10-30" },
      { sent_on: "2026-10-02", paid_on: null },
    ],
  };
  assert.equal(text(dealInvoiceHtml(invoice, words)), "Invoice Triggered 2026-10-01 Sent 2026-10-02 Paid 2026-10-30");
});

test("a deal of no known type names no trigger and still shows the marks", () => {
  const html = dealInvoiceHtml({ trigger: null, triggered_on: null, payments: [] }, words);
  assert.equal(text(html), "Invoice Triggered Not yet Sent Not yet Paid Not yet");
});

test("People lists every party by role in the owner's order, never the partners", () => {
  const parties = [
    { role: "listing_agent", name: "Lee Listing", party_id: "p5" },
    { role: "referring_agent", name: "Rae Referrer", party_id: "p4" },
    { role: "support", name: "Dell", party_id: "p6", actor: "dell" },
    { role: "landlord_rep", name: "Avery Broker", party_id: "p3" },
    { role: "attorney", name: "Example Law", party_id: "p2" },
    { role: "client_contact", name: "Dr. Example", party_id: "p1" },
    { role: "attorney", name: "Example Law", party_id: "p2" },
  ];
  assert.deepEqual(dealPeople({ client_id: "c1", client_name: "Example Clinic" }, parties), [
    { name: "Example Clinic", role: "Client", href: "/clients?record=c1" },
    { name: "Dr. Example", role: "Client contact", href: "/relationships?node=party:p1" },
    { name: "Avery Broker", role: "Landlord's broker", href: "/vendors?record=p3" },
    { name: "Example Law", role: "Attorney", href: "/vendors?record=p2" },
    { name: "Rae Referrer", role: "Referring agent", href: "/relationships?node=party:p4" },
    { name: "Lee Listing", role: "Listing side", href: "/relationships?node=party:p5" },
  ]);
});

test("a person with no party id on the read stays plain text", () => {
  assert.deepEqual(dealPeople({}, [{ role: "referring_agent", name: "Rae Referrer" }]), [
    { name: "Rae Referrer", role: "Referring agent", href: "" },
  ]);
});

test("the deal tour renders its exact sources and keeps stop text as plain text", async () => {
  const { dealTourHtml } = await import("../src/ui/deal-overview-side.ts");
  const deal = "00000000-0000-4000-8000-00000000d150";
  const turn = "00000000-0000-4000-8000-00000000d151";
  const stop = {
    kind: "status" as const,
    text: "Offer <first> & second",
    sources: [
      { ref: { kind: "deal" as const, id: deal }, label: "Exact deal", href: `/deals?deal=${deal}` },
      { ref: { kind: "deal" as const, id: deal }, label: "Invalid source", href: "//example.com" },
    ],
    ask_about_this: { kind: "deal" as const, id: deal, tour_turn_id: turn, tour_stop: "status" as const },
  };
  const html = dealTourHtml({ stops: [stop], rewrite_suggested: true }, "ready");
  assert.match(html, /Current status/);
  assert.match(html, /Offer &lt;first&gt; &amp; second/);
  assert.ok(html.includes(`href="/deals?deal=${deal}"`));
  assert.doesNotMatch(html, /href="\/\/example\.com"/);
  assert.match(html, /Rewrite/);
  assert.match(html, /Ask about this/);
});

test("People keeps both links for distinct parties with the same name and role", () => {
  const parties = ["sample-one", "sample-two"].map((party_id) => ({
    party_id,
    name: "Sample Contact",
    role: "client_contact",
  }));
  assert.deepEqual(
    dealPeople({}, parties).map(({ href }) => href),
    parties.map(({ party_id }) => `/relationships?node=party:${party_id}`),
  );
});

const activityPorts: ActivityPorts = {
  businessDay: (when) => when.toISOString().slice(0, 10),
  compareInstants: (left, right) => right.localeCompare(left),
  escapeText: (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
    ),
  emailSubject: (subject) => (typeof subject === "string" && subject.trim() ? subject.trim() : "No subject"),
  calendarDay: (when) => (typeof when === "string" && /^\d{4}-\d{2}-\d{2}/.test(when) ? when.slice(0, 10) : null),
  changeText: (event) => `Changed ${event.field ?? "deal"}`,
  dateCaption: (day) => day,
  importedHistoryEntries: () => [],
  timelineActor: (actor) => (actor === "joe" ? "Joe" : actor === "dell" ? "Dell" : ""),
  sourceTime: (when) => when.slice(0, 10),
  noteText: (value) => (typeof value === "string" ? value : ""),
};

test("Overview Communication deduplicates before slicing to eight, uses saved summaries, and separates empty from failed", () => {
  const detail = {
    correspondence: [
      {
        kind: "email",
        activity_id: "mail-joe",
        sender_name: "Pat Example",
        subject: "Re: Example floor plan",
        summary: "Pat asked for the floor plan.",
        happened_at: "2026-11-25T16:00:00Z",
      },
      {
        kind: "email",
        activity_id: "mail-joe",
        sender_name: "Pat Example",
        subject: "Re: Example floor plan",
        summary: "Pat asked for the floor plan.",
        happened_at: "2026-11-25T16:00:00Z",
      },
      {
        kind: "email",
        activity_id: "mail-dell",
        sender_name: "Sam Example",
        subject: "Example parking update",
        summary: null,
        happened_at: "2026-11-24T16:00:00Z",
      },
      {
        kind: "meeting",
        activity_id: "meet-1",
        title: "Site walkthrough",
        happened_at: "2026-11-23T18:00:00Z",
      },
    ],
    activities: [
      {
        id: "mail-dell",
        kind: "email",
        summary: "Private foreign body that must not appear",
        occurred_at: "2026-11-24T16:00:00Z",
      },
      {
        id: "meet-1",
        kind: "meeting",
        actor: "joe",
        summary: "Confirmed 2800 sq ft and patio access",
        occurred_at: "2026-11-23T18:00:00Z",
      },
      {
        id: "call-1",
        kind: "call",
        actor: "joe",
        summary: "Landlord confirmed Friday tour",
        occurred_at: "2026-11-23T16:00:00Z",
      },
      {
        id: "call-1",
        kind: "call",
        actor: "joe",
        summary: "Landlord confirmed Friday tour",
        occurred_at: "2026-11-23T16:00:00Z",
      },
    ],
    thread: Array.from({ length: 6 }, (_, index) => ({
      id: `note-${index}`,
      kind: "note",
      text: `Example note ${index}`,
      actor: index % 2 ? "dell" : "joe",
      created_at: `2026-11-${String(22 - index).padStart(2, "0")}T15:00:00Z`,
    })),
  };
  const html = renderLatestActivity(detail, { now: new Date("2026-11-25T17:00:00Z"), ports: activityPorts });
  assert.match(html, /<h2 id="deal-latest-heading">Communication<\/h2>/);
  assert.doesNotMatch(html, /overviewNoteForm/);
  const keys = [...html.matchAll(/data-latest-activity="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(keys, [
    "emails:mail-joe",
    "emails:mail-dell",
    "calls:meet-1",
    "calls:call-1",
    "notes:note-0",
    "notes:note-1",
    "notes:note-2",
    "notes:note-3",
  ]);
  assert.match(html, /Pat asked for the floor plan\./);
  assert.match(html, /Example parking update/);
  assert.match(html, /Confirmed 2800 sq ft and patio access/);
  assert.match(html, /Landlord confirmed Friday tour/);
  assert.doesNotMatch(html, /Private foreign body that must not appear/);

  const noteHtml = renderOverviewNoteForm({ note: "Draft <note>", canNote: true, ports: activityPorts });
  assert.match(noteHtml, /id="overviewNoteForm"/);
  assert.match(noteHtml, /Draft &lt;note&gt;/);

  const empty = renderLatestActivity({ correspondence: [], thread: [] }, { ports: activityPorts });
  assert.match(empty, /No activity yet/);
  assert.doesNotMatch(empty, /data-refresh-detail/);

  const failed = renderLatestActivity({ thread: [] }, { ports: activityPorts });
  assert.doesNotMatch(failed, /No activity yet/);
  assert.match(failed, /data-refresh-detail[^>]*>Retry</);
});

test("Overview reserves the pre-call catch-up slot with exact deal context when empty or mounted", () => {
  const deal = { id: "00000000-0000-4000-8000-00000000d150", name: "Example <Cedar> Dental" };
  const empty = dealOverviewCatchUpSlotHtml(deal, false);
  assert.match(empty, /data-overview-slot="pre-call-catch-up"/);
  assert.match(empty, /data-deal-id="00000000-0000-4000-8000-00000000d150"/);
  assert.match(empty, /data-deal-name="Example &lt;Cedar&gt; Dental"/);
  assert.doesNotMatch(empty, /id="dealCatchUp"/);

  const mounted = dealOverviewCatchUpSlotHtml(deal, true);
  assert.match(mounted, /data-overview-slot="pre-call-catch-up"/);
  assert.match(mounted, /id="dealCatchUp"/);
  assert.match(mounted, /Catch me up/);
});
