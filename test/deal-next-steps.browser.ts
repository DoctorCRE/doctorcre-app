import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import worker from "../src/worker.js";
import { chromium } from "./browser-harness.mjs";
import {
  stepItemProgressFixture,
  verifyStepEnded,
  verifyStepItemLayout,
  verifyStepItemSaves,
} from "./step-item-progress-fixture.ts";

const shots = "out/test-artifacts/deal-next-steps";
await mkdir(shots, { recursive: true });
const dealId = "00000000-0000-4000-8000-00000000d160";
const stepId = "00000000-0000-4000-8000-00000000a101";
const successorId = "00000000-0000-4000-8000-00000000a102";
const secondStepId = "00000000-0000-4000-8000-00000000a103";
const firstPacketInstruction = "Prepare the sample packet for the broker";
const secondPacketInstruction = "Prepare the sample packet for the inspector";
const suggestionId = "00000000-0000-4000-8000-00000000b101";
const filingId = "00000000-0000-4000-8000-00000000b102";
const workflow = {
  proposal_id: "00000000-0000-4000-8000-00000000b103",
  what: "Live terms comparison and counters",
  evidence: "From the checklist · Live terms comparison and counters is next in Negotiating",
  due_on: "2026-12-03",
};
const secondSuggestionId = "00000000-0000-4000-8000-00000000b104";
const emailId = "00000000-0000-4000-8000-00000000e101";
const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
const body = [
  "Thanks for the two offers. Example Row is still our first choice.",
  "One thing before we answer. Our lender cannot fund until late February. Can the rent start move to March?",
  "Best,\nMorgan Example",
].join("\n\n");
const folded =
  "Example Dental | 555-010-0199 | morgan@example.test\n\nFrom: Joe <joe@example.test>\nSent: Monday\nSubject: Offers";

