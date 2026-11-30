import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { chromium } from "./browser-harness.mjs";
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.mjs";

const shots = "out/test-artifacts/vendor-drawer";
await mkdir(shots, { recursive: true });
const vendorId = "00000000-0000-4000-8000-000000000001";
// The old read lists the person under their party id, not the vendor row's id.
const partyId = "00000000-0000-4000-8000-000000000301";

// A person vendor, as production sends one: listed under their own contacts, no deal history yet.
function personVendor(
  url: string,
  contactId: string,
  entries?: {
    id: string;
    kind: string;
    when: string;
    summary: string;
    detail: null;
  }[],
) {
  const payload = directoryFixture(url);
  // The fixture is declared as a loose record; a detail read carries one vendor record.
  const record = payload.record as (Record<string, unknown> & { relationship: object }) | undefined;
  if (!record) return payload;
  const contact = { phone: "(555) 010-0100", cell: "(555) 010-0199", email: "demo.vendor@example.test" };
  Object.assign(record, contact, {
    party_kind: "person",
    name: "Demo Vendor Person",
    territory: "Demo South",
    contact_state: "paused",
    relationship: {
      ...record.relationship,
      ...(entries && { recent_entries: entries }),
      deals_referred: 0,
      deals_worked: 0,
      won: 0,
      lost: 0,
      win_rate: null,
      last_contacted_at: null,
      last_contact_note: null,
    },
    people: [
      {
        company: { id: "00000000-0000-4000-8000-000000000201", name: "Demo Equities" },
        contact: { id: contactId, name: "Demo Vendor Person", ...contact },
        office: null,
        research: { status: "not_researched", finding_id: null, observed_at: null, expires_on: null },
      },
    ],
  });
  return payload;
}

for (const [width, height, read, contactId] of [
  [1280, 800, "next", vendorId],
  [1440, 900, "next", vendorId],
  [390, 844, "next", vendorId],
  [1280, 800, "old", partyId],
] as const)
  test(`a person vendor's card shows each fact once at ${width} on the ${read} read`, async (t) => {
    const server = await startFixtureServer();
    t.after(() => server.stop());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height } });
    await page.route("https://**", (r) => r.abort());
    await page.route("**/api/v1/business/**", (r) => r.fulfill({ json: personVendor(r.request().url(), contactId) }));
    await page.goto(`${server.url}/vendors?all=true&record=${vendorId}`);
    const panel = page.locator("#recordPanel");
    await panel.getByRole("region", { name: "Vendor contacts" }).waitFor();
    await page.screenshot({ path: `${shots}/vendor-drawer-${width}-${read}.png` });
    assert.equal(
      await panel.locator("#recordMeta > :first-child").textContent(),
      "Demo Equities",
      "a person vendor's firm follows the name",
    );
    const drawer = await panel.evaluate((node) => ({
      labels: [...node.querySelectorAll("dt")].map((dt) => dt.textContent?.trim()),
      contactStatus: [...node.querySelectorAll(".record-field")]
        .find((field) => field.querySelector("dt")?.textContent === "Contact status")
        ?.querySelector("dd")?.textContent,
      emptySections: [...node.querySelectorAll(".record-section")].filter((section) => !section.textContent?.trim())
        .length,
      // The next section's top border already closes the contact list.
      closingLine: getComputedStyle(node.querySelector(".vendor-contacts > li:last-child") ?? node).borderBottomWidth,
    }));
    for (const label of ["Territory", "Phone", "Mobile", "Email"])
      assert.equal(drawer.labels.filter((text) => text === label).length, 1, `${label} shows once: ${drawer.labels}`);
    assert.equal(drawer.contactStatus, "Paused", "contact status reads as a plain label");
    assert.equal(drawer.emptySections, 0, "no empty section draws its dividers");
    assert.equal(drawer.closingLine, "0px", "no second divider under the last contact");
  });

