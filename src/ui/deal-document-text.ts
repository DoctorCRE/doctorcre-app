export type TextIdentity = { deal_id: string; attachment_id: string; content_hash: string };
export type TextPosition = { page: number; line: number; offset: number };
export type TextRequest = TextIdentity & Partial<TextPosition> & { max_characters?: number };
type TextFragment = TextPosition & { text: string; end_of_line: boolean };
export type TextChunk = TextIdentity & {
  schema_version: "deal-document-text.v1";
  text_format_version: "page-text.v1";
  ok: true;
} & (
    | {
        status: "produced";
        text_hash: string;
        page_count: number;
        lines: TextFragment[];
        next: (TextPosition & { content_hash: string }) | null;
      }
    | {
        status: "no_text" | "unavailable";
        reason: "not_produced" | "no_text_layer" | "unsupported_or_limits";
        text_hash: string | null;
        page_count: number | null;
        lines: [];
        next: null;
      }
  );
export type DocumentTextClient = {
  readDealDocumentText(args: TextRequest, options: { signal: AbortSignal }): Promise<unknown>;
};
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const integer = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
const hash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const keys = (value: Record<string, unknown>, allowed: string[]) =>
  Object.keys(value).every((key) => allowed.includes(key));
function position(value: Record<string, unknown>): TextPosition {
  if (!integer(value.page, 1, 1000) || !integer(value.line, 1, 500001) || !integer(value.offset, 0, 500000))
    throw Error("Invalid text address");
  return { page: value.page, line: value.line, offset: value.offset };
}
function follows(previous: TextFragment, next: TextPosition) {
  return previous.end_of_line
    ? next.offset === 0 &&
        ((next.page === previous.page && next.line === previous.line + 1) ||
          (next.page === previous.page + 1 && next.line === 1))
    : next.page === previous.page &&
        next.line === previous.line &&
        next.offset === previous.offset + Array.from(previous.text).length;
}
export function parseDocumentText(value: unknown, request: TextRequest, textHash?: string): TextChunk {
  if (
    !record(value) ||
    !keys(value, [
      "ok",
      "schema_version",
      "text_format_version",
      "deal_id",
      "attachment_id",
      "content_hash",
      "text_hash",
      "status",
      "page_count",
      "lines",
      "next",
      "reason",
    ]) ||
    value.ok !== true ||
    value.schema_version !== "deal-document-text.v1" ||
    value.text_format_version !== "page-text.v1" ||
    value.deal_id !== request.deal_id.toLowerCase() ||
    value.attachment_id !== request.attachment_id.toLowerCase() ||
    value.content_hash !== request.content_hash ||
    !hash(value.content_hash) ||
    (textHash !== undefined && value.text_hash !== textHash) ||
    !Array.isArray(value.lines) ||
    value.lines.length > 200
  )
    throw Error("Invalid document text response");
  const identity: TextIdentity & {
    ok: true;
    schema_version: "deal-document-text.v1";
    text_format_version: "page-text.v1";
  } = {
    ok: true,
    schema_version: "deal-document-text.v1",
    text_format_version: "page-text.v1",
    deal_id: request.deal_id.toLowerCase(),
    attachment_id: request.attachment_id.toLowerCase(),
    content_hash: request.content_hash,
  };
  if (value.status === "unavailable" && value.reason === "not_produced") {
    if (value.text_hash !== null || value.page_count !== null || value.lines.length || value.next !== null)
      throw Error("Invalid availability");
    return {
      ...identity,
      status: "unavailable",
      reason: "not_produced",
      text_hash: null,
      page_count: null,
      lines: [],
      next: null,
    };
  }
  if (!hash(value.text_hash) || !integer(value.page_count, 0, 1000)) throw Error("Invalid retained identity");
  if (value.status === "no_text" || value.status === "unavailable") {
    const reason = value.status === "no_text" ? "no_text_layer" : "unsupported_or_limits";
    if (value.reason !== reason || value.lines.length || value.next !== null) throw Error("Invalid availability");
    return {
      ...identity,
      status: value.status,
      reason,
      text_hash: value.text_hash,
      page_count: value.page_count,
      lines: [],
      next: null,
    };
  }
  if (value.status !== "produced" || "reason" in value || !value.lines.length || !value.page_count)
    throw Error("Invalid produced text");
  const lines: TextFragment[] = [];
  let size = 0;
  for (const fragment of value.lines) {
    if (
      !record(fragment) ||
      !keys(fragment, ["page", "line", "offset", "text", "end_of_line"]) ||
      typeof fragment.text !== "string" ||
      fragment.text.includes("\n") ||
      typeof fragment.end_of_line !== "boolean"
    )
      throw Error("Invalid text fragment");
    const address = position(fragment);
    const length = Array.from(fragment.text).length;
    size += length;
    const previous = lines.at(-1);
    if (
      address.page > value.page_count ||
      address.offset + length > 500000 ||
      (!fragment.end_of_line && !length) ||
      (previous
        ? !follows(previous, address)
        : address.page !== (request.page ?? 1) ||
          address.line !== (request.line ?? 1) ||
          address.offset !== (request.offset ?? 0))
    )
      throw Error("Invalid text continuity");
    lines.push({ ...address, text: fragment.text, end_of_line: fragment.end_of_line });
  }
  const last = lines.at(-1);
  if (!last || size > (request.max_characters ?? 16000)) throw Error("Invalid chunk size");
  let next: (TextPosition & { content_hash: string }) | null = null;
  if (value.next !== null) {
    if (
      !record(value.next) ||
      !keys(value.next, ["content_hash", "page", "line", "offset"]) ||
      value.next.content_hash !== request.content_hash
    )
      throw Error("Invalid continuation");
    const address = position(value.next);
    if (address.page > value.page_count || !follows(last, address)) throw Error("Nonadvancing continuation");
    next = { ...address, content_hash: request.content_hash };
  } else if (!last.end_of_line || last.page !== value.page_count) throw Error("Incomplete text");
  return { ...identity, status: "produced", text_hash: value.text_hash, page_count: value.page_count, lines, next };
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const emailPattern = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z]$/;
const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const isUuid = (value: unknown): value is string => typeof value === "string" && uuidPattern.test(value);
const isNonEmptyString = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