async function openDeal(
  t: TestContext,
  viewport: { width: number; height: number },
  theme: "light" | "dark",
  {
    holdEmail = false,
    workflowWith,
    secondEmail = false,
    at = "2026-11-25T17:00:00Z",
    progress,
    secondProgress,
    repeat = false,
    attention = false,
    handoff = false,
  }: {
    holdEmail?: boolean;
    workflowWith?: "filing" | "email" | "open";
    secondEmail?: boolean;
    at?: string;
    progress?: ReturnType<typeof stepItemProgressFixture>;
    secondProgress?: ReturnType<typeof stepItemProgressFixture>;
    repeat?: boolean;
    attention?: boolean;
    handoff?: boolean;
  } = {},
) {
  const successor = repeat ? stepItemProgressFixture(successorId, 81) : undefined;
  const checklists = new Map([
    [stepId, progress],
    [secondStepId, secondProgress],
    [successorId, successor],
  ]);
  const writes: [string, unknown][] = [];
  let handedOff = false;
  const recipientId = "00000000-0000-4000-8000-00000000a104";
  const emailReads: string[] = [];
  let releaseEmail = () => {};
  const emailHeld = holdEmail ? new Promise<void>((resolve) => (releaseEmail = resolve)) : Promise.resolve();
  const email = {
    activity_id: emailId,
    sender_name: "Morgan Example",
    subject: "Offers",
    happened_at: "2026-11-24T15:12:00Z",
    summary: "The client asks whether rent can start in March.",
  };
  const overlappingEmail = workflowWith === "email" || workflowWith === "open";
  let suggestions = [
    {
      proposal_id: suggestionId,
      kind: "next_step",
      title: overlappingEmail ? "Review Morgan's request" : "Ask the landlord whether rent can start in March",
      what: overlappingEmail
        ? " Live terms comparison   and counters "
        : "Ask the landlord whether rent can start in March",
      owner: "dell",
      due_on: "2026-11-27",
      email,
    },
    { proposal_id: filingId, kind: "file_to_deal", title: "File Morgan's email", email },
  ];
  const otherEmail = {
    activity_id: "00000000-0000-4000-8000-00000000e102",
    sender_name: "Taylor Example",
    subject: "Revised offer",
    happened_at: "2026-11-25T15:12:00Z",
    summary: "The broker sent a revised offer.",
  };
  if (secondEmail)
    suggestions.push({
      proposal_id: secondSuggestionId,
      kind: "next_step",
      title: "Review Taylor's request",
      what: "LIVE  TERMS COMPARISON AND COUNTERS",
      owner: "joe",
      due_on: "2026-12-04",
      email: otherEmail,
    });
  let steps: {
    id: string;
    owner: string;
    description: string;
    due_on: string | null;
    status: string;
    change_id: number;
    set_on: string;
    title?: string;
    display_title?: string;
    display_instruction?: string;
    repeat_cadence?: string;
  }[] = [
    {
      id: stepId,
      owner: "dell",
      description: secondProgress ? firstPacketInstruction : "Call the landlord's broker about the counter",
      due_on: "2026-11-24",
      status: "open",
      change_id: 3,
      set_on: "2026-11-18",
      ...(successor ? { repeat_cadence: "every_week" } : progress && { title: "Sample packet" }),
      ...(secondProgress && { display_title: "Sample packet", display_instruction: firstPacketInstruction }),
    },
  ];
  if (secondProgress) {
    steps = [
      ...steps,
      {
        id: secondStepId,
        owner: "joe",
        description: secondPacketInstruction,
        due_on: "2026-11-27",
        status: "open",
        change_id: secondProgress.version,
        set_on: "2026-11-18",
        title: "Sample packet",
        display_title: "Sample packet",
        display_instruction: secondPacketInstruction,
      },
    ];
  }
  let workflowSuggestions = workflowWith ? [workflow] : [];
  if (workflowWith === "open") steps = steps.map((step) => ({ ...step, description: workflow.what }));
  else if (workflowWith) steps = [];
  if (workflowWith === "filing") suggestions = suggestions.filter(({ kind }) => kind === "file_to_deal");
  const deal = () => ({
    id: dealId,
    deal_id: dealId,
    name: "Example Harbor Dental, second office",
    client_name: "Example Harbor Dental",
    phase: "negotiating",
    owner: "joe",
    seen: 4 + writes.length,
    kind: "lease",
    next_deal_saves: true,
    next_actions: steps
      .filter((step) => !checklists.get(step.id)?.ended)
      .map((step) => {
        const checklist = checklists.get(step.id);
        return checklist ? { ...step, ...checklist.read(), change_id: checklist.version } : step;
      }),
    critical_dates: [],
    vendors: [],
    ...(attention && {
      proposal_ball_holders: suggestions
        .filter((row) => row.proposal_id === suggestionId)
        .map((row) => ({
          proposal_id: row.proposal_id,
          user_id: handedOff ? recipientId : stepId,
          display_name: handedOff ? "Other partner" : "Sample partner",
          routing_revision: handedOff ? "2" : "1",
        }))
        .concat(
          handedOff
            ? [
                {
                  proposal_id: secondSuggestionId,
                  user_id: recipientId,
                  display_name: "Other partner",
                  routing_revision: "2",
                },
              ]
            : [],
        ),
    }),
    email_follow_ups: attention
      ? suggestions
          .filter((row) => !handedOff || row.proposal_id !== suggestionId)
          .map((row) =>
            row.proposal_id === suggestionId ? { ...row, ball_user_id: stepId, routing_revision: "1" } : row,
          )
      : suggestions,
    ...(workflowWith ? { workflow_suggestions: workflowSuggestions } : {}),
    correspondence: [],
    documents: [],
  });
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "staging",
    ENGINE_ROUTING: { get: async () => "on" },
    CARR: { fetch: async () => Response.json(session) },
    ENGINE: {
      fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (path === "/auth/session") return Response.json(session);
        if (path === "/api/engine/preferences")
          return Response.json({
            time_zone: "America/Chicago",
            quiet_from: null,
            quiet_until: null,
            push_to_device: false,
            base_version: 0,
            sweep_times: ["08:00"],
          });
        if (path === "/api/engine/updates/count") return Response.json({ unread_count: 0 });
        if (path === "/api/engine/updates/changes") return Response.json({ changes: [] });
        if (path === "/api/engine/updates") {
          const proposal_id = workflow.proposal_id;
          const open_url = `/api/engine/proposals/${proposal_id}`;
          const target = { kind: "deal", id: dealId };
          const updates =
            workflowWith && new URL(request.url).searchParams.get("attention_tier") === "1"
              ? [
                  {
                    source_id: successorId,
                    proposal_id,
                    open_url,
                    title: "Sample workflow handoff",
                    unseen: true,
                    activity_at: "2026-11-24T15:12:00Z",
                    kind: "partner_ask",
                    partner_ask: {
                      id: successorId,
                      target,
                      first_read_at: null,
                      source: { kind: "proposal", proposal_id },
                      destination: { target, proposal_id, open_url },
                    },
                  },
                ]
              : [];
          return Response.json({ updates, unread_count: updates.length });
        }
        if (handoff && path === "/api/engine/deals/step-owners")
          return Response.json([
            { owner_party_id: stepId, slug: "joe", label: "Sample partner" },
            { owner_party_id: recipientId, slug: "dell", label: "Other partner" },
          ]);
        if (handoff && path === "/api/engine/home/handoff" && request.method === "POST") {
          assert.equal(request.headers.get("x-carr-csrf"), session.csrf_token);
          const { idempotency_key, ...body } = await request.json();
          assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
          writes.push([path, body]);
          handedOff = true;
          return Response.json({
            ok: true,
            proposal_id: suggestionId,
            ball_user_id: recipientId,
            partner_ask_id: successorId,
            routing_revision: "2",
          });
        }
        const decided = /^\/api\/engine\/proposals\/([^/]+)\/decision$/.exec(path);
        if (request.method === "POST" && decided) {
          const { idempotency_key: _key, ...decision } = await request.json();
          writes.push([path, decision]);
          suggestions = suggestions.filter((row) => row.proposal_id !== decided[1]);
          workflowSuggestions = workflowSuggestions.filter((row) => row.proposal_id !== decided[1]);
          if (decided[1] === workflow.proposal_id && decision.decision === "accept") {
            steps = [
              {
                id: workflow.proposal_id,
                owner: "joe",
                description: decision.edits.what,
                due_on: decision.edits.due_on,
                status: "open",
                change_id: 5,
                set_on: "2026-11-25",
              },
            ];
          }
          return Response.json({
            proposal_id: decided[1],
            status: decision.decision === "accept" ? "accepted" : "dismissed",
          });
        }
        if (request.method === "POST" && path === "/api/engine/next-steps") {
          const { idempotency_key: _key, ...step } = await request.json();
          writes.push([path, step]);
          return Response.json({ next_step_id: stepId, change_id: 6 });
        }
        if (request.method === "POST" && path === `/api/engine/deals/${dealId}/critical-dates`) {
          const { idempotency_key: _key, ...date } = await request.json();
          writes.push([path, date]);
          return Response.json({ critical_date_id: stepId, status: "open" });
        }
        const checklist = [...checklists.values()].find((fixture) => fixture && path.startsWith(fixture.path));
        if (request.method === "POST" && checklist && path.endsWith("/progress")) {
          return checklist.save(path.split("/").at(-2) ?? "", await request.json());
        }
        if (request.method === "POST" && path === `/api/engine/next-steps/${stepId}/end`) {
          const { idempotency_key: _key, ...end } = await request.json();
          writes.push([path, end]);
          steps = successor ? steps.map((step) => ({ ...step, id: successorId, due_on: "2026-12-01" })) : [];
          return Response.json({
            next_step_id: stepId,
            status: "done",
            change_id: (progress?.version ?? 3) + 1,
            ...(successor && { successor: { next_step_id: successorId, due_on: "2026-12-01" } }),
          });
        }
        if (path === `/api/engine/proposals/${secondSuggestionId}`) {
          emailReads.push(path);
          return Response.json({
            thread: [{ ...otherEmail, body: "I attached the revised offer for your review." }],
            source_activity: { subject: otherEmail.subject },
          });
        }
        if (
          path === `/api/engine/proposals/${suggestionId}` ||
          path === `/api/engine/proposals/${filingId}` ||
          path === `/api/engine/proposals/${workflow.proposal_id}`
        ) {
          emailReads.push(path);
          await emailHeld;
          return Response.json({
            ...(path.endsWith(workflow.proposal_id) && {
              proposal_id: workflow.proposal_id,
              kind: "workflow_step",
              deal_id: dealId,
            }),
            thread: [
              { activity_id: emailId, happened_at: email.happened_at, sender_name: email.sender_name, body, folded },
            ],
            source_activity: { subject: email.subject },
            ...(attention &&
              path.endsWith(suggestionId) && {
                proposal_id: suggestionId,
                ball_user_id: stepId,
                routing_revision: "1",
                partner_ask_id: successorId,
              }),
          });
        }
        if (path === `/api/engine/deals/${dealId}`) return Response.json(deal());
        if (path === "/api/engine/deals")
          return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [deal()] });
        return Response.json({ error: "not_found" }, { status: 404 });
      },
    },
  };
  const signedIn = handoff ? { PARTNER_SIGN_IN: "engine" as const, PARTNER_APP: env.ENGINE } : {};
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      ...signedIn,
      ...(handoff && { WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true" as const }),
      CARR: { fetch: async () => Response.json(session) },
      ENGINE_ROUTING: { get: async () => "on" },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport, hasTouch: Boolean(progress && viewport.width === 390) });
  t.after(async () => {
    releaseEmail();
    try {
      await page.unrouteAll({ behavior: "ignoreErrors" });
    } finally {
      await browser.close();
    }
  });
  await page.addInitScript(
    (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
    theme,
  );
  await page.clock.setFixedTime(new Date(at));
  await page.route(/\/(mcp|api\/engine\/.*)$/, async (route) => {
    const request = route.request();
    const posted = request.postData();
    const reply = await worker.fetch(
      new Request(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
        ...(posted === null ? {} : { body: posted }),
      }),
      { ...env, ...signedIn },
    );
    await route.fulfill({
      status: reply.status,
      headers: Object.fromEntries(reply.headers),
      body: Buffer.from(await reply.arrayBuffer()),
    });
  });
  await page.goto(`${server.origin}/deals?mode=live&deal=${dealId}`);
  const tile = page.getByRole("region", { name: "Next steps", exact: true });
  if (!holdEmail)
    await tile.getByText("Our lender cannot fund until late February", { exact: false }).first().waitFor();
  return {
    page,
    tile,
    writes,
    emailReads,
    releaseEmail,
    successor,
    resolveFiling: () => {
      suggestions = suggestions.filter((row) => row.proposal_id !== filingId);
    },
  };
}

