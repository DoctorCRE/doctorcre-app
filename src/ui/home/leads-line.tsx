import { useQuery } from "@tanstack/react-query";

type Counts = { newFromEmail: number; followUpsLate: number };
const count = (value: unknown) => (Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null);

// The engine counts the Leads board's New from email and Follow-up late badges.
async function readLeadCounts(signal: AbortSignal): Promise<Counts> {
  const { sessionFetch } = await import(new URL("./private-session.js", import.meta.url).href);
  const response: Response = await sessionFetch("/api/engine/leads/counts", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw Error("Lead counts unavailable");
  const answer = await response.json();
  const newFromEmail = count(answer?.new_from_email);
  const followUpsLate = count(answer?.follow_ups_late);
  if (answer?.schema_version !== "lead-counts.v1" || newFromEmail === null || followUpsLate === null)
    throw Error("Lead counts unavailable");
  return { newFromEmail, followUpsLate };
}

function useHomeLeads(enabled: boolean) {
  return useQuery({
    queryKey: ["home-leads"],
    queryFn: ({ signal }) => readLeadCounts(signal),
    enabled,
    // eslint-disable-next-line no-restricted-syntax -- The Leads counts read once a minute while visible and online.
    refetchInterval: () => (navigator.onLine && document.visibilityState === "visible" ? 60_000 : false),
  });
}

export function NewLeadsKpiTile({ enabled }: { enabled: boolean }) {
  const leads = useHomeLeads(enabled);
  const late = leads.data?.followUpsLate ?? 0;
  const newCount = leads.data?.newFromEmail ?? null;
  const subtext = leads.isError
    ? "Lead counts unavailable"
    : late > 0
      ? `${late} ${late === 1 ? "follow-up" : "follow-ups"} late`
      : "Open Leads";
  return (
    <a className="home-kpi-tile" href="/leads">
      <div className="home-kpi-top">
        <span className="home-kpi-label">New Leads</span>
        {late > 0 && <span className="home-kpi-badge warn">{late} late</span>}
      </div>
      <strong className="home-kpi-num" title={newCount === null ? "New Leads unavailable" : undefined}>
        {newCount ?? "—"}
      </strong>
      <span className="home-kpi-sub">{subtext}</span>
    </a>
  );
}