export function isWellFormedUtf16(text: string): boolean {
  return !loneSurrogate.test(text);
}

export function splitsSurrogatePair(text: string, offset: number): boolean {
  return (
    offset > 0 &&
    offset < text.length &&
    isHighSurrogate(text.charCodeAt(offset - 1)) &&
    isLowSurrogate(text.charCodeAt(offset))
  );
}

export type EngineDocumentExtraction = {
  document_id: string;
  content_hash: string;
  extraction_id: string | null;
  pages: string[];
};

export type ProducedDocumentExtraction = {
  document_id: string;
  content_hash: string;
  extraction_id: string;
  pages: string[];
};

export type ClauseAnchor = {
  document_id: string;
  content_hash: string;
  extraction_id: string;
  page: number;
  start: number;
  end: number;
  quote: string;
};

export type DocumentClauseContext = {
  kind: "deal";
  id: string;
  clause: ClauseAnchor;
};

export type ClauseRangeCheck =
  | "ok"
  | "page_mismatch"
  | "range_mismatch"
  | "quote_mismatch"
  | "empty_quote"
  | "quote_too_long";

export function snapUtf16Range(
  pageText: string,
  rawStart: number,
  rawEnd: number,
): { start: number; end: number } | null {
  if (!Number.isSafeInteger(rawStart) || !Number.isSafeInteger(rawEnd)) return null;
  const clampedA = Math.max(0, Math.min(pageText.length, rawStart));
  const clampedB = Math.max(0, Math.min(pageText.length, rawEnd));
  let start = Math.min(clampedA, clampedB);
  let end = Math.max(clampedA, clampedB);
  if (end <= start) return null;
  if (splitsSurrogatePair(pageText, start)) start -= 1;
  if (splitsSurrogatePair(pageText, end)) end += 1;
  if (end <= start || end > pageText.length) return null;
  return { start, end };
}