for (const [width, height] of [
  [1440, 772],
  [1280, 640],
  [500, 900],
] as const)
  for (const scheme of ["light", "dark"] as const)
    test(`Next steps lists open and suggested steps with the stored email at ${width} ${scheme}`, async (t) => {
      const { page, tile } = await openDeal(t, { width, height }, scheme);
      await tile.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await page.screenshot({ path: `${shots}/next-steps-${width}-${scheme}.png` });
      assert.deepEqual(
        await tile.getByRole("heading").allTextContents(),
        ["Next steps", "Open", "Suggested", "Ask the landlord whether rent can start in March", "File Morgan's email"],
        "one tile, open then suggested",
      );
      assert.equal(await page.getByText("Email follow-ups", { exact: true }).count(), 0, "no Email follow-ups heading");
      const open = tile.getByRole("list", { name: "Open steps" });
      await open.getByText("Dell · Due Tue, Nov 24, 2026 · 1 day late", { exact: false }).waitFor();
      const suggestion = tile.getByRole("listitem", { name: "Ask the landlord whether rent can start in March" });
      await suggestion.getByText("From Morgan's email, Tue, Nov 24 · For Dell · Due", { exact: false }).waitFor();
      assert.deepEqual(await suggestion.getByRole("button").allTextContents(), ["Accept", "Edit", "Dismiss"]);
      const mail = suggestion.locator(".deal-suggestion-email");
      assert.deepEqual(await mail.locator("p").allTextContents(), [
        "From Morgan · Tue, Nov 24, 9:12 AM",
        "Thanks for the two offers. Example Row is still our first choice.",
        "One thing before we answer. Our lender cannot fund until late February. Can the rent start move to March?",
        "Best,\nMorgan Example",
      ]);
      assert.doesNotMatch(
        (await tile.textContent()) ?? "",
        /555-010|Sent: Monday|@example\.test/,
        "no signature or quoted history",
      );
      const filing = tile.getByRole("listitem", { name: "File Morgan's email" });
      assert.equal(await filing.locator(".deal-suggestion-email").count(), 0, "an email shows once");
      assert.deepEqual(await filing.getByRole("button").allTextContents(), ["Accept", "Dismiss"], "only a step edits");
      const addStep = await tile.getByText("Add step", { exact: true }).boundingBox();
      const heading = await tile.getByRole("heading", { name: "Next steps" }).boundingBox();
      assert.ok(addStep && heading && Math.abs(addStep.y - heading.y) <= 12, "Add step sits in the tile's corner");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 0, "no sideways page scroll");
    });

