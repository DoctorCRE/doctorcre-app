import { useQuery } from "@tanstack/react-query";
import { Fragment, useEffect, useState } from "react";
import { object } from "./inbox";
import type { MeetingRead } from "./meetings";
import { ended, type MeetingRow, meetingRows, nextChange, nowLine } from "./today-lines.ts";

const sibling = (path: string) => import(new URL(path, import.meta.url).href);
const clock = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" });
const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const href = (value: unknown) =>
  typeof value === "string" &&
  /^\/[a-z]/.test(value) &&
  URL.parse(value, "https://doctorcre.invalid")?.origin === "https://doctorcre.invalid"
    ? value
    : undefined;

export type TodayTour = { key: string; label: string; records: { name: string; url: string | null }[] };
type CalendarRead = { status: string; entries: ({ type: string } & TodayTour)[] };

/** Today's planned tours from the same read Calendar uses, so both show the same tours. */
async function readTours(today: string) {
  const [{ createClient }, { readMeetings }] = await Promise.all([
    sibling("./client.js"),
    sibling("./calendar-model.js"),
  ]);
  const read: CalendarRead = await readMeetings(await createClient("live", { docContext: false }), {
    from: today,
    to: today,
  });
  if (read.status === "unavailable") throw Error("Tours unavailable");
  return read.entries.filter((entry) => entry.type === "tour");
}

export function homeToursQueryKey(today: string) {
  return ["home-tours", today] as const;
}

export function useTodayTours(enabled: boolean, today: string) {
  return useQuery({
    queryKey: homeToursQueryKey(today),
    queryFn: ({ queryKey: [, date] }) => readTours(date),
    enabled,
    // eslint-disable-next-line no-restricted-syntax -- Tours read once a minute while visible and online, like meetings.
    refetchInterval: () => (navigator.onLine && document.visibilityState === "visible" ? 60_000 : false),
  });
}

function upcomingLabel(startIso: string, now: number): string | null {
  const deltaMin = Math.round((Date.parse(startIso) - now) / 60_000);
  if (deltaMin < 0) return null;
  if (deltaMin === 0) return "Now";
  if (deltaMin < 60) return `In ${deltaMin}m`;
  const hours = Math.floor(deltaMin / 60);
  const mins = deltaMin % 60;
  return mins ? `${hours}h ${mins}m` : `${hours}h`;
}

export function formatMeetingTime(meeting: MeetingRow["meeting"]): string {
  return meeting.all_day === true ? "All day" : clock.format(new Date(meeting.start));
}

export function meetingAttendees(meeting: MeetingRow["meeting"]): string[] {
  const attendees = Array.isArray(meeting.attendees) ? meeting.attendees.filter(object) : [];
  return attendees.map((person) => (text(person.name) ? person.name : person.email)).filter(text);
}

export function meetingDealHref(meeting: MeetingRow["meeting"]): string | undefined {
  return href(meeting.open_url);
}

export function meetingMatches(meeting: MeetingRow["meeting"]): { name: string; url: string }[] {
  const matches = Array.isArray(meeting.possible_deals) ? meeting.possible_deals.filter(object) : [];
  return matches.flatMap((match) => {
    const url = href(match.open_url);
    return url && text(match.name) ? [{ name: match.name, url }] : [];
  });
}

function MeetingLine({ row: { meeting }, now, isNext }: { row: MeetingRow; now: number; isNext: boolean }) {
  const names = meetingAttendees(meeting);
  const deal = meetingDealHref(meeting);
  const matches = meetingMatches(meeting);
  const past = ended(meeting, now);
  const soon = !past && meeting.all_day !== true ? upcomingLabel(meeting.start, now) : null;
  return (
    <details className="home-today-row" data-ended={past || undefined}>
      <summary>
        <time className="home-today-time" dateTime={meeting.start}>
          {formatMeetingTime(meeting)}
        </time>
        <span className="home-today-title">{meeting.title}</span>
        {text(meeting.context_label) && <span className="home-today-context"> · {meeting.context_label}</span>}
        {past ? (
          <span className="home-today-mark">Ended</span>
        ) : (
          soon && <span className={isNext ? "home-today-mark home-today-next" : "home-today-mark"}>{soon}</span>
        )}
      </summary>
      <p>
        {meeting.title}
        {text(meeting.context_label) && <> · {meeting.context_label}</>}
      </p>
      {names.length > 0 && <p>{names.join(", ")}</p>}
      {text(meeting.location) && <p>{meeting.location}</p>}
      {deal ? (
        <a href={deal}>Open deal</a>
      ) : (
        matches.map((match) => (
          <a href={match.url} key={match.url}>
            {match.name}
          </a>
        ))
      )}
    </details>
  );
}

