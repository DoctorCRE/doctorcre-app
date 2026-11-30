import { useQuery } from "@tanstack/react-query";
import { PulseCount } from "./deals-tile";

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

export function LeadPulse() {
  const leads = useQuery({
    queryKey: ["home-leads"],
    queryFn: ({ signal }) => readLeadCounts(signal),
    // eslint-disable-next-line no-restricted-syntax -- The Leads counts read once a minute while visible and online.
    refetchInterval: () => (navigator.onLine && document.visibilityState === "visible" ? 60_000 : false),
  });
  const late = leads.data?.followUpsLate ?? 0;
  return (
    <PulseCount
      label="New leads"
      count={leads.data?.newFromEmail ?? null}
      href="/leads"
      note={
        leads.isError
          ? "Lead counts unavailable"
          : late
            ? `${late} ${late === 1 ? "follow-up" : "follow-ups"} late`
            : undefined
      }
    />
  );
}
