import { ensureBrowserAssets } from './browser-assets.ts';
await ensureBrowserAssets();
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
const { mountLeadsWorkspace } = await import("../js/leads-workspace-app.js");

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("QA-009 thread controls are disabled until a conversation is selected", async () => {
  const js = await read("js/conversations.js");
  const body = js.slice(js.indexOf("function renderAccess()"), js.indexOf("function renderList()"));
  assert.match(body, /for \(const id of \["renameInput", ?"renameSave", ?"pinToggle", ?"archiveToggle"\]\) \$\(id\)\.disabled = !header;/);
});

test("QA-016 the leads sign-in link returns to the current page, query included", async () => {
  const dom = new JSDOM(await read("leads.html"), { url: "https://example.test/leads?mode=live&stage=engaged", pretendToBeVisual: true });
  const w = dom.window, d = w.document;
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { this.open = false; };
  const denied = () => Object.assign(new Error("Sign-in required"), { code: "not_authenticated", status: 401 });
  const client = { getActor: async () => { throw denied(); }, getWorkspace: async () => { throw denied(); } };
  const app = mountLeadsWorkspace(d, client, { mapFactory: async () => ({ update() {}, dispose() {} }) });
  await app.refresh();
  try {
    const link = d.querySelector("#leadBoardError a");
    assert.ok(link, "a Sign in link is offered");
    assert.equal(link.getAttribute("href"), `/auth/login?return_to=${encodeURIComponent("/leads?mode=live&stage=engaged")}`);
  } finally { app.dispose(); dom.window.close(); }
});
