import { useEffect, useId, useState } from "react";
// Mermaid's published declarations import this package without declaring it.
import type {} from "type-fest";
import { z } from "zod";

const citation = z.object({
  label: z.string(),
  href: z.string().refine((href) => href.startsWith("/") && !href.startsWith("//") && !/[\\\s]/.test(href)),
});
const title = z.string().min(1).max(80);
export const docVisuals = z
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
        mermaid: z.string().max(2000),
        sources: z.array(citation),
      }),
    ]),
  )
  .max(3)
  .catch([]);

type DocVisual = z.infer<typeof docVisuals>[number];
type Citation = z.infer<typeof citation>;
type Chart = Extract<DocVisual, { kind: "chart" }>;
type Diagram = Extract<DocVisual, { kind: "diagram" }>;

type DiagramRenderer = (id: string, source: string) => Promise<string>;
type Mermaid = Pick<typeof import("mermaid").default, "initialize" | "render">;

export function mermaidDiagramRenderer(load: () => Promise<Mermaid>): DiagramRenderer {
  let initialized: Promise<Mermaid> | undefined;
  return async (id, source) => {
    initialized ??= load().then((mermaid) => {
      mermaid.initialize({
        securityLevel: "strict",
        startOnLoad: false,
        htmlLabels: false,
        suppressErrorRendering: true,
        theme: document.documentElement.dataset.theme === "dark" ? "dark" : "neutral",
      });
      return mermaid;
    });
    const mermaid = await initialized;
    const { svg } = await mermaid.render(id, source);
    return svg;
  };
}

// An answer is an ordered snapshot. Its rows and blocks have no independent IDs.
function snapshotItems<T>(items: readonly T[]) {
  return Array.from(items.entries(), ([index, item]) => ({ key: String(index), item }));
}

