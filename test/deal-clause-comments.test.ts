import assert from "node:assert/strict";
import test from "node:test";
import {
  buildClauseAnchor,
  buildDocumentClauseContext,
  createDealClauseCommentsClient,
  dealClauseHref,
  docReviewHref,
  parseClauseCommentsResponse,
  parseClauseEmailDraftReceipt,
  parseDealNoteReceipt,
  parseEmailRecipientList,
  parseEngineDocumentExtraction,
  snapUtf16Range,
  splitsSurrogatePair,
  verifyClauseRange,
} from "../src/ui/deal-document-text.ts";

const DEAL_ID = "00000000-0000-4000-8000-000000000101";
const DOC_ID = "00000000-0000-4000-8000-000000000202";
const EXT_1 = "00000000-0000-4000-8000-000000000303";
const EXT_2 = "00000000-0000-4000-8000-000000000304";
const COMMENT_1 = "00000000-0000-4000-8000-000000000401";
const COMMENT_2 = "00000000-0000-4000-8000-000000000402";
const USER_JOE = "00000000-0000-4000-8000-000000000501";
const USER_DELL = "00000000-0000-4000-8000-000000000502";
const PARTY_ATTY = "00000000-0000-4000-8000-000000000601";
const ACTIVITY_1 = "00000000-0000-4000-8000-000000000701";
const DRAFT_1 = "00000000-0000-4000-8000-000000000801";
const CONV_1 = "00000000-0000-4000-8000-000000000802";
const HASH = "a".repeat(64);
const KEY_1 = "00000000-0000-4000-8000-000000000901";

test("UTF-16 surrogate pair boundary checks and snapping on astral characters", () => {
  // 😀 is UTF-16 length 2 (indices 5 and 6); 𝐀 is UTF-16 length 2 (indices 11 and 12).
  const page = "Rent 😀 is 𝐀$45/SF NNN.";
  assert.equal(page.slice(5, 7), "😀");
  assert.equal(page.slice(11, 13), "𝐀");

  assert.equal(splitsSurrogatePair(page, 5), false);
  assert.equal(splitsSurrogatePair(page, 6), true);
  assert.equal(splitsSurrogatePair(page, 7), false);
  assert.equal(splitsSurrogatePair(page, 12), true);

  // Snapping expands outward so a surrogate pair is never split.
  assert.deepEqual(snapUtf16Range(page, 6, 12), { start: 5, end: 13 });
  assert.deepEqual(snapUtf16Range(page, 12, 6), { start: 5, end: 13 });
  assert.equal(snapUtf16Range(page, 7, 7), null);

  // verifyClauseRange matches Engine rules byte-for-byte.
  assert.equal(verifyClauseRange([page], { page: 1, start: 5, end: 13, quote: "😀 is 𝐀" }), "ok");
  assert.equal(verifyClauseRange([page], { page: 1, start: 6, end: 13, quote: page.slice(6, 13) }), "range_mismatch");
  assert.equal(verifyClauseRange([page], { page: 1, start: 5, end: 12, quote: page.slice(5, 12) }), "range_mismatch");
  assert.equal(verifyClauseRange([page], { page: 2, start: 0, end: 4, quote: "Rent" }), "page_mismatch");
  assert.equal(verifyClauseRange([page], { page: 1, start: 0, end: 4, quote: "RENT" }), "quote_mismatch");
  assert.equal(verifyClauseRange(["   \t  "], { page: 1, start: 0, end: 6, quote: "   \t  " }), "empty_quote");

  const extraction = {
    document_id: DOC_ID,
    content_hash: HASH,
    extraction_id: EXT_1,
    pages: [page],
  };
  const anchor = buildClauseAnchor(extraction, 1, 6, 12);
  assert.deepEqual(anchor, {
    document_id: DOC_ID,
    content_hash: HASH,
    extraction_id: EXT_1,
    page: 1,
    start: 5,
    end: 13,
    quote: "😀 is 𝐀",
  });
  assert.deepEqual(buildDocumentClauseContext(DEAL_ID.toUpperCase(), anchor), {
    kind: "deal",
    id: DEAL_ID,
    clause: anchor,
  });
});

