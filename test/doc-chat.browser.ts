import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect, type Locator } from "@playwright/test";
import type { Page, WebSocketRoute } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium, pausedClock } from "./browser-harness.mjs";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.mjs";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";
import { detail, emptyQuietFollowUps, lead, workspace } from "./leads-workspace-fixture.mjs";

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

const id = "00000000-0000-4000-8000-000000000001";
const question = "Which example deals are open?";
const created_at = "2026-01-01T00:00:00Z";
const conversation = { id, title: question, created_at };
const answeredTurn = {
  id: "00000000-0000-4000-8000-000000000002",
  position: 1,
  created_at,
  question,
  state: "answered",
  context: null,
  draft_review: null,
  waiting_reason: null,
  answer: { kind: "answer", text: "One example deal is open.", sources: [], proposal: null },
  confirmation: null,
};

async function docChatFixture(
  t: TestContext,
  respond: (request: Request) => Response | Promise<Response>,
  actor = () => "joe",
  {
    settings,
    ...pageOptions
  }: { viewport?: { width: number; height: number }; hasTouch?: boolean; settings?: boolean } = {},
) {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      ...(settings && { WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true" }),
      PARTNER_APP: {
        async fetch(request: Request) {
          const slug = actor();
          if (new URL(request.url).pathname === "/auth/session") {
            return Response.json({ actor: { slug }, csrf_token: `${slug}-test` });
          }
          return respond(request);
        },
      },
    },
  });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let page: Awaited<ReturnType<NonNullable<typeof browser>["newPage"]>> | undefined;
  t.after(async () => {
    try {
      await page?.unrouteAll({ behavior: "ignoreErrors" });
      await browser?.close();
    } finally {
      await server.close();
    }
  });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 390, height: 844 }, ...pageOptions });
  await page.context().routeWebSocket("**/api/engine/live*", () => {});
  return { page, origin: server.origin };
}

async function docSocket(page: Page, { autoHello = true } = {}) {
  let connection = Promise.withResolvers<WebSocketRoute>();
  let current: WebSocketRoute | undefined;
  let seq = 0;
  let epoch = "demo";
  await page.routeWebSocket("**/api/engine/live*", (socket) => {
    current = socket;
    socket.onClose(() => {
      if (current !== socket) return;
      current = undefined;
      connection = Promise.withResolvers<WebSocketRoute>();
    });
    socket.onMessage((message) => {
      if (message === "ping") socket.send("pong");
    });
    if (autoHello && !new URL(socket.url()).searchParams.has("after")) {
      socket.send(JSON.stringify({ type: "hello", epoch, seq }));
    }
    connection.resolve(socket);
  });
  return {
    async hello() {
      (await connection.promise).send(JSON.stringify({ type: "hello", epoch, seq }));
    },
    async notice(turnId = answeredTurn.id, topic = "doc_turn") {
      (await connection.promise).send(JSON.stringify({ type: "notice", topic, id: turnId, seq: ++seq, version: null }));
    },
    async disconnect() {
      const socket = await connection.promise;
      current = undefined;
      connection = Promise.withResolvers<WebSocketRoute>();
      await socket.close();
    },
    async resume(mode: "replay" | "reset") {
      await expect
        .poll(async () => {
          await page.clock.fastForward(1_500);
          return Boolean(current);
        })
        .toBe(true);
      const socket = await connection.promise;
      assert.ok(new URL(socket.url()).searchParams.has("after"));
      if (mode === "replay") {
        await this.notice();
      } else {
        epoch = "new-epoch";
        seq = 0;
      }
      socket.send(JSON.stringify({ type: mode === "reset" ? "reset" : "hello", epoch, seq }));
    },
  };
}

async function filingReviewFixture(t: TestContext, grouped = false, legacy = false) {
  const proposalId = "00000000-0000-4000-8000-000000000011";
  const activityId = "00000000-0000-4000-8000-000000000012";
  const displayId = "00000000-0000-4000-8000-000000000013";
  const reviewKey = `suggestion:${proposalId}`;
  const siblingId = "00000000-0000-4000-8000-000000000014";
  const reads: string[] = [];
  const decisions: unknown[] = [];
  const previews: unknown[] = [];
  const deal = { id, name: "Example Clinic" };
  const hint = "This deal's client isn't linked to this email. Explain why it belongs on this deal.";
  const reviewPath = `/inbox/card/${encodeURIComponent(reviewKey)}`;
  const advice = "The east suite deal looks like the best match.";
  const context = { kind: "email", id: activityId };
  const asks: unknown[] = [];
  const writes: unknown[] = [];
  const { page, origin } = await docChatFixture(t, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [], next_before: null });
      case "/api/engine/doc/turns": {
        const ask = await request.json();
        asks.push(ask.context);
        return Response.json({
          conversation_id: id,
          turn: {
            ...answeredTurn,
            question: ask.question,
            idempotency_key: ask.idempotency_key,
            context,
            answer: { kind: "answer", text: advice, sources: [], proposal: null },
          },
        });
      }
      default:
        if (request.method !== "GET") writes.push(request.url);
        return new Response(null, { status: 404 });
    }
  });
  const app = "https://app.doctorcre.com";
  await page.route(`${app}/**`, async (route) => {
    await route.fulfill({ response: await route.fetch({ url: route.request().url().replace(app, origin) }) });
  });
  await page.route("**/mcp", async (route) => {
    const {
      id: rpcId,
      params: { name, arguments: args },
    } = route.request().postDataJSON();
    let payload = {};
    if (name === "read-engine-home-card") {
      assert.equal(args.item_id, reviewKey);
      payload = {
        item_id: grouped ? `suggestion:${siblingId}` : reviewKey,
        ...(grouped && { requested_item_id: reviewKey }),
        source_type: "email_proposal",
        source_id: grouped ? siblingId : proposalId,
        source_version: "1",
        source_state: "needs_attention",
        title: "Review where to file this email",
        base_version: "1:0:inbox",
        activity_at: created_at,
        section: "inbox",
        disposition: "inbox",
        unseen: false,
        snoozed_until: null,
        hold_until: null,
        kind_label: "Suggestion",
        waiting_version: 0,
        waiting_on: null,
        merged_source_ids: [],
        suggestions: [
          {
            id: grouped ? siblingId : proposalId,
            activity_id: grouped ? displayId : activityId,
            activity_kind: "email",
            kind: legacy ? "file_to_deal" : "possible_new_deal",
          },
        ],
        context_label: null,
        due_on: null,
        open_url: null,
        deal_id: null,
        action_id: null,
        action_version: null,
        completed_at: null,
      };
    } else if (name === "deal-room-board") {
      payload = { deals: [deal] };
    } else if (name === "read-engine-home-proposal" && args.deal_id) {
      previews.push(args);
      payload = { reason_required: true, hint };
    } else if (name === "read-engine-home-proposal") {
      reads.push(args.id);
      assert.ok(args.id === proposalId || (grouped && args.id === siblingId));
      payload = {
        proposal_id: args.id,
        kind: legacy ? "file_to_deal" : "possible_new_deal",
        ...(legacy && { deal_id: deal.id, target_name: deal.name }),
        evidence: "Synthetic filing evidence",
        filing_choices: [
          { kind: "deal", label: "Choose deal" },
          ...(!legacy ? [{ kind: "vendor", label: "Choose vendor" }] : []),
        ],
        source_activity: { kind: "email", id: displayId, subject: "Suite plans" },
        thread: [
          { activity_id: id, happened_at: created_at, body: "The first message." },
          { activity_id: displayId, happened_at: "2026-01-02T00:00:00Z", body: "The message under review." },
          { activity_id: proposalId, happened_at: "2026-01-03T00:00:00Z", body: "The newest message." },
        ],
      };
    } else if (name === "decide-engine-home-proposal") {
      decisions.push(args);
      payload = { proposal_id: args.id, status: args.decision === "dismiss" ? "dismissed" : "accepted" };
    } else if (name.startsWith("decide-") || name.startsWith("set-")) writes.push(name);
    await route.fulfill({
      json: { jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
    });
  });
  const openReview = () => page.goto(app + reviewPath);
  await openReview();
  const filing = page.getByRole("region", { name: "File this email", exact: true });
  const askDoc = filing.getByRole("link", { name: "Ask Doc", exact: true });
  return {
    page,
    openReview,
    filing,
    askDoc,
    asks,
    writes,
    context,
    advice,
    reads,
    proposalId,
    decisions,
    previews,
    deal,
    hint,
  };
}

test("Home opens a new reply about the exact email under review", async (t) => {
  const { page, filing, asks, writes, context } = await filingReviewFixture(t);
  await filing.getByRole("link", { name: "Draft a reply with Doc" }).click({ timeout: 5000 });
  await expect(page.getByLabel("Question for Doc")).toHaveValue("Draft a reply to this email.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => asks).toEqual([{ ...context, workflow: "email_reply" }]);
  assert.deepEqual(writes, []);
});

test("Ask Doc advises on the filing's originating email without deciding the review", async (t) => {
  const { page, openReview, filing, askDoc, asks, writes, context, advice, proposalId } = await filingReviewFixture(t);
  await expect(page.getByRole("region", { name: "Email thread" }).locator("article")).toHaveCount(3);
  await expect(askDoc).toHaveCount(1);
  await askDoc.click();
  await expect(page.getByLabel("Question for Doc")).toHaveValue("Where should I file this email?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(advice)).toBeVisible();
  assert.deepEqual(asks, [{ ...context, workflow: "email_filing", proposal_id: proposalId }]);
  assert.deepEqual(writes, []);
  await openReview();
  await expect(filing.getByRole("button", { name: "Choose deal" })).toBeVisible();
  await expect(filing.getByRole("button", { name: "Drop", exact: true })).toBeVisible();
  await expect(filing.getByRole("button", { name: "Dismiss" })).toHaveCount(0);
});

test("A linked filing hidden in a grouped Home row opens the requested proposal", async (t) => {
  const { page, filing, reads, proposalId, decisions } = await filingReviewFixture(t, true);
  await expect(filing.getByRole("button", { name: "Choose deal" })).toBeVisible();
  assert.deepEqual(reads, [proposalId]);
  await filing.getByRole("button", { name: "Drop", exact: true }).click();
  const prompt = page.getByRole("dialog", { name: "Drop with a reason" });
  await prompt.getByLabel("Reason for dropping").fill("Already filed with the plan.");
  await prompt.getByRole("button", { name: "Drop", exact: true }).click();
  await expect
    .poll(() => decisions)
    .toEqual([
      {
        id: proposalId,
        decision: "dismiss",
        reason: "Already filed with the plan.",
        idempotency_key: expect.any(String),
      },
    ]);
});

test("An exact legacy filing in Home requires a reason before accepting", async (t) => {
  const { filing, previews, decisions, deal, hint, proposalId } = await filingReviewFixture(t, false, true);
  await filing.getByRole("button", { name: "Choose deal" }).click();
  await filing.getByRole("combobox", { name: "Selected deal" }).selectOption({ label: deal.name });
  await expect(filing.getByText(hint)).toBeVisible();
  const file = filing.getByRole("button", { name: "File email" });
  await expect(file).toBeDisabled();
  assert.deepEqual(previews, [{ id: proposalId, deal_id: deal.id }]);
  assert.deepEqual(decisions, []);
  const reason = "The sender confirmed this is the right deal.";
  await filing.getByRole("textbox", { name: "Reason for filing" }).fill(reason);
  await file.click();
  await expect(filing).toHaveCount(0);
  assert.partialDeepStrictEqual(decisions, [{ id: proposalId, decision: "accept", deal_id: deal.id, reason }]);
});

test("An email without a pending filing shows the authorized source without inventing a link", async (t) => {
  const source = {
    ref: { kind: "email", id },
    label: "Sample update",
    href: "",
    happened_at: "2026-03-02T16:00:00Z",
    filing_state: "dismissed",
  };
  const { page, origin } = await docChatFixture(t, (request) =>
    new URL(request.url).pathname === "/api/engine/doc/conversations"
      ? Response.json({ conversations: [conversation], next_before: null })
      : Response.json({
          conversation,
          turns: [
            {
              ...answeredTurn,
              idempotency_key: id,
              answer: {
                kind: "answer",
                text: "This email has no filing to review.",
                sources: [source],
                proposal: null,
              },
            },
          ],
        }),
  );
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const sources = page.getByRole("list", { name: "Sources" });
  await expect(sources.getByText("Sample update · Mar 2, 2026 · Filing dismissed")).toBeVisible();
  await expect(sources.getByRole("link")).toHaveCount(0);
});

test("Reopening Ask Doc from a filing review keeps the unsent question", async (t) => {
  const { page, openReview, askDoc, asks } = await filingReviewFixture(t);
  const composer = page.getByLabel("Question for Doc");
  const unsent = "Could this belong to the example vendor instead?";
  await askDoc.click();
  await expect(composer).toHaveValue("Where should I file this email?");
  await composer.fill(unsent);
  await openReview();
  await askDoc.click();
  await expect(composer).toHaveValue(unsent);
  assert.deepEqual(asks, []);
});

for (const path of ["list", "detail"] as const) {
  test(`A malformed 200 from the Doc chat ${path} offers a load retry`, async (t) => {
    let malformed = true;
    const { page, origin } = await docChatFixture(t, (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: malformed && path === "list" ? 1 : null });
        case `/api/engine/doc/conversations/${id}`:
          return Response.json({ conversation: malformed ? null : conversation, turns: [] });
        default:
          return Response.json({}, { status: 404 });
      }
    });
    await page.goto(`${origin}/doc-chats?mode=live${path === "detail" ? `&chat=${id}` : ""}`);
    await expect(page.getByRole("status")).toHaveText("Chats couldn’t be loaded.");
    malformed = false;
    await page.getByRole("button", { name: "Retry loading" }).click();
    await expect(page.getByLabel("Question for Doc")).toBeEnabled();
    await page.getByRole("button", { name: "Recent chats", exact: true }).click();
    await expect(page.getByRole("link", { name: question })).toBeVisible();
  });
}

for (const scenario of ["send", "retry", "send with an empty conversation ID"] as const) {
  test(`A malformed 200 from Doc ${scenario} keeps the question and offers a send retry`, async (t) => {
    const asks: unknown[] = [];
    const malformedAttempt = scenario === "retry" ? 2 : 1;
    const emptyId = scenario === "send with an empty conversation ID";
    const { page, origin } = await docChatFixture(t, async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: emptyId ? [conversation] : [], next_before: null });
        case `/api/engine/doc/conversations/${id}`:
          return Response.json({ conversation, turns: [] });
        case "/api/engine/doc/turns": {
          const ask: unknown = await request.json();
          asks.push(ask);
          assert.ok(ask && typeof ask === "object" && "idempotency_key" in ask);
          if (asks.length < malformedAttempt) return Response.json({}, { status: 503 });
          const malformed = asks.length === malformedAttempt;
          return Response.json({
            conversation_id: malformed && emptyId ? "" : id,
            turn: {
              ...answeredTurn,
              position: malformed && !emptyId ? 0 : 1,
              idempotency_key: ask.idempotency_key,
            },
          });
        }
        default:
          return Response.json({}, { status: 404 });
      }
    });
    const chatUrl = `${origin}/doc-chats?mode=live${emptyId ? `&chat=${id}` : ""}`;
    await page.goto(chatUrl);
    const composer = page.getByLabel("Question for Doc");
    const status = page.getByRole("status");
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    await composer.fill(question);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    if (scenario === "retry") {
      await expect(status).toHaveText("The question couldn’t be sent. Try again.");
      await retry.click();
    }
    await expect(status).toHaveText("The question couldn’t be sent. Try again.");
    await expect(composer).toHaveValue(question);
    await expect(page).toHaveURL(chatUrl);
    await retry.click();
    await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
    assert.equal(asks.length, malformedAttempt + 1);
    for (const ask of asks) assert.deepEqual(ask, asks[0]);
  });
}

test("Ask Doc opens saved turns, retries the first ask with its original payload, and clears on account change", async (t) => {
  const payloads: unknown[] = [];
  let actor = "joe";
  let state = "queued";
  let firstKey = "";
  let malformed = false;
  const first = () => ({
    ...answeredTurn,
    idempotency_key: firstKey,
    state,
    waiting_reason: state === "queued" ? "Doc isn't set up on your Mac yet." : null,
    answer: state === "answered" ? answeredTurn.answer : null,
  });
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/engine/doc/conversations")
        return Response.json({ conversations: firstKey && actor === "joe" ? [conversation] : [], next_before: null });
      if (path === `/api/engine/doc/conversations/${id}`)
        return actor === "joe"
          ? Response.json(malformed ? { conversation } : { conversation, turns: [first()] })
          : Response.json({}, { status: 404 });
      if (path !== "/api/engine/doc/turns") return Response.json({}, { status: 404 });
      assert.equal(new URL(request.url).searchParams.get("knowledge_draft"), "1");
      assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
      const ask: unknown = await request.json();
      payloads.push(ask);
      assert.ok(ask && typeof ask === "object" && "idempotency_key" in ask && typeof ask.idempotency_key === "string");
      if (!firstKey) firstKey = ask.idempotency_key;
      if (payloads.length < 3) return Response.json({ conversation_id: id, turn: first() }, { status: 202 });
      return Response.json(
        {
          conversation_id: id,
          turn: {
            ...answeredTurn,
            id: "00000000-0000-4000-8000-000000000003",
            position: 2,
            question: "Any follow-ups?",
            state: "working",
            idempotency_key: ask.idempotency_key,
            context: null,
            answer: null,
            waiting_reason: null,
          },
        },
        { status: 202 },
      );
    },
    () => actor,
  );
  await page.clock.install();
  const evalViolations: string[] = [];
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      if (event.blockedURI === "eval") console.error("Doc chat attempted to evaluate JavaScript");
    });
  });
  page.on("console", (message) => {
    if (message.text() === "Doc chat attempted to evaluate JavaScript") evalViolations.push(message.text());
  });
  const live = await docSocket(page);
  const navigation = await page.goto(`${origin}/doc-chats?mode=live`);
  assert.match(navigation?.headers()["content-security-policy"] ?? "", /script-src 'self'/);
  const composer = page.getByLabel("Question for Doc");
  await expect(composer).toBeEnabled();
  await composer.fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Doc isn't set up on your Mac yet.")).toBeVisible();
  assert.match(page.url(), /[?&]chat=/);
  await page.reload();
  await expect(page.getByText("Doc isn't set up on your Mac yet.")).toBeVisible();
  malformed = true;
  await page.reload();
  await expect(page.getByText("Chats couldn’t be loaded.")).toBeVisible();
  malformed = false;
  await page.getByRole("button", { name: "Retry loading" }).click();
  await expect(page.getByText("Doc isn't set up on your Mac yet.")).toBeVisible();
  await page.getByRole("link", { name: "New chat" }).click();
  state = "failed";
  await page.getByRole("button", { name: "Recent chats", exact: true }).click();
  await page.getByRole("link", { name: question }).click();
  await expect(page.getByText("Doc couldn’t answer.")).toBeVisible();
  state = "queued";
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText("Doc isn't set up on your Mac yet.")).toBeVisible();
  assert.deepEqual(payloads[1], payloads[0]);
  state = "answered";
  await live.notice();
  await expect(page.getByText("One example deal is open.")).toBeVisible();
  await composer.fill("Any follow-ups?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(/^Doc is working · /)).toBeVisible();
  assert.deepEqual(payloads[2], {
    question: "Any follow-ups?",
    idempotency_key: Reflect.get(Object(payloads[2]), "idempotency_key"),
    conversation_id: id,
  });
  await composer.fill("An unsent follow-up");
  actor = "dell";
  await live.notice();
  await expect(page).toHaveURL(`${origin}/public-shell/session-ended.html`);
  await expect(page.getByText(question, { exact: true })).toHaveCount(0);
  await expect(page.getByText("One example deal is open.")).toHaveCount(0);
  await expect(composer).toHaveCount(0);
  const foreign = await page.request.get(`${origin}/api/engine/doc/conversations/${id}`);
  assert.equal(foreign.status(), 404);
  assert.deepEqual(evalViolations, []);
});

for (const storageBlocked of [false, true]) {
  test(`Ask Doc question drafts ${storageBlocked ? "are optional when storage is blocked" : "survive reload until sent or the session ends"}`, async (t) => {
    let actor = "joe";
    const errors: Error[] = [];
    const { page, origin } = await docChatFixture(
      t,
      async (request) => {
        switch (new URL(request.url).pathname) {
          case "/api/engine/doc/conversations":
            return Response.json({ conversations: [conversation], next_before: null });
          case detailPath:
            return Response.json({ conversation, turns: [] });
          case "/api/engine/doc/turns": {
            const { idempotency_key } = await request.json();
            return Response.json({ conversation_id: id, turn: { ...answeredTurn, idempotency_key } });
          }
          default:
            return new Response(null, { status: 404 });
        }
      },
      () => actor,
    );
    if (storageBlocked) {
      await page.addInitScript(() => {
        for (const name of ["localStorage", "sessionStorage"]) {
          Object.defineProperty(window, name, {
            get() {
              throw new DOMException("Storage blocked", "SecurityError");
            },
          });
        }
      });
    }
    page.on("pageerror", (error) => errors.push(error));
    const start = `${origin}/doc-chats?mode=live`;
    const chat = `${start}&chat=${id}`;
    const composer = page.getByLabel("Question for Doc");
    await page.goto(chat);
    await composer.fill(question);
    await page.reload();
    await expect(composer).toBeEnabled();
    await expect(composer).toHaveValue(storageBlocked ? "" : question);
    if (storageBlocked) {
      await composer.fill(question);
    } else {
      await page.goto(start);
      await expect(composer).toBeEnabled();
      await expect(composer).toHaveValue("");
      await page.getByRole("button", { name: "Recent chats", exact: true }).click();
      await page.getByRole("link", { name: question }).click();
      await expect(composer).toHaveValue(question);
    }
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
    await page.reload();
    await expect(composer).toBeEnabled();
    await expect(composer).toHaveValue("");

    if (!storageBlocked) {
      await composer.fill("Draft before account change");
      await page.goto(start);
      await composer.fill("Unsent first question");
      await page.reload();
      await expect(composer).toHaveValue("Unsent first question");
      // Retire the old document before the fixture starts answering as the next partner.
      await page.goto("about:blank");
      actor = "dell";
      await page.goto(start, { waitUntil: "commit" });
      await expect(composer).toBeEnabled();
      await expect(composer).toHaveValue("");
      await page.goto(chat);
      await expect(composer).toBeEnabled();
      await expect(composer).toHaveValue("");
      await composer.fill("Draft before sign-out");
    }
    await page.evaluate(async () => {
      const { privateSession } = await import(String("/js/private-session.js"));
      privateSession().revoke("signed-out");
    });
    await expect(page).toHaveURL(`${origin}/public-shell/session-ended.html`);
    await page.goto(chat);
    await expect(composer).toBeEnabled();
    await expect(composer).toHaveValue("");
    if (!storageBlocked) {
      // Leave the old account’s document before it can replace the next navigation with a session reload.
      await page.goto("about:blank");
      actor = "joe";
      await page.goto(chat, { waitUntil: "commit" });
      await expect(composer).toBeEnabled();
      await expect(composer).toHaveValue("");
      await page.goto(start);
      await expect(composer).toBeEnabled();
      await expect(composer).toHaveValue("");
    }
    assert.deepEqual(errors, []);
  });
}

const otherId = "00000000-0000-4000-8000-000000000021";
const otherConversation = { id: otherId, title: "Who is the example contact?", created_at };
const firstDraft = "Which example deals are still open this month?";
const otherDraft = "Who is the example contact at the north campus?";

async function questionDraftFixture(
  t: TestContext,
  conversations: { id: string; title: string; created_at: string }[] = [conversation],
) {
  return docChatFixture(t, async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations") return Response.json({ conversations, next_before: null });
    const detail = conversations.find((row) => path === `/api/engine/doc/conversations/${row.id}`);
    if (detail) return Response.json({ conversation: detail, turns: [] });
    if (path === "/api/engine/doc/turns") {
      const { question: asked, idempotency_key, conversation_id } = await request.json();
      const chat = conversations.find((row) => row.id === conversation_id) ?? conversation;
      return Response.json({
        conversation_id: chat.id,
        turn: { ...answeredTurn, id: chat.id, question: asked, idempotency_key },
      });
    }
    return new Response(null, { status: 404 });
  });
}

const questionPdf = { name: "Example.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 example") };
const questionPhoto = {
  name: "Example.png",
  mimeType: "image/png",
  buffer: Buffer.from("89504e470d0a1a0a", "hex"),
};