/** Preserves answered ended meetings across refreshes for the same actor so tile and Focus Modal agree. */
export function useMeetingRows(data: MeetingRead | undefined, today: string): MeetingRow[] {
  const [view, setView] = useState<{
    data: MeetingRead | undefined;
    today: string;
    revision: number;
    rows: MeetingRow[];
  }>(() => ({ data, today, revision: 0, rows: data ? meetingRows(data, today, 0, []) : [] }));
  if (view.data !== data || view.today !== today) {
    const revision = view.revision + 1;
    const previous = data && view.data?.actor === data.actor ? view.rows : [];
    const rows = data ? meetingRows(data, today, revision, previous) : [];
    setView({ data, today, revision, rows });
    return rows;
  }
  return view.rows;
}

/** The day's tours, then its meetings in time order, auto-sized with a line at the current time. */
export function TodayMeetings({
  rows,
  today,
  toursData,
  toursPending,
  toursError,
  onOpenModal,
}: {
  rows: readonly MeetingRow[];
  today: string;
  toursData: readonly TodayTour[] | undefined;
  toursPending: boolean;
  toursError: boolean;
  onOpenModal?: ((opener: HTMLElement) => void) | undefined;
}) {
  const [, setClock] = useState(0);
  const now = Date.now();
  const redraw = nextChange(rows, now);
  useEffect(() => {
    if (!Number.isFinite(redraw)) return;
    // eslint-disable-next-line no-restricted-syntax -- One timer for the next meeting start or end, cleared when the rows change.
    const timer = window.setTimeout(() => setClock((tick) => tick + 1), Math.max(0, redraw - Date.now()));
    return () => window.clearTimeout(timer);
  }, [redraw]);

  const tourRows = toursData ?? [];
  const count = tourRows.length + rows.length;
  const calendar = `/calendar?${new URLSearchParams({ view: "day", d: today })}`;
  const line = nowLine(rows, now);
  const timed = rows.some(({ meeting }) => meeting.all_day !== true);
  const nextRow = rows.find(({ meeting }) => !ended(meeting, now) && meeting.all_day !== true);
  const footerNote = nextRow
    ? `Next: ${nextRow.meeting.title} at ${formatMeetingTime(nextRow.meeting)}`
    : count > 0
      ? "All meetings ended"
      : "Nothing scheduled today";

  return (
    <section
      className="home-slice home-bento-tile home-span-5 home-today"
      aria-label="Today's Schedule"
      aria-busy={toursPending}
    >
      <header className="home-tile-head">
        <div className="home-tile-title-group">
          <h2 tabIndex={-1}>
            <a href={calendar}>Today's Schedule</a> <span className="home-count-pill">{count}</span>
          </h2>
        </div>
        <div className="home-tile-head-actions">
          {onOpenModal ? (
            <button type="button" className="home-expand-hint" onClick={(event) => onOpenModal(event.currentTarget)}>
              Full day ↗
            </button>
          ) : (
            <a className="home-tile-door" href={calendar}>
              Calendar
            </a>
          )}
        </div>
      </header>
      {toursError && (
        <p className="home-tile-status" role="status">
          Tours unavailable.
        </p>
      )}
      {!count && !toursError && !toursPending && <p className="home-tile-status">Nothing scheduled today.</p>}
      {count > 0 && (
        <section className="home-today-list">
          {tourRows.map((tour) => {
            const deal = href(tour.records[0]?.url);
            const body = (
              <>
                <span className="home-today-time">Tour</span>
                <span className="home-tour-copy">
                  <span className="home-today-title">{tour.records[0]?.name}</span>{" "}
                  <span className="home-today-context">· {tour.label}</span>
                </span>
              </>
            );
            return deal ? (
              <a className="home-today-row home-tour" href={deal} key={tour.key}>
                {body}
              </a>
            ) : (
              <div className="home-today-row home-tour" key={tour.key}>
                {body}
              </div>
            );
          })}
          {rows.map((row, index) => (
            <Fragment key={row.id}>
              {timed && index === line && (
                <div className="home-now-line">
                  <span className="home-now-dot" aria-hidden="true" />
                  <span className="home-now-label">{clock.format(new Date(now))}</span>
                  <hr className="home-now-rule" aria-label="Now" />
                </div>
              )}
              <MeetingLine row={row} now={now} isNext={nextRow?.id === row.id} />
            </Fragment>
          ))}
          {timed && line === rows.length && (
            <div className="home-now-line">
              <span className="home-now-dot" aria-hidden="true" />
              <span className="home-now-label">{clock.format(new Date(now))}</span>
              <hr className="home-now-rule" aria-label="Now" />
            </div>
          )}
        </section>
      )}
      <a className="home-tile-foot" href={calendar}>
        <span className="home-tile-foot-note">{footerNote}</span>
        <strong>Calendar →</strong>
      </a>
    </section>
  );
}
