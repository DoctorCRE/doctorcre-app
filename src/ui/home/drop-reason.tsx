import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { TextDraft } from "./draft-edits.ts";
import { type DropCategory, EMPTY_DROP_REASONS, readDropReasons } from "./drop-reasons.ts";

export function DropReason({
  title,
  heading = "Drop this card?",
  category = null,
  draft,
  cancel,
  confirm,
}: {
  title: string;
  heading?: string;
  category?: DropCategory | null;
  draft: TextDraft | undefined;
  cancel(): void;
  confirm(reason: string): void;
}) {
  const [reason, setReason] = useState(() => draft?.read() ?? "");
  const accept = (text: string) => {
    draft?.write("");
    confirm(text);
  };
  const { data: reasons = EMPTY_DROP_REASONS, isPending } = useQuery({
    queryKey: ["home-drop-reasons", category],
    queryFn: () => (category ? readDropReasons(category) : Promise.resolve(EMPTY_DROP_REASONS)),
    enabled: category !== null,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });
  const pending = category !== null && isPending;
  return (
    <dialog
      className="inbox-snooze drop-reason"
      aria-label="Drop with a reason"
      ref={(node) => {
        if (node && !node.open) node.showModal();
      }}
      onClose={(event) => {
        if (event.currentTarget.returnValue === "drop" && reason.trim()) accept(reason.trim());
        else {
          draft?.write("");
          cancel();
        }
      }}
    >
      <h2>{heading}</h2>
      <p className="drop-reason-title">{title}</p>
      {reasons.length > 0 ? (
        <fieldset className="drop-chips">
          <legend className="sr-only">Common reasons</legend>
          {reasons.map((choice) => (
            <button key={choice} type="button" className="drop-chip" onClick={() => accept(choice)}>
              {choice}
            </button>
          ))}
        </fieldset>
      ) : (
        pending && <div className="drop-chips" aria-hidden="true" />
      )}
      <form method="dialog">
        <label>
          Reason for dropping
          <textarea
            autoFocus
            maxLength={500}
            value={reason}
            onChange={(event) => {
              const text = event.currentTarget.value;
              setReason(text);
              draft?.write(text, { evictOnFailure: true });
            }}
          />
        </label>
        <div className="drop-reason-actions">
          <button type="submit" value="drop" disabled={!reason.trim()}>
            Drop
          </button>
          <button type="submit" value="cancel">
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}
