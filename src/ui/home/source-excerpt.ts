export type SourceTextMap = Readonly<{
  source: string;
  rendered: string;
  starts: readonly number[];
  ends: readonly number[];
}>;

const specialTokenPattern = /\uFEFF|&(?:#(?:\d{1,7}|[xX][0-9a-fA-F]{1,6});|[A-Za-z][A-Za-z0-9]{1,31};)/g;
const namedEntities = new Map<string, string>([
  ["&amp;", "&"],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&apos;", "'"],
  ["&nbsp;", "\u00a0"],
]);

let sharedDecoder: HTMLTextAreaElement | null = null;

function decodeEntityToken(token: string): string {
  if (typeof document !== "undefined") {
    sharedDecoder ??= document.createElement("textarea");
    sharedDecoder.innerHTML = token;
    return sharedDecoder.textContent.replaceAll("\uFEFF", "");
  }
  const named = namedEntities.get(token);
  if (named !== undefined) return named;
  if (token.startsWith("&#")) {
    const body = token.slice(2, -1);
    const codePoint =
      body.startsWith("x") || body.startsWith("X") ? Number.parseInt(body.slice(1), 16) : Number.parseInt(body, 10);
    if (Number.isSafeInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff) {
      if (codePoint === 0xfeff) return "";
      if (codePoint < 0xd800 || codePoint > 0xdfff) return String.fromCodePoint(codePoint);
    }
  }
  return token;
}

function pushIdentityRange(starts: number[], ends: number[], from: number, to: number) {
  if (to <= from) return;
  for (const offset of Array.from({ length: to - from }, (_, index) => from + index)) {
    starts.push(offset);
    ends.push(offset + 1);
  }
}

function pushRepeated(target: number[], value: number, count: number) {
  for (const _ of Array.from({ length: count })) target.push(value);
}

function pushSlice(target: number[], values: readonly number[], from: number, to: number) {
  for (const value of values.slice(from, to)) target.push(value);
}

export function mapSourceExcerpt(text: string): SourceTextMap {
  const source = text.replaceAll("\r\n", "\n");
  if (!source.includes("&") && !source.includes("\uFEFF")) {
    const starts = Array.from({ length: source.length }, (_, index) => index);
    return { source, rendered: source, starts, ends: starts.map((index) => index + 1) };
  }

  let rendered = "";
  const starts: number[] = [];
  const ends: number[] = [];
  let cursor = 0;

  for (const match of source.matchAll(specialTokenPattern)) {
    const index = match.index ?? 0;
    const token = match[0];
    if (index > cursor) {
      rendered += source.slice(cursor, index);
      pushIdentityRange(starts, ends, cursor, index);
    }
    if (token !== "\uFEFF") {
      const decoded = decodeEntityToken(token);
      if (decoded !== token) {
        rendered += decoded;
        pushRepeated(starts, index, decoded.length);
        pushRepeated(ends, index + token.length, decoded.length);
      } else {
        rendered += token;
        pushIdentityRange(starts, ends, index, index + token.length);
      }
    }
    cursor = index + token.length;
  }

  if (cursor < source.length) {
    rendered += source.slice(cursor);
    pushIdentityRange(starts, ends, cursor, source.length);
  }
  return { source, rendered, starts, ends };
}

export function sourceExcerptText(text: string): string {
  if (!text.includes("&")) return text.replaceAll("\uFEFF", "");
  return mapSourceExcerpt(text).rendered;
}

const bareEmailAddress =
  /(?:"(?:\\[^\r\n]|[^"\\\r\n])+"|[\p{L}\p{N}.!#$%&'*+/=?^_`{|}~-]+)@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const emailAddressInText = new RegExp(
  String.raw`(?:"([^"\r\n]+)"[ \t]*)?<${bareEmailAddress.source}>|${bareEmailAddress.source}`,
  "gu",
);

/** Drops addresses from text partners read, keeping a quoted display name. */
export function redactEmailAddresses(text: string): string {
  return text.replace(emailAddressInText, (_, name?: string) => name?.replace(bareEmailAddress, "") ?? "");
}

/** Maps redacted paragraph-concatenated Deal Activity text back to exact raw source spans. */
export function mapConversationParagraphs(text: string): SourceTextMap {
  const base = mapSourceExcerpt(text);
  let redacted = "";
  const rStarts: number[] = [];
  const rEnds: number[] = [];
  let cursor = 0;

  for (const match of base.rendered.matchAll(emailAddressInText)) {
    const index = match.index ?? 0;
    if (index > cursor) {
      redacted += base.rendered.slice(cursor, index);
      pushSlice(rStarts, base.starts, cursor, index);
      pushSlice(rEnds, base.ends, cursor, index);
    }
    const name = match[1];
    if (name) {
      const cleanName = name.replace(bareEmailAddress, "");
      const spanStart = base.starts[index] ?? 0;
      const spanEnd = base.ends[index + match[0].length - 1] ?? spanStart;
      redacted += cleanName;
      pushRepeated(rStarts, spanStart, cleanName.length);
      pushRepeated(rEnds, spanEnd, cleanName.length);
    }
    cursor = index + match[0].length;
  }
  if (cursor < base.rendered.length) {
    redacted += base.rendered.slice(cursor);
    pushSlice(rStarts, base.starts, cursor, base.rendered.length);
    pushSlice(rEnds, base.ends, cursor, base.rendered.length);
  }

  let rendered = "";
  const starts: number[] = [];
  const ends: number[] = [];
  const pushSegment = (from: number, to: number) => {
    const segment = redacted.slice(from, to);
    const trimmed = segment.trim();
    if (!trimmed) return;
    const lead = segment.length - segment.trimStart().length;
    const start = from + lead;
    const end = start + trimmed.length;
    rendered += trimmed;
    pushSlice(starts, rStarts, start, end);
    pushSlice(ends, rEnds, start, end);
  };
  let segStart = 0;
  for (const sep of redacted.matchAll(/\n\s*\n/g)) {
    const sepIdx = sep.index ?? 0;
    pushSegment(segStart, sepIdx);
    segStart = sepIdx + sep[0].length;
  }
  pushSegment(segStart, redacted.length);
  return { source: base.source, rendered, starts, ends };
}