test("a vendor card's subtitle joins firm and category on one line and puts Owner on its own", async (t) => {
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  await page.route("https://**", (r) => r.abort());
  await page.route("**/api/v1/business/**", (r) => r.fulfill({ json: personVendor(r.request().url(), vendorId) }));
  await page.goto(`${server.url}/vendors?all=true&record=${vendorId}`);
  await page.locator("#recordPanel").getByRole("region", { name: "Vendor contacts" }).waitFor();
  const meta = await page.evaluate(() =>
    [...document.querySelectorAll("#recordMeta > *")].map((item) => ({
      text: item.textContent?.trim(),
      top: Math.round(item.getBoundingClientRect().top),
      dot: getComputedStyle(item, "::before").content !== "none",
    })),
  );
  assert.deepEqual(
    meta.map(({ text }) => text),
    ["Demo Equities", "Banking", "OwnerJoe"],
  );
  const [firm, category, owner] = meta;
  assert.equal(category?.top, firm?.top, "firm and category share a line");
  assert.deepEqual(
    meta.map(({ dot }) => dot),
    [false, true, false],
    "the dot sits between firm and category only",
  );
  assert.ok(owner && category && owner.top > category.top, "Owner is on its own line");
});

test("a vendor link opens the exact conversation entry", async (t) => {
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("https://**", (r) => r.abort());
  await page.route("**/api/v1/business/**", (r) => r.fulfill({ json: personVendor(r.request().url(), vendorId) }));
  await page.goto(`${server.url}/vendors?record=${vendorId}&email=demo-entry`);
  await page
    .getByText("Original synthetic email: We discussed the new office and the equipment financing options.")
    .waitFor({ timeout: 5000 });
  assert.equal(new URL(page.url()).searchParams.get("email"), "demo-entry");
});

const filedEmail = "00000000-0000-4000-8000-000000000099";
const filedSummary = "Equipment quote sent";
const filedBody = "Synthetic vendor email with the requested equipment quote.";
const filedWhen = "2026-09-30T16:30:00Z";
const earlierBody = "Synthetic vendor email requesting the equipment quote.";

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"]) {
    test(`a filed vendor email reveals earlier text at ${width}×${height} in ${theme}`, async (t) => {
      const server = await startFixtureServer();
      t.after(() => server.stop());
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height } });
      const quoted = `Quoted <strong>equipment list</strong>: ${"demo-equipment-".repeat(32)}`;
      const quoteOnly = "Synthetic follow-up with only quoted text.";
      await page.addInitScript((value) => {
        localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: value }));
      }, theme);
      await page.route("**/api/v1/business/**", (route) =>
        route.fulfill({ json: personVendor(route.request().url(), vendorId) }),
      );
      await page.route(`**/api/engine/vendors/${vendorId}/emails/${filedEmail}`, (route) =>
        route.fulfill({
          json: {
            thread: [
              {
                activity_id: "00000000-0000-4000-8000-000000000098",
                happened_at: "2026-09-29T16:30:00Z",
                body: earlierBody,
                folded: " \n ",
              },
              { activity_id: filedEmail, happened_at: filedWhen, body: filedBody, folded: ` \n${quoted}\n ` },
              {
                activity_id: "00000000-0000-4000-8000-000000000100",
                happened_at: "2026-10-01T16:30:00Z",
                body: "",
                folded: quoteOnly,
              },
            ],
          },
        }),
      );
      await page.goto(`${server.url}/vendors?record=${vendorId}&email=${filedEmail}`);
      const panel = page.locator("#recordPanel");
      await panel.getByText(filedBody, { exact: true }).waitFor({ timeout: 5000 });
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);

      const message = panel.getByRole("article").filter({ hasText: filedBody });
      const toggle = message.getByText("Earlier text", { exact: true });
      const quote = message.getByText(quoted, { exact: true });
      assert.equal(await panel.getByText("Earlier text", { exact: true }).count(), 2);
      assert.equal(await toggle.count(), 1, "the message with quoted text offers a disclosure");
      assert.equal(await quote.isVisible(), false);
      if (width === 390) assert.ok(await toggle.evaluate((node) => node.getBoundingClientRect().height >= 44));
      await toggle.click();
      assert.equal(await quote.isVisible(), true);
      assert.equal(await quote.textContent(), quoted);
      assert.ok(await quote.evaluate((node) => node.scrollWidth <= node.clientWidth));
      assert.ok(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const quotedOnlyMessage = panel.getByRole("article").filter({ hasText: quoteOnly });
      await quotedOnlyMessage.getByText("Earlier text", { exact: true }).click();
      assert.equal(await quotedOnlyMessage.getByText(quoteOnly, { exact: true }).isVisible(), true);
    });
  }
}