test("Doc sends only the selected question files and asks for fresh uploads after a lost claim", async (t) => {
  const asks: {
    ask: { question: string; idempotency_key: string; conversation_id?: string };
    files: [string, string, Buffer][];
    multipart: boolean;
  }[] = [];
  let uploadedTurn: (Omit<typeof answeredTurn, "answer"> & { answer: null; idempotency_key: string }) | undefined;
  let loseReceipt = true;
  let claimLost = false;
  let engineReportsFiles = false;
  const { page, origin } = await docChatFixture(t, async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations") return Response.json({ conversations: [], next_before: null });
    if (path === `/api/engine/doc/conversations/${id}`)
      return Response.json({
        conversation,
        turns: uploadedTurn
          ? [
              {
                ...uploadedTurn,
                state: claimLost ? "failed" : "waiting",
                ...(engineReportsFiles && { has_question_files: true }),
              },
            ]
          : [],
      });
    if (path !== "/api/engine/doc/turns") return new Response(null, { status: 404 });
    const type = request.headers.get("content-type");
    const form = type?.startsWith("multipart/form-data") ? await request.formData() : undefined;
    const askPart = form?.get("ask");
    const ask = form ? JSON.parse(typeof askPart === "string" ? askPart : "null") : await request.json();
    const files = await Promise.all(
      (form?.getAll("files") ?? []).map(async (file) => {
        assert.ok(file instanceof File);
        return [file.name, file.type, Buffer.from(await file.arrayBuffer())] satisfies [string, string, Buffer];
      }),
    );
    asks.push({ ask, files, multipart: !!form });
    if (form && loseReceipt) {
      loseReceipt = false;
      return Response.json({}, { status: 503 });
    }
    const turn = {
      ...answeredTurn,
      id: form ? answeredTurn.id : otherId,
      position: form ? 1 : 2,
      question: ask.question,
      idempotency_key: ask.idempotency_key,
      state: form ? "waiting" : "answered",
      answer: form ? null : answeredTurn.answer,
    };
    if (form) uploadedTurn = { ...turn, answer: null };
    return Response.json({ conversation_id: id, turn }, { status: 202 });
  });
  await page.clock.install();
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live`);
  const field = page.getByLabel("Question for Doc");
  const send = page.getByRole("button", { name: "Send", exact: true });
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  const guidance = page.getByText("Doc couldn’t finish this question. Attach the files again and send a new question.");
  await field.fill("Read the example photo");
  await field.evaluate((node) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["%PDF-1.7 example"], "Example.pdf", { type: "application/pdf" }));
    node.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  });
  const [picker] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Attach files" }).click(),
  ]);
  await picker.setFiles(questionPhoto);
  await expect(page.getByText(questionPdf.name, { exact: true })).toBeVisible();
  await expect(page.getByText(questionPhoto.name, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: `Remove ${questionPdf.name}` }).click();
  await send.click();
  const photo = page.getByRole("button", { name: `Remove ${questionPhoto.name}` });
  await expect(photo).toBeVisible();
  await retry.click();
  await expect(page.getByText("Sends when Doc finishes")).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
  claimLost = true;
  await live.notice();
  await expect(guidance).toBeVisible();
  await expect(photo).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  assert.deepEqual(asks[1], asks[0]);
  assert.deepEqual(asks[0], {
    ask: { question: "Read the example photo", idempotency_key: asks[0]?.ask.idempotency_key },
    files: [[questionPhoto.name, questionPhoto.mimeType, questionPhoto.buffer]],
    multipart: true,
  });
  assert.match(asks[0]?.ask.idempotency_key ?? "", /^[a-f0-9-]{36}$/);
  engineReportsFiles = true;
  await page.reload();
  await expect(guidance).toBeVisible();
  await expect(retry).toHaveCount(0);
  await field.fill("A fresh example question");
  await send.click();
  await expect(field).toHaveValue("");
  assert.deepEqual(asks[2], {
    ask: { question: "A fresh example question", idempotency_key: asks[2]?.ask.idempotency_key, conversation_id: id },
    files: [],
    multipart: false,
  });
  assert.notEqual(asks[2]?.ask.idempotency_key, asks[0]?.ask.idempotency_key);
});

test("Doc explains question file limits and keeps chips available after upload refusals", async (t) => {
  const refusals = [
    [422, "unsupported_file"],
    [422, "too_large"],
    [413, "too_large"],
    [409, "key_reuse"],
  ] as const;
  const keys: string[] = [];
  const { page, origin } = await docChatFixture(t, async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations") return Response.json({ conversations: [], next_before: null });
    if (path !== "/api/engine/doc/turns") return new Response(null, { status: 404 });
    const form = await request.formData();
    keys.push(JSON.parse(String(form.get("ask"))).idempotency_key);
    const refusal = refusals[keys.length - 1];
    assert.ok(refusal);
    return Response.json({ error: refusal[1] }, { status: refusal[0] });
  });
  await page.goto(`${origin}/doc-chats?mode=live`);
  const field = page.getByLabel("Question for Doc");
  const input = page.getByLabel("Choose question files");
  const send = page.getByRole("button", { name: "Send", exact: true });
  const remove = page.getByRole("button", { name: `Remove ${questionPdf.name}` });
  const sizeMessage = "Choose files that total 5 MB or less.";
  await field.fill("Read the example PDF");
  await input.setInputFiles({ ...questionPdf, name: "Example.txt", mimeType: "text/plain" });
  await expect(page.getByText("Choose a PDF, JPEG, PNG or WebP file.")).toBeVisible();
  await input.setInputFiles(
    Array.from({ length: 5 }, (_, index) => ({ ...questionPdf, name: `Example ${index}.pdf` })),
  );
  await expect(page.getByText("Attach up to four files.")).toBeVisible();
  await input.setInputFiles([questionPdf, { ...questionPhoto, buffer: Buffer.alloc(5_000_000) }]);
  await expect(page.getByText(sizeMessage)).toBeVisible();
  await expect(remove).toHaveCount(0);
  assert.equal(keys.length, 0);
  await input.setInputFiles(questionPdf);
  for (const message of [
    "Doc couldn’t read one of these files. Remove it and choose a valid PDF, JPEG, PNG or WebP.",
    sizeMessage,
    sizeMessage,
    "This upload was already used for a different question. Send again to start a new attempt.",
  ]) {
    await send.click();
    await expect(page.getByRole("alert").filter({ hasText: message })).toBeVisible();
    await expect(remove).toBeEnabled();
    await expect(field).toHaveValue("Read the example PDF");
  }
  assert.equal(keys.length, refusals.length);
  assert.equal(new Set(keys).size, refusals.length);
  await remove.click();
  await expect(remove).toHaveCount(0);
});

test("A half-typed Doc question comes back after a reload, with the cursor at the end", async (t) => {
  const { page, origin } = await questionDraftFixture(t);
  const composer = page.getByLabel("Question for Doc");
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await composer.fill(firstDraft);
  await page.reload();
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue(firstDraft);
  await expect(composer).toBeFocused();
  assert.equal(await composer.evaluate((box: HTMLTextAreaElement) => box.selectionStart), firstDraft.length);
  assert.equal(await composer.evaluate((box: HTMLTextAreaElement) => box.selectionEnd), firstDraft.length);
});

test("A half-typed Doc question is still there after the tab is closed", async (t) => {
  const { page, origin } = await questionDraftFixture(t);
  const chat = `${origin}/doc-chats?mode=live&chat=${id}`;
  await page.goto(chat);
  await page.getByLabel("Question for Doc").fill(firstDraft);
  const next = await page.context().newPage();
  t.after(() => next.close());
  await next.goto(chat);
  const composer = next.getByLabel("Question for Doc");
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue(firstDraft);
});

test("Sending a Doc question clears the saved draft", async (t) => {
  const { page, origin } = await questionDraftFixture(t);
  const chat = `${origin}/doc-chats?mode=live&chat=${id}`;
  const composer = page.getByLabel("Question for Doc");
  await page.goto(chat);
  await composer.fill(firstDraft);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
  await expect(composer).toHaveValue("");
  const next = await page.context().newPage();
  t.after(() => next.close());
  await next.goto(chat);
  const restored = next.getByLabel("Question for Doc");
  await expect(restored).toBeEnabled();
  await expect(restored).toHaveValue("");
});

test("Two Doc conversations keep separate drafts", async (t) => {
  const { page, origin } = await questionDraftFixture(t, [conversation, otherConversation]);
  const firstChat = `${origin}/doc-chats?mode=live&chat=${id}`;
  const otherChat = `${origin}/doc-chats?mode=live&chat=${otherId}`;
  const composer = page.getByLabel("Question for Doc");
  await page.goto(firstChat);
  await composer.fill(firstDraft);
  await page.goto(otherChat);
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue("");
  await composer.fill(otherDraft);
  const next = await page.context().newPage();
  t.after(() => next.close());
  await next.goto(firstChat);
  const restored = next.getByLabel("Question for Doc");
  await expect(restored).toBeEnabled();
  await expect(restored).toHaveValue(firstDraft);
  await next.goto(otherChat);
  await expect(restored).toBeEnabled();
  await expect(restored).toHaveValue(otherDraft);
});

test("New chat keeps a draft already typed on a new chat and drops it when leaving a conversation", async (t) => {
  const { page, origin } = await questionDraftFixture(t);
  const composer = page.getByLabel("Question for Doc");
  const newChat = page.getByRole("link", { name: "New chat" }).first();
  await page.goto(`${origin}/doc-chats?mode=live`);
  await expect(composer).toBeEnabled();
  await composer.fill(firstDraft);
  await newChat.click();
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue(firstDraft);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(composer).toBeEnabled();
  await newChat.click();
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue("");
});

test("Emptying the Doc question box clears its saved draft", async (t) => {
  const { page, origin } = await questionDraftFixture(t);
  const chat = `${origin}/doc-chats?mode=live&chat=${id}`;
  const composer = page.getByLabel("Question for Doc");
  await page.goto(chat);
  await composer.fill(firstDraft);
  await composer.fill("");
  await page.reload();
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue("");
});

test("Blocked device storage still lets the partner type and send a Doc question", async (t) => {
  const { page, origin } = await questionDraftFixture(t);
  await page.addInitScript(() => {
    const fail = () => {
      throw new DOMException("Storage blocked", "SecurityError");
    };
    for (const target of [window.localStorage, window.sessionStorage]) {
      target.setItem = fail;
      target.getItem = fail;
      target.removeItem = fail;
    }
  });
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  const composer = page.getByLabel("Question for Doc");
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(composer).toBeEnabled();
  await composer.fill(firstDraft);
  await expect(composer).toHaveValue(firstDraft);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
  assert.deepEqual(errors, []);
});

test("Doc accepts engine IDs without RFC version or variant bits", async (t) => {
  const engineId = "11111111-2222-3333-4444-555555555555";
  const engineConversation = { ...conversation, id: engineId };
  const { page, origin } = await docChatFixture(t, async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [engineConversation], next_before: engineId });
    if (path === `/api/engine/doc/conversations/${engineId}`)
      return Response.json({ conversation: engineConversation, turns: [] });
    if (path === "/api/engine/doc/turns") {
      const ask = await request.json();
      assert.equal(ask.conversation_id, engineId);
      return Response.json({
        conversation_id: engineId,
        turn: { ...answeredTurn, id: engineId, idempotency_key: engineId },
      });
    }
    return Response.json({}, { status: 404 });
  });
  await page.goto(`${origin}/doc-chats?mode=live`);
  await page.getByRole("button", { name: "Recent chats", exact: true }).click();
  await page.getByRole("link", { name: question }).click();
  await page.getByLabel("Question for Doc").fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
});

test("Backup answers are marked while Mac answers and waiting questions are not", async (t) => {
  let source: string | null = "backup";
  const { page, origin } = await docChatFixture(t, (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path === `/api/engine/doc/conversations/${id}`)
      return Response.json({
        conversation,
        turns: [
          {
            ...answeredTurn,
            idempotency_key: id,
            answered_by: source,
            state: source ? "answered" : "queued",
            answer: source ? answeredTurn.answer : null,
            waiting_reason: source ? null : "Doc answers when your Mac is on.",
          },
        ],
      });
    return Response.json({}, { status: 404 });
  });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText("Answered by backup")).toBeVisible();
  source = "mac";
  await page.reload();
  await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
  await expect(page.getByText("Answered by backup")).toHaveCount(0);
  source = "future-source";
  await page.reload();
  await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
  await expect(page.getByText("Answered by backup")).toHaveCount(0);
  source = null;
  await page.reload();
  await expect(page.getByText("Doc answers when your Mac is on.")).toBeVisible();
  await expect(page.getByText("Answered by backup")).toHaveCount(0);
});

test("A reopened Doc question keeps its place and lets the partner draft a follow-up as it refreshes", async (t) => {
  const waitingLines = [
    "Doc answers when your Mac is on.",
    "Doc is paused until your model's plan resets.",
    "On the Mac that runs Doc, sign in again to the AI app Doc was set up with.",
    "Doc is waiting for a free slot on your Mac.",
    "Doc is waiting for a new reason.",
  ] as const;
  const saved = { ...answeredTurn, idempotency_key: id };
  let state = "queued";
  let waitingReason: string | null = waitingLines[0];
  const detailPath = `/api/engine/doc/conversations/${id}`;
  const { page, origin } = await docChatFixture(t, (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path === detailPath)
      return Response.json({
        conversation,
        turns: [{ ...saved, state, waiting_reason: waitingReason, answer: state === "answered" ? saved.answer : null }],
      });
    return Response.json({}, { status: 404 });
  });
  const docReads: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/engine/doc/")) docReads.push(path);
  });
  await pausedClock(page, new Date(created_at));
  const url = `${origin}/doc-chats?mode=live&chat=${id}`;
  const live = await docSocket(page);
  await page.goto(url);
  await expect(page.getByText(waitingLines[0], { exact: true })).toBeVisible();
  const composer = page.getByLabel("Question for Doc");
  const send = page.getByRole("button", { name: "Send", exact: true });
  await page.locator('input[type="file"]').setInputFiles(questionPdf);
  const attachment = page.getByRole("button", { name: `Remove ${questionPdf.name}` });
  await expect(attachment).toBeVisible();
  await composer.fill("Any follow-ups?");
  await expect(send).toBeEnabled();

  for (const waiting_reason of waitingLines.slice(1)) {
    waitingReason =
      waiting_reason === "On the Mac that runs Doc, sign in again to the AI app Doc was set up with."
        ? "Sign in to Claude Code on your Mac."
        : waiting_reason === "Doc is paused until your model's plan resets."
          ? "Doc is paused until your Claude plan resets."
          : waiting_reason;
    await live.notice();
    await expect(page.getByText(waiting_reason, { exact: true })).toBeVisible();
  }
  state = "working";
  waitingReason = null;
  await live.notice();
  await expect(page.getByText(/^Doc is working · /)).toBeVisible();

  state = "answered";
  await live.notice();
  await expect(page.getByText(saved.answer.text)).toBeVisible();
  await expect(page.getByText(question, { exact: true }).and(page.locator("p"))).toHaveCount(1);
  await expect(page.getByRole("button", { name: /Check for answer|Refresh chat/ })).toHaveCount(0);
  await expect(page).toHaveURL(url);
  await expect(composer).toHaveValue("Any follow-ups?");
  await expect(composer).toBeFocused();
  await expect(attachment).toBeVisible();
  await expect(send).toBeEnabled();

  await page.clock.runFor(15_000);
  const linkPath = "/api/engine/doc/link";
  const sharesPath = "/api/engine/doc/shares";
  assert.equal(docReads.filter((path) => path === "/api/engine/doc/conversations").length, 1);
  assert.equal(
    docReads.filter((path) => path === sharesPath).length,
    1,
    "turn refresh does not reload incoming shares",
  );
  assert.equal(
    docReads.filter((path) => path === linkPath).length,
    waitingLines.length + 2,
    "the Mac status is read once on load and again each time the question's state changes",
  );
});

const detailPath = `/api/engine/doc/conversations/${id}`;
const optedInDetailPath = `${detailPath}?knowledge_draft=1`;
const queuedTurn = { ...answeredTurn, idempotency_key: id, state: "queued", answer: null };
const answered = { ...answeredTurn, idempotency_key: id };

function waitingChat(t: TestContext) {
  return docChatFixture(t, (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath:
        return Response.json({ conversation, turns: [queuedTurn] });
      default:
        return Response.json({}, { status: 404 });
    }
  });
}

async function openWaitingChat(page: Awaited<ReturnType<typeof waitingChat>>["page"], origin: string) {
  const initialShares = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/engine/doc/shares",
  );
  const initialLink = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/engine/doc/link");
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText(/^Doc is working · /)).toBeVisible();
  await Promise.all([initialShares, initialLink]);
}

test("Back reloads Ask Doc once and a failed session check cannot read the saved chat", async (t) => {
  const { page, origin } = await waitingChat(t);
  await pausedClock(page, new Date(created_at));
  const url = `${origin}/doc-chats?mode=live&chat=${id}`;
  await page.goto(url);
  await expect(page.getByText(/^Doc is working · /)).toBeVisible();
  const composer = page.getByLabel("Question for Doc");
  await composer.fill("An unsent Back follow-up");

  let reloads = 0;
  let detailReads = 0;
  await page.route(url, (route) => {
    reloads++;
    return route.continue();
  });
  await page.route(
    (url) => url.pathname === detailPath,
    (route) => {
      detailReads++;
      return route.fulfill({ json: { conversation, turns: [answered] } });
    },
  );
  const sessionUrl = "**/auth/session";
  await page.route(sessionUrl, (route) => route.fulfill({ status: 503 }));
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow")));
  assert.equal(reloads, 0);

  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await expect(page.getByRole("button", { name: "Retry loading" })).toBeVisible({ timeout: 5_000 });
  await page.clock.runFor(5_000);
  assert.equal(reloads, 1);
  assert.equal(detailReads, 0);
  await expect(page.getByText(/^Doc is working · /)).toHaveCount(0);

  await page.unroute(sessionUrl);
  await page.getByRole("button", { name: "Retry loading" }).click();
  await expect(page.getByText(answered.answer.text)).toBeVisible();
  await expect(composer).toHaveValue("An unsent Back follow-up");
  assert.equal(detailReads, 1);
  assert.equal(reloads, 1);
});

test("Ask Doc waits for notices and catches up after a socket disconnect", async (t) => {
  let waitingReason: string | null = null;
  let finished = false;
  let reads = 0;
  const { page, origin } = await docChatFixture(t, (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path === detailPath) {
      reads++;
      return Response.json({
        conversation,
        turns: [finished ? answered : { ...queuedTurn, waiting_reason: waitingReason }],
      });
    }
    return Response.json({}, { status: 404 });
  });
  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page, { autoHello: false });
  await openWaitingChat(page, origin);

  const initialRead = page.waitForResponse(`${origin}${optedInDetailPath}`);
  await live.hello();
  await initialRead;
  await live.disconnect();
  waitingReason = "Doc answers when your Mac is on.";
  await live.resume("replay");
  await expect(page.getByText("Doc answers when your Mac is on.", { exact: true })).toBeVisible();

  const before = reads;
  await live.notice(id, "deal");
  await page.clock.fastForward(130_000);
  assert.equal(reads, before, "clock ticks and other topics do not read the turn");

  await live.disconnect();
  finished = true;
  await live.resume("reset");
  await expect(page.getByText(answered.answer.text)).toBeVisible();
  assert.equal(reads, before + 1, "reset reads the visible turn once");
});

for (const [failure, wake] of [
  ["503", "backoff"],
  ["503", "focus"],
  ["503", "visibility"],
  ["invalid JSON", "backoff"],
  ["invalid schema", "backoff"],
] as const) {
  test(`Ask Doc recovers from a final live read with ${failure} on ${wake}`, async (t) => {
    let finished = false;
    let finalReads = 0;
    const { page, origin } = await docChatFixture(t, (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/engine/doc/conversations")
        return Response.json({ conversations: [conversation], next_before: null });
      if (path !== detailPath) return Response.json({}, { status: 404 });
      if (finished && ++finalReads === 1) {
        if (failure === "503") return Response.json({}, { status: 503 });
        if (failure === "invalid JSON") return new Response("{", { headers: { "content-type": "application/json" } });
        return Response.json({ conversation });
      }
      return Response.json({ conversation, turns: [finished ? answered : queuedTurn] });
    });
    await pausedClock(page, new Date(created_at));
    const live = await docSocket(page, { autoHello: false });
    await openWaitingChat(page, origin);
    const initialRead = page.waitForResponse(`${origin}${optedInDetailPath}`);
    await live.hello();
    await initialRead;

    const composer = page.getByLabel("Question for Doc");
    await page.locator('input[type="file"]').setInputFiles(questionPdf);
    await composer.fill("Keep this follow-up");
    const failedRead = page.waitForResponse(
      (response) => response.url().endsWith(optedInDetailPath) && response.status() === (failure === "503" ? 503 : 200),
    );
    finished = true;
    await live.notice();
    await failedRead;
    await expect(page.getByText(/^Doc is working · /)).toBeVisible();

    if (wake === "backoff") {
      await expect
        .poll(async () => {
          await page.clock.runFor(1_000);
          return finalReads;
        })
        .toBe(2);
    } else if (wake === "focus") {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    } else {
      const visibility = (hidden: boolean) => {
        Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
        document.dispatchEvent(new Event("visibilitychange"));
      };
      await page.evaluate(visibility, true);
      await page.clock.runFor(5_000);
      assert.equal(finalReads, 1, "the hidden page has no retry timer");
      await page.evaluate(visibility, false);
    }
    await expect(page.getByText(answered.answer.text)).toBeVisible();
    await expect(composer).toHaveValue("Keep this follow-up");
    await expect(composer).toBeFocused();
    await expect(page.getByRole("button", { name: `Remove ${questionPdf.name}` })).toBeVisible();
    await page.clock.runFor(5_000);
    assert.equal(finalReads, 2, "a successful read clears its retry");
  });
}

test("An unavailable chat keeps the unsent question and other recent chats for the same account", async (t) => {
  const other = { ...conversation, id: answeredTurn.id, title: "Another example chat" };
  let unavailable = false;
  const { page, origin } = await docChatFixture(t, (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation, other], next_before: null });
    if (path === detailPath && !unavailable) return Response.json({ conversation, turns: [queuedTurn] });
    return Response.json({}, { status: 404 });
  });
  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText(/^Doc is working · /)).toBeVisible();
  const composer = page.getByLabel("Question for Doc");
  const otherChat = page.getByRole("link", { name: other.title });
  await page.getByRole("button", { name: "Recent chats", exact: true }).click();
  await expect(otherChat).toBeVisible();
  await composer.fill("An unsent follow-up");

  unavailable = true;
  await live.notice();
  await expect(page.getByRole("status")).toHaveText("Conversation unavailable");
  await expect(composer).toHaveValue("An unsent follow-up");
  await expect(composer).toBeEnabled();
  await expect(otherChat).toBeVisible();
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
});

test("Ask Doc retries an exhausted read when the budget refills", async (t) => {
  const { page, origin } = await waitingChat(t);
  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page);
  await openWaitingChat(page, origin);

  const reads = await page.evaluateHandle(
    async ({ detailPath, conversation, answered }) => {
      const { privateSession } = await import(String("/js/private-session.js"));
      const session = privateSession();
      const paths: string[] = [];
      window.fetch = async (input) => {
        const path = String(input);
        if (path === "/fixture/other-read") return Response.json({});
        paths.push(path);
        if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "joe-test" });
        if (path === detailPath) return Response.json({ conversation, turns: [answered] });
        return Response.json({}, { status: 404 });
      };
      await Promise.allSettled(Array.from({ length: 600 }, () => session.fetch("/fixture/other-read")));
      return paths;
    },
    { detailPath: optedInDetailPath, conversation, answered },
  );
  const paused = page.getByRole("status", { includeHidden: true }).filter({ hasText: /paused/i });
  await live.notice();
  await expect(paused).toHaveCount(1);
  assert.deepEqual(await reads.jsonValue(), [], "the first chat read is refused");
  await page.keyboard.press("Shift");
  const noticesAfterInput = await paused.count();
  await expect
    .poll(async () => {
      await page.clock.fastForward(5_000);
      return (await reads.jsonValue()).includes(optedInDetailPath);
    })
    .toBe(true);
  await expect(page.getByText(answered.answer.text)).toBeVisible();
  assert.deepEqual(
    (await reads.jsonValue()).filter((path) => path !== "/api/engine/doc/link"),
    [optedInDetailPath],
    "the retained notice reads after the budget refills",
  );
  assert.equal(noticesAfterInput, 1, "input does not clear the pause");
  await expect(paused).toHaveCount(0);
  await reads.dispose();
});

test("Doc links to app records and renders other source labels as text", async (t) => {
  const ref = { kind: "deal", id };
  const href = `/deals?deal=${id}`;
  const unsafe = [
    { ref, label: "Script source", href: "javascript:void(0)" },
    { ref, label: "External source", href: "https://example.test/deal" },
    { ref, label: "Network-path source", href: "//example.test/deal" },
    { ref, label: "Backslash source", href: "/\\example.test/deal" },
    { ref, label: "Data source", href: "data:text/plain,example" },
  ];
  const turn = {
    ...answeredTurn,
    idempotency_key: id,
    answer: {
      ...answeredTurn.answer,
      sources: [{ ref, label: "Example deal record", href }, ...unsafe],
    },
  };
  const { page, origin } = await docChatFixture(t, (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path === `/api/engine/doc/conversations/${id}`) return Response.json({ conversation, turns: [turn] });
    return Response.json({}, { status: 404 });
  });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByRole("link", { name: "Example deal record" })).toHaveAttribute("href", href);
  for (const { label } of unsafe) {
    await expect(page.getByText(label, { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: label })).toHaveCount(0);
  }
});

test("Session invalidation aborts an in-flight Doc refresh and clears the chat", async (t) => {
  const waiting = "Doc answers when your Mac is on.";
  const turn = { ...answeredTurn, idempotency_key: id, state: "queued", answer: null, waiting_reason: waiting };
  const detailPath = `/api/engine/doc/conversations/${id}`;
  const { page, origin } = await docChatFixture(t, (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path === detailPath) return Response.json({ conversation, turns: [turn] });
    return Response.json({}, { status: 404 });
  });
  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText(waiting, { exact: true })).toBeVisible();
  const composer = page.getByLabel("Question for Doc");
  await composer.fill("Any follow-ups?");

  let requests = 0;
  await page.route(`${origin}${optedInDetailPath}`, () => {
    requests++;
  });
  const started = page.waitForRequest(`${origin}${optedInDetailPath}`);
  await live.notice();
  const request = await started;
  const aborted = page.waitForEvent("requestfailed", (failed) => failed === request);
  await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
  await aborted;
  await expect(page.getByRole("status")).toHaveText("Sign in again to open your chats.");
  await expect(page.getByText(question, { exact: true })).toHaveCount(0);
  await expect(composer).toHaveValue("");
  await page.clock.runFor(15_000);
  assert.equal(requests, 1);
});

test("Unmounting Ask Doc cancels its live read and leaves the tab socket running", async (t) => {
  const { page, origin } = await waitingChat(t);
  const url = `${origin}/doc-chats?mode=live&chat=${id}`;
  await page.route(url, async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace('<main id="main"', '<main id="fixture-doc-host"');
    await route.fulfill({ response, body });
  });
  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page);
  await page.goto(url);
  const dispose = await page.evaluateHandle(async () => {
    const { mountDocChat } = await import(String("/js/ui-doc-chat.generated.js"));
    const host = document.getElementById("fixture-doc-host");
    if (!host) throw Error("Missing Doc fixture host");
    host.id = "main";
    return mountDocChat(host);
  });
  await expect(page.getByText(/^Doc is working · /)).toBeVisible();

  const requests = await page.evaluateHandle((path) => {
    const observed = { reads: 0, aborted: false };
    const fetch = window.fetch;
    window.fetch = (input, init) => {
      if (input !== path) return fetch(input, init);
      observed.reads++;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          observed.aborted = true;
          reject(init.signal?.reason);
        });
      });
    };
    return observed;
  }, optedInDetailPath);
  await live.notice();
  await expect.poll(() => requests.evaluate(({ reads }) => reads)).toBe(1);
  await dispose.evaluate((unmount) => unmount());
  await expect(page.getByLabel("Question for Doc")).toHaveCount(0);
  await expect.poll(() => requests.evaluate(({ aborted }) => aborted)).toBe(true);
  await live.notice();
  await page.clock.runFor(1000);
  assert.deepEqual(await requests.jsonValue(), { reads: 1, aborted: true });
  await requests.dispose();
  await dispose.dispose();
});

const confirmationPath = `/api/engine/doc/turns/${answeredTurn.id}/confirmation`;
const deal = { ref: { kind: "deal", id }, label: "Example deal", href: `/deals?deal=${id}` };
const savedId = "00000000-0000-4000-8000-000000000004";
const draftHref = `/inbox/card/${encodeURIComponent(`reply_draft:${savedId}`)}`;

const knowledgeHref = `/knowledge?item=${savedId}&version=2`;
const knowledgeProposal = {
  kind: "knowledge_draft",
  knowledge_kind: "company_rule",
  revision: { title: "Example guidance", notes: "Example notes", amount: 10 },
  scopes: [{ concept: "example_concept", deal_kind: "example_deal" }],
  topics: ["example_topic"],
  sources: [{ locator: "Synthetic source" }],
  gate_on: ["advisory"],
  concept_links: [],
  supersedes_item_ids: [id],
};

async function knowledgeDraftFixture(
  t: TestContext,
  {
    lesson = false,
    liveRefresh = false,
    refuse,
    settleOnRefusal = false,
  }: {
    lesson?: boolean;
    liveRefresh?: boolean;
    refuse?: () => Response | Promise<Response>;
    settleOnRefusal?: boolean;
  } = {},
) {
  const proposal = lesson
    ? { ...knowledgeProposal, knowledge_kind: "lesson", gate_on: [], supersedes_item_ids: [] }
    : knowledgeProposal;
  const turn = {
    ...answeredTurn,
    idempotency_key: answeredTurn.id,
    answer: { ...answeredTurn.answer, proposal },
  };
  const writes: { idempotency_key: string; action: string; edits?: unknown }[] = [];
  const requestBodies: string[] = [];
  let published = !liveRefresh;
  let receipt: object | null = null;
  const { page, origin } = await docChatFixture(t, async (request) => {
    const url = new URL(request.url);
    switch (url.pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath:
        return Response.json({
          conversation,
          turns: [
            !published
              ? { ...turn, state: "queued", answer: null }
              : url.searchParams.get("knowledge_draft") === "1"
                ? { ...turn, confirmation: receipt }
                : { ...turn, answer: { ...turn.answer, proposal: null } },
          ],
        });
      case confirmationPath: {
        assert.equal(request.method, "POST");
        const raw = await request.text();
        requestBodies.push(raw);
        const body: (typeof writes)[number] = JSON.parse(raw);
        writes.push(body);
        const refusal = writes.length === 1 && refuse;
        if (refusal && !settleOnRefusal) return refusal();
        receipt ??= {
          kind: "knowledge_draft",
          action: body.action,
          status: body.action === "save_draft" ? "draft" : lesson ? "reference" : "approved",
          item_id: savedId,
          version: 2,
          href: knowledgeHref,
        };
        return refusal ? refusal() : Response.json({ result: receipt, ...(writes.length > 1 && { replayed: true }) });
      }
      default:
        return Response.json({}, { status: 404 });
    }
  });
  const live = liveRefresh ? await docSocket(page) : undefined;
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  return {
    page,
    writes,
    requestBodies,
    card: page.getByRole("region", { name: "Knowledge draft" }),
    async refreshDraft() {
      published = true;
      await live?.notice();
    },
  };
}

test("Doc live refresh reveals a Knowledge draft and reconciles its frozen save", async (t) => {
  const { page, card, writes, refreshDraft } = await knowledgeDraftFixture(t, {
    liveRefresh: true,
    refuse: () => new Response(null, { status: 504 }),
    settleOnRefusal: true,
  });
  await expect(page.getByText(/^Doc is working · /)).toBeVisible();
  await refreshDraft();
  await card.getByRole("button", { name: "Save draft for review" }).click();
  await expect(card.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  await expect(card.getByRole("textbox", { name: "Title" })).toBeDisabled();
  await refreshDraft();
  await expect(page.getByRole("link", { name: "Open Knowledge revision" })).toHaveAttribute("href", knowledgeHref);
  await expect(card).toHaveCount(0);
  assert.equal(writes.length, 1);
});

test("Doc saves only changed knowledge fields and reloads the exact revision receipt", async (t) => {
  const { page, card, writes } = await knowledgeDraftFixture(t);
  await expect(card.getByText("Company rule", { exact: true })).toBeVisible({ timeout: 5000 });
  await expect(card.getByText(/shared Knowledge/)).toBeVisible();
  await expect(card.getByRole("textbox", { name: "Source name or link" })).toHaveValue("Synthetic source");
  await expect(card.getByRole("textbox", { name: "Concept", exact: true })).toHaveValue("example_concept");
  await expect(card.getByRole("checkbox", { name: "Advisory" })).toBeChecked();
  await expect(card.getByRole("textbox", { name: /Predecessors/ })).toHaveValue(id);
  assert.equal(writes.length, 0);
  await card.getByRole("textbox", { name: "Title" }).fill("Edited example guidance");
  await card.getByRole("textbox", { name: "Notes" }).fill("");
  await card.getByRole("textbox", { name: /Topics/ }).fill("another_topic");
  await card.getByRole("textbox", { name: /Predecessors/ }).fill("");
  await card.getByRole("textbox", { name: "Source name or link" }).fill("Edited synthetic source");
  await page.reload();
  await expect(card.getByRole("textbox", { name: "Title" })).toHaveValue("Edited example guidance");
  await card.getByRole("button", { name: "Save draft for review" }).click();
  const receipt = page.getByRole("link", { name: "Open Knowledge revision" });
  await expect(receipt).toHaveAttribute("href", knowledgeHref);
  const [write] = writes;
  assert.ok(write);
  assert.match(write.idempotency_key, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  assert.deepEqual(write, {
    idempotency_key: write.idempotency_key,
    action: "save_draft",
    edits: {
      revision: { title: "Edited example guidance", notes: null },
      topics: ["another_topic"],
      supersedes_item_ids: [],
      sources: [{ locator: "Edited synthetic source" }],
    },
  });
  await page.reload();
  await expect(page.getByText("Saved as draft", { exact: true })).toBeVisible();
  await expect(receipt).toHaveAttribute("href", knowledgeHref);
  await expect(card).toHaveCount(0);
  assert.equal(writes.length, 1);
});

for (const lesson of [false, true]) {
  test(`Doc approves a knowledge draft only on explicit selection (${lesson ? "lesson" : "company rule"})`, async (t) => {
    const { page, card, writes } = await knowledgeDraftFixture(t, { lesson });
    await expect(card.getByRole("button", { name: "Approve live now" })).toBeVisible();
    if (lesson) await expect(card.getByText(/historical reference/)).toBeVisible();
    assert.equal(writes.length, 0);
    await card.getByRole("button", { name: "Approve live now" }).click();
    await expect(
      page.getByText(lesson ? "Saved as historical reference" : "Approved live", { exact: true }),
    ).toBeVisible();
    assert.deepEqual(writes, [{ action: "approve_live", idempotency_key: writes[0]?.idempotency_key }]);
  });
}

test("Doc keeps the sign of a Knowledge amount typed one character at a time", async (t) => {
  const { page, card, writes } = await knowledgeDraftFixture(t);
  const amount = card.getByRole("textbox", { name: "Amount", exact: true });
  await amount.fill("");
  await amount.pressSequentially("-0.25");
  assert.equal(await amount.inputValue(), "-0.25");
  await card.getByRole("button", { name: "Approve live now" }).click();
  await expect(page.getByText("Approved live", { exact: true })).toBeVisible();
  assert.partialDeepStrictEqual(writes[0], { action: "approve_live", edits: { revision: { amount: -0.25 } } });
});

test("Doc keeps the Knowledge card editable and sends nothing when session storage is full", async (t) => {
  const { page, card, writes } = await knowledgeDraftFixture(t);
  let posts = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === confirmationPath) posts++;
  });
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === window.sessionStorage) throw new DOMException("Storage full", "QuotaExceededError");
      setItem.call(this, key, value);
    };
  });
  const title = card.getByRole("textbox", { name: "Title" });
  const approve = card.getByRole("button", { name: "Approve live now" });
  await title.fill("Example edit with full storage");
  await approve.click();
  await expect(card.getByRole("alert")).toContainText(/session storage/i, { timeout: 5000 });
  await expect(title).toHaveValue("Example edit with full storage");
  await expect(title).toBeEnabled();
  await expect(approve).toBeEnabled();
  assert.equal(posts, 0);
  assert.equal(writes.length, 0);
});

test("Doc freezes the exact knowledge confirmation through a lost response and retry", async (t) => {
  const started = Promise.withResolvers<void>();
  const result = Promise.withResolvers<Response>();
  t.after(() => result.resolve(new Response(null, { status: 503 })));
  const { page, card, writes, requestBodies } = await knowledgeDraftFixture(t, {
    refuse: () => {
      started.resolve();
      return result.promise;
    },
  });
  await card.getByRole("textbox", { name: "Notes" }).fill("Updated synthetic notes");
  await card.getByRole("textbox", { name: /Topics/ }).fill("example_topic, retry_topic");
  await card.getByRole("button", { name: "Approve live now" }).click();
  await started.promise;
  const title = card.getByRole("textbox", { name: "Title" });
  await expect(title).toBeDisabled();
  await expect(card.getByRole("button", { name: "Save draft for review" })).toHaveCount(0);
  result.resolve(new Response(null, { status: 503 }));
  const reload = card.getByRole("button", { name: "Reload chat" });
  const retry = card.getByRole("button", { name: "Retry", exact: true });
  await expect(retry).toBeEnabled();
  await reload.click();
  await expect(title).toBeDisabled();
  await page.route(
    (url) => url.pathname === confirmationPath,
    (route) => route.abort(),
    { times: 1 },
  );
  await retry.click();
  await expect(retry).toBeEnabled();
  await expect(title).toBeDisabled();
  await retry.click();
  await expect(page.getByText("Approved live", { exact: true })).toBeVisible();
  assert.deepEqual(writes, [writes[0], writes[0]]);
  assert.equal(requestBodies[0], requestBodies[1]);
  assert.partialDeepStrictEqual(writes[0], {
    action: "approve_live",
    edits: { revision: { notes: "Updated synthetic notes" }, topics: ["example_topic", "retry_topic"] },
  });
});

test("Doc reloads a Knowledge receipt when the write committed before the response was lost", async (t) => {
  const { page, card, writes } = await knowledgeDraftFixture(t, {
    refuse: () => new Response(null, { status: 504 }),
    settleOnRefusal: true,
  });
  await card.getByRole("button", { name: "Save draft for review" }).click();
  await card.getByRole("button", { name: "Reload chat" }).click();
  await expect(page.getByText("Saved as draft", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open Knowledge revision" })).toHaveAttribute("href", knowledgeHref);
  await expect(card).toHaveCount(0);
  assert.equal(writes.length, 1);
});

for (const status of [400, 422]) {
  test(`Doc keeps knowledge edits after a ${status} and uses a fresh key for the correction`, async (t) => {
    const invalidTitle = status === 400 ? "" : "Example title to correct";
    const { page, card, writes } = await knowledgeDraftFixture(t, {
      refuse: () =>
        Response.json(
          { error: "invalid_field_value", fields: [status === 400 ? "edits" : "revision.title"] },
          { status },
        ),
    });
    const title = card.getByRole("textbox", { name: "Title" });
    const save = card.getByRole("button", { name: "Save draft for review" });
    await title.fill(invalidTitle);
    await save.click();
    await expect(card.getByRole("alert")).toContainText("Title", { timeout: 5000 });
    await expect(title).toBeEnabled();
    await expect(title).toHaveAttribute("aria-invalid", "true");
    await expect(title).toHaveValue(invalidTitle);
    assert.partialDeepStrictEqual(writes[0], { edits: { revision: { title: invalidTitle } } });
    await title.fill("Corrected example");
    await save.click();
    await expect(page.getByText("Saved as draft", { exact: true })).toBeVisible();
    assert.equal(writes.length, 2);
    assert.notEqual(writes[0]?.idempotency_key, writes[1]?.idempotency_key);
    assert.partialDeepStrictEqual(writes[1], {
      action: "save_draft",
      edits: { revision: { title: "Corrected example" } },
    });
  });
}

for (const code of ["already_confirmed", "version_conflict", "no_proposal", "key_reuse"]) {
  test(`Doc reloads to reconcile a knowledge confirmation conflict (${code})`, async (t) => {
    const settled = code === "already_confirmed";
    const { page, card, writes } = await knowledgeDraftFixture(t, {
      refuse: () => Response.json({ error: code }, { status: 409 }),
      settleOnRefusal: settled,
    });
    const save = card.getByRole("button", { name: "Save draft for review" });
    await save.click();
    await expect(card.getByRole("alert")).toContainText(/Reload/);
    await expect(card.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
    await card.getByRole("button", { name: "Reload chat" }).click();
    if (settled)
      await expect(page.getByRole("link", { name: "Open Knowledge revision" })).toHaveAttribute("href", knowledgeHref);
    else await expect(save).toBeEnabled();
    assert.equal(writes.length, 1);
  });
}

for (const scenario of ["note", "next step", "reply", "unavailable"] as const) {
  test(`Doc confirms an edited proposal for ${scenario}`, async (t) => {
    const note = { kind: "note", target: deal, text: "A proposed note" };
    const proposal =
      scenario === "next step"
        ? { kind: "next_step", target: deal, what: "A proposed step", due_on: "2026-01-02" }
        : scenario === "reply"
          ? {
              kind: "reply_draft",
              target: { ref: { kind: "email", id }, label: "Example email", href: "/inbox" },
              subject: "A proposed subject",
              body: "A proposed reply",
            }
          : note;
    const askKey = "00000000-0000-4000-8000-000000000003";
    const turn = { ...answeredTurn, idempotency_key: askKey, answer: { ...answeredTurn.answer, proposal } };
    const attempts: { idempotency_key: string; edits: unknown }[] = [];
    let result: { kind: string; id: string; href: string; existing?: boolean } | null = null;
    let saves = 0;
    const { page, origin } = await docChatFixture(t, async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({ conversation, turns: [{ ...turn, confirmation: result }] });
        case confirmationPath: {
          assert.equal(request.method, "POST");
          assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
          const command: unknown = await request.json();
          assert.ok(
            command &&
              typeof command === "object" &&
              "idempotency_key" in command &&
              typeof command.idempotency_key === "string" &&
              "edits" in command,
          );
          attempts.push({ idempotency_key: command.idempotency_key, edits: command.edits });
          if (scenario === "unavailable") return Response.json({ error: "not_found" }, { status: 404 });
          if (scenario === "next step")
            return Response.json(
              { error: "open_step_exists", next_step_id: savedId, href: deal.href },
              { status: 409 },
            );
          if (!result) {
            saves++;
            result =
              scenario === "reply"
                ? { kind: "reply_draft", id: savedId, href: draftHref, existing: false }
                : { kind: "note", id: savedId, href: deal.href };
          }
          return Response.json({ result });
        }
        default:
          return Response.json({}, { status: 404 });
      }
    });
    page.setDefaultTimeout(5000);
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    const target = page.getByRole("link", { name: proposal.target.label, exact: true });
    await expect(target).toHaveAttribute("href", proposal.target.href);
    const targetBox = await target.boundingBox();
    assert.ok(targetBox && targetBox.height < 44, "an in-sentence link keeps its line height");
    const card = page.locator(".doc-chat__proposal");
    const what = { note: "Note on", "next step": "Next step on", reply: "Reply to", unavailable: "Note on" }[scenario];
    await expect(card.locator(".doc-chat__proposal-for")).toHaveText(`${what} ${proposal.target.label}`);
    const accent = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.background = "var(--accent)";
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    });
    await expect(card.getByRole("button")).toHaveCSS("background-color", accent);
    assert.equal(attempts.length, 0);
    const save = (name: string) => page.getByRole("button", { name, exact: true }).click();

    if (scenario === "next step") {
      await expect(card.getByText("Yours", { exact: true })).toBeVisible();
      await page.getByLabel("Next step", { exact: true }).fill("An edited step");
      await page.getByLabel("Due date").fill("");
      await save("Save next step");
      await expect(page.getByRole("link", { name: "Open existing next step" })).toHaveAttribute("href", deal.href);
      await expect(page.getByLabel("Next step", { exact: true })).toHaveValue("An edited step");
      assert.deepEqual(
        attempts.map(({ edits }) => edits),
        [{ what: "An edited step", due_on: null }],
      );
      assert.equal(saves, 0);
      return;
    }

    if (scenario === "reply") {
      await page.getByLabel("Subject").fill("An edited subject");
      await page.getByLabel("Reply", { exact: true }).fill("An edited reply");
      await page.route(`${origin}${draftHref}`, (route) => route.fulfill({ body: "Example reply review" }));
      await save("Save draft and open review");
      await expect(page).toHaveURL(`${origin}${draftHref}`);
      assert.deepEqual(
        attempts.map(({ edits }) => edits),
        [{ subject: "An edited subject", body: "An edited reply" }],
      );
      return;
    }

    const field = page.getByLabel("Note", { exact: true });
    await field.fill("An edited note");
    await page.reload();
    await expect(field).toHaveValue("An edited note");
    if (scenario === "unavailable") {
      await save("Save note");
      await expect(page.getByRole("alert")).toHaveText("This record is no longer available.");
      await expect(field).toHaveValue("An edited note");
      assert.equal(saves, 0);
      return;
    }

    await page.route(
      `${origin}${confirmationPath}`,
      async (route) => {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.abort();
      },
      { times: 1 },
    );
    await save("Save note");
    await expect(page.getByRole("alert")).toHaveText("Doc couldn’t tell if this saved. Try again.");
    await expect(field).toHaveValue("An edited note");
    await expect(field).toBeDisabled();
    await expect(field).toHaveCSS("opacity", "0.55");
    assert.equal(saves, 1);
    await save("Retry save");
    const savedLine = page.locator(".doc-chat__saved");
    await expect(savedLine).toHaveText(`Saved note on ${deal.label}`);
    await expect(savedLine.locator("svg")).toBeVisible();
    await expect(card).toHaveCount(0);
    const saved = savedLine.getByRole("link", { name: deal.label, exact: true });
    await expect(saved).toHaveAttribute("href", deal.href);
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[1], attempts[0]);
    assert.equal(saves, 1);
    const [command] = attempts;
    assert.ok(command);
    assert.notEqual(command.idempotency_key, askKey);
    assert.deepEqual(command.edits, { text: "An edited note" });
    await page.reload();
    await expect(saved).toHaveCount(1);
    await expect(field).toHaveCount(0);
  });
}

for (const existing of [true, false]) {
  test(`Doc confirms a reply and says whether it opened the saved draft (existing: ${existing})`, async (t) => {
    const proposal = {
      kind: "reply_draft",
      target: { ref: { kind: "email", id }, label: "Example email", href: "/inbox" },
      subject: "Subject",
      body: "Reply",
    };
    const turn = {
      ...answeredTurn,
      idempotency_key: "00000000-0000-4000-8000-000000000003",
      answer: { ...answeredTurn.answer, proposal },
    };
    const result = { kind: "reply_draft", id: savedId, href: draftHref, existing };
    const { page, origin } = await docChatFixture(t, async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({ conversation, turns: [turn] });
        case confirmationPath:
          return Response.json({ result });
        default:
          return Response.json({}, { status: 404 });
      }
    });
    page.setDefaultTimeout(5000);
    const chatUrl = `${origin}/doc-chats?mode=live&chat=${id}`;
    await page.route(`${origin}${draftHref}`, (route) => route.fulfill({ body: "Example reply review" }));
    await page.goto(chatUrl);
    await page.getByRole("button", { name: "Save draft and open review", exact: true }).click();
    if (!existing) {
      await expect(page).toHaveURL(`${origin}${draftHref}`);
      return;
    }
    const saved = page.locator(".doc-chat__turns li").filter({ hasText: "Opened your saved draft." });
    await expect(saved.getByText("Opened your saved draft. Doc’s new wording wasn’t used.")).toBeVisible();
    await expect(saved.getByRole("link", { name: "Open reply review" })).toHaveAttribute("href", draftHref);
    await expect(saved.locator("svg")).toHaveCount(0);
    await expect(page).toHaveURL(chatUrl);
  });
}

const planDealId = "00000000-0000-4000-8000-000000000021";
const planDealHref = `/deals?deal=${planDealId}`;
const planContact = {
  ref: { kind: "contact", id: "00000000-0000-4000-8000-000000000022" },
  label: "Sample Contact",
  href: "/relationships?node=party:00000000-0000-4000-8000-000000000022",
};
const committedContactLabel = "Sample Contact, Office Manager";
const planKey = "00000000-0000-4000-8000-000000000025";
const dateUndoKey = "00000000-0000-4000-8000-000000000026";
const contactUndoKey = "00000000-0000-4000-8000-000000000027";
const noticeUndoKey = "00000000-0000-4000-8000-000000000028";
const expirationUndoKey = "00000000-0000-4000-8000-000000000029";
const planLines = [
  {
    kind: "new_deal",
    line_id: "new-site",
    client: { ref: { kind: "client", id }, label: "Example Dental", href: `/clients?client=${id}` },
    fields: { name: "Example Dental East", owner: "joe", phase: "research", kind: "build_to_suit", reason: "start_up" },
  },
  {
    kind: "client_contact",
    line_id: "contact",
    target: { line_id: "new-site" },
    contact: planContact,
  },
  {
    kind: "critical_date",
    line_id: "inspection",
    target: { line_id: "new-site" },
    fields: { kind: "due_diligence", due_on: "2026-12-04", source: "Example notes" },
  },
  {
    kind: "critical_date",
    line_id: "rent",
    target: { line_id: "new-site" },
    fields: { kind: "rent_start", due_on: "2026-12-18", source: "Example notes" },
  },
  {
    kind: "critical_date",
    line_id: "notice",
    target: { line_id: "new-site" },
    fields: { kind: "option_notice", due_on: "2027-01-14", source: "Example notes" },
  },
  {
    kind: "critical_date",
    line_id: "expiration",
    target: { line_id: "new-site" },
    fields: { kind: "lease_end", due_on: "2027-01-28", source: "Example notes" },
  },
] as const;

function planReceipt(line_id: string, kind: string, id: string, undoKey?: string) {
  return {
    line_id,
    status: "applied",
    idempotency_key: planKey,
    result: { kind, id, deal_id: planDealId, href: planDealHref },
    ...(undoKey && { undo: { idempotency_key: undoKey } }),
  };
}

async function savePlanFixture(
  t: TestContext,
  {
    width,
    height,
    theme,
    partial = false,
    legacy = false,
  }: { width: number; height: number; theme: string; partial?: boolean; legacy?: boolean },
) {
  const writes: {
    idempotency_key: string;
    edits: { lines: { line_id: string; edits?: Record<string, string | null> }[] };
  }[] = [];
  const undos: { path: string; body: unknown }[] = [];
  const undone = new Set<string>();
  const lines = [
    planReceipt("new-site", "new_deal", planDealId),
    planReceipt("contact", "client_contact", planContact.ref.id, contactUndoKey),
    partial
      ? { line_id: "inspection", status: "failed", error: "target_changed" }
      : planReceipt("inspection", "critical_date", "00000000-0000-4000-8000-000000000024", dateUndoKey),
    { line_id: "rent", status: partial ? "blocked" : "skipped" },
    partial
      ? { line_id: "notice", status: "blocked" }
      : planReceipt("notice", "critical_date", "00000000-0000-4000-8000-000000000030", noticeUndoKey),
    partial
      ? { line_id: "expiration", status: "blocked" }
      : planReceipt("expiration", "critical_date", "00000000-0000-4000-8000-000000000031", expirationUndoKey),
  ];
  function result() {
    const edits = new Map(writes[0]?.edits.lines.map((line) => [line.line_id, line.edits]));
    return {
      kind: "save_plan",
      lines: lines.map((line) => {
        if (!("result" in line)) return line;
        const receipt = { ...line, ...(undone.has(line.line_id) && { undone: true }) };
        if (legacy) return receipt;
        const proposed = planLines.find((proposed) => proposed.line_id === line.line_id);
        assert.ok(proposed);
        const display =
          proposed.kind === "client_contact"
            ? { contact_label: committedContactLabel }
            : {
                fields: Object.fromEntries(
                  Object.entries({ ...proposed.fields, ...edits.get(line.line_id) }).filter(
                    ([, value]) => value !== null,
                  ),
                ),
              };
        return { ...receipt, result: { ...receipt.result, ...display } };
      }),
    };
  }
  const turn = {
    ...answeredTurn,
    idempotency_key: "00000000-0000-4000-8000-000000000003",
    answer: {
      kind: "answer",
      text: "Here are the proposed changes.",
      sources: [planContact],
      proposal: { kind: "save_plan", lines: planLines },
    },
  };
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const path = new URL(request.url).pathname;
      switch (path) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({
            conversation,
            turns: [{ ...turn, confirmation: legacy || writes.length ? result() : null }],
          });
        case confirmationPath:
          assert.equal(request.method, "POST");
          writes.push(await request.json());
          return partial && writes.length === 1
            ? Response.json({}, { status: 503 })
            : Response.json({ result: result(), ...(partial && { replayed: true }) });
        default: {
          const match = /^\/([^/]+)\/undo$/.exec(path.slice(confirmationPath.length));
          if (!path.startsWith(confirmationPath) || !match?.[1]) return Response.json({}, { status: 404 });
          const line_id = match[1];
          assert.equal(request.method, "POST");
          undos.push({ path, body: await request.json() });
          if (partial) return Response.json({ error: "version_conflict" }, { status: 409 });
          const receipt = lines.find((line) => line.line_id === line_id);
          assert.ok(receipt && "result" in receipt);
          undone.add(line_id);
          const { id, deal_id, href } = receipt.result;
          return Response.json({ result: { kind: "save_plan_undo", line_id, id, deal_id, href } });
        }
      }
    },
    undefined,
    { viewport: { width, height } },
  );
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
  }, theme);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  return { page, writes, undos };
}

for (const [width, height] of [
  [390, 844],
  [1280, 640],
  [1440, 900],
] as const) {
  for (const theme of ["light", "dark"]) {
    test(`Doc save plan reloads committed labels at ${width}×${height} in ${theme}`, async (t) => {
      const { page, writes, undos } = await savePlanFixture(t, { width, height, theme });
      const editor = page.getByRole("form", { name: "Proposed changes" });
      await expect(editor).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(
        page.getByRole("list", { name: "Sources" }).getByRole("link", { name: planContact.label }),
      ).toHaveAttribute("href", planContact.href);
      await expect(editor.getByRole("link", { name: planContact.label })).toHaveAttribute("href", planContact.href);
      const lines = editor.getByRole("listitem");
      await expect(lines).toHaveCount(6);
      await expect(lines.nth(0).getByRole("checkbox", { name: "New deal" })).toBeChecked();
      await expect(lines.nth(1).getByRole("checkbox", { name: "Link client contact" })).toBeChecked();
      await expect(lines.nth(2).getByLabel("Date", { exact: true })).toHaveValue("2026-12-04");
      await expect(lines.nth(3).getByLabel("Date", { exact: true })).toHaveValue("2026-12-18");
      await expect(editor).not.toContainText(/new-site|client_contact|rent_start|00000000-/);
      assert.equal(writes.length, 0);
      assert.ok(await editor.evaluate((card) => card.scrollWidth <= card.clientWidth));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));

      await editor.getByLabel("Deal name").fill("Example Dental West");
      await editor.getByLabel("Owner").selectOption({ label: "Dell" });
      await expect(editor.getByLabel("Deal type").locator("option:checked")).toHaveText("Build-to-suit");
      await expect(editor.getByLabel("Reason").locator("option:checked")).toHaveText("Start-up");
      await editor.getByLabel("Reason").selectOption({ label: "Not set" });
      await expect(lines.nth(1)).toContainText("Example Dental West");
      await lines.nth(2).getByLabel("Date type").selectOption({ label: "LOI expiry" });
      await lines.nth(2).getByLabel("Date", { exact: true }).fill("2026-12-07");
      await lines.nth(4).getByLabel("Date", { exact: true }).fill("2027-01-15");
      await lines.nth(3).getByRole("checkbox", { name: "Critical date" }).uncheck();
      await editor.getByRole("button", { name: "Approve selected changes" }).click();

      const results = page.getByRole("list", { name: "Save results" });
      const receipts = results.getByRole("listitem");
      await expect(receipts).toHaveCount(6);
      assert.equal(writes.length, 1);
      const key = writes[0]?.idempotency_key;
      assert.match(key ?? "", /^[0-9a-f-]{36}$/);
      assert.notEqual(key, answeredTurn.id);
      assert.deepEqual(writes, [
        {
          idempotency_key: key,
          edits: {
            lines: [
              { line_id: "new-site", edits: { name: "Example Dental West", owner: "dell", reason: null } },
              { line_id: "contact" },
              { line_id: "inspection", edits: { kind: "loi_expiry", due_on: "2026-12-07" } },
              { line_id: "notice", edits: { due_on: "2027-01-15" } },
              { line_id: "expiration" },
            ],
          },
        },
      ]);
      const undoContact = results.getByRole("button", { name: `Undo ${committedContactLabel}`, exact: true });

      async function expectCommittedDates() {
        for (const [index, label] of [
          [2, "LOI expiry on Dec 7, 2026"],
          [4, "Option notice on Jan 15, 2027"],
          [5, "Lease expiration on Jan 28, 2027"],
        ] as const) {
          const receipt = receipts.nth(index);
          await expect(receipt).toContainText(`Critical date saved · ${label}`);
          const undoName = { name: `Undo ${label}`, exact: true };
          await expect(results.getByRole("button", undoName)).toHaveCount(1);
          await expect(receipt.getByRole("button", undoName)).toHaveText("Undo");
        }
        assert.ok(await results.evaluate((list) => list.scrollWidth <= list.clientWidth));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      }

      await expectCommittedDates();
      await expect(receipts.nth(0)).toContainText("Deal saved · Example Dental West");
      for (const index of [0, 1, 2, 4, 5]) {
        await expect(receipts.nth(index).getByRole("link", { name: "Open deal" })).toHaveAttribute(
          "href",
          planDealHref,
        );
      }
      await expect(receipts.nth(0).getByRole("button", { name: "Undo" })).toHaveCount(0);
      await expect(receipts.nth(3)).toContainText("Skipped");
      await expect(editor).toHaveCount(0);

      await page.reload();
      await expectCommittedDates();
      await expect(receipts.nth(0)).toContainText("Deal saved · Example Dental West");
      await expect(receipts.nth(1)).toContainText(`Client contact linked · ${committedContactLabel}`);
      await expect(undoContact).toHaveText("Undo");
      if (width !== 390 || theme !== "light") return;

      await undoContact.click();
      await expect(receipts.nth(1)).toContainText(`Contact link undone · ${committedContactLabel}`);
      const undoNotice = results.getByRole("button", { name: "Undo Option notice on Jan 15, 2027", exact: true });
      await undoNotice.focus();
      await page.keyboard.press("Enter");
      await expect(receipts.nth(4)).toContainText("Critical date undone · Option notice on Jan 15, 2027");
      assert.deepEqual(undos, [
        { path: `${confirmationPath}/contact/undo`, body: { idempotency_key: contactUndoKey } },
        { path: `${confirmationPath}/notice/undo`, body: { idempotency_key: noticeUndoKey } },
      ]);
      await page.reload();
      await expect(receipts.nth(1)).toContainText(`Contact link undone · ${committedContactLabel}`);
      await expect(receipts.nth(4)).toContainText("Critical date undone · Option notice on Jan 15, 2027");
      await expect(undoContact).toHaveCount(0);
      await expect(undoNotice).toHaveCount(0);
      await expect(results.getByRole("button", { name: /^Undo / })).toHaveCount(2);
    });
  }
}

test("Doc save plan reloads older receipts using proposal labels", async (t) => {
  const { page } = await savePlanFixture(t, { width: 390, height: 844, theme: "light", legacy: true });
  const results = page.getByRole("list", { name: "Save results" });
  await expect(results).toBeVisible();
  await page.reload();
  await expect(results).toContainText("Deal saved · Example Dental East");
  await expect(results).toContainText("Client contact linked · Sample Contact");
  await expect(results).toContainText("Critical date saved · Due diligence on Dec 4, 2026");
  await expect(results.getByRole("button", { name: "Undo Sample Contact", exact: true })).toBeVisible();
  await expect(results.getByRole("button", { name: "Undo Due diligence on Dec 4, 2026", exact: true })).toBeVisible();
});

test("Doc save plan identifies otherwise identical saved dates by their change number", async (t) => {
  const { page } = await savePlanFixture(t, { width: 390, height: 844, theme: "light" });
  const editor = page.getByRole("form", { name: "Proposed changes" });
  const lines = editor.getByRole("listitem");
  await lines.nth(2).getByLabel("Date type").selectOption({ label: "Option notice" });
  await lines.nth(2).getByLabel("Date", { exact: true }).fill("2027-01-14");
  await lines.nth(3).getByRole("checkbox").uncheck();
  await editor.getByRole("button", { name: "Approve selected changes" }).click();

  const results = page.getByRole("list", { name: "Save results" });
  for (const change of [3, 5]) {
    const label = `Option notice on Jan 14, 2027 (change ${change})`;
    await expect(results.getByRole("listitem").nth(change - 1)).toContainText(`Critical date saved · ${label}`);
    await expect(results.getByRole("button", { name: `Undo ${label}`, exact: true })).toBeVisible();
  }
});

test("Doc save plan retries the same approval and shows exactly what ran and what failed", async (t) => {
  const { page, writes, undos } = await savePlanFixture(t, { width: 390, height: 844, theme: "dark", partial: true });
  await expect(page.getByRole("form", { name: "Proposed changes" })).toBeVisible();
  await page.getByLabel("Deal name").fill("Example Dental West");
  await page.getByRole("button", { name: "Approve selected changes" }).click();
  await expect(page.getByLabel("Deal name")).toBeDisabled();
  await page.getByRole("button", { name: "Retry", exact: true }).click();

  const receipts = page.getByRole("list", { name: "Save results" }).getByRole("listitem");
  await expect(receipts).toHaveCount(6);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], writes[0]);
  await expect(receipts.nth(0)).toContainText("Deal saved");
  await expect(receipts.nth(1)).toContainText("Client contact linked");
  await expect(receipts.nth(2)).toContainText("The record has changed.");
  await expect(receipts.nth(3)).toContainText("Didn’t run");
  await expect(receipts.nth(2)).not.toContainText("target_changed");
  await receipts
    .nth(1)
    .getByRole("button", { name: `Undo ${committedContactLabel}`, exact: true })
    .click();
  await expect(receipts.nth(1)).toContainText("The deal has changed. Open the deal to review it.");
  await expect(receipts.nth(1).getByRole("link", { name: "Open deal" })).toHaveAttribute("href", planDealHref);
  await expect(receipts.nth(1)).toContainText("Client contact linked");
  assert.deepEqual(undos, [{ path: `${confirmationPath}/contact/undo`, body: { idempotency_key: contactUndoKey } }]);
});

test("Doc shows a reply revision as a revision and confirms it with one saved line", async (t) => {
  const target = { ref: { kind: "reply_draft", id: savedId }, version: 7, href: draftHref, label: "Reply draft" };
  const proposal = { kind: "reply_revision", target, body: "A revised reply" };
  const turn = {
    ...answeredTurn,
    idempotency_key: "00000000-0000-4000-8000-000000000003",
    answer: { ...answeredTurn.answer, proposal },
  };
  const result = { kind: "reply_revision", id: savedId, href: draftHref, version: 8 };
  let saved = false;
  const { page, origin } = await docChatFixture(t, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath:
        return Response.json({ conversation, turns: [{ ...turn, confirmation: saved ? result : null }] });
      case confirmationPath:
        saved = true;
        return Response.json({ result });
      default:
        return Response.json({}, { status: 404 });
    }
  });
  page.setDefaultTimeout(5000);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const card = page.locator(".doc-chat__proposal");
  await expect(card.locator(".doc-chat__proposal-for")).toHaveText("Revision of Reply draft");
  const save = card.getByRole("button", { name: "Save revision", exact: true });
  const accent = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.background = "var(--accent)";
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });
  await expect(save).toHaveCSS("background-color", accent);
  await page.route(`${origin}${draftHref}`, (route) => route.fulfill({ body: "Example reply review" }));
  await save.click();
  await expect(page).toHaveURL(`${origin}${draftHref}`);
  await page.goBack();
  const savedLine = page.locator(".doc-chat__saved");
  await expect(savedLine).toHaveText("Saved revision of Reply draft");
  await expect(savedLine.locator("svg")).toBeVisible();
  await expect(savedLine.getByRole("link", { name: "Reply draft", exact: true })).toHaveAttribute("href", draftHref);
  await expect(card).toHaveCount(0);
});

test("Doc identifies refused reply fields and keeps edits", async (t) => {
  const proposal = {
    kind: "reply_draft",
    target: { ref: { kind: "email", id }, label: "Example email", href: "/inbox" },
    subject: "Subject",
    body: "Reply",
  };
  const turn = {
    ...answeredTurn,
    idempotency_key: "00000000-0000-4000-8000-000000000003",
    answer: { ...answeredTurn.answer, proposal },
  };
  const { page, origin } = await docChatFixture(t, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath:
        return Response.json({ conversation, turns: [turn] });
      case confirmationPath:
        return Response.json(
          {
            error: "invalid_field_value",
            fields: ["body"],
            hint: "Check the named fields against the tool’s documented input.",
          },
          { status: 400 },
        );
      default:
        return Response.json({}, { status: 404 });
    }
  });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const subject = page.getByLabel("Subject");
  await expect(subject).toHaveAttribute("maxlength", "998");
  await subject.fill("Edited subject");
  const reply = page.getByLabel("Reply", { exact: true });
  await reply.fill("Edited reply");
  await page.getByRole("button", { name: "Save draft and open review" }).click();
  await expect(page.getByRole("alert")).toHaveText("Enter a reply.");
  await expect(page.getByText("Check the named fields against the tool’s documented input.")).toHaveCount(0);
  await expect(reply).toHaveValue("Edited reply");
  await expect(subject).toHaveValue("Edited subject");
});

test("Recent chats pages on a phone and opens the chosen conversation", async (t) => {
  const older = { ...conversation, id: "00000000-0000-4000-8000-000000000003", title: "An older question" };
  let failOlder = true;
  const { page, origin } = await docChatFixture(t, (request) => {
    const url = new URL(request.url);
    if (url.searchParams.has("before") && failOlder) return Response.json({}, { status: 503 });
    if (url.pathname === "/api/engine/doc/conversations")
      return Response.json(
        url.searchParams.has("before")
          ? { conversations: [older], next_before: null }
          : { conversations: [conversation], next_before: id },
      );
    return Response.json({ conversation: older, turns: [] });
  });
  await page.goto(`${origin}/doc-chats?mode=live`);
  await page.getByRole("button", { name: "Recent chats", exact: true }).click();
  await page.getByRole("button", { name: "Older chats" }).click();
  await expect(page.getByRole("status")).toHaveText("Chats couldn’t be loaded.");
  failOlder = false;
  await page.getByRole("button", { name: "Older chats" }).click();
  await expect(page.getByRole("link", { name: older.title })).toBeVisible();
  await page.getByRole("link", { name: older.title }).click();
  await expect(page.getByLabel("Question for Doc")).toBeVisible();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

test("Ask Doc opens inside the app shell with full-size targets on a phone", async (t) => {
  const deal = {
    ref: { kind: "deal", id: "00000000-0000-4000-8000-000000000004" },
    label: "Example Clinic Lease",
    href: "/deals/00000000-0000-4000-8000-000000000004",
  };
  const { page, origin } = await docChatFixture(t, (request) =>
    new URL(request.url).pathname === "/api/engine/doc/conversations"
      ? Response.json({ conversations: [conversation], next_before: id })
      : Response.json({
          conversation,
          turns: [{ ...answeredTurn, idempotency_key: id, answer: { ...answeredTurn.answer, sources: [deal] } }],
        }),
  );
  await page.setViewportSize({ width: 1440, height: 844 });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByRole("navigation", { name: "Primary navigation" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Ask Doc / ${question}`);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("link", { name: deal.label })).toBeVisible();
  const toolbar = page.getByRole("region", { name: "App controls" });
  const title = toolbar.getByRole("heading", { level: 1 });
  await expect(title).toHaveText(question, { useInnerText: true });
  const [recentChats, heading, newChat] = await Promise.all(
    [toolbar.getByRole("button", { name: "Recent chats" }), title, toolbar.getByRole("link", { name: "New chat" })].map(
      (control) => control.boundingBox(),
    ),
  );
  assert.ok(
    recentChats && heading && newChat && recentChats.x < heading.x && heading.x < newChat.x,
    "the top bar reads Recent chats, the chat's title, then New chat, matching Tab order",
  );
  assert.ok(
    newChat && newChat.x + newChat.width >= 390 - 12,
    `New chat sits at the right edge, ending at ${newChat?.x}`,
  );
  await expect(toolbar.locator("a:visible, button:visible")).toHaveCount(2);
  assert.equal(
    await title.evaluate((element) => element.scrollWidth <= element.clientWidth),
    true,
    "a title that fits is not cut short",
  );
  await page.getByRole("button", { name: "Recent chats", exact: true }).click();
  const targets = page.locator("#main").locator("a:visible, button:visible");
  assert.ok((await targets.count()) >= 5);
  for (const target of await targets.all()) {
    const box = await target.boundingBox();
    assert.ok(box && box.height >= 44, `${await target.textContent()} is ${box?.height}px tall`);
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

for (const [width, height] of [
  [1280, 640],
  [1440, 900],
] as const) {
  test(`A long Ask Doc chat fits one screen at its latest turn at ${width}x${height}`, async (t) => {
    const chatTitle = (index: number) => `Example question ${index + 1} about the sample clinic lease`;
    const chats = Array.from({ length: 16 }, (_, index) => ({
      ...conversation,
      id: `00000000-0000-4000-8000-${String(100 + index).padStart(12, "0")}`,
      title: chatTitle(index),
    }));
    const turns = Array.from({ length: 10 }, (_, index) => ({
      ...answeredTurn,
      id: `00000000-0000-4000-8000-${String(200 + index).padStart(12, "0")}`,
      position: index + 1,
      idempotency_key: id,
      question: `Example question ${index + 1}?`,
      answer: { ...answeredTurn.answer, text: `Example answer ${index + 1}.\nIt has a second line.\nAnd a third.` },
    }));
    const { page, origin } = await docChatFixture(t, async (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/engine/doc/conversations")
        return Response.json({ conversations: [conversation, ...chats], next_before: null });
      if (path !== "/api/engine/doc/turns") return Response.json({ conversation, turns });
      const { question, idempotency_key } = await request.json();
      return Response.json({
        conversation_id: id,
        turn: {
          ...answeredTurn,
          id: `00000000-0000-4000-8000-${"3".repeat(12)}`,
          position: 11,
          question,
          idempotency_key,
        },
      });
    });
    await page.setViewportSize({ width, height });
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    const latest = page.getByText("Example answer 10.", { exact: false });
    await expect(latest).toBeVisible();
    assert.equal(
      await page.evaluate(() =>
        [document.scrollingElement, document.getElementById("appMainSlot")].every(
          (node) => node && node.scrollHeight <= node.clientHeight,
        ),
      ),
      true,
      "the page itself does not scroll",
    );
    const inView = async (locator: Locator) => {
      const box = await locator.boundingBox();
      return Boolean(box && box.y >= 0 && box.y + box.height <= height);
    };
    assert.equal(await inView(latest), true, "the chat opens at its latest answer");
    assert.equal(await inView(page.getByRole("button", { name: "Send", exact: true })), true, "Send stays on screen");
    assert.equal(await inView(page.getByRole("link", { name: "New chat" })), true);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Ask Doc / ${question}`);
    await expect(page.getByRole("link", { name: "Ask Doc", exact: true })).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toBeInViewport();
    await expect(page.getByRole("heading", { name: "Recent chats" })).toHaveCount(0);
    const chat = page.getByRole("link", { name: chatTitle(15) });
    await chat.scrollIntoViewIfNeeded();
    assert.equal(await inView(chat), true, "Recent chats scrolls inside itself");
    assert.equal(await page.evaluate(() => document.getElementById("appMainSlot")?.scrollTop), 0);
    const pane = page.locator(".doc-chat__scroll");
    const inPane = async (locator: Locator) => {
      const [box, frame] = await Promise.all([locator.boundingBox(), pane.boundingBox()]);
      return Boolean(box && frame && box.y >= frame.y && box.y + box.height <= frame.y + frame.height);
    };
    assert.equal(await inPane(latest), true);
    await pane.evaluate((node) => node.scrollTo({ top: -node.scrollHeight }));
    assert.equal(await inPane(latest), false, "the partner scrolled up the conversation");
    await page.getByLabel("Question for Doc").fill("Example follow-up question?");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const sent = page.locator(".doc-chat__turns").getByText("Example follow-up question?", { exact: true });
    await expect(sent).toBeVisible();
    assert.equal(await inPane(sent), true, "a sent question shows at the bottom of the conversation");
  });
}

for (const { touch, fits } of [
  { touch: false, fits: { icon: (h: number) => h >= 28 && h <= 32, row: (h: number) => h >= 28 } },
  { touch: true, fits: { icon: (h: number) => h >= 44, row: (h: number) => h >= 44 } },
]) {
  test(`On a computer with ${touch ? "touch" : "a mouse"} the chats list takes its sizes from the pointer`, async (t) => {
    const { page, origin } = await docChatFixture(
      t,
      () => Response.json({ conversations: [conversation], next_before: null }),
      undefined,
      { viewport: { width: 1280, height: 640 }, hasTouch: touch },
    );
    await page.goto(`${origin}/doc-chats?mode=live`);
    const list = page.getByRole("complementary", { name: "Chats" });
    const height = async (locator: Locator) => Math.round((await locator.boundingBox())?.height ?? 0);
    const icon = await height(list.getByRole("link", { name: "New chat" }));
    const row = await height(list.getByRole("link", { name: question }));
    assert.ok(fits.icon(icon), `New chat is ${icon}px`);
    assert.ok(fits.row(row), `a chat row is ${row}px`);
  });
}

test("On a computer the chats list stays open, newest first, with each chat's Central time, day or date", async (t) => {
  const chats = (
    [
      ["This morning's question", "2026-11-25T15:12:00Z", "9:12 AM"],
      ["Late last night's question", "2026-11-25T05:30:00Z", "Tue"],
      ["Six days ago", "2026-11-19T18:00:00Z", "Thu"],
      ["A week ago", "2026-11-18T18:00:00Z", "Nov 18"],
      ["Last year", "2025-12-30T18:00:00Z", "Dec 30, 2025"],
    ] as const
  ).map(([title, at, shown], index) => ({
    chat: { id: `00000000-0000-4000-8000-${String(400 + index).padStart(12, "0")}`, title, created_at: at },
    shown,
  }));
  const { page, origin } = await docChatFixture(
    t,
    () => Response.json({ conversations: chats.map(({ chat }) => chat), next_before: null }),
    undefined,
    { viewport: { width: 1440, height: 900 }, hasTouch: false },
  );
  await pausedClock(page, new Date("2026-11-25T18:00:00Z"));
  await page.goto(`${origin}/doc-chats?mode=live`);
  const list = page.getByRole("complementary", { name: "Chats" });
  await expect(list.getByRole("link", { name: /^This morning's question/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Recent chats", exact: true })).toBeHidden();
  await expect(list.locator(".doc-chat__chat-name")).toHaveText(chats.map(({ chat }) => chat.title));
  await expect(list.locator("time")).toHaveText(
    chats.map(({ shown }) => shown),
    { useInnerText: true },
  );
  await expect(list.getByText("Chats", { exact: true })).toHaveCount(0);
  for (const row of await list.getByRole("link").all()) {
    const box = await row.boundingBox();
    assert.ok(box && box.height <= 40, `${await row.textContent()} is one ${box?.height}px row`);
  }
  await expect(page.getByText("What do you need?")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Ask Doc");
});

test("The conversation is one column: the question boxed on the right, Doc's answer plain with record chips, and the line where the answer lands", async (t) => {
  const asked = "2026-11-25T17:59:48Z";
  const turn = (n: number, fields: object) => ({
    ...answeredTurn,
    id: `00000000-0000-4000-8000-${String(500 + n).padStart(12, "0")}`,
    position: n,
    idempotency_key: `00000000-0000-4000-8000-${String(600 + n).padStart(12, "0")}`,
    created_at: asked,
    ...fields,
  });
  const sources = [
    { ref: { kind: "deal", id }, label: "Example Dental", href: `/deals?deal=${id}` },
    { ref: { kind: "client", id }, label: "Example Client", href: `/relationships?party=${id}` },
    { ref: { kind: "email", id }, label: "Lease draft timing", href: "/inbox" },
  ];
  const turns = [
    turn(1, {
      question: `${question} And which of them still need a signed lease, an updated rent roll or a tenant estoppel before they can close?`,
      answer: { ...answeredTurn.answer, sources },
      answered_by: "backup",
    }),
    turn(2, { state: "failed", answer: null }),
    turn(3, { state: "queued", answer: null, waiting_reason: "Doc answers when your Mac is on." }),
    turn(4, { state: "working", answer: null }),
  ];
  const { page, origin } = await docChatFixture(
    t,
    (request) =>
      new URL(request.url).pathname === "/api/engine/doc/conversations"
        ? Response.json({ conversations: [conversation], next_before: null })
        : Response.json({ conversation, turns }),
    undefined,
    { viewport: { width: 1440, height: 900 }, hasTouch: false },
  );
  await pausedClock(page, new Date("2026-11-25T18:00:00Z"));
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const working = page.getByText(/^Doc is working · /);
  await expect(working).toHaveText("Doc is working · 12s");
  await expect(working).toHaveAttribute("aria-live", "off");
  await page.clock.runFor(3000);
  await expect(working).toHaveText("Doc is working · 15s");
  await expect(page.getByText("Doc couldn’t answer.")).toBeVisible();
  await expect(page.getByText("Doc answers when your Mac is on.")).toBeVisible();
  await expect(page.getByText("Answered by backup")).toBeVisible();

  const chips = page.getByRole("list", { name: "Sources" }).getByRole("link");
  await expect(chips).toHaveText(sources.map(({ label }) => label));
  for (const chip of await chips.all()) await expect(chip.locator("svg")).toHaveCount(1);

  const box = async (locator: Locator) => {
    const rect = await locator.boundingBox();
    assert.ok(rect);
    return rect;
  };
  const turnList = page.getByRole("region", { name: "Conversation" }).getByRole("list").first();
  const column = await box(turnList);
  const asking = await box(page.locator(".doc-chat__question").first());
  const answer = page.getByText(answeredTurn.answer.text, { exact: true });
  assert.equal(column.width, 728, "the conversation is a 728px column");
  assert.ok(Math.abs(asking.x + asking.width - (column.x + column.width)) <= 1, "the question sits on the right");
  assert.ok(asking.width > column.width * 0.7, "the question is long enough to need the cap");
  assert.ok(asking.width <= column.width * 0.8, "the question box is at most 80% of the column");
  assert.ok(Math.abs((await box(answer)).x - column.x) <= 1, "the answer starts at the column's left edge");
  await expect(answer).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(answer).toHaveCSS("padding-left", "0px");
});

test("Failed turns show their reason or a fallback", async (t) => {
  let reason: string | null | undefined = "Doc lost this turn; ask again";
  const { page, origin } = await docChatFixture(t, (request) =>
    new URL(request.url).pathname === "/api/engine/doc/conversations"
      ? Response.json({ conversations: [conversation], next_before: null })
      : Response.json({
          conversation,
          turns: [{ ...answeredTurn, idempotency_key: id, state: "failed", answer: null, failure_reason: reason }],
        }),
  );
  for (const [value, expected] of [
    [reason, "Doc lost this turn; ask again"],
    [null, "Doc couldn’t answer."],
    ["   ", "Doc couldn’t answer."],
    [undefined, "Doc couldn’t answer."],
  ] as const) {
    reason = value;
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    await expect(page.getByText(expected)).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  }
});

test("The default deal comparison has one readable column per deal and exact chips", async (t) => {
  const west = "00000000-0000-4000-8000-000000000004";
  const sources = [
    { ref: { kind: "deal", id }, label: "Example East Dental", href: `/deals?deal=${id}` },
    { ref: { kind: "deal", id: west }, label: "Example West Dental", href: `/deals?deal=${west}` },
  ];
  const text = [
    "Here are the two open deals.",
    "",
    "| Example East Dental | Example West Dental |",
    "| --- | --- |",
    "| Site Selection | Legal |",
    "| Tour the remaining suites | Review the latest lease draft |",
  ].join("\n");
  const { page, origin } = await docChatFixture(t, (request) =>
    new URL(request.url).pathname === "/api/engine/doc/conversations"
      ? Response.json({ conversations: [conversation], next_before: null })
      : Response.json({
          conversation,
          turns: [{ ...answeredTurn, idempotency_key: west, answer: { ...answeredTurn.answer, text, sources } }],
        }),
  );
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    const table = page.getByRole("table");
    await expect(table.getByRole("columnheader")).toHaveText(sources.map(({ label }) => label));
    await expect(table.getByRole("cell")).toHaveText([
      "Site Selection",
      "Legal",
      "Tour the remaining suites",
      "Review the latest lease draft",
    ]);
    assert.ok(
      await table.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth && element.scrollWidth <= element.clientWidth;
      }),
    );
    await expect(page.getByText("Here are the two open deals.")).toBeVisible();
    for (const { label, href } of sources)
      await expect(page.getByRole("link", { name: label, exact: true })).toHaveAttribute("href", href);
  }
});

const comparisonDeals = [
  { ref: { kind: "deal", id: "00000000-0000-4000-8000-000000000041" }, label: "Example Dental", city: "East" },
  { ref: { kind: "deal", id: "00000000-0000-4000-8000-000000000042" }, label: "Example Dental", city: "West" },
  { ref: { kind: "deal", id: "00000000-0000-4000-8000-000000000043" }, label: "Example Clinic", city: "North" },
] as const;
const [eastDeal, westDeal, northDeal] = comparisonDeals;
const citylessDeals = [
  { ...eastDeal, city: null, phase: "Site Selection", owner: "Joe" },
  { ...westDeal, city: null, phase: "Legal", owner: "Dell" },
  { ...northDeal, city: null, phase: "", owner: null },
  { ...northDeal, ref: { ...northDeal.ref, id: "00000000-0000-4000-8000-000000000044" }, city: null },
];
const eastMatch = /Example Dental.*Deal.*East/;
const westMatch = /Example Dental.*Deal.*West/;
const northMatch = /Example Clinic.*Deal.*North/;
const leadMatch = /Example Dental.*Lead.*South/;
const comparisonQuestion = "Compare the phases of these deals.";
const tableQuestion = "Use a side-by-side table this time.";
const sectionsQuestion = "Use one section per deal this time.";
const comparisonTable = "| Example Dental | Example Dental |\n| --- | --- |\n| Site Selection | Legal |";
const comparisonSections = "Example Dental (East)\nSite Selection\n\nExample Dental (West)\nLegal";

async function comparisonFixture(
  t: TestContext,
  { width = 390, height = 844, theme = "light", savedTable = true, unavailable = false, cityless = false } = {},
) {
  const actor = theme === "light" ? "joe" : "dell";
  const asks: unknown[] = [];
  const preferenceWrites: string[] = [];
  const sources = [eastDeal, unavailable ? northDeal : westDeal].map((record) => ({
    ...record,
    href: `/deals?deal=${record.ref.id}`,
  }));
  const legacyText = "The earlier single-record answer.";
  const legacy = {
    ...answeredTurn,
    idempotency_key: answeredTurn.id,
    context: eastDeal.ref,
    answer: { ...answeredTurn.answer, text: legacyText, sources: sources.slice(0, 1) },
  };
  const turns = [legacy];
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const path = new URL(request.url).pathname;
      switch (path) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({ conversation, turns });
        case "/api/engine/doc/records":
          return Response.json({
            records: [
              ...(cityless ? citylessDeals : comparisonDeals),
              { ref: { ...eastDeal.ref, kind: "lead", id: savedId }, label: "Example Dental", city: "South" },
            ],
          });
        case "/api/engine/doc/turns": {
          const ask = await request.json();
          asks.push(ask);
          if (unavailable && asks.length === 1) return Response.json({ error: "not_found" }, { status: 404 });
          const table = ask.question === tableQuestion || (ask.question !== sectionsQuestion && savedTable);
          const turn = {
            ...legacy,
            id: ask.idempotency_key,
            idempotency_key: ask.idempotency_key,
            position: turns.length + 1,
            question: ask.question,
            context: ask.context,
            answer: { ...legacy.answer, text: table ? comparisonTable : comparisonSections, sources },
          };
          turns.push(turn);
          return Response.json({ conversation_id: id, turn });
        }
        default:
          if (request.method !== "GET" && path.startsWith("/api/engine/doc/preferences")) preferenceWrites.push(path);
          return Response.json({}, { status: 404 });
      }
    },
    () => actor,
    { viewport: { width, height }, hasTouch: width === 390 },
  );
  await page.addInitScript(
    ({ theme, actor }) => {
      localStorage.setItem(
        "doctorcre.visual-preferences",
        JSON.stringify({ theme, walkthroughSeen: { [actor]: true } }),
      );
    },
    { theme, actor },
  );
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await expect(page.getByText(legacyText)).toBeVisible();
  const box = page.getByRole("textbox", { name: "Question for Doc" });
  const send = page.getByRole("button", { name: "Send", exact: true });
  const dialog = page.getByRole("dialog");
  async function pick(button: string, match: RegExp) {
    await page.getByRole("button", { name: button, exact: true }).click({ timeout: 2500 });
    await dialog.getByRole("searchbox").fill("Example");
    await dialog.getByRole("button", { name: match }).click();
  }
  async function pickPair() {
    await pick("Point Doc at a record", eastMatch);
    await pick("Add a second record", westMatch);
  }
  return { page, box, send, dialog, pick, pickPair, asks, preferenceWrites, sources, legacyText };
}

for (const width of [390, 1440]) {
  for (const theme of ["light", "dark"]) {
    test(`Doc's comparison picker distinguishes same-name deals without cities at ${width}px in ${theme}`, async (t) => {
      const { page, box, send, dialog, pick, asks } = await comparisonFixture(t, { width, theme, cityless: true });
      await page.getByRole("button", { name: "Point Doc at a record", exact: true }).click();
      await dialog.getByRole("searchbox").fill("Example");
      const first = dialog.getByRole("button", { name: "Example Dental Deal · Site Selection · Joe", exact: true });
      for (const name of [
        "Example Dental Deal · Legal · Dell",
        "Example Clinic Deal · Option 1",
        "Example Clinic Deal · Option 2",
      ]) {
        const choice = dialog.getByRole("button", { name, exact: true });
        await expect(choice).toBeVisible({ timeout: 2500 });
        assert.ok(await choice.evaluate((button) => button.scrollWidth <= button.clientWidth));
      }
      await expect(first).toBeVisible();
      assert.ok(await first.evaluate((button) => button.scrollWidth <= button.clientWidth));
      await first.click();
      await pick("Add a second record", /Example Dental Deal · Legal · Dell/);
      await box.fill(comparisonQuestion);
      await send.click();
      await expect(box).toHaveValue("");
      expect(asks).toEqual([
        {
          question: comparisonQuestion,
          idempotency_key: expect.any(String),
          conversation_id: id,
          context: { kind: "comparison", records: [eastDeal.ref, westDeal.ref] },
        },
      ]);
    });
  }
}

