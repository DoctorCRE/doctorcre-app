import { useQuery } from "@tanstack/react-query";
import { DATES_PREVIEW_LIMIT } from "./bento.ts";
import { type CriticalDate, comingUp, parseCriticalDates } from "./deal-tiles";
import { lateDays } from "./sections";

const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });

async function readDates(signal: AbortSignal) {
  const { sessionFetch } = await import(new URL("./private-session.js", import.meta.url).href);
  const response: Response = await sessionFetch("/api/engine/calendar/critical-dates", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw Error("Coming up unavailable");
  return parseCriticalDates(await response.json());
}

export function useComingUpDates(enabled: boolean, today: string) {
  const dates = useQuery({
    queryKey: ["home-coming-up"],
    queryFn: ({ signal }) => readDates(signal),
    enabled,
    // eslint-disable-next-line no-restricted-syntax -- The critical dates read once a minute while visible and online.
    refetchInterval: () => (navigator.onLine && document.visibilityState === "visible" ? 60_000 : false),
  });
  const rows = dates.data ? comingUp(dates.data, today) : [];
  return {
    rows,
    isPending: dates.isPending,
    isError: dates.isError,
    loaded: Boolean(dates.data),
  };
}

export function CriticalDatesPill({
  count,
  loaded,
  isError,
  onOpen,
}: {
  count: number;
  loaded: boolean;
  isError: boolean;
  onOpen: (opener: HTMLElement) => void;
}) {
  if (!loaded || isError || count > 0) return null;
  return (
    <button type="button" className="home-quiet-chip" onClick={(event) => onOpen(event.currentTarget)}>
      <span className="home-quiet-dot" aria-hidden="true" />
      <span>No critical dates in next 14d</span>
    </button>
  );
}

export function CriticalDateRows({ rows, today }: { rows: readonly CriticalDate[]; today: string }) {
  return (
    <ul className="home-dates-list" aria-label="Upcoming critical dates">
      {rows.map((row) => {
        const days = lateDays(today, row.day);
        return (
          <li key={row.id}>
            <a href={`/calendar?day=${row.day}`}>
              <span className="home-date-urgency" data-urgency={days <= 3 ? "urgent" : days <= 7 ? "soon" : undefined}>
                {days === 0 ? "Today" : `${days}d`}
              </span>
              <span className="home-today-title">{row.kind}</span>
              <span className="home-today-context">{row.dealName}</span>
              <time className="home-today-time" dateTime={row.day}>
                {weekday.format(new Date(row.day))}
              </time>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

/** Open critical dates on open deals in the next 14 days; rendered only when non-empty or unavailable. */
export function ComingUpTile({
  today,
  rows,
  isError,
  onOpen,
}: {
  today: string;
  rows: readonly CriticalDate[];
  isError: boolean;
  onOpen: (opener: HTMLElement) => void;
}) {
  if (!rows.length && !isError) return null;
  const preview = rows.slice(0, DATES_PREVIEW_LIMIT);
  return (
    <section
      className="home-slice home-bento-tile home-span-12 home-coming-up"
      aria-label="Critical Dates · Next 14 Days"
    >
      <header className="home-tile-head">
        <div className="home-tile-title-group">
          <h2 tabIndex={-1}>
            <button type="button" className="home-tile-title-btn" onClick={(event) => onOpen(event.currentTarget)}>
              Critical Dates · Next 14 Days{" "}
              {rows.length > 0 && <span className="home-count-pill amber">{rows.length}</span>}
            </button>
          </h2>
        </div>
        <div className="home-tile-head-actions">
          <a className="home-tile-door" aria-label="Calendar" href="/calendar">
            Calendar
          </a>
          {rows.length > 0 && (
            <button type="button" className="home-expand-hint" onClick={(event) => onOpen(event.currentTarget)}>
              Open all ↗
            </button>
          )}
        </div>
      </header>
      {isError && (
        <p role="status" className="home-tile-status">
          Coming up unavailable.
        </p>
      )}
      {preview.length > 0 && <CriticalDateRows rows={preview} today={today} />}
      {rows.length > DATES_PREVIEW_LIMIT && (
        <button type="button" className="home-tile-foot" onClick={(event) => onOpen(event.currentTarget)}>
          <span>Showing soonest {preview.length} critical dates</span>
          <strong>View all {rows.length} →</strong>
        </button>
      )}
    </section>
  );
}
