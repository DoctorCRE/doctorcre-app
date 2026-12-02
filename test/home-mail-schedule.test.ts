import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDocQuoteHref,
  formatReplyQuote,
  normalizeQuoteText,
  sliceRawFromSourceMap,
  sliceWithoutSplittingSurrogates,
} from "../src/ui/home/email-quote.ts";
import {
  attachmentUnavailableMessage,
  buildSchedulePreviewPath,
  defaultPickLocalTime,
  deriveScheduleState,
  formatScheduledTime,
  parseReplyRelease,
  parseScheduleActionReceipt,
  parseSchedulePreview,
  scheduleErrorText,
} from "../src/ui/home/reply-schedule.ts";
import { mapConversationParagraphs, mapSourceExcerpt } from "../src/ui/home/source-excerpt.ts";

const draftId = "00000000-0000-4000-8000-000000003100";
const emailId = "00000000-0000-4000-8000-000000000320";
const dealId = "00000000-0000-4000-8000-000000000099";

test("deriveScheduleState distinguishes none, waiting, releasing, dispatched, and review-required", () => {
  assert.deepEqual(deriveScheduleState(null), { kind: "none" });
  assert.deepEqual(
    deriveScheduleState(
      parseReplyRelease({
        scheduled_for: null,
        ready_at: "2099-07-06T13:00:00.000Z",
        dispatched_at: null,
        review_required_at: null,
        outcome: "pending",
        attempt_id: null,
        failure_reason: null,
      }),
    ),
    { kind: "none" },
  );
  assert.deepEqual(
    deriveScheduleState(
      parseReplyRelease({
        scheduled_for: "2099-07-06T13:00:00.000Z",
        ready_at: "2099-07-06T13:00:00.000Z",
        dispatched_at: null,
        review_required_at: null,
        outcome: "pending",
        attempt_id: null,
        failure_reason: null,
      }),
    ),
    { kind: "waiting", scheduledFor: "2099-07-06T13:00:00.000Z", canSendNow: true, canCancel: true },
  );
  assert.deepEqual(
    deriveScheduleState(
      parseReplyRelease({
        scheduled_for: "2099-07-06T13:00:00.000Z",
        ready_at: "2099-07-05T13:00:00.000Z",
        dispatched_at: null,
        review_required_at: null,
        outcome: "pending",
        attempt_id: null,
        failure_reason: null,
      }),
    ),
    { kind: "releasing", scheduledFor: "2099-07-06T13:00:00.000Z", canCancel: true },
  );
  assert.deepEqual(
    deriveScheduleState(
      parseReplyRelease({
        scheduled_for: "2099-07-06T13:00:00.000Z",
        ready_at: "2099-07-06T13:00:00.000Z",
        dispatched_at: "2099-07-06T13:00:05.000Z",
        review_required_at: null,
        outcome: "pending",
        attempt_id: "00000000-0000-4000-8000-000000000325",
        failure_reason: null,
      }),
    ),
    { kind: "dispatched", scheduledFor: "2099-07-06T13:00:00.000Z" },
  );
  assert.deepEqual(
    deriveScheduleState(
      parseReplyRelease({
        scheduled_for: "2099-07-06T13:00:00.000Z",
        ready_at: "2099-07-06T13:00:00.000Z",
        dispatched_at: null,
        review_required_at: "2099-07-05T14:00:00.000Z",
        outcome: "pending",
        attempt_id: null,
        failure_reason: null,
      }),
    ),
    { kind: "none" },
  );
});

test("buildSchedulePreviewPath validates choices and local_time", () => {
  assert.equal(
    buildSchedulePreviewPath(draftId, "tomorrow"),
    `/api/engine/reply-drafts/${draftId}/schedule-preview?choice=tomorrow`,
  );
  assert.equal(
    buildSchedulePreviewPath(draftId, "monday"),
    `/api/engine/reply-drafts/${draftId}/schedule-preview?choice=monday`,
  );
  assert.equal(
    buildSchedulePreviewPath(draftId, "pick", "2099-07-06T08:00"),
    `/api/engine/reply-drafts/${draftId}/schedule-preview?choice=pick&local_time=2099-07-06T08%3A00`,
  );
  assert.throws(() => buildSchedulePreviewPath(draftId, "pick", "2099-07-06 08:00"));
  assert.throws(() => buildSchedulePreviewPath(draftId, "pick", ""));
});