for (const [width, height] of [
  [390, 844],
  [1280, 640],
  [1440, 900],
] as const) {
  for (const theme of ["light", "dark"]) {
    test(`Doc compares exact same-name picks in both layouts at ${width}px in ${theme}`, async (t) => {
      const savedTable = width === 1280 ? theme === "dark" : theme === "light";
      const { page, box, send, pickPair, asks, preferenceWrites, sources, legacyText } = await comparisonFixture(t, {
        width,
        height,
        theme,
        savedTable,
      });
      const questions = [
        [comparisonQuestion, savedTable],
        [savedTable ? sectionsQuestion : tableQuestion, !savedTable],
        ["How do these deals differ now?", savedTable],
      ] as const;
      async function checkTurn(question: string, tableExpected: boolean) {
        const turn = page
          .getByRole("listitem")
          .filter({ has: page.getByText(question, { exact: true }) })
          .first();
        const chips = turn.getByRole("list", { name: "Sources" }).getByRole("link");
        await expect(chips).toHaveCount(2);
        for (const [index, source] of sources.entries()) {
          const chip = chips.nth(index);
          await expect(chip).toHaveText(`${source.label} · ${source.city}`);
          await expect(chip).toHaveAttribute("href", source.href);
          assert.ok(await chip.evaluate((element) => element.getBoundingClientRect().right <= innerWidth));
        }
        const table = turn.getByRole("table");
        if (tableExpected) {
          await expect(table.getByRole("columnheader")).toHaveText(["Example Dental", "Example Dental"]);
          await expect(table.getByRole("cell")).toHaveText(["Site Selection", "Legal"]);
          assert.ok(
            await table.evaluate(
              (element) =>
                element.getBoundingClientRect().right <= innerWidth && element.scrollWidth <= element.clientWidth,
            ),
          );
        } else {
          await expect(table).toHaveCount(0);
          await expect(turn.getByText(comparisonSections, { exact: true })).toBeVisible();
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }

      for (const [question, table] of questions) {
        await pickPair();
        await box.fill(question);
        await send.click();
        await checkTurn(question, table);
      }
      expect(asks).toEqual(
        questions.map(([question]) => ({
          question,
          idempotency_key: expect.any(String),
          conversation_id: id,
          context: { kind: "comparison", records: [eastDeal.ref, westDeal.ref] },
        })),
      );
      assert.deepEqual(preferenceWrites, []);
      await page.reload();
      await expect(page.getByText(legacyText)).toBeVisible();
      const legacy = page.getByRole("list", { name: "Sources" }).first().getByRole("link");
      await expect(legacy).toHaveAttribute("href", `/deals?deal=${eastDeal.ref.id}`);
      for (const [question, table] of questions) await checkTurn(question, table);
    });
  }
}

for (const [scenario, match, message] of [
  ["duplicate ID", eastMatch, /already picked/i],
  ["mixed kinds", leadMatch, /same kind/i],
] as const) {
  test(`Doc refuses ${scenario} before sending a comparison`, async (t) => {
    const { box, dialog, pick, asks } = await comparisonFixture(t);
    await box.fill(comparisonQuestion);
    await pick("Point Doc at a record", eastMatch);
    await pick("Add a second record", match);
    await expect(dialog.getByRole("status")).toHaveText(message);
    await expect(dialog).toBeVisible();
    await expect(box).toHaveValue(comparisonQuestion);
    assert.deepEqual(asks, []);
  });
}

test("Doc asks for a replacement record and keeps the question and other pick", async (t) => {
  const { page, box, send, pick, pickPair, asks } = await comparisonFixture(t, { unavailable: true });
  await pickPair();
  await box.fill(comparisonQuestion);
  await send.click();
  const prompt = page.getByRole("status").filter({ hasText: /no longer available.*replacement/i });
  await expect(prompt).toBeVisible();
  await expect(box).toHaveValue(comparisonQuestion);
  await expect(send).toBeDisabled();
  await page.getByRole("button", { name: "Remove Example Dental · West" }).click();
  await expect(page.getByRole("button", { name: "Remove Example Dental", exact: true })).toBeVisible();
  await expect(send).toBeDisabled();
  await pick("Add a second record", westMatch);
  await expect(send).toBeDisabled();
  await page.getByRole("button", { name: "Remove Example Dental · West" }).click();
  await pick("Add a second record", northMatch);
  await expect(prompt).toHaveCount(0);
  await send.click();
  await expect(box).toHaveValue("");
  const chips = page.getByRole("list", { name: "Sources" }).last().getByRole("link");
  await expect(chips).toHaveCount(2);
  await expect(chips.nth(1)).toHaveAttribute("href", `/deals?deal=${northDeal.ref.id}`);
  expect(asks).toEqual(
    [westDeal.ref, northDeal.ref].map((second) => ({
      question: comparisonQuestion,
      idempotency_key: expect.any(String),
      conversation_id: id,
      context: { kind: "comparison", records: [eastDeal.ref, second] },
    })),
  );
});

test("A Doc live read started before a save keeps the new receipt visible", async (t) => {
  const proposal = {
    ...answeredTurn,
    idempotency_key: answeredTurn.id,
    answer: { ...answeredTurn.answer, proposal: { kind: "note", target: deal, text: "An example note" } },
  };
  const working = {
    ...answeredTurn,
    id: savedId,
    idempotency_key: savedId,
    position: 2,
    question: "Check the lease.",
    state: "working",
    answer: null,
  };
  const receipt = { kind: "note", id: savedId, href: deal.href };
  const staleRead = Promise.withResolvers<void>();
  const nextRead = Promise.withResolvers<void>();
  let hold = false;
  let reads = 0;
  let saved = false;
  const { page, origin } = await docChatFixture(t, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath: {
        const snapshot = { ...proposal, confirmation: saved ? receipt : null };
        if (hold) {
          reads += 1;
          await (reads === 1 ? staleRead.promise : nextRead.promise);
        }
        return Response.json({ conversation, turns: [snapshot, working] });
      }
      case confirmationPath:
        saved = true;
        return Response.json({ result: receipt });
      default:
        return Response.json({}, { status: 404 });
    }
  });
  try {
    await pausedClock(page, new Date(created_at));
    const live = await docSocket(page);
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    const save = page.getByRole("button", { name: "Save note", exact: true });
    await expect(save).toBeVisible();
    hold = true;
    await live.notice();
    await expect.poll(() => reads).toBe(1);
    await save.click();
    const savedNote = page.getByText("Saved note on", { exact: false });
    await expect(savedNote).toBeVisible();
    staleRead.resolve();
    await expect.poll(() => reads).toBe(2);
    await expect(savedNote).toBeVisible();
    await expect(save).toHaveCount(0);
  } finally {
    staleRead.resolve();
    nextRead.resolve();
  }
});

