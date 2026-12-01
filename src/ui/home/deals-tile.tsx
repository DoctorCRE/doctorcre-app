import { useQuery } from "@tanstack/react-query";
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { pageScroller, TOUCH_LAYOUT } from "../../../js/touch-layout.js";
import { mountRecordPanel } from "../record-panel";
import { ATTENTION_PREVIEW_LIMIT, attentionBreakdown } from "./bento.ts";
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

export type HomeDealsData = Awaited<ReturnType<typeof readDeals>>;
export type AttentionDeal = HomeDealsData["attention"][number];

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

export function isMissingNextStepReason(reason: string): boolean {
  return /no next step/i.test(reason);
}

export function DealBreakdown({ data, unavailable }: { data: HomeDealsData | undefined; unavailable: boolean }) {
  const review = data?.review;
  const counts =
    review &&
    [
      [review.open, "open"],
      [review.parked, "parked"],
      [review.national, "national"],
      [review.prospects, review.prospects === 1 ? "prospect" : "prospects"],
    ].flatMap(([count, label]) => (count ? [`${count}\u00a0${label}`] : []));
  if (review?.open === null) counts?.unshift("Open count unavailable");
  const settled = [
    review?.closed ? `${review.closed}\u00a0closed or lost` : null,
    review?.dropped ? `${review.dropped}\u00a0dropped` : null,
  ].filter(Boolean);

  if (unavailable && !data) {
    return (
      <p role="status" className="home-tile-status">
        Deals unavailable.
      </p>
    );
  }
  if (!data || !review) return null;

  return (
    <details className="home-deal-breakdown home-deals" open>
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
  );
}

const noAttention: readonly AttentionDeal[] = [];

export function DealsAttention({
  data,
  unavailable,
  isPending,
  partner,
  controller,
  panelRef,
  readItem,
  onOpenModal,
}: {
  data: HomeDealsData | undefined;
  unavailable: boolean;
  isPending: boolean;
  partner: string | null;
  controller: RefObject<ReturnType<typeof mountRecordPanel> | null>;
  panelRef: RefObject<HTMLDialogElement | null>;
  readItem(id: string, signal: AbortSignal): Promise<{ title: string; content: ReactNode } | null>;
  onOpenModal: (opener: HTMLElement) => void;
}) {
  const section = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const reopen = useRef<HTMLButtonElement>(null);
  const [evidence, setEvidence] = useState<{ target: HTMLElement; content: ReactNode } | null>(null);
  const rows = useRef<readonly AttentionDeal[]>(noAttention);
  const loaded = Boolean(data);
  useLayoutEffect(() => {
    rows.current = data?.attention ?? noAttention;
  }, [data]);
  useLayoutEffect(() => {
    const host = section.current;
    const dialog = panelRef.current;
    const reopenButton = reopen.current;
    const fallback = heading.current;
    if (!host || !dialog || !reopenButton || !fallback) return;
    if (!loaded && new URLSearchParams(location.search).get("beside")?.startsWith("deal:")) return;
    const modalList = () => document.querySelector<HTMLElement>(".home-focus-list");
    const modalDetail = () => document.querySelector<HTMLElement>(".home-focus-detail");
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
          modalList: modalList()?.scrollTop ?? 0,
          modalDetail: modalDetail()?.scrollTop ?? 0,
        },
      }),
      restorePosition(position) {
        host.scrollTop = position.scroll.attention ?? 0;
        pageScroller().scrollTop = position.scroll.page ?? 0;
        const list = modalList();
        const detail = modalDetail();
        if (list) list.scrollTop = position.scroll.modalList ?? 0;
        if (detail) detail.scrollTop = position.scroll.modalDetail ?? 0;
      },
      focusTargets(returnKey) {
        const control = returnKey && document.getElementById(returnKey);
        return { control: control || null, row: null, heading: fallback };
      },
      editor: () => ({ kind: "clean" }),
      escapeOwned: () => false,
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
  }, [controller, loaded, panelRef, partner, readItem]);

  const attention = data?.attention ?? noAttention;
  const preview = attention.slice(0, ATTENTION_PREVIEW_LIMIT);
  const breakdown = data ? attentionBreakdown(attention.length, data.missingNextStep) : "";

  return (
    <>
      <section
        className="home-slice home-bento-tile home-span-6 home-attention"
        ref={section}
        aria-label="Deals Needing Attention"
      >
        <header className="home-tile-head">
          <div className="home-tile-title-group">
            <h2 id="home-deal-attention" tabIndex={-1} ref={heading}>
              <button
                type="button"
                className="home-tile-title-btn"
                onClick={(event) => onOpenModal(event.currentTarget)}
              >
                Deals Needing Attention{" "}
                {data && (
                  <span className={attention.length ? "home-count-pill amber" : "home-count-pill"}>
                    {attention.length}
                  </span>
                )}
              </button>
            </h2>
          </div>
          <div className="home-tile-head-actions">
            <button type="button" hidden ref={reopen} onClick={() => void controller.current?.reopen()}>
              Reopen record
            </button>
            <button type="button" className="home-expand-hint" onClick={(event) => onOpenModal(event.currentTarget)}>
              Open all ↗
            </button>
          </div>
        </header>
        {isPending && !data && <p className="home-tile-status">Loading deals…</p>}
        {unavailable && !data && (
          <p role="status" className="home-tile-status">
            Deals unavailable.
          </p>
        )}
        {data && !attention.length && <p className="home-tile-status">No deals need attention.</p>}
        {preview.length > 0 && (
          <ul className="home-deals-attention">
            {preview.map((deal) => {
              const missing = isMissingNextStepReason(deal.reason);
              return (
                <li key={deal.id}>
                  <button
                    type="button"
                    id={`home-attention-${deal.id}`}
                    data-missing={missing || undefined}
                    aria-haspopup="dialog"
                    onClick={(event) =>
                      void controller.current?.openBeside(
                        { parent: { kind: "deal", id: deal.id } },
                        event.currentTarget.id,
                      )
                    }
                  >
                    <span className="home-deal-row-top">
                      <span className="home-deal-name">{deal.name}</span>
                      <span className="home-deal-badge">{missing ? "Missing step" : "Quiet"}</span>
                    </span>
                    <span className="home-deal-reason">{deal.reason}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <button type="button" className="home-tile-foot" onClick={(event) => onOpenModal(event.currentTarget)}>
          <span>{breakdown || "Deal breakdown & Monday review"}</span>
          <strong>{attention.length ? `Inspect all ${attention.length} →` : "Open breakdown →"}</strong>
        </button>
      </section>
      {evidence && createPortal(evidence.content, evidence.target)}
    </>
  );
}
