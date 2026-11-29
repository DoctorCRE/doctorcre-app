export type KnowledgeValue = {
  amount?: string | number | null;
  upper_amount?: string | number | null;
  unit?: string | null;
  denominator?: string | number | null;
  denominator_unit?: string | null;
  ratio?: string | null;
  effective_on?: string | null;
  last_checked_on?: string | null;
};
export type KnowledgeSource = {
  id: string;
  locator: string | null;
  observed_on: string | null;
  document_id: string | null;
  activity_id: string | null;
  deal_id: string | null;
};

export function words(value: string | null | undefined) {
  return (value ?? "").replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
}

export function knowledgeDate(value: string | undefined | null) {
  if (!value) return "";
  const day = new Date(`${value.slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(day.getTime())
    ? value
    : day.toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" });
}

const numeral = new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 });
const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 2,
  minimumFractionDigits: 0,
});
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 4 });
export function shownValue(value: KnowledgeValue) {
  if (value.amount == null) return "";
  const format = value.unit === "usd" ? usd : value.unit === "fraction" ? percent : numeral;
  const amount = [value.amount, value.upper_amount]
    .filter((part) => part != null)
    .map((part) => format.format(Number(part)))
    .join("–");
  const unit = value.unit && !["usd", "fraction"].includes(value.unit) ? ` ${value.unit.replaceAll("_", " ")}` : "";
  const denominatorUnit = value.denominator_unit?.replaceAll("_", " ") ?? "";
  const denominator =
    value.denominator != null ? ` / ${numeral.format(Number(value.denominator))} ${denominatorUnit}` : "";
  const ratio =
    value.ratio == null
      ? ""
      : value.denominator_unit === value.unit
        ? ` · ${percent.format(Number(value.ratio))}`
        : ` · ${numeral.format(Number(value.ratio))}${denominatorUnit ? ` per ${denominatorUnit}` : ""}`;
  return `${amount}${unit}${denominator}${ratio}`;
}

export function KnowledgeSources({ sources }: { sources: KnowledgeSource[] }) {
  if (!sources.length) return null;
  return (
    <section aria-label="Sources">
      <h3>Sources</h3>
      <ul>
        {sources.map((source) => {
          const link = URL.parse(source.locator ?? "");
          return (
            <li key={source.id}>
              {link && ["http:", "https:"].includes(link.protocol) ? (
                <a href={link.href}>{source.locator}</a>
              ) : (
                source.locator && <span>{source.locator}</span>
              )}
              {source.deal_id && (
                <>
                  {" "}
                  <a href={`/deals?deal=${encodeURIComponent(source.deal_id)}`}>Open source deal</a>
                </>
              )}
              {source.document_id && (
                <a href={`/api/engine/documents/${encodeURIComponent(source.document_id)}`}>Filed document</a>
              )}
              {!source.locator && !source.deal_id && !source.document_id && "Recorded activity"}
              {source.observed_on && (
                <>
                  {" "}
                  · <time dateTime={source.observed_on}>{knowledgeDate(source.observed_on)}</time>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function knowledgeSaveError<T = never>(error: unknown, conflictMessage?: () => T) {
  if (typeof error === "object" && error) {
    const payload = "payload" in error ? error.payload : null;
    if (typeof payload === "object" && payload && "error" in payload && payload.error === "hidden_rows")
      return "This item has private rows. Ask the other partner to review it.";
    if ("status" in error && error.status === 409)
      return conflictMessage?.() ?? "This revision changed. Reopen it before trying again.";
  }
  return "Save could not be confirmed. Try again to check it.";
}