test("A failed answer has its Retry on the same line, and a short chat starts at the top", async (t) => {
  const { page, origin } = await docChatFixture(
    t,
    (request) =>
      new URL(request.url).pathname === "/api/engine/doc/conversations"
        ? Response.json({ conversations: [conversation], next_before: null })
        : Response.json({
            conversation,
            turns: [{ ...answeredTurn, idempotency_key: id, state: "failed", answer: null }],
          }),
    undefined,
    { viewport: { width: 1440, height: 900 }, hasTouch: false },
  );
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const failed = page.getByText("Doc couldn’t answer.");
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await expect(retry).toBeVisible();
  const line = await failed.boundingBox();
  const button = await retry.boundingBox();
  const pane = await page.locator(".doc-chat__scroll").boundingBox();
  assert.ok(line && button && pane);
  assert.ok(button.y < line.y + line.height && button.y + button.height > line.y, "Retry shares the failed line");
  assert.ok(button.x - (line.x + line.width) < 80, "Retry sits next to the failed line, not at the far edge");
  const asking = await page.locator(".doc-chat__question").boundingBox();
  assert.ok(asking && asking.y - pane.y < 24, "a short chat starts at the top of the conversation");
});

test("On a phone the chats slide in over the conversation and close from the dimmed side", async (t) => {
  const { page, origin } = await docChatFixture(t, (request) =>
    new URL(request.url).pathname === "/api/engine/doc/conversations"
      ? Response.json({ conversations: [conversation], next_before: null })
      : Response.json({ conversation, turns: [{ ...answeredTurn, idempotency_key: id }] }),
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const answer = page.getByText(answeredTurn.answer.text);
  await expect(answer).toBeVisible();
  const chat = page.getByRole("link", { name: new RegExp(`^${question}`) });
  await expect(chat).toBeHidden();
  const before = await answer.boundingBox();
  const toggle = page.getByRole("button", { name: "Recent chats", exact: true });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(chat).toBeFocused();
  const panel = await page.getByRole("complementary", { name: "Chats" }).boundingBox();
  assert.ok(
    panel && panel.x === 0 && panel.width < 390,
    `the chats cover the left at ${panel?.x}, ${panel?.width}px wide`,
  );
  assert.deepEqual(await answer.boundingBox(), before, "the conversation stays where it was under the chats");
  await page.mouse.click(385, 400);
  await expect(chat).toBeHidden();
  await expect(toggle).toBeFocused();
});

test("On a phone the open chats keep Tab inside them and close on Escape wherever focus is", async (t) => {
  let listArrives!: () => void;
  const listSent = new Promise<void>((resolve) => {
    listArrives = resolve;
  });
  const { page, origin } = await docChatFixture(t, async (request) => {
    if (new URL(request.url).pathname !== "/api/engine/doc/conversations") {
      return Response.json({ conversation, turns: [{ ...answeredTurn, idempotency_key: id }] });
    }
    await listSent;
    return Response.json({ conversations: [conversation], next_before: id });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const toggle = page.getByRole("button", { name: "Recent chats", exact: true });
  // The partner opens the chats before the list has arrived.
  await toggle.click();
  listArrives();
  const list = page.getByRole("complementary", { name: "Chats" });
  const chat = list.getByRole("link", { name: new RegExp(`^${question}`) });
  const older = list.getByRole("button", { name: "Older chats" });
  const pencil = list.getByRole("link", { name: "New chat" });
  await expect(chat).toBeFocused();
  await expect(older).toBeEnabled();
  await page.keyboard.press("Tab");
  await expect(older).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(pencil).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(older).toBeFocused();
  await older.evaluate((element) => element.blur());
  await page.keyboard.press("Escape");
  await expect(chat).toBeHidden();
  await expect(toggle).toBeFocused();
});

test("On a phone Older chats keeps focus when the page it loads holds the current chat", async (t) => {
  const newer = { ...conversation, id: "00000000-0000-4000-8000-000000000003", title: "A newer question" };
  let chatArrives!: () => void;
  const chatSent = new Promise<void>((resolve) => {
    chatArrives = resolve;
  });
  const { page, origin } = await docChatFixture(t, async (request) => {
    const url = new URL(request.url);
    if (url.pathname !== "/api/engine/doc/conversations") {
      await chatSent;
      return Response.json({ conversation, turns: [{ ...answeredTurn, idempotency_key: id }] });
    }
    return Response.json(
      url.searchParams.has("before")
        ? { conversations: [conversation], next_before: id }
        : { conversations: [newer], next_before: newer.id },
    );
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await page.getByRole("button", { name: "Recent chats", exact: true }).click();
  const list = page.getByRole("complementary", { name: "Chats" });
  const older = list.getByRole("button", { name: "Older chats" });
  // Older chats waits while the current chat is still loading, and looks it.
  await expect(older).toBeDisabled();
  await expect(older).toHaveCSS("opacity", "0.55");
  await expect(older).toHaveCSS("cursor", "not-allowed");
  chatArrives();
  await expect(older).toBeEnabled();
  await expect(older).toHaveCSS("opacity", "1");
  await older.focus();
  await page.keyboard.press("Enter");
  await expect(list.getByRole("link", { name: new RegExp(`^${question}`) })).toBeVisible();
  await expect(older).toBeEnabled();
  await expect(older).toBeFocused();
});

test("A first-time partner on a phone sees no conversations yet and can send a first question", async (t) => {
  const { page, origin } = await docChatFixture(t, async (request) =>
    new URL(request.url).pathname === "/api/engine/doc/turns"
      ? Response.json({
          conversation_id: id,
          turn: { ...answeredTurn, idempotency_key: (await request.json()).idempotency_key },
        })
      : Response.json({ conversations: [], next_before: null }),
  );
  await page.goto(`${origin}/doc-chats?mode=live`);
  await expect(page.getByText("What do you need?")).toBeVisible();
  await page.getByRole("button", { name: "Recent chats", exact: true }).click();
  await expect(page.getByText("No conversations yet")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText("No conversations yet")).toBeHidden();
  await page.getByLabel("Question for Doc").fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
  await expect(page.getByText("What do you need?")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(question, { useInnerText: true });
  await page.getByRole("button", { name: "Recent chats", exact: true }).click();
  await expect(page.getByRole("link", { name: question })).toBeVisible();
  await expect(page.getByText("No conversations yet")).toHaveCount(0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

test("Enter sends a Doc question once and Shift+Enter starts a new line", async (t) => {
  const asks: { question: string; idempotency_key: string }[] = [];
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const { page, origin } = await docChatFixture(t, async (request) => {
    if (new URL(request.url).pathname !== "/api/engine/doc/turns")
      return Response.json({ conversations: [], next_before: null });
    const ask = await request.json();
    asks.push(ask);
    await answered;
    return Response.json({ conversation_id: id, turn: { ...answeredTurn, idempotency_key: ask.idempotency_key } });
  });
  await page.goto(`${origin}/doc-chats?mode=live`);
  const composer = page.getByLabel("Question for Doc");
  await expect(composer).toBeEnabled();

  await composer.press("Enter");
  await expect(composer).toHaveValue("");
  await composer.fill("   ");
  await composer.press("Enter");
  await expect(composer).toHaveValue("   ");

  await composer.fill("First line");
  await composer.press("Shift+Enter");
  await composer.pressSequentially("second line");
  await expect(composer).toHaveValue("First line\nsecond line");

  const composingEnterKept = await composer.evaluate((field) =>
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }),
    ),
  );
  assert.equal(composingEnterKept, true);

  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await composer.evaluate((field) => {
    for (let press = 0; press < 2; press++)
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  await expect(page.getByText("Sending question…")).toBeVisible();
  await page.keyboard.press("Enter");
  answer();
  await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
  await expect(composer).toHaveValue("");
  assert.deepEqual(
    asks.map((ask) => ask.question),
    ["First line\nsecond line"],
  );
});

test("The typing box is centered on a new chat, grows with the text, and counts only from 3,500 characters", async (t) => {
  const { page, origin } = await docChatFixture(
    t,
    async (request) =>
      new URL(request.url).pathname === "/api/engine/doc/turns"
        ? Response.json({
            conversation_id: id,
            turn: { ...answeredTurn, idempotency_key: (await request.json()).idempotency_key },
          })
        : Response.json({ conversations: [], next_before: null }),
    undefined,
    { viewport: { width: 1440, height: 772 } },
  );
  await page.goto(`${origin}/doc-chats?mode=live`);
  const box = page.getByLabel("Question for Doc");
  const card = page.locator(".doc-chat__composer");
  const send = page.getByRole("button", { name: "Send", exact: true });
  await expect(box).toHaveAttribute("placeholder", "Ask about a deal, a lead, a client or your mail");
  const [hello, centered] = await Promise.all([page.getByText("What do you need?").boundingBox(), card.boundingBox()]);
  assert.ok(hello && centered, "the new chat shows its line and the typing box");
  assert.ok(Math.abs(centered.y + centered.height / 2 - 772 / 2) < 80, `the box sits mid-screen at ${centered.y}`);
  assert.ok(centered.y - (hello.y + hello.height) < 48, "What do you need? sits just above the box");
  const sendBox = await send.boundingBox();
  assert.ok(sendBox && sendBox.width === sendBox.height, "Send is a round icon button");
  assert.ok(
    await send.evaluate(
      (button) => parseFloat(getComputedStyle(button).borderRadius) >= button.getBoundingClientRect().width / 2,
    ),
    "Send is a circle",
  );

  const height = async () => (await box.boundingBox())?.height ?? 0;
  await box.fill("One line");
  const oneLine = await height();
  await box.fill("Line one\nLine two\nLine three\nLine four");
  assert.ok((await height()) > oneLine * 3, "the box grows as lines are added");

  const count = page.getByText("/ 4,000");
  await box.fill("a".repeat(3499));
  await expect(count).toHaveCount(0);
  await expect(box).not.toHaveAttribute("aria-describedby");
  await box.fill("a".repeat(3500));
  await expect(count).toHaveText("3,500 / 4,000");
  await expect(box).toHaveAccessibleDescription("3,500 / 4,000");
  await expect(send).toBeEnabled();
  await box.fill("a".repeat(4001));
  await expect(count).toHaveText("4,001 / 4,000");
  await expect(send).toBeDisabled();
  const colorOf = (locator: typeof count) => locator.evaluate((node) => getComputedStyle(node).color);
  await box.fill("a".repeat(3500));
  const quiet = await colorOf(count);
  await box.fill("a".repeat(4001));
  assert.notEqual(await colorOf(count), quiet, "past 4,000 characters the count turns red");

  await box.fill(Array.from({ length: 60 }, (_, line) => `Line ${line}`).join("\n"));
  const cap = 0.4 * 772;
  const capped = await box.evaluate((node) => ({ client: node.clientHeight, scroll: node.scrollHeight }));
  assert.ok(capped.client <= cap + 1, `the box stops growing at 40% of the screen, at ${capped.client}`);
  assert.ok(capped.scroll > capped.client, "past the cap the text scrolls inside the box");

  await box.fill("a");
  const idleSend = await send.evaluate((button) => getComputedStyle(button).backgroundColor);
  await send.hover();
  await expect.poll(() => send.evaluate((button) => getComputedStyle(button).backgroundColor)).not.toBe(idleSend);

  await box.fill(question);
  await send.click();
  await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
  await expect(box).toHaveAttribute("placeholder", "Ask Doc");
  const docked = await card.boundingBox();
  assert.ok(
    docked && 772 - (docked.y + docked.height) < 40,
    `after the first question the box sits at the bottom, at ${docked?.y}`,
  );
});

test("On a phone the typing box stays just above the bottom menu in a long chat", async (t) => {
  const turns = Array.from({ length: 8 }, (_, index) => ({
    ...answeredTurn,
    id: `00000000-0000-4000-8000-${String(400 + index).padStart(12, "0")}`,
    position: index + 1,
    idempotency_key: id,
    answer: { ...answeredTurn.answer, text: `Example answer ${index + 1}.\nIt has a second line.\nAnd a third.` },
  }));
  const { page, origin } = await docChatFixture(t, (request) =>
    new URL(request.url).pathname === "/api/engine/doc/conversations"
      ? Response.json({ conversations: [conversation], next_before: null })
      : Response.json({ conversation, turns }),
  );
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText("Example answer 8.", { exact: false })).toBeAttached();
  const menu = page.getByRole("navigation", { name: "Primary navigation" });
  for (const top of [0, 1e6]) {
    await page.evaluate((y) => scrollTo(0, y), top);
    const [card, bar] = await Promise.all([page.locator(".doc-chat__composer").boundingBox(), menu.boundingBox()]);
    assert.ok(
      card && bar && card.y + card.height <= bar.y && bar.y - (card.y + card.height) <= 24,
      `the box ends at ${card && card.y + card.height}, the menu starts at ${bar?.y}`,
    );
  }
  const field = page.getByLabel("Question for Doc");
  for (const focused of [false, true]) {
    if (focused) await field.focus();
    await page.evaluate((y) => scrollTo(0, y), 1e6);
    const card = await page.locator(".doc-chat__dock").boundingBox();
    assert.ok(card, "the typing box is on screen");
    const gap = await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest(".doc-chat__dock") !== null,
      { x: card.x + 2, y: card.y + card.height + 6 },
    );
    assert.ok(gap, `nothing scrolls into view below the box${focused ? " while it is focused" : ""}`);
  }
});

for (const [status, line] of [
  ["ready", "Doc is ready on your Mac."],
  ["not_set_up", "Doc isn't set up on your Mac yet."],
  ["mac_off", "Doc answers when your Mac is on."],
  ["signed_out", "On the Mac that runs Doc, sign in again to the AI app Doc was set up with."],
  ["plan_limited", "Doc is paused until your model's plan resets."],
] as const) {
  test(`Under the typing box one line gives the Mac's status: ${status}`, async (t) => {
    const { page, origin } = await docChatFixture(
      t,
      (request) =>
        new URL(request.url).pathname === "/api/engine/doc/link"
          ? Response.json({ status })
          : Response.json({ conversations: [], next_before: null }),
      undefined,
      { viewport: { width: 1440, height: 772 } },
    );
    await page.goto(`${origin}/doc-chats?mode=live`);
    const mac = page.locator(".doc-chat__dock > p");
    await expect(mac).toHaveText(status === "not_set_up" ? `${line} Set up in Settings` : line);
    const [box, under] = await Promise.all([page.locator(".doc-chat__composer").boundingBox(), mac.boundingBox()]);
    assert.ok(box && under && under.y >= box.y + box.height, "the line sits under the typing box");
    const dot = await mac.evaluate((element) => ({
      dot: getComputedStyle(element, "::before").backgroundColor,
      text: getComputedStyle(element).color,
    }));
    assert.equal(dot.dot === dot.text, status !== "ready", "ready has the green dot and every other status a grey one");
    if (status === "not_set_up")
      await expect(mac.getByRole("link", { name: "Set up in Settings" })).toHaveAttribute("href", "/settings");
    await page.setViewportSize({ width: 390, height: 844 });
    if (status === "ready") await expect(mac).toBeHidden();
    else await expect(mac).toBeVisible();
  });
}

test("Doc uses the engine's model and waiting code on screen", async (t) => {
  const { page, origin } = await docChatFixture(t, (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/link")
      return Response.json({ status: "mac_off", readiness_code: "doc_signed_out", backend: "codex" });
    if (path === `/api/engine/doc/conversations/${id}`)
      return Response.json({
        conversation,
        turns: [
          { ...queuedTurn, waiting_reason: "old wording", waiting_reason_code: "doc_plan_limit", backend: "claude" },
        ],
      });
    return Response.json({ conversations: [conversation], next_before: null });
  });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText("Doc is paused until your Claude Code plan resets.")).toBeVisible();
  await expect(page.getByText("Sign in to Codex on your Mac.")).toBeVisible();
});

test("Doc shows the chat startup blocker and names the plan with its reset time", async (t) => {
  const reason = "Doc link needs a Mac without managed Codex settings.";
  const { page, origin } = await docChatFixture(t, (request) => {
    if (new URL(request.url).pathname === "/api/engine/doc/link")
      return Response.json({ status: "unavailable", readiness_code: "doc_unavailable", provider: "codex", reason });
    if (new URL(request.url).pathname === `/api/engine/doc/conversations/${id}`)
      return Response.json({
        conversation,
        turns: [
          {
            ...queuedTurn,
            waiting_reason: "old wording",
            waiting_reason_code: "doc_plan_limit",
            waiting_provider: "codex",
            waiting_resets_at: "2100-01-01T00:05:00Z",
          },
        ],
      });
    return Response.json({ conversations: [conversation], next_before: null });
  });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText(reason, { exact: true })).toBeVisible();
  await expect(page.getByText(/Doc is paused until your Codex plan resets at \d+:\d+ [AP]M\./)).toBeVisible();
});

test("A conversation accepts a future backend and uses neutral waiting text", async (t) => {
  const { page, origin } = await docChatFixture(t, (request) => {
    const path = new URL(request.url).pathname;
    if (path === `/api/engine/doc/conversations/${id}`)
      return Response.json({
        conversation,
        turns: [
          { ...queuedTurn, waiting_reason: "old text", waiting_reason_code: "doc_signed_out", backend: "future" },
        ],
      });
    return Response.json({ conversations: [conversation], next_before: null });
  });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(
    page.getByText("On the Mac that runs Doc, sign in again to the AI app Doc was set up with."),
  ).toBeVisible();
});

test("A sent question accepts a future backend", async (t) => {
  const { page, origin } = await docChatFixture(t, async (request) => {
    if (new URL(request.url).pathname === "/api/engine/doc/turns") {
      const ask = await request.json();
      return Response.json({
        conversation_id: id,
        turn: { ...answeredTurn, idempotency_key: ask.idempotency_key, backend: "future" },
      });
    }
    return Response.json({ conversations: [], next_before: null });
  });
  await page.goto(`${origin}/doc-chats?mode=live`);
  await page.getByLabel("Question for Doc").fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(answeredTurn.answer.text)).toBeVisible();
});

test("The Mac status line shows nothing when its read fails and reads again when a waiting question is answered", async (t) => {
  let answer = false;
  let linkReads = 0;
  const { page, origin } = await docChatFixture(
    t,
    (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/link":
          linkReads++;
          return linkReads === 1
            ? new Response(null, { status: 503 })
            : Response.json({ status: answer ? "ready" : "mac_off" });
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        default:
          return Response.json({
            conversation,
            turns: [answer ? answered : { ...queuedTurn, waiting_reason: "Doc answers when your Mac is on." }],
          });
      }
    },
    undefined,
    { viewport: { width: 1440, height: 772 } },
  );
  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const mac = page.locator(".doc-chat__dock > p");
  await expect(page.getByText("Doc answers when your Mac is on.")).toBeVisible();
  await expect.poll(() => linkReads).toBe(1);
  await expect(mac).toHaveCount(0);
  answer = true;
  await live.notice();
  await expect(page.getByText(answered.answer.text)).toBeVisible();
  await expect(mac).toHaveText("Doc is ready on your Mac.");
  assert.equal(linkReads, 2);
});

test("The Mac status line reads again when a follow-up comes back already answered", async (t) => {
  const followUp = {
    ...answeredTurn,
    id: "00000000-0000-4000-8000-000000000003",
    idempotency_key: "00000000-0000-4000-8000-000000000004",
    position: 2,
    question: "Any follow-ups?",
  };
  let asked = false;
  let linkReads = 0;
  const { page, origin } = await docChatFixture(
    t,
    (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/link":
          linkReads++;
          return Response.json({ status: asked ? "ready" : "mac_off" });
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case "/api/engine/doc/turns":
          asked = true;
          return Response.json({ conversation_id: id, turn: followUp }, { status: 202 });
        default:
          return Response.json({ conversation, turns: asked ? [answered, followUp] : [answered] });
      }
    },
    undefined,
    { viewport: { width: 1440, height: 772 } },
  );
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const mac = page.locator(".doc-chat__dock > p");
  await expect(mac).toHaveText("Doc answers when your Mac is on.");
  await page.getByLabel("Question for Doc").fill(followUp.question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(mac).toHaveText("Doc is ready on your Mac.");
  assert.equal(linkReads, 2);
});

for (const path of [`/doc-chats?id=${id}`, `/doc/conversations/${id}/turns/${id}`]) {
  test(`An unavailable legacy link offers a new chat: ${path}`, async (t) => {
    const { page, origin } = await docChatFixture(t, (request) =>
      new URL(request.url).pathname === "/api/engine/doc/conversations"
        ? Response.json({ conversations: [], next_before: null })
        : Response.json({}, { status: 404 }),
    );
    await page.goto(`${origin}${path}${path.includes("?") ? "&" : "?"}mode=live`);
    await expect(page.getByRole("status")).toHaveText("This older conversation wasn't kept");
    await page.getByRole("link", { name: "New chat" }).click();
    await expect(page.getByLabel("Question for Doc")).toBeEnabled();
  });
}

for (const [width, theme, conflict, unavailable] of [
  [390, "light"],
  [390, "dark"],
  [1440, "light"],
  [1440, "dark"],
  [390, "light", "version_conflict"],
  [1440, "dark", "draft_changed"],
  [390, "light", undefined, ["not_set_up", "Doc isn't set up on your Mac yet."]],
  [390, "dark", undefined, ["mac_off", "Doc answers when your Mac is on."]],
  [
    1440,
    "light",
    undefined,
    ["signed_out", "On the Mac that runs Doc, sign in again to the AI app Doc was set up with."],
  ],
  [1440, "dark", undefined, ["plan_limited", "Doc is paused until your model's plan resets."]],
  [390, "dark", undefined, ["legacy", "Sign in with DoctorCRE to talk to Doc."]],
  [1440, "light", undefined, ["read_failed", "Couldn't check whether Doc is ready."]],
] as const) {
  const scenario = unavailable ? ` with Doc link ${unavailable[0]}` : conflict ? ` after ${conflict}` : "";
  test(`Home reviews a Doc draft revision at ${width}px in ${theme}${scenario}`, async (t) => {
    const version = 7;
    const emailId = "00000000-0000-4000-8000-000000000005";
    const reviewKey = `reply_draft:${savedId}`;
    const email = { kind: "email", subject: "Floor plan request", body: "Can you send the east suite plan?" };
    const draft = { draft_id: savedId, version, subject: "Re: Floor plan request", body: "I will send the plan." };
    const field = width === 1440 && !conflict ? "subject" : "body";
    const proposed = field === "subject" ? "East suite plan" : "I can send the plan tomorrow.";
    const edited = field === "subject" ? "East suite floor plan" : "I can send the plan by noon tomorrow.";
    const result = { kind: "reply_revision", id: savedId, href: draftHref, version: version + 1 };
    const context = { kind: "reply_draft", id: savedId, version };
    const target = { ref: { kind: "reply_draft", id: savedId }, version, href: draftHref, label: "Reply draft" };
    let linkReads = 0;
    const { page, origin } = await docChatFixture(t, async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/link":
          linkReads++;
          return unavailable?.[0] === "read_failed"
            ? new Response(null, { status: 503 })
            : Response.json({ status: unavailable?.[0] ?? "ready" });
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [], next_before: null });
        case "/api/engine/doc/turns": {
          const ask = await request.json();
          assert.deepEqual(ask.context, context);
          assert.equal(ask.conversation_id, undefined);
          return Response.json({
            conversation_id: id,
            turn: {
              ...answeredTurn,
              question: ask.question,
              idempotency_key: ask.idempotency_key,
              context: { ...context, activity_id: emailId, mailbox_user_id: id },
              draft_review: { draft_id: savedId, version, current: "pending_same" },
              answer: {
                kind: "answer",
                text: "I made the timing more specific.",
                sources: [target],
                proposal: { kind: "reply_revision", target, [field]: proposed },
              },
            },
          });
        }
        case confirmationPath: {
          const command = await request.json();
          assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
          assert.deepEqual(command.edits, { [field]: edited });
          if (conflict)
            return Response.json(
              { error: conflict, version: conflict === "draft_changed" ? version : version + 1 },
              { status: 409 },
            );
          Object.assign(draft, { [field]: edited, version: result.version });
          return Response.json({ result });
        }
        default:
          return new Response(null, { status: 404 });
      }
    });
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript((theme) => {
      localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
    }, theme);
    // Use the app's live hostname while keeping every request on the loopback fixture.
    const app = "https://app.doctorcre.com";
    await page.route(`${app}/**`, async (route) => {
      const response = await route.fetch({ url: route.request().url().replace(app, origin), maxRedirects: 0 });
      if (unavailable?.[0] === "legacy" && new URL(route.request().url()).pathname === "/auth/session") {
        const headers = response.headers();
        delete headers["x-doctorcre-partner-sign-in"];
        await route.fulfill({ response, headers });
      } else {
        await route.fulfill({ response });
      }
    });
    await page.route("**/mcp", async (route) => {
      const {
        id,
        params: { name, arguments: args },
      } = route.request().postDataJSON();
      if (!["read-engine-home-card", "read-engine-home-draft"].includes(name))
        return route.fulfill({ json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "{}" }] } } });
      const payload =
        name === "read-engine-home-card"
          ? {
              item_id: reviewKey,
              source_type: "email_proposal",
              source_id: savedId,
              reply_draft_id: savedId,
              reply_draft_status: "pending",
              source_version: String(draft.version),
              source_state: "needs_attention",
              title: "Reply about the floor plan",
              base_version: `${draft.version}:0:inbox`,
              activity_at: created_at,
              section: "inbox",
              disposition: "inbox",
              unseen: false,
              snoozed_until: null,
              hold_until: null,
              kind_label: "Reply draft",
              context_label: null,
              due_on: null,
              open_url: null,
              deal_id: null,
              action_id: null,
              action_version: null,
              completed_at: null,
              waiting_version: 0,
              waiting_on: null,
              merged_source_ids: [],
            }
          : {
              ...draft,
              status: "pending",
              to: "sender@example.test",
              cc: "partner@example.test",
              attachments: [],
              source_activity: email,
              thread: [{ ...email, activity_id: emailId, happened_at: created_at, sender_name: "Maya Example" }],
            };
      assert.equal(
        name === "read-engine-home-card" ? args.item_id : args.id,
        name === "read-engine-home-card" ? reviewKey : savedId,
      );
      await route.fulfill({
        json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
      });
    });
    const fits = async () => {
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    };
    await page.goto(app + draftHref);
    await expect(page.getByText(email.body, { exact: true })).toBeVisible();
    await expect(page.getByText(draft.body, { exact: true })).toBeVisible();
    await fits();
    const talk = page.getByRole("link", { name: "Talk to Doc about this draft", exact: true });
    if (unavailable) {
      await expect(talk).toHaveCount(0);
      await expect.poll(() => linkReads).toBe(unavailable[0] === "legacy" ? 0 : 1);
      await expect(page.getByText(unavailable[1], { exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Talk to Doc about this draft" })).toHaveCount(0);
      await fits();
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "Subject", exact: true })).toBeEditable();
      return;
    }
    await talk.click({ timeout: 3000 });
    await expect(page.getByRole("link", { name: "Open reply review" })).toHaveAttribute("href", draftHref);
    await page.getByLabel("Question for Doc").fill("Can you clarify when I'll send the floor plan?");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const revision = page.getByRole("textbox", { name: field === "subject" ? "Subject" : "Reply", exact: true });
    await expect(revision).toHaveValue(proposed);
    await expect(page.getByRole("button", { name: "Send reply", exact: true })).toHaveCount(0);
    await fits();
    await revision.fill(edited);
    const save = page.getByRole("button", { name: "Save revision", exact: true });
    await save.click();
    if (conflict) {
      const alert = page.getByRole("alert");
      await expect(alert).toContainText(
        conflict === "version_conflict" ? "This draft has a newer revision." : "This draft is no longer pending.",
      );
      await expect(alert.getByRole("link", { name: "Open fresh review" })).toHaveAttribute("href", draftHref);
      await expect(revision).toHaveValue(edited);
      await expect(save).toBeDisabled();
      return;
    }
    await expect(page).toHaveURL(app + draftHref);
    await expect(page.getByText(edited, { exact: true })).toBeVisible();
    await expect(page.getByText(draft[field === "subject" ? "body" : "subject"], { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send reply", exact: true })).toBeVisible();
    await fits();
  });
}

for (const current of ["changed", "gone", "pending_same"] as const) {
  test(`A second Doc tab opens a failed draft turn with current status ${current}`, async (t) => {
    const version = 7;
    let draftStatus: "changed" | "gone" | "pending_same" = "pending_same";
    const { page, origin } = await docChatFixture(t, (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({
            conversation,
            turns: [
              {
                ...answeredTurn,
                idempotency_key: id,
                state: "failed",
                answer: null,
                context: { kind: "reply_draft", id: savedId, version, activity_id: id, mailbox_user_id: id },
                draft_review: { draft_id: savedId, version, current: draftStatus },
              },
            ],
          });
        default:
          return new Response(null, { status: 404 });
      }
    });
    const chatUrl = `${origin}/doc-chats?mode=live&chat=${id}`;
    await page.goto(chatUrl);
    await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();

    draftStatus = current;
    const secondTab = await page.context().newPage();
    await secondTab.goto(chatUrl);
    const chat = secondTab.getByRole("region", { name: "Conversation" });
    await expect(chat.getByText(question, { exact: true })).toBeVisible();
    const retry = chat.getByRole("button", { name: "Retry", exact: true });
    const freshReview = chat.getByRole("link", { name: "Open fresh review" });
    if (current === "pending_same") {
      await expect(retry).toBeVisible();
      await expect(freshReview).toHaveCount(0);
    } else {
      await expect(retry).toHaveCount(0);
      await expect(freshReview).toHaveAttribute("href", draftHref);
    }
  });
}

for (const [position, conflict, current, message] of [
  [1, "version_conflict", "changed", "This draft has a newer revision."],
  [2, "draft_changed", "gone", "This draft is no longer pending."],
] as const) {
  test(`Doc retries draft question ${position} with its original context and keeps a new unsent question`, async (t) => {
    const version = 7;
    const context = { kind: "reply_draft", id: savedId, version };
    let draftStatus: "pending_same" | typeof current = "pending_same";
    const turn = {
      ...answeredTurn,
      position,
      idempotency_key: "00000000-0000-4000-8000-000000000003",
      state: "failed",
      answer: null,
      context: { ...context, activity_id: id, mailbox_user_id: id },
    };
    const { page, origin } = await docChatFixture(t, async (request) => {
      const url = new URL(request.url);
      const path = url.pathname;
      if (path === "/api/engine/doc/conversations") {
        if (url.searchParams.has("before"))
          return Response.json({
            conversations: [{ ...conversation, id: turn.id, title: "An older example chat" }],
            next_before: null,
          });
        return Response.json({ conversations: [conversation], next_before: id });
      }
      if (path === detailPath)
        return Response.json({
          conversation,
          turns: [{ ...turn, draft_review: { draft_id: savedId, version, current: draftStatus } }],
        });
      assert.equal(path, "/api/engine/doc/turns");
      assert.deepEqual(await request.json(), {
        question,
        idempotency_key: turn.idempotency_key,
        ...(position === 1 ? { context } : { conversation_id: id }),
      });
      draftStatus = current;
      return Response.json(
        { error: conflict, version: current === "changed" ? version + 1 : version },
        { status: 409 },
      );
    });
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    const composer = page.getByLabel("Question for Doc");
    await composer.fill("One more thing to ask");
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    await retry.click();
    await expect(page.getByRole("status")).toHaveText(message);
    await expect(page.getByRole("link", { name: "Open fresh review" })).toHaveAttribute("href", draftHref);
    await expect(composer).toHaveValue("One more thing to ask");
    await expect(retry).toHaveCount(0);
    await page.getByRole("button", { name: "Recent chats", exact: true }).click();
    await page.getByRole("button", { name: "Older chats" }).click();
    await expect(page.getByRole("link", { name: "An older example chat" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("link", { name: "Open fresh review" })).toBeVisible({ timeout: 3000 });
    await expect(retry).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("link", { name: "Open fresh review" })).toHaveAttribute("href", draftHref);
    await expect(retry).toHaveCount(0);
    await expect(composer).toHaveValue("One more thing to ask");
  });
}

test("A phone chat row shows both its latest message time and its attention mark", async (t) => {
  const chat = {
    ...conversation,
    title: "Which example deals are waiting on the new lease draft?",
    last_message_at: "2026-11-25T17:05:00Z",
    state: "waiting_ok",
  };
  const { page, origin } = await docChatFixture(
    t,
    () =>
      Response.json({
        conversations: [
          chat,
          {
            id: "00000000-0000-4000-8000-000000000055",
            title: "An older example",
            created_at: "2025-12-30T18:00:00Z",
            state: "waiting_ok",
          },
        ],
        next_before: null,
      }),
    undefined,
    { hasTouch: true },
  );
  await pausedClock(page, new Date("2026-11-25T18:00:00Z"));
  await page.goto(`${origin}/doc-chats?mode=live`);
  await page.getByRole("button", { name: "Recent chats" }).tap();
  const row = page.getByRole("link", { name: new RegExp(chat.title.replace("?", "")) });
  await expect(row.locator("time")).toHaveText("11:05a", { useInnerText: true });
  const older = page.getByRole("link", { name: /^An older example/ });
  await expect(older.locator("time")).toHaveText("12/30/25", { useInnerText: true });
  await expect(older.getByText("Needs your attention")).toHaveCount(1);
  await expect(row.getByText("Needs your attention")).toHaveCount(1);
  const fit = await row.evaluate((link) => {
    const title = link.firstElementChild?.getBoundingClientRect();
    const time = link.querySelector("time")?.getBoundingClientRect();
    const row = link.getBoundingClientRect();
    return title && time && row.height === 44 && title.right <= time.left && time.right <= row.right;
  });
  assert.equal(fit, true, "the title, time and mark fit on a single 44px row");
});

for (const followUp of [false, true]) {
  test(`The record picker sends the selected lead with a ${followUp ? "follow-up" : "new"} question`, async (t) => {
    const lead = { kind: "lead", id: "00000000-0000-4000-8000-000000000044" };
    const asks: unknown[] = [];
    const nextAt = "2026-01-02T00:00:00Z";
    const nextId = "00000000-0000-4000-8000-000000000055";
    const newer = { id: nextId, title: "Newer chat", created_at: nextAt };
    const { page, origin } = await docChatFixture(
      t,
      async (request) => {
        const url = new URL(request.url);
        switch (url.pathname) {
          case "/api/engine/doc/conversations":
            return Response.json({ conversations: followUp ? [newer, conversation] : [], next_before: null });
          case `/api/engine/doc/conversations/${id}`:
            return Response.json({ conversation, turns: [{ ...answeredTurn, idempotency_key: id }] });
          case "/api/engine/doc/records":
            assert.equal(url.searchParams.get("query"), "Example Dental");
            return Response.json({ records: [{ ref: lead, label: "Example Dental", city: "Example City" }] });
          case "/api/engine/doc/turns": {
            const ask = await request.json();
            asks.push(ask);
            return Response.json({
              conversation_id: id,
              turn: {
                ...answeredTurn,
                id: nextId,
                position: followUp ? 2 : 1,
                created_at: nextAt,
                state: "queued",
                answer: null,
                idempotency_key: ask.idempotency_key,
                question: ask.question,
                context: ask.context,
              },
            });
          }
          default:
            return new Response(null, { status: 404 });
        }
      },
      undefined,
      { hasTouch: !followUp, ...(followUp && { viewport: { width: 1280, height: 640 } }) },
    );
    await page.goto(`${origin}/doc-chats?mode=live${followUp ? `&chat=${id}` : ""}`);
    const picker = page.getByRole("button", { name: "Point Doc at a record" });
    await picker.click();
    const search = page.getByRole("searchbox", { name: "Find a deal, lead or client" });
    await expect(search).toBeFocused();
    const bounds = await page.getByRole("dialog").boundingBox();
    assert.ok(bounds && bounds.width <= (followUp ? 480 : 390), `Record picker is ${bounds?.width}px wide`);
    await search.fill("Example Dental");
    await page.getByRole("button", { name: /Example Dental.*Lead.*Example City/ }).click();
    const chip = page.getByRole("button", { name: "Remove Example Dental" });
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(chip).toHaveCount(0);
    await picker.click();
    await search.fill("Example Dental");
    await page.getByRole("button", { name: /Example Dental.*Lead.*Example City/ }).click();
    await page.getByLabel("Question for Doc").fill("What is next?");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(chip).toHaveCount(0);
    expect(asks).toEqual([
      {
        question: "What is next?",
        idempotency_key: expect.any(String),
        ...(followUp && { conversation_id: id }),
        context: lead,
      },
    ]);
    if (followUp) {
      const row = page.getByRole("complementary", { name: "Chats" }).locator("li").first();
      await expect(row.getByRole("link", { name: /^Which example deals/ })).toBeVisible();
      await expect(row.locator("time")).toHaveAttribute("datetime", nextAt);
      await expect(row.getByText("Doc is working")).toHaveCount(1);
    }
  });
}

test("Deal follow-up launch sends the exact subject and workflow", async (t) => {
  const context = { kind: "deal", id, workflow: "deal_follow_up" };
  const asks: unknown[] = [];
  const { page, origin } = await docChatFixture(t, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [], next_before: null });
      case "/api/engine/doc/turns": {
        const ask = await request.json();
        asks.push(ask.context);
        return Response.json({
          conversation_id: id,
          turn: { ...answeredTurn, context, idempotency_key: ask.idempotency_key },
        });
      }
      default:
        return new Response(null, { status: 404 });
    }
  });
  await page.goto(`${origin}/doc-chats?mode=live&deal=${id}&workflow=deal_follow_up`);
  await expect(page.getByLabel("Question for Doc")).toHaveValue("What needs attention on this deal?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => asks).toEqual([context]);
});

