import { useEffect, useId, useState } from "react";
import { z } from "zod";

const citation = z.object({
  label: z.string(),
  href: z.string().refine((href) => href.startsWith("/") && !href.startsWith("//") && !/[\\\s]/.test(href)),
});
const title = z.string().min(1).max(80);
const visualsSchema = z
  .array(
    z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("table"),
          title,
          columns: z.array(z.string()).min(2).max(6),
          rows: z
            .array(z.array(z.object({ text: z.string().max(120), source: citation.optional() })))
            .min(1)
            .max(20),
        })
        .refine(({ columns, rows }) => rows.every((row) => row.length === columns.length)),
      z.object({
        kind: z.literal("chart"),
        title,
        chart: z.enum(["bar", "line"]),
        unit: z.enum(["usd", "sqft", "percent", "days"]).nullable(),
        points: z
          .array(z.object({ label: z.string(), value: z.number(), sources: z.array(citation) }))
          .min(1)
          .max(24),
      }),
      z.object({
        kind: z.literal("diagram"),
        title,
        mermaid: z
          .string()
          .max(2000)
          .refine(
            (source) =>
              /^(?:flowchart (?:TD|LR)|timeline)\r?\n/.test(source) &&
              !/\b(?:click|href|style|classDef)\b|%%\{|<|(?:https?|ftp):\/\//i.test(source),
          ),
        sources: z.array(citation),
      }),
    ]),
  )
  .max(3);

type DocVisual = z.infer<typeof visualsSchema>[number];
type Citation = z.infer<typeof citation>;
type Chart = Extract<DocVisual, { kind: "chart" }>;
type Diagram = Extract<DocVisual, { kind: "diagram" }>;

export function parseDocVisuals(answer: unknown): DocVisual[] {
  if (!answer || typeof answer !== "object" || !("visuals" in answer)) return [];
  const parsed = visualsSchema.safeParse(answer.visuals);
  return parsed.success ? parsed.data : [];
}

type DiagramRenderer = (id: string, source: string) => Promise<string>;
type Mermaid = {
  initialize: (config: {
    securityLevel: "strict";
    startOnLoad: false;
    htmlLabels: false;
    suppressErrorRendering: true;
  }) => void;
  render: (id: string, source: string) => Promise<{ svg: string }>;
};

export function mermaidDiagramRenderer(mermaid: Mermaid): DiagramRenderer {
  mermaid.initialize({ securityLevel: "strict", startOnLoad: false, htmlLabels: false, suppressErrorRendering: true });
  return async (id, source) => (await mermaid.render(id, source)).svg;
}

function keyed<T>(items: readonly T[], label: (item: T) => string) {
  const counts = new Map<string, number>();
  return items.map((item) => {
    const value = label(item);
    const occurrence = counts.get(value) ?? 0;
    counts.set(value, occurrence + 1);
    return { item, key: JSON.stringify([value, occurrence]) };
  });
}

function SourceLinks({ sources }: { sources: Citation[] }) {
  if (sources.length === 0) return null;
  return (
    <ul aria-label="Sources">
      {keyed(sources, (source) => JSON.stringify(source)).map(({ item: { label, href }, key }) => (
        <li key={key}>
          <a href={href}>{label}</a>
        </li>
      ))}
    </ul>
  );
}

const units = { usd: "", sqft: " sq ft", percent: "%", days: " days" };
const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 21 });
const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumSignificantDigits: 21,
});