export function verifyClauseRange(
  pages: string[],
  selection: { page: number; start: number; end: number; quote: string },
): ClauseRangeCheck {
  if (!integer(selection.page, 1, 1000)) return "page_mismatch";
  const pageText = pages[selection.page - 1];
  if (pageText === undefined) return "page_mismatch";
  if (
    !integer(selection.start, 0, 500000) ||
    !integer(selection.end, 1, 500000) ||
    selection.end <= selection.start ||
    selection.end > pageText.length ||
    splitsSurrogatePair(pageText, selection.start) ||
    splitsSurrogatePair(pageText, selection.end)
  )
    return "range_mismatch";
  const slice = pageText.slice(selection.start, selection.end);
  if (!isWellFormedUtf16(slice) || slice !== selection.quote) return "quote_mismatch";
  if (selection.quote.includes("\0") || selection.quote.trim().length === 0) return "empty_quote";
  if (Array.from(selection.quote).length > 4000) return "quote_too_long";
  return "ok";
}

export function buildClauseAnchor(
  extraction: ProducedDocumentExtraction,
  page: number,
  rawStart: number,
  rawEnd: number,
): ClauseAnchor | null {
  const pageText = extraction.pages[page - 1];
  if (pageText === undefined) return null;
  const snapped = snapUtf16Range(pageText, rawStart, rawEnd);
  if (!snapped) return null;
  const quote = pageText.slice(snapped.start, snapped.end);
  if (verifyClauseRange(extraction.pages, { page, start: snapped.start, end: snapped.end, quote }) !== "ok")
    return null;
  return {
    document_id: extraction.document_id.toLowerCase(),
    content_hash: extraction.content_hash,
    extraction_id: extraction.extraction_id.toLowerCase(),
    page,
    start: snapped.start,
    end: snapped.end,
    quote,
  };
}

export function buildDocumentClauseContext(dealId: string, anchor: ClauseAnchor): DocumentClauseContext {
  return {
    kind: "deal",
    id: dealId.toLowerCase(),
    clause: {
      document_id: anchor.document_id.toLowerCase(),
      content_hash: anchor.content_hash,
      extraction_id: anchor.extraction_id.toLowerCase(),
      page: anchor.page,
      start: anchor.start,
      end: anchor.end,
      quote: anchor.quote,
    },
  };
}

export function parseEngineDocumentExtraction(
  value: unknown,
  expected: { document_id: string; extraction_id?: string | null },
): EngineDocumentExtraction {
  if (
    !record(value) ||
    !isUuid(value.document_id) ||
    value.document_id.toLowerCase() !== expected.document_id.toLowerCase() ||
    !hash(value.content_hash) ||
    (value.extraction_id !== null && !isUuid(value.extraction_id)) ||
    !Array.isArray(value.pages) ||
    !value.pages.every((page): page is string => typeof page === "string")
  )
    throw Error("Invalid document extraction response");
  const extractionId = value.extraction_id === null ? null : value.extraction_id.toLowerCase();
  if (extractionId === null && value.pages.length > 0) throw Error("Invalid empty extraction");
  if (expected.extraction_id && extractionId !== expected.extraction_id.toLowerCase())
    throw Error("Mismatched document extraction");
  return {
    document_id: value.document_id.toLowerCase(),
    content_hash: value.content_hash,
    extraction_id: extractionId,
    pages: value.pages,
  };
}

type DealClauseCommentCommon = {
  id: string;
  revision: number;
  deal_id: string;
  document_id: string;
  extraction_id: string;
  comment: string;
  author_user_id: string;
  author_slug: string;
  author_label: string;
  can_edit: boolean;
  can_delete: boolean;
  created_at: string;
  updated_at: string;
};

export type AvailableDealClauseComment = DealClauseCommentCommon & {
  content_hash: string;
  page: number;
  start: number;
  end: number;
  quote: string;
  open_text_href: string;
  available: true;
};

type UnavailableDealClauseComment = DealClauseCommentCommon & {
  available: false;
  unavailable: true;
};

export type DealClauseComment = AvailableDealClauseComment | UnavailableDealClauseComment;

export type SuggestedRecipient = {
  party_id: string;
  name: string;
  role: "attorney";
  email: string;
};

