import { type ReactNode, useRef } from "react";
import { formatFullCentralDate, type MovesFilter } from "./bento.ts";
import { draftReference } from "./engine-review";
import type { InboxItem } from "./inbox";

export function HomeActions({
  today,
  cover,
  criticalPill,
  primaryAdd = true,
  restricted = false,
}: {
  today: string;
  cover?: ReactNode;
  criticalPill?: ReactNode;
  primaryAdd?: boolean;
  restricted?: boolean;
}) {
  const add = useRef<HTMLDialogElement>(null);
  function quickAdd() {
    if (!document.querySelector(".quick-add-trigger[data-quick-add-trigger]")) add.current?.showModal();
  }
  return (
    <section aria-label="Home actions" className="home-utility">
      <div className="home-utility-date">
        <h1 tabIndex={-1}>
          <time dateTime={today}>{formatFullCentralDate(today)}</time>
        </h1>
        {!restricted && criticalPill}
      </div>
      {!restricted && (
        <div className="home-utility-controls">
          {cover}
          <a href="/doc-chats#home=catch-up">Ask Doc: Catch me up</a>
          <button
            type="button"
            className={primaryAdd ? "home-btn-primary" : undefined}
            aria-haspopup="dialog"
            data-quick-add-trigger=""
            onClick={quickAdd}
          >
            + Add
          </button>
          <dialog ref={add} className="home-quick-add" aria-labelledby="home-quick-add-title">
            <h2 id="home-quick-add-title">Quick add</h2>
            <a href="/doc-chats#home=next-step">Add a next step with Doc</a>
            <a
              href="/calls"
              onClick={(event) => {
                const call = document.querySelector<HTMLButtonElement>("#callModeButton:not([hidden]):not(:disabled)");
                if (!call) return;
                event.preventDefault();
                add.current?.close();
                call.click();
              }}
            >
              Record a call
            </a>
            <form method="dialog">
              <button type="submit">Close</button>
            </form>
          </dialog>
        </div>
      )}
    </section>
  );
}

export type QueueFilter = "all" | "reply" | "partner" | "doc";

export function inQueue(item: InboxItem, filter: QueueFilter) {
  if (filter === "all") return true;
  if (item.partnerAsk) return filter === "partner";
  if (item.kind_label === "Reply draft" || draftReference(item)) return filter === "reply";
  return filter === "doc" && item.dashboard_tile !== "waiting";
}

export function QueueFilters({
  active,
  select,
  partner,
}: {
  active: QueueFilter;
  select: (filter: QueueFilter) => void;
  partner: string;
}) {
  const filters: [QueueFilter, string][] = [
    ["all", "All"],
    ["reply", "Replies"],
    ["partner", `From ${partner}`],
    ["doc", "Doc"],
  ];
  return (
    <fieldset className="home-queue-filters" aria-label="Filter Action Queue">
      {filters.map(([filter, label]) => (
        <button type="button" key={filter} aria-pressed={active === filter} onClick={() => select(filter)}>
          {label}
        </button>
      ))}
    </fieldset>
  );
}

export function MovesFilters({ active, select }: { active: MovesFilter; select: (filter: MovesFilter) => void }) {
  const filters: [MovesFilter, string][] = [
    ["all", "All"],
    ["late", "Late"],
    ["today", "Today"],
    ["no_date", "No date"],
  ];
  return (
    <fieldset className="home-queue-filters" aria-label="Filter Your Moves">
      {filters.map(([filter, label]) => (
        <button type="button" key={filter} aria-pressed={active === filter} onClick={() => select(filter)}>
          {label}
        </button>
      ))}
    </fieldset>
  );
}