function ChartMarks({ chart, points }: Chart) {
  const values = points.map(({ value }) => value);
  const magnitude = Math.max(1, ...values.map(Math.abs));
  const scaled = values.map((value) => value / magnitude);
  const min = Math.min(...(chart === "bar" ? [0, ...scaled] : scaled));
  const max = Math.max(...(chart === "bar" ? [0, ...scaled] : scaled));
  const height = 120;
  const width = 360;
  const y = (value: number) => (max === min ? height / 2 : 8 + (height - 16) * ((max - value) / (max - min)));
  const slot = width / values.length;
  const marks = scaled.map((value, index) => ({ x: (index + 0.5) * slot, y: y(value) }));
  const baseline = y(0);
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} style={{ maxWidth: "100%" }} aria-hidden="true">
      {chart === "bar" ? (
        <>
          <path d={`M0 ${baseline}h${width}`} stroke="currentColor" opacity="0.35" />
          {marks.map(({ x, y }) => (
            <rect
              key={x}
              x={x - slot / 3}
              y={Math.min(y, baseline)}
              height={Math.abs(baseline - y)}
              width={(slot * 2) / 3}
              fill="currentColor"
            />
          ))}
        </>
      ) : (
        <>
          <polyline
            points={marks.map(({ x, y }) => `${x},${y}`).join(" ")}
            stroke="currentColor"
            strokeWidth="2"
            fill="none"
          />
          {marks.map(({ x, y }) => (
            <circle key={x} cx={x} cy={y} r="3" fill="currentColor" />
          ))}
        </>
      )}
    </svg>
  );
}

function DiagramBody({ diagram, render }: { diagram: Diagram; render: DiagramRenderer | undefined }) {
  const id = useId();
  const { mermaid, sources, title } = diagram;
  const [image, setImage] = useState<{ source: string; url: string }>();
  useEffect(() => {
    if (!render) return;
    let cancelled = false;
    // Rendering as an image keeps Mermaid's markup outside the document.
    render(`doc-visual-${id.replace(/[^a-z0-9_-]/gi, "")}`, mermaid).then(
      (svg) => {
        if (!cancelled) setImage({ source: mermaid, url: `data:image/svg+xml,${encodeURIComponent(svg)}` });
      },
      () => {
        if (!cancelled) setImage(undefined);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [id, mermaid, render]);
  return (
    <>
      {render && image?.source === mermaid && <img src={image.url} alt={title} style={{ maxWidth: "100%" }} />}
      <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{mermaid}</pre>
      <SourceLinks sources={sources} />
    </>
  );
}

function VisualBody({ block, render }: { block: DocVisual; render: DiagramRenderer | undefined }) {
  switch (block.kind) {
    case "table":
      return (
        <table>
          <thead>
            <tr>
              {keyed(block.columns, (column) => column).map(({ item: column, key }) => (
                <th key={key} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {keyed(block.rows, (row) => JSON.stringify(row)).map(({ item: row, key }) => (
              <tr key={key}>
                {keyed(row, (cell) => JSON.stringify(cell)).map(({ item: { text, source }, key }) => (
                  <td key={key}>{source ? <a href={source.href}>{text}</a> : text}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    case "chart":
      return (
        <>
          <ChartMarks {...block} />
          <ol>
            {keyed(block.points, (point) => JSON.stringify(point)).map(({ item: { label, value, sources }, key }) => (
              <li key={key}>
                <b>{label}</b>{" "}
                {block.unit === "usd"
                  ? dollars.format(value)
                  : number.format(value) + (block.unit ? units[block.unit] : "")}
                <SourceLinks sources={sources} />
              </li>
            ))}
          </ol>
        </>
      );
    case "diagram":
      return <DiagramBody diagram={block} render={render} />;
  }
}

export function DocVisuals({
  blocks,
  renderDiagram,
}: {
  blocks: readonly DocVisual[];
  renderDiagram?: DiagramRenderer;
}) {
  const id = useId();
  return keyed(blocks, (block) => JSON.stringify(block)).map(({ item: block, key }, index) => (
    <section key={key} aria-labelledby={`${id}-${index}`} style={{ minWidth: 0, maxWidth: "100%" }}>
      <h3 id={`${id}-${index}`}>{block.title}</h3>
      <div style={{ overflow: "auto" }}>
        <VisualBody block={block} render={renderDiagram} />
      </div>
    </section>
  ));
}
