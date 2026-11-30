import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium, componentDocument } from "./browser-harness.mjs";

const fixture = `
  import { mountSignIns } from "./src/ui/sign-ins.ts";
  const host = document.querySelector("main");
  const signIns = mountSignIns(host, {
    request: (path, init) => fetch(path, {
      ...init,
      headers: init.method === "POST" ? { "x-carr-csrf": "synthetic-write-proof" } : {},
    }),
    signOutCurrent: () => document.body.dataset.currentSignout = "requested",
  });
  host.addEventListener("dispose", signIns.dispose, { once: true });
`;
const desktop = {
  id: "current",
  label: "Chrome on Mac",
  last_seen_at: "2026-11-29T13:00:00Z",
  signed_in_at: "2026-11-20T13:00:00Z",
  current: true,
};
const phone = {
  id: "phone/opaque",
  label: "Safari on iPhone",
  last_seen_at: "2026-11-28T13:00:00Z",
  signed_in_at: "2026-11-21T13:00:00Z",
  current: false,
};
const tablet = {
  id: "tablet",
  label: "Safari on iPad",
  last_seen_at: null,
  signed_in_at: "2026-11-19T13:00:00Z",
  current: false,
};

for (const [width, colorScheme] of [
  [390, "light"],
  [390, "dark"],
  [1440, "light"],
  [1440, "dark"],
] as const) {
  test(`Sign-ins confirms exact revocations and recovers from refusal at ${width}px in ${colorScheme}`, async (t) => {
    const built = await build({
      stdin: { contents: fixture, resolveDir: process.cwd() },
      bundle: true,
      write: false,
      format: "iife",
    });
    const script = built.outputFiles[0]?.text;
    assert.ok(script);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      colorScheme,
      timezoneId: "America/Chicago",
    });
    await componentDocument(page, "http://localhost", {
      dispose: async (page) => {
        await page.locator("main").dispatchEvent("dispose");
      },
      html: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main></main>',
    });
    const writes: string[] = [];
    let sessions = [tablet, phone, desktop];
    let reads = 0;
    const refusals = [503, 403].map((status) => ({ status, ...Promise.withResolvers<void>() }));
    await page.route("**/auth/sessions**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === "/auth/sessions" && request.method() === "GET") {
        reads++;
        return route.fulfill({ json: { sessions } });
      }
      assert.equal(request.method(), "POST");
      assert.equal(request.headers()["x-carr-csrf"], "synthetic-write-proof");
      writes.push(path);
      const refusal = refusals[writes.length - 1];
      if (refusal) {
        await refusal.promise;
        return route.fulfill({ status: refusal.status });
      }
      if (path === "/auth/sessions/revoke-others") sessions = sessions.filter((row) => row.current);
      else sessions = sessions.filter((row) => path !== `/auth/sessions/${encodeURIComponent(row.id)}/revoke`);
      return route.fulfill({ status: 204 });
    });
    await page.addScriptTag({ content: script });
    const list = page.getByRole("list", { name: "Active sign-ins" });
    const row = (label: string) => list.getByRole("listitem").filter({ hasText: label });
    const phoneRow = row(phone.label);
    const revokePhone = phoneRow.getByRole("button", { name: "Sign out" });
    await revokePhone.waitFor();
    assert.deepEqual(await list.locator("strong").allTextContents(), [desktop.label, phone.label, tablet.label]);
    assert.match((await row(desktop.label).textContent()) ?? "", /This device/);
    assert.match((await row(tablet.label).textContent()) ?? "", /Last used unknown/);
    assert.equal(await phoneRow.locator("time").getAttribute("datetime"), phone.last_seen_at);

    if (width === 390) await revokePhone.tap();
    else await revokePhone.click();
    const confirm = page.getByRole("dialog");
    assert.match((await confirm.textContent()) ?? "", /Sign out of Safari on iPhone\?/);
    await page.keyboard.press("Escape");
    await page.locator("dialog").waitFor({ state: "detached" });
    assert.deepEqual(writes, []);
    assert.equal(await revokePhone.evaluate((node) => node === document.activeElement), true);

    const signInsHasFocus = () => page.locator("main").evaluate((node) => node.contains(document.activeElement));
    const recoveryFocus = [];
    for (const { status, resolve } of refusals) {
      await revokePhone.press("Enter");
      const pendingWrite = page.waitForRequest("**/auth/sessions/*/revoke");
      await confirm.getByRole("button", { name: "Sign out", exact: true }).press("Enter");
      await pendingWrite;
      const focusWhileRevoking = await signInsHasFocus();
      resolve();
      await page.getByText("Couldn't sign out.").waitFor();
      assert.equal(await phoneRow.isVisible(), true);
      const refresh = page.getByRole("button", { name: "Refresh" });
      const refreshFocused = await refresh.evaluate((node) => node === document.activeElement);
      await refresh.press("Enter");
      await revokePhone.and(page.locator(":enabled")).waitFor();
      recoveryFocus.push({ status, focusWhileRevoking, refreshFocused, focusAfterRefresh: await signInsHasFocus() });
    }
    assert.deepEqual(recoveryFocus, [
      { status: 503, focusWhileRevoking: true, refreshFocused: true, focusAfterRefresh: true },
      { status: 403, focusWhileRevoking: true, refreshFocused: true, focusAfterRefresh: true },
    ]);
    assert.equal(reads, 3);

    await revokePhone.click();
    await confirm.getByRole("button", { name: "Sign out", exact: true }).click();
    await phoneRow.waitFor({ state: "detached" });
    assert.equal(await row(tablet.label).isVisible(), true);
    assert.deepEqual(writes, [
      "/auth/sessions/phone%2Fopaque/revoke",
      "/auth/sessions/phone%2Fopaque/revoke",
      "/auth/sessions/phone%2Fopaque/revoke",
    ]);

    const others = page.getByRole("button", { name: "Sign out everywhere else" });
    await others.click();
    assert.match((await confirm.textContent()) ?? "", /Sign out of 1 other device\?/);
    await confirm.getByRole("button", { name: "Sign out", exact: true }).click();
    await others.waitFor({ state: "hidden" });
    assert.deepEqual(await list.locator("strong").allTextContents(), [desktop.label]);
    assert.equal(writes.at(-1), "/auth/sessions/revoke-others");
    await row(desktop.label).getByRole("button", { name: "Sign out", exact: true }).click();
    assert.equal(await page.locator("body").getAttribute("data-current-signout"), "requested");
    assert.equal(writes.length, 4, "the existing current-session flow owns its write");
  });
}
