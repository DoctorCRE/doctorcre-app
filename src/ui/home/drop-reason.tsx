import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { type DropCategory, EMPTY_DROP_REASONS, readDropReasons } from "./drop-reasons.ts";

export function DropReason({
  title,
  heading = "Drop this card?",
  category = null,
  draftKey,
  cancel,
  confirm,
}: {
  title: string;
  heading?: string;
  category?: DropCategory | null;
  draftKey?: string;
  cancel(): void;
  confirm(reason: string): void;
}) {
  const [reason, setReason] = useState("");
  const [ready, setReady] = useState(false);
  const draft = useRef<
    { read(): string; write(text: string, options?: { evictOnFailure: boolean }): void } | undefined
  >(undefined);
  useEffect(() => {
    let live = true;
    void import(new URL("./private-session.js", import.meta.url).href).then(({ privateSession }) => {
      const stored = privateSession()?.textDraft("home-drop-reason", draftKey ?? title);
      if (!live) return;
      setReady(true);
      if (!stored) return;
      draft.current = stored;
      setReason((current) => {
        if (current) stored.write(current, { evictOnFailure: true });
        return current || stored.read();
      });
    });
    return () => {
      live = false;
    };
  }, [draftKey, title]);
  const save = (text: string) => {
    setReason(text);
    draft.current?.write(text, { evictOnFailure: true });
  };
  const accept = (text: string) => {
    draft.current?.write("", { evictOnFailure: true });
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
          draft.current?.write("", { evictOnFailure: true });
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
            disabled={!ready}
            maxLength={500}
            value={reason}
            onChange={(event) => save(event.target.value)}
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
