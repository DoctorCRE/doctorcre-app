import assert from "node:assert/strict";
import type { Locator, Page } from "playwright";

const date = "2026-11-27";
const fact = "Confirm the sample inspection";
const duplicate = "Send the sample plan";
const stamp = "2026-11-25T18:00:00Z";

export function stepItemProgressFixture(stepId: string, firstSuffix = 71) {
  const itemId = (suffix: number) => `00000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
  const firstId = itemId(firstSuffix);
  const secondId = itemId(firstSuffix + 1);
  const datedId = itemId(firstSuffix + 2);
  const itemIds = [firstId, secondId, datedId];
  let version = 3;
  let ended = false;
  let order = [...itemIds];
  const checked = new Set<string>();
  const receipts = new Map<string, { next_step_id: string; item_id: string; change_id: number }>();
  const writes: { item: string; body: { idempotency_key: string; base_version: number; completed: boolean } }[] = [];
  let loseNext = false;
  return {
    path: `/api/engine/next-steps/${stepId}/items/`,
    writes,
    firstId,
    secondId,
    datedId,
    get ended() {
      return ended;
    },
    get version() {
      return version;
    },
    read: () => ({
      step_items: order.map((id) => ({
        id,
        bullet: id === datedId ? { text: fact, date, kind: "call" } : duplicate,
        completed_by_user_id: checked.has(id) ? "00000000-0000-4000-8000-000000000010" : null,
        completed_at: checked.has(id) ? stamp : null,
      })),
      item_progress: { completed: checked.size, total: itemIds.length },
    }),
    crossEdit() {
      version++;
      order = [secondId, firstId, datedId];
    },
    endElsewhere() {
      ended = true;
    },
    loseResponse() {
      loseNext = true;
    },
    save(item: string, body: (typeof writes)[number]["body"]) {
      writes.push({ item, body });
      const receipt = receipts.get(body.idempotency_key);
      if (receipt) return Response.json(receipt);
      if (body.base_version !== version)
        return Response.json({ error: "version_conflict", current_version: version }, { status: 409 });
      if (ended) return Response.json({ error: "step_ended", status: "done" }, { status: 409 });
      assert.ok(itemIds.includes(item));
      if (body.completed) checked.add(item);
      else checked.delete(item);
      const saved = { next_step_id: stepId, item_id: item, change_id: ++version };
      receipts.set(body.idempotency_key, saved);
      if (loseNext) {
        loseNext = false;
        return Response.json({ error: "engine_unavailable" }, { status: 503 });
      }
      return Response.json(saved);
    },
  };
}

export async function verifyStepItemLayout(page: Page, scope: Locator, width: number, theme: string) {
  const checks = scope.getByRole("checkbox", { name: duplicate, exact: true });
  await checks.last().waitFor({ timeout: 2500 });
  assert.equal(await checks.count(), 2);
  await scope.getByText("0 of 3 done", { exact: true }).waitFor();
  await scope.locator(`time[datetime="${date}"]`).waitFor();
  assert.equal(await scope.getByRole("checkbox", { name: new RegExp(fact) }).count(), 1);
  assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  if (width === 390) {
    for (const check of await scope.locator(".step-checklist input").all()) {
      const box = await check.evaluate((input) => input.closest("label")?.getBoundingClientRect().toJSON());
      assert.ok(box?.width >= 44 && box.height >= 44 && box.left >= 0 && box.right <= width);
    }
  }
}

export async function verifyStepItemSaves(
  page: Page,
  scope: Locator,
  fixture: ReturnType<typeof stepItemProgressFixture>,
  finish: () => Promise<void>,
) {
  const checks = scope.getByRole("checkbox", { name: duplicate, exact: true });
  const count = (n: number) => scope.getByText(`${n} of 3 done`, { exact: true }).waitFor({ timeout: 4500 });
  const { firstId, secondId, datedId } = fixture;
  const first = checks.first();
  const second = checks.last();
  const dated = scope.getByRole("checkbox", { name: new RegExp(fact) });
  const attempt = (index: number, item: string, base_version: number, completed: boolean) => {
    const write = fixture.writes[index];
    assert.ok(write, `Expected save attempt ${index + 1}`);
    assert.deepEqual(write, {
      item,
      body: { idempotency_key: write.body.idempotency_key, base_version, completed },
    });
    assert.match(write.body.idempotency_key, /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i);
  };

  fixture.loseResponse();
  await first.click();
  await page.getByText("Could not confirm this item changed. Try again.", { exact: true }).waitFor();
  assert.equal(await first.isChecked(), false);
  attempt(0, firstId, 3, true);
  await first.press("Space");
  await count(1);
  assert.deepEqual(fixture.writes[1], fixture.writes[0]);
  assert.equal(await first.isChecked(), true);
  assert.equal(await second.isChecked(), false);

  await page.reload();
  await count(1);
  assert.equal(await first.isChecked(), true);
  assert.equal(await second.isChecked(), false);

  fixture.crossEdit();
  await second.click();
  await page.getByText("This step changed. Review the latest version.", { exact: true }).waitFor();
  attempt(2, secondId, 4, true);
  assert.equal(await first.isChecked(), false);
  assert.equal(await second.isChecked(), true);

  await second.click();
  await count(0);
  attempt(3, firstId, 5, false);
  await first.click();
  await count(1);
  attempt(4, secondId, 6, true);
  await second.click();
  await count(2);
  attempt(5, firstId, 7, true);
  await dated.click();
  await count(3);
  attempt(6, datedId, 8, true);
  await finish();
}

export async function verifyStepEnded(page: Page, scope: Locator, fixture: ReturnType<typeof stepItemProgressFixture>) {
  fixture.endElsewhere();
  await scope.getByRole("checkbox", { name: duplicate, exact: true }).first().click();
  await page.getByText("This step changed. Review the latest version.", { exact: true }).waitFor({ timeout: 4500 });
  await scope.waitFor({ state: "hidden", timeout: 4500 });
  assert.equal(fixture.writes.length, 1);
  assert.equal(fixture.writes[0]?.item, fixture.firstId);
  assert.equal(fixture.read().item_progress.completed, 0);
}
