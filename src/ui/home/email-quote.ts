import type { EmailThread } from "./email-thread.ts";
import { mapSourceExcerpt, type SourceTextMap, sourceExcerptText } from "./source-excerpt.ts";

export type EmailQuoteSelection = Readonly<{
  emailId: string;
  quote: string;
  start: number;
  end: number;
  sender: string | null;
  occurredAt: string | null;
  subject: string | null;
  dealId: string | null;
  reviewHref: string | null;
}>;

const maxQuoteCodePoints = 4000;
const quoteDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  month: "short",
  day: "numeric",
});

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export function isWellFormedUtf16(text: string): boolean {
  return !loneSurrogate.test(text);
}

/** Expand UTF-16 slice boundaries outward when either endpoint lands inside a surrogate pair. */
export function sliceWithoutSplittingSurrogates(text: string, rawStart: number, rawEnd: number) {
  let start = Math.max(0, Math.min(rawStart, text.length));
  let end = Math.max(start, Math.min(rawEnd, text.length));
  if (
    start > 0 &&
    start < text.length &&
    isLowSurrogate(text.charCodeAt(start)) &&
    isHighSurrogate(text.charCodeAt(start - 1))
  )
    start -= 1;
  if (
    end > start &&
    end < text.length &&
    isHighSurrogate(text.charCodeAt(end - 1)) &&
    isLowSurrogate(text.charCodeAt(end))
  )
    end += 1;
  return { text: text.slice(start, end), start, end };
}

export function normalizeQuoteText(raw: string, limit = maxQuoteCodePoints): string | null {
  const normalized = raw.replaceAll("\r\n", "\n");
  if (!normalized.trim() || normalized.includes("\0") || !isWellFormedUtf16(normalized)) return null;
  const points = [...normalized];
  const capped = points.length > limit ? points.slice(0, limit).join("") : normalized;
  return capped.trim() ? capped : null;
}

function quoteHost(node: Node | null, root: HTMLElement): HTMLElement | null {
  const element = node instanceof HTMLElement ? node : (node?.parentElement ?? null);
  const source = element?.closest<HTMLElement>("[data-email-quote-source]") ?? null;
  return source && root.contains(source) ? source : null;
}

function rangeOffsetsInElement(container: HTMLElement, range: Range): { start: number; end: number } | null {
  const prefix = document.createRange();
  prefix.selectNodeContents(container);
  prefix.setEnd(range.startContainer, range.startOffset);
  const start = prefix.toString().length;
  const end = start + range.toString().length;
  return end > start ? { start, end } : null;
}

export function sliceRawFromSourceMap(
  map: SourceTextMap,
  rawStart: number,
  rawEnd: number,
): { quote: string; start: number; end: number } | null {
  const renderedSlice = sliceWithoutSplittingSurrogates(map.rendered, rawStart, rawEnd);
  if (renderedSlice.end <= renderedSlice.start) return null;
  const sourceStart = map.starts[renderedSlice.start];
  const sourceEnd = map.ends[renderedSlice.end - 1];
  if (sourceStart === undefined || sourceEnd === undefined || sourceEnd <= sourceStart) return null;
  const rawSlice = sliceWithoutSplittingSurrogates(map.source, sourceStart, sourceEnd);
  const quote = normalizeQuoteText(rawSlice.text);
  if (!quote) return null;
  return { quote, start: rawSlice.start, end: rawSlice.start + quote.length };
}

export function extractEmailQuote(
  selection: Selection | null,
  root: HTMLElement | null,
  messages: EmailThread["messages"],
  meta: {
    subject: string | null;
    dealId: string | null;
    reviewHref: string | null;
    mapSource?: (raw: string) => SourceTextMap;
  },
): EmailQuoteSelection | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0 || !root) return null;
  const range = selection.getRangeAt(0);
  const startHost = quoteHost(range.startContainer, root);
  const endHost = quoteHost(range.endContainer, root);
  if (!startHost || startHost !== endHost) return null;
  const emailId = startHost.dataset.emailQuoteSource;
  if (!emailId) return null;
  const message = messages.find((entry) => entry.id === emailId);
  if (!message) return null;

  const part = startHost.dataset.emailQuotePart === "folded" ? message.folded : message.body;
  const fullText = startHost.textContent ?? "";
  const offsets = rangeOffsetsInElement(startHost, range);
  const sourceRaw = part ?? fullText;
  const mapper = meta.mapSource ?? mapSourceExcerpt;
  const sourceMap = mapper(sourceRaw);

  let quote: string | null = null;
  let start = 0;
  let end = 0;

  if (offsets && sourceMap.rendered === fullText) {
    const mapped = sliceRawFromSourceMap(sourceMap, offsets.start, offsets.end);
    if (mapped) {
      quote = mapped.quote;
      start = mapped.start;
      end = mapped.end;
    }
  }

  if (!quote) {
    const sliced = offsets ? sliceWithoutSplittingSurrogates(fullText, offsets.start, offsets.end) : null;
    const candidate = normalizeQuoteText(sliced?.text ?? range.toString());
    if (!candidate) return null;
    const exactIndex = sourceMap.source.indexOf(candidate);
    if (exactIndex !== -1) {
      quote = candidate;
      start = exactIndex;
      end = exactIndex + candidate.length;
    } else {
      const renderedIndex = sourceMap.rendered.indexOf(candidate);
      const mapped =
        renderedIndex !== -1 ? sliceRawFromSourceMap(sourceMap, renderedIndex, renderedIndex + candidate.length) : null;
      if (!mapped) return null;
      quote = mapped.quote;
      start = mapped.start;
      end = mapped.end;
    }
  }

  return {
    emailId,
    quote,
    start,
    end,
    sender: message.sender,
    occurredAt: message.occurredAt,
    subject: meta.subject,
    dealId: meta.dealId,
    reviewHref: meta.reviewHref,
  };
}

export function formatReplyQuote(
  selection: Pick<EmailQuoteSelection, "quote" | "sender" | "occurredAt">,
  existingBody: string,
): string {
  const dateLabel =
    selection.occurredAt && Number.isFinite(Date.parse(selection.occurredAt))
      ? quoteDate.format(new Date(selection.occurredAt))
      : null;
  const who = selection.sender || "they";
  const header = dateLabel ? `${dateLabel}, ${who} wrote:` : `${who} wrote:`;
  const quotedLines = sourceExcerptText(selection.quote)
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
  const block = `${header}\n${quotedLines}`;
  const trimmed = existingBody.trimEnd();
  return trimmed ? `${trimmed}\n\n${block}\n\n` : `${block}\n\n`;
}

export function buildDocQuoteHref(selection: EmailQuoteSelection): string {
  const query = new URLSearchParams({ email: selection.emailId });
  if (selection.dealId) query.set("deal", selection.dealId);
  const hash = new URLSearchParams({
    quote: selection.quote,
    start: String(selection.start),
    end: String(selection.end),
  });
  if (selection.sender) hash.set("sender", selection.sender);
  if (selection.subject) hash.set("subject", selection.subject);
  if (selection.occurredAt) hash.set("happened_at", selection.occurredAt);
  if (selection.reviewHref) hash.set("source_href", selection.reviewHref);
  return `/doc-chats?${query}#${hash}`;
}
