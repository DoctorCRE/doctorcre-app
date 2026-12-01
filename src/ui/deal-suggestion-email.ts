import { type EmailThread, emailThread } from "./home/email-thread.ts";
import { object } from "./home/inbox.tsx";
import { redactEmailAddresses, sourceExcerptText } from "./home/source-excerpt.ts";

export { redactEmailAddresses };

const sentAt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

const paragraphs = (text: string | null) =>
  redactEmailAddresses(sourceExcerptText(text ?? ""))
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);

type SuggestionEmail = { sender: string; occurredAt: string; sent: string; paragraphs: string[] };

/** The suggestion's email as the engine answers it: sender and time, then its paragraphs. Null when unreadable. */
export function suggestionEmail(read: unknown, emailId: string): SuggestionEmail | null {
  const { messages } = object(read) ? emailThread(read) : { messages: [] };
  const message = messages.find(({ id }) => id === emailId) ?? messages.at(-1);
  const text = paragraphs(message?.body ?? null);
  if (!message || !text.length) return null;
  const { sender, occurredAt } = message;
  return {
    sender: sender ?? "an unknown sender",
    occurredAt,
    sent: sentAt.format(new Date(occurredAt)),
    paragraphs: text,
  };
}

type ConversationMessage = SuggestionEmail &
  Pick<EmailThread["messages"][number], "id" | "body" | "folded" | "sendOutcome"> & {
    earlier: string[];
  };

/** A filed email's conversation as the engine answers it, oldest first, each message with its folded earlier text. */
export function emailConversation(read: unknown): ConversationMessage[] {
  const { messages } = object(read) ? emailThread(read) : { messages: [] };
  return messages.map(({ id, sender, occurredAt, body, folded, sendOutcome }) => ({
    id,
    sender: sender ?? "an unknown sender",
    occurredAt,
    sent: sentAt.format(new Date(occurredAt)),
    body,
    folded,
    paragraphs: paragraphs(body),
    earlier: paragraphs(folded),
    sendOutcome,
  }));
}