test("parseSchedulePreview and formatScheduledTime respect partner zone with Central default", () => {
  const preview = parseSchedulePreview({
    scheduled_for: "2099-07-06T13:00:00.000Z",
    time_zone: "America/Chicago",
  });
  assert.deepEqual(preview, { scheduled_for: "2099-07-06T13:00:00.000Z", time_zone: "America/Chicago" });
  const cdt = formatScheduledTime(preview.scheduled_for, preview.time_zone);
  assert.match(cdt, /Mon, Jul 6/);
  assert.match(cdt, /8:00 AM/);
  const edt = formatScheduledTime(preview.scheduled_for, "America/New_York");
  assert.match(edt, /9:00 AM/);
  const cst = formatScheduledTime("2026-12-02T14:00:00.000Z");
  assert.match(cst, /Wed, Dec 2/);
  assert.match(cst, /8:00 AM/);
  assert.throws(() => parseSchedulePreview({ scheduled_for: "not-a-date", time_zone: "America/Chicago" }));
  assert.throws(() => parseSchedulePreview({ scheduled_for: "2099-07-06T13:00:00.000Z", time_zone: "" }));
  assert.match(defaultPickLocalTime(new Date("2026-12-01T16:00:00Z"), "America/Chicago"), /^2026-12-02T09:00$/);
});

test("scheduleErrorText and parseScheduleActionReceipt map Engine #1764 responses", () => {
  assert.equal(scheduleErrorText(422, { error: "pick_another_send_time" }).kind, "pick_another");
  assert.equal(scheduleErrorText(409, { error: "version_conflict", version: 3 }).kind, "conflict");
  assert.equal(scheduleErrorText(409, { error: "draft_changed", version: 2 }).kind, "conflict");
  assert.equal(scheduleErrorText(403, { error: "not_mailbox_owner" }).kind, "refused");

  assert.deepEqual(
    parseScheduleActionReceipt({ draft_id: draftId, version: 3, state: "cancelled", status: "pending" }, draftId),
    { draft_id: draftId, version: 3, state: "cancelled", status: "pending" },
  );
  assert.deepEqual(parseScheduleActionReceipt({ draft_id: draftId, version: 2, state: "ready" }, draftId), {
    draft_id: draftId,
    version: 2,
    state: "ready",
  });
  assert.deepEqual(parseScheduleActionReceipt({ draft_id: draftId, version: 2, state: "started" }, draftId), {
    draft_id: draftId,
    version: 2,
    state: "started",
  });
  assert.equal(
    parseScheduleActionReceipt(
      { draft_id: "00000000-0000-4000-8000-000000009999", version: 2, state: "ready" },
      draftId,
    ),
    null,
  );
});

test("sliceWithoutSplittingSurrogates and normalizeQuoteText never split UTF-16 surrogate pairs", () => {
  const text = "Office 🏢 suite 🦷 ready";
  const emojiStart = text.indexOf("🏢");
  const secondEmojiEndInside = text.indexOf("🦷") + 1;
  const insideEmoji = sliceWithoutSplittingSurrogates(text, emojiStart + 1, secondEmojiEndInside);
  assert.equal(insideEmoji.text.isWellFormed(), true);
  assert.equal(insideEmoji.text, "🏢 suite 🦷");
  assert.equal(insideEmoji.start, emojiStart);

  const longEmoji = "🏢".repeat(4005);
  const capped = normalizeQuoteText(longEmoji);
  assert.ok(capped);
  assert.equal(capped.isWellFormed(), true);
  assert.equal([...capped].length, 4000);

  assert.equal(normalizeQuoteText("Line 1\r\nLine 2"), "Line 1\nLine 2");
  assert.equal(normalizeQuoteText("   \n\t  "), null);
  assert.equal(normalizeQuoteText("bad\0text"), null);
});

