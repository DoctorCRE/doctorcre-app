import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { chromium } from "./browser-harness.mjs";
import { routeLeads } from "./leads-browser-fixture.mjs";
import { detail, id } from "./leads-workspace-fixture.mjs";

const leadId = id(1);
const fallback = "Could not copy link. Copy the address from your browser.";

/** Opens a made-up lead drawer on /leads, with clipboard access. */
async function openLeadDrawer(t: TestContext, email?: string) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: "http://localhost" });
  await routeLeads(page);
  const url = `http://localhost/leads?lead=${encodeURIComponent(leadId)}${email ? `&email=${email}` : ""}`;
  await page.goto(url);
  const dialog = page.locator("#leadDetail");
  await dialog.getByRole("heading", { name: "Dr. Example 1" }).waitFor();
  assert.equal(await dialog.evaluate((node: HTMLDialogElement) => node.open), true);
  return { page, dialog, url };
}

test("a lead link opens the exact captured email", async (t) => {
  const { dialog } = await openLeadDrawer(t, id(600));
  await dialog.getByText("Synthetic original email: please show available dental space.").waitFor({ timeout: 5000 });
  assert.equal(await dialog.getByText("Synthetic calendar entry: 2,000 square feet.").isVisible(), false);
});

for (const parameter of ["lead", "id"]) {
  test(`a lead link with ${parameter} opens and focuses older correspondence`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    const occurredAt = "2026-10-01T10:00:00Z";
    const recent = Array.from({ length: 100 }, (_, index) => ({
      id: id(1100 - index),
      kind: "email_out",
      occurred_at: occurredAt,
      summary: "Recent synthetic correspondence",
    }));
    const cursor = { id: id(1001), occurred_at: occurredAt };
    const older = {
      id: id(1000),
      kind: "email_out",
      occurred_at: "2026-09-29T10:00:00Z",
      summary: "Older filed email",
      detail: "Synthetic body of the older filed lead email.",
    };
    const continuations: unknown[] = [];
    await routeLeads(page, {
      getDetail: (row, { correspondence_cursor }) => {
        if (correspondence_cursor) continuations.push(correspondence_cursor);
        return {
          ...detail(row),
          correspondence: correspondence_cursor ? [older] : recent,
          correspondence_page: {
            total: 101,
            has_more: !correspondence_cursor,
            next_cursor: correspondence_cursor ? null : cursor,
          },
        };
      },
    });
    await page.goto(`http://localhost/leads?${parameter}=${leadId}&email=${older.id}`);
    const entry = page.locator("#leadDetail details").filter({ hasText: older.detail });
    await entry.getByText(older.detail, { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(await entry.getAttribute("open"), "");
    assert.equal(await entry.locator("summary").evaluate((summary) => summary === document.activeElement), true);
    assert.deepEqual(continuations, [cursor]);
  });
}

test("Copy link writes the lead URL and shows Link copied", async (t) => {
  const { page, dialog, url } = await openLeadDrawer(t);
  await dialog.getByRole("button", { name: "Copy link", exact: true }).click();
  await dialog.getByRole("status").filter({ hasText: "Link copied" }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), url);
});

test("a refused clipboard shows the fallback inside the open dialog until it closes", async (t) => {
  const { page, dialog } = await openLeadDrawer(t);
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException("blocked", "NotAllowedError"));
  });
  await dialog.getByRole("button", { name: "Copy link", exact: true }).click();
  const status = dialog.locator("#copyLeadStatus");
  await status.waitFor({ state: "visible" });
  assert.equal(await status.textContent(), fallback);
  await dialog.locator("#closeDetail").click();
  await status.waitFor({ state: "hidden" });
});

for (const width of [390, 1440]) {
  test(`Copy link sits beside the close button at ${width}px, even for a long name`, async (t) => {
    const { page, dialog } = await openLeadDrawer(t);
    await page.setViewportSize({ width, height: 900 });
    await dialog.locator("#detailTitle").evaluate((node) => {
      node.textContent = "Dr. Alexandria Montgomery-Featherstonehaugh of the Very Long Named Dental Group";
    });
    const box = async (selector: string) => {
      const found = await dialog.locator(selector).boundingBox();
      assert.ok(found, `${selector} is visible`);
      return found;
    };
    const link = await box("#copyLeadLink");
    const close = await box("#closeDetail");
    const title = await box("#detailTitle");
    assert.ok(link.x + link.width <= close.x + 1, "Copy link ends before the close button");
    assert.ok(close.x - (link.x + link.width) < 24, "no large gap between Copy link and close");
    assert.ok(title.x + title.width <= link.x + 1, "the title stays left of Copy link");
    const fits = await dialog.locator("#copyLeadLink").evaluate((node) => node.scrollWidth <= node.clientWidth);
    assert.equal(fits, true, "label fits its border");
    const fontSize = (selector: string) => dialog.locator(selector).evaluate((node) => getComputedStyle(node).fontSize);
    const sizes = [await fontSize("#copyLeadLink"), await fontSize("#closeDetail")];
    assert.notEqual(sizes[0], sizes[1]);
  });
}