test("parseEngineDocumentExtraction validates extraction identity and null extraction", () => {
  const produced = parseEngineDocumentExtraction(
    { document_id: DOC_ID, content_hash: HASH, extraction_id: EXT_1, pages: ["Page one"] },
    { document_id: DOC_ID, extraction_id: EXT_1 },
  );
  assert.equal(produced.extraction_id, EXT_1);
  assert.deepEqual(produced.pages, ["Page one"]);

  const empty = parseEngineDocumentExtraction(
    { document_id: DOC_ID, content_hash: HASH, extraction_id: null, pages: [] },
    { document_id: DOC_ID },
  );
  assert.equal(empty.extraction_id, null);
  assert.deepEqual(empty.pages, []);

  assert.throws(() =>
    parseEngineDocumentExtraction(
      { document_id: DOC_ID, content_hash: HASH, extraction_id: EXT_2, pages: ["Shifted"] },
      { document_id: DOC_ID, extraction_id: EXT_1 },
    ),
  );
  assert.throws(() =>
    parseEngineDocumentExtraction(
      { document_id: DOC_ID, content_hash: HASH, extraction_id: null, pages: ["Should be empty"] },
      { document_id: DOC_ID },
    ),
  );
});

test("parseClauseCommentsResponse handles available, unavailable, and suggested recipients", () => {
  const parsed = parseClauseCommentsResponse({
    deal_id: DEAL_ID,
    document_id: DOC_ID,
    content_hash: HASH,
    comments: [
      {
        id: COMMENT_1,
        revision: 1,
        deal_id: DEAL_ID,
        document_id: DOC_ID,
        extraction_id: EXT_1,
        comment: "Ask for 60 days TI reimbursement.",
        author_user_id: USER_JOE,
        author_slug: "joe",
        author_label: "Joe",
        can_edit: true,
        can_delete: true,
        created_at: "2026-01-01T10:00:00.000Z",
        updated_at: "2026-01-01T10:00:00.000Z",
        content_hash: HASH,
        page: 1,
        start: 0,
        end: 18,
        quote: "Section 4: TI Cap.",
        open_text_href: `/api/engine/deals/${DEAL_ID}/documents/${DOC_ID}/text?extraction_id=${EXT_1}`,
        available: true,
      },
      {
        id: COMMENT_2,
        revision: 2,
        deal_id: DEAL_ID,
        document_id: DOC_ID,
        extraction_id: EXT_2,
        comment: "Earlier comment on removed extraction.",
        author_user_id: USER_DELL,
        author_slug: "dell",
        author_label: "Dell",
        can_edit: false,
        can_delete: false,
        created_at: "2026-01-01T11:00:00.000Z",
        updated_at: "2026-01-01T11:00:00.000Z",
        available: false,
        unavailable: true,
      },
    ],
    suggested_recipients: [
      { party_id: PARTY_ATTY, name: "Jordan Example", role: "attorney", email: "counsel@example.test" },
    ],
  });
  assert.equal(parsed.comments.length, 2);
  assert.equal(parsed.comments[0]?.available, true);
  assert.equal(parsed.comments[1]?.available, false);
  assert.equal("quote" in (parsed.comments[1] ?? {}), false);
  assert.deepEqual(parsed.suggested_recipients, [
    { party_id: PARTY_ATTY, name: "Jordan Example", role: "attorney", email: "counsel@example.test" },
  ]);
});