for (const scenario of ["recent", "older", "other partner", "missing", "expired session"]) {
  const name =
    scenario === "expired session"
      ? "a vendor link clears the card after session expiry"
      : `a vendor link opens the exact ${scenario} filed email`;
  test(name, async (t) => {
    const server = await startFixtureServer();
    t.after(() => server.stop());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    const recent = scenario === "recent" || scenario === "other partner";
    const entries = Array.from({ length: 20 }, (_, index) => ({
      id: recent && index === 0 ? filedEmail : `00000000-0000-4000-8000-${String(index + 200).padStart(12, "0")}`,
      kind: "email_out",
      when: recent && index === 0 ? filedWhen : "2026-10-01T16:30:00Z",
      summary: recent && index === 0 ? filedSummary : "Another vendor correspondence entry",
      detail: null,
    }));
    await page.route("**/api/v1/business/**", (route) =>
      route.fulfill({ json: personVendor(route.request().url(), vendorId, entries) }),
    );
    const requests: string[] = [];
    const path = `/api/engine/vendors/${vendorId}/emails/${filedEmail}`;
    await page.route("**/api/engine/vendors/*/emails/*", (route) => {
      requests.push(new URL(route.request().url()).pathname);
      if (scenario === "expired session") return route.fulfill({ status: 401, json: { error: "unauthorized" } });
      if (scenario === "missing") return route.fulfill({ status: 404, json: { error: filedBody } });
      return route.fulfill({
        json: {
          thread:
            scenario === "other partner"
              ? []
              : [
                  {
                    activity_id: "00000000-0000-4000-8000-000000000098",
                    sender_name: "Demo Vendor",
                    happened_at: "2026-09-29T16:30:00Z",
                    body: earlierBody,
                    folded: null,
                  },
                  {
                    activity_id: filedEmail,
                    sender_name: "Joe",
                    happened_at: filedWhen,
                    body: filedBody,
                    folded: null,
                  },
                ],
        },
      });
    });
    const parameter = scenario === "older" ? "id" : "record";
    await page.goto(`${server.url}/vendors?${parameter}=${vendorId}&email=${filedEmail}`);
    if (scenario === "expired session") {
      await page.getByRole("heading", { name: "Your session has ended" }).waitFor({ timeout: 5000 });
      assert.equal(await page.getByRole("heading", { name: "Conversations", exact: true }).count(), 0);
      assert.deepEqual(requests, [path]);
      return;
    }
    const section = page
      .locator("#recordPanel section")
      .filter({ has: page.getByRole("heading", { name: "Conversations", exact: true }) });
    const entry = section.locator("details[open]");
    const text =
      scenario === "missing"
        ? "This email couldn't be loaded."
        : scenario === "other partner"
          ? "This email's text isn't in your mailbox."
          : filedBody;
    await entry.getByText(text, { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(
      await entry.locator(":scope > summary").evaluate((summary) => summary === document.activeElement),
      true,
    );
    if (recent) assert.match((await entry.textContent()) ?? "", /Equipment quote sent/);
    if (scenario === "missing" || scenario === "other partner") {
      assert.equal(await page.getByText(filedBody, { exact: true }).count(), 0);
      assert.equal(await page.getByText(earlierBody, { exact: true }).count(), 0);
    } else {
      assert.equal(await entry.getByText(earlierBody, { exact: true }).isVisible(), true);
    }
    assert.deepEqual(requests, [path]);
  });
}