for (const width of [390, 1280]) {
  test(`deal choices and approved Knowledge open exact sources at ${width}px`, async (t) => {
    const first = "00000000-0000-4000-8000-000000000021";
    const second = "00000000-0000-4000-8000-000000000022";
    const third = "00000000-0000-4000-8000-000000000023";
    const deal = (id: string, phase: string, owner: string) => ({
      ref: { kind: "deal", id },
      label: "Example Cedar Lease",
      phase,
      owner,
      href: `/deals?deal=${id}`,
    });
    const clarification = {
      ...answeredTurn,
      answer: {
        kind: "clarification",
        text: "Which lease?",
        proposal: null,
        sources: [deal(first, "Pending", "Joe"), deal(second, "Closed", "Dell"), deal(third, "Pending", "Joe")],
      },
      idempotency_key: id,
    };
    const answer = {
      ...answeredTurn,
      id: third,
      position: 2,
      idempotency_key: third,
      answer: {
        kind: "answer",
        text: "The lease is pending.",
        proposal: null,
        sources: [
          deal(first, "Pending", "Joe"),
          {
            ref: { kind: "knowledge", id: second },
            label: "Example follow-up",
            version: 2,
            href: `/api/engine/knowledge/${second}/2`,
          },
        ],
      },
    };
    const { page, origin } = await docChatFixture(
      t,
      (request) =>
        new URL(request.url).pathname === "/api/engine/doc/conversations"
          ? Response.json({ conversations: [conversation], next_before: null })
          : Response.json({ conversation, turns: [clarification, answer] }),
      undefined,
      { viewport: { width, height: 844 } },
    );
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    const matches = page.getByRole("list", { name: "Matches" });
    await expect(matches.getByRole("link", { name: "Example Cedar Lease · Pending · Joe · Option 1" })).toHaveAttribute(
      "href",
      `/deals?deal=${first}`,
    );
    await expect(matches.getByRole("link", { name: "Example Cedar Lease · Closed · Dell" })).toHaveAttribute(
      "href",
      `/deals?deal=${second}`,
    );
    await expect(matches.getByRole("link", { name: "Example Cedar Lease · Pending · Joe · Option 2" })).toHaveAttribute(
      "href",
      `/deals?deal=${third}`,
    );
    await expect(page.getByRole("link", { name: "Example follow-up · Version 2" })).toHaveAttribute(
      "href",
      `/knowledge?item=${second}&version=2`,
    );
  });
}

test("A match chip shows the city and deal count and opens the exact record", async (t) => {
  const href = `/clients?record=${id}`;
  const turn = {
    ...answeredTurn,
    idempotency_key: id,
    answer: {
      kind: "clarification",
      text: "Which example client did you mean?",
      sources: [{ ref: { kind: "client", id }, label: "Example Client", href, city: "Example City", deal_count: 2 }],
      proposal: null,
    },
  };
  const { page, origin } = await docChatFixture(t, (request) =>
    new URL(request.url).pathname === "/api/engine/doc/conversations"
      ? Response.json({ conversations: [conversation], next_before: null })
      : Response.json({ conversation, turns: [turn] }),
  );
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByRole("link", { name: "Example Client · Example City · 2 deals" })).toHaveAttribute(
    "href",
    href,
  );
});

test("One sidebar read refreshes working chats from different pages", async (t) => {
  const first = { ...conversation, state: "working" };
  const second = {
    id: "00000000-0000-4000-8000-000000000055",
    title: "An older working chat",
    created_at: "2025-12-29T12:00:00Z",
    state: "working",
  };
  const reads: string[] = [];
  const { page, origin } = await docChatFixture(
    t,
    (request) => {
      const url = new URL(request.url);
      if (!url.pathname.startsWith("/api/engine/doc/conversations")) return new Response(null, { status: 404 });
      reads.push(url.pathname + url.search);
      if (url.pathname !== "/api/engine/doc/conversations") return new Response(null, { status: 404 });
      if (url.searchParams.has("before")) return Response.json({ conversations: [second], next_before: null });
      const ids = url.searchParams.get("ids")?.split(",");
      if (ids) {
        if (ids.length === 1 && ids[0] === first.id)
          return Response.json({ conversations: [first], next_before: null });
        assert.deepEqual(ids, [first.id, second.id]);
        return Response.json({
          conversations: [
            { ...first, state: "waiting_ok" },
            { ...second, state: null },
          ],
          next_before: null,
        });
      }
      return Response.json({ conversations: [first], next_before: first.id });
    },
    undefined,
    { viewport: { width: 1440, height: 900 } },
  );
  await pausedClock(page, new Date("2026-11-25T18:00:00Z"));
  const live = await docSocket(page, { autoHello: false });
  await page.goto(`${origin}/doc-chats?mode=live`);
  await expect(page.getByLabel("Question for Doc")).toBeEnabled();
  const initialMarkRead = page.waitForResponse(
    (response) => new URL(response.url()).searchParams.get("ids") === first.id,
  );
  await live.hello();
  await initialMarkRead;
  await page.getByRole("button", { name: "Older chats" }).click();
  const list = page.getByRole("complementary", { name: "Chats" });
  await expect(list.getByText("Doc is working", { exact: true })).toHaveCount(2);
  await live.notice(second.id);
  await expect(list.getByText("Needs your attention")).toHaveCount(1);
  await expect(list.getByText("Doc is working", { exact: true })).toHaveCount(0);
  assert.deepEqual(reads, [
    "/api/engine/doc/conversations",
    `/api/engine/doc/conversations?ids=${first.id}`,
    `/api/engine/doc/conversations?before=${first.id}`,
    `/api/engine/doc/conversations?ids=${encodeURIComponent([first.id, second.id].join(","))}`,
  ]);
});

test("Ask Doc waits to read the next sidebar batch until the tab is visible", async (t) => {
  const chats = Array.from({ length: 31 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    title: `Example working chat ${index + 1}`,
    created_at,
    state: "working",
  }));
  const firstBatch = Promise.withResolvers<void>();
  t.after(() => firstBatch.resolve());
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const url = new URL(request.url);
      if (url.pathname !== "/api/engine/doc/conversations") return new Response(null, { status: 404 });
      const ids = url.searchParams.get("ids")?.split(",");
      if (!ids) return Response.json({ conversations: chats, next_before: null });
      if (ids.length === 30) await firstBatch.promise;
      const conversations = chats
        .filter((chat) => ids.includes(chat.id))
        .map((chat) => ({ ...chat, state: "waiting_ok" }));
      return Response.json({ conversations, next_before: null });
    },
    undefined,
    { viewport: { width: 1440, height: 900 } },
  );
  const setHidden = (hidden: boolean) => {
    Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
    document.dispatchEvent(new Event("visibilitychange"));
  };

  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page, { autoHello: false });
  await page.goto(`${origin}/doc-chats?mode=live`);
  const list = page.getByRole("complementary", { name: "Chats" });
  const working = list.getByText("Doc is working", { exact: true });
  const attention = list.getByText("Needs your attention");
  await expect(working).toHaveCount(31);
  const reads = await page.evaluateHandle(() => {
    const original = window.fetch;
    const hiddenDuringReads: boolean[] = [];
    window.fetch = (input, init) => {
      if (String(input).startsWith("/api/engine/doc/conversations?ids=")) hiddenDuringReads.push(document.hidden);
      return original(input, init);
    };
    return hiddenDuringReads;
  });
  const started = page.waitForRequest((request) => new URL(request.url()).searchParams.has("ids"));
  await live.hello();
  await started;

  await page.evaluate(setHidden, true);
  firstBatch.resolve();
  await expect(attention).toHaveCount(30);
  assert.deepEqual(await reads.jsonValue(), [false]);
  await page.evaluate(setHidden, false);
  await expect(attention).toHaveCount(31);
  assert.deepEqual(await reads.jsonValue(), [false, false]);
  await reads.dispose();
});

for (const [width, height, hasTouch] of [
  [1280, 640, false],
  [390, 844, true],
] as const) {
  test(`Ask Doc saves the model choice and credits the answer at ${width}px`, async (t) => {
    const first = { provider: "codex", model: "example-codex", effort: "high" };
    const second = hasTouch ? null : { provider: "claude", model: null, effort: null };
    let choice: { first: object; second: object | null } = {
      first: { provider: "claude", model: null, effort: null },
      second: null,
    };
    const source = {
      ref: { kind: "deal", id: "00000000-0000-4000-8000-000000000004" },
      label: "Example deal",
      href: "/deals/00000000-0000-4000-8000-000000000004",
    };
    const saved: unknown[] = [];
    const { page, origin } = await docChatFixture(
      t,
      async (request) => {
        switch (new URL(request.url).pathname) {
          case "/api/engine/doc/link":
            return Response.json({
              status: hasTouch && saved.length === 0 ? "signed_out" : "ready",
              backend: "codex",
              choice,
              providers: [
                {
                  provider: "codex",
                  readiness: "ready",
                  models: [{ id: "example-codex", label: "Example Codex", efforts: ["high"] }],
                },
                ...(!hasTouch ? [{ provider: "claude", readiness: "ready", models: [] }] : []),
              ],
            });
          case "/api/engine/doc/link/choice": {
            const { idempotency_key, ...change } = await request.json();
            assert.match(idempotency_key, /^[0-9a-f-]{36}$/);
            assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
            saved.push(change);
            choice = change;
            return Response.json({ choice });
          }
          case "/api/engine/doc/conversations":
            return Response.json({ conversations: [], next_before: null });
          case "/api/engine/doc/turns": {
            const ask = await request.json();
            assert.deepEqual(choice, { first, second });
            return Response.json({
              conversation_id: id,
              turn: {
                ...answeredTurn,
                question: ask.question,
                idempotency_key: ask.idempotency_key,
                answered_by: "codex",
                answer: { ...answeredTurn.answer, sources: [source] },
              },
            });
          }
          default:
            return new Response(null, { status: 404 });
        }
      },
      undefined,
      { viewport: { width, height }, hasTouch },
    );
    const url = `${origin}/doc-chats?mode=live`;
    await page.goto(url);
    const questionBox = page.getByRole("textbox", { name: "Question for Doc" });
    await questionBox.fill(question);
    const picker = page.getByRole("button", { name: "Choose Doc model" });
    if (hasTouch) {
      await expect(page.getByText("Choose Codex before asking Doc.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
      await picker.tap({ timeout: 5000 });
    } else {
      await picker.click({ timeout: 5000 });
    }
    const dialog = page.getByRole("dialog", { name: "Choose Doc model" });
    await expect(dialog).toBeInViewport();
    await dialog.getByLabel("First provider").selectOption("codex");
    await dialog.getByLabel("First model").selectOption("example-codex");
    await dialog.getByLabel("First effort").selectOption("high");
    if (second) await dialog.getByLabel("Second provider").selectOption("claude");
    const save = dialog.getByRole("button", { name: "Save model choices" });
    if (hasTouch) await save.tap();
    else await save.click();
    await expect(dialog).toHaveCount(0);
    assert.deepEqual(saved, [{ first, second }]);
    await expect(picker).toHaveText("Example Codex");
    await expect(picker).toBeFocused();
    await page.reload();
    await expect(picker).toHaveText("Example Codex");
    await questionBox.fill(question);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("Answered by Codex")).toBeVisible();
    await expect(page.getByRole("link", { name: source.label, exact: true })).toHaveAttribute("href", source.href);
  });
}

const opinionId = "00000000-0000-4000-8000-000000000071";
const firstModel = { provider: "claude", model: "example-first", effort: "medium" };
const secondModel = { provider: "codex", model: "example-second", effort: "high" };
const otherModel = { provider: "claude", model: "other-claude", effort: null };
const firstEvidence = {
  ref: { kind: "deal", id: "00000000-0000-4000-8000-000000000072" },
  label: "First example deal",
  href: "/deals/00000000-0000-4000-8000-000000000072",
};
const secondEvidence = {
  ref: { kind: "deal", id: "00000000-0000-4000-8000-000000000073" },
  label: "Second example deal",
  href: "/deals/00000000-0000-4000-8000-000000000073",
};

async function secondOpinionFixture(
  t: TestContext,
  {
    width = 390,
    height = 844,
    theme = "light",
    fails = false,
    scenario,
  }: {
    width?: number;
    height?: number;
    theme?: string;
    fails?: boolean;
    scenario?: "fork" | "reload" | "refusal";
  },
) {
  let alternativeReady = fails || scenario === "fork" || scenario === "reload";
  let key: string | undefined;
  let showSavedOpinion = scenario !== "reload";
  let outcome: "queued" | "failed" | "answered" = "queued";
  const requests: { idempotency_key: string; model: object }[] = [];
  const first = {
    ...answeredTurn,
    idempotency_key: id,
    answered_by: "claude",
    answered_model: firstModel,
    answer: { ...answeredTurn.answer, sources: [firstEvidence] },
  };
  const revised = {
    ...first,
    id: editedTurnId,
    idempotency_key: editedTurnId,
    position: 2,
    question: "Revised example question",
  };
  const fork = { ...conversation, id: editedChatId, title: revised.question };
  const opinionPath = `/api/engine/doc/turns/${first.id}/second-opinion`;
  function opinion() {
    return {
      ...answeredTurn,
      id: opinionId,
      position: 2,
      idempotency_key: key,
      second_opinion_of: first.id,
      state: outcome,
      failure_reason: outcome === "failed" ? "The second model could not finish." : null,
      answered_model: outcome === "answered" ? secondModel : null,
      answered_by: outcome === "answered" ? "codex" : null,
      answer:
        outcome === "answered"
          ? {
              ...answeredTurn.answer,
              text: "The second model found a different example deal.",
              sources: [secondEvidence],
              proposal: {
                kind: "preference",
                key: "draft_length",
                label: "Draft length",
                value: "brief",
                value_label: "Brief",
                scope: "personal",
              },
            }
          : null,
    };
  }
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({
            conversation,
            turns: key && showSavedOpinion ? [first, opinion()] : [first],
          });
        case `/api/engine/doc/conversations/${editedChatId}`:
          return Response.json({
            conversation: fork,
            turns: [first, revised],
            forked_from: { conversation_id: id, turn_id: opinionId, revised_turn_id: revised.id },
          });
        case "/api/engine/doc/link":
          return Response.json({
            status: fails ? "signed_out" : "ready",
            choice: { first: fails ? { provider: "gemini", model: null, effort: null } : firstModel, second: null },
            providers: [
              {
                provider: "claude",
                readiness: "ready",
                models: [
                  { id: firstModel.model, label: "First example model", efforts: ["medium"] },
                  ...(alternativeReady ? [{ id: otherModel.model, label: "Other Claude model", efforts: [] }] : []),
                ],
              },
              {
                provider: "codex",
                readiness: alternativeReady ? "ready" : "signed_out",
                models: [{ id: secondModel.model, label: "Second example model", efforts: ["high"] }],
              },
              { provider: "grok", readiness: "ready", models: [] },
              { provider: "gemini", readiness: fails ? "signed_out" : "plan_limited", models: [] },
            ],
          });
        case opinionPath: {
          assert.equal(request.method, "POST");
          assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
          const body = await request.json();
          requests.push(body);
          if (scenario === "reload" && outcome === "failed" && body.idempotency_key !== key) {
            key = body.idempotency_key;
            outcome = "queued";
          }
          key ??= body.idempotency_key;
          if (scenario === "refusal" || (scenario === "reload" && body.model.model === otherModel.model))
            return Response.json(
              {
                error: "invalid_field_value",
                fields: scenario === "refusal" && requests.length === 1 ? ["proposal"] : ["model"],
                hint: "Check the named fields against the tool's documented input.",
              },
              { status: 422 },
            );
          if (!scenario && !fails && requests.length === 1)
            return Response.json({ error: "unavailable" }, { status: 503 });
          showSavedOpinion ||= requests.length > 1;
          return Response.json({ conversation_id: id, turn: opinion() }, { status: 202 });
        }
        default:
          return new Response(null, { status: 404 });
      }
    },
    undefined,
    { viewport: { width, height } },
  );
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
  }, theme);
  if (scenario === "reload") {
    await page.route(`**${opinionPath}`, async (route) => {
      if (requests.length > 0) return route.continue();
      await route.fetch();
      await route.abort();
    });
  }
  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${scenario === "fork" ? fork.id : id}`);
  return {
    page,
    live,
    requests,
    first,
    revised,
    ready: () => {
      alternativeReady = true;
    },
    finish: () => {
      outcome = fails || scenario === "reload" ? "failed" : "answered";
    },
  };
}

async function chooseSecondOpinion(action: Locator, choice: typeof secondModel | typeof otherModel = secondModel) {
  await action.click();
  const picker = action.page().getByRole("dialog", { name: "Get a second opinion" });
  await picker.getByLabel("Provider", { exact: true }).selectOption(choice.provider);
  await picker.getByLabel("Model", { exact: true }).selectOption(choice.model);
  if (choice.effort) await picker.getByLabel("Effort", { exact: true }).selectOption(choice.effort);
  await picker.getByRole("button", { name: "Ask for a second opinion" }).click();
  return picker;
}

test("Doc second opinion stays within the active fork", async (t) => {
  const { page, first, revised, requests } = await secondOpinionFixture(t, { scenario: "fork" });
  const turn = (question: string) => page.locator(".doc-chat__turns > li").filter({ hasText: question });
  const action = { name: "Get a second opinion", exact: true };
  await expect(turn(revised.question).getByRole("button", action)).toBeEnabled();
  await expect(turn(first.question)).toBeVisible();
  await expect(turn(first.question).getByRole("button", action)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open previous version" })).toHaveAttribute("href", /chat=.*0001$/);
  assert.deepEqual(requests, []);
});

test("Doc second opinion reuses the exact key after a lost response and reload", async (t) => {
  const { page, requests, finish } = await secondOpinionFixture(t, { scenario: "reload" });
  const action = page.getByRole("button", { name: "Get a second opinion", exact: true });
  const picker = await chooseSecondOpinion(action);
  await expect(picker.getByRole("alert")).toContainText("Try again");
  assert.equal(requests.length, 1);

  await page.reload();
  await chooseSecondOpinion(action);
  await expect(picker).toHaveCount(0);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], requests[0]);

  finish();
  await page.reload();
  await expect(page.getByText("The second model could not finish.")).toBeVisible();
  await chooseSecondOpinion(action);
  await expect(picker).toHaveCount(0);
  assert.equal(requests.length, 3);
  assert.notEqual(requests[2]?.idempotency_key, requests[0]?.idempotency_key);
});

test("Doc second opinion reuses the exact key after another model is refused across reloads", async (t) => {
  const { page, requests } = await secondOpinionFixture(t, { scenario: "reload" });
  const action = page.getByRole("button", { name: "Get a second opinion", exact: true });
  const picker = await chooseSecondOpinion(action);
  await expect(picker.getByRole("alert")).toContainText("Try again");
  const [original] = requests;
  assert.ok(original);
  assert.deepEqual(original.model, secondModel);

  await page.reload();
  await chooseSecondOpinion(action, otherModel);
  await expect(picker.getByRole("alert")).toHaveText(
    "That model is no longer available for a second opinion. Choose another model.",
  );
  assert.deepEqual(requests[1]?.model, otherModel);

  await page.reload();
  await chooseSecondOpinion(action);
  await expect(picker).toHaveCount(0);
  assert.equal(requests.length, 3);
  assert.equal(requests[2]?.idempotency_key, original.idempotency_key);
});

test("Doc second opinion explains disabled choices and distinguishes 422 refusals", async (t) => {
  const { page, ready } = await secondOpinionFixture(t, { scenario: "refusal" });
  const action = page.getByRole("button", { name: "Get a second opinion", exact: true });
  await expect(action).toBeDisabled();
  await expect(page.getByText("No other model is ready for a second opinion.", { exact: true })).toBeVisible();
  await expect(action).toHaveAccessibleDescription(/No other model is ready for a second opinion\./);

  ready();
  await page.reload();
  const picker = await chooseSecondOpinion(action);
  await expect(picker.getByRole("alert")).toHaveText("Second opinions can’t propose changes or take actions.");
  await picker.getByRole("button", { name: "Ask for a second opinion" }).click();
  await expect(picker.getByRole("alert")).toHaveText(
    "That model is no longer available for a second opinion. Choose another model.",
  );
});

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"]) {
    for (const fails of [false, true]) {
      test(`Doc second opinion ${fails ? "failure" : "replay and sources"} at ${width}px in ${theme}`, async (t) => {
        const { page, live, requests, first, ready, finish } = await secondOpinionFixture(t, {
          width,
          height,
          theme,
          fails,
        });
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        const action = page.getByRole("button", { name: "Get a second opinion", exact: true });
        if (!fails) {
          await expect(page.getByRole("button", { name: "Choose Doc model" })).toHaveText("First example model");
          await expect(action).toBeDisabled();
          assert.deepEqual(requests, []);
          ready();
          await page.reload();
        }
        await expect(action).toBeEnabled();
        await action.click();
        const picker = page.getByRole("dialog", { name: "Get a second opinion" });
        const provider = picker.getByLabel("Provider", { exact: true });
        const send = picker.getByRole("button", { name: "Ask for a second opinion" });
        await expect(picker).toBeInViewport();
        if (width === 390) assert.ok(((await send.boundingBox())?.height ?? 0) >= 44);
        await expect(send).toBeDisabled();
        await expect(provider.locator("option")).toHaveText(["Choose a provider", "Claude Code", "Codex"]);
        await provider.selectOption("claude");
        const model = picker.getByLabel("Model", { exact: true });
        await expect(model.locator("option")).toHaveText(["Choose a model", "Other Claude model"]);
        await expect(send).toBeDisabled();
        await provider.selectOption("codex");
        await model.selectOption(secondModel.model);
        await picker.getByLabel("Effort", { exact: true }).selectOption(secondModel.effort);
        await send.click();
        if (!fails) {
          await expect(picker.getByRole("alert")).toContainText("Try again");
          await send.click();
        }
        await expect(picker).toHaveCount(0);
        const result = page.getByRole("link", { name: "Second opinion", exact: true });
        await expect(result).toHaveAttribute("href", `#doc-question-${first.id}`);
        assert.equal(requests.length, fails ? 1 : 2);
        const submitted = requests[0];
        assert.ok(submitted);
        assert.match(submitted.idempotency_key, /^[0-9a-f-]{36}$/);
        assert.deepEqual(submitted.model, secondModel);
        if (!fails) assert.deepEqual(requests[1], submitted);
        finish();
        await live.notice();
        const turns = page
          .getByRole("region", { name: "Conversation" })
          .getByRole("listitem")
          .filter({
            has: page.getByRole("link", { name: "Second opinion", exact: true }),
          });
        const firstAnswer = page.getByText(first.answer.text, { exact: true });
        const firstCredit = page.getByText("Answered by Claude Code · example-first", { exact: true });
        const firstLink = page.getByRole("link", { name: firstEvidence.label, exact: true });
        for (const reload of [false, true]) {
          if (reload) await page.reload();
          await expect(firstAnswer).toBeVisible();
          await expect(firstCredit).toBeVisible();
          await expect(firstLink).toHaveAttribute("href", firstEvidence.href);
          await expect(turns.getByRole("link", { name: firstEvidence.label, exact: true })).toHaveCount(0);
          if (fails) {
            await expect(turns.getByText("The second model could not finish.")).toBeVisible();
            await expect(turns.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
          } else {
            await expect(turns.getByText("The second model found a different example deal.")).toBeVisible();
            await expect(turns.getByText("Answered by Codex · example-second", { exact: true })).toBeVisible();
            await expect(turns.getByRole("link", { name: secondEvidence.label, exact: true })).toHaveAttribute(
              "href",
              secondEvidence.href,
            );
            await expect(turns.getByRole("button", { name: /save|allow|approve/i })).toHaveCount(0);
          }
          await expect(page.locator(".doc-chat__question").filter({ hasText: question })).toHaveCount(1);
        }
      });
    }
  }
}

test("Ask Doc shows the exact preference and scope before confirmation", async (t) => {
  const proposal = {
    kind: "preference",
    key: "draft_length",
    label: "Draft length",
    scope: "personal",
    value: "short",
    value_label: "Short",
  };
  const turn = {
    ...answeredTurn,
    idempotency_key: "00000000-0000-4000-8000-000000000003",
    answer: { kind: "answer", text: "Confirm to change your Doc preference.", sources: [], proposal },
  };
  const writes: { idempotency_key: string; edits: unknown }[] = [];
  const result = { kind: "preference" };
  const { page, origin } = await docChatFixture(t, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case `/api/engine/doc/conversations/${id}`:
        return Response.json({ conversation, turns: [{ ...turn, confirmation: writes.length > 1 ? result : null }] });
      case confirmationPath:
        writes.push(await request.json());
        return writes.length === 1 ? Response.json({}, { status: 503 }) : Response.json({ result });
      default:
        return Response.json({}, { status: 404 });
    }
  });

  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText("Draft length · Short · Personal")).toBeVisible();
  assert.equal(writes.length, 0);
  await page.getByRole("button", { name: "Save preference" }).click();
  await page.getByRole("button", { name: "Retry save" }).click();
  await expect(page.getByText("Saved preference · Draft length · Short · Personal")).toBeVisible();
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], writes[1]);
  assert.deepEqual(writes[0]?.edits, {});
  await page.reload();
  await expect(page.getByText("Saved preference · Draft length · Short · Personal")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save preference" })).toHaveCount(0);
});

test("Settings saves the shared format and resets it to the named default", async (t) => {
  const options = [
    { value: "side_by_side_table", label: "Side-by-side table" },
    { value: "one_section_per_deal", label: "One section per deal" },
  ];
  type Write = { key: string; value: string | null; idempotency_key: string };
  const writes: Write[] = [];
  let saved: string | null = null;
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      if (new URL(request.url).pathname !== "/api/engine/doc/preferences") return Response.json({}, { status: 404 });
      if (request.method === "POST") {
        assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
        const body: Write = await request.json();
        writes.push(body);
        saved = body.value;
        if (writes.length === 1) return Response.json({}, { status: 503 });
        return Response.json({ ok: true });
      }
      return Response.json({
        preferences: [
          {
            key: "deal_comparison_format",
            label: "Deal comparison format",
            scope: "team",
            value: saved ?? "side_by_side_table",
            default_value: "side_by_side_table",
            options,
            saved: saved !== null,
          },
          {
            key: "draft_length",
            label: "Draft length",
            scope: "personal",
            value: "standard",
            default_value: "standard",
            saved: false,
            options: [
              { value: "standard", label: "Standard" },
              { value: "short", label: "Short" },
              { value: "detailed", label: "Detailed" },
            ],
          },
        ],
      });
    },
    undefined,
    { settings: true },
  );

  await page.goto(`${origin}/settings?mode=live`);
  const section = page.getByRole("region", { name: "Doc preferences" });
  const format = section.getByRole("combobox", { name: "Deal comparison format" });
  const length = section.getByRole("combobox", { name: "Draft length" });
  const save = section.getByRole("button", { name: "Save deal comparison format" });
  await expect(format).toHaveValue("side_by_side_table");
  await expect(length).toHaveValue("standard");
  await expect(length.locator("option")).toHaveText(["Standard", "Short", "Detailed"]);
  await format.selectOption("one_section_per_deal");
  assert.equal(writes.length, 0);
  await save.click();
  await expect(section.getByRole("status")).toHaveText("Couldn’t save the preference. Try again.");
  await save.click();
  await expect(section.getByRole("status")).toHaveText("Preference saved.");
  assert.deepEqual(writes[0], writes[1]);
  await page.reload();
  await expect(format).toHaveValue("one_section_per_deal");
  await section.getByRole("button", { name: "Reset deal comparison format" }).click();
  await expect(format).toHaveValue("side_by_side_table");
  await expect(section.getByRole("status")).toHaveText("Default restored.");
  await expect(length).toHaveValue("standard");
  assert.deepEqual(
    writes.map(({ key, value }) => [key, value]),
    [
      ["deal_comparison_format", "one_section_per_deal"],
      ["deal_comparison_format", "one_section_per_deal"],
      ["deal_comparison_format", null],
    ],
  );
});

const approval = {
  id: "00000000-0000-4000-8000-000000000013",
  capability: "file_write",
  target: "/fixture/marker.txt",
  limits: "Later writes may replace the contents of this exact file.",
  file_write: { byte_count: 12, sha256: "a".repeat(64), text: "DOC-TRACE-OK" },
};

test("Ask Doc shows a live action scope and keeps an approval decision over stale reads", async (t) => {
  const writes: unknown[] = [];
  let approvalRequested = false;
  let holdReads = false;
  let heldReads = 0;
  const staleRead = Promise.withResolvers<void>();
  const freshRead = Promise.withResolvers<void>();
  t.after(() => {
    staleRead.resolve();
    freshRead.resolve();
  });
  const { page, origin } = await docChatFixture(t, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath: {
        const pendingApproval = approvalRequested && writes.length < 2 ? approval : null;
        if (holdReads) {
          heldReads++;
          await (heldReads === 1 ? staleRead.promise : freshRead.promise);
        }
        return Response.json({
          conversation,
          turns: [
            {
              ...answeredTurn,
              idempotency_key: "00000000-0000-4000-8000-000000000003",
              state: "working",
              answer: null,
              approval: pendingApproval,
            },
          ],
        });
      }
      case `/api/engine/doc/approvals/${approval.id}/decision`:
        assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
        writes.push(await request.json());
        return writes.length === 1
          ? Response.json({}, { status: 503 })
          : Response.json({ result: { id: approval.id, decision: "approve" } });
      default:
        return Response.json({}, { status: 404 });
    }
  });

  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText(/^Doc is working · /)).toBeVisible();
  const card = page.getByRole("region", { name: "Approve Doc action" });
  await expect(card).toHaveCount(0);
  approvalRequested = true;
  await live.notice();
  await expect(card.getByText("File write")).toBeVisible();
  await expect(card.getByText(approval.target)).toBeVisible();
  await expect(card.getByText(approval.limits)).toBeVisible();
  await expect(card.getByText("Write 12 bytes now.")).toBeVisible();
  await expect(card.getByText("DOC-TRACE-OK", { exact: true })).toBeVisible();
  assert.equal(writes.length, 0);
  await card.getByRole("button", { name: "Approve" }).click();
  const retry = card.getByRole("button", { name: "Retry approval" });
  await expect(retry).toBeEnabled();
  holdReads = true;
  await live.notice();
  await expect.poll(() => heldReads).toBe(1);
  await retry.click();
  await expect(card).toHaveCount(0);
  staleRead.resolve();
  await expect.poll(() => heldReads).toBe(2);
  await expect(card).toHaveCount(0);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], writes[1]);
  assert.match(JSON.stringify(writes[0]), /"decision":"approve"/);
});

test("Settings revokes the exact Doc grant", async (t) => {
  let revoked = false;
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/grants":
          return Response.json({ grants: revoked ? [] : [approval] });
        case `/api/engine/doc/grants/${approval.id}/revoke`:
          assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
          assert.equal(request.method, "POST");
          assert.match(JSON.stringify(await request.json()), /"idempotency_key":/);
          revoked = true;
          return Response.json({ result: { id: approval.id } });
        default:
          return Response.json({}, { status: 404 });
      }
    },
    undefined,
    { settings: true },
  );

  await page.goto(`${origin}/settings?mode=live`);
  const grants = page.getByRole("region", { name: "Doc approvals" });
  await expect(grants.getByText(approval.target)).toBeVisible();
  await expect(grants.getByText(approval.limits)).toBeVisible();
  await grants.getByRole("button", { name: "Revoke" }).click();
  await expect(grants.getByText("No active approvals.")).toBeVisible();
  assert.ok(revoked);
});

const editTurnId = "00000000-0000-4000-8000-000000000031";
const editedChatId = "00000000-0000-4000-8000-000000000032";
const editedTurnId = "00000000-0000-4000-8000-000000000033";
const laterTurnId = "00000000-0000-4000-8000-000000000034";
const workingTurnId = "00000000-0000-4000-8000-000000000035";
const waitingTurnId = "00000000-0000-4000-8000-000000000036";
const originalQuestion = "Which suite should we tour?";
const revisedQuestion = "Which suite has room for a second operator?";
const laterQuestion = "What did we decide after the tour?";
const exampleDeal = { kind: "deal", id };
const exampleRecord = { ref: exampleDeal, label: "Example deal", href: `/deals/${id}` };
const originalNote = "Check whether the suite can fit two operators.";
const noteReceipt = { kind: "note", id: laterTurnId, href: exampleRecord.href };
const editPath = `/api/engine/doc/conversations/${id}/turns/${editTurnId}/edit`;
const firstToken = "a".repeat(64);
const freshToken = "b".repeat(64);
const workingQuestion = { id: workingTurnId, question: "Check the floor plan", state: "working" };
const waitingQuestion = { id: waitingTurnId, question: "Read the tour notes", state: "waiting" };

async function docEditFixture(
  t: TestContext,
  { width = 390, theme = "light", pending = false, finishes = false, retry = false } = {},
) {
  const earlier = { ...answeredTurn, idempotency_key: answeredTurn.id };
  const selected = {
    ...earlier,
    id: editTurnId,
    idempotency_key: editTurnId,
    position: 2,
    context: exampleDeal,
    question: originalQuestion,
    answer: { ...earlier.answer, text: "Tour the east suite first." },
  };
  const later = {
    ...selected,
    id: laterTurnId,
    idempotency_key: laterTurnId,
    position: 3,
    question: laterQuestion,
    answer: {
      ...earlier.answer,
      text: "The east suite stayed on the list.",
      proposal: { kind: "note", target: exampleRecord, text: originalNote },
    },
    confirmation: noteReceipt,
  };
  const editedChat = { ...conversation, id: editedChatId, title: revisedQuestion };
  let branch: typeof selected | undefined;
  let revisedFailed = false;
  const writes: { path: string; body: unknown }[] = [];
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const path = new URL(request.url).pathname;
      if (request.method === "POST") {
        const body = await request.json();
        writes.push({ path, body });
        if (path !== editPath) return Response.json({}, { status: 404 });
        assert.equal(new URL(request.url).searchParams.get("knowledge_draft"), "1");
        if (pending) {
          const review = (error: string, review_token: string, pending_turns: (typeof workingQuestion)[]) =>
            Response.json({ error, review_token, pending_turns }, { status: 409 });
          if (body.review_token === undefined)
            return review("turn_in_progress", firstToken, [workingQuestion, waitingQuestion]);
          if (body.review_token !== freshToken)
            return review(
              "version_conflict",
              freshToken,
              finishes ? [] : [workingQuestion, { ...waitingQuestion, question: "Read the updated tour notes" }],
            );
        }
        revisedFailed = retry && !branch;
        branch = {
          ...selected,
          id: editedTurnId,
          idempotency_key: body.idempotency_key,
          question: body.question,
          answer: { ...selected.answer, text: "The west suite has room for two." },
        };
        return revisedFailed
          ? Response.json(
              { conversation_id: editedChatId, turn: { ...branch, state: "queued", answer: null } },
              { status: 202 },
            )
          : Response.json({ conversation_id: editedChatId, turn: branch });
      }
      if (path === "/api/engine/doc/conversations") {
        return Response.json({
          conversations: branch ? [editedChat, conversation] : [conversation],
          next_before: null,
        });
      }
      if (path === `/api/engine/doc/conversations/${id}`) {
        const pendingTurns =
          pending && !(branch && finishes)
            ? [
                {
                  ...earlier,
                  ...workingQuestion,
                  state: branch ? "cancelled" : "working",
                  position: 4,
                  answer: null,
                },
                ...(!branch ? [{ ...earlier, ...waitingQuestion, position: 5, answer: null }] : []),
              ]
            : [];
        return Response.json({
          conversation,
          forked_from: null,
          turns: [earlier, selected, later, ...pendingTurns],
        });
      }
      if (path === `/api/engine/doc/conversations/${editedChatId}` && branch) {
        return Response.json({
          conversation: editedChat,
          forked_from: { conversation_id: id, turn_id: editTurnId, revised_turn_id: branch.id },
          turns: [earlier, revisedFailed ? { ...branch, state: "failed", answer: null } : branch],
        });
      }
      return Response.json({}, { status: 404 });
    },
    undefined,
    { viewport: { width, height: 844 } },
  );
  page.setDefaultTimeout(7000);
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
  }, theme);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  return { page, writes };
}

test("Doc question recall fills an empty composer with text alone", async (t) => {
  const { page, writes } = await docEditFixture(t);
  const composer = page.getByRole("textbox", { name: "Question for Doc" });
  await expect(composer).toBeEnabled();
  await composer.press("ArrowUp");
  await expect(composer).toHaveValue(laterQuestion, { timeout: 2500 });
  await expect(page.getByRole("button", { name: "Remove Example deal" })).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Conversation" }).getByText(laterQuestion, { exact: true }),
  ).toHaveCount(1);
  expect(writes).toHaveLength(0);
  await composer.fill("My unsent question");
  await composer.press("ArrowUp");
  await expect(composer).toHaveValue("My unsent question");
});

