import { type SendOutcome, sendOutcomeLabel } from "./send-outcome.ts";

export function SendOutcomeBadge({ outcome }: Pick<SendOutcome, "outcome">) {
  return (
    <span className="send-outcome" data-outcome={outcome}>
      <span aria-hidden="true" />
      {sendOutcomeLabel(outcome)}
    </span>
  );
}