export type DealClauseCommentsResponse = {
  deal_id: string;
  document_id: string;
  content_hash: string;
  comments: DealClauseComment[];
  suggested_recipients: SuggestedRecipient[];
};

export type DealNoteCitationReceipt = {
  activity_id: string;
  deal_id: string;
  summary: string;
  citation: {
    activity_id: string;
    deal_id: string;
    document_id: string;
    document_name: string;
    content_hash: string;
    extraction_id: string;
    comment_id: string | null;
    page: number;
    start: number;
    end: number;
    quote: string;
    open_text_href: string;
    available: true;
  };
};

export type ClauseEmailDraftReceipt = {
  draft_id: string;
  conversation_id: string;
  turn_id: string;
  version: number;
  state: "pending";
  approved: false;
  mailbox_user_id: string;
  target: { kind: "deal"; id: string };
  recipients: string[];
  subject: string;
  body: string;
  review_href: string;
  comments: Array<ClauseAnchor & { id: string; revision: number }>;
};

export type DocClauseTurnReceipt = {
  conversation_id: string;
  turn_id: string;
  state: string;
  chat_href: string;
};

function parseClauseComment(value: unknown): DealClauseComment {
  if (
    !record(value) ||
    !isUuid(value.id) ||
    !integer(value.revision, 1, 2147483647) ||
    !isUuid(value.deal_id) ||
    !isUuid(value.document_id) ||
    !isUuid(value.extraction_id) ||
    typeof value.comment !== "string" ||
    !isUuid(value.author_user_id) ||
    typeof value.author_slug !== "string" ||
    typeof value.author_label !== "string" ||
    typeof value.can_edit !== "boolean" ||
    typeof value.can_delete !== "boolean" ||
    typeof value.created_at !== "string" ||
    typeof value.updated_at !== "string" ||
    typeof value.available !== "boolean"
  )
    throw Error("Invalid clause comment");
  const common: DealClauseCommentCommon = {
    id: value.id.toLowerCase(),
    revision: value.revision,
    deal_id: value.deal_id.toLowerCase(),
    document_id: value.document_id.toLowerCase(),
    extraction_id: value.extraction_id.toLowerCase(),
    comment: value.comment,
    author_user_id: value.author_user_id.toLowerCase(),
    author_slug: value.author_slug,
    author_label: value.author_label,
    can_edit: value.can_edit,
    can_delete: value.can_delete,
    created_at: value.created_at,
    updated_at: value.updated_at,
  };
  if (!value.available) {
    if (value.unavailable !== true || "quote" in value) throw Error("Invalid unavailable clause comment");
    return { ...common, available: false, unavailable: true };
  }
  if (
    !hash(value.content_hash) ||
    !integer(value.page, 1, 1000) ||
    !integer(value.start, 0, 500000) ||
    !integer(value.end, 1, 500000) ||
    value.end <= value.start ||
    typeof value.quote !== "string" ||
    typeof value.open_text_href !== "string"
  )
    throw Error("Invalid available clause comment");
  return {
    ...common,
    content_hash: value.content_hash,
    page: value.page,
    start: value.start,
    end: value.end,
    quote: value.quote,
    open_text_href: value.open_text_href,
    available: true,
  };
}

function parseSuggestedRecipient(value: unknown): SuggestedRecipient {
  if (
    !record(value) ||
    !isUuid(value.party_id) ||
    !isNonEmptyString(value.name) ||
    value.role !== "attorney" ||
    typeof value.email !== "string" ||
    !emailPattern.test(value.email.toLowerCase())
  )
    throw Error("Invalid suggested recipient");
  return {
    party_id: value.party_id.toLowerCase(),
    name: value.name,
    role: "attorney",
    email: value.email.toLowerCase(),
  };
}

export function parseClauseCommentsResponse(value: unknown): DealClauseCommentsResponse {
  if (
    !record(value) ||
    !isUuid(value.deal_id) ||
    !isUuid(value.document_id) ||
    !hash(value.content_hash) ||
    !Array.isArray(value.comments) ||
    !Array.isArray(value.suggested_recipients)
  )
    throw Error("Invalid clause comments response");
  return {
    deal_id: value.deal_id.toLowerCase(),
    document_id: value.document_id.toLowerCase(),
    content_hash: value.content_hash,
    comments: value.comments.map(parseClauseComment),
    suggested_recipients: value.suggested_recipients.map(parseSuggestedRecipient),
  };
}