function SourceLinks({ sources }: { sources: Citation[] }) {
  if (sources.length === 0) return null;
  return (
    <ul aria-label="Sources" className="doc-chat__sources">
      {snapshotItems(sources).map(({ item: { label, href }, key }) => (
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

function PointDetails({ point, unit }: { point: Chart["points"][number]; unit: Chart["unit"] }) {
  const { label, value, sources } = point;
  return (
    <>
      <b>{label}</b> {unit === "usd" ? dollars.format(value) : number.format(value) + (unit ? units[unit] : "")}
      <SourceLinks sources={sources} />
    </>
  );
}

function ChartBody({ chart, points, unit }: Chart) {
  const [selectedIndex, selectPoint] = useState<number>();
  const selected = selectedIndex === undefined ? undefined : points[selectedIndex];
  const magnitude = Math.max(1, ...points.map(({ value }) => Math.abs(value)));
  const scaled = points.map(({ value }) => value / magnitude);
  const range = chart === "bar" ? [0, ...scaled] : scaled;
  const min = Math.min(...range);
  const max = Math.max(...range);
  const height = 120;
  const width = 360;
  const y = (value: number) => (max === min ? height / 2 : 12 + (height - 24) * ((max - value) / (max - min)));
  const slot = width / points.length;
  const marks = points.map(({ label, value }, index) => ({ label, x: (index + 0.5) * slot, y: y(value / magnitude) }));
  const baseline = y(0);
  return (
    <>
      <div className="doc-chat__chart">
        <svg viewBox={`0 0 ${width} ${height}`} width={width} aria-hidden="true">
          {chart === "bar" ? (
            <path d={`M0 ${baseline}h${width}`} stroke="currentColor" opacity="0.35" />
          ) : (
            <polyline
              points={marks.map(({ x, y }) => `${x},${y}`).join(" ")}
              stroke="currentColor"
              strokeWidth="2"
              fill="none"
            />
          )}
          {marks.map(({ x, y }, index) => {
            const fill = index === selectedIndex ? "var(--fg)" : "currentColor";
            return chart === "bar" ? (
              <rect
                key={x}
                x={x - slot / 3}
                y={Math.min(y, baseline)}
                height={Math.max(1, Math.abs(baseline - y))}
                width={(slot * 2) / 3}
                fill={fill}
              />
            ) : (
              <circle key={x} cx={x} cy={y} r="4" fill={fill} />
            );
          })}
        </svg>
        {marks.map(({ label, x, y }, index) => (
          <button
            key={x}
            type="button"
            aria-label={label}
            aria-pressed={selectedIndex === index}
            style={{
              left: `${((x - slot / 2) / width) * 100}%`,
              width: `${(slot / width) * 100}%`,
              top: chart === "bar" ? 0 : `${((y - 12) / height) * 100}%`,
              height: chart === "bar" ? "100%" : "20%",
            }}
            onPointerEnter={(event) => {
              if (event.pointerType === "mouse") selectPoint(index);
            }}
            onClick={() => selectPoint(index)}
          />
        ))}
      </div>
      {selected && (
        <section aria-label="Selected point" className="doc-chat__chart-selection">
          <PointDetails point={selected} unit={unit} />
        </section>
      )}
      <ol className="doc-chat__chart-values">
        {snapshotItems(points).map(({ item: point, key }) => (
          <li key={key}>
            <PointDetails point={point} unit={unit} />
          </li>
        ))}
      </ol>
    </>
  );
}

function canRenderDiagram(source: string) {
  return (
    /^(?:flowchart (?:TD|LR)|timeline)\r?\n/.test(source) &&
    !/\b(?:click|href|style|classDef)\b|%%\{|<|[a-z][\w+.-]*:\/\/|\b(?:blob|data|file|javascript|mailto|sms|tel):/i.test(
      source,
    )
  );
}

function DiagramBody({ diagram, render }: { diagram: Diagram; render: DiagramRenderer }) {
  const id = useId();
  const { mermaid, sources, title } = diagram;
  const [image, setImage] = useState<{ url: string; width: number }>();
  useEffect(() => {
    if (!canRenderDiagram(mermaid)) return;
    const deadline = performance.now() + 5000;
    let mounted = true;
    // The image keeps the renderer's SVG outside the app document.
    render(`doc-visual-${id.replace(/[^a-z0-9_-]/gi, "")}`, mermaid)
      .then((svg) => {
        if (!mounted || performance.now() > deadline) return;
        const svgRoot = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
        const width = Number(svgRoot.getAttribute("viewBox")?.split(/\s+/)[2] ?? svgRoot.getAttribute("width"));
        setImage({ url: `data:image/svg+xml,${encodeURIComponent(svg)}`, width: width > 0 ? Math.ceil(width) : 300 });
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [id, mermaid, render]);
  return (
    <>
      {image && (
        <div className="doc-chat__table-scroll">
          <img src={image.url} alt={title} width={image.width} onError={() => setImage(undefined)} />
        </div>
      )}
      <pre className="doc-chat__diagram-text">{mermaid}</pre>
      <SourceLinks sources={sources} />
    </>
  );
}

function VisualBody({ block, render }: { block: DocVisual; render: DiagramRenderer }) {
  switch (block.kind) {
    case "table":
      return (
        <div className="doc-chat__table-scroll">
          <table className="doc-chat__table">
            <thead>
              <tr>
                {snapshotItems(block.columns).map(({ item: column, key }) => (
                  <th key={key} scope="col">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {snapshotItems(block.rows).map(({ item: row, key }) => (
                <tr key={key}>
                  {snapshotItems(row).map(({ item: { text, source }, key }) => (
                    <td key={key}>
                      {source ? (
                        <a href={source.href} title={source.label}>
                          {text}
                        </a>
                      ) : (
                        text
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "chart":
      return <ChartBody {...block} />;
    case "diagram":
      return <DiagramBody key={block.mermaid} diagram={block} render={render} />;
  }
}

export function DocVisuals({
  blocks,
  renderDiagram,
}: {
  blocks: readonly DocVisual[];
  renderDiagram: DiagramRenderer;
}) {
  const id = useId();
  return snapshotItems(blocks).map(({ item: block, key }) => (
    <section key={key} aria-labelledby={`${id}-${key}`} className="doc-chat__visual">
      <h3 id={`${id}-${key}`}>{block.title}</h3>
      <VisualBody block={block} render={renderDiagram} />
    </section>
  ));
}