test("Doc historical edit opens a new version and keeps the previous version and save receipt", async (t) => {
  const { page, writes } = await docEditFixture(t, { retry: true });
  const receipt = page.getByRole("link", { name: "Example deal", exact: true });
  await expect(receipt).toHaveAttribute("href", noteReceipt.href);
  await page
    .locator("li")
    .filter({ has: page.getByText(originalQuestion, { exact: true }) })
    .getByRole("button", { name: "Edit from here" })
    .click({ timeout: 2500 });
  const edit = page.getByRole("dialog", { name: "Edit from here" });
  const revised = edit.getByRole("textbox", { name: "Revised question" });
  await expect(revised).toHaveValue(originalQuestion);
  await revised.fill(revisedQuestion);
  await edit.getByRole("button", { name: "Send revised question" }).click();
  await expect(page).toHaveURL(new RegExp(`chat=${editedChatId}$`));
  await expect(page.getByText(answeredTurn.answer.text, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText("The west suite has room for two.")).toBeVisible();
  await expect(page.getByText(laterQuestion, { exact: true })).toHaveCount(0);
  const earlierVersion = page.getByRole("link", { name: "Open previous version" });
  await earlierVersion.click();
  await expect(page).toHaveURL(new RegExp(`chat=${id}$`));
  await expect(page.getByText(laterQuestion, { exact: true })).toBeVisible();
  await expect(receipt).toHaveAttribute("href", noteReceipt.href);
  await expect(page.getByText("Saved note on", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Recent chats" }).click();
  await page
    .getByRole("complementary", { name: "Chats" })
    .getByRole("link", { name: new RegExp(revisedQuestion.replace("?", "")) })
    .click();
  await expect(page).toHaveURL(new RegExp(`chat=${editedChatId}$`));
  await expect(page.getByText("The west suite has room for two.")).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[0]).toEqual({
    path: editPath,
    body: { question: revisedQuestion, context: exampleDeal, idempotency_key: expect.any(String) },
  });
  assert.deepEqual(writes[1], writes[0]);
});

for (const width of [390, 1280, 1440]) {
  for (const theme of ["light", "dark"]) {
    test(`Doc pending edit reviews working and waiting questions at ${width}px in ${theme}`, async (t) => {
      const finishes = width === 1440 && theme === "dark";
      const { page, writes } = await docEditFixture(t, { width, theme, pending: true, finishes });
      const editButton = page
        .locator("li")
        .filter({ has: page.getByText(originalQuestion, { exact: true }) })
        .getByRole("button", { name: "Edit from here" });
      await expect(page.getByText(waitingQuestion.question, { exact: true })).toBeAttached({ timeout: 2500 });
      await editButton.click({ timeout: 2500 });
      const edit = page.getByRole("dialog", { name: "Edit from here" });
      const revised = edit.getByRole("textbox", { name: "Revised question" });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(revised).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(page.locator("dialog.doc-chat__edit")).toHaveCount(0);
      await expect(editButton).toBeFocused();
      expect(writes).toHaveLength(0);
      await editButton.press("Enter");
      await revised.fill(revisedQuestion);
      await edit.getByRole("button", { name: "Send revised question" }).click();

      const review = edit.getByRole("heading", { name: "Review pending questions" });
      await expect(review).toBeFocused();
      await expect(edit.getByText(workingQuestion.question, { exact: false })).toBeVisible();
      await expect(edit.getByText(waitingQuestion.question, { exact: false })).toBeVisible();
      const retire = edit.getByRole("button", { name: "Stop pending questions and send" });
      const close = edit.getByRole("button", { name: "Cancel" });
      const bounds = await edit.boundingBox();
      const closeBounds = await close.boundingBox();
      const retireBounds = await retire.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width);
      assert.ok(closeBounds && retireBounds);
      assert.ok(closeBounds.y + closeBounds.height <= retireBounds.y);
      assert.ok(retireBounds.x >= bounds.x && retireBounds.x + retireBounds.width <= bounds.x + bounds.width);
      if (width === 390) assert.ok(closeBounds.height >= 44 && retireBounds.height >= 44);
      const firstWrite = writes[0];
      assert.deepEqual(writes, [firstWrite]);
      assert.equal(firstWrite?.path, editPath);
      expect(firstWrite?.body).toEqual({
        context: exampleDeal,
        idempotency_key: expect.any(String),
        question: revisedQuestion,
      });
      await page.keyboard.press("Enter");
      assert.equal(writes.length, 1);
      await retire.click();
      await expect(edit.getByText("Pending work changed. Review it again.")).toBeVisible();
      await expect(review).toBeFocused();
      if (finishes) {
        await expect(edit.getByText("No questions are pending.")).toBeVisible();
      } else {
        await expect(edit.getByText("Read the updated tour notes", { exact: false })).toBeVisible();
      }
      await expect(page).toHaveURL(new RegExp(`chat=${id}$`));
      assert.equal(writes.length, 2);
      await edit
        .getByRole("button", { name: finishes ? "Send revised question" : "Stop pending questions and send" })
        .click();
      await expect(page).toHaveURL(new RegExp(`chat=${editedChatId}$`));
      await expect(page.getByText("The west suite has room for two.")).toBeVisible();
      assert.deepEqual(writes.slice(1), [
        { path: editPath, body: { ...Object(firstWrite?.body), review_token: firstToken } },
        { path: editPath, body: { ...Object(firstWrite?.body), review_token: freshToken } },
      ]);
      if (!finishes) {
        await page.getByRole("link", { name: "Open previous version" }).click();
        await expect(page.getByText("Stopped", { exact: true })).toBeVisible();
        await expect(page.getByText(waitingQuestion.question, { exact: true })).toHaveCount(0);
      }
    });
  }
}

const liveTurn = { ...queuedTurn, idempotency_key: queuedTurn.id };
const liveAnswer = {
  ...liveTurn,
  state: "answered",
  answer: {
    ...answeredTurn.answer,
    sources: [{ ref: { kind: "deal", id }, label: "Example Dental", href: `/deals?deal=${id}` }],
  },
};
const partialText = "[Example](/deals) <strong>Still checking</strong>\n\n| A | B |\n| --- | --- |\n| 1 | 2 |";
type LiveTurn = Omit<typeof liveAnswer, "answer"> & {
  answer: typeof liveAnswer.answer | null;
  progress: { text: string; step: string | null } | null;
};

async function liveDocFixture(t: TestContext, { width = 390, theme = "light", state = "working" } = {}) {
  let current: LiveTurn = { ...liveTurn, state, progress: null };
  let waiting: LiveTurn | undefined;
  const history: LiveTurn[] = [];
  let editRaces = false;
  let stopRaces = false;
  let cancellationRequested = false;

  function settle(state: "answered" | "failed" | "cancelled") {
    current = { ...current, state, answer: state === "answered" ? liveAnswer.answer : null, progress: null };
    if (!waiting) return;
    history.push(current);
    current = { ...waiting, state: "queued" };
    waiting = undefined;
  }

  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/engine/doc/conversations") {
        return Response.json({ conversations: [conversation], next_before: null });
      }
      if (path === detailPath) {
        return Response.json({ conversation, turns: [...history, current, ...(waiting ? [waiting] : [])] });
      }
      if (path === "/api/engine/doc/turns") {
        const body = await request.json();
        assert.equal(body.conversation_id, id);
        if (waiting) return Response.json({ error: "turn_waiting" }, { status: 409 });
        waiting = {
          ...liveTurn,
          ...waitingQuestion,
          idempotency_key: body.idempotency_key,
          position: current.position + 1,
          question: body.question,
          progress: null,
        };
        return Response.json({ conversation_id: id, turn: waiting }, { status: 202 });
      }
      if (path === `/api/engine/doc/turns/${waitingTurnId}/question`) {
        const body = await request.json();
        assert.deepEqual(body, { question: body.question });
        if (editRaces) settle("answered");
        if (!waiting) return Response.json({ error: "turn_started" }, { status: 409 });
        waiting = { ...waiting, question: body.question };
        return Response.json({ turn: waiting });
      }
      if (path === `/api/engine/doc/turns/${waitingTurnId}/cancel` && waiting) {
        assert.deepEqual(await request.json(), {});
        const removed = { ...waiting, state: "cancelled" };
        waiting = undefined;
        return Response.json({ turn: removed });
      }
      if (path === `/api/engine/doc/turns/${liveTurn.id}/cancel`) {
        assert.deepEqual(await request.json(), {});
        cancellationRequested = true;
        if (stopRaces) {
          settle("answered");
          return Response.json({ error: "turn_finished" }, { status: 409 });
        }
        if (current.state === "queued") settle("cancelled");
        return Response.json({ turn: current });
      }
      return Response.json({}, { status: 404 });
    },
    undefined,
    { viewport: { width, height: 844 } },
  );
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
  }, theme);
  await pausedClock(page, new Date(created_at));
  const url = `${origin}/doc-chats?mode=live&chat=${id}`;
  const live = await docSocket(page);
  await page.goto(url);
  return {
    page,
    live,
    url,
    settle,
    setProgress(text: string) {
      current = { ...current, progress: { text, step: "Looking up Example Dental" } };
    },
    raceEdit() {
      editRaces = true;
    },
    raceStop() {
      stopRaces = true;
    },
    get cancellationRequested() {
      return cancellationRequested;
    },
  };
}

for (const width of [390, 1280, 1440]) {
  for (const theme of ["light", "dark"]) {
    test(`Doc live progress stays plain text at ${width}px in ${theme}`, async (t) => {
      const fixture = await liveDocFixture(t, { width, theme });
      const { page } = fixture;
      const turn = page.locator(".doc-chat__turns > li");
      const working = turn.getByText(/^Doc is working · /);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(working).toBeVisible({ timeout: 2500 });
      fixture.setProgress("");
      await fixture.live.notice();
      await expect(turn.getByText(/^Looking up Example Dental · /)).toBeVisible({ timeout: 2500 });

      fixture.setProgress(partialText);
      await fixture.live.notice();
      await expect(turn.getByText(partialText, { exact: true })).toBeVisible({ timeout: 2500 });
      await expect(turn.getByRole("link")).toHaveCount(0);
      await expect(turn.getByRole("list", { name: "Sources" })).toHaveCount(0);
      await expect(turn.getByRole("button", { name: /Confirm/ })).toHaveCount(0);
      await expect(turn.locator("strong, figure, table")).toHaveCount(0);
      await expect(working).toHaveCount(0);

      fixture.settle("answered");
      await fixture.live.notice();
      await expect(turn.getByText(liveAnswer.answer.text)).toBeVisible();
      await expect(turn.getByRole("link", { name: "Example Dental" })).toBeVisible();
      await expect(turn.getByText(partialText, { exact: true })).toHaveCount(0);
    });
  }
}

for (const state of ["queued", "working", "finished first"]) {
  test(`Doc Stop settles a question ${state}`, async (t) => {
    const fixture = await liveDocFixture(t, { state: state === "queued" ? "queued" : "working" });
    const { page } = fixture;
    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toBeVisible({ timeout: 2500 });
    const size = await stop.boundingBox();
    assert.ok(size && size.width === size.height && size.width >= 44);
    if (state === "finished first") fixture.raceStop();
    await stop.click();
    if (state === "working") {
      await expect.poll(() => fixture.cancellationRequested).toBe(true);
      await expect(stop).toBeEnabled();
      fixture.settle("cancelled");
      await fixture.live.notice();
    }
    const result = page.getByText(state === "finished first" ? liveAnswer.answer.text : "Stopped", { exact: true });
    await expect(result).toBeVisible({ timeout: 2500 });
    await expect(stop).toHaveCount(0);
    await page.getByRole("textbox", { name: "Question for Doc" }).fill("Check the lease.");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await page.reload();
    await expect(result).toBeVisible();
  });
}

for (const settlement of ["answered", "failed", "cancelled"] as const) {
  test(`One waiting Doc question can be edited, removed and promoted after ${settlement}`, async (t) => {
    const fixture = await liveDocFixture(t);
    const { page } = fixture;
    const box = page.getByRole("textbox", { name: "Question for Doc" });
    const send = page.getByRole("button", { name: "Send", exact: true });
    const waitingLine = page.getByText("Sends when Doc finishes", { exact: true });
    const edit = page.getByRole("button", { name: "Edit", exact: true });

    await box.fill("Check the east suite.");
    await expect(send).toBeEnabled({ timeout: 2500 });
    await send.click();
    await expect(waitingLine).toBeVisible();
    await box.fill("Check the west suite.");
    await expect(send).toBeDisabled();
    await edit.click();
    const waitingBox = page.getByRole("textbox", { name: "Waiting question" });
    await expect(waitingBox).toBeFocused();
    await waitingBox.fill("Check the north suite.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Check the north suite.", { exact: true })).toBeVisible();
    await expect(edit).toBeFocused();
    await expect(box).toHaveValue("Check the west suite.");
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(page.getByText("Check the north suite.", { exact: true })).toHaveCount(0);
    await expect(send).toBeEnabled();

    await send.click();
    await expect(waitingLine).toBeVisible();
    if (settlement === "answered") {
      await edit.click();
      await page.getByRole("textbox", { name: "Waiting question" }).fill("This edit is too late.");
      fixture.raceEdit();
      await page.getByRole("button", { name: "Save", exact: true }).click();
    } else {
      fixture.settle(settlement);
      await fixture.live.notice();
    }
    await expect(waitingLine).toHaveCount(0, { timeout: 2500 });
    await expect(edit).toHaveCount(0);
    await expect(page.getByText("Check the west suite.", { exact: true })).toBeVisible();
    await expect(page.getByText("This edit is too late.", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeEnabled();
  });
}

test("A Doc notice unlocks Send when a second tab removes the waiting question", async (t) => {
  const { page, url, live } = await liveDocFixture(t);
  const box = page.getByRole("textbox", { name: "Question for Doc" });
  const send = page.getByRole("button", { name: "Send", exact: true });
  const waitingLine = page.getByText("Sends when Doc finishes", { exact: true });
  await expect(box).toBeEnabled();
  const otherTab = await page.context().newPage();
  await otherTab.goto(url);
  const otherBox = otherTab.getByRole("textbox", { name: "Question for Doc" });
  await otherBox.fill("Check the roof from the second tab.");
  await box.fill("Check the balcony.");
  await expect(send).toBeEnabled({ timeout: 2500 });
  await send.click();
  await expect(waitingLine).toBeVisible();

  const otherSend = otherTab.getByRole("button", { name: "Send", exact: true });
  await otherSend.click();
  await expect(otherTab.getByText("Sends when Doc finishes", { exact: true })).toBeVisible();
  await expect(otherSend).toBeDisabled();
  await expect(otherBox).toHaveValue("Check the roof from the second tab.");
  await otherTab.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(otherTab.getByText("Check the balcony.", { exact: true })).toHaveCount(0);

  await box.fill("Check the roof.");
  await expect(send).toBeDisabled();
  await live.notice();
  await expect(waitingLine).toHaveCount(0, { timeout: 2500 });
  await expect(send).toBeEnabled();
  await expect(box).toHaveValue("Check the roof.");
  await expect(page).toHaveURL(url);
});

for (const width of [390, 1440]) {
  for (const theme of ["light", "dark"]) {
    test(`Doc files Deal and Lead chat documents at ${width}px in ${theme}`, async (t) => {
      const recordId = "00000000-0000-4000-8000-000000000051";
      const dealDocument = "00000000-0000-4000-8000-000000000052";
      const earlier = "00000000-0000-4000-8000-000000000053";
      const newer = "00000000-0000-4000-8000-000000000054";
      const leadDocument = "00000000-0000-4000-8000-000000000055";
      const name = "Example terms.pdf";
      const question = "Read the example terms.";
      let context = { kind: "deal", id: recordId, skill: "compare_lois" };
      let turns = [{ ...answeredTurn, context, idempotency_key: id }];
      let saves = true;
      let extraction: string | null = earlier;
      let loseReceipt = false;
      const uploads = new Map<string, ArrayBuffer>();
      const filed = new Map<string, object>();
      const keys: string[] = [];
      const asks: unknown[] = [];
      const { page, origin } = await docChatFixture(
        t,
        async (request) => {
          const url = new URL(request.url);
          const path = url.pathname;
          const record = `/api/engine/${context.kind}s/${recordId}`;
          const documentId = context.kind === "deal" ? dealDocument : leadDocument;
          if (path === "/api/engine/doc/conversations")
            return Response.json({ conversations: [conversation], next_before: null });
          if (path === detailPath) return Response.json({ conversation, turns });
          if (path === `/api/engine/doc/skill-sessions/lead/${recordId}/lead_outreach`)
            return Response.json({
              skill: "lead_outreach",
              title: "Reach out for Example Lead",
              record: { ref: { kind: "lead", id: recordId }, label: "Example Lead", href: `/leads?lead=${recordId}` },
              conversation_id: id,
              state: "working",
              completed_at: null,
            });
          if (path === "/api/engine/doc/turns" && request.method === "POST") {
            const ask = await request.json();
            assert.equal(ask.conversation_id, id);
            assert.equal(ask.question, question);
            asks.push(ask.context ?? null);
            const turn = {
              ...answeredTurn,
              id: `00000000-0000-4000-8000-${String(60 + asks.length).padStart(12, "0")}`,
              position: turns.length + 1,
              question,
              idempotency_key: ask.idempotency_key,
              context: ask.context ?? context,
            };
            turns.push(turn);
            return Response.json({ conversation_id: id, turn });
          }
          if (path.startsWith("/api/engine/files/") && request.method === "PUT") {
            if (!saves) return Response.json({ error: "not_found" }, { status: 404 });
            assert.equal(url.search, "");
            assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
            const bytes = await request.arrayBuffer();
            const hash = Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
            assert.equal(path, `/api/engine/files/${hash}`);
            uploads.set(hash, bytes);
            return Response.json({ sha256: hash }, { status: 201 });
          }
          if (path === `${record}/documents` && request.method === "POST") {
            const body = await request.json();
            assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
            assert.ok(uploads.has(body.sha256));
            assert.deepEqual(body, {
              idempotency_key: body.idempotency_key,
              sha256: body.sha256,
              name,
              kind: "other",
              conversation_id: id,
            });
            keys.push(body.idempotency_key);
            const existing = filed.get(path);
            if (!existing) filed.set(path, { document_id: documentId, [`${context.kind}_id`]: recordId, name });
            if (loseReceipt) {
              loseReceipt = false;
              return Response.json({ error: "database_unavailable" }, { status: 503 });
            }
            return Response.json(filed.get(path), { status: existing ? 200 : 201 });
          }
          if (path === record && request.method === "GET")
            return Response.json({
              documents: [...filed.entries()]
                .filter(([path]) => path === `${record}/documents`)
                .map(([, receipt]) => receipt),
            });
          if (path === `${record}/documents/${documentId}/text` && request.method === "GET") {
            const exact = url.searchParams.get("extraction_id");
            if (!exact) assert.equal(url.searchParams.get("include_extraction"), "true");
            const selected = exact ?? extraction;
            return Response.json({
              document_id: documentId,
              content_hash: [...uploads.keys()][0],
              extraction_id: selected,
              pages: selected === null ? [] : [selected === earlier ? "Earlier terms" : "Newer terms"],
            });
          }
          return Response.json({}, { status: 404 });
        },
        undefined,
        { viewport: { width, height: 844 } },
      );
      await page.addInitScript((theme) => {
        localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
      }, theme);
      const url = `${origin}/doc-chats?mode=live&chat=${id}`;
      const picker = page.getByLabel("Choose document");
      const composer = page.getByLabel("Question for Doc");
      const chip = page.getByRole("button", { name: `Open text for ${name}` });
      const remove = page.getByRole("button", { name: `Remove ${name}` });
      const send = page.getByRole("button", { name: "Send", exact: true });
      const file = { name, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 synthetic") };
      const drop = () =>
        composer.evaluate((field, name) => {
          const dataTransfer = new DataTransfer();
          dataTransfer.items.add(new File(["%PDF-1.7 synthetic"], name, { type: "application/pdf" }));
          field.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }));
          field.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
        }, name);
      const ask = async () => {
        await composer.fill(question);
        await send.click();
        await expect(composer).toHaveValue("");
      };
      const readDocuments = () =>
        page.evaluate(async (path) => (await fetch(path)).json(), `/api/engine/${context.kind}s/${recordId}`);

      await page.goto(url);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(composer).toBeEnabled();
      await expect(composer).toHaveAttribute("placeholder", "Ask Doc or drop LOIs");
      await expect(page.getByRole("button", { name: "Attach files" })).toHaveCount(0);
      await picker.setInputFiles({ ...file, name: "Example.exe" });
      await expect(page.getByText("Choose a PDF, Word, Excel or PowerPoint file.")).toBeVisible();
      assert.equal(uploads.size, 0);
      saves = false;
      await drop();
      await expect(page.getByText("Document saves are off for this record.")).toBeVisible();
      await expect(remove).toHaveCount(0);
      saves = true;
      loseReceipt = true;
      await drop();
      await page.getByRole("button", { name: "Retry document upload" }).click();
      await expect(chip).toBeVisible();
      assert.equal(keys.length, 2);
      assert.equal(keys[0], keys[1]);
      assert.equal(filed.size, 1);
      extraction = newer;
      saves = false;
      await chip.click();
      await expect(page.getByRole("dialog", { name })).toContainText("Earlier terms");
      await page.getByRole("button", { name: "Close document text" }).click();
      saves = true;
      await ask();
      assert.deepEqual(asks, [
        { ...context, documents: [{ document_id: dealDocument, extraction_id: earlier, name }] },
      ]);
      await expect(remove).toHaveCount(0);

      context = { kind: "lead", id: recordId, skill: "lead_outreach" };
      turns = [{ ...answeredTurn, context, idempotency_key: id }];
      extraction = null;
      await page.reload();
      await expect(composer).toBeEnabled();
      await drop();
      await expect(page.getByText("Filed in Documents. No extracted text is available.")).toBeVisible();
      await remove.click();
      await expect(remove).toHaveCount(0);
      assert.deepEqual(await readDocuments(), {
        documents: [{ document_id: leadDocument, lead_id: recordId, name }],
      });
      await ask();
      assert.equal(asks.at(-1), null);
      await picker.setInputFiles(file);
      await expect(chip).toBeVisible();
      await ask();
      assert.deepEqual(asks.at(-1), {
        ...context,
        documents: [{ document_id: leadDocument, extraction_id: null, name }],
      });
      extraction = earlier;
      await picker.setInputFiles(file);
      await expect(chip).toBeVisible();
      await ask();
      assert.deepEqual(asks.at(-1), {
        ...context,
        documents: [{ document_id: leadDocument, extraction_id: earlier, name }],
      });
      assert.equal(filed.size, 2);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    });
  }
}

const shareId = "00000000-0000-4000-8000-000000000402";
const sharePartnerId = "00000000-0000-4000-8000-000000000403";
const continuedChatId = "00000000-0000-4000-8000-000000000404";
const shareDealHref = `/deals?deal=${id}`;
const shareTurn = {
  id: answeredTurn.id,
  created_at,
  question: "What can we share about the example deal?",
  answer: {
    kind: "answer",
    text: "The example deal is open. See https://example.test/private-review for context.",
    sources: [
      { ref: { kind: "deal", id }, label: "Example Deal", href: shareDealHref },
      { ref: { kind: "email", id }, label: "Example email", href: "" },
    ],
    proposal: null,
  },
};
const laterShareTurn = {
  ...shareTurn,
  id: continuedChatId,
  question: "What about the later example?",
  answer: { ...shareTurn.answer, text: "Later approved details.", sources: [] },
};
const oldShareToken = "a".repeat(64);
const currentShareToken = "b".repeat(64);
const sharedPath = `/api/engine/doc/shares/${shareId}`;
const ownerSharesPath = `/api/engine/doc/conversations/${id}/shares`;

function projectedCopy(review_token: string, turns = [shareTurn], withheld_turn_count = 1) {
  return Response.json({ read_only: true, turns, withheld_turn_count, review_token });
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`Doc share owner previews, reviews a stale update, and revokes at ${width} ${theme}`, async (t) => {
      let active = false;
      let previews = 0;
      const writes: Array<[string, unknown]> = [];
      const { page, origin } = await docChatFixture(
        t,
        async (request) => {
          const { pathname } = new URL(request.url);
          if (request.method === "POST") {
            assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
            writes.push([pathname, await request.json()]);
            if (pathname === `${ownerSharesPath}/preview`) {
              previews += 1;
              if (previews === 1) return projectedCopy(oldShareToken);
              if (previews === 2) return projectedCopy(currentShareToken, [shareTurn, laterShareTurn], 2);
              return projectedCopy(currentShareToken, [], 3);
            }
            if (pathname === ownerSharesPath) {
              if (writes.filter(([path]) => path === ownerSharesPath).length === 1) {
                return Response.json({ error: "version_conflict" }, { status: 409 });
              }
              active = true;
              return Response.json({ share_id: shareId }, { status: 201 });
            }
            if (pathname === `${sharedPath}/revoke`) {
              active = false;
              return Response.json({ share_id: shareId, revoked_at: created_at });
            }
          }
          switch (pathname) {
            case "/api/engine/doc/conversations":
              return Response.json({ conversations: [conversation], next_before: null });
            case `/api/engine/doc/conversations/${id}`:
              return Response.json({ conversation, turns: [{ ...answeredTurn, idempotency_key: id }] });
            case ownerSharesPath:
              return Response.json({
                recipients: [{ id: sharePartnerId, name: "Dell" }],
                shares: active ? [{ share_id: shareId, recipient_user_id: sharePartnerId, created_at }] : [],
              });
            case "/api/engine/doc/shares":
              return Response.json({ shares: [] });
            default:
              return Response.json({}, { status: 404 });
          }
        },
        () => "joe",
        { viewport: { width, height }, hasTouch: width === 390 },
      );
      await page.addInitScript((value) => {
        localStorage.setItem(
          "doctorcre.visual-preferences",
          JSON.stringify({ theme: value, walkthroughSeen: { joe: true } }),
        );
      }, theme);
      await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.getByRole("button", { name: "Share read-only copy" }).click({ timeout: 4000 });
      const dialog = page.getByRole("dialog", { name: "Share read-only copy" });
      const confirm = dialog.getByRole("button", { name: "Confirm share" });
      await dialog.getByRole("button", { name: "Preview for Dell" }).click();
      await expect(dialog.getByText(shareTurn.question, { exact: true })).toBeVisible();
      await expect(dialog.getByText(shareTurn.answer.text, { exact: true })).toBeVisible();
      await expect(dialog.getByText("1 turn withheld.")).toBeVisible();
      await expect(dialog.getByText(answeredTurn.question, { exact: true })).toHaveCount(0);
      await expect(dialog.getByRole("link", { name: "Example Deal" })).toHaveAttribute("href", shareDealHref);
      assert.deepEqual(writes, [[`${ownerSharesPath}/preview`, { recipient_user_id: sharePartnerId }]]);
      await confirm.click();
      await expect(dialog.getByText("The preview changed. Review it again before sharing.")).toBeVisible();
      await expect(dialog.getByText(laterShareTurn.answer.text)).toBeVisible();
      await expect(dialog.getByText("2 turns withheld.")).toBeVisible();
      assert.deepEqual(writes.slice(1), [
        [ownerSharesPath, { recipient_user_id: sharePartnerId, review_token: oldShareToken }],
        [`${ownerSharesPath}/preview`, { recipient_user_id: sharePartnerId }],
      ]);
      await confirm.click();
      const revoke = dialog.getByRole("button", { name: "Revoke" });
      await expect(dialog.getByText("Shared with Dell", { exact: true })).toBeVisible();
      await revoke.click();
      await expect(revoke).toHaveCount(0);
      await expect(dialog.getByText("Copy revoked.")).toBeVisible();
      assert.deepEqual(writes.slice(3), [
        [ownerSharesPath, { recipient_user_id: sharePartnerId, review_token: currentShareToken }],
        [`${sharedPath}/revoke`, {}],
      ]);
      await dialog.getByRole("button", { name: "Preview for Dell" }).click();
      await expect(dialog.getByText("No turns are available in this copy.")).toBeVisible();
      await expect(confirm).toBeDisabled();
    });

    test(`Doc share recipient reads, reviews reduced access, and continues privately at ${width} ${theme}`, async (t) => {
      let access = "full";
      let continued = false;
      const writes: unknown[] = [];
      const privateChat = { ...conversation, id: continuedChatId, title: "My private continuation" };
      const { page, origin } = await docChatFixture(
        t,
        async (request) => {
          switch (new URL(request.url).pathname) {
            case "/api/engine/doc/conversations":
              return Response.json({ conversations: continued ? [privateChat] : [], next_before: null });
            case `/api/engine/doc/conversations/${continuedChatId}`:
              return continued
                ? Response.json({
                    conversation: privateChat,
                    turns: [{ ...answeredTurn, ...shareTurn, idempotency_key: id }],
                  })
                : Response.json({}, { status: 404 });
            case "/api/engine/doc/shares":
              return Response.json({ shares: access === "revoked" ? [] : [{ share_id: shareId, created_at }] });
            case sharedPath:
              if (access === "revoked") return Response.json({ error: "not_found" }, { status: 404 });
              if (access === "empty") return projectedCopy(currentShareToken, [], 3);
              return access === "full"
                ? projectedCopy(oldShareToken, [shareTurn, laterShareTurn])
                : projectedCopy(currentShareToken, [shareTurn], 2);
            case `${sharedPath}/continue`:
              assert.equal(request.headers.get("x-carr-csrf"), "dell-test");
              writes.push(await request.json());
              if (access === "revoked") return Response.json({ error: "not_found" }, { status: 404 });
              if (writes.length === 1) access = "reduced";
              if (writes.length === 1 || access === "empty") {
                return Response.json({ error: "version_conflict" }, { status: 409 });
              }
              continued = true;
              return Response.json({ conversation_id: continuedChatId }, { status: 201 });
            default:
              return Response.json({}, { status: 404 });
          }
        },
        () => "dell",
        { viewport: { width, height }, hasTouch: width === 390 },
      );
      await page.addInitScript((value) => {
        localStorage.setItem(
          "doctorcre.visual-preferences",
          JSON.stringify({ theme: value, walkthroughSeen: { dell: true } }),
        );
      }, theme);
      await page.goto(`${origin}/doc-chats?mode=live`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      if (width === 390) await page.getByRole("button", { name: "Recent chats", exact: true }).click();
      const copy = page.getByRole("link", { name: /Read-only copy from Joe/ });
      await copy.click({ timeout: 4000 });
      const shareUrl = page.url();
      const readOnly = page.getByRole("region", { name: "Shared conversation" });
      await expect(readOnly.getByText(laterShareTurn.answer.text)).toBeVisible();
      await expect(readOnly.getByText("1 turn withheld.")).toBeVisible();
      await expect(readOnly.getByRole("link", { name: "Example Deal" })).toHaveAttribute("href", shareDealHref);
      await expect(readOnly.getByText("Example email", { exact: true })).toBeVisible();
      await expect(readOnly.getByRole("link")).toHaveCount(1);
      await expect(page.getByLabel("Question for Doc")).toHaveCount(0);
      const proceed = readOnly.getByRole("button", { name: "Continue in my own chat" });
      await expect(readOnly.getByRole("button")).toHaveCount(1);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await proceed.click();
      await expect(readOnly.getByText("The copy changed. Review it again before continuing.")).toBeVisible();
      await expect(readOnly.getByText(laterShareTurn.answer.text)).toHaveCount(0);
      await expect(readOnly.getByText("2 turns withheld.")).toBeVisible();
      assert.deepEqual(writes, [{ review_token: oldShareToken }]);
      await proceed.click();
      await expect(page).toHaveURL(`${origin}/doc-chats?mode=live&chat=${continuedChatId}`);
      await expect(page.getByLabel("Question for Doc")).toBeEnabled();
      await expect(page.getByText(shareTurn.question, { exact: true })).toBeVisible();
      await expect(page.getByText(laterShareTurn.answer.text)).toHaveCount(0);
      assert.deepEqual(writes, [{ review_token: oldShareToken }, { review_token: currentShareToken }]);

      await page.goto(shareUrl);
      await expect(proceed).toBeEnabled();
      access = "empty";
      await proceed.click();
      await expect(readOnly.getByText("No turns are available in this copy.")).toBeVisible();
      await expect(proceed).toBeDisabled();

      access = "reduced";
      await page.reload();
      await expect(proceed).toBeEnabled();
      access = "revoked";
      await proceed.click();
      await expect(readOnly.getByText("Shared conversation unavailable.")).toBeVisible();
      await expect(readOnly.getByText(shareTurn.question, { exact: true })).toHaveCount(0);
      await expect(proceed).toHaveCount(0);
      await page.reload();
      await expect(readOnly.getByText("Shared conversation unavailable.")).toBeVisible();
      await expect(page.getByLabel("Question for Doc")).toHaveCount(0);
    });
  }
}

const emailSkill = { kind: "deal", id: otherId, skill: "requirement_email" };
const approvedRecipients = ["broker-one@example.test", "broker-two@example.test", "broker-three@example.test"] as const;
const emailDraftPath = `/api/engine/doc/email-drafts/${answeredTurn.id}`;
const emailCopyIds = [
  "00000000-0000-4000-8000-000000000081",
  "00000000-0000-4000-8000-000000000082",
  "00000000-0000-4000-8000-000000000083",
];
const emailAttemptIds = [
  "00000000-0000-4000-8000-000000000084",
  "00000000-0000-4000-8000-000000000085",
  "00000000-0000-4000-8000-000000000086",
];
const filedEmailId = "00000000-0000-4000-8000-000000000087";
const emailRetryPath = `/api/engine/reply-drafts/${emailCopyIds[2]}/retry`;

function emailCopies(version: number) {
  return approvedRecipients.map((recipient, index) => ({
    recipient,
    draft_id: emailCopyIds[index],
    attempt_id: emailAttemptIds[index] ?? null,
    version,
    outcome: ["confirmed_sent", "pending", "failed"][index],
    // Eligibility alone must never turn a Pending result into a Retry.
    retry_eligible: index !== 0,
    email_activity_id: index === 0 ? filedEmailId : null,
    refusal_reason: null,
    failure_reason: index === 2 ? "Outlook was unavailable before submitting." : null,
  }));
}

function newEmailCard() {
  const copies: ReturnType<typeof emailCopies> = [];
  return {
    id: answeredTurn.id,
    conversation_id: id,
    mailbox_user_id: id,
    target_kind: "deal",
    target_id: otherId,
    recipients: ["initial@example.test"],
    subject: "Initial subject",
    body: "Initial body",
    version: 1,
    approved: false,
    copies,
  };
}

function emailTurn<T extends { recipients: string[]; subject: string; body: string }>(card: T) {
  return {
    ...answeredTurn,
    idempotency_key: id,
    context: emailSkill,
    email_draft: card,
    answer: {
      kind: "answer",
      text: "Review this draft.",
      sources: [{ ref: { kind: "deal", id: otherId }, label: "Example Deal", href: `/deals?deal=${otherId}` }],
      proposal: {
        kind: "new_email",
        recipients: card.recipients,
        subject: card.subject,
        body: card.body,
        target: { ref: { kind: "deal", id: otherId }, label: "Example Deal", href: `/deals?deal=${otherId}` },
      },
    },
  };
}