export function parseDealNoteReceipt(value: unknown): DealNoteCitationReceipt {
  if (
    !record(value) ||
    !isUuid(value.activity_id) ||
    !isUuid(value.deal_id) ||
    typeof value.summary !== "string" ||
    !record(value.citation)
  )
    throw Error("Invalid deal note receipt");
  const cite = value.citation;
  if (
    !isUuid(cite.activity_id) ||
    !isUuid(cite.deal_id) ||
    !isUuid(cite.document_id) ||
    typeof cite.document_name !== "string" ||
    !hash(cite.content_hash) ||
    !isUuid(cite.extraction_id) ||
    (cite.comment_id !== null && !isUuid(cite.comment_id)) ||
    !integer(cite.page, 1, 1000) ||
    !integer(cite.start, 0, 500000) ||
    !integer(cite.end, 1, 500000) ||
    typeof cite.quote !== "string" ||
    typeof cite.open_text_href !== "string" ||
    cite.available !== true
  )
    throw Error("Invalid note citation");
  return {
    activity_id: value.activity_id.toLowerCase(),
    deal_id: value.deal_id.toLowerCase(),
    summary: value.summary,
    citation: {
      activity_id: cite.activity_id.toLowerCase(),
      deal_id: cite.deal_id.toLowerCase(),
      document_id: cite.document_id.toLowerCase(),
      document_name: cite.document_name,
      content_hash: cite.content_hash,
      extraction_id: cite.extraction_id.toLowerCase(),
      comment_id: cite.comment_id === null ? null : cite.comment_id.toLowerCase(),
      page: cite.page,
      start: cite.start,
      end: cite.end,
      quote: cite.quote,
      open_text_href: cite.open_text_href,
      available: true,
    },
  };
}

export function parseClauseEmailDraftReceipt(value: unknown): ClauseEmailDraftReceipt {
  if (
    !record(value) ||
    !isUuid(value.draft_id) ||
    !isUuid(value.conversation_id) ||
    !isUuid(value.turn_id) ||
    !integer(value.version, 1, 2147483647) ||
    value.state !== "pending" ||
    value.approved !== false ||
    !isUuid(value.mailbox_user_id) ||
    !record(value.target) ||
    value.target.kind !== "deal" ||
    !isUuid(value.target.id) ||
    !Array.isArray(value.recipients) ||
    !value.recipients.every((item): item is string => typeof item === "string") ||
    typeof value.subject !== "string" ||
    typeof value.body !== "string" ||
    typeof value.review_href !== "string" ||
    !Array.isArray(value.comments)
  )
    throw Error("Invalid clause email draft receipt");
  const comments = value.comments.map((entry: unknown) => {
    if (
      !record(entry) ||
      !isUuid(entry.id) ||
      !integer(entry.revision, 1, 2147483647) ||
      !isUuid(entry.document_id) ||
      !hash(entry.content_hash) ||
      !isUuid(entry.extraction_id) ||
      !integer(entry.page, 1, 1000) ||
      !integer(entry.start, 0, 500000) ||
      !integer(entry.end, 1, 500000) ||
      typeof entry.quote !== "string"
    )
      throw Error("Invalid draft comment snapshot");
    return {
      id: entry.id.toLowerCase(),
      revision: entry.revision,
      document_id: entry.document_id.toLowerCase(),
      content_hash: entry.content_hash,
      extraction_id: entry.extraction_id.toLowerCase(),
      page: entry.page,
      start: entry.start,
      end: entry.end,
      quote: entry.quote,
    };
  });
  return {
    draft_id: value.draft_id.toLowerCase(),
    conversation_id: value.conversation_id.toLowerCase(),
    turn_id: value.turn_id.toLowerCase(),
    version: value.version,
    state: "pending",
    approved: false,
    mailbox_user_id: value.mailbox_user_id.toLowerCase(),
    target: { kind: "deal", id: value.target.id.toLowerCase() },
    recipients: value.recipients,
    subject: value.subject,
    body: value.body,
    review_href: value.review_href,
    comments,
  };
}