test("Edit changes a suggestion's wording and date before Accept, and the circle marks a step done", async (t) => {
  const { tile, writes } = await openDeal(t, { width: 1440, height: 772 }, "dark");
  const suggestion = tile.getByRole("listitem", { name: "Ask the landlord whether rent can start in March" });
  assert.equal(await suggestion.getByLabel("Next step").isVisible(), false, "wording shows only after Edit");
  await suggestion.getByRole("button", { name: "Edit" }).click();
  await suggestion.getByLabel("Next step").fill("Ask the landlord about a March rent start");
  const quickDates = suggestion.getByRole("group", { name: "Quick dates" });
  assert.equal(await quickDates.count(), 1);
  await quickDates.getByRole("button", { name: "Next Monday" }).click();
  await suggestion.getByText("Monday, November 30, 2026", { exact: true }).waitFor();
  await suggestion.getByRole("button", { name: "Accept" }).click();
  await suggestion.waitFor({ state: "detached" });
  await tile.getByRole("listitem", { name: "File Morgan's email" }).getByRole("button", { name: "Dismiss" }).click();
  await tile.getByText("Suggested", { exact: true }).waitFor({ state: "detached" });
  await tile.getByRole("button", { name: "Done" }).click();
  await tile.getByText("No next step set.", { exact: true }).waitFor();
  assert.deepEqual(writes, [
    [
      `/api/engine/proposals/${suggestionId}/decision`,
      {
        decision: "accept",
        edits: { what: "Ask the landlord about a March rent start", due_on: "2026-11-30" },
      },
    ],
    [`/api/engine/proposals/${filingId}/decision`, { decision: "dismiss" }],
    [`/api/engine/next-steps/${stepId}/end`, { resolution: "done", base_version: 3 }],
  ]);
});

for (const [width, height] of [
  [1440, 772],
  [500, 900],
] as const)
  test(`Edit opens the wording across the row at ${width}, and Cancel or Escape put the suggestion back`, async (t) => {
    const { page, tile } = await openDeal(t, { width, height }, "light");
    const suggestion = tile.getByRole("listitem", { name: "Ask the landlord whether rent can start in March" });
    const titleBox = () =>
      suggestion.evaluate((element) => {
        const [row, title] = [element, element.querySelector("h3")].map((node) => node?.getBoundingClientRect());
        return row && title && [title.x - row.x, title.y - row.y, title.width, title.height];
      });
    const before = await titleBox();
    await suggestion.getByRole("button", { name: "Edit" }).click();
    const wording = suggestion.getByLabel("Next step");
    await suggestion.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: `${shots}/edit-${width}.png` });
    const [field, row] = [await wording.boundingBox(), await suggestion.boundingBox()];
    assert.ok(field && row && field.width >= row.width * 0.55, "the wording gets the row");
    assert.ok(
      await wording.evaluate((input: HTMLInputElement) => input.scrollWidth <= input.clientWidth),
      "wording not cut",
    );
    assert.deepEqual(await titleBox(), before, "the title stays put");
    assert.deepEqual(await suggestion.locator(".deal-suggestion-buttons").getByRole("button").allTextContents(), [
      "Accept",
      "Cancel",
      "Dismiss",
    ]);
    await wording.fill("Something else");
    await suggestion.getByRole("button", { name: "Cancel" }).click();
    assert.equal(await wording.isVisible(), false, "Cancel closes the editor");
    assert.deepEqual(await suggestion.getByRole("button").allTextContents(), ["Accept", "Edit", "Dismiss"]);
    await suggestion.getByRole("button", { name: "Edit" }).click();
    assert.equal(
      await wording.inputValue(),
      "Ask the landlord whether rent can start in March",
      "Cancel keeps the wording",
    );
    await wording.fill("Something else");
    await suggestion.getByLabel("Due date").fill("2026-12-04");
    await wording.press("Escape");
    assert.equal(await wording.isVisible(), false, "Escape closes the editor");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Edit", "focus returns to Edit");
    await suggestion.getByRole("button", { name: "Edit" }).click();
    assert.equal(
      await wording.inputValue(),
      "Ask the landlord whether rent can start in March",
      "Escape keeps the wording",
    );
    assert.equal(await suggestion.getByLabel("Due date").inputValue(), "2026-11-27", "Escape keeps the date");
  });