for (const width of [1440, 1280, 390]) {
  for (const theme of ["light", "dark"]) {
    test(`Reach out edits and files on the exact lead at ${width}px in ${theme}`, async (t) => {
      const name = "Dr. Example Outreach";
      const first = lead(1, { doctor_name: name, owner: "joe" });
      const second = lead(2, { doctor_name: name, owner: "joe" });
      const leads = [first, second];
      const chat = { ...conversation, title: "Reach out for this lead" };
      const skillTitle = `Reach out for ${name}`;
      const skill = { kind: "lead", id: first.id, skill: "lead_outreach" };
      const source = { ref: { kind: "lead", id: first.id }, label: name, href: `/leads?lead=${first.id}` };
      let draft = { ...newEmailCard(), target_kind: "lead", target_id: first.id };
      let filing: { leadId: string; subject: string; body: string } | undefined;
      const launchKeys: string[] = [];
      const checkRetry = width === 390 && theme === "dark";
      const successfulLaunches = () => launchKeys.length - (checkRetry ? 1 : 0);
      const edited = {
        recipients: [...approvedRecipients],
        subject: "Edited outreach subject",
        body: "Edited outreach body.",
      };
      const { page, origin } = await docChatFixture(
        t,
        async (request) => {
          const { pathname, searchParams } = new URL(request.url);
          if (pathname === "/api/engine/leads") {
            const result = { ...workspace(), leads };
            const exact = leads.find((row) => row.id === searchParams.get("lead_id"));
            if (!exact) return Response.json(result);
            const filed =
              filing?.leadId === exact.id
                ? [
                    {
                      id: emailAttemptIds[0],
                      kind: "email_out",
                      occurred_at: created_at,
                      summary: filing.subject,
                      detail: "Another message with the same subject.",
                    },
                    {
                      id: filedEmailId,
                      kind: "email_out",
                      occurred_at: created_at,
                      summary: filing.subject,
                      detail: filing.body,
                    },
                  ]
                : [];
            return Response.json({ ...result, detail: { ...detail(exact), correspondence: filed } });
          }
          if (pathname === "/api/engine/quiet-follow-ups") return Response.json(emptyQuietFollowUps());
          const leadVisitMatch = /^\/api\/engine\/records\/lead\/([^/]+)\/visits$/.exec(pathname);
          if (leadVisitMatch) {
            const recordId = leadVisitMatch[1];
            return Response.json(
              request.method === "GET"
                ? {
                    record_kind: "lead",
                    record_id: recordId,
                    baseline: false,
                    last_seen_change_id: "1",
                    last_seen_at: created_at,
                    baseline_established_at: created_at,
                    snapshot_change_id: "1",
                    snapshot_receipt: `receipt-lead-${recordId}`,
                    unseen_count: 0,
                    has_more: false,
                    changed_fields: [],
                    changes: [],
                  }
                : {
                    ok: true,
                    record_kind: "lead",
                    record_id: recordId,
                    baseline_established: false,
                    last_seen_change_id: "1",
                    last_seen_at: created_at,
                    baseline_established_at: created_at,
                    acknowledged_count: 0,
                  },
            );
          }
          if (pathname.includes("/skill-sessions/")) {
            assert.equal(pathname, `/api/engine/doc/skill-sessions/lead/${first.id}/lead_outreach`);
            if (request.method === "POST") {
              assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
              const { idempotency_key, ...rest } = await request.json();
              assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
              assert.deepEqual(rest, {});
              launchKeys.push(idempotency_key);
              if (checkRetry && launchKeys.length === 1) {
                return Response.json({
                  skill: skill.skill,
                  title: skillTitle,
                  record: { ...source, ref: { kind: "lead", id: second.id } },
                  conversation_id: chat.id,
                  state: "working",
                  completed_at: null,
                });
              }
            } else {
              assert.equal(request.method, "GET");
              assert.equal(successfulLaunches(), 1);
            }
            return Response.json({
              skill: skill.skill,
              title: skillTitle,
              record: source,
              conversation_id: chat.id,
              state: "working",
              completed_at: null,
            });
          }
          if (pathname === "/api/engine/doc/conversations")
            return Response.json({ conversations: successfulLaunches() > 0 ? [chat] : [], next_before: null });
          if (pathname === detailPath) {
            assert.equal(successfulLaunches(), 1);
            const turn = emailTurn(draft);
            return Response.json({
              conversation: chat,
              turns: [
                {
                  ...turn,
                  context: skill,
                  question: chat.title,
                  answer: { ...turn.answer, sources: [source], proposal: { ...turn.answer.proposal, target: source } },
                },
              ],
            });
          }
          if (pathname === emailDraftPath) return Response.json(draft);
          if (pathname === `${emailDraftPath}/approval`) {
            assert.equal(request.method, "POST");
            assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
            assert.equal(filing, undefined);
            const { idempotency_key, version, ...values } = await request.json();
            assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
            assert.equal(version, draft.version);
            assert.deepEqual(values, edited);
            filing = { leadId: draft.target_id, subject: edited.subject, body: edited.body };
            draft = { ...draft, ...edited, approved: true, version: 2, copies: emailCopies(2) };
            return Response.json(draft);
          }
          if (pathname === "/api/engine/doc/link") return Response.json({ status: "ready", backend: "codex" });
          if (pathname === "/api/engine/doc/shares") return Response.json({ shares: [] });
          if (pathname === "/api/engine/home/today")
            return Response.json({
              ok: true,
              schema_version: "home-today.v1",
              today: "2026-01-01",
              viewer: "joe",
              meetings: { state: "empty", items: [] },
            });
          return new Response(null, { status: 404 });
        },
        undefined,
        { viewport: { width, height: 900 }, hasTouch: width === 390 },
      );
      await page.route("https://fonts.googleapis.com/**", (route) =>
        route.fulfill({ contentType: "text/css", body: "" }),
      );
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(`${message.location().url}: ${message.text()}`);
      });
      page.on("response", (response) => {
        if (response.status() === 404) errors.push(response.url());
      });
      await page.addInitScript((value) => {
        localStorage.setItem(
          "doctorcre.visual-preferences",
          JSON.stringify({ theme: value, walkthroughSeen: { joe: true } }),
        );
      }, theme);
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      await page.goto(`${origin}/leads?mode=live`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(page.getByRole("button", { name, exact: true })).toHaveCount(2);
      const firstCard = page.locator(`[data-lead-id="${first.id}"]`);
      if (width === 390) await firstCard.getByRole("button", { name, exact: true }).click();
      const reach = (width === 390 ? page.locator("#leadDetail") : firstCard).getByRole("button", {
        name: "Reach out",
      });
      await expect(reach).toBeVisible({ timeout: 2500 });
      assert.ok(await fits());
      if (width === 390) {
        const box = await reach.boundingBox();
        assert.ok(box && box.height >= 44 && box.width >= 44);
      }
      await reach.click();
      if (checkRetry) {
        await expect(
          page.locator("#leadDetail").getByRole("status").filter({ hasText: "Couldn’t open Ask Doc" }),
        ).toBeVisible();
        assert.equal(new URL(page.url()).pathname, "/leads");
        await reach.click();
      }
      await expect(page).toHaveURL(new RegExp(`/doc-chats\\?chat=${chat.id}`));
      await expect(page.locator("#docTitle")).toContainText(skillTitle);
      await expect(page.getByRole("link", { name: `Started from ${name}` })).toHaveAttribute("href", source.href);
      if (checkRetry) assert.deepEqual(launchKeys, [launchKeys[0], launchKeys[0]]);
      const card = page.getByRole("region", { name: "Email draft" });
      const to = card.getByLabel("To", { exact: true });
      const subject = card.getByLabel("Subject", { exact: true });
      const body = card.getByLabel("Body", { exact: true });
      const approve = card.getByRole("button", { name: "Approve and send" });
      await to.fill(edited.recipients.join(", "));
      await subject.fill(edited.subject);
      await body.fill(edited.body);
      if (width === 390) {
        for (const control of [to, subject, body, approve]) {
          const box = await control.boundingBox();
          assert.ok(box && box.height >= 44 && box.width >= 44);
        }
      }
      await approve.click();
      const sent = card.getByRole("link", { name: "Confirmed sent" });
      await expect(sent).toHaveAttribute("href", `${source.href}&email=${filedEmailId}`);
      await expect(card.getByText("Pending", { exact: true })).toBeVisible();
      await expect(card.getByText("Failed", { exact: true })).toBeVisible();
      if (width === 390) {
        const box = await sent.boundingBox();
        assert.ok(box && box.height >= 44 && box.width >= 44);
      }
      assert.ok(await fits());
      await mkdir("out/test-artifacts/lead-outreach", { recursive: true });
      await page.screenshot({ path: `out/test-artifacts/lead-outreach/doc-${width}-${theme}.png` });

      await sent.click();
      const filedEntry = page.locator(`#leadDetail details[data-entry-key="${filedEmailId}"]`);
      await expect(filedEntry.getByText(edited.body)).toBeVisible();
      await expect(filedEntry.getByText("Details", { exact: true })).toBeFocused();
      await expect(page.getByText("Another message with the same subject.")).toBeHidden();
      assert.ok(await fits());
      await page.screenshot({ path: `out/test-artifacts/lead-outreach/filed-${width}-${theme}.png` });
      await page.getByRole("button", { name: "Close lead details" }).click();
      await page.locator(`[data-lead-id="${second.id}"]`).getByRole("button", { name, exact: true }).click();
      await expect(page.getByText("No captured correspondence", { exact: true })).toBeVisible();
      await expect(filedEntry).toHaveCount(0);
      assert.deepEqual(errors, []);
    });
  }
}

for (const width of [1440, 1280, 390]) {
  for (const theme of ["light", "dark"]) {
    test(`Vendor outreach reopens and files on the exact vendor at ${width}px in ${theme}`, async (t) => {
      const vendorId = "00000000-0000-4000-8000-000000000001";
      const canonicalId = "00000000-0000-4000-8000-000000000003";
      const name = "Example Equipment";
      const title = `Email to ${name}`;
      const vendorHref = `/vendors?record=${canonicalId}`;
      const detailHref = `/vendors?record=${vendorId}&mode=live`;
      const skill = { kind: "vendor", id: canonicalId, skill: "vendor_outreach" };
      const skillPath = `/api/engine/doc/skill-sessions/vendor/${canonicalId}/vendor_outreach`;
      const source = { ref: { kind: "vendor", id: canonicalId }, label: name, href: vendorHref };
      const contacts = [
        { contact_id: "00000000-0000-4000-8000-000000000061", name: "Example Ada", email: "ada@example.test" },
        { contact_id: "00000000-0000-4000-8000-000000000062", name: "Example Jo", email: "jo@example.test" },
      ] as const;
      const hold = "Example contact requested a pause.";
      let state = "idle";
      let readiness = "ready";
      let approvalHeld = false;
      let emailSaved = false;
      const newContact = width === 390 && theme === "dark";
      const chooseContact = width === 1280 && theme === "dark";
      const firstCopy = {
        draft_id: "00000000-0000-4000-8000-000000000081",
        attempt_id: "00000000-0000-4000-8000-000000000084",
        version: 2,
      };
      const outcomes = [
        {
          ...firstCopy,
          recipient: contacts[0].email,
          outcome: "failed",
          retry_eligible: true,
          email_activity_id: null,
          refusal_reason: "recipient_blocked",
          failure_reason: hold,
        },
        {
          ...firstCopy,
          draft_id: "00000000-0000-4000-8000-000000000082",
          attempt_id: "00000000-0000-4000-8000-000000000085",
          recipient: contacts[1].email,
          outcome: "confirmed_sent",
          retry_eligible: false,
          email_activity_id: filedEmailId,
          refusal_reason: null,
          failure_reason: null,
        },
      ];
      const copies: typeof outcomes = [];
      const recipients: string[] = [contacts[0].email];
      let draft = {
        ...newEmailCard(),
        copies,
        target_kind: "vendor",
        target_id: canonicalId,
        recipients,
      };
      let launches = 0;
      const sends: string[] = [];
      const commands: unknown[] = [];
      const outreach = () => ({
        state,
        readiness,
        conversation_id: launches ? id : null,
        completed_at: state === "done" ? "2026-10-01T16:30:00Z" : null,
        hold_reason: readiness === "blocked" ? hold : null,
        eligible_contacts: readiness === "ready" ? contacts : [],
      });
      const { page, origin } = await docChatFixture(
        t,
        async (request) => {
          const url = new URL(request.url);
          const path = url.pathname;
          if (path === `/api/engine/vendors/${canonicalId}/emails/${filedEmailId}`) {
            assert.deepEqual(sends, [contacts[1].email]);
            return Response.json({
              thread: [{ activity_id: filedEmailId, happened_at: created_at, body: draft.body, folded: "" }],
            });
          }
          if (path.startsWith("/api/engine/vendors")) {
            url.pathname = path.replace("/api/engine", "/api/v1/business");
            const payload = directoryFixture(url.href);
            if (path.endsWith(vendorId) || path.endsWith(canonicalId)) {
              assert.ok(payload.record && typeof payload.record === "object");
              const person = (id: string, name: string, email: string | null) => ({
                company: { id: canonicalId, name: source.label },
                contact: { id, name, email, phone: null, cell: null },
                office: null,
                research: { status: "not_researched", finding_id: null, observed_at: null, expires_on: null },
              });
              const people = [person(contacts[0].contact_id, contacts[0].name, emailSaved ? contacts[0].email : null)];
              if (chooseContact || readiness !== "no_email")
                people.push(
                  person(
                    "00000000-0000-4000-8000-000000000089",
                    "Example held contact",
                    readiness === "no_email" ? null : "held@example.test",
                  ),
                );
              Object.assign(payload.record, {
                name,
                party_id: canonicalId,
                outreach: outreach(),
                people: newContact && !emailSaved ? [] : people,
              });
            }
            return Response.json(payload);
          }
          if (path === "/api/engine/parties" && request.method === "POST") {
            assert.ok(newContact);
            const { idempotency_key, ...contact } = await request.json();
            assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
            assert.deepEqual(contact, {
              kind: "person",
              company_id: canonicalId,
              name: contacts[0].name,
              email: contacts[0].email,
            });
            emailSaved = true;
            readiness = "ready";
            return Response.json({ party_id: contacts[0].contact_id });
          }
          if (path === `/api/engine/parties/${contacts[0].contact_id}`) {
            if (request.method === "POST") {
              const { idempotency_key, email } = await request.json();
              assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
              assert.deepEqual(email, { from: null, to: contacts[0].email });
              emailSaved = true;
              readiness = "ready";
            }
            return Response.json({
              party_id: contacts[0].contact_id,
              name: contacts[0].name,
              email: emailSaved ? contacts[0].email : null,
            });
          }
          if (path === `/api/engine/parties/${canonicalId}`)
            return Response.json({ vendor: { relationship_level: 3, disposition: null } });
          if (path === skillPath) {
            if (request.method === "POST") {
              assert.equal(state, "idle");
              assert.equal(readiness, "ready");
              assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
              const { idempotency_key, ...rest } = await request.json();
              assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
              assert.deepEqual(rest, {});
              launches++;
              state = "working";
            }
            return Response.json({ skill: skill.skill, title, record: source, ...outreach() });
          }
          if (path === "/api/engine/doc/conversations")
            return Response.json({ conversations: [conversation], next_before: null });
          if (path === detailPath) {
            const turn = emailTurn(draft);
            return Response.json({
              conversation,
              turns: [
                {
                  ...turn,
                  context: skill,
                  question: title,
                  answer: { ...turn.answer, sources: [source], proposal: { ...turn.answer.proposal, target: source } },
                },
              ],
            });
          }
          if (path === emailDraftPath) return Response.json(draft);
          if (path === `${emailDraftPath}/approval`) {
            const { idempotency_key, version, recipients, subject, body } = await request.json();
            assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
            assert.equal(version, draft.version);
            commands.push({ recipients, subject, body });
            if (approvalHeld)
              return Response.json(
                { error: "draft_changed", reason: "recipient_blocked", hold_reason: hold },
                { status: 409 },
              );
            assert.deepEqual(recipients, [contacts[0].email, contacts[1].email]);
            sends.push(contacts[1].email);
            draft = {
              ...draft,
              recipients,
              subject,
              body,
              approved: true,
              version: version + 1,
              copies: outcomes,
            };
            return Response.json({
              ...draft,
              copies: draft.copies.map((copy) => ({
                ...copy,
                outcome: "pending",
                attempt_id: null,
                retry_eligible: false,
                email_activity_id: null,
                refusal_reason: null,
                failure_reason: null,
              })),
            });
          }
          return Response.json({});
        },
        undefined,
        { settings: true, viewport: { width, height: 900 }, hasTouch: width === 390 },
      );
      await page.route("https://fonts.googleapis.com/**", (route) =>
        route.fulfill({ contentType: "text/css", body: "" }),
      );
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() !== "error") return;
        if (message.location().url.endsWith(`${emailDraftPath}/approval`) && message.text().includes("409")) return;
        errors.push(message.text());
      });
      page.on("response", (response) => {
        if (response.status() === 404) errors.push(response.url());
      });
      await page.addInitScript((value) => {
        document.addEventListener("securitypolicyviolation", (event) => {
          if (event.blockedURI === "eval") console.error("Vendor outreach attempted to evaluate JavaScript");
        });
        localStorage.setItem(
          "doctorcre.visual-preferences",
          JSON.stringify({ theme: value, walkthroughSeen: { joe: true } }),
        );
      }, theme);
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      const vendor = page.locator("#recordPanel");
      const launch = vendor.getByRole("button", { name: "Draft email", exact: true });
      readiness = "no_email";
      await page.goto(origin + detailHref);
      await expect(vendor.getByText("No email on file")).toBeVisible({ timeout: 3000 });
      const addEmail = chooseContact
        ? vendor.getByText("Add email", { exact: true })
        : vendor.getByRole("button", { name: "Add email", exact: true });
      await expect(addEmail).toBeVisible();
      await expect(launch).toHaveCount(0);
      await addEmail.click();
      if (chooseContact) await vendor.getByRole("button", { name: contacts[0].name }).click();
      const editor = page.getByRole("dialog", {
        name: newContact ? "Add vendor contact" : "Add email for Example Ada",
      });
      if (newContact) await editor.getByRole("textbox", { name: "Name" }).fill(contacts[0].name);
      await editor.getByRole("textbox", { name: "Email" }).fill(contacts[0].email);
      await editor.getByRole("button", { name: newContact ? "Save contact" : "Save email" }).click();
      await expect(launch).toBeVisible();
      assert.ok(emailSaved);
      readiness = "blocked";
      await page.reload();
      await expect(vendor.getByText(hold)).toBeVisible();
      await expect(launch).toHaveCount(0);
      assert.equal(launches, 0);
      readiness = "ready";
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(launch).toBeVisible();
      if (width === 390)
        await expect.poll(async () => (await launch.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      assert.ok(await fits());
      await launch.click();
      await expect(page).toHaveURL(new RegExp(`/doc-chats\\?chat=${id}`));
      for (const [active, label] of [
        ["working", /Working/],
        ["idle", /^Draft email$/],
        ["needs_input", /Needs input/],
        ["done", /Done.*Oct 1, 2026/],
      ] as const) {
        state = active;
        await page.goto(origin + detailHref);
        await page.reload();
        await vendor.getByRole("link", { name: label }).click();
        await expect(page).toHaveURL(new RegExp(`/doc-chats\\?chat=${id}`));
      }
      assert.equal(launches, 1);
      await expect(page.locator("#docTitle")).toContainText(title);
      const card = page.getByRole("region", { name: "Email draft" });
      const ada = card.getByText("Example Ada", { exact: true });
      const jo = card.getByText("Example Jo", { exact: true });
      await expect(ada).toBeVisible();
      await expect(jo).toBeVisible();
      await expect(card.getByRole("checkbox")).toHaveCount(2);
      await expect(card.getByRole("textbox", { name: "To", exact: true })).toHaveCount(0);
      if (width === 390) {
        const joLabel = card.locator("label").filter({ hasText: "Example Jo" });
        await expect.poll(async () => (await joLabel.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      }
      await ada.click();
      await jo.click();
      await card.getByLabel("Subject").fill("Example edited outreach");
      await card.getByLabel("Body", { exact: true }).fill("Example vendor email filed on the exact card.");
      const approve = card.getByRole("button", { name: "Approve and send" });
      approvalHeld = true;
      await approve.click();
      await expect(card.getByRole("alert")).toHaveText(hold);
      assert.deepEqual(sends, []);
      approvalHeld = false;
      await ada.click();
      await approve.click();
      const sent = card.getByRole("link", { name: "Confirmed sent" });
      await expect(sent).toHaveAttribute("href", `${vendorHref}&email=${filedEmailId}`);
      await expect(card.getByRole("listitem").filter({ hasText: contacts[0].email }).getByText(hold)).toBeVisible();
      assert.deepEqual(commands, [
        { recipients: [contacts[1].email], subject: draft.subject, body: draft.body },
        { recipients: [contacts[0].email, contacts[1].email], subject: draft.subject, body: draft.body },
      ]);
      assert.ok(await fits());
      await sent.click();
      await expect(page).toHaveURL(new RegExp(`/vendors\\?record=${canonicalId}&email=${filedEmailId}`));
      await expect(vendor.getByRole("heading", { name: "Conversations" })).toBeVisible();
      await expect(vendor.locator(`[data-vendor-entry="${filedEmailId}"]`).getByText(draft.body)).toBeVisible();
      assert.ok(await fits());
      assert.deepEqual(errors, []);
    });
  }
}

for (const allHeld of [false, true]) {
  test(`Vendor outreach refreshes recipients after ${allHeld ? "a firm hold" : "a contact hold"} at 390px`, async (t) => {
    const skill = { kind: "vendor", id: otherId, skill: "vendor_outreach" };
    const source = {
      ref: { kind: skill.kind, id: skill.id },
      label: "Example Vendor",
      href: `/vendors?record=${skill.id}`,
    };
    const skillPath = `/api/engine/doc/skill-sessions/vendor/${skill.id}/vendor_outreach`;
    const first = { contact_id: id, name: "Example Ada", email: "ada@example.test" };
    const second = { contact_id: answeredTurn.id, name: "Example Jo", email: "jo@example.test" };
    const hold = allHeld ? "Example vendor asked us to pause." : "Example contact asked us to pause.";
    const editedSubject = "Example updated subject";
    let eligible = [first, second];
    let reads = 0;
    let refusals = 0;
    const sends: string[] = [];
    let draft = { ...newEmailCard(), target_kind: skill.kind, target_id: skill.id, recipients: [first.email] };
    const { page, origin } = await docChatFixture(t, async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath: {
          const turn = emailTurn(draft);
          return Response.json({
            conversation,
            turns: [
              {
                ...turn,
                context: skill,
                answer: { ...turn.answer, sources: [source], proposal: { ...turn.answer.proposal, target: source } },
              },
            ],
          });
        }
        case skillPath:
          assert.equal(request.method, "GET");
          reads++;
          return Response.json({
            skill: skill.skill,
            title: "Email to Example Vendor",
            record: source,
            state: "working",
            conversation_id: id,
            completed_at: null,
            readiness: eligible.length ? "ready" : "blocked",
            hold_reason: eligible.length ? null : hold,
            eligible_contacts: eligible,
          });
        case emailDraftPath:
          return Response.json(draft);
        case `${emailDraftPath}/approval`: {
          const { recipients, subject } = await request.json();
          if (recipients.includes(first.email) || allHeld) {
            refusals++;
            return Response.json(
              { error: "draft_changed", reason: "recipient_blocked", hold_reason: allHeld ? null : hold },
              { status: 409 },
            );
          }
          assert.equal(subject, editedSubject);
          sends.push(...recipients);
          draft = { ...draft, approved: true, recipients, subject };
          return Response.json(draft);
        }
        default:
          return Response.json({});
      }
    });
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    const card = page.getByRole("region", { name: "Email draft" });
    const ada = card.getByRole("checkbox", { name: /Example Ada/ });
    const jo = card.getByRole("checkbox", { name: /Example Jo/ });
    const approve = card.getByRole("button", { name: "Approve and send" });
    await expect(ada).toBeChecked();
    await jo.check();
    await card.getByLabel("Subject").fill(editedSubject);
    assert.equal(reads, 1);

    eligible = allHeld ? [] : [second];
    await approve.click();
    await expect(card.getByRole("alert")).toBeVisible();
    assert.equal(refusals, 1);
    assert.deepEqual(sends, []);
    await expect(ada).toHaveCount(0);
    await expect.poll(() => reads).toBe(2);
    await expect(card.getByRole("alert")).toHaveText(hold);
    if (allHeld) {
      await expect(card.getByRole("checkbox")).toHaveCount(0);
      await expect(approve).toBeDisabled();
    } else {
      await expect(jo).toBeChecked();
      await approve.click();
      await expect(approve).toHaveCount(0);
      assert.deepEqual(sends, [second.email]);
    }
  });
}

async function planEmailFixture(
  t: TestContext,
  {
    width = 390,
    height = 844,
    theme = "light",
    outcome = "saved",
  }: { width?: number; height?: number; theme?: string; outcome?: "saved" | "existing" | "skipped" | "blocked" } = {},
) {
  const draft = newEmailCard();
  const existingDeal = { ref: { kind: "deal", id: planDealId }, href: planDealHref, label: "Example existing deal" };
  const emailLine = {
    kind: "requirement_email",
    line_id: "email",
    target: outcome === "existing" ? existingDeal : { line_id: "new-site" },
    fields: { recipients: draft.recipients, subject: draft.subject, body: draft.body },
  };
  const dateLine = { ...planLines[2], target: existingDeal };
  const turn = {
    ...answeredTurn,
    idempotency_key: planKey,
    answer: {
      ...answeredTurn.answer,
      proposal: {
        kind: "save_plan",
        lines:
          outcome === "existing"
            ? [emailLine]
            : [planLines[0], emailLine, ...(outcome === "skipped" ? [dateLine] : [])],
      },
    },
  };
  const requests: {
    confirmations: { idempotency_key: string; edits: unknown }[];
    approvals: unknown[];
    revisions: unknown[];
  } = {
    confirmations: [],
    approvals: [],
    revisions: [],
  };
  let card: typeof draft | null = null;
  let confirmation: object | null = null;
  let revision: object | null = null;
  let draftReadFailed = false;
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const path = new URL(request.url).pathname;
      switch (path) {
        case "/api/engine/home/today":
          return Response.json({
            ok: true,
            schema_version: "home-today.v1",
            today: "2026-01-01",
            viewer: "joe",
            meetings: { state: "empty", items: [] },
          });
        case "/api/engine/doc/link":
          return Response.json({ status: "ready", backend: "codex" });
        case "/api/engine/doc/shares":
          return Response.json({ shares: [] });
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({
            conversation,
            turns: [{ ...turn, confirmation, email_draft: card }, ...(revision ? [revision] : [])],
          });
        case confirmationPath: {
          const command = await request.json();
          requests.confirmations.push(command);
          if (outcome === "saved" && requests.confirmations.length === 1) return Response.json({}, { status: 503 });
          const deal = planReceipt("new-site", "new_deal", planDealId);
          const savedEmail = planReceipt("email", "requirement_email", turn.id);
          const email = { ...savedEmail, result: { ...savedEmail.result, href: emailDraftPath } };
          confirmation = {
            kind: "save_plan",
            lines:
              outcome === "saved"
                ? [
                    {
                      ...deal,
                      result: { ...deal.result, fields: { ...planLines[0].fields, name: "Example Dental West" } },
                    },
                    email,
                  ]
                : outcome === "existing"
                  ? [email]
                  : outcome === "skipped"
                    ? [
                        { line_id: "new-site", status: "skipped" },
                        { line_id: "email", status: "skipped" },
                        planReceipt("inspection", "critical_date", savedId),
                      ]
                    : [
                        { line_id: "new-site", status: "failed", error: "deal_name_exists" },
                        { line_id: "email", status: "blocked" },
                      ],
          };
          if (outcome === "saved" || outcome === "existing") {
            const changes = command.edits.lines.find((line: { line_id: string }) => line.line_id === "email")?.edits;
            card = { ...draft, ...changes, target_id: planDealId };
          }
          return Response.json({ result: confirmation });
        }
        case emailDraftPath:
          if (outcome === "existing" && !draftReadFailed) {
            draftReadFailed = true;
            return Response.json({}, { status: 503 });
          }
          return card ? Response.json(card) : Response.json({}, { status: 404 });
        case "/api/engine/doc/turns": {
          assert.ok(card);
          const command = await request.json();
          requests.revisions.push(command);
          card = { ...card, subject: "Revised plan subject", version: card.version + 1 };
          revision = {
            ...answeredTurn,
            id: continuedChatId,
            position: 2,
            question: command.question,
            idempotency_key: command.idempotency_key,
            context: command.context,
            answer: {
              ...answeredTurn.answer,
              text: "I revised the plan draft.",
              proposal: { kind: "new_email_revision", subject: card.subject },
            },
          };
          return Response.json(
            { conversation_id: id, turn: { ...revision, state: "queued", answer: null } },
            { status: 202 },
          );
        }
        case `${emailDraftPath}/approval`: {
          assert.ok(card);
          assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
          const command = await request.json();
          requests.approvals.push(command);
          assert.equal(command.version, card.version);
          card = {
            ...card,
            body: command.body,
            version: 3,
            approved: true,
            copies: emailCopies(3),
          };
          return Response.json(card);
        }
        default:
          return Response.json({}, { status: 404 });
      }
    },
    undefined,
    { viewport: { width, height } },
  );
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const { url } = message.location();
    const error = message.text();
    if (
      url === origin + confirmationPath &&
      error.startsWith("Failed to load resource: the server responded with a status of 503")
    )
      return;
    consoleErrors.push(`${url} ${error}`);
  });
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
  }, theme);
  page.setDefaultTimeout(5000);
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  return { page, live, requests, consoleErrors };
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"]) {
    test(`Doc requirement email in a save plan stays separate from sending at ${width}×${height} in ${theme}`, async (t) => {
      const { page, live, requests, consoleErrors } = await planEmailFixture(t, { width, height, theme });
      const plan = page.getByRole("form", { name: "Proposed changes" });
      const row = plan
        .getByRole("listitem")
        .filter({ has: page.getByRole("checkbox", { name: "Requirement email draft" }) });
      const approvePlan = plan.getByRole("button", { name: "Approve selected changes" });
      const recipients = approvedRecipients.join(", ");
      const subject = "Plan subject";
      const body = "Plan body\n\nSecond paragraph.";
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(plan).toBeVisible({ timeout: 2000 });
      await plan.getByLabel("Deal name").fill("Example Dental West");
      await expect(row).toContainText("Example Dental West");
      await expect(row.getByLabel("To", { exact: true })).toHaveValue("initial@example.test");
      await row.getByLabel("To", { exact: true }).fill(recipients);
      await row.getByLabel("Subject", { exact: true }).fill(subject);
      await row.getByRole("textbox", { name: "Body", exact: true }).fill(body);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.ok(await plan.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      if (width === 390) {
        for (const target of [
          row.locator("label").filter({ has: page.getByRole("checkbox", { name: "Requirement email draft" }) }),
          row.getByLabel("To", { exact: true }),
          row.getByLabel("Subject", { exact: true }),
          row.getByRole("textbox", { name: "Body", exact: true }),
          approvePlan,
        ]) {
          assert.ok(((await target.boundingBox())?.height ?? 0) >= 44);
        }
      }
      await approvePlan.click();
      await expect(plan.getByRole("button", { name: "Retry" })).toBeVisible();
      await page.reload();
      await expect(row.getByLabel("To", { exact: true })).toHaveValue(recipients);
      await plan.getByRole("button", { name: "Retry" }).click();

      const receipt = page.getByRole("list", { name: "Save results" }).getByRole("listitem").nth(1);
      await expect(receipt).toContainText("Requirement email draft saved");
      const openDeal = receipt.getByRole("link", { name: "Open deal" });
      await expect(openDeal).toHaveAttribute("href", planDealHref);
      if (width === 390) {
        const linkHeight = (await openDeal.boundingBox())?.height ?? 0;
        assert.ok(linkHeight >= 44, `Open deal target is ${linkHeight}px tall`);
      }
      assert.ok(await receipt.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await expect(receipt.getByRole("button", { name: "Undo" })).toHaveCount(0);
      assert.equal(requests.confirmations.length, 2);
      assert.deepEqual(requests.confirmations[0], requests.confirmations[1]);
      const confirmation = requests.confirmations[1];
      assert.ok(confirmation);
      assert.match(confirmation.idempotency_key, /^[a-f0-9-]{36}$/);
      assert.deepEqual(confirmation, {
        idempotency_key: confirmation.idempotency_key,
        edits: {
          lines: [
            { line_id: "new-site", edits: { name: "Example Dental West" } },
            { line_id: "email", edits: { recipients: [...approvedRecipients], subject, body } },
          ],
        },
      });
      assert.deepEqual(requests.approvals, []);
      const card = page.getByRole("region", { name: "Email draft" });
      const cardSubject = card.getByLabel("Subject", { exact: true });
      const cardBody = card.getByLabel("Body", { exact: true });
      await expect(cardSubject).toHaveValue(subject);
      await page.reload();
      await expect(cardSubject).toHaveValue(subject);
      await expect(cardBody).toHaveValue(body);
      await expect(card.getByLabel("To", { exact: true })).toHaveValue(recipients);
      await expect(card.getByRole("link", { name: "Example Dental West" })).toHaveAttribute("href", planDealHref);
      assert.ok(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));

      await card.getByRole("button", { name: "Ask Doc to revise" }).click();
      await page.getByRole("checkbox", { name: "Subject" }).check();
      await page.getByLabel("Question for Doc").fill("Change only the subject.");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(page.getByText(/^Doc is working · /)).toBeVisible();
      await live.notice();
      await expect(cardSubject).toHaveValue("Revised plan subject");
      assert.partialDeepStrictEqual(requests.revisions[0], {
        conversation_id: id,
        context: {
          kind: "deal",
          id: planDealId,
          skill: "requirement_email",
          email_revision: { draft_id: answeredTurn.id, version: 1, fields: ["subject"] },
        },
      });
      assert.deepEqual(requests.approvals, []);
      await cardBody.fill("Partner-edited body");
      await card.getByRole("button", { name: "Approve and send" }).click();
      await expect(card.getByRole("list", { name: "Send outcomes" }).getByRole("listitem")).toHaveCount(3);
      assert.partialDeepStrictEqual(requests.approvals[0], {
        version: 2,
        recipients: [...approvedRecipients],
        subject: "Revised plan subject",
        body: "Partner-edited body",
      });
      assert.deepEqual(consoleErrors, []);
    });
  }
}

test("Doc requirement email in a save plan keeps the receipt when opening the draft needs a retry", async (t) => {
  const { page, requests } = await planEmailFixture(t, { outcome: "existing" });
  const plan = page.getByRole("form", { name: "Proposed changes" });
  await expect(plan.getByRole("link", { name: "Example existing deal" })).toHaveAttribute("href", planDealHref);
  await plan.getByRole("button", { name: "Approve selected changes" }).click();

  const receipt = page.getByRole("list", { name: "Save results" });
  await expect(receipt).toContainText("Requirement email draft saved");
  await expect(receipt.getByRole("link", { name: "Open deal" })).toHaveAttribute("href", planDealHref);
  await page.getByRole("button", { name: "Retry loading email draft" }).click();
  const card = page.getByRole("region", { name: "Email draft" });
  await expect(card.getByRole("link", { name: "Example existing deal" })).toHaveAttribute("href", planDealHref);
  await expect(card.getByLabel("Subject", { exact: true })).toHaveValue("Initial subject");
  assert.equal(requests.confirmations.length, 1);
  assert.deepEqual(requests.approvals, []);
});

for (const outcome of ["skipped", "blocked"] as const) {
  test(`Doc requirement email in a save plan is ${outcome} when its deal is missing`, async (t) => {
    const { page, requests } = await planEmailFixture(t, { outcome });
    const plan = page.getByRole("form", { name: "Proposed changes" });
    await expect(plan).toBeVisible({ timeout: 2000 });
    if (outcome === "skipped") {
      await plan.getByRole("checkbox", { name: "New deal" }).uncheck();
      await expect(plan.getByRole("checkbox", { name: "Requirement email draft" })).not.toBeChecked();
    }
    await plan.getByRole("button", { name: "Approve selected changes" }).click();
    const receipt = page.getByRole("list", { name: "Save results" }).getByRole("listitem").nth(1);
    await expect(receipt).toHaveText(`Requirement email draft · ${outcome === "blocked" ? "Didn’t run" : "Skipped"}`);
    await expect(page.getByRole("region", { name: "Email draft" })).toHaveCount(0);
    assert.deepEqual(requests.approvals, []);
    if (outcome === "skipped") {
      assert.partialDeepStrictEqual(requests.confirmations[0], { edits: { lines: [{ line_id: "inspection" }] } });
    }
  });
}