test("parseDealNoteReceipt, parseClauseEmailDraftReceipt, recipients and href helpers", () => {
  const note = parseDealNoteReceipt({
    activity_id: ACTIVITY_1,
    deal_id: DEAL_ID,
    summary: "Check exclusivity language",
    citation: {
      activity_id: ACTIVITY_1,
      deal_id: DEAL_ID,
      document_id: DOC_ID,
      document_name: "Demo Lease.pdf",
      content_hash: HASH,
      extraction_id: EXT_1,
      comment_id: COMMENT_1,
      page: 1,
      start: 0,
      end: 12,
      quote: "Exclusive use",
      open_text_href: `/api/engine/deals/${DEAL_ID}/documents/${DOC_ID}/text?extraction_id=${EXT_1}`,
      available: true,
    },
  });
  assert.equal(note.activity_id, ACTIVITY_1);
  assert.equal(note.citation.comment_id, COMMENT_1);

  const draft = parseClauseEmailDraftReceipt({
    draft_id: DRAFT_1,
    conversation_id: CONV_1,
    turn_id: DRAFT_1,
    version: 1,
    state: "pending",
    approved: false,
    mailbox_user_id: USER_JOE,
    target: { kind: "deal", id: DEAL_ID },
    recipients: ["counsel@example.test"],
    subject: "Comments on Demo Lease.pdf",
    body: "Please review our comments below:",
    review_href: `/api/engine/doc/email-drafts/${DRAFT_1}`,
    comments: [
      {
        id: COMMENT_1,
        revision: 1,
        document_id: DOC_ID,
        content_hash: HASH,
        extraction_id: EXT_1,
        page: 1,
        start: 0,
        end: 12,
        quote: "Exclusive use",
      },
    ],
  });
  assert.equal(draft.state, "pending");
  assert.equal(draft.approved, false);
  assert.equal(docReviewHref(draft.conversation_id, draft.turn_id), `/doc-chats?chat=${CONV_1}&turn=${DRAFT_1}`);
  assert.equal(
    dealClauseHref(DEAL_ID, DOC_ID, EXT_1, 2),
    `/deals?deal=${DEAL_ID}&document=${DOC_ID}&extraction=${EXT_1}&page=2`,
  );

  assert.deepEqual(parseEmailRecipientList(" Counsel@Example.test, second@example.test ; counsel@example.test "), {
    valid: ["counsel@example.test", "second@example.test"],
    invalid: [],
  });
  assert.deepEqual(parseEmailRecipientList("good@example.test, not-an-email"), {
    valid: ["good@example.test"],
    invalid: ["not-an-email"],
  });
});

