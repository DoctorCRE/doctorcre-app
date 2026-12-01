import { type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal, flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { savePlanChange, TypicalLengths } from "./deal-plan-lengths.tsx";
import {
  chartLinks,
  chartRow,
  type DealTimeline,
  dateAfter,
  dayText,
  forecastGapNotice,
  PHASES,
  type Plan,
  partner,
  phaseBar,
  previewPlanDates,
  range,
  rowDay,
  type SourceStep,
} from "./deal-plan-model.ts";
import { FormDate } from "./form-date.tsx";
import { Timeline, type TimelineGroup, type TimelineLink, type TimelineRow, useTimelineFolds } from "./timeline.tsx";
import { dayOf, shortDate, yearOf } from "./timeline-scale.ts";

type Change = { id: string; day: string };
type Undo = { path: string; args: object; label: string };
type StepVersion = { change_id: number | null; due: string | null };
type ChangeReceipt = {
  change_id?: number;
  base_version?: number;
  previous_on?: string | null;
  rebased?: boolean;
  write_change_id?: number;
};
type View = "mine" | "risk" | "soon";
type PlanPanel =
  | { kind: "item"; id: string; edit?: "date" | "done" | "drop" }
  | { kind: "lengths" }
  | { kind: "reset" };
type Milestone = {
  group: string;
  row?: string | undefined;
  day: string;
  label: string;
  deal?: string;
  expected?: boolean;
};
type Inputs = { today: string; viewer: string; request: typeof fetch; reload: () => Promise<unknown> } & (
  | {
      mode: "plan";
      deal: string;
      phase: keyof typeof PHASES;
      active: boolean;
      plan: Plan;
      steps: SourceStep[];
      canSave: boolean;
      kind: string | null;
      statusHost: HTMLElement;
      openWorkflow?: { items: ReadonlySet<string>; open: (item: string, opener: HTMLElement) => void };
    }
  | { mode: "board"; deals: DealTimeline[]; canSave: boolean; toolsHost: HTMLElement }
);
function signingRecorded(plan: Plan | null | undefined) {
  return (
    plan?.rows.some((row) => row.kind === "todo" && row.id === "executed_lease" && row.state === "finished") ?? false
  );
}
export function signingCaption(plan: Plan | null | undefined, today: string) {
  if (!plan?.expected_signing_on) return "";
  const label = signingRecorded(plan) ? "Lease signed" : "Lease signing expected";
  return `${label} ${shortDate(dayOf(plan.expected_signing_on), yearOf(dayOf(today)))}`;
}
const signingName = (recorded: boolean) => (recorded ? "Lease signed" : "Lease signing");
const stepMap = (steps: SourceStep[]) => new Map(steps.map((step) => [`step:${step.id}`, step]));

const listPlan = () => matchMedia("(width < 1280px)");
function subscribeListPlan(change: () => void) {
  const media = listPlan();
  media.addEventListener("change", change);
  return () => media.removeEventListener("change", change);
}

function PlanDateList({
  groups,
  today,
  opened,
  open,
  detail,
}: {
  groups: TimelineGroup[];
  today: string;
  opened: string | undefined;
  open: (id: string) => void;
  detail: ReactNode;
}) {
  const items = groups.flatMap((group) =>
    group.rows.map((row) => ({
      row,
      start: "start" in row ? row.start : null,
      day: rowDay(row),
    })),
  );
  items.sort((a, b) => (a.day ?? a.start ?? "9999").localeCompare(b.day ?? b.start ?? "9999"));
  if (!items.length) return <p role="status">No matching items</p>;
  return (
    <ul className="deal-plan-items" aria-label="Plan items">
      {items.map(({ row, start, day }) => (
        <li key={row.id} className="deal-plan-item">
          <button type="button" data-plan-item={row.id} aria-expanded={opened === row.id} onClick={() => open(row.id)}>
            {row.name}
          </button>
          <div className="deal-plan-item-meta">
            <span>
              {PHASES[row.phase]}
              {row.kind === "step" && ` · ${row.owner}`}
            </span>
            <span>
              {start && start !== day && `From ${dayText(start, today)} · `}
              {row.when ?? (start ? "No end date recorded" : "No date recorded")}
            </span>
          </div>
          {opened === row.id && detail}
        </li>
      ))}
    </ul>
  );
}

function PlanScreen(props: Inputs) {
  const { today, viewer } = props;
  const board = props.mode === "board";
  const list = useSyncExternalStore(subscribeListPlan, () => listPlan().matches) && !board;
  const [owner, setOwner] = useState("");
  const [filter, setFilter] = useState("");
  const [view, setView] = useState<View | null>(null);
  const [recorded, setRecorded] = useState(false);
  const [sort, setSort] = useState("phase");
  const [reveal, setReveal] = useState<
    Pick<Milestone, "group" | "row" | "day"> & { focus?: boolean; fallbackIndex?: number }
  >();
  const [panel, setPanel] = useState<PlanPanel>();
  const planRoot = useRef<HTMLDivElement>(null);
  const closeFocus = useRef<{ opener: HTMLElement | null; id: string } | null>(null);
  const restoreOnClose = useRef(false);
  const foldKey = props.mode === "plan" ? `deal-${props.deal}` : "deals";
  const phaseFolds = useTimelineFolds(foldKey);
  const [folds] = phaseFolds;
  const [preview, setPreview] = useState<Change | null>(null);
  const [status, setStatus] = useState("");
  const [undo, setUndo] = useState<Undo>();
  const saving = useRef(false);
  const savedSteps = useRef(new Map<string, StepVersion>());
  const savedPlanVersion = useRef(0);
  const [busy, setBusy] = useState(false);
  const sourceSteps = new Map<string, StepVersion>();
  const stepVersionFor = (row: Extract<Plan["rows"][number], { kind: "step" }>, seen: number | null) => {
    const saved = savedSteps.current.get(row.id.slice("step:".length));
    return saved && (saved.change_id ?? 0) > (seen ?? 0) ? saved : { change_id: seen, due: row.to_on };
  };
  const through = dateAfter(today, 14);
  const soon = (day: string | null) => day !== null && day >= today && day <= through;
  const atRisk = (row: TimelineRow) => "atRisk" in row && row.atRisk;
  const mine = (row: TimelineRow) => row.kind === "step" && row.owner === partner(viewer);
  const expected = (row: TimelineRow) => row.kind === "todo" && row.state === "expected";
  const groups: TimelineGroup[] = [];
  const links: TimelineLink[] = [];
  const milestones: Milestone[] = [];
  let count = "",
    myCount = 0,
    riskCount = 0,
    soonCount = 0;
  const rowsById = new Map<string, TimelineRow>();
  const selectRows = (rows: TimelineRow[]) =>
    rows
      .filter(
        (row) =>
          row.id === preview?.id ||
          ((!recorded || !expected(row)) &&
            (!owner || row.kind !== "step" || row.owner === partner(owner)) &&
            (!filter || row.name.toLowerCase().includes(filter.toLowerCase()))),
      )
      .map((row) =>
        recorded && row.kind === "todo" && row.state === "current" ? { ...row, end: today, when: "In progress" } : row,
      );

  if (props.mode === "plan") {
    const { phase } = props;
    const plan = preview ? previewPlanDates(props.plan, preview) : props.plan;
    const steps = stepMap(props.steps);
    for (const row of props.plan.rows)
      if (row.kind === "step") sourceSteps.set(row.id, stepVersionFor(row, steps.get(row.id)?.change_id ?? null));
    const ranks = Object.keys(PHASES);
    const todos = plan.rows.filter((row) => row.kind === "todo").length;
    const planSteps = plan.rows.filter((row) => row.kind === "step").length;
    count = `${todos} to-do${todos === 1 ? "" : "s"} · ${planSteps} step${planSteps === 1 ? "" : "s"}`;
    const risk = new Set(plan.arrows.filter((arrow) => arrow.at_risk).map((arrow) => arrow.from));
    for (const span of plan.phases) {
      const facts = plan.rows.filter((row) => (row.phase ?? phase) === span.phase);
      const todos = facts.filter((row) => row.kind === "todo");
      const all = selectRows(
        facts.flatMap((row) => {
          const step = sourceSteps.get(row.id);
          return (
            chartRow(row.kind === "step" && step ? { ...row, to_on: step.due } : row, span.phase, today, steps, risk) ??
            []
          );
        }),
      );
      myCount += all.filter(mine).length;
      riskCount += all.filter((row) => row.kind === "date" && atRisk(row)).length;
      soonCount += all.filter((row) => soon(rowDay(row))).length;
      for (const row of all) rowsById.set(row.id, row);
      const rows = all.filter(
        (row) =>
          row.id === preview?.id ||
          (view === "mine" ? mine(row) : view === "risk" ? atRisk(row) : view === "soon" ? soon(rowDay(row)) : true),
      );
      const folded = ranks.indexOf(span.phase) < ranks.indexOf(phase);
      if (!rows.length && (view || filter)) continue;
      groups.push({
        id: span.phase,
        name: PHASES[span.phase],
        count:
          plan.stale?.phase === span.phase
            ? `${plan.stale.days} days in ${PHASES[span.phase]}`
            : todos.length
              ? `${todos.filter((row) => row.state === "finished").length} of ${todos.length}`
              : "Nothing listed",
        startsFolded: folded,
        done: folded && todos.length > 0 && todos.every((row) => row.state === "finished"),
        bar: phaseBar(span, today, recorded),
        rows,
      });
      for (const row of facts)
        if (
          row.kind === "critical_date" &&
          row.status !== "cleared" &&
          row.on >= today &&
          rows.some((item) => item.id === row.id)
        ) {
          milestones.push({ group: span.phase, row: row.id, day: row.on, label: row.label });
        }
    }
    links.push(...chartLinks(plan.arrows, plan.rows));
    const signed = signingRecorded(plan);
    if (plan.expected_signing_on && (!recorded || signed) && groups.some((group) => group.id === "closing")) {
      milestones.push({
        group: "closing",
        row: groups.find((group) => group.id === "closing")?.rows.find((row) => row.id === "executed_lease")?.id,
        day: plan.expected_signing_on,
        label: signingName(signed),
        expected: !signed,
      });
    }
  } else {
    const ranks = Object.keys(PHASES);
    const phaseOrder = (a: DealTimeline, b: DealTimeline) =>
      ranks.indexOf(b.phase) - ranks.indexOf(a.phase) || a.name.localeCompare(b.name);
    const bySigning = (a: DealTimeline, b: DealTimeline) =>
      (a.timeline.expected_signing_on ?? "9999").localeCompare(b.timeline.expected_signing_on ?? "9999");
    const deals = props.deals
      .filter((deal) => deal.timeline)
      .sort(
        (a, b) =>
          (sort === "owner" ? a.owner.localeCompare(b.owner) : sort === "signing" ? bySigning(a, b) : 0) ||
          phaseOrder(a, b),
      );
    count = `${deals.length} open ${deals.length === 1 ? "deal" : "deals"}`;
    for (const deal of deals) {
      const { timeline, phase, id } = deal;
      const name = deal.short_name || deal.name;
      const signingOn = timeline.expected_signing_on;
      const signed = timeline.signing_recorded === true;
      const signing =
        signingOn && (!recorded || signed) && !timeline.stale ? { day: signingOn, recorded: signed } : undefined;
      const near = (signing && soon(signing.day)) || timeline.dates.some((date) => soon(date.on));
      myCount += Number(deal.owner === viewer);
      riskCount += Number(timeline.at_risk_count > 0);
      soonCount += Number(Boolean(near));
      if (
        !preview?.id.startsWith(`${id}/`) &&
        ((view === "mine" && deal.owner !== viewer) ||
          (view === "risk" && !timeline.at_risk_count) ||
          (view === "soon" && !near))
      )
        continue;
      const risk = new Set(timeline.arrows.filter((arrow) => arrow.at_risk).map((arrow) => arrow.from));
      const prefix = (row: string) => `${id}/${row}`;
      for (const row of timeline.rows)
        if (row.kind === "step") sourceSteps.set(prefix(row.id), stepVersionFor(row, row.change_id ?? null));
      const rows = selectRows(
        timeline.rows.flatMap((row) => {
          const step = sourceSteps.get(prefix(row.id));
          const item = chartRow(
            row.kind === "step" && step ? { ...row, to_on: step.due } : row,
            phase,
            today,
            new Map(),
            risk,
          );
          return item ? [{ ...item, id: prefix(item.id) }] : [];
        }),
      );
      for (const row of rows) rowsById.set(row.id, row);
      links.push(
        ...chartLinks(timeline.arrows, timeline.rows).map((link) => ({
          ...link,
          from: prefix(link.from),
          to: prefix(link.to),
        })),
      );
      const bars = timeline.phase_spans
        .filter((span) => !timeline.stale || span.phase === timeline.stale.phase)
        .flatMap((span) => phaseBar(span, today, recorded || Boolean(timeline.stale)) ?? []);
      groups.push({
        id,
        name,
        href: `/deals?view=timeline&deal=${encodeURIComponent(id)}`,
        count: timeline.stale ? `${timeline.stale.days} days in ${PHASES[timeline.stale.phase]}` : PHASES[phase],
        startsFolded: true,
        attention: deal.attention?.reason,
        owner: partner(deal.owner),
        signing,
        bars,
        rows,
      });
      for (const date of timeline.dates)
        if (date.on >= today) {
          milestones.push({
            group: id,
            row: rows.some((row) => row.id === prefix(date.id)) ? prefix(date.id) : undefined,
            day: date.on,
            label: date.label,
            deal: name,
          });
        }
      if (signing)
        milestones.push({ group: id, day: signing.day, label: signingName(signed), deal: name, expected: !signed });
    }
  }

  const savedViews = (
    <>
      {(
        [
          ["mine", board ? "My deals" : "My steps", myCount],
          ["risk", "At risk", riskCount],
          ["soon", "Next two weeks", soonCount],
        ] satisfies [View, string, number][]
      ).map(([key, label, total]) => (
        <button
          type="button"
          key={key}
          aria-pressed={view === key}
          onClick={() => {
            setView(view === key ? null : key);
            setReveal(undefined);
          }}
        >
          {label}
          <small>{total}</small>
        </button>
      ))}
      <button
        type="button"
        aria-pressed={recorded}
        onClick={() => {
          setRecorded(!recorded);
          setReveal(undefined);
        }}
      >
        Recorded only
      </button>
    </>
  );
  const typical = (
    <button className="deal-plan-typical" type="button" onClick={() => setPanel({ kind: "lengths" })}>
      Typical lengths
    </button>
  );
  const controls = (
    <div className="timeline-filters">
      {board ? (
        <select aria-label="Sort deals" value={sort} onChange={(event) => setSort(event.currentTarget.value)}>
          <option value="phase">Furthest along</option>
          <option value="owner">By owner</option>
          <option value="signing">Expected signing</option>
        </select>
      ) : (
        <>
          <input
            className="timeline-search"
            aria-label="Filter steps"
            placeholder="Filter steps"
            value={filter}
            onChange={(event) => setFilter(event.currentTarget.value)}
          />
          <fieldset aria-label="Step owner">
            {["", "dell", "joe"].map((slug) => (
              <button type="button" key={slug} aria-pressed={owner === slug} onClick={() => setOwner(slug)}>
                {partner(slug) ?? "Both"}
              </button>
            ))}
          </fieldset>
          <fieldset className="chip-bar" aria-label="Saved views">
            {savedViews}
            {typical}
          </fieldset>
        </>
      )}
    </div>
  );
  const planPath = props.mode === "plan" ? `deals/${props.deal}/plan-dates` : null;
  const version =
    props.mode === "plan" && props.plan.base_version != null
      ? Math.max(props.plan.base_version, savedPlanVersion.current)
      : undefined;
  const activeForecast = props.mode === "plan" && props.active && !props.plan.forecast_gap && !props.plan.stale;
  const invalidMoveInUndo = !activeForecast && undo && "todo" in undo.args && undo.args.todo === "move_in";
  useEffect(() => {
    if (invalidMoveInUndo) setUndo(undefined);
  }, [invalidMoveInUndo]);
  const own = props.mode === "plan" ? (props.plan.own_dates ?? {}) : {};
  const factsFor = (id: string) => {
    const [deal, item] = props.mode === "board" ? id.split("/") : ["", id];
    const facts =
      props.mode === "board" ? props.deals.find((entry) => entry.id === deal)?.timeline.rows : props.plan.rows;
    return facts?.find((row) => row.id === item);
  };
  const update = async (
    path: string,
    args: object,
    success: string,
    makeUndo?: (body: ChangeReceipt) => Undo | undefined,
  ) => {
    if (saving.current) return false;
    saving.current = true;
    setBusy(true);
    setStatus("Saving…");
    try {
      const response = await savePlanChange(props.request, path, args);
      if (!response.ok) {
        if (response.status === 409) {
          setUndo(undefined);
          setPanel(undefined);
          setStatus(
            path.startsWith("next-steps/")
              ? "This step changed. Review the latest version."
              : "This item changed. Review the latest version.",
          );
          await props.reload();
        } else setStatus("Could not save this change.");
        return false;
      }
      const result: ChangeReceipt = await response.json();
      const changeId = result.rebased ? result.write_change_id : result.change_id;
      if (
        changeId != null &&
        path.startsWith("next-steps/") &&
        "due_on" in args &&
        (typeof args.due_on === "string" || args.due_on === null)
      )
        savedSteps.current.set(path.slice("next-steps/".length, -"/changes".length), {
          change_id: changeId,
          due: args.due_on,
        });
      if (path === planPath && result.base_version != null) savedPlanVersion.current = result.base_version;
      const receiptUndo = makeUndo?.(result);
      setStatus(
        result.rebased && makeUndo && !receiptUndo
          ? `${success} Undo is unavailable because the save did not return its version.`
          : success,
      );
      setUndo(receiptUndo);
      setPanel((current) =>
        current === panel && current?.kind === "item" && current.edit ? { kind: "item", id: current.id } : current,
      );
      await props.reload().catch(() => false);
      return true;
    } catch {
      setStatus("Could not confirm the save. Refresh to see the latest version.");
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  async function changeDate(id: string, day: string, grip?: HTMLButtonElement) {
    const row = rowsById.get(id);
    if (!row) return;
    const source = sourceSteps.get(id);
    const fact = factsFor(id);
    if (source?.due === day) return;
    let saved = false;
    if (fact?.kind === "step" && source?.change_id != null) {
      const path = `next-steps/${fact.id.slice("step:".length)}/changes`;
      saved = await update(
        path,
        { due_on: day, seen_change_id: source.change_id },
        `${row.name} moved to ${dayText(day, today)}.`,
        (body) => {
          const seen = body.rebased ? body.write_change_id : body.change_id;
          return seen == null
            ? undefined
            : {
                path,
                args: { due_on: source.due, seen_change_id: seen, strict_version: true },
                label: `${row.name} date restored.`,
              };
        },
      );
    } else if (planPath && version != null && row.kind === "todo") {
      saved = await update(
        planPath,
        { todo: id, target_on: day, base_version: version },
        `${row.name} expected by ${dayText(day, today)}.${id === "move_in" ? "" : " What follows moved with it."}`,
        (body) =>
          body.base_version == null
            ? undefined
            : {
                path: planPath,
                args: { todo: id, target_on: body.previous_on ?? null, base_version: body.base_version },
                label: `${row.name} date restored.`,
              },
      );
    }
    if (!grip) return;
    setPreview(null);
    if (!saved) return;
    const group = groups.find(({ rows }) => rows.some((item) => item.id === id));
    if (group && (document.activeElement === grip || (!grip.isConnected && document.activeElement === document.body))) {
      const fallbackIndex = groups.flatMap(({ rows }) => rows).findIndex((item) => item.id === id);
      setReveal({ group: group.id, row: id, day, focus: true, fallbackIndex });
    }
  }
  const displayedGroups =
    preview && rowsById.get(preview.id)?.kind === "step"
      ? groups.map((group) => ({
          ...group,
          rows: group.rows.map((row) =>
            row.kind === "step" && row.state === "open" && row.id === preview.id
              ? { ...row, due: preview.day, when: dayText(preview.day, today) }
              : row,
          ),
        }))
      : groups;
  const sourceRow = (id: string) => {
    const visible = rowsById.get(id);
    if (props.mode !== "plan" || preview?.id !== id || visible?.kind !== "todo") return visible;
    const original = factsFor(id);
    if (!original) return undefined;
    return chartRow(original, original.phase ?? props.phase, today, new Map(), new Set()) ?? undefined;
  };
  const selected =
    panel?.kind === "item"
      ? groups
          .filter((group) => list || !(folds[group.id] ?? group.startsFolded))
          .flatMap((group) => group.rows)
          .find((row) => row.id === panel.id)
      : undefined;
  // Discard a hidden selection so showing the row again cannot revive an old edit.
  if (panel?.kind === "item" && !selected) setPanel(undefined);
  const edit = selected && panel?.kind === "item" ? panel.edit : undefined;
  const selectedDay = selected ? rowDay(selected) : null;
  const selectedDate = selected?.kind === "todo" ? selected.when : selectedDay && dayText(selectedDay, today);
  const selectedFacts = selected ? factsFor(selected.id) : undefined;
  const stepVersion = selected ? sourceSteps.get(selected.id)?.change_id : null;
  const canSetDate =
    (selected?.kind === "step" &&
      selectedFacts?.kind === "step" &&
      selectedFacts.state !== "done" &&
      stepVersion != null) ||
    (props.mode === "plan" &&
      version != null &&
      selected?.kind === "todo" &&
      selectedFacts?.kind === "todo" &&
      (selected.id === "move_in"
        ? activeForecast && (selectedFacts.state === "undated" || selectedFacts.state === "expected")
        : selected.state === "expected" && selectedFacts.state === "expected" && selectedFacts.expected_from_on));
  function openItem(id: string) {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (panel?.kind !== "item" || panel.id !== id) {
      closeFocus.current = {
        id,
        opener: active && !active.closest(".deal-plan-details, .plan-confirmation") ? active : null,
      };
    }
    setPanel({ kind: "item", id });
  }
  function closeItem() {
    restoreOnClose.current = true;
    setPanel(undefined);
  }
  useLayoutEffect(() => {
    if (panel !== undefined || !restoreOnClose.current) return;
    restoreOnClose.current = false;
    const saved = closeFocus.current;
    closeFocus.current = null;
    if (!saved) return;
    if (saved.opener?.isConnected) {
      saved.opener.focus({ preventScroll: true });
      return;
    }
    const escaped = CSS.escape(saved.id);
    const fallback = planRoot.current?.querySelector<HTMLElement>(
      `[data-row="${escaped}"] .timeline-bar, [data-row="${escaped}"] .timeline-date-mark, [data-row="${escaped}"] .timeline-name, [data-plan-item="${escaped}"]`,
    );
    fallback?.focus({ preventScroll: true });
  }, [panel]);
  const canReset = activeForecast && props.canSave && version != null && Object.keys(own).length > 0;
  const statusHost = props.mode === "plan" ? props.statusHost : null;
  const reset = panel?.kind === "reset" && canReset;
  const criticalEdit =
    props.canSave &&
    selectedFacts?.kind === "critical_date" &&
    selectedFacts.status !== "cleared" &&
    selected &&
    (edit === "drop" || edit === "done")
      ? { rowId: selected.id, id: selectedFacts.id, resolution: edit === "drop" ? "dropped" : "done" }
      : undefined;
  const confirmation = reset ? "reset" : criticalEdit?.resolution;
  useLayoutEffect(() => {
    if (!statusHost?.checkVisibility() || (!status && !confirmation)) return;
    const header = statusHost.closest(".workspace-header") ?? statusHost;
    const bounds = header.getBoundingClientRect();
    const top = document.getElementById("appTopbar")?.getBoundingClientRect().bottom ?? 0;
    if (bounds.top < top || bounds.bottom > innerHeight) header.scrollIntoView({ block: "start", inline: "nearest" });
    if (confirmation) statusHost.querySelector<HTMLElement>("[data-plan-confirm]")?.focus({ preventScroll: true });
  }, [statusHost, status, confirmation]);

  const feedback = (
    <>
      {status && <small role="status">{status}</small>}
      {undo && !invalidMoveInUndo && (
        <button
          type="button"
          className="btn btn-quiet"
          disabled={busy}
          onClick={() => void update(undo.path, undo.args, undo.label)}
        >
          Undo
        </button>
      )}
    </>
  );
  const criticalConfirmation = criticalEdit && (
    <form
      className="plan-confirmation"
      onSubmit={(event) => {
        event.preventDefault();
        const reason = String(new FormData(event.currentTarget).get("reason")).trim();
        if (reason)
          void update(
            `critical-dates/${criticalEdit.id.slice(14)}/resolve`,
            { resolution: criticalEdit.resolution, reason },
            criticalEdit.resolution === "dropped" ? "Critical date dropped." : "Critical date marked done.",
          );
      }}
    >
      <label>
        Reason
        <input data-plan-confirm name="reason" required maxLength={500} />
      </label>
      <button className="btn" type="button" onClick={() => openItem(criticalEdit.rowId)}>
        Cancel
      </button>
      <button className="btn" type="submit" disabled={busy}>
        {criticalEdit.resolution === "dropped" ? "Drop date" : "Mark date done"}
      </button>
    </form>
  );
  const planStatus =
    statusHost &&
    createPortal(
      <>
        {feedback}
        {canReset && !confirmation && (
          <button type="button" className="btn btn-quiet" onClick={() => setPanel({ kind: "reset" })}>
            Reset to typical
          </button>
        )}
        {reset && planPath && (
          <section className="plan-confirmation" aria-label="Reset to typical">
            <span>Clear all dates you set for this deal?</span>
            <button className="btn" type="button" onClick={() => setPanel(undefined)}>
              Cancel
            </button>
            <button
              className="btn"
              type="button"
              data-plan-confirm
              onClick={() => {
                setPanel(undefined);
                void update(planPath, { base_version: version }, "Typical lengths restored.");
              }}
            >
              Reset to typical
            </button>
          </section>
        )}
        {criticalConfirmation}
      </>,
      statusHost,
    );
  const detail = selected && (
    <section className="deal-plan-details" aria-label={selected.name}>
      <button type="button" className="btn btn-quiet" aria-label="Close item" onClick={closeItem}>
        ×
      </button>
      <h3>{selected.name}</h3>
      <p>{selected.kind === "step" ? selected.owner : PHASES[selected.phase]}</p>
      {selectedDate && <p>{selectedDate}</p>}
      {selectedFacts?.kind === "todo" && selectedFacts.state === "skipped" && selectedFacts.skip_reason && (
        <p>{selectedFacts.skip_reason}</p>
      )}
      {props.mode === "plan" && props.openWorkflow?.items.has(selected.id) && selected.kind === "todo" && (
        <button
          className="btn workflow-touch"
          type="button"
          onClick={(event) => props.openWorkflow?.open(selected.id, event.currentTarget)}
        >
          Guidance and actions
        </button>
      )}
      {selected.kind === "todo" && selectedFacts?.kind === "todo" && selectedFacts.typical_days != null && (
        <p>Typical length {selectedFacts.typical_days} days</p>
      )}
      {props.canSave && canSetDate && (
        <button
          className="btn"
          type="button"
          disabled={busy}
          onClick={() => setPanel({ kind: "item", id: selected.id, edit: "date" })}
        >
          {selected.kind === "todo" ? "Set your own date" : "Change date"}
        </button>
      )}
      {props.canSave && selectedFacts?.kind === "step" && selectedFacts.state !== "done" && stepVersion != null && (
        <button
          className="btn"
          type="button"
          disabled={busy}
          onClick={() =>
            void update(
              `next-steps/${selectedFacts.id.slice(5)}/end`,
              { resolution: "done", base_version: stepVersion },
              "Step marked done.",
            )
          }
        >
          Mark done
        </button>
      )}
      {props.canSave && selectedFacts?.kind === "critical_date" && selectedFacts.status !== "cleared" && (
        <>
          {selectedFacts.status === "proposed" ? (
            <button
              className="btn"
              type="button"
              disabled={busy}
              onClick={() =>
                void update(`critical-dates/${selectedFacts.id.slice(14)}/confirm`, {}, "Critical date confirmed.")
              }
            >
              Confirm
            </button>
          ) : (
            <button
              className="btn"
              type="button"
              onClick={() => setPanel({ kind: "item", id: selected.id, edit: "done" })}
            >
              Mark done
            </button>
          )}
          <button
            className="btn"
            type="button"
            onClick={() => setPanel({ kind: "item", id: selected.id, edit: "drop" })}
          >
            Drop
          </button>
        </>
      )}
      {edit === "date" && props.canSave && canSetDate && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const day = new FormData(event.currentTarget).get("day");
            if (typeof day === "string" && day) void changeDate(selected.id, day);
          }}
        >
          <FormDate
            key={selected.id}
            name="day"
            label="New date"
            required
            disabled={busy}
            min={selected.id !== "move_in" && "start" in selected && selected.start > today ? selected.start : today}
            value={rowDay(selected)}
          />
          <button className="btn" type="submit" disabled={busy}>
            Save date
          </button>
        </form>
      )}
      {board && criticalConfirmation}
    </section>
  );
  const auxiliary = (
    <>
      {panel?.kind === "lengths" && props.mode === "plan" && (
        <TypicalLengths
          kind={props.kind ?? "lease"}
          request={props.request}
          reload={props.reload}
          canSave={props.canSave}
          report={setStatus}
          close={() => setPanel(undefined)}
        />
      )}
    </>
  );
  useEffect(() => {
    const root = planRoot.current;
    if (!root || !selected || confirmation) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        !(event.target instanceof Node && root.contains(event.target)) ||
        document.querySelector("dialog[open]")
      ) {
        return;
      }
      event.preventDefault();
      restoreOnClose.current = true;
      setPanel(undefined);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [selected, confirmation]);
  const notice = props.mode === "plan" ? forecastGapNotice(props.plan) : "";
  const gap = notice && <p className="deal-plan-gap">{notice}</p>;
  if (list)
    return (
      <div className="deal-plan-mobile" ref={planRoot}>
        {planStatus}
        {controls}
        {auxiliary}
        {gap}
        <PlanDateList groups={groups} today={today} opened={selected?.id} open={openItem} detail={detail} />
      </div>
    );
  return (
    <div className="deal-plan" ref={planRoot} data-board={board || undefined}>
      {planStatus}
      <aside className="deal-plan-list">
        <h3>Milestones</h3>
        <ul>
          {milestones
            .sort((a, b) => a.day.localeCompare(b.day))
            .slice(0, board ? 6 : undefined)
            .map((item) => (
              <li key={`${item.group}:${item.row ?? item.label}`}>
                <button type="button" onClick={() => setReveal({ ...item })}>
                  <i aria-hidden="true" />
                  <span>
                    {item.label}
                    {item.deal && <small>{item.deal}</small>}
                  </span>
                  <small>
                    {item.expected ? "exp. " : ""}
                    {dayText(item.day, today)}
                  </small>
                </button>
              </li>
            ))}
        </ul>
        {!milestones.length && <p>No upcoming milestones</p>}
        {board && <h3>Saved views</h3>}
        {board && savedViews}
      </aside>
      <div className="deal-plan-chart">
        <Timeline
          {...range(groups, today)}
          key={foldKey}
          foldKey={foldKey}
          phaseFolds={phaseFolds}
          today={today}
          groups={displayedGroups}
          links={links}
          board={board}
          toolsHost={props.mode === "board" ? props.toolsHost : undefined}
          reveal={reveal}
          onOpen={openItem}
          controls={controls}
          cornerLabel={groups.length ? count : "No matching items"}
          changeDate={
            props.canSave
              ? {
                  source: sourceRow,
                  preview,
                  busy,
                  show: (day) => {
                    setPreview(day);
                    setReveal(undefined);
                  },
                  begin: (id) => (day, grip) => void changeDate(id, day, grip),
                  canMove: (row) => {
                    if (row.kind === "step") return row.state === "open" && sourceSteps.get(row.id)?.change_id != null;
                    const fact = factsFor(row.id);
                    return (
                      version != null &&
                      fact?.kind === "todo" &&
                      fact.state === "expected" &&
                      fact.expected_from_on != null &&
                      fact.expected_to_on != null
                    );
                  },
                }
              : undefined
          }
        />
        {gap}
        <footer className="deal-plan-footer">
          {board && status ? (
            feedback
          ) : (
            <>
              <span>Recorded</span>
              <span>Expected</span>
            </>
          )}
        </footer>
      </div>
      {detail}
      {auxiliary}
    </div>
  );
}

export function mountDealPlan(host: HTMLElement) {
  const root = createRoot(host);
  return {
    update(input: Inputs) {
      flushSync(() => root.render(<PlanScreen key={input.mode === "plan" ? input.deal : "board"} {...input} />));
    },
    dispose() {
      root.unmount();
    },
  };
}
