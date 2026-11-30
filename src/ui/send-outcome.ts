type Outcome = "pending" | "confirmed_sent" | "failed";

const labels: Record<Outcome, string> = {
  pending: "Pending",
  confirmed_sent: "Confirmed sent",
  failed: "Failed",
};

export type SendOutcome = {
  outcome: Outcome;
  draft_id: string;
  version: number;
  attempt_id: string | null;
  email_activity_id: string | null;
  failure_reason: string | null;
  retry_eligible: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSendOutcome(value: unknown): value is SendOutcome {
  if (!isRecord(value)) return false;
  const { outcome, draft_id, version, attempt_id, email_activity_id, failure_reason } = value;
  return (
    (outcome === "pending" || outcome === "confirmed_sent" || outcome === "failed") &&
    typeof draft_id === "string" &&
    typeof version === "number" &&
    Number.isSafeInteger(version) &&
    (attempt_id === null || typeof attempt_id === "string") &&
    (email_activity_id === null || typeof email_activity_id === "string") &&
    (failure_reason === null || typeof failure_reason === "string") &&
    typeof value.retry_eligible === "boolean"
  );
}

export function sendOutcome(value: unknown): SendOutcome | null {
  return isSendOutcome(value) ? value : null;
}

export function sendOutcomeLabel(outcome: Outcome) {
  return labels[outcome];
}

export function filedSendOutcomeHtml(value: unknown, activityId: unknown): string {
  const delivery = sendOutcome(value);
  return delivery?.outcome === "confirmed_sent" && activityId && delivery.email_activity_id === activityId
    ? `<span class="send-outcome" data-outcome="${delivery.outcome}"><span aria-hidden="true"></span>${sendOutcomeLabel(delivery.outcome)}</span>`
    : "";
}
