import { useQuery } from "@tanstack/react-query";
import { comingUp, parseCriticalDates } from "./deal-tiles";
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

/** Open critical dates on open deals in the next 14 days; each row opens Calendar on its day. */
export function ComingUpTile({ today }: { today: string }) {
  const dates = useQuery({
    queryKey: ["home-coming-up"],
    queryFn: ({ signal }) => readDates(signal),
    // eslint-disable-next-line no-restricted-syntax -- The critical dates read once a minute while visible and online.
    refetchInterval: () => (navigator.onLine && document.visibilityState === "visible" ? 60_000 : false),
  });
  const rows = dates.data ? comingUp(dates.data, today) : [];
  return (
    <section className="home-slice home-coming-up" aria-label="Critical Dates (14d)">
      <header>
        <h2 tabIndex={-1}>
          Critical Dates <span>(14d)</span>
        </h2>
        <a className="home-tile-door" aria-label="Calendar" href="/calendar">
          Calendar
        </a>
      </header>
      {dates.isError && (
        <p role="status" className="home-tile-status">
          Coming up unavailable.
        </p>
      )}
      {dates.isPending && (
        <p role="status" className="home-tile-status">
          Loading critical dates…
        </p>
      )}
      {dates.data && !rows.length && <p className="home-tile-status">No critical dates in the next 14 days.</p>}
      {!!rows.length && (
        <ul aria-label="Upcoming critical dates">
          {rows.map((row) => {
            const days = lateDays(today, row.day);
            return (
              <li key={row.id}>
                <a href={`/calendar?day=${row.day}`}>
                  <time className="home-today-time" dateTime={row.day}>
                    {weekday.format(new Date(row.day))}
                  </time>
                  <span className="home-today-title">{row.kind}</span>
                  <span className="home-today-context">{row.dealName}</span>
                  <span
                    className="home-date-urgency"
                    data-urgency={days <= 3 ? "urgent" : days <= 7 ? "soon" : undefined}
                  >
                    {days === 0 ? "Today" : `${days}d`}
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