test("Deal refresh keeps keyboard focus in an open suggestion date editor", async (t) => {
  const { page, tile } = await openDeal(t, { width: 390, height: 844 }, "light");
  const suggestion = tile.getByRole("listitem", { name: "Ask the landlord whether rent can start in March" });
  await suggestion.getByRole("button", { name: "Edit" }).click();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const tomorrow = suggestion.getByRole("button", { name: "Tomorrow", exact: true });
  assert.equal(await tomorrow.and(page.locator(":focus")).count(), 1);
  const original = await tomorrow.elementHandle();

  await page.clock.setFixedTime(new Date("2026-11-25T17:00:01Z"));
  await page.getByRole("button", { name: "Refresh deal" }).dispatchEvent("click");
  await page.locator('#recordPanel[data-updated="2026-11-25T17:00:01.000Z"]').waitFor();

  assert.equal(await original.evaluate((button) => button === document.activeElement), true);
});

for (const control of ["Tomorrow", "Next step", "Choose a date", "Cancel"] as const)
  test(`Deal refresh keeps ${control} focused when another suggestion disappears at 390px`, async (t) => {
    const { page, tile, resolveFiling } = await openDeal(t, { width: 390, height: 844 }, "light");
    const suggestion = tile.getByRole("listitem", { name: "Ask the landlord whether rent can start in March" });
    const filing = tile.getByRole("listitem", { name: "File Morgan's email" });
    await filing.waitFor();
    await suggestion.getByRole("button", { name: "Edit" }).click();
    const wording = suggestion.getByLabel("Next step");
    const draft = "Ask about rent starting in March";
    await wording.fill(draft);
    const target =
      control === "Tomorrow" || control === "Cancel"
        ? suggestion.getByRole("button", { name: control, exact: true })
        : suggestion.getByLabel(control, { exact: true });
    if (control === "Tomorrow") {
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
    } else if (control === "Next step") {
      await wording.evaluate((field: HTMLInputElement) => field.setSelectionRange(4, 9, "backward"));
    } else {
      await target.focus();
    }
    assert.equal(await target.and(page.locator(":focus")).count(), 1);

    resolveFiling();
    await page.getByRole("button", { name: "Refresh deal" }).dispatchEvent("click");
    await filing.waitFor({ state: "detached" });

    assert.equal(await target.and(page.locator(":focus")).count(), 1, `${control} should still have keyboard focus`);
    assert.equal(await wording.inputValue(), draft);
    if (control === "Next step") {
      assert.deepEqual(
        await wording.evaluate((field: HTMLInputElement) => [
          field.selectionStart,
          field.selectionEnd,
          field.selectionDirection,
        ]),
        [4, 9, "backward"],
      );
    }
  });

test("A suggestion's email is read once while the deal reads again", async (t) => {
  const { tile, emailReads, releaseEmail } = await openDeal(t, { width: 1440, height: 772 }, "light", {
    holdEmail: true,
  });
  const filing = tile.getByRole("listitem", { name: "File Morgan's email" });
  await filing.getByRole("button", { name: "Dismiss" }).click();
  await filing.waitFor({ state: "detached" });
  releaseEmail();
  await tile.getByText("Our lender cannot fund until late February", { exact: false }).waitFor();
  assert.deepEqual(emailReads, [`/api/engine/proposals/${suggestionId}`]);
});

for (const [action, width] of [
  ["accept", 1440],
  ["edit and accept", 390],
  ["dismiss", 1280],
] as const) {
  test(`a checklist suggestion shares the Suggested list and can be ${action === "dismiss" ? "dismissed" : "accepted"} (${action})`, async (t) => {
    const { page, tile, writes, emailReads } = await openDeal(
      t,
      { width, height: width === 1280 ? 640 : 900 },
      "light",
      {
        workflowWith: "filing",
      },
    );
    const list = tile.getByRole("list", { name: "Suggested steps" });
    const suggestion = list.getByRole("listitem", { name: workflow.what });
    const filing = list.getByRole("listitem", { name: "File Morgan's email" });
    assert.equal(await suggestion.count(), 1, "one checklist suggestion beside the email follow-up");
    assert.equal(await filing.count(), 1);
    assert.equal(await tile.getByRole("list", { name: "Open steps" }).getByText(workflow.what).count(), 0);
    await suggestion.getByText(workflow.evidence, { exact: false }).waitFor();
    await suggestion.getByText("Due Thu, Dec 3, 2026", { exact: false }).waitFor();
    assert.deepEqual(await suggestion.getByRole("button").allTextContents(), ["Accept", "Edit", "Dismiss"]);

    if (action === "edit and accept") {
      await suggestion.getByRole("button", { name: "Edit" }).click();
      assert.equal(await suggestion.getByLabel("Next step").inputValue(), workflow.what);
      assert.equal(await suggestion.getByLabel("Due date").inputValue(), "2026-12-03");
      await suggestion.getByLabel("Next step").fill("Compare the two sample offers");
      await suggestion.getByLabel("Due date").fill("");
      await suggestion.screenshot({ path: `${shots}/checklist-suggestion-edit-390.png` });
      assert.deepEqual(writes, [], "editing alone does not save");
    }

    await suggestion.getByRole("button", { name: action === "dismiss" ? "Dismiss" : "Accept" }).click();
    await suggestion.waitFor({ state: "detached" });
    assert.equal(await filing.count(), 1, "the email suggestion remains");
    if (action === "dismiss") {
      await tile.getByText("No next step set.", { exact: true }).waitFor();
    } else {
      const title = action === "accept" ? workflow.what : "Compare the two sample offers";
      await tile.getByRole("list", { name: "Open steps" }).getByText(title, { exact: true }).waitFor();
    }
    assert.deepEqual(writes, [
      [
        `/api/engine/proposals/${workflow.proposal_id}/decision`,
        action === "dismiss"
          ? { decision: "dismiss" }
          : {
              decision: "accept",
              edits:
                action === "accept"
                  ? { what: workflow.what, due_on: "2026-12-03" }
                  : { what: "Compare the two sample offers", due_on: null },
            },
      ],
    ]);
    assert.deepEqual(emailReads, [`/api/engine/proposals/${filingId}`]);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0);
  });
}