test("formatReplyQuote preserves exact selected words and existing body; buildDocQuoteHref keeps quote in hash", () => {
  const quoted = formatReplyQuote(
    {
      quote: "Landlord offers $45/SF TI allowance 🏢.\nParking is free.",
      sender: "Sam",
      occurredAt: "2026-11-28T16:00:00.000Z",
    },
    "Thanks for sending this over.",
  );
  assert.ok(quoted.startsWith("Thanks for sending this over.\n\n"));
  assert.ok(quoted.includes("Nov 28, Sam wrote:"));
  assert.ok(quoted.includes("> Landlord offers $45/SF TI allowance 🏢.\n> Parking is free."));

  const href = buildDocQuoteHref({
    emailId,
    quote: "Landlord offers $45/SF TI allowance 🏢.",
    start: 18,
    end: 58,
    sender: "Sam",
    occurredAt: "2026-11-28T16:00:00.000Z",
    subject: "LOI Terms Update",
    dealId,
    reviewHref: `/inbox/card/${encodeURIComponent(`reply_draft:${draftId}`)}`,
  });
  const url = new URL(href, "https://app.doctorcre.com");
  assert.equal(url.pathname, "/doc-chats");
  assert.equal(url.searchParams.get("email"), emailId);
  assert.equal(url.searchParams.get("deal"), dealId);
  assert.equal(url.searchParams.has("quote"), false);
  const hash = new URLSearchParams(url.hash.slice(1));
  assert.equal(hash.get("quote"), "Landlord offers $45/SF TI allowance 🏢.");
  assert.equal(hash.get("sender"), "Sam");
  assert.equal(hash.get("subject"), "LOI Terms Update");
  assert.equal(hash.get("start"), "18");
  assert.equal(hash.get("end"), "58");
});

test("mapSourceExcerpt and mapConversationParagraphs map decoded selections back to exact raw Engine substrings", () => {
  const raw = "\uFEFFAT&amp;T&#39;s &quot;Suite A&quot;&nbsp;rent is $42/SF.\r\n\r\nContact sam@example.com for keys.";
  const homeMap = mapSourceExcerpt(raw);
  assert.equal(homeMap.rendered.startsWith('AT&T\'s "Suite A"\u00a0rent'), true);
  const homeIdx = homeMap.rendered.indexOf('AT&T\'s "Suite A"');
  const homeSlice = sliceRawFromSourceMap(homeMap, homeIdx, homeIdx + 'AT&T\'s "Suite A"'.length);
  assert.equal(homeSlice?.quote, "AT&amp;T&#39;s &quot;Suite A&quot;");
  assert.equal(raw.replaceAll("\r\n", "\n").includes(homeSlice?.quote ?? ""), true);

  const dealMap = mapConversationParagraphs(raw);
  const dealTarget = 'AT&T\'s "Suite A"\u00a0rent is $42/SF.';
  const dealIdx = dealMap.rendered.indexOf(dealTarget);
  assert.ok(dealIdx >= 0);
  const dealSlice = sliceRawFromSourceMap(dealMap, dealIdx, dealIdx + dealTarget.length);
  assert.equal(dealSlice?.quote, "AT&amp;T&#39;s &quot;Suite A&quot;&nbsp;rent is $42/SF.");
  assert.equal(raw.replaceAll("\r\n", "\n").includes(dealSlice?.quote ?? ""), true);
});

test("scheduleErrorText and attachmentUnavailableMessage classify 422 reply_attachment_unavailable with filename", () => {
  const attId = "00000000-0000-4000-8000-000000000324";
  const named = scheduleErrorText(422, { error: "reply_attachment_unavailable", document_id: attId }, [
    { id: attId, name: "example-324.pdf" },
  ]);
  assert.equal(named.kind, "refused");
  assert.match(named.message, /example-324\.pdf/);

  const generic = attachmentUnavailableMessage({ error: "reply_attachment_unavailable" }, [
    { id: attId, name: "example-324.pdf" },
  ]);
  assert.ok(generic);
  assert.match(generic, /attachment/i);
  assert.equal(attachmentUnavailableMessage({ error: "other_error" }), null);
});