export function docReviewHref(conversationId: string, turnId: string): string {
  return `/doc-chats?chat=${encodeURIComponent(conversationId.toLowerCase())}&turn=${encodeURIComponent(turnId.toLowerCase())}`;
}

export function dealClauseHref(dealId: string, documentId: string, extractionId: string, page: number): string {
  return `/deals?deal=${encodeURIComponent(dealId.toLowerCase())}&document=${encodeURIComponent(documentId.toLowerCase())}&extraction=${encodeURIComponent(extractionId.toLowerCase())}&page=${page}`;
}

export function parseEmailRecipientList(raw: string): { valid: string[]; invalid: string[] } {
  const seen = new Set<string>();
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const piece of raw.split(/[\s,;]+/)) {
    const trimmed = piece.trim().toLowerCase();
    if (!trimmed) continue;
    if (!emailPattern.test(trimmed)) {
      invalid.push(trimmed);
      continue;
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      valid.push(trimmed);
    }
  }
  return { valid, invalid };
}

export class ClauseApiError extends Error {
  status: number;
  code: string;
  fields: string[];
  reason: string | undefined;
  hold_reason: string | undefined;
  revision: number | undefined;
  comment_id: string | undefined;
  current_revision: number | undefined;

  constructor(status: number, payload: unknown) {
    const body = record(payload) ? payload : {};
    const code = typeof body.error === "string" ? body.error : "request_failed";
    super(code);
    this.status = status;
    this.code = code;
    this.fields = Array.isArray(body.fields)
      ? body.fields.filter((item): item is string => typeof item === "string")
      : [];
    this.reason = typeof body.reason === "string" ? body.reason : undefined;
    this.hold_reason = typeof body.hold_reason === "string" ? body.hold_reason : undefined;
    this.revision = typeof body.revision === "number" ? body.revision : undefined;
    this.comment_id = typeof body.comment_id === "string" ? body.comment_id : undefined;
    this.current_revision = typeof body.current_revision === "number" ? body.current_revision : undefined;
  }
}

type CreateCommentInput = {
  idempotency_key: string;
  content_hash: string;
  extraction_id: string;
  page: number;
  start: number;
  end: number;
  quote: string;
  comment: string;
};

type EditCommentInput = {
  idempotency_key: string;
  revision: number;
  comment: string;
};

type DeleteCommentInput = {
  idempotency_key: string;
  revision: number;
};

type FileNoteInput =
  | {
      idempotency_key: string;
      content_hash: string;
      extraction_id: string;
      page: number;
      start: number;
      end: number;
      quote: string;
      text?: string;
    }
  | {
      idempotency_key: string;
      comment_id: string;
      revision?: number;
      text?: string;
    };

type PrepareEmailDraftInput = {
  idempotency_key: string;
  comments: Array<{ id: string; revision: number }>;
  recipients?: string[];
  subject?: string;
  body?: string;
};

type AskDocClauseInput = {
  idempotency_key: string;
  question: string;
  context: DocumentClauseContext;
};

export type EngineRequestFn = (path: string, init?: RequestInit) => Promise<Response>;

export type DealClauseCommentsClient = {
  readExtraction(
    dealId: string,
    documentId: string,
    extractionId: string | null | undefined,
    options: { signal: AbortSignal },
  ): Promise<EngineDocumentExtraction>;
  listComments(
    dealId: string,
    documentId: string,
    options: { signal: AbortSignal },
  ): Promise<DealClauseCommentsResponse>;
  createComment(
    dealId: string,
    documentId: string,
    body: CreateCommentInput,
    options: { signal: AbortSignal },
  ): Promise<DealClauseComment>;
  editComment(
    dealId: string,
    documentId: string,
    commentId: string,
    body: EditCommentInput,
    options: { signal: AbortSignal },
  ): Promise<DealClauseComment>;
  deleteComment(
    dealId: string,
    documentId: string,
    commentId: string,
    body: DeleteCommentInput,
    options: { signal: AbortSignal },
  ): Promise<{ ok: true; id: string; deleted: true }>;
  fileNote(
    dealId: string,
    documentId: string,
    body: FileNoteInput,
    options: { signal: AbortSignal },
  ): Promise<DealNoteCitationReceipt>;
  prepareEmailDraft(
    dealId: string,
    body: PrepareEmailDraftInput,
    options: { signal: AbortSignal },
  ): Promise<ClauseEmailDraftReceipt>;
  askDocClause(body: AskDocClauseInput, options: { signal: AbortSignal }): Promise<DocClauseTurnReceipt>;
};