test("one Suggested row keeps the email when it proposes the same step as the checklist", async (t) => {
  const { tile } = await openDeal(t, { width: 1280, height: 640 }, "light", { workflowWith: "email" });
  const suggested = tile.getByRole("list", { name: "Suggested steps" });
  const email = suggested.getByRole("listitem", { name: "Review Morgan's request" });
  assert.equal(await email.count(), 1);
  assert.equal(await suggested.getByRole("listitem", { name: workflow.what }).count(), 0);
  assert.equal(await email.getByText("Our lender cannot fund until late February", { exact: false }).count(), 1);
  assert.equal(await suggested.getByRole("listitem", { name: "File Morgan's email" }).count(), 1);
});

test("an open step replaces matching suggestions and leaves the email's other action", async (t) => {
  const { tile } = await openDeal(t, { width: 1280, height: 640 }, "light", { workflowWith: "open" });
  const open = tile.getByRole("list", { name: "Open steps" });
  const suggested = tile.getByRole("list", { name: "Suggested steps" });
  assert.equal(await open.getByText(workflow.what, { exact: true }).count(), 1);
  assert.equal(await suggested.getByRole("listitem", { name: workflow.what }).count(), 0);
  assert.equal(await suggested.getByRole("listitem", { name: "Review Morgan's request" }).count(), 0);
  const filing = suggested.getByRole("listitem", { name: "File Morgan's email" });
  assert.equal(await filing.count(), 1);
  assert.equal(await filing.getByText("Our lender cannot fund until late February", { exact: false }).count(), 1);
});

