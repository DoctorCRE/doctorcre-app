import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import { buildArtifact } from "../scripts/artifact.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { uiBundle } from "../scripts/ui-bundle.mjs";
import type { DocumentClauseContext, TextRequest } from "../src/ui/deal-document-text.ts";
import { chromium, componentDocument } from "./browser-harness.mjs";
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = async (name: string) =>
  JSON.parse(await readFile(new URL(`./fixtures/deal-document-text/${name}.json`, import.meta.url), "utf8"));
const produced = await read("produced");
const source = {
  id: produced.attachment_id,
  display_name: "Synthetic Lease <exact>.pdf",
  document_type: "application/pdf",
  page_count: 2,
  content_hash: produced.content_hash,
  stored_at: "2026-01-01T00:00:00Z",
};
async function resolve(page: Page, value: unknown) {
  await page.evaluate((value) => window.textTest.resolve(value), value);
}
async function settle(page: Page) {
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
}

test("viewer lifecycle and request identity transitions", async (t) => {
  const artifact = temporaryDirectory("doctorcre-text-", t);
  await buildArtifact({ root, outDir: artifact, commit: "1".repeat(40) });
  const server = await startFixtureServer({ env: { DOCTORCRE_FIXTURE_ROOT: `${artifact}/site` } });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  async function setup(hash = source.content_hash) {
    const page = await browser.newPage();
    await componentDocument(page, server.url, {
      headers: { "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'" },
      html: '<!doctype html><html lang="en"><title>Document text fixture</title><meta name="viewport" content="width=device-width,initial-scale=1"><body><main></main></body></html>',
      dispose: (page) => page.evaluate(() => window.textTest?.dispose()),
    });
    await page.evaluate(
      async ({ source, deal }) => {
        const path = "/js/ui-deal-documents.generated.js";
        const { mountDealDocuments } = await import(path);
        const target = document.querySelector("main");
        const pending: { resolve(value: unknown): void; reject(value: unknown): void }[] = [];
        const requests: TextRequest[] = [],
          signals: AbortSignal[] = [];
        const panel = mountDealDocuments(target, {
          dealId: deal,
          client: {
            async listDealDocuments() {
              return {
                ok: true,
                schema_version: "deal-documents.v1",
                documents: [
                  source,
                  { ...source, id: "00000000-0000-4000-8000-000000000099", display_name: "Second LOI.pdf" },
                ],
                has_more: false,
                next_cursor: null,
              };
            },
            readDealDocumentText(args: TextRequest, { signal }: { signal: AbortSignal }) {
              requests.push(args);
              signals.push(signal);
              return new Promise((resolve, reject) => pending.push({ resolve, reject }));
            },
          },
        });
        window.textTest = {
          requests,
          signals,
          resolveAt(index, value) {
            pending.splice(index, 1)[0]?.resolve(value);
          },
          rejectAt(index, value) {
            pending.splice(index, 1)[0]?.reject(value);
          },
          resolve(value) {
            pending.shift()?.resolve(value);
          },
          reject(value) {
            pending.shift()?.reject(value);
          },
          dispose() {
            panel.dispose();
          },
        };
      },
      { source: { ...source, content_hash: hash }, deal: produced.deal_id },
    );
    await page.getByRole("button", { name: `Open text for ${source.display_name}`, exact: true }).waitFor();
    return page;
  }
  async function open(page: Page) {
    await page.getByRole("button", { name: `Open text for ${source.display_name}`, exact: true }).click();
    await page.getByText("Loading document text…", { exact: true }).waitFor();
  }
  await t.test("Open Produced Navigate and Close preserve exact source addresses", async () => {
    const page = await setup();
    try {
      await open(page);
      await resolve(page, produced);
      await page.locator('[data-text-line="1"] pre').waitFor();
      assert.equal(await page.getByRole("heading", { name: source.display_name, exact: true }).count(), 2);
      assert.equal(await page.locator('[data-text-line="1"] pre').textContent(), "first");
      assert.deepEqual(await page.evaluate(() => window.textTest.requests[0]), {
        deal_id: produced.deal_id,
        attachment_id: source.id,
        content_hash: source.content_hash,
      });
      await page.getByRole("button", { name: "Read next chunk", exact: true }).click();
      assert.equal(await page.locator("[data-text-line]").count(), 0);
      assert.deepEqual(await page.evaluate(() => window.textTest.requests[1]), {
        deal_id: produced.deal_id,
        attachment_id: source.id,
        ...produced.next,
      });
      await page.getByRole("button", { name: "Close document text", exact: true }).click();
      assert.equal(await page.evaluate(() => window.textTest.signals[1]?.aborted), true);
      await resolve(page, produced);
      await settle(page);
      assert.equal(await page.getByRole("region", { name: "Document text", exact: true }).count(), 0);
    } finally {
      await page.close();
    }
  });
  for (const name of ["not-produced", "no_text", "unavailable", "failure", "changed"]) {
    await t.test(`Failed NoTextFound Changed Retry Close ${name}`, async () => {
      const availability = ["not-produced", "no_text", "unavailable"].includes(name)
        ? await read(name === "no_text" ? "no-text-current" : name === "unavailable" ? "unsupported-current" : name)
        : null;
      const page = await setup(availability?.content_hash);
      try {
        await open(page);
        if (name === "failure") await page.evaluate(() => window.textTest.reject(new Error("Synthetic failure")));
        else if (name === "changed")
          await page.evaluate(() => window.textTest.reject({ payload: { error: "source_changed" } }));
        else await resolve(page, availability);
        if (name === "changed") {
          await page.getByText("The original document changed.", { exact: false }).waitFor();
          assert.equal(await page.getByRole("button", { name: "Retry document text", exact: true }).count(), 0);
        } else {
          const message =
            name === "not-produced"
              ? "Retained text is not ready for this document."
              : name === "no_text"
                ? "This document has no text layer."
                : name === "unavailable"
                  ? "Text is unavailable for this file type or extraction limits."
                  : "Document text could not be read.";
          await page.getByText(message, { exact: true }).waitFor();
          await page.getByRole("button", { name: "Retry document text", exact: true }).click();
          await resolve(page, availability ?? produced);
          if (availability) await page.getByText(message, { exact: true }).waitFor();
          else await page.locator("[data-text-line]").first().waitFor();
        }
        await page.getByRole("button", { name: "Close document text", exact: true }).click();
        assert.equal(await page.locator("[data-text-line]").count(), 0);
      } finally {
        await page.close();
      }
    });
  }
  for (const kind of ["loading", "ready", "unavailable", "no_text", "source_changed", "closed"]) {
    for (const action of ["Retire", "Switch", "Close"])
      await t.test(`${action} and Late from ${kind}, NoCrossIdentity NoPostExpiryText`, async () => {
        const page = await setup();
        try {
          if (kind !== "closed") {
            await open(page);
            if (kind === "ready") {
              await resolve(page, produced);
              await page.locator("[data-text-line]").first().waitFor();
            }
            if (kind === "unavailable") {
              await page.evaluate(() => window.textTest.reject({}));
              await page.getByRole("button", { name: "Retry document text" }).waitFor();
            }
            if (kind === "no_text") {
              await resolve(page, await read("no-text-current"));
              await page.getByText("This document has no text layer.", { exact: true }).waitFor();
            }
            if (kind === "source_changed") {
              await page.evaluate(() => window.textTest.reject({ payload: { error: "source_changed" } }));
              await page.getByText("The original document changed.", { exact: false }).waitFor();
            }
          }
          if (action === "Retire")
            await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
          if (action === "Close" && kind !== "closed")
            await page.getByRole("button", { name: "Close document text", exact: true }).click();
          if (action === "Switch")
            await page.getByRole("button", { name: "Open text for Second LOI.pdf", exact: true }).click();
          if (kind === "loading") {
            assert.equal(await page.evaluate(() => window.textTest.signals[0]?.aborted), true);
            await resolve(page, produced);
            await settle(page);
          }
          assert.equal(await page.locator("[data-text-line]").count(), 0);
          if (action === "Switch") {
            await resolve(page, await read("second-document"));
            await page.locator("[data-text-line]").first().waitFor();
            assert.equal(
              await page
                .getByRole("region", { name: "Document text", exact: true })
                .getByRole("heading", { name: "Second LOI.pdf", exact: true })
                .count(),
              1,
            );
          }
        } finally {
          await page.close();
        }
      });
  }
  for (const width of [390, 1024, 1440])
    for (const theme of ["light", "dark"]) {
      await t.test(`Page Navigate Unicode continuation keyboard and axe ${width} ${theme}`, async () => {
        const page = await setup();
        try {
          await page.setViewportSize({ width, height: 1000 });
          await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
          await page.addStyleTag({ url: server.url + "/css/app.css" });
          await page.getByRole("button", { name: `Open text for ${source.display_name}`, exact: true }).focus();
          await page.keyboard.press("Enter");
          await resolve(page, await read("full"));
          await page.locator('[data-text-line="2"]').waitFor();
          assert.deepEqual(await page.locator("[data-text-line] pre").allTextContents(), [
            "first",
            "",
            "last",
            "",
            "😀second",
          ]);
          await page.getByRole("spinbutton", { name: "Page", exact: true }).fill("2");
          await page.getByRole("button", { name: "Read page", exact: true }).click();
          await resolve(page, await read("split"));
          await page.getByText("Line 1 (continues)", { exact: true }).waitFor();
          await page.getByRole("button", { name: "Read next chunk", exact: true }).focus();
          await page.keyboard.press("Enter");
          await resolve(page, await read("continuation"));
          await page.getByText("Line 1", { exact: true }).waitFor();
          assert.equal(await page.locator("[data-text-line] pre").textContent(), "😀second");
          assert.equal(await page.locator("[data-text-line]").count(), 1);
          assert.deepEqual(await page.evaluate(() => window.textTest.requests.at(-1)), {
            deal_id: produced.deal_id,
            attachment_id: source.id,
            content_hash: source.content_hash,
            page: 2,
            line: 1,
            offset: 1,
          });
          await page.route("**/fixture-axe.js", (route) =>
            route.fulfill({ contentType: "application/javascript", path: root + "node_modules/axe-core/axe.min.js" }),
          );
          await page.addScriptTag({ url: server.url + "/fixture-axe.js" });
          const violations = await page.evaluate(async () => {
            const axe: unknown = Reflect.get(window, "axe");
            if (typeof axe !== "object" || axe === null || !("run" in axe) || typeof axe.run !== "function")
              throw Error("Axe did not load");
            return (await axe.run(document.querySelector("main"))).violations;
          });
          assert.deepEqual(violations, []);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
          await page.getByRole("button", { name: "Close document text", exact: true }).focus();
          await page.keyboard.press("Enter");
          assert.equal(await page.locator("[data-text-line]").count(), 0);
        } finally {
          await page.close();
        }
      });
    }
  for (const status of [401, 403])
    await t.test(`Retire on authorization ${status} refuses old text`, async () => {
      const page = await setup();
      try {
        await open(page);
        await page.evaluate((status) => window.textTest.reject({ status }), status);
        await page.getByText("Session expired. Sign in again to view document text.", { exact: true }).waitFor();
        assert.equal(await page.locator("[data-text-line]").count(), 0);
        assert.equal(await page.getByRole("button", { name: "Retry document text" }).count(), 0);
      } finally {
        await page.close();
      }
    });
  await t.test("Dispose and deal switch abort pending read and refuse late text", async () => {
    const page = await setup();
    try {
      await open(page);
      await page.evaluate(() => window.textTest.dispose());
      assert.equal(await page.evaluate(() => window.textTest.signals[0]?.aborted), true);
      await resolve(page, produced);
      await settle(page);
      assert.equal(await page.locator("[data-text-line]").count(), 0);
    } finally {
      await page.close();
    }
  });
  for (const destination of ["loading", "ready", "unavailable", "no_text", "source_changed", "closed", "expired"]) {
    await t.test(`Late result is ignored in ${destination}`, async () => {
      const page = await setup();
      try {
        await open(page);
        await page.getByRole("button", { name: "Open text for Second LOI.pdf", exact: true }).click();
        if (destination === "ready") {
          await page.evaluate((value) => window.textTest.resolveAt(1, value), await read("second-document"));
          await page.locator("[data-text-line]").first().waitFor();
        }
        if (destination === "no_text") {
          await page.evaluate((value) => window.textTest.resolveAt(1, value), await read("no-text-second"));
          await page.getByText("This document has no text layer.", { exact: true }).waitFor();
        }
        if (["unavailable", "source_changed"].includes(destination)) {
          await page.evaluate(
            (destination) =>
              window.textTest.rejectAt(
                1,
                destination === "source_changed" ? { payload: { error: "source_changed" } } : {},
              ),
            destination,
          );
          await page
            .getByText(
              destination === "source_changed" ? "The original document changed." : "Document text could not be read.",
              { exact: false },
            )
            .waitFor();
        }
        if (destination === "closed")
          await page.getByRole("button", { name: "Close document text", exact: true }).click();
        if (destination === "expired")
          await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
        const before = await page.locator("main").textContent();
        await resolve(page, produced);
        await settle(page);
        assert.equal(await page.locator("main").textContent(), before);
        assert.equal(await page.evaluate(() => window.textTest.signals[0]?.aborted), true);
      } finally {
        await page.close();
      }
    });
  }
});

