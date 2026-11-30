import { useQuery } from "@tanstack/react-query";
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { pageScroller, TOUCH_LAYOUT } from "../../../js/touch-layout.js";
import { mountRecordPanel } from "../record-panel";
import { dealsAtAGlance, reviewCounts, reviewWeek } from "./deal-tiles";

const sibling = (path: string) => import(new URL(path, import.meta.url).href);

async function readDeals(week: string, signal: AbortSignal) {
  // The board's own modules supply its rules, so Home counts exactly as the board does.
  const [{ createClient }, { sessionFetch }, ...rules] = await Promise.all(
    ["./client.js", "./private-session.js", "./deal-items.js", "./deal-review-model.js", "./pipeline-model.js"].map(
      sibling,
    ),
  );
  const read = async (path: string): Promise<unknown> => {
    const response: Response = await sessionFetch(path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
    if (!response.ok) throw Error("Deals unavailable");
    return response.json();
  };
  const [board, review] = await Promise.all([
    createClient("live", { docContext: false }).then((client: { getBoard: (options: object) => Promise<unknown> }) =>
      client.getBoard({ workspace: "team", signal }),
    ),
    read(`/api/engine/weekly-reviews?week_of=${week}`),
  ]);
  return { ...dealsAtAGlance(board, Object.assign({}, ...rules)), review: reviewCounts(review) };
}

type Deals = Awaited<ReturnType<typeof readDeals>>;
type Attention = Deals["attention"][number];

export function useHomeDeals(enabled: boolean, today: string) {
  const week = reviewWeek(today);
  return useQuery({
    queryKey: ["home-deals", week],
    queryFn: ({ signal }) => readDeals(week, signal),
    enabled,
    // eslint-disable-next-line no-restricted-syntax -- The deals read once a minute while visible and online.
    refetchInterval: () => (navigator.onLine && document.visibilityState === "visible" ? 60_000 : false),
  });
}

export function PulseCount({
  label,
  count,
  href,
  note,
}: {
  label: string;
  count: number | null;
  href?: string;
  note?: string | undefined;
}) {
  const metric = (
    <>
      <strong title={count === null ? `${label} unavailable` : undefined}>{count ?? "—"}</strong>
      <span>{label}</span>
      {note && <small>{note}</small>}
    </>
  );
  return href ? <a href={href}>{metric}</a> : <div>{metric}</div>;
}

export function PipelinePulse({
  data,
  leads,
  unavailable,
}: {
  data: Deals | undefined;
  leads: ReactNode;
  unavailable: boolean;
}) {
  const review = data?.review;
  const counts =
    review &&
    [
      [review.open, "open"],
      [review.parked, "parked"],
      [review.national, "national"],
      [review.prospects, review.prospects === 1 ? "prospect" : "prospects"],
    ].flatMap(([count, label]) => (count ? [`${count} ${label}`] : []));
  if (review?.open === null) counts?.unshift("Open count unavailable");
  const settled = [
    review?.closed ? `${review.closed} closed or lost` : null,
    review?.dropped ? `${review.dropped} dropped` : null,
  ].filter(Boolean);
  return (
    <section className="home-slice home-deals home-pulse" aria-label="Pipeline Pulse">
      <header>
        <h2 tabIndex={-1}>Pipeline Pulse</h2>
        <a className="home-tile-door" href="/deals">
          Board
        </a>
      </header>
      <div className="home-pulse-counts">
        <PulseCount label="Active deals" count={review?.open ?? null} href="/deals" />
        <PulseCount label="Need attention" count={data?.attention.length ?? null} href="#home-deal-attention" />
        {leads}
        <PulseCount label="Sent today" count={null} />
      </div>
      {unavailable && (
        <p role="status" className="home-tile-status">
          Deals unavailable.
        </p>
      )}
      {data && review && (
        <details className="home-deal-breakdown">
          <summary>Deal breakdown</summary>
          {!!counts?.length && (
            <p className="home-deals-counts">
              <a href="/deals">{counts.join(" · ")}</a>
            </p>
          )}
          <ul className="home-phases">
            {data.phases.map((phase) => (
              <li key={phase.slug}>
                <a href={`/deals?column=${phase.slug}`}>
                  {phase.label} <span>{phase.count}</span>
                </a>
              </li>
            ))}
          </ul>
          {data.missingNextStep > 0 && (
            <a className="home-deals-line" href="/deals?view=list&filter=no-next-step">
              {data.missingNextStep} {data.missingNextStep === 1 ? "has" : "have"} no next step
            </a>
          )}
          <a className="home-deals-line" href="/deals?view=review">
            Monday review{" "}
            <span>
              {review.reviewed} of {review.total}
            </span>
            {!!settled.length && <small>includes {settled.join(" and ")} this week</small>}
          </a>
        </details>
      )}
    </section>
  );
}

const noAttention: readonly Attention[] = [];

export function DealsAttention({
  data,
  partner,
  controller,
  readItem,
}: {
  data: Deals | undefined;
  partner: string | null;
  controller: RefObject<ReturnType<typeof mountRecordPanel> | null>;
  readItem(id: string, signal: AbortSignal): Promise<{ title: string; content: ReactNode } | null>;
}) {
  const section = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const panel = useRef<HTMLDialogElement>(null);
  const reopen = useRef<HTMLButtonElement>(null);
  const [evidence, setEvidence] = useState<{ target: HTMLElement; content: ReactNode } | null>(null);
  const rows = useRef<readonly Attention[]>(noAttention);
  const loaded = Boolean(data);
  useLayoutEffect(() => {
    rows.current = data?.attention ?? noAttention;
  }, [data]);
  useLayoutEffect(() => {
    const host = section.current;
    const dialog = panel.current;
    const reopenButton = reopen.current;
    const fallback = heading.current;
    if (!host || !dialog || !reopenButton || !fallback) return;
    if (!loaded && new URLSearchParams(location.search).get("beside")?.startsWith("deal:")) return;
    const preview = () => document.querySelector<HTMLElement>(".home-executive .home-inline-review");
    const queue = () => preview()?.closest<HTMLElement>(".home-slice");
    const recordPanel = mountRecordPanel({
      host,
      panel: dialog,
      reopenButton,
      phone: matchMedia(TOUCH_LAYOUT),
      partner,
      hostFor: (url) => ({ key: url.pathname + url.search, besideKinds: ["deal", "home_item"] }),
      renderHost() {},
      capturePosition: () => ({
        folds: [],
        loadedExtent: rows.current.length,
        scroll: {
          attention: host.scrollTop,
          page: pageScroller().scrollTop,
          queue: queue()?.scrollTop ?? 0,
          preview: preview()?.scrollTop ?? 0,
        },
      }),
      restorePosition(position) {
        host.scrollTop = position.scroll.attention ?? 0;
        pageScroller().scrollTop = position.scroll.page ?? 0;
        const tile = queue();
        const inline = preview();
        if (tile) tile.scrollTop = position.scroll.queue ?? 0;
        if (inline) inline.scrollTop = position.scroll.preview ?? 0;
      },
      focusTargets(returnKey) {
        const control = returnKey && document.getElementById(returnKey);
        return { control: control || null, row: null, heading: fallback };
      },
      editor: () => ({ kind: "clean" }),
      escapeOwned: (selection) => selection?.parent.kind !== "home_item" && Boolean(preview()),
      async read({ parent, source }, { signal }) {
        if (parent.kind === "home_item" && !source) {
          const item = await readItem(parent.id, signal);
          if (!item) return { kind: "unavailable" };
          return {
            kind: "ready",
            title: item.title,
            render(body) {
              const target = document.createElement("div");
              body.append(target);
              setEvidence({ target, content: item.content });
              signal.addEventListener(
                "abort",
                () => setEvidence((current) => (current?.target === target ? null : current)),
                {
                  once: true,
                },
              );
            },
          };
        }
        const deal = !source && rows.current.find((row) => row.id === parent.id);
        if (!deal) return { kind: "unavailable" };
        return {
          kind: "ready",
          title: deal.name,
          render(body) {
            const reason = document.createElement("p");
            reason.textContent = deal.reason;
            const link = document.createElement("a");
            link.href = `/deals?deal=${encodeURIComponent(deal.id)}`;
            link.textContent = "Open deal";
            body.append(reason, link);
          },
        };
      },
    });
    controller.current = recordPanel;
    dialog.querySelector("header > button")?.addEventListener(
      "click",
      (event) => {
        const link = dialog.querySelector<HTMLAnchorElement>(".shared-record-panel-body > a");
        if (!link) return;
        event.stopImmediatePropagation();
        location.assign(link.href);
      },
      { capture: true },
    );
    return () => {
      controller.current = null;
      recordPanel.dispose();
    };
  }, [controller, loaded, partner, readItem]);
  return (
    <>
      <section className="home-slice home-attention" ref={section} aria-label="Deals Needing Attention">
        <header>
          <h2 id="home-deal-attention" tabIndex={-1} ref={heading}>
            Deals Needing Attention {data && <span>{data.attention.length}</span>}
          </h2>
          <button type="button" hidden ref={reopen} onClick={() => void controller.current?.reopen()}>
            Reopen record
          </button>
        </header>
        {data && !data.attention.length && <p className="home-tile-status">No deals need attention.</p>}
        {!data && <p className="home-tile-status">Deal attention unavailable.</p>}
        <ul className="home-deals-attention">
          {data?.attention.map((deal) => (
            <li key={deal.id}>
              <button
                type="button"
                id={`home-attention-${deal.id}`}
                aria-haspopup="dialog"
                onClick={(event) =>
                  void controller.current?.openBeside({ parent: { kind: "deal", id: deal.id } }, event.currentTarget.id)
                }
              >
                <span className="home-deal-name">{deal.name}</span>
                <span className="home-deal-reason">{deal.reason}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <dialog id="homeDealRecord" ref={panel} className="shared-record-panel home-deal-record" />
      {evidence && createPortal(evidence.content, evidence.target)}
    </>
  );
}
