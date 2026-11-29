import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const bundle = await build({
  stdin: {
    contents:
      "export {destinations} from './src/ui/quick-switcher'; export {fixtureInboxRpc} from './src/ui/home/fixture';",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
});
assert.ok(bundle.outputFiles[0]);
type Sources = { board?: unknown; network?: unknown; inbox?: unknown };
const {
  destinations,
  fixtureInboxRpc,
}: {
  destinations: (sources: Sources) => { items: { kind: string; label: string; href: string }[] };
  fixtureInboxRpc: () => (name: string, args: unknown) => Promise<unknown>;
} = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`);

const labels = (sources: Sources, kind: string) =>
  destinations(sources)
    .items.filter((item) => item.kind === kind)
    .map((item) => item.label);

test("a board task reads what to do and its deal, never the name twice", () => {
  const board = {
    deals: [
      {
        id: "deal-1",
        name: "Example Clinic Move",
        open_actions: [
          { id: "a1", item_id: "next_action:a1", description: "Send the floor plan" },
          { id: "a2", item_id: "next_action:a2", description: "example clinic move" },
          { id: "a3", item_id: "next_action:a3", description: "Call Example Clinic Move about the plans" },
        ],
      },
    ],
  };
  assert.deepEqual(labels({ board }, "Task"), [
    "Send the floor plan · Example Clinic Move",
    "example clinic move",
    "Call Example Clinic Move about the plans",
  ]);
});

test("a Home task whose title is its record name shows the name once", async () => {
  const inbox: unknown = await fixtureInboxRpc()("read-home-inbox-v5", {});
  assert.ok(typeof inbox === "object" && inbox !== null && "items" in inbox && Array.isArray(inbox.items));
  const [first, second] = inbox.items;
  inbox.items = [
    { ...first, title: "Dr. Example Person", context_label: "Dr. Example Person" },
    { ...second, title: "Call the office", context_label: "Dr. Example Person" },
  ];
  assert.deepEqual(labels({ inbox }, "Task"), ["Dr. Example Person", "Call the office · Dr. Example Person"]);
});

test("stored task labels show a repeated record name once", async () => {
  const board = {
    deals: [
      {
        id: "deal-1",
        name: "Example Clinic",
        open_actions: [
          { id: "a1", item_id: "next_action:a1", description: "Example Clinic · Example Clinic" },
          { id: "a2", item_id: "next_action:a2", description: "Call Example Clinic about the tour · Example Clinic" },
        ],
      },
    ],
  };
  const inbox: unknown = await fixtureInboxRpc()("read-home-inbox-v5", {});
  assert.ok(typeof inbox === "object" && inbox !== null && "items" in inbox && Array.isArray(inbox.items));
  const [first] = inbox.items;
  inbox.items = [{ ...first, title: "Example Office · example  office", context_label: "Example Office" }];
  assert.deepEqual(labels({ board, inbox }, "Task"), [
    "Example Clinic",
    "Call Example Clinic about the tour",
    "Example Office",
  ]);
});

test("task labels preserve repeated actions in order", async () => {
  const title = "Before the tour · Confirm access · After the tour · Confirm access";
  const board = {
    deals: [
      {
        id: "deal-1",
        name: "Example Clinic",
        open_actions: [
          { id: "a1", item_id: "next_action:a1", description: title },
          { id: "a2", item_id: "next_action:a2", description: "Confirm access · Example Clinic · Example Clinic" },
        ],
      },
    ],
  };
  const inbox: unknown = await fixtureInboxRpc()("read-home-inbox-v5", {});
  assert.ok(typeof inbox === "object" && inbox !== null && "items" in inbox && Array.isArray(inbox.items));
  const [first, second] = inbox.items;
  inbox.items = [
    { ...first, title, context_label: null },
    { ...second, title, context_label: "Example Office" },
  ];
  assert.deepEqual(labels({ board, inbox }, "Task"), [
    "Before the tour · Confirm access · After the tour · Confirm access · Example Clinic",
    "Confirm access · Example Clinic",
    "Before the tour · Confirm access · After the tour · Confirm access",
    "Before the tour · Confirm access · After the tour · Confirm access · Example Office",
  ]);
});

test("one party keeps its linked record and separate same-name parties show context", () => {
  const node = (id: string, name: string, kind: string, territory: string | null) => ({
    id: `party:${id}`,
    record_id: id,
    name,
    kind,
    territory,
    contact_state: "active",
  });
  const network = {
    nodes: [
      node("p1", "Dr. Example Person", "contact", "Springfield"),
      { ...node("p1", "Dr. Example Person", "client", "Region One"), city: "Springfield" },
      { ...node("p2", "dr. example person", "lead", null), company_name: "Example Practice" },
      node("p3", "Example Vendor Co", "vendor", "Shelbyville"),
      node("p3", "Example Vendor Co", "vendor", "Shelbyville"),
      node("p4", "Dr. Example Person", "contact", "Capital City"),
      { ...node("p5", "Dr. Example Person", "contact", "Ogdenville"), contact_state: "retired" },
    ],
  };
  assert.deepEqual(labels({ network }, "Contact"), [
    "Dr. Example Person · Springfield, Client",
    "dr. example person · Example Practice, Lead",
    "Example Vendor Co",
    "Dr. Example Person · Capital City",
  ]);
});

test("same-name leads retain identifying context from their contact rows and open their lead records", () => {
  const network = {
    nodes: [
      { id: "party:sample-one", name: "Sam Example", kind: "lead", record_id: "lead-1", territory: "Region One" },
      { id: "party:sample-one", name: "Sam Example", kind: "contact", city: "Springfield" },
      { id: "party:sample-two", name: "Sam Example", kind: "contact", company_name: "Example Practice" },
      { id: "party:sample-two", name: "Sam Example", kind: "lead", record_id: "lead-2", city: null },
    ],
  };
  assert.deepEqual(
    destinations({ network }).items.map(({ label, href }) => ({ label, href })),
    [
      { label: "Sam Example · Springfield, Lead", href: "/leads?lead=lead-1" },
      { label: "Sam Example · Example Practice, Lead", href: "/leads?lead=lead-2" },
    ],
  );
});

test("legacy Enrich tasks are hidden from both task feeds", async () => {
  const board = {
    deals: [
      {
        id: "deal-1",
        name: "Example Clinic",
        open_actions: [
          { id: "a1", item_id: "next_action:a1", description: "Enrich: confirm the referral history" },
          { id: "a2", item_id: "next_action:a2", description: "Send the lease" },
        ],
      },
    ],
  };
  const inbox: unknown = await fixtureInboxRpc()("read-home-inbox-v5", {});
  assert.ok(typeof inbox === "object" && inbox !== null && "items" in inbox && Array.isArray(inbox.items));
  const [first, second] = inbox.items;
  inbox.items = [
    { ...first, title: "Enrich: confirm the employer" },
    { ...second, title: "Ask about the Enrich program", context_label: "Example Office" },
  ];
  assert.deepEqual(labels({ board, inbox }, "Task"), [
    "Send the lease · Example Clinic",
    "Ask about the Enrich program · Example Office",
  ]);
});

test("same-name contacts without territories show their company or city", () => {
  const network = {
    nodes: [
      { id: "party:one", name: "Alex Example", kind: "contact", company_name: "Example Group" },
      { id: "party:two", name: "Alex Example", kind: "contact", city: "Springfield" },
    ],
  };
  assert.deepEqual(labels({ network }, "Contact"), ["Alex Example · Example Group", "Alex Example · Springfield"]);
});

test("network nodes for the same record appear once", () => {
  const network = {
    nodes: [
      { id: "node:one", record_id: "person-1", name: "Alex Example", kind: "contact" },
      { id: "node:two", record_id: "person-1", name: "Alex Example", kind: "contact" },
    ],
  };
  assert.deepEqual(labels({ network }, "Contact"), ["Alex Example"]);
});

test("same-name contacts without details show where they open", () => {
  const network = {
    nodes: [
      { id: "one", name: "Alex Example", kind: "contact" },
      { id: "two", name: "Alex Example", kind: "lead", record_id: "lead-2" },
    ],
  };
  assert.deepEqual(labels({ network }, "Contact"), ["Alex Example · in Relationships", "Alex Example · Lead"]);
});

test("same-name contacts with indistinguishable details get stable positions", () => {
  for (const city of [undefined, "Springfield"]) {
    const nodes = ["party:b", "party:a"].map((id) => ({ id, name: "Alex Example", kind: "contact", city }));
    const results = (rows: typeof nodes) =>
      Object.fromEntries(destinations({ network: { nodes: rows } }).items.map(({ href, label }) => [href, label]));
    const expected = {
      "/relationships?node=party%3Aa": "Alex Example · 1 of 2 with this name",
      "/relationships?node=party%3Ab": "Alex Example · 2 of 2 with this name",
    };
    assert.deepEqual(results(nodes), expected);
    assert.deepEqual(results(nodes.toReversed()), expected);
  }
});

test("a vendor and a lead with the same table-local ID open separate records", () => {
  const network = {
    nodes: [
      { id: "party:example-vendor", name: "Example Supply", kind: "vendor", record_id: "shared-id" },
      { id: "party:example-lead", name: "Example Practice", kind: "lead", record_id: "shared-id" },
    ],
  };
  assert.deepEqual(
    destinations({ network }).items.map(({ label, href }) => ({ label, href })),
    [
      { label: "Example Supply", href: "/vendors?record=shared-id" },
      { label: "Example Practice", href: "/leads?lead=shared-id" },
    ],
  );
});

test("a full network does not repeatedly compare earlier party identities", () => {
  const size = 5000;
  const nodes = Array.from({ length: size }, (_, index) => ({
    id: `party:sample-${index}`,
    name: `Example Contact ${index}`,
    kind: "contact",
  }));
  const includes = Array.prototype.includes;
  let comparisons = 0;
  Array.prototype.includes = function (this: unknown[], value: unknown, fromIndex?: number) {
    if (typeof value === "string" && value.startsWith("party:sample-")) comparisons += this.length;
    return includes.call(this, value, fromIndex);
  };
  try {
    assert.equal(destinations({ network: { nodes } }).items.length, size);
  } finally {
    Array.prototype.includes = includes;
  }
  assert.ok(comparisons <= size, `Compared party identities ${comparisons} times for ${size} nodes`);
});
