import assert from "node:assert/strict";
import test from "node:test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";

const csrf = "synthetic-review-write-proof";
const dealId = "11111111-1111-4111-8111-111111111111";
const stepOneId = "22222222-2222-4222-8222-222222222222";
const stepTwoId = "33333333-3333-4333-8333-333333333333";
const paymentId = "44444444-4444-4444-8444-444444444444";
const activityId = "55555555-5555-4555-8555-555555555555";
const criticalDateId = "66666666-6666-4666-8666-666666666666";
const saveKey = "77777777-7777-4777-8777-777777777777";
const proposalNote = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const proposalNextStep = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const proposalComplete = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
const proposalCriticalDate = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4";
const proposalMarkPaid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5";
const proposalExpired = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const proposalRevoked = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
const proposalLostAccess = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3";
const proposalSavedNoAccess = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4";
const proposalForeign = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
const proposalUnknown = "cccccccc-cccc-4ccc-8ccc-ccccccccccc2";
const proposalMalformed = "not-a-uuid";

type RecordedDecision = {
  headers: Record<string, string | null>;
  body: Record<string, unknown>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type FixtureState = {
  partner: { slug: "joe" | "dell"; display: "Joe" | "Dell" };
  signedIn: boolean;
  sessionRead401: boolean;
  holdDecision: (() => Promise<void>) | null;
  decisionOverride: ((body: Record<string, unknown>, origin: string) => Response) | null;
  reviews: Map<string, (origin: string) => Response>;
};

function makePendingReviews(): Map<string, (origin: string) => Response> {
  const expiresAt = "2026-12-01T18:30:00.000Z";
  const dealHref = (origin: string) => `${origin}/deals?deal=${dealId}`;
  const invoiceHref = (origin: string) => `${origin}/invoices`;

  return new Map<string, (origin: string) => Response>([
    [
      proposalNote,
      (origin) =>
        Response.json({
          status: "pending",
          proposal_id: proposalNote,
          can_decide: true,
          record: {
            kind: "deal",
            id: dealId,
            label: 'Northside Dental <img src=x onerror="window.__xss=1">',
            href: dealHref(origin),
          },
          action: {
            kind: "add_deal_note",
            deal_id: dealId,
            text: "Landlord confirmed 12 months free rent.<script>window.__xss=2</script>",
          },
          evidence: [
            {
              kind: "deal",
              id: dealId,
              label: 'Northside Dental <img src=x onerror="window.__xss=1">',
              href: dealHref(origin),
            },
            {
              kind: "step",
              id: stepOneId,
              label: "External unsafe link check",
              href: "https://evil.example.test/steal",
            },
          ],
          step_evidence: [],
          effects: ["Add a note to the deal's activity."],
          expires_at: expiresAt,
          save_key: saveKey,
        }),
    ],
    [
      proposalNextStep,
      (origin) =>
        Response.json({
          status: "pending",
          proposal_id: proposalNextStep,
          can_decide: true,
          record: { kind: "deal", id: dealId, label: "Harbor Oral Surgery", href: dealHref(origin) },
          action: {
            kind: "set_next_step",
            deal_id: dealId,
            what: "Send revised LOI redlines to landlord broker",
            due_on: "2026-12-15",
            seen_current_step: { next_step_id: stepOneId, change_id: 4 },
            seen_call_follow_up: { next_step_id: stepTwoId, change_id: 2 },
          },
          evidence: [{ kind: "deal", id: dealId, label: "Harbor Oral Surgery", href: dealHref(origin) }],
          step_evidence: [
            { kind: "step", id: stepOneId, label: "Draft initial LOI terms", href: dealHref(origin) },
            { kind: "step", id: stepTwoId, label: "Confirm TI allowance after Monday call", href: dealHref(origin) },
          ],
          effects: ["Cancel the reviewed steps and add the new next step."],
          expires_at: expiresAt,
          save_key: saveKey,
        }),
    ],
    [
      proposalComplete,
      (origin) =>
        Response.json({
          status: "pending",
          proposal_id: proposalComplete,
          can_decide: true,
          record: { kind: "deal", id: dealId, label: "Ridgeview Endodontics", href: dealHref(origin) },
          action: {
            kind: "complete_deal_actions",
            deal_id: dealId,
            ordinary_step: { next_step_id: stepOneId, base_version: 7 },
            post_call_actions: [{ next_step_id: stepTwoId, base_version: 3 }],
            outcome: "Doctor approved the 10-year renewal schedule on our call.",
          },
          evidence: [{ kind: "deal", id: dealId, label: "Ridgeview Endodontics", href: dealHref(origin) }],
          step_evidence: [
            { kind: "step", id: stepOneId, label: "Review renewal rent schedule", href: dealHref(origin) },
            { kind: "step", id: stepTwoId, label: "Follow up on renewal signature", href: dealHref(origin) },
          ],
          effects: ["Complete the reviewed actions and record the quoted outcome on each."],
          expires_at: expiresAt,
          save_key: saveKey,
        }),
    ],
    [
      proposalCriticalDate,
      (origin) =>
        Response.json({
          status: "pending",
          proposal_id: proposalCriticalDate,
          can_decide: true,
          record: { kind: "deal", id: dealId, label: "Cedar Park Orthodontics", href: dealHref(origin) },
          action: {
            kind: "add_critical_date",
            deal_id: dealId,
            kind_label: "Lease expiration",
            due_on: "2027-06-30",
            source: "Executed lease section 2.1",
            note: "180-day renewal notice window opens January 1.",
          },
          evidence: [{ kind: "deal", id: dealId, label: "Cedar Park Orthodontics", href: dealHref(origin) }],
          step_evidence: [],
          effects: ["Add and open the critical date on the deal."],
          expires_at: expiresAt,
          save_key: saveKey,
        }),
    ],
    [
      proposalMarkPaid,
      (origin) =>
        Response.json({
          status: "pending",
          proposal_id: proposalMarkPaid,
          can_decide: true,
          record: { kind: "deal", id: dealId, label: "Summit Pediatric Dental", href: dealHref(origin) },
          action: {
            kind: "mark_paid",
            deal_id: dealId,
            commission_id: paymentId,
            base_version: 2,
            received_on: "2026-11-28",
          },
          evidence: [
            { kind: "deal", id: dealId, label: "Summit Pediatric Dental", href: dealHref(origin) },
            { kind: "payment", id: paymentId, label: "Lease execution commission #1", href: invoiceHref(origin) },
          ],
          step_evidence: [],
          effects: ["Mark the selected invoice paid on the received date."],
          expires_at: expiresAt,
          save_key: saveKey,
          payment: {
            commission_id: paymentId,
            invoiced_on: "2026-11-01",
            amount: "18500.00",
            href: invoiceHref(origin),
          },
        }),
    ],
    [proposalExpired, () => Response.json({ status: "expired", proposal_id: proposalExpired, can_decide: false })],
    [proposalRevoked, () => Response.json({ status: "revoked", proposal_id: proposalRevoked, can_decide: false })],
    [
      proposalLostAccess,
      () => Response.json({ status: "unavailable", proposal_id: proposalLostAccess, can_decide: false }),
    ],
    [
      proposalSavedNoAccess,
      () =>
        Response.json({
          status: "saved",
          proposal_id: proposalSavedNoAccess,
          can_decide: false,
          confirmed_at: "2026-11-30T14:00:00.000Z",
        }),
    ],
  ]);
}

test("Claude review page displays all 5 actions safely and handles confirm, decline, replay, and terminal states", async (t) => {
  const state: FixtureState = {
    partner: { slug: "joe", display: "Joe" },
    signedIn: true,
    sessionRead401: false,
    holdDecision: null,
    decisionOverride: null,
    reviews: makePendingReviews(),
  };
  const decisions: RecordedDecision[] = [];
  const reviewReads: string[] = [];

  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        fetch: async (request: Request) => {
          const url = new URL(request.url);
          if (url.pathname === "/auth/session") {
            if (!state.signedIn || state.sessionRead401) {
              return Response.json({ error: "unauthorized", state: "sign_in_required" }, { status: 401 });
            }
            return Response.json({ actor: state.partner, csrf_token: csrf });
          }
          if (url.pathname.startsWith("/api/engine/claude/review/")) {
            reviewReads.push(url.pathname);
            if (!state.signedIn) {
              return Response.json({ error: "unauthorized", state: "sign_in_required" }, { status: 401 });
            }
            const id = url.pathname.slice("/api/engine/claude/review/".length);
            const responder = state.reviews.get(id);
            return responder ? responder(url.origin) : Response.json({ error: "unavailable" }, { status: 404 });
          }
          if (url.pathname === "/api/engine/claude/decision" && request.method === "POST") {
            const raw: unknown = await request.json();
            const body: Record<string, unknown> = isRecord(raw) ? raw : {};
            decisions.push({
              headers: {
                accept: request.headers.get("accept"),
                "content-type": request.headers.get("content-type"),
                "x-carr-csrf": request.headers.get("x-carr-csrf"),
                origin: request.headers.get("origin"),
                "sec-fetch-site": request.headers.get("sec-fetch-site"),
              },
              body,
            });
            if (state.holdDecision) await state.holdDecision();
            if (state.decisionOverride) return state.decisionOverride(body, url.origin);
            if (!state.signedIn) {
              return Response.json({ error: "unauthorized", state: "sign_in_required" }, { status: 401 });
            }
            const pid = String(body.proposal_id ?? "");
            if (body.decision === "decline") {
              return Response.json({ status: "denied", proposal_id: pid });
            }
            if (pid === proposalMarkPaid) {
              return Response.json({
                status: "saved",
                proposal_id: pid,
                confirmed_at: "2026-11-30T15:10:00.000Z",
                result: { kind: "payment", id: paymentId, href: `${url.origin}/invoices` },
              });
            }
            if (pid === proposalComplete) {
              return Response.json({
                status: "saved",
                proposal_id: pid,
                confirmed_at: "2026-11-30T15:10:00.000Z",
                result: {
                  kind: "complete_deal_actions",
                  id: dealId,
                  href: `${url.origin}/deals?deal=${dealId}`,
                  completed: [
                    { next_step_id: stepOneId, change_id: 8 },
                    { next_step_id: stepTwoId, change_id: 4 },
                  ],
                },
              });
            }
            if (pid === proposalCriticalDate) {
              return Response.json({
                status: "saved",
                proposal_id: pid,
                confirmed_at: "2026-11-30T15:10:00.000Z",
                result: { kind: "critical_date", id: criticalDateId, href: `${url.origin}/deals?deal=${dealId}` },
              });
            }
            return Response.json({
              status: "saved",
              proposal_id: pid,
              confirmed_at: "2026-11-30T15:10:00.000Z",
              result: { kind: "activity", id: activityId, href: `${url.origin}/deals?deal=${dealId}` },
            });
          }
          return Response.json({ error: "not_found" }, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  await t.test(
    "all 5 actions display exact fields, links, version proofs, and escape stored text safely",
    async (t) => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
      t.after(() => page.context().close());
      await page.addInitScript(() =>
        localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: "dark" })),
      );

      // 1. Deal note + XSS escape + off-origin link stripped + zero write side effects on GET
      decisions.length = 0;
      await page.goto(`${server.origin}/claude/review/${proposalNote}`);
      await page.getByRole("heading", { name: "Add deal note" }).waitFor();
      await page.getByText("Signed in as Joe").waitFor();
      const dealLink = page.getByRole("link", { name: /Northside Dental/ }).first();
      assert.equal(await dealLink.getAttribute("href"), `/deals?deal=${dealId}`);
      assert.match(
        (await page.locator("main").textContent()) ?? "",
        /Landlord confirmed 12 months free rent\.<script>window\.__xss=2<\/script>/,
      );
      assert.equal(await page.evaluate(() => Reflect.get(window, "__xss")), undefined);
      assert.equal(await page.locator('a[href*="evil.example.test"]').count(), 0);
      assert.deepEqual(decisions, []);

      // 2. Next step (both reviewed step slots & version proofs)
      await page.goto(`${server.origin}/claude/review/${proposalNextStep}`);
      await page.getByRole("heading", { name: "Update next step" }).waitFor();
      const nextStepText = (await page.locator("main").textContent()) ?? "";
      assert.match(nextStepText, /Send revised LOI redlines to landlord broker/);
      assert.match(nextStepText, /Dec 15, 2026/);
      assert.match(nextStepText, /Draft initial LOI terms/);
      assert.match(nextStepText, /Version 4/);
      assert.match(nextStepText, /Confirm TI allowance after Monday call/);
      assert.match(nextStepText, /Version 2/);

      // 3. Complete deal actions (whole reviewed set + outcome quote)
      await page.goto(`${server.origin}/claude/review/${proposalComplete}`);
      await page.getByRole("heading", { name: "Complete deal actions" }).waitFor();
      const completeText = (await page.locator("main").textContent()) ?? "";
      assert.match(completeText, /Review renewal rent schedule/);
      assert.match(completeText, /Version 7/);
      assert.match(completeText, /Follow up on renewal signature/);
      assert.match(completeText, /Version 3/);
      assert.match(completeText, /Doctor approved the 10-year renewal schedule on our call\./);

      // 4. Add critical date
      await page.goto(`${server.origin}/claude/review/${proposalCriticalDate}`);
      await page.getByRole("heading", { name: "Add critical date" }).waitFor();
      const criticalText = (await page.locator("main").textContent()) ?? "";
      assert.match(criticalText, /Lease expiration/);
      assert.match(criticalText, /Jun 30, 2027/);
      assert.match(criticalText, /Executed lease section 2\.1/);
      assert.match(criticalText, /180-day renewal notice window opens January 1\./);

      // 5. Mark paid (selected invoice + amount + invoiced_on + received_on + /invoices link)
      await page.goto(`${server.origin}/claude/review/${proposalMarkPaid}`);
      await page.getByRole("heading", { name: "Mark invoice paid" }).waitFor();
      const paidText = (await page.locator("main").textContent()) ?? "";
      assert.match(paidText, /Lease execution commission #1/);
      assert.match(paidText, /\$18,500\.00/);
      assert.match(paidText, /Nov 1, 2026/);
      assert.match(paidText, /Nov 28, 2026/);
      assert.match(paidText, /Version 2/);
      const invoiceLink = page.locator('a[href="/invoices"]').first();
      assert.equal(await invoiceLink.count(), 1);
      assert.deepEqual(decisions, []);
    },
  );

  for (const [width, theme, partner] of [
    [1440, "dark", { slug: "joe", display: "Joe" }],
    [390, "light", { slug: "dell", display: "Dell" }],
  ] as const) {
    await t.test(`${width}px ${theme} ${partner.display} confirm (double-click guard) and decline`, async (t) => {
      state.partner = partner;
      state.signedIn = true;
      state.sessionRead401 = false;
      state.decisionOverride = null;

      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
      t.after(() => page.context().close());
      await page.addInitScript(
        (selectedTheme) =>
          localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: selectedTheme })),
        theme,
      );

      // Confirm with deterministic in-flight double-click protection on mark_paid
      decisions.length = 0;
      let releaseDecision: (() => void) | undefined;
      const decisionStarted = new Promise<void>((resolveStarted) => {
        state.holdDecision = () => {
          resolveStarted();
          return new Promise<void>((resolve) => {
            releaseDecision = resolve;
          });
        };
      });
      await page.goto(`${server.origin}/claude/review/${proposalMarkPaid}`);
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      await page.getByRole("heading", { name: "Mark invoice paid" }).waitFor();
      await page.getByText(`Signed in as ${partner.display}`).waitFor();

      const confirm = page.getByRole("button", { name: "Confirm and save", exact: true });
      const decline = page.getByRole("button", { name: "Decline", exact: true });
      for (const control of [confirm, decline]) {
        assert.equal(
          await control.evaluate((element) => {
            const { left, right, height } = element.getBoundingClientRect();
            const minHeight = matchMedia("(pointer: coarse)").matches ? 44 : 32;
            return left >= 0 && right <= innerWidth && height >= minHeight;
          }),
          true,
        );
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

      await confirm.click();
      await decisionStarted;
      assert.equal(await confirm.isDisabled(), true);
      assert.equal(await decline.isDisabled(), true);
      assert.equal(await confirm.getAttribute("aria-busy"), "true");
      await confirm.evaluate((element) => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));
      await decline.evaluate((element) => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));
      releaseDecision?.();
      state.holdDecision = null;
      await page.getByRole("heading", { name: "Update saved" }).waitFor();
      assert.equal(decisions.length, 1);
      assert.deepEqual(decisions[0]?.body, {
        proposal_id: proposalMarkPaid,
        decision: "confirm",
        save_key: saveKey,
      });
      assert.deepEqual(Object.keys(decisions[0]?.body ?? {}).sort(), ["decision", "proposal_id", "save_key"]);
      assert.equal(decisions[0]?.headers["x-carr-csrf"], csrf);
      assert.equal(decisions[0]?.headers.origin, server.origin);
      assert.equal(decisions[0]?.headers["sec-fetch-site"], "same-origin");
      assert.equal(await page.locator('a[href="/invoices"]').count(), 1);
      assert.equal(await confirm.count(), 0);
      assert.equal(await decline.count(), 0);

      // Decline on complete_deal_actions
      decisions.length = 0;
      await page.goto(`${server.origin}/claude/review/${proposalComplete}`);
      await decline.waitFor();
      await decline.click();
      await page.getByRole("heading", { name: "Update declined" }).waitFor();
      assert.deepEqual(decisions[0]?.body, {
        proposal_id: proposalComplete,
        decision: "decline",
        save_key: saveKey,
      });
      assert.equal(await confirm.count(), 0);
      assert.equal(await decline.count(), 0);
    });
  }

  await t.test(
    "replay, stale, refused, expired, revoked, saved-without-access, and indistinguishable unavailable states",
    async (t) => {
      state.partner = { slug: "joe", display: "Joe" };
      state.signedIn = true;
      state.sessionRead401 = false;
      state.holdDecision = null;
      state.decisionOverride = null;

      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      t.after(() => page.context().close());

      // Complete actions saved receipt shows completed count and exact deal link
      await page.goto(`${server.origin}/claude/review/${proposalComplete}`);
      await page.getByRole("button", { name: "Confirm and save", exact: true }).click();
      await page.getByRole("heading", { name: "Update saved" }).waitFor();
      assert.match((await page.locator("main").textContent()) ?? "", /Completed 2 actions on the deal\./);
      assert.equal(await page.locator(`a[href="/deals?deal=${dealId}"]`).count(), 1);

      // Transient 503 on decision POST leaves buttons retryable and retry succeeds
      let failOnce = true;
      state.decisionOverride = () => {
        if (failOnce) {
          failOnce = false;
          return new Response("Unavailable", { status: 503 });
        }
        return Response.json({ status: "denied", proposal_id: proposalNote });
      };
      await page.goto(`${server.origin}/claude/review/${proposalNote}`);
      const decline = page.getByRole("button", { name: "Decline", exact: true });
      await decline.click();
      await page.getByText(/Nothing was saved\. Try again in a moment\./).waitFor();
      assert.equal(await decline.isDisabled(), false);
      await decline.click();
      await page.getByRole("heading", { name: "Update declined" }).waitFor();

      // Decline after already saved (idempotent saved replay)
      state.decisionOverride = (_body, origin) =>
        Response.json({
          status: "saved",
          proposal_id: proposalNote,
          confirmed_at: "2026-11-30T15:12:00.000Z",
          result: { kind: "activity", id: activityId, href: `${origin}/deals?deal=${dealId}` },
        });
      await page.goto(`${server.origin}/claude/review/${proposalNote}`);
      await decline.click();
      await page.getByRole("heading", { name: "Update saved" }).waitFor();
      assert.equal(await page.locator(`a[href="/deals?deal=${dealId}"]`).count(), 1);

      // Mid-session sign-out on decision POST shows sign-in link with exact return_to
      state.decisionOverride = () =>
        Response.json({ error: "unauthorized", state: "sign_in_required" }, { status: 401 });
      await page.goto(`${server.origin}/claude/review/${proposalNote}`);
      await page.getByRole("button", { name: "Confirm and save", exact: true }).click();
      await page.getByRole("heading", { name: "Sign in to DoctorCRE" }).waitFor();
      assert.equal(
        await page.getByRole("link", { name: "Sign in", exact: true }).getAttribute("href"),
        `/auth/login?return_to=${encodeURIComponent(`/claude/review/${proposalNote}`)}`,
      );

      // Stale refusal with authorized record link and plain-English reason (no raw snake_case code)
      state.decisionOverride = (_body, origin) =>
        Response.json({
          status: "stale",
          proposal_id: proposalNextStep,
          reason: "version_conflict",
          record: { kind: "deal", id: dealId, href: `${origin}/deals?deal=${dealId}` },
        });
      await page.goto(`${server.origin}/claude/review/${proposalNextStep}`);
      await page.getByRole("button", { name: "Confirm and save", exact: true }).click();
      await page.getByRole("heading", { name: "Record changed before saving" }).waitFor();
      const staleText = (await page.locator("main").textContent()) ?? "";
      assert.doesNotMatch(staleText, /version_conflict/);
      assert.match(staleText, /changed after Claude prepared/i);
      assert.equal(await page.locator(`a[href="/deals?deal=${dealId}"]`).count(), 1);

      // Refused after access loss omits record link
      state.decisionOverride = () => Response.json({ status: "refused", proposal_id: proposalCriticalDate });
      await page.goto(`${server.origin}/claude/review/${proposalCriticalDate}`);
      await page.getByRole("button", { name: "Confirm and save", exact: true }).click();
      await page.getByRole("heading", { name: "Update could not be saved" }).waitFor();
      assert.equal(await page.locator("main a").count(), 0);
      state.decisionOverride = null;

      // Expired
      await page.goto(`${server.origin}/claude/review/${proposalExpired}`);
      await page.getByRole("heading", { name: "Review link expired" }).waitFor();
      assert.equal(await page.getByRole("button", { name: "Confirm and save" }).count(), 0);

      // Revoked
      await page.goto(`${server.origin}/claude/review/${proposalRevoked}`);
      await page.getByRole("heading", { name: "Claude connection disconnected" }).waitFor();
      assert.equal(await page.getByRole("button", { name: "Confirm and save" }).count(), 0);

      // Saved without access to target/evidence omits links and record details
      await page.goto(`${server.origin}/claude/review/${proposalSavedNoAccess}`);
      await page.getByRole("heading", { name: "Update saved" }).waitFor();
      const savedNoAccessText = (await page.locator("main").textContent()) ?? "";
      assert.match(savedNoAccessText, /no longer available/i);
      assert.equal(await page.locator("main a").count(), 0);
      assert.equal(await page.getByRole("button", { name: "Confirm and save" }).count(), 0);

      // Foreign, unknown, malformed, and lost-access pending all look alike
      const snapshots: string[] = [];
      for (const id of [proposalForeign, proposalUnknown, proposalMalformed, proposalLostAccess]) {
        await page.goto(`${server.origin}/claude/review/${id}`);
        await page.getByRole("heading", { name: "Update unavailable" }).waitFor();
        assert.equal(await page.getByRole("button", { name: "Confirm and save" }).count(), 0);
        assert.equal(await page.locator("main a").count(), 0);
        snapshots.push((await page.locator("main").textContent()) ?? "");
      }
      assert.equal(snapshots[0], snapshots[1]);
      assert.equal(snapshots[1], snapshots[2]);
      assert.equal(snapshots[2], snapshots[3]);

      // Unexpected query string refused cleanly by worker without reading the review API
      reviewReads.length = 0;
      const queryResponse = await page.goto(`${server.origin}/claude/review/${proposalNote}?decision=confirm`);
      assert.equal(queryResponse?.status(), 400);
      assert.match((await page.locator("body").textContent()) ?? "", /review link/i);
      assert.deepEqual(reviewReads, []);
    },
  );
});