async function docEmailFixture(
  t: TestContext,
  width: number,
  height: number,
  theme: string,
  dropBeforeCommit?: "approval" | "retry",
) {
  let card = newEmailCard();
  if (dropBeforeCommit === "retry") card = { ...card, approved: true, version: 2, copies: emailCopies(2) };
  let approvalReceipt: typeof card | undefined;
  let revision: object | undefined;
  const requests: { edits: unknown[]; approvals: unknown[]; retries: unknown[] } = {
    edits: [],
    approvals: [],
    retries: [],
  };
  let submissions = 0;
  let successors = 0;
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/engine/doc/conversations")
        return Response.json({ conversations: [conversation], next_before: null });
      if (path === detailPath)
        return Response.json({ conversation, turns: [emailTurn(card), ...(revision ? [revision] : [])] });
      if (path === emailDraftPath && request.method === "GET") return Response.json(card);
      if (request.method !== "POST") return Response.json({}, { status: 404 });
      assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
      const { idempotency_key, version, ...body } = await request.json();
      assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
      const conflict = () => Response.json({ error: "version_conflict", version: card.version }, { status: 409 });
      if (path === `${emailDraftPath}/edit` || path === `${emailDraftPath}/approval`) {
        const approving = path.endsWith("/approval");
        const writes = approving ? requests.approvals : requests.edits;
        const command = { idempotency_key, version, ...body };
        writes.push(command);
        if (approving && approvalReceipt) {
          assert.deepEqual(command, writes.at(-2));
          return Response.json(approvalReceipt);
        }
        if (version !== card.version) return conflict();
        assert.equal(card.approved, false);
        card = { ...card, ...body, version: version + 1 };
        if (approving) {
          submissions += card.recipients.length;
          card = { ...card, approved: true, copies: emailCopies(card.version) };
          approvalReceipt = {
            ...card,
            copies: card.copies.map((copy) => ({
              ...copy,
              outcome: "pending",
              attempt_id: null,
              retry_eligible: false,
              email_activity_id: null,
              failure_reason: null,
            })),
          };
          return Response.json(approvalReceipt);
        }
        return Response.json(card);
      }
      if (path === "/api/engine/doc/turns") {
        assert.equal(body.conversation_id, id);
        assert.equal(body.question, "Change only the subject.");
        assert.deepEqual(body.context, {
          ...emailSkill,
          email_revision: { draft_id: card.id, version: card.version, fields: ["subject"] },
        });
        assert.equal(card.approved, false);
        card = { ...card, subject: "Revised subject", version: card.version + 1 };
        revision = {
          ...answeredTurn,
          id: continuedChatId,
          position: 2,
          question: body.question,
          idempotency_key,
          context: body.context,
          answer: {
            kind: "answer",
            text: "I revised the subject.",
            sources: [],
            proposal: { kind: "new_email_revision", subject: card.subject },
          },
        };
        return Response.json(
          { conversation_id: id, turn: { ...revision, state: "queued", answer: null } },
          { status: 202 },
        );
      }
      assert.equal(path, emailRetryPath);
      assert.equal(body.previous_attempt_id, emailAttemptIds[2]);
      assert.match(body.attempt_id, /^[a-f0-9-]{36}$/);
      assert.notEqual(body.attempt_id, body.previous_attempt_id);
      const command = { idempotency_key, version, ...body };
      requests.retries.push(command);
      const last = card.copies.at(-1);
      assert.ok(last);
      if (last.outcome === "failed") {
        assert.equal(version, last.version);
        successors++;
        card = {
          ...card,
          copies: card.copies.map((copy) =>
            copy === last
              ? {
                  ...copy,
                  version: version + 1,
                  attempt_id: body.attempt_id,
                  outcome: "pending",
                  retry_eligible: false,
                }
              : copy,
          ),
        };
      } else {
        assert.deepEqual(command, requests.retries.at(-2));
      }
      return Response.json({
        draft_id: last.draft_id,
        version: version + 1,
        attempt_id: body.attempt_id,
        status: "approved",
        sha256: "a".repeat(64),
        manifest_sha256: "b".repeat(64),
      });
    },
    undefined,
    { viewport: { width, height }, hasTouch: width === 390 },
  );
  await page.addInitScript((value) => {
    localStorage.setItem(
      "doctorcre.visual-preferences",
      JSON.stringify({ theme: value, walkthroughSeen: { joe: true } }),
    );
  }, theme);
  await pausedClock(page, new Date("2026-01-02T00:00:00Z"));
  page.setDefaultTimeout(5000);
  for (const path of [`${emailDraftPath}/approval`, emailRetryPath]) {
    let loseResponse = true;
    await page.route(`**${path}`, async (route) => {
      if (loseResponse && route.request().method() === "POST") {
        loseResponse = false;
        if (dropBeforeCommit && path.endsWith(`/${dropBeforeCommit}`)) {
          const command: unknown = route.request().postDataJSON();
          (dropBeforeCommit === "approval" ? requests.approvals : requests.retries).push(command);
        } else {
          assert.ok((await route.fetch()).ok());
        }
        await route.abort();
      } else {
        await route.continue();
      }
    });
  }
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?id=${id}&mode=live`);
  return {
    page,
    live,
    requests,
    concurrentEdit() {
      card = { ...card, subject: "Subject saved in another tab", version: card.version + 1 };
    },
    counts: () => ({ submissions, successors }),
  };
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"]) {
    test(`Doc email edits, revises and sends exact copies at ${width}×${height} in ${theme}`, async (t) => {
      const { page, live, requests, concurrentEdit, counts } = await docEmailFixture(t, width, height, theme);
      const card = page.getByRole("region", { name: "Email draft" });
      const to = card.getByLabel("To", { exact: true });
      const subject = card.getByLabel("Subject", { exact: true });
      const body = card.getByLabel("Body", { exact: true });
      const approve = card.getByRole("button", { name: "Approve and send" });
      const revise = card.getByRole("button", { name: "Ask Doc to revise" });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(to).toHaveValue("initial@example.test", { timeout: 3500 });
      await expect(card.getByRole("link", { name: "Example Deal" })).toHaveAttribute("href", `/deals?deal=${otherId}`);
      await to.fill(approvedRecipients.join(", "));
      await subject.fill("Partner subject");
      await body.fill("Partner body\n\nPlease keep this exact text.");
      concurrentEdit();
      await revise.click();
      await expect(card.getByRole("alert")).toContainText("draft changed");
      await expect(subject).toHaveValue("Partner subject");
      await expect(body).toHaveValue("Partner body\n\nPlease keep this exact text.");
      await expect(approve).toBeDisabled();
      assert.deepEqual(counts(), { submissions: 0, successors: 0 });
      await card.getByRole("button", { name: "Load latest draft" }).click();
      await expect(subject).toHaveValue("Partner subject");
      await revise.click();
      const composer = page.getByLabel("Question for Doc");
      await expect(composer).toBeFocused();
      await page.getByRole("checkbox", { name: "Subject" }).check();
      await composer.fill("Change only the subject.");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(page.getByText(/^Doc is working · /)).toBeVisible();
      await live.notice();
      await expect(subject).toHaveValue("Revised subject");
      await expect(to).toHaveValue(approvedRecipients.join(", "));
      await expect(body).toHaveValue("Partner body\n\nPlease keep this exact text.");
      assert.deepEqual(counts(), { submissions: 0, successors: 0 });
      assert.equal(requests.edits.length, 2);
      assert.deepEqual(requests.approvals, []);

      if (width === 390) {
        for (const control of [to, subject, body, approve, revise]) {
          assert.ok(((await control.boundingBox())?.height ?? 0) >= 44);
        }
      }
      await approve.click();
      await expect(card.getByRole("alert")).toContainText("couldn’t confirm");
      await card.getByRole("button", { name: "Check approval" }).click();
      const confirmed = card.getByRole("listitem").filter({ hasText: approvedRecipients[0] });
      const pending = card.getByRole("listitem").filter({ hasText: approvedRecipients[1] });
      const failed = card.getByRole("listitem").filter({ hasText: approvedRecipients[2] });
      await expect(confirmed.getByRole("link", { name: "Confirmed sent" })).toHaveAttribute(
        "href",
        `/deals?deal=${otherId}&tab=activity&email=${filedEmailId}`,
      );
      await expect(pending.getByText("Pending", { exact: true })).toBeVisible();
      await expect(failed.getByText("Failed", { exact: true })).toBeVisible();
      await expect(failed.getByText("Outlook was unavailable before submitting.")).toBeVisible();
      for (const [row, color] of [
        [confirmed, "--status-ok-ink"],
        [pending, "--accent-ink"],
        [failed, "--status-danger-ink"],
      ] as const) {
        const mark = row.locator("svg");
        await expect(mark).toBeVisible();
        assert.equal(
          await mark.evaluate((el, token) => {
            const sample = document.createElement("span");
            sample.style.color = `var(${token})`;
            el.parentElement?.append(sample);
            const matches = getComputedStyle(el).color === getComputedStyle(sample).color;
            sample.remove();
            return matches;
          }, color),
          true,
        );
      }
      await expect(confirmed.getByRole("button", { name: "Retry" })).toHaveCount(0);
      await expect(pending.getByRole("button", { name: "Retry" })).toHaveCount(0);
      const retry = failed.getByRole("button", { name: "Retry", exact: true });
      if (width === 390) assert.ok(((await retry.boundingBox())?.height ?? 0) >= 44);
      assert.deepEqual(counts(), { submissions: 3, successors: 0 });
      assert.deepEqual(requests.approvals[0], requests.approvals[1]);
      assert.partialDeepStrictEqual(requests.approvals[0], {
        version: 4,
        recipients: approvedRecipients,
        subject: "Revised subject",
        body: "Partner body\n\nPlease keep this exact text.",
      });
      await retry.click();
      await expect(card.getByRole("alert")).toContainText("couldn’t confirm");
      await failed.getByRole("button", { name: "Check retry" }).click();
      await expect(failed.getByText("Pending", { exact: true })).toBeVisible();
      await expect(failed.getByRole("button")).toHaveCount(0);
      await expect(confirmed.getByRole("link", { name: "Confirmed sent" })).toHaveAttribute(
        "href",
        `/deals?deal=${otherId}&tab=activity&email=${filedEmailId}`,
      );
      await expect(pending.getByText("Pending", { exact: true })).toBeVisible();
      assert.deepEqual(counts(), { submissions: 3, successors: 1 });
      assert.deepEqual(requests.retries[0], requests.retries[1]);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.equal(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
    });
  }
}

test("Doc email reload restores and replays an unconfirmed approval with the partner's edits", async (t) => {
  const { page, requests, counts } = await docEmailFixture(t, 1440, 900, "light", "approval");
  const card = page.getByRole("region", { name: "Email draft" });
  const to = card.getByLabel("To", { exact: true });
  const subject = card.getByLabel("Subject", { exact: true });
  const body = card.getByLabel("Body", { exact: true });
  await to.fill(approvedRecipients.join(", "));
  await subject.fill("Partner subject");
  await body.fill("Partner body\n\nPlease keep this exact text.");
  await card.getByRole("button", { name: "Approve and send" }).click();
  await expect(card.getByRole("alert")).toContainText("couldn’t confirm");
  assert.deepEqual(counts(), { submissions: 0, successors: 0 });

  await page.reload();
  await expect(to).toHaveValue(approvedRecipients.join(", "));
  await expect(subject).toHaveValue("Partner subject");
  await expect(body).toHaveValue("Partner body\n\nPlease keep this exact text.");
  await card.getByRole("button", { name: "Check approval" }).click();
  await expect(card.getByRole("link", { name: "Confirmed sent" })).toBeVisible();
  assert.equal(requests.approvals.length, 2);
  assert.deepEqual(requests.approvals[1], requests.approvals[0]);
  assert.partialDeepStrictEqual(requests.approvals[1], {
    version: 1,
    recipients: approvedRecipients,
    subject: "Partner subject",
    body: "Partner body\n\nPlease keep this exact text.",
  });
  assert.deepEqual(counts(), { submissions: 3, successors: 0 });
});

test("Doc email clears a recovered approval after the engine refuses its revision", async (t) => {
  const { page, requests, concurrentEdit } = await docEmailFixture(t, 1440, 900, "light", "approval");
  const card = page.getByRole("region", { name: "Email draft" });
  const subject = card.getByLabel("Subject", { exact: true });
  await subject.fill("Partner subject");
  await card.getByRole("button", { name: "Approve and send" }).click();
  await expect(card.getByRole("alert")).toContainText("couldn’t confirm");
  concurrentEdit();

  await page.reload();
  await card.getByRole("button", { name: "Check approval" }).click();
  await expect(card.getByRole("alert")).toContainText("draft changed");
  await expect(subject).toHaveValue("Partner subject");
  assert.deepEqual(requests.approvals[1], requests.approvals[0]);

  await page.reload();
  await expect(subject).toHaveValue("Subject saved in another tab");
  await expect(card.getByRole("button", { name: "Approve and send" })).toBeEnabled();
  await expect(card.getByRole("button", { name: "Check approval" })).toHaveCount(0);
});

test("Doc email reload replays the exact unconfirmed per-copy retry", async (t) => {
  const { page, requests, counts } = await docEmailFixture(t, 1440, 900, "light", "retry");
  const card = page.getByRole("region", { name: "Email draft" });
  const failed = card.getByRole("listitem").filter({ hasText: approvedRecipients[2] });
  await failed.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(card.getByRole("alert")).toContainText("couldn’t confirm");
  assert.deepEqual(counts(), { submissions: 0, successors: 0 });

  await page.reload();
  await failed.getByRole("button", { name: /^(Check retry|Retry)$/ }).click();
  await expect(failed.getByText("Pending", { exact: true })).toBeVisible();
  assert.equal(requests.retries.length, 2);
  assert.deepEqual(requests.retries[1], requests.retries[0]);
  assert.deepEqual(counts(), { submissions: 0, successors: 1 });
});

test("A read-only shared Doc copy has no private email draft or send controls", async (t) => {
  const requestedDrafts: string[] = [];
  const sharedTurn = { ...shareTurn, email_draft: { ...newEmailCard(), approved: true, copies: emailCopies(2) } };
  const { page, origin } = await docChatFixture(
    t,
    (request) => {
      const { pathname } = new URL(request.url);
      if (pathname.startsWith(emailDraftPath) || pathname === emailRetryPath) requestedDrafts.push(pathname);
      if (pathname === "/api/engine/doc/conversations") return Response.json({ conversations: [], next_before: null });
      if (pathname === "/api/engine/doc/shares") return Response.json({ shares: [{ share_id: shareId, created_at }] });
      if (pathname === sharedPath) return projectedCopy(currentShareToken, [sharedTurn]);
      return Response.json({}, { status: 404 });
    },
    () => "dell",
  );
  await page.goto(`${origin}/doc-chats?mode=live&share=${shareId}`);
  const copy = page.getByRole("region", { name: "Shared conversation" });
  await expect(copy).toBeVisible();
  await expect(copy.getByText("Example email", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Email draft" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Approve and send|Ask Doc to revise|Retry/ })).toHaveCount(0);
  await expect(page.getByText(approvedRecipients[0], { exact: true })).toHaveCount(0);
  assert.deepEqual(requestedDrafts, []);
  await expect(page.getByRole("button", { name: "Attach files" })).toHaveCount(0);
});

test("Doc action links open the exact turn, waiting question, or child job", async (t) => {
  const waiting = {
    ...queuedTurn,
    id: "00000000-0000-4000-8000-000000000081",
    position: 3,
    state: "waiting",
    question: "Check the example tour",
  };
  const childQuestion = { id: "00000000-0000-4000-8000-000000000082", text: "Which example market?" };
  const child = {
    id: "00000000-0000-4000-8000-000000000083",
    conversation_id: id,
    parent_turn_id: answered.id,
    lead_id: "00000000-0000-4000-8000-000000000084",
    queue_position: 2,
    prompt: "Review the example lead",
    state: "needs_answer",
    retry_of: null,
    question: childQuestion,
    result: null,
  };
  const otherChild = {
    ...child,
    id: "00000000-0000-4000-8000-000000000086",
    queue_position: 1,
    state: "ready",
    question: null,
    result: { text: "The other lead is ready.", href: "/leads" },
  };
  const latestAnswer = {
    ...answered,
    id: "00000000-0000-4000-8000-000000000085",
    position: 2,
    question: "Summarize the example tours",
    answer: { ...answered.answer, text: "Example tour details. ".repeat(200) },
  };
  const { page, origin } = await docChatFixture(
    t,
    (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/engine/doc/conversations")
        return Response.json({ conversations: [conversation], next_before: null });
      if (path === detailPath)
        return Response.json({
          conversation,
          turns: [answered, latestAnswer, waiting],
          child_jobs: [otherChild, child],
        });
      if (path === "/api/engine/doc/link") return Response.json({ status: "mac_off" });
      if (path === "/api/engine/doc/shares") return Response.json({ shares: [] });
      return new Response(null, { status: 404 });
    },
    undefined,
    { viewport: { width: 1440, height: 900 } },
  );
  const chat = `${origin}/doc-chats?mode=live&chat=${id}`;
  const link = `${chat}&turn=${answered.id}`;
  const conversationRegion = page.getByRole("region", { name: "Conversation" });

  await t.test("an earlier turn scrolls into view", async () => {
    const turn = conversationRegion.getByText(answered.question, { exact: true });
    await page.goto(chat);
    await expect(turn).toBeAttached();
    await expect(turn).not.toBeInViewport();
    await page.goto(link);
    await expect(turn).toBeInViewport({ timeout: 2000 });
  });

  await t.test("a waiting question takes focus over the parent turn", async () => {
    await page.goto(`${link}&question=${waiting.id}`);
    const question = conversationRegion.getByRole("listitem").filter({ hasText: waiting.question });
    await expect(question).toBeFocused({ timeout: 2000 });
  });

  await t.test("the child job opens and its answer input takes focus on open and reload", async () => {
    await page.goto(`${link}&child_job=${child.id}&question=${childQuestion.id}`);
    const job = page.getByRole("region", { name: "Job #2" });
    const answer = job.getByRole("textbox", { name: "Answer for Doc" });
    await expect(job.getByText(childQuestion.text)).toBeVisible({ timeout: 2000 });
    await expect(answer).toBeFocused();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(answer).toBeFocused();
    await expect(answer).toBeInViewport();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("link", { name: "New chat" }).click();
    await expect(page).toHaveURL(`${origin}/doc-chats?mode=live`);
  });
});

test("Lead jobs share one Doc chat with independent answers, retry, and cancel", async (t) => {
  const guid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const leads = Array.from({ length: 5 }, (_, i) => ({
    ref: { kind: "lead", id: guid(20 + i) },
    label: i < 2 ? "Example Dental" : `Example Lead ${i + 1}`,
    city: i === 0 ? "Example North" : "Example South",
  }));
  const enqueue = `${detailPath}/turns/${answeredTurn.id}/child-jobs`;
  const child = (job: string) => `/api/engine/doc/child-jobs/${job}`;
  const states = ["needs_answer", "ready", "working", "working", "queued"];
  const answer = { id: guid(40), text: "Which example market?" };
  const makeJob = ({ ref }: (typeof leads)[number], i: number, retry_of: string | null = null) => ({
    id: guid(30 + i),
    conversation_id: id,
    parent_turn_id: answeredTurn.id,
    lead_id: ref.id,
    queue_position: i + 1,
    prompt: "Review this lead",
    state: states[i],
    retry_of,
    question: i === 0 ? answer : null,
    result: i === 1 ? { text: "The southern example result.", href: child(guid(31)) } : null,
  });
  const jobs = leads.map((lead, i) => makeJob(lead, i));
  let enqueued = false;
  let ordinary = false;
  let retryLost = true;
  const retries: unknown[] = [];
  const { page, origin } = await docChatFixture(t, async (request) => {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path === "/api/engine/doc/shares") return Response.json({ shares: [] });
    if (path === "/api/engine/home/today")
      return Response.json({
        ok: true,
        schema_version: "home-today.v1",
        today: "2026-01-01",
        viewer: "joe",
        meetings: { state: "empty", items: [] },
      });
    if (path === detailPath)
      return Response.json({
        conversation,
        child_jobs: enqueued ? jobs : [],
        turns: ordinary
          ? [answered, { ...queuedTurn, id: guid(45), position: 2, question: "Check ordinary chat" }]
          : [answered],
      });
    if (path === "/api/engine/doc/link") return Response.json({ status: "mac_off" });
    if (path === "/api/engine/doc/records") return Response.json({ records: leads });
    if (path === "/api/engine/doc/turns") {
      assert.equal((await request.json()).question, "Check ordinary chat");
      ordinary = true;
      return Response.json(
        {
          conversation_id: id,
          turn: { ...queuedTurn, id: guid(45), position: 2, question: "Check ordinary chat" },
        },
        { status: 202 },
      );
    }
    if (path === enqueue) {
      const batch = (await request.json()).jobs;
      assert.deepEqual(
        batch.map(({ lead_id, prompt }: { lead_id: string; prompt: string }) => ({ lead_id, prompt })),
        leads.map(({ ref }) => ({ lead_id: ref.id, prompt: "Review this lead" })),
      );
      assert.equal(new Set(batch.map(({ idempotency_key }: { idempotency_key: string }) => idempotency_key)).size, 5);
      enqueued = true;
      return Response.json({ child_jobs: jobs }, { status: 202 });
    }
    const [jobId, action] = path.split("/").slice(5);
    const job = jobs.find(({ id }) => id === jobId);
    if (job && !action) return Response.json(job);
    if (job && action === "answer") {
      assert.equal(job.id, guid(30));
      assert.deepEqual(await request.json(), { question_id: answer.id, answer: "North" });
      job.state = "queued";
      job.question = null;
      return Response.json(job, { status: 202 });
    }
    if (job && action === "retry") {
      assert.equal(job.id, guid(32));
      retries.push(await request.json());
      if (retryLost) {
        retryLost = false;
        jobs.push({ ...job, id: guid(35), state: "queued", queue_position: 6, retry_of: job.id });
        return new Response(null, { status: 503 });
      }
      return Response.json(jobs.at(-1), { status: 202 });
    }
    if (job && action === "cancel") {
      assert.equal(job.id, guid(34));
      assert.deepEqual(await request.json(), {});
      job.state = "cancelled";
      return Response.json(job);
    }
    return Response.json({}, { status: 404 });
  });
  const errors: string[] = [];
  await page.route("https://fonts.googleapis.com/**", (route) => route.fulfill({ contentType: "text/css", body: "" }));
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    if (response.status() === 404) errors.push(response.url());
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (message.location().url === `${origin}${child(guid(32))}/retry` && message.text().includes("503")) return;
    errors.push(message.text());
  });
  await page.addInitScript(() => {
    localStorage.setItem(
      "doctorcre.visual-preferences",
      JSON.stringify({
        theme: new URLSearchParams(location.search).get("fixtureTheme") ?? "light",
        walkthroughSeen: { joe: true },
      }),
    );
  });
  page.setDefaultTimeout(4000);
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await page.getByRole("button", { name: "Add lead jobs" }).click();
  const queue = page.getByRole("complementary", { name: "Lead jobs" });
  await queue.getByLabel("Instructions for each lead").fill("Review this lead");
  for (const [i, { label, city }] of leads.entries()) {
    await queue.getByRole("button", { name: "Pick a lead" }).click();
    await page.getByRole("searchbox", { name: "Find a lead" }).fill("Example");
    const button = page
      .getByRole("list", { name: "Matching records" })
      .getByRole("button", { name: new RegExp(`${label}.*${city}`) });
    await button.click();
    if (i === 4) await expect(queue.getByRole("button", { name: "Pick a lead" })).toBeDisabled();
  }
  await queue.getByRole("button", { name: "Queue lead jobs" }).click();
  const rows = queue.getByRole("list", { name: "Job queue" }).getByRole("listitem");
  await expect(rows).toHaveCount(5);
  for (const [index, status] of ["Needs answer", "Ready", "Working", "Working", "Queued"].entries()) {
    await expect(rows.nth(index)).toContainText(`#${index + 1}`);
    await expect(rows.nth(index)).toContainText(status);
    await expect(rows.nth(index).getByRole("link", { name: "Open lead" })).toHaveAttribute(
      "href",
      `/leads?lead=${leads[index]?.ref.id}`,
    );
  }
  await rows.nth(1).getByRole("button", { name: "View result" }).click();
  await expect(queue.getByText("The southern example result.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Conversation" }).getByText(answeredTurn.answer.text)).toBeVisible();
  await rows.nth(0).getByRole("button", { name: "Open question" }).click();
  await expect(queue.getByText(answer.text)).toBeVisible();
  await queue.getByRole("textbox", { name: "Answer for Doc" }).fill("North");
  await queue.getByRole("button", { name: "Send answer" }).click();
  await expect(rows.nth(0)).toContainText("Queued");

  const expiring = jobs[2];
  assert.ok(expiring);
  expiring.state = "failed";
  await live.notice(answeredTurn.id);
  await expect(rows.nth(2)).toContainText("Failed", { timeout: 2500 });

  const composer = page.getByRole("textbox", { name: "Question for Doc" });
  await composer.fill("Check ordinary chat");
  await composer.press("Meta+Enter");
  await expect(composer).toHaveValue("");
  await expect(composer).toBeFocused();
  await expect(page.getByText("Check ordinary chat", { exact: true })).toBeVisible();
  await rows.nth(2).getByRole("button", { name: "Retry" }).click();
  await expect(queue.getByRole("alert")).toContainText("Try again");
  await rows.nth(2).getByRole("button", { name: "Retry" }).click();
  await expect(rows).toHaveCount(6);
  assert.equal(retries.length, 2);
  assert.deepEqual(retries[0], retries[1]);
  await rows.nth(4).getByRole("button", { name: "Cancel" }).click();
  await expect(rows.nth(4)).toContainText("Cancelled");
  await expect(rows.nth(3)).toContainText("Working");
  await expect(page.getByText("Check ordinary chat", { exact: true })).toBeVisible();
  assert.equal(ordinary, true);

  for (const width of [1440, 1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"]) {
      await page.goto(`${origin}/doc-chats?mode=live&job=${guid(31)}&fixtureTheme=${theme}`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(queue.getByText("The southern example result.")).toBeVisible();
      await expect(
        page.getByRole("region", { name: "Conversation" }).getByText(answeredTurn.answer.text),
      ).toBeVisible();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.ok(await queue.evaluate((element) => element.scrollWidth <= element.clientWidth + 1));
      if (width === 390) {
        const actions = await queue.locator("button:visible, a:visible").all();
        for (const action of actions) {
          const box = await action.boundingBox();
          assert.ok(box && box.height >= 44 && box.width >= 44, (await action.textContent()) ?? "lead job action");
        }
      }
    }
  }
  assert.deepEqual(errors, []);
});

test("Cmd+Enter sends and focuses an empty Doc composer", async (t) => {
  const { page, origin } = await questionDraftFixture(t);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const composer = page.getByRole("textbox", { name: "Question for Doc" });
  await composer.fill("A shortcut question");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await composer.press("Meta+Enter");
  await expect(composer).toHaveValue("", { timeout: 2000 });
  await expect(composer).toBeFocused();
  await expect(page.getByText("A shortcut question", { exact: true })).toBeVisible();
});

test("Cmd+Enter waits until Doc link readiness enables Send", async (t) => {
  let sentCount = 0;
  let linkRequested = () => {};
  const linkPending = new Promise<void>((resolve) => {
    linkRequested = resolve;
  });
  let releaseLink = () => {};
  const linkGate = new Promise<void>((resolve) => {
    releaseLink = resolve;
  });
  t.after(() => releaseLink());
  const { page, origin } = await docChatFixture(t, async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path === `/api/engine/doc/conversations/${id}`) return Response.json({ conversation, turns: [] });
    if (path === "/api/engine/doc/link") {
      linkRequested();
      await linkGate;
      return Response.json({ status: "ready", backend: "claude" });
    }
    if (path === "/api/engine/doc/turns") {
      sentCount++;
      const { question: asked, idempotency_key } = await request.json();
      return Response.json({
        conversation_id: id,
        turn: { ...answeredTurn, id, question: asked, idempotency_key },
      });
    }
    return new Response(null, { status: 404 });
  });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const composer = page.getByRole("textbox", { name: "Question for Doc" });
  const send = page.getByRole("button", { name: "Send", exact: true });
  await composer.fill("A shortcut question");
  await linkPending;
  await expect(send).toBeDisabled();
  await composer.press("Meta+Enter");
  await expect(composer).toHaveValue("A shortcut question");
  assert.equal(sentCount, 0);

  releaseLink();
  await expect(send).toBeEnabled();
  await composer.press("Meta+Enter");
  await expect(composer).toHaveValue("", { timeout: 2000 });
  await expect(composer).toBeFocused();
  await expect(page.getByText("A shortcut question", { exact: true })).toBeVisible();
  assert.equal(sentCount, 1);
});

const areaSource = { label: "Example suite record", href: `/deals?deal=${id}` };
const tourSource = { label: "Example tour record", href: "/calendar?event=fixture-tour" };
const areaTable = {
  kind: "table",
  title: "Recorded suite areas",
  columns: ["Suite", "Area"],
  rows: [[{ text: "Suite A", source: areaSource }, { text: "2,400 sq ft" }]],
};
const areaChart = {
  kind: "chart",
  chart: "bar",
  title: "Area by suite",
  unit: "sqft",
  points: [{ label: "Suite A", value: 2400, sources: [areaSource] }],
};
const tourChart = {
  kind: "chart",
  chart: "line",
  title: "Tours by month",
  unit: null,
  points: [
    { label: "2026-10", value: 1, sources: [tourSource] },
    { label: "2026-11", value: 2, sources: [tourSource, areaSource] },
  ],
};
const visualDiagrams = [
  {
    title: "Approval steps",
    mermaid:
      'flowchart TD\n%% review\nsubgraph Work[Work plan]\n direction LR\nA("Compare terms") -->|Ready| B[[Review lease]];\nend\nWork -.-> C{Sign lease}',
    labels: ["Work plan", "Compare terms", "Ready", "Review lease", "Sign lease"],
  },
  {
    title: "Suite choice",
    mermaid: "flowchart LR\nA[Compare suites] --> B[Choose suite] ==> C[Schedule tour]",
    labels: ["Compare suites", "Choose suite", "Schedule tour"],
  },
  {
    title: "Recorded sequence",
    mermaid: "timeline\ntitle Lease work\nsection First steps\n2026 : Review lease : Request draft\n  : Plan tour",
    labels: ["Lease work", "First steps", "2026", "Review lease", "Request draft", "Plan tour"],
  },
].map((diagram) => ({ kind: "diagram", ...diagram, sources: [tourSource] }));
const wrappedDiagram = {
  kind: "diagram",
  title: "Lease package flow",
  mermaid:
    "flowchart TD\nA[Review lease package] -->|Close when document review confirms all required lease terms and dates| B[Send the lease package]",
  sources: [tourSource],
};
const blockedDiagram = {
  kind: "diagram",
  title: "Blocked content",
  mermaid: 'flowchart TD\nA[Review lease]\nclick A "/calendar"',
  sources: [tourSource],
};
const brokenDiagram = {
  kind: "diagram",
  title: "Incomplete flow",
  mermaid: "flowchart TD\nA[Review lease] -->",
  sources: [tourSource],
};
const cyclicDiagrams = ["TD", "LR"].map((direction) => ({
  kind: "diagram",
  title: `Cyclic lease review (${direction})`,
  mermaid: `flowchart ${direction}
A[Step A] --> B[Step B] --> C[Step C] --> D[Step D] --> E[Step E]
A -->|Alpha review needs the example lease before sending| E
B -->|Bravo review needs the example lease before sending| D
E --> A`,
  sources: [tourSource],
}));

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  for (const theme of ["light", "dark"]) {
    test(`Doc shows sourced visuals and restores them from history at ${viewport.width}px in ${theme}`, async (t) => {
      const hasTouch = viewport.width === 390;
      const turn = {
        ...answeredTurn,
        idempotency_key: id,
        answer: { ...answeredTurn.answer, visuals: [areaTable, areaChart, tourChart] },
      };
      const savedTurns = [
        turn,
        {
          ...turn,
          id: "00000000-0000-4000-8000-000000000003",
          position: 2,
          answer: {
            ...answeredTurn.answer,
            text: "Here are the recorded steps.",
            visuals: visualDiagrams.map(({ labels, ...diagram }) => diagram),
          },
        },
        {
          ...turn,
          id: "00000000-0000-4000-8000-000000000004",
          position: 3,
          answer: {
            ...answeredTurn.answer,
            text: "The source record is still available.",
            visuals: [blockedDiagram, brokenDiagram, wrappedDiagram],
          },
        },
        {
          ...turn,
          id: "00000000-0000-4000-8000-000000000005",
          position: 4,
          answer: { ...answeredTurn.answer, text: "Here are the review cycles.", visuals: cyclicDiagrams },
        },
      ];
      let hasAsked = false;
      const { page, origin } = await docChatFixture(
        t,
        async (request) => {
          switch (new URL(request.url).pathname) {
            case "/api/engine/doc/turns":
              hasAsked = true;
              return Response.json({
                conversation_id: id,
                turn: { ...turn, idempotency_key: (await request.json()).idempotency_key },
              });
            case "/api/engine/doc/conversations":
              return Response.json({ conversations: hasAsked ? [conversation] : [], next_before: null });
            case detailPath:
              return Response.json({ conversation, turns: savedTurns });
            default:
              return new Response(null, { status: 404 });
          }
        },
        undefined,
        { viewport, hasTouch },
      );
      const pageErrors: Error[] = [];
      page.on("pageerror", (error) => pageErrors.push(error));
      const violations: string[] = [];
      await page.exposeFunction("recordDiagramCspViolation", (directive: string) => violations.push(directive));
      await page.addInitScript((theme) => {
        document.addEventListener("securitypolicyviolation", (event) => {
          Reflect.get(window, "recordDiagramCspViolation")(event.effectiveDirective);
        });
        localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
      }, theme);

      const verifyCharts = async (reopened: boolean) => {
        const answer = page.getByText(turn.answer.text, { exact: true });
        await expect(answer).toBeVisible();
        const visuals = page.getByRole("heading", { level: 3 });
        await expect(visuals).toHaveText([
          areaTable.title,
          areaChart.title,
          tourChart.title,
          ...(reopened
            ? [
                ...visualDiagrams.map(({ title }) => title),
                blockedDiagram.title,
                brokenDiagram.title,
                wrappedDiagram.title,
                ...cyclicDiagrams.map(({ title }) => title),
              ]
            : []),
        ]);
        const table = page.getByRole("region", { name: areaTable.title });
        const suite = table.getByRole("link", { name: "Suite A" });
        await expect(suite).toHaveAttribute("href", areaSource.href);
        await expect(suite).toHaveAttribute("title", areaSource.label);
        await expect(table.getByRole("cell", { name: "2,400 sq ft" }).getByRole("link")).toHaveCount(0);

        for (const [chart, label, value, citation] of [
          [areaChart, "Suite A", "2,400 sq ft", areaSource],
          [tourChart, "2026-11", "2", tourSource],
        ] as const) {
          const region = page.getByRole("region", { name: chart.title });
          const mark = region.getByRole("button", { name: label, exact: true });
          const selection = region.getByRole("region", { name: "Selected point" });
          await expect(selection).toHaveCount(0);
          if (hasTouch) await mark.tap();
          else await mark.hover();
          await expect(selection).toContainText(`${label} ${value}`);
          await expect(selection.getByRole("link", { name: citation.label })).toHaveAttribute("href", citation.href);
          if (!hasTouch) await selection.getByRole("link", { name: citation.label }).hover();
          await expect(selection).toContainText(`${label} ${value}`);
        }
      };

      const navigation = await page.goto(`${origin}/doc-chats?mode=live`);
      assert.match(navigation?.headers()["content-security-policy"] ?? "", /style-src 'self'(?: |;|$)/);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.getByLabel("Question for Doc").fill(question);
      const send = page.getByRole("button", { name: "Send", exact: true });
      if (hasTouch) await send.tap();
      else await send.click();
      await verifyCharts(false);

      await page.goto(`${origin}/doc-chats?mode=live`);
      if (hasTouch) await page.getByRole("button", { name: "Recent chats", exact: true }).click();
      await page.getByRole("link", { name: question }).click();
      await verifyCharts(true);
      const line = page.getByRole("region", { name: tourChart.title });
      await line.getByRole("button", { name: "2026-10", exact: true }).press("Space");
      const selection = line.getByRole("region", { name: "Selected point" });
      await expect(selection).toContainText("2026-10 1");
      await expect(selection.getByRole("link")).toHaveAttribute("href", tourSource.href);
      await expect(page.getByText("Here are the recorded steps.", { exact: true })).toBeVisible();
      for (const diagram of visualDiagrams) {
        const region = page.getByRole("region", { name: diagram.title });
        const image = region.getByRole("img", { name: diagram.title });
        await expect(image).toBeVisible();
        for (const label of diagram.labels) await expect(image.getByText(label, { exact: true })).toBeVisible();
        await expect(image.getByText("Work", { exact: true })).toHaveCount(0);
        await expect(region.locator("pre")).toHaveText(diagram.mermaid, { useInnerText: true });
        await expect(region.getByRole("link", { name: tourSource.label })).toHaveAttribute("href", tourSource.href);
      }
      const wrapped = page.getByRole("img", { name: wrappedDiagram.title });
      await expect(wrapped.locator("tspan").filter({ hasText: /^Close when/ })).toBeVisible();
      for (const { title } of cyclicDiagrams) {
        const cycle = page.getByRole("img", { name: title });
        await expect(cycle.locator(".doc-chat__diagram-edge-label > rect")).toHaveCount(2);
      }
      const wide = page.getByRole("region", { name: "Suite choice diagram", exact: true });
      const scrolls = await wide.evaluate((element) => element.scrollWidth > element.clientWidth);
      assert.equal(scrolls, viewport.width === 390);
      for (const diagram of [blockedDiagram, brokenDiagram]) {
        const region = page.getByRole("region", { name: diagram.title });
        assert.equal(await region.locator("pre").textContent(), diagram.mermaid);
        await expect(region.getByRole("img")).toHaveCount(0);
        await expect(region.getByRole("link", { name: tourSource.label })).toHaveAttribute("href", tourSource.href);
      }
      await expect(page.getByText("The source record is still available.", { exact: true })).toBeVisible();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.equal(violations.length, 0, [...new Set(violations)].join(", "));
      await expect(
        page.locator("svg.doc-chat__diagram[style], svg.doc-chat__diagram [style], svg.doc-chat__diagram style"),
      ).toHaveCount(0);
      assert.deepEqual(pageErrors, []);
      await page.route(`${origin}${tourSource.href}`, (route) => route.fulfill({ body: "Example tour" }));
      await selection.getByRole("link", { name: tourSource.label }).click();
      await expect(page).toHaveURL(`${origin}${tourSource.href}`);
    });
  }
}

for (const kind of ["website_preview", "website_publish", "loi_comparison"] as const) {
  test(`Doc skill result opens and confirms the exact ${kind} artifact`, async (t) => {
    const deal_id = "00000000-0000-4000-8000-000000000071";
    const document_id = "00000000-0000-4000-8000-000000000072";
    const html =
      '<!doctype html><style>h1{color:rgb(18,52,86)}</style><h1>Example private website</h1><img src="/preview-external-image">';
    const sha256 = createHash("sha256")
      .update(kind === "loi_comparison" ? "Example workbook" : html)
      .digest("hex");
    const preview_href = `/api/engine/doc/turns/${answeredTurn.id}/skill-artifact/${sha256}`;
    const open_href = `/api/engine/deals/${deal_id}/client-website/open`;
    const href = `/api/engine/documents/${document_id}`;
    const slug = "example-dental";
    const password = "fixture-preview-password";
    const name = "Example LOI comparison.xlsx";
    const artifact = {
      kind,
      deal_id,
      sha256,
      preview_href,
      ...(kind === "website_publish" && { slug }),
      ...(kind === "loi_comparison" && { name, document_kind: "loi_comparison" }),
    };
    const result =
      kind === "website_publish"
        ? { kind, deal_id, client_portal_url: `https://example.com/${slug}`, open_href }
        : { kind, deal_id, document_id, href };
    let saved = false;
    let viewed = false;
    let opened = false;
    const failedPreviews =
      kind === "website_publish"
        ? [
            new Response(html, { status: 500, headers: { "content-type": "text/html" } }),
            new Response("<h1>Preview unavailable</h1>", { headers: { "content-type": "text/html" } }),
            new Response(html, { headers: { "content-type": "text/plain" } }),
          ]
        : [];
    const grantUrl = `https://example.com/${slug}/?grant=${document_id}`;
    const { page, origin } = await docChatFixture(t, async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({
            conversation,
            turns: [
              {
                ...answeredTurn,
                idempotency_key: document_id,
                answer: {
                  ...answeredTurn.answer,
                  proposal: kind === "website_preview" ? null : artifact,
                  ...(kind === "website_preview" && { artifact }),
                },
                confirmation: saved ? result : null,
              },
            ],
          });
        case preview_href: {
          const failure = failedPreviews.shift();
          if (failure) return failure;
          viewed = true;
          return kind === "loi_comparison"
            ? new Response("Example workbook", {
                headers: { "content-disposition": `attachment; filename="${name}"` },
              })
            : new Response(html, {
                headers: {
                  "content-type": "text/html",
                  "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
                },
              });
        }
        case href:
          return new Response("Filed example workbook", {
            headers: { "content-disposition": `attachment; filename="${name}"` },
          });
        case confirmationPath: {
          assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
          assert.equal(request.method, "POST");
          assert.ok(viewed);
          const command = await request.json();
          assert.match(command.idempotency_key, /^[\da-f-]{36}$/);
          assert.deepEqual(command.edits, {
            kind,
            deal_id,
            sha256,
            ...(kind === "website_publish" && { slug, password }),
          });
          saved = true;
          return Response.json({ result });
        }
        default:
          return Response.json({}, { status: 404 });
      }
    });
    await page.route(`${origin}${open_href}`, (route) => {
      assert.equal(route.request().method(), "POST");
      assert.equal(route.request().headers()["x-carr-csrf"], "joe-test");
      opened = true;
      return route.fulfill({
        json: { url: grantUrl },
        headers: { "x-doctorcre-client-website-origin": "https://example.com" },
      });
    });
    await page.context().route(grantUrl, (route) => route.fulfill({ body: "Published example website" }));
    let fetchedExternalImage = false;
    await page.route(`${origin}/preview-external-image`, (route) => {
      fetchedExternalImage = true;
      return route.fulfill({ status: 204 });
    });
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    const workbook = kind === "loi_comparison";
    const approve = page.getByRole("button", { name: workbook ? "File comparison" : "Publish", exact: true });
    if (workbook) {
      await expect(approve).toBeDisabled();
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("button", { name: "Open comparison workbook" }).click(),
      ]);
      assert.equal(download.suggestedFilename(), name);
    } else {
      if (kind === "website_publish") {
        await page.getByLabel("Website password").fill(password);
        await expect(approve).toBeDisabled();
      }
      await page.getByRole("button", { name: "Open website preview" }).click({ timeout: 5000 });
      if (kind === "website_publish") {
        const retry = page.getByRole("button", { name: "Retry", exact: true });
        for (let attempt = 0; attempt < 3; attempt++) {
          await expect(page.getByRole("alert").filter({ hasText: "Could not open the website preview" })).toBeVisible();
          await expect(retry).toBeVisible();
          await expect(approve).toBeDisabled();
          await expect(page.getByTitle("Private website preview")).toHaveCount(0);
          const response = page.waitForResponse((response) => new URL(response.url()).pathname === preview_href);
          await retry.click();
          await response;
        }
      }
      await expect(page.getByTitle("Private website preview")).toHaveAttribute("sandbox", "");
      const heading = page.frameLocator('iframe[title="Private website preview"]').getByRole("heading", {
        name: "Example private website",
      });
      await expect(heading).toBeVisible();
      await expect(heading).toHaveCSS("color", "rgb(18, 52, 86)");
      assert.equal(fetchedExternalImage, false);
      if (kind === "website_preview") {
        await expect(approve).toHaveCount(0);
        return;
      }
      await expect(approve).toBeEnabled();
    }
    if (workbook) {
      const [filed] = await Promise.all([page.waitForEvent("download"), approve.click()]);
      assert.equal(filed.suggestedFilename(), name);
      const receipt = page.getByRole("link", { name: "Open filed comparison" });
      await expect(receipt).toHaveAttribute("href", href);
      await page.reload();
      await expect(receipt).toHaveAttribute("href", href);
    } else {
      await approve.click();
      const receipt = page.getByRole("button", { name: "Open published website" });
      await expect(receipt).toBeVisible();
      await page.reload();
      const [popup] = await Promise.all([page.waitForEvent("popup"), receipt.click()]);
      await popup.getByText("Published example website").waitFor();
      await popup.close();
      assert.equal(opened, true);
    }
    await expect(approve).toHaveCount(0);
  });
}