test("createDealClauseCommentsClient hits exact Engine 8b4c4a2c routes and payloads", async () => {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const client = createDealClauseCommentsClient(async (path, init) => {
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ url: path, method, body });
    if (path.includes("/text")) {
      return Response.json({ document_id: DOC_ID, content_hash: HASH, extraction_id: EXT_1, pages: ["Clause text."] });
    }
    if (path.endsWith("/comments") && method === "GET") {
      return Response.json({
        deal_id: DEAL_ID,
        document_id: DOC_ID,
        content_hash: HASH,
        comments: [],
        suggested_recipients: [],
      });
    }
    if (path.endsWith("/comments") && method === "POST") {
      return Response.json(
        {
          id: COMMENT_1,
          revision: 1,
          deal_id: DEAL_ID,
          document_id: DOC_ID,
          extraction_id: EXT_1,
          comment: "Tighten cap.",
          author_user_id: USER_JOE,
          author_slug: "joe",
          author_label: "Joe",
          can_edit: true,
          can_delete: true,
          created_at: "2026-01-01T10:00:00.000Z",
          updated_at: "2026-01-01T10:00:00.000Z",
          content_hash: HASH,
          page: 1,
          start: 0,
          end: 12,
          quote: "Clause text.",
          open_text_href: `/api/engine/deals/${DEAL_ID}/documents/${DOC_ID}/text?extraction_id=${EXT_1}`,
          available: true,
        },
        { status: 201 },
      );
    }
    if (path.endsWith(`/comments/${COMMENT_1}/edit`)) {
      return Response.json({
        id: COMMENT_1,
        revision: 2,
        deal_id: DEAL_ID,
        document_id: DOC_ID,
        extraction_id: EXT_1,
        comment: "Updated cap.",
        author_user_id: USER_JOE,
        author_slug: "joe",
        author_label: "Joe",
        can_edit: true,
        can_delete: true,
        created_at: "2026-01-01T10:00:00.000Z",
        updated_at: "2026-01-01T10:05:00.000Z",
        content_hash: HASH,
        page: 1,
        start: 0,
        end: 12,
        quote: "Clause text.",
        open_text_href: `/api/engine/deals/${DEAL_ID}/documents/${DOC_ID}/text?extraction_id=${EXT_1}`,
        available: true,
      });
    }
    if (path.endsWith(`/comments/${COMMENT_1}/delete`)) {
      return Response.json({ ok: true, id: COMMENT_1, deleted: true });
    }
    if (path.endsWith("/notes")) {
      return Response.json(
        {
          activity_id: ACTIVITY_1,
          deal_id: DEAL_ID,
          summary: "Check clause",
          citation: {
            activity_id: ACTIVITY_1,
            deal_id: DEAL_ID,
            document_id: DOC_ID,
            document_name: "Demo Lease.pdf",
            content_hash: HASH,
            extraction_id: EXT_1,
            comment_id: null,
            page: 1,
            start: 0,
            end: 12,
            quote: "Clause text.",
            open_text_href: `/api/engine/deals/${DEAL_ID}/documents/${DOC_ID}/text?extraction_id=${EXT_1}`,
            available: true,
          },
        },
        { status: 201 },
      );
    }
    if (path.endsWith("/document-comments/email-draft")) {
      return Response.json(
        {
          draft_id: DRAFT_1,
          conversation_id: CONV_1,
          turn_id: DRAFT_1,
          version: 1,
          state: "pending",
          approved: false,
          mailbox_user_id: USER_JOE,
          target: { kind: "deal", id: DEAL_ID },
          recipients: ["counsel@example.test"],
          subject: "Comments on Demo Lease.pdf",
          body: "Please review",
          review_href: `/api/engine/doc/email-drafts/${DRAFT_1}`,
          comments: [
            {
              id: COMMENT_1,
              revision: 2,
              document_id: DOC_ID,
              content_hash: HASH,
              extraction_id: EXT_1,
              page: 1,
              start: 0,
              end: 12,
              quote: "Clause text.",
            },
          ],
        },
        { status: 201 },
      );
    }
    if (path === "/api/engine/doc/turns") {
      return Response.json({ conversation_id: CONV_1, turn: { id: DRAFT_1, state: "queued" } }, { status: 202 });
    }
    return new Response(null, { status: 404 });
  });

  const controller = new AbortController();
  const options = { signal: controller.signal };
  await client.readExtraction(DEAL_ID, DOC_ID, undefined, options);
  await client.readExtraction(DEAL_ID, DOC_ID, EXT_1, options);
  await client.listComments(DEAL_ID, DOC_ID, options);
  await client.createComment(
    DEAL_ID,
    DOC_ID,
    {
      idempotency_key: KEY_1,
      content_hash: HASH,
      extraction_id: EXT_1,
      page: 1,
      start: 0,
      end: 12,
      quote: "Clause text.",
      comment: "Tighten cap.",
    },
    options,
  );
  await client.editComment(
    DEAL_ID,
    DOC_ID,
    COMMENT_1,
    { idempotency_key: KEY_1, revision: 1, comment: "Updated cap." },
    options,
  );
  await client.deleteComment(DEAL_ID, DOC_ID, COMMENT_1, { idempotency_key: KEY_1, revision: 2 }, options);
  await client.fileNote(
    DEAL_ID,
    DOC_ID,
    {
      idempotency_key: KEY_1,
      content_hash: HASH,
      extraction_id: EXT_1,
      page: 1,
      start: 0,
      end: 12,
      quote: "Clause text.",
      text: "Check clause",
    },
    options,
  );
  await client.prepareEmailDraft(
    DEAL_ID,
    { idempotency_key: KEY_1, comments: [{ id: COMMENT_1, revision: 2 }], recipients: ["counsel@example.test"] },
    options,
  );
  const turn = await client.askDocClause(
    {
      idempotency_key: KEY_1,
      question: "Should we push back?",
      context: {
        kind: "deal",
        id: DEAL_ID,
        clause: {
          document_id: DOC_ID,
          content_hash: HASH,
          extraction_id: EXT_1,
          page: 1,
          start: 0,
          end: 12,
          quote: "Clause text.",
        },
      },
    },
    options,
  );
  assert.equal(turn.chat_href, `/doc-chats?chat=${CONV_1}&turn=${DRAFT_1}`);
  assert.deepEqual(
    calls.map((call) => `${call.method} ${call.url}`),
    [
      `GET /api/engine/deals/${DEAL_ID}/documents/${DOC_ID}/text?include_extraction=true`,
      `GET /api/engine/deals/${DEAL_ID}/documents/${DOC_ID}/text?extraction_id=${EXT_1}`,
      `GET /api/engine/deals/${DEAL_ID}/documents/${DOC_ID}/comments`,
      `POST /api/engine/deals/${DEAL_ID}/documents/${DOC_ID}/comments`,
      `POST /api/engine/deals/${DEAL_ID}/documents/${DOC_ID}/comments/${COMMENT_1}/edit`,
      `POST /api/engine/deals/${DEAL_ID}/documents/${DOC_ID}/comments/${COMMENT_1}/delete`,
      `POST /api/engine/deals/${DEAL_ID}/documents/${DOC_ID}/notes`,
      `POST /api/engine/deals/${DEAL_ID}/document-comments/email-draft`,
      "POST /api/engine/doc/turns",
    ],
  );
});