test("filed clause comments, astral UTF-16 ranges, extraction reopen, note, Ask Doc, email draft, and fit", async (t) => {
  const artifact = temporaryDirectory("doctorcre-clauses-", t);
  await buildArtifact({ root, outDir: artifact, commit: "2".repeat(40) });
  const viewerBundle = await uiBundle((path) =>
    path === "src/ui/index.tsx"
      ? Promise.resolve(`
          import { createRoot } from "react-dom/client";
          import { DocumentTextViewer } from "./deal-document-text-viewer";
          import { createDealClauseCommentsClient } from "./deal-document-text";
          export { createDealClauseCommentsClient };
          export function mountClauseViewer(el, props) {
            const root = createRoot(el);
            root.render(
              <DocumentTextViewer
                source={{
                  deal_id: props.dealId,
                  attachment_id: props.documentId,
                  content_hash: props.contentHash,
                  filename: props.filename,
                }}
                client={{ readDealDocumentText: () => Promise.reject(Error("unused")) }}
                clauseComments={{
                  client: props.client,
                  onNoteFiled: props.onNoteFiled,
                  onAskDoc: props.onAskDoc,
                  onEmailDraftPrepared: props.onEmailDraftPrepared,
                }}
                onClose={props.onClose}
              />
            );
            return { dispose() { root.unmount(); } };
          }
        `)
      : readFile(new URL(`../${path}`, import.meta.url), "utf8"),
  );
  const server = await startFixtureServer({ env: { DOCTORCRE_FIXTURE_ROOT: `${artifact}/site` } });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  const dealId = "00000000-0000-4000-8000-000000000111";
  const docId = "00000000-0000-4000-8000-000000000222";
  const ext1 = "00000000-0000-4000-8000-000000000331";
  const ext2 = "00000000-0000-4000-8000-000000000332";
  const commentDellId = "00000000-0000-4000-8000-000000000441";
  const userJoe = "00000000-0000-4000-8000-000000000551";
  const userDell = "00000000-0000-4000-8000-000000000552";
  const partyAtty = "00000000-0000-4000-8000-000000000661";
  const hash = "c".repeat(64);
  const page1Ext2 = "Section 1: Rent 😀 is $48/SF NNN.\nSection 2: TI allowance is $55/SF.";
  const page1Ext1 = "Section 1: Original extraction clause — TI allowance $50/SF.";

  async function openClauseViewer(options?: { width?: number; height?: number; theme?: "light" | "dark" }) {
    const page = await browser.newPage();
    if (options?.width && options?.height) {
      await page.setViewportSize({ width: options.width, height: options.height });
    }
    await page.route("**/clause-viewer.js", (route) =>
      route.fulfill({ contentType: "application/javascript", body: viewerBundle }),
    );
    await componentDocument(page, server.url, {
      headers: { "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'" },
      html: `<!doctype html><html lang="en" data-theme="${options?.theme ?? "light"}"><head><title>Clause comments fixture</title><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/app.css"><link rel="stylesheet" href="/css/deal-clause-comments.css"></head><body><main></main></body></html>`,
      dispose: (page) => page.evaluate(() => Reflect.get(window, "clauseTest")?.dispose()),
    });

    await page.evaluate(
      async ({
        dealId,
        docId,
        ext1,
        ext2,
        commentDellId,
        userJoe,
        userDell,
        partyAtty,
        hash,
        page1Ext1,
        page1Ext2,
      }) => {
        const modulePath = "/clause-viewer.js";
        const mod = await import(modulePath);
        const target = document.querySelector("main");
        if (!target) throw Error("Missing main");
        let nextCommentSeq = 1;
        const calls: { url: string; method: string; body: unknown }[] = [];
        const askedDoc: { context: DocumentClauseContext; question: string }[] = [];
        const filedNotes: unknown[] = [];
        const preparedDrafts: unknown[] = [];
        const storedComments: Record<string, unknown>[] = [
          {
            id: commentDellId,
            revision: 1,
            deal_id: dealId,
            document_id: docId,
            extraction_id: ext1,
            comment: "Dell note on earlier extraction",
            author_user_id: userDell,
            author_slug: "dell",
            author_label: "Dell",
            can_edit: false,
            can_delete: false,
            created_at: "2026-01-01T09:00:00.000Z",
            updated_at: "2026-01-01T09:00:00.000Z",
            content_hash: hash,
            page: 1,
            start: 11,
            end: 38,
            quote: page1Ext1.slice(11, 38),
            open_text_href: `/api/engine/deals/${dealId}/documents/${docId}/text?extraction_id=${ext1}`,
            available: true,
          },
        ];

        const request = async (path: string, init?: RequestInit) => {
          const method = init?.method ?? "GET";
          const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
          calls.push({ url: path, method, body });
          if (path.includes("/text?include_extraction=true")) {
            return Response.json({
              document_id: docId,
              content_hash: hash,
              extraction_id: ext2,
              pages: [page1Ext2, "Page two exclusivity clause."],
            });
          }
          if (path.includes(`/text?extraction_id=${ext1}`)) {
            return Response.json({
              document_id: docId,
              content_hash: hash,
              extraction_id: ext1,
              pages: [page1Ext1],
            });
          }
          if (path.includes(`/text?extraction_id=${ext2}`)) {
            return Response.json({
              document_id: docId,
              content_hash: hash,
              extraction_id: ext2,
              pages: [page1Ext2, "Page two exclusivity clause."],
            });
          }
          if (path.endsWith("/comments") && method === "GET") {
            return Response.json({
              deal_id: dealId,
              document_id: docId,
              content_hash: hash,
              comments: storedComments,
              suggested_recipients: [
                { party_id: partyAtty, name: "Jordan Example", role: "attorney", email: "counsel@example.test" },
              ],
            });
          }
          if (path.endsWith("/comments") && method === "POST") {
            const id = `00000000-0000-4000-8000-00000000070${nextCommentSeq++}`;
            const created = {
              id,
              revision: 1,
              deal_id: dealId,
              document_id: docId,
              extraction_id: body.extraction_id,
              comment: body.comment,
              author_user_id: userJoe,
              author_slug: "joe",
              author_label: "Joe",
              can_edit: true,
              can_delete: true,
              created_at: "2026-01-01T10:00:00.000Z",
              updated_at: "2026-01-01T10:00:00.000Z",
              content_hash: body.content_hash,
              page: body.page,
              start: body.start,
              end: body.end,
              quote: body.quote,
              open_text_href: `/api/engine/deals/${dealId}/documents/${docId}/text?extraction_id=${body.extraction_id}`,
              available: true,
            };
            storedComments.push(created);
            return Response.json(created, { status: 201 });
          }
          const editMatch = /\/comments\/([^/]+)\/edit$/.exec(path);
          if (editMatch && method === "POST") {
            const idx = storedComments.findIndex((item) => item.id === editMatch[1]);
            const current = storedComments[idx];
            if (!current) return Response.json({ error: "not_found" }, { status: 404 });
            const updated = {
              ...current,
              revision: Number(current.revision) + 1,
              comment: body.comment,
              updated_at: "2026-01-01T10:10:00.000Z",
            };
            storedComments[idx] = updated;
            return Response.json(updated);
          }
          const deleteMatch = /\/comments\/([^/]+)\/delete$/.exec(path);
          if (deleteMatch && method === "POST") {
            const idx = storedComments.findIndex((item) => item.id === deleteMatch[1]);
            if (idx === -1) return Response.json({ error: "not_found" }, { status: 404 });
            storedComments.splice(idx, 1);
            return Response.json({ ok: true, id: deleteMatch[1], deleted: true });
          }
          if (path.endsWith("/notes") && method === "POST") {
            const receipt = {
              activity_id: "00000000-0000-4000-8000-000000000811",
              deal_id: dealId,
              summary: body.text || "Note on Demo Lease.pdf (page 1)",
              citation: {
                activity_id: "00000000-0000-4000-8000-000000000811",
                deal_id: dealId,
                document_id: docId,
                document_name: "Demo Lease.pdf",
                content_hash: hash,
                extraction_id: body.extraction_id ?? ext2,
                comment_id: body.comment_id ?? null,
                page: body.page ?? 1,
                start: body.start ?? 0,
                end: body.end ?? 10,
                quote: body.quote ?? "Rent 😀 is",
                open_text_href: `/api/engine/deals/${dealId}/documents/${docId}/text?extraction_id=${body.extraction_id ?? ext2}`,
                available: true,
              },
            };
            return Response.json(receipt, { status: 201 });
          }
          if (path.endsWith("/document-comments/email-draft") && method === "POST") {
            const draftId = "00000000-0000-4000-8000-000000000901";
            const convId = "00000000-0000-4000-8000-000000000902";
            const chosen = body.comments.map((entry: { id: string; revision: number }) => {
              const found = storedComments.find((item) => item.id === entry.id);
              return {
                id: entry.id,
                revision: entry.revision,
                document_id: docId,
                content_hash: hash,
                extraction_id: found?.extraction_id ?? ext2,
                page: found?.page ?? 1,
                start: found?.start ?? 0,
                end: found?.end ?? 10,
                quote: found?.quote ?? "",
              };
            });
            return Response.json(
              {
                draft_id: draftId,
                conversation_id: convId,
                turn_id: draftId,
                version: 1,
                state: "pending",
                approved: false,
                mailbox_user_id: userJoe,
                target: { kind: "deal", id: dealId },
                recipients: body.recipients ?? ["counsel@example.test"],
                subject: body.subject ?? "Comments on Demo Lease.pdf",
                body: body.body ?? "Please review our comments below:",
                review_href: `/api/engine/doc/email-drafts/${draftId}`,
                comments: chosen,
              },
              { status: 201 },
            );
          }
          return Response.json({ error: "not_found" }, { status: 404 });
        };

        const mounted = mod.mountClauseViewer(target, {
          dealId,
          documentId: docId,
          contentHash: hash,
          filename: "Demo Lease.pdf",
          client: mod.createDealClauseCommentsClient(request),
          onClose() {},
          onNoteFiled(receipt: unknown) {
            filedNotes.push(receipt);
          },
          onAskDoc(context: DocumentClauseContext, question: string) {
            askedDoc.push({ context, question });
          },
          onEmailDraftPrepared(receipt: unknown) {
            preparedDrafts.push(receipt);
          },
        });
        Object.assign(window, {
          clauseTest: {
            calls,
            askedDoc,
            filedNotes,
            preparedDrafts,
            selectRange(start: number, end: number) {
              const pre = document.querySelector("[data-clause-page-text]");
              if (!pre?.firstChild) throw Error("Missing page text node");
              const range = document.createRange();
              range.setStart(pre.firstChild, start);
              range.setEnd(pre.firstChild, end);
              const selection = window.getSelection();
              selection?.removeAllRanges();
              selection?.addRange(range);
              pre.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
            },
            dispose() {
              mounted.dispose();
            },
          },
        });
      },
      { dealId, docId, ext1, ext2, commentDellId, userJoe, userDell, partyAtty, hash, page1Ext1, page1Ext2 },
    );
    await page.locator("[data-clause-page-text]").waitFor();
    return page;
  }

  await t.test(
    "two distinct clauses, astral UTF-16 snapping, author-only edit/delete, extraction reopen, note, Ask Doc, and one pending email draft",
    async () => {
      const page = await openClauseViewer({ width: 1440, height: 900, theme: "light" });
      try {
        // Dell's comment is shared and read-only (no Edit or Delete buttons for Joe).
        const dellCard = page.locator(`[data-comment-id="${commentDellId}"]`);
        await dellCard.waitFor();
        assert.equal(await dellCard.getByRole("button", { name: "Edit" }).count(), 0);
        assert.equal(await dellCard.getByRole("button", { name: "Delete" }).count(), 0);

        // Select clause 1 with a mid-surrogate start inside 😀 (index 17 is inside surrogate pair 16..18).
        const emojiStart = page1Ext2.indexOf("😀");
        const nnnEnd = page1Ext2.indexOf("NNN.") + 4;
        await page.evaluate(({ start, end }) => Reflect.get(window, "clauseTest").selectRange(start, end), {
          start: emojiStart + 1,
          end: nnnEnd,
        });
        await page.getByLabel("Comment on selected clause").fill("Push rent down to $44/SF.");
        await page.getByRole("button", { name: "Add to comments" }).click();
        await page.getByText("Push rent down to $44/SF.").waitFor();

        // Verify exact UTF-16 range snapped cleanly before surrogate pair without splitting 😀.
        const create1 = await page.evaluate(() =>
          Reflect.get(window, "clauseTest").calls.find(
            (c: { method: string; url: string }) => c.method === "POST" && c.url.endsWith("/comments"),
          ),
        );
        assert.equal(create1.body.start, emojiStart);
        assert.equal(create1.body.end, nnnEnd);
        assert.equal(create1.body.quote, page1Ext2.slice(emojiStart, nnnEnd));

        // Author (Joe) sees Edit & Delete on Joe's comment and can edit it.
        const joeCard1 = page.locator('[data-comment-id="00000000-0000-4000-8000-000000000701"]');
        await joeCard1.getByRole("button", { name: "Edit" }).click();
        await joeCard1.getByLabel("Edit comment").fill("Push rent down to $43/SF.");
        await joeCard1.getByRole("button", { name: "Save edit" }).click();
        await joeCard1.getByText("Push rent down to $43/SF.").waitFor();

        // Select clause 2 on the same page, file a deal note, ask Doc, and add a second comment.
        const tiStart = page1Ext2.indexOf("Section 2:");
        const tiEnd = page1Ext2.length;
        await page.evaluate(({ start, end }) => Reflect.get(window, "clauseTest").selectRange(start, end), {
          start: tiStart,
          end: tiEnd,
        });
        await page.getByLabel("Note summary (optional)").fill("Confirm TI cap on dental buildout.");
        await page.getByRole("button", { name: "File as deal note" }).click();
        await page.getByText("Filed as deal note.").waitFor();

        await page.getByLabel("Question for Doc (optional)").fill("Is $55/SF TI market here?");
        await page.getByRole("button", { name: "Ask Doc about this clause" }).click();
        const asked = await page.evaluate(() => Reflect.get(window, "clauseTest").askedDoc);
        assert.equal(asked.length, 1);
        assert.deepEqual(asked[0].context, {
          kind: "deal",
          id: dealId,
          clause: {
            document_id: docId,
            content_hash: hash,
            extraction_id: ext2,
            page: 1,
            start: tiStart,
            end: tiEnd,
            quote: page1Ext2.slice(tiStart, tiEnd),
          },
        });

        await page.getByLabel("Comment on selected clause").fill("Request $65/SF TI.");
        await page.getByRole("button", { name: "Add to comments" }).click();
        await page.getByText("Request $65/SF TI.").waitFor();

        // Clicking Dell's comment reopens its original extraction (ext1) even though ext2 is newer.
        await dellCard.getByRole("button", { name: /Open clause/i }).click();
        await page.getByText("Viewing earlier extraction").waitFor();
        assert.equal(await page.locator("[data-clause-page-text]").textContent(), page1Ext1);
        assert.equal(await page.locator("[data-clause-page-text] mark").textContent(), page1Ext1.slice(11, 38));

        // Check Joe's edited comment (revision 2) and Dell's comment (revision 1), then prepare ONE email draft.
        await joeCard1.getByRole("checkbox").check();
        await dellCard.getByRole("checkbox").check();
        await page.getByRole("button", { name: "Prepare email draft" }).click();
        await page.getByText("Pending review").waitFor();
        const reviewLink = page.getByRole("link", { name: "Review draft in Doc" });
        await reviewLink.waitFor();
        assert.equal(
          await reviewLink.getAttribute("href"),
          "/doc-chats?chat=00000000-0000-4000-8000-000000000902&turn=00000000-0000-4000-8000-000000000901",
        );

        // Verify exact email-draft request payload and that all comments stay on the document (Q19).
        const draftCall = await page.evaluate(() =>
          Reflect.get(window, "clauseTest").calls.find(
            (c: { method: string; url: string }) =>
              c.method === "POST" && c.url.endsWith("/document-comments/email-draft"),
          ),
        );
        assert.deepEqual(draftCall.body.comments, [
          { id: commentDellId, revision: 1 },
          { id: "00000000-0000-4000-8000-000000000701", revision: 2 },
        ]);
        assert.deepEqual(draftCall.body.recipients, ["counsel@example.test"]);
        assert.equal(await page.locator("[data-comment-id]").count(), 3);

        // Author can delete their own second comment.
        const joeCard2 = page.locator('[data-comment-id="00000000-0000-4000-8000-000000000702"]');
        await joeCard2.getByRole("button", { name: "Delete" }).click();
        await joeCard2.getByRole("button", { name: "Confirm delete" }).click();
        await page.getByText("Comment deleted.").waitFor();
        assert.equal(await joeCard2.count(), 0);
        assert.equal(await page.locator("[data-comment-id]").count(), 2);

        // Session expiry clears private text, comments, and draft immediately.
        await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
        await page.getByText("Session expired. Sign in again to view document text.").waitFor();
        assert.equal(await page.locator("[data-clause-page-text]").count(), 0);
        assert.equal(await page.locator("[data-comment-id]").count(), 0);
        assert.equal(await page.getByRole("link", { name: "Review draft in Doc" }).count(), 0);
      } finally {
        await page.close();
      }
    },
  );

  for (const width of [390, 1440]) {
    for (const theme of ["light", "dark"] as const) {
      await t.test(`clause comments fit and axe ${width} ${theme}`, async () => {
        const page = await openClauseViewer({ width, height: 900, theme });
        try {
          await page.route("**/fixture-axe.js", (route) =>
            route.fulfill({ contentType: "application/javascript", path: `${root}node_modules/axe-core/axe.min.js` }),
          );
          await page.addScriptTag({ url: `${server.url}/fixture-axe.js` });
          const violations = await page.evaluate(async () => {
            const axe: unknown = Reflect.get(window, "axe");
            if (typeof axe !== "object" || axe === null || !("run" in axe) || typeof axe.run !== "function")
              throw Error("Axe did not load");
            return (await axe.run(document.querySelector("main"))).violations;
          });
          assert.deepEqual(violations, []);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        } finally {
          await page.close();
        }
      });
    }
  }
});