async function requestJson(request: EngineRequestFn, path: string, init: RequestInit): Promise<unknown> {
  const response = await request(path, init);
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new ClauseApiError(response.status, payload);
  return payload;
}

export function createDealClauseCommentsClient(request: EngineRequestFn): DealClauseCommentsClient {
  const dealBase = (dealId: string) => `/api/engine/deals/${encodeURIComponent(dealId.toLowerCase())}`;
  const docBase = (dealId: string, documentId: string) =>
    `${dealBase(dealId)}/documents/${encodeURIComponent(documentId.toLowerCase())}`;
  const postJson = (path: string, body: unknown, signal: AbortSignal) =>
    requestJson(request, path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });

  return {
    async readExtraction(dealId, documentId, extractionId, { signal }) {
      const query = extractionId
        ? `extraction_id=${encodeURIComponent(extractionId.toLowerCase())}`
        : "include_extraction=true";
      const payload = await requestJson(request, `${docBase(dealId, documentId)}/text?${query}`, { signal });
      return parseEngineDocumentExtraction(payload, {
        document_id: documentId,
        ...(extractionId ? { extraction_id: extractionId } : {}),
      });
    },
    async listComments(dealId, documentId, { signal }) {
      const payload = await requestJson(request, `${docBase(dealId, documentId)}/comments`, { signal });
      return parseClauseCommentsResponse(payload);
    },
    async createComment(dealId, documentId, body, { signal }) {
      const payload = await postJson(`${docBase(dealId, documentId)}/comments`, body, signal);
      return parseClauseComment(payload);
    },
    async editComment(dealId, documentId, commentId, body, { signal }) {
      const payload = await postJson(
        `${docBase(dealId, documentId)}/comments/${encodeURIComponent(commentId.toLowerCase())}/edit`,
        body,
        signal,
      );
      return parseClauseComment(payload);
    },
    async deleteComment(dealId, documentId, commentId, body, { signal }) {
      const payload = await postJson(
        `${docBase(dealId, documentId)}/comments/${encodeURIComponent(commentId.toLowerCase())}/delete`,
        body,
        signal,
      );
      if (!record(payload) || payload.ok !== true || !isUuid(payload.id) || payload.deleted !== true)
        throw Error("Invalid delete comment receipt");
      return { ok: true, id: payload.id.toLowerCase(), deleted: true };
    },
    async fileNote(dealId, documentId, body, { signal }) {
      const payload = await postJson(`${docBase(dealId, documentId)}/notes`, body, signal);
      return parseDealNoteReceipt(payload);
    },
    async prepareEmailDraft(dealId, body, { signal }) {
      const payload = await postJson(`${dealBase(dealId)}/document-comments/email-draft`, body, signal);
      return parseClauseEmailDraftReceipt(payload);
    },
    async askDocClause(body, { signal }) {
      const payload = await postJson("/api/engine/doc/turns", body, signal);
      if (
        !record(payload) ||
        !isUuid(payload.conversation_id) ||
        !record(payload.turn) ||
        !isUuid(payload.turn.id) ||
        typeof payload.turn.state !== "string"
      )
        throw Error("Invalid Doc turn receipt");
      const conversationId = payload.conversation_id.toLowerCase();
      const turnId = payload.turn.id.toLowerCase();
      return {
        conversation_id: conversationId,
        turn_id: turnId,
        state: payload.turn.state,
        chat_href: docReviewHref(conversationId, turnId),
      };
    },
  };
}