test("separate email decisions with matching step wording keep their sources and dates", async (t) => {
  const { tile, writes } = await openDeal(t, { width: 1280, height: 640 }, "light", {
    workflowWith: "email",
    secondEmail: true,
  });
  const suggested = tile.getByRole("list", { name: "Suggested steps" });
  const morgan = suggested.getByRole("listitem", { name: "Review Morgan's request" });
  const taylor = suggested.getByRole("listitem", { name: "Review Taylor's request" });
  assert.equal(await morgan.count(), 1);
  assert.equal(await taylor.count(), 1);
  assert.match((await morgan.textContent()) ?? "", /From Morgan's email, Tue, Nov 24.*Due Fri, Nov 27, 2026/);
  assert.match((await taylor.textContent()) ?? "", /From Taylor's email, Wed, Nov 25.*Due Fri, Dec 4, 2026/);
  await taylor.getByText("I attached the revised offer for your review.", { exact: true }).waitFor();
  assert.deepEqual(await taylor.getByRole("button").allTextContents(), ["Accept", "Edit", "Dismiss"]);
  await taylor.getByRole("button", { name: "Dismiss" }).click();
  await taylor.waitFor({ state: "detached" });
  assert.equal(await morgan.count(), 1);
  assert.equal(await suggested.getByRole("listitem", { name: workflow.what }).count(), 0);
  assert.deepEqual(writes, [[`/api/engine/proposals/${secondSuggestionId}/decision`, { decision: "dismiss" }]]);
});

test("typed dates preview the same Central day before a next step or critical date saves", async (t) => {
  const { page, tile, writes } = await openDeal(t, { width: 390, height: 844 }, "light");
  await tile.getByText("Add step", { exact: true }).click();
  const step = tile.locator("form#detailUpdateForm");
  await step.getByLabel("Your next step").fill("Ask for the example lease");
  assert.equal(await step.getByRole("group", { name: "Quick dates" }).count(), 1);
  const nextDate = step.getByLabel("Next date");
  await nextDate.fill("mon");
  await step.getByText("Choose or type a specific date.", { exact: true }).waitFor();
  await step.getByRole("button", { name: "Save next step" }).click();
  assert.deepEqual(writes, []);
  await nextDate.fill("dec 4");
  await step.getByText("Friday, December 4, 2026", { exact: true }).waitFor();
  const stepSaved = page.waitForResponse((response) => response.url().endsWith("/mcp") && writes.length === 1);
  await step.getByRole("button", { name: "Save next step" }).click();
  await stepSaved;

  await page.getByRole("button", { name: "+ Add date", exact: true }).click();
  const critical = page.getByRole("dialog", { name: "Add critical date" });
  await critical.getByLabel("Kind").selectOption("lease_end");
  await critical.getByLabel("Where did this date come from?").fill("Example lease");
  const criticalDate = critical.getByLabel("Date", { exact: true });
  await criticalDate.fill("   ");
  await critical.getByRole("button", { name: "Save critical date" }).click();
  assert.equal(await critical.getByText("Enter a date.", { exact: true }).count(), 1);
  assert.equal(writes.length, 1);
  await criticalDate.fill("dec 4");
  await critical.getByText("Friday, December 4, 2026", { exact: true }).waitFor();
  await critical.getByRole("button", { name: "Save critical date" }).click();
  await critical.waitFor({ state: "hidden" });

  assert.deepEqual(writes, [
    [
      "/api/engine/next-steps",
      {
        deal_id: dealId,
        what: "Ask for the example lease",
        due_on: "2026-12-04",
        repeat_cadence: null,
      },
    ],
    [
      `/api/engine/deals/${dealId}/critical-dates`,
      { kind: "lease_end", due_on: "2026-12-04", source: "Example lease" },
    ],
  ]);
});

for (const width of [390, 1440])
  test(`an open date editor refreshes Today and Tomorrow across Central New Year at ${width}px`, async (t) => {
    const { page, tile, writes } = await openDeal(t, { width, height: 900 }, "light", { at: "2027-01-01T05:59:59Z" });
    await tile.getByText("Add step", { exact: true }).click();
    const step = tile.locator("form#detailUpdateForm");
    const field = step.getByLabel("Next date");
    const chips = step.getByRole("group", { name: "Quick dates" });
    await chips.getByRole("button", { name: "Today", exact: true }).click();
    assert.equal(await field.inputValue(), "2026-12-31");

    await page.clock.setFixedTime(new Date("2027-01-01T06:00:01Z"));
    await chips.getByRole("button", { name: "Today", exact: true }).click();
    assert.equal(await field.inputValue(), "2027-01-01");
    await chips.getByRole("button", { name: "Tomorrow", exact: true }).click();
    assert.equal(await field.inputValue(), "2027-01-02");
    await step.getByLabel("Your next step").fill("Check the example floor plan");
    const saved = page.waitForResponse((response) => response.url().endsWith("/mcp") && writes.length === 1);
    await step.getByRole("button", { name: "Save next step" }).click();
    await saved;
    const payload = writes[0]?.[1];
    assert.ok(payload && typeof payload === "object" && "due_on" in payload);
    assert.equal(payload.due_on, "2027-01-02");
  });

test("Deal checklist saves an untick after refresh finds a tick whose reply was lost", async (t) => {
  const progress = stepItemProgressFixture(stepId);
  const { page, tile } = await openDeal(t, { width: 1440, height: 900 }, "light", { progress });
  const open = tile.getByRole("list", { name: "Open steps", exact: true });
  const item = open.getByRole("checkbox", { name: "Send the sample plan", exact: true }).first();

  progress.loseResponse();
  await item.click();
  await page.getByText("Could not confirm this item changed. Try again.", { exact: true }).waitFor();
  assert.equal(await item.isChecked(), false);

  await page.getByRole("button", { name: "Refresh deal" }).dispatchEvent("click");
  await open.getByText("1 of 3 done", { exact: true }).waitFor();
  assert.equal(await item.isChecked(), true);
  const untickResponse = page.waitForResponse((response) => new URL(response.url()).pathname.startsWith(progress.path));
  await item.click();
  await untickResponse;

  const [tick, untick] = progress.writes;
  assert.ok(tick && untick);
  assert.equal(untick.body.completed, false);
  assert.equal(untick.body.base_version, 4);
  assert.notEqual(untick.body.idempotency_key, tick.body.idempotency_key);
  await open.getByText("0 of 3 done", { exact: true }).waitFor();
  assert.equal(await item.isChecked(), false);
});

for (const [width, height] of [
  [1440, 900],
  [1280, 640],
  [390, 844],
] as const)
  for (const theme of ["light", "dark"] as const)
    test(`Deal step items fit at ${width}x${height} in ${theme}`, async (t) => {
      const progress = stepItemProgressFixture(stepId);
      const repeat = width === 1440 && theme === "light";
      const { page, tile, writes, successor } = await openDeal(t, { width, height }, theme, { progress, repeat });
      const open = tile.getByRole("list", { name: "Open steps", exact: true });
      await verifyStepItemLayout(page, open, width, theme);
      if (successor)
        await verifyStepItemSaves(page, open, progress, async () => {
          assert.deepEqual(writes, []);
          await open.getByRole("button", { name: "Done", exact: true }).click();
          await open.getByText("0 of 3 done", { exact: true }).waitFor();
          assert.deepEqual(writes, [[`/api/engine/next-steps/${stepId}/end`, { resolution: "done", base_version: 9 }]]);
          await open.getByRole("checkbox", { name: "Send the sample plan", exact: true }).first().click();
          await open.getByText("1 of 3 done", { exact: true }).waitFor();
          assert.equal(successor.writes[0]?.item, successor.firstId);
          assert.equal(progress.read().item_progress.completed, 3);
        });
      if (width === 1440 && theme === "dark") await verifyStepEnded(page, open, progress);
    });

test("Same-title Deal steps show their own instructions and save each checklist independently", async (t) => {
  const progress = stepItemProgressFixture(stepId);
  const secondProgress = stepItemProgressFixture(secondStepId, 91);
  const { tile } = await openDeal(t, { width: 1440, height: 900 }, "light", { progress, secondProgress });
  const open = tile.getByRole("list", { name: "Open steps", exact: true });
  assert.equal(await open.getByText(firstPacketInstruction, { exact: true }).isVisible(), true);
  assert.equal(
    await open.getByText(secondPacketInstruction, { exact: true }).isVisible(),
    true,
    "inspector instruction",
  );
  const packet = (instruction: string) => open.getByRole("listitem").filter({ hasText: instruction });
  const broker = packet(firstPacketInstruction);
  const inspector = packet(secondPacketInstruction);
  const firstItem = (row: typeof broker) =>
    row.getByRole("checkbox", { name: "Send the sample plan", exact: true }).first();
  assert.equal(await broker.getByRole("checkbox").count(), 3);
  assert.equal(await inspector.getByRole("checkbox").count(), 3);

  await firstItem(broker).click();
  await broker.getByText("1 of 3 done", { exact: true }).waitFor();
  assert.equal(await firstItem(broker).isChecked(), true);
  assert.equal(await firstItem(inspector).isChecked(), false);
  assert.equal(secondProgress.writes.length, 0);

  await firstItem(inspector).click();
  await inspector.getByText("1 of 3 done", { exact: true }).waitFor();
  assert.equal(await firstItem(inspector).isChecked(), true);
  assert.equal(await firstItem(broker).isChecked(), true);
  assert.deepEqual(
    progress.writes.map(({ item }) => item),
    [progress.firstId],
  );
  assert.deepEqual(
    secondProgress.writes.map(({ item }) => item),
    [secondProgress.firstId],
  );
});

test("Deal shows the holder and pending ask on the exact suggestion until it is settled", async (t) => {
  const { tile } = await openDeal(t, { width: 1440, height: 900 }, "light", { attention: true });
  const selected = tile.getByRole("listitem", { name: "Ask the landlord whether rent can start in March" });
  await selected.getByText("With Sample partner", { exact: true }).waitFor();
  await selected.getByText("Pending partner ask", { exact: true }).waitFor();
  assert.equal(await tile.getByText("With Sample partner", { exact: true }).count(), 1);
  await selected.getByRole("button", { name: "Dismiss" }).click();
  await selected.waitFor({ state: "detached" });
  assert.equal(await tile.getByText("Pending partner ask", { exact: true }).count(), 0);
});

test("Deal handoff sends the reviewed proposal revision and refreshes its holder", async (t) => {
  const { page, tile, writes } = await openDeal(t, { width: 1440, height: 900 }, "light", {
    attention: true,
    handoff: true,
  });
  const selected = tile.getByRole("listitem", { name: "Ask the landlord whether rent can start in March" });
  page.once("dialog", (dialog) => dialog.accept());
  await selected.getByRole("button", { name: "Hand off" }).click({ timeout: 5000 });
  for (const reference of [suggestionId, secondSuggestionId]) {
    const row = tile.getByRole("listitem").filter({ hasText: reference });
    await row.getByText("With Other partner", { exact: true }).waitFor({ timeout: 5000 });
  }
  assert.equal(await selected.count(), 0);
  assert.deepEqual(writes, [
    [
      "/api/engine/home/handoff",
      {
        proposal_id: suggestionId,
        expected_ball_user_id: stepId,
        expected_routing_revision: "1",
        recipient_id: "00000000-0000-4000-8000-00000000a104",
      },
    ],
  ]);
});

test("Decide now opens the handed-off workflow proposal and selects its decision", async (t) => {
  const { page } = await openDeal(t, { width: 1440, height: 900 }, "light", {
    attention: true,
    handoff: true,
    workflowWith: "filing",
  });
  await page.goto(new URL("/updates?mode=live&updates=decide", page.url()).href);
  const row = page.locator("#feedList").getByRole("listitem").filter({ hasText: "Sample workflow handoff" });
  const href = await row.getByRole("link", { name: "Open proposal" }).getAttribute("href", { timeout: 5000 });
  assert.ok(href);
  const dealDestination = new URL(`/deals?deal=${dealId}&proposal=${workflow.proposal_id}`, page.url());
  await page.route(dealDestination.href, async (route) => {
    dealDestination.searchParams.set("mode", "live");
    await route.fulfill({ status: 302, headers: { location: dealDestination.href } });
  });
  const destination = new URL(href, page.url());
  destination.searchParams.set("mode", "live");
  await page.goto(destination.href);
  const selected = page.getByRole("listitem", { name: workflow.what });
  await selected.getByRole("button", { name: "Accept" }).waitFor({ timeout: 5000 });
  assert.equal(await page.evaluate(() => document.activeElement?.id), `suggestion-${workflow.proposal_id}`);
});

test("An exact release link opens an authorized workflow proposal without a Home mail card", async (t) => {
  const { page } = await openDeal(t, { width: 1440, height: 900 }, "light", {
    attention: true,
    handoff: true,
    workflowWith: "filing",
  });
  const destination = new URL(`/deals?deal=${dealId}&proposal=${workflow.proposal_id}`, page.url());
  await page.route(destination.href, async (route) => {
    destination.searchParams.set("mode", "live");
    await route.fulfill({ status: 302, headers: { location: destination.href } });
  });
  const exact = `/inbox/card/${encodeURIComponent(`suggestion:${workflow.proposal_id}`)}?exact=1&mode=live`;
  await page.goto(new URL(exact, page.url()).href);
  await page
    .getByRole("listitem", { name: workflow.what })
    .getByRole("button", { name: "Accept" })
    .waitFor({ timeout: 5000 });
});
