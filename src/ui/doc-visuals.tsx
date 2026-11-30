import type { ELK, ElkExtendedEdge, ElkNode, ElkPoint, ElkPort, ElkShape } from "elkjs/lib/elk.bundled.js";
import { type SVGProps, useEffect, useId, useMemo, useState } from "react";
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

function ChartBody({ chart, points, title, unit }: Chart) {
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
  const targetHeight = chart === "bar" ? height : 60;
  return (
    <>
      <div className="doc-chat__chart">
        <svg viewBox={`0 0 ${width} ${height}`} width={width}>
          <title>{title}</title>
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
          {marks.map(({ label, x, y }, index) => {
            const selected = index === selectedIndex;
            const fill = selected ? "var(--fg)" : "currentColor";
            const select = () => selectPoint(index);
            // SVG has no native button element.
            const button: SVGProps<SVGRectElement> = {
              role: "button",
              tabIndex: 0,
              "aria-label": label,
              "aria-pressed": selected,
              onMouseEnter: select,
              onFocus: select,
              onClick: select,
              onKeyDown: (event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  select();
                }
              },
            };
            return (
              <g key={x}>
                {chart === "bar" ? (
                  <rect
                    x={x - slot / 3}
                    y={Math.min(y, baseline)}
                    height={Math.max(1, Math.abs(baseline - y))}
                    width={(slot * 2) / 3}
                    fill={fill}
                  />
                ) : (
                  <circle cx={x} cy={y} r="4" fill={fill} />
                )}
                <rect
                  className="doc-chat__chart-target"
                  x={x - slot / 2}
                  y={Math.max(0, Math.min(y - targetHeight / 2, height - targetHeight))}
                  width={slot}
                  height={targetHeight}
                  fill="transparent"
                  {...button}
                />
              </g>
            );
          })}
        </svg>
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

type Direction = "TD" | "TB" | "BT" | "LR" | "RL";
type FlowNode = { kind: "node"; id: string; label: string };
type FlowGroup = { kind: "group"; id: string; label: string; direction: Direction; children: (FlowNode | FlowGroup)[] };
const flowLinks = ["-->", "---", "-.->", "==>"] as const;
type FlowEdge = { from: string; to: string; link: (typeof flowLinks)[number]; label: string };
type TimelineRow = { kind: "section"; label: string } | { kind: "period"; label: string; events: string[] };

const direction = z.enum(["TD", "TB", "BT", "LR", "RL"]);
const diagramText = /(?:[^"()[\]{}|;#<>`@~\p{Cc}]+|"[^"#<>`\p{Cc}]+")/u.source;
// Keep the statement grammar in sync with Engine 79c721e (src/doc-tools.ts).
const flowKeyword =
  /(?:class|classDef|click|default|end|flowchart|graph|href|interpolate|linkStyle|style|subgraph|swimlane-beta|_blank|_parent|_self|_top)\b/
    .source;
const foldedKeywords =
  "activate|actor|alt|and|as|autonumber|box|break|create|critical|deactivate|destroy|details|else|link|links|loop|note|off|opt|option|over|par|par_over|participant|properties|rect|scale|sequencediagram|state|statediagram|statediagram-v2|title|width".replace(
    /[a-z]/g,
    (letter) => `[${letter}${letter.toUpperCase()}]`,
  );
const reservedId = `(?:accDescr|accTitle|call|direction|${foldedKeywords})(?![\\w-])`;
const nodeId = `(?![0-9]*(?:${flowKeyword}|${reservedId}))[a-zA-Z0-9_]+(?:-[a-zA-Z0-9_]+)*`;
const square = [/\[(?![/\\])/.source, /\]/.source];
const nodeShapes = [
  square,
  [/\((?!-)/.source, /\)/.source],
  [/\{/.source, /\}/.source],
  [/\(\((?!-)/.source, /\)\)/.source],
  [/\(\(\(/.source, /\)\)\)/.source],
  [/\(-/.source, /-\)/.source],
  [/\{\{/.source, /\}\}/.source],
  [/\(\[/.source, /\]\)/.source],
  [/\[\[/.source, /\]\]/.source],
  [/\[\(/.source, /\)\]/.source],
  [/\[\//.source, /\/\]/.source],
  [/\[\//.source, /\\\]/.source],
  [/\[\\/.source, /\/\]/.source],
  [/\[\\/.source, /\\\]/.source],
];
const flowNode = new RegExp(
  `^(${nodeId})(?:${nodeShapes.map(([open, close]) => `${open}(${diagramText})${close}`).join("|")})?`,
  "u",
);
const flowLabel = new RegExp(`^\\|(${diagramText})\\|`, "u");
const subgraph = new RegExp(`^subgraph[ \t]+(${nodeId})(?:[ \t]*${square[0]}(${diagramText})${square[1]})?$`, "u");

function parseFlowStatement(statement: string) {
  const nodes: { id: string; label: string | undefined }[] = [];
  const edges: FlowEdge[] = [];
  function consumeNode(input: string, pending?: Omit<FlowEdge, "to">): boolean {
    const match = flowNode.exec(input);
    if (!match?.[1]) return false;
    const [token, id, ...labels] = match;
    nodes.push({ id, label: labels.find((label) => label !== undefined) });
    if (pending) edges.push({ ...pending, to: id });

    const tail = input.slice(token.length);
    const edge = tail.trimStart();
    if (!edge) return true;
    const link = flowLinks.find((link) => edge.startsWith(link));
    if (!link || (link === "---" && (edge[3] === "o" || edge[3] === "x"))) return false;
    if ((token === "x" || token === "o") && tail === edge) return false;

    const target = edge.slice(link.length).trimStart();
    const label = flowLabel.exec(target);
    const next = label ? target.slice(label[0].length).trimStart() : target;
    return consumeNode(next, { from: id, link, label: label?.[1] ?? "" });
  }
  return consumeNode(statement) ? { nodes, edges } : null;
}

function parseFlow(lines: string[], initialDirection: Direction) {
  const root: FlowGroup = { kind: "group", id: "", label: "", direction: initialDirection, children: [] };
  const groups = [{ group: root, openedAt: 0 }];
  const nodes = new Map<string, { node: FlowNode; group: FlowGroup }>();
  const groupIds = new Set<string>();
  const edges: FlowEdge[] = [];
  let statements = 0;
  for (const line of lines) {
    const statement = line.trim().replace(/;\s*$/, "").trimEnd();
    const group = groups.at(-1)?.group ?? root;
    const localDirection = direction.safeParse(/^direction[ \t]+(\w+)$/.exec(statement)?.[1]);
    const opening = subgraph.exec(statement);
    if (localDirection.success && group !== root) {
      group.direction = localDirection.data;
    } else if (/direction\s+(?:TD|TB|BT|LR|RL)/.test(statement)) {
      return null;
    } else if (opening?.[1]) {
      const child: FlowGroup = {
        kind: "group",
        id: opening[1],
        label: opening[2] ?? opening[1],
        direction: group.direction,
        children: [],
      };
      group.children.push(child);
      groupIds.add(child.id);
      groups.push({ group: child, openedAt: statements });
    } else if (statement === "end") {
      if (groups.length === 1 || groups.pop()?.openedAt === statements) return null;
    } else {
      const flow = parseFlowStatement(statement);
      if (!flow) return null;
      statements++;
      for (const { id, label } of flow.nodes) {
        const existing = nodes.get(id);
        if (!existing) {
          const node: FlowNode = { kind: "node", id, label: label ?? id };
          nodes.set(id, { node, group });
          group.children.push(node);
          continue;
        }
        if (existing.group === root && group !== root) {
          root.children = root.children.filter((child) => child !== existing.node);
          group.children.push(existing.node);
          existing.group = group;
        }
        if (label !== undefined) existing.node.label = label;
      }
      edges.push(...flow.edges);
    }
  }
  return statements && groups.length === 1 ? { root, edges, groupIds } : null;
}

const timelineKeyword =
  /^(?:timeline|title|section|accTitle|accDescr|end|subgraph|direction|click|call|href|style|linkStyle|classDef|class|interpolate|flowchart|graph)\b/i;
const timelineText = /^(?!%)(?=.*[\p{L}\p{N}])[\p{L}\p{M}\p{N} .,!?'"’“”&+/$%_()–—-]+$/u;
const validTimelineLabel = (label: string) => timelineText.test(label) && !timelineKeyword.test(label);

function parseTimeline(lines: string[]) {
  let title = "";
  let period: Extract<TimelineRow, { kind: "period" }> | undefined;
  const rows: TimelineRow[] = [];
  for (const line of lines) {
    const statement = line.trim();
    const heading = /^(title|section)[ \t]+(.+)$/i.exec(statement);
    if (heading?.[2]) {
      if (!validTimelineLabel(heading[2])) return null;
      if (heading[1]?.toLowerCase() === "title") title = heading[2];
      else {
        rows.push({ kind: "section", label: heading[2] });
        period = undefined;
      }
      continue;
    }
    const [time = "", ...events] = statement.split(":");
    if (!events.length || !events.every((event) => /^[ \t]/.test(event) && validTimelineLabel(event.trim()))) {
      return null;
    }
    if (time) {
      const label = time.trimEnd();
      if (!validTimelineLabel(label)) return null;
      period = { kind: "period", label, events: [] };
      rows.push(period);
    } else if (!period || !/^[ \t]/.test(line)) return null;
    period.events.push(...events.map((event) => event.trim()));
  }
  return rows.some((row) => row.kind === "period") ? { title, rows } : null;
}

function parseDiagram(source: string) {
  if (
    /[^\S \t\r\n]|\r(?!\n)/u.test(source) ||
    /\b(?:click|href|style|classDef)\b|%%\{|<|[a-z][\w+.-]*:\/\/|\b(?:blob|data|file|javascript|mailto|sms|tel):/i.test(
      source,
    )
  )
    return null;
  const [header, ...body] = source.split(/\r?\n/);
  const lines = body.filter((line) => line.trim() && !/^[ \t]*%%.+$/.test(line));
  if (lines.some((line) => line.includes("%%"))) return null;
  if (header === "timeline") {
    const timeline = parseTimeline(lines);
    return timeline && { kind: "timeline" as const, ...timeline };
  }
  const orientation = direction.safeParse(/^flowchart (TD|LR|RL|BT)$/.exec(header ?? "")?.[1]);
  if (!orientation.success) return null;
  const flow = parseFlow(lines, orientation.data);
  return flow && { kind: "flowchart" as const, ...flow };
}

const labelLineHeight = 20;
const diagramPadding = 16;

// Reserve two monospace cells for wide glyphs.
const textCells = (text: string) => text.replace(/[^\x20-\x7e]/gu, "  ").length;

function labelLines(label: string) {
  const lines: string[] = [];
  let line = "";
  const maxCells = 24;
  for (const word of label
    .replace(/^"(.*)"$/, "$1")
    .trim()
    .split(/\s+/)) {
    if (line && textCells(line) + 1 + textCells(word) > maxCells) {
      lines.push(line);
      line = "";
    }
    if (line) line += " ";
    for (const letter of word) {
      if (textCells(line) + textCells(letter) > maxCells) {
        lines.push(line);
        line = "";
      }
      line += letter;
    }
  }
  return [...lines, line];
}

function DiagramLabel({ lines, x, y, center = false }: { lines: string[]; x: number; y: number; center?: boolean }) {
  return (
    <text x={x} y={y} textAnchor={center ? "middle" : "start"}>
      {snapshotItems(lines).map(({ item: line, key }, index) => (
        <tspan key={key} x={x} dy={index ? labelLineHeight : 0}>
          {line}
        </tspan>
      ))}
    </text>
  );
}

function measureFlowLabel(label: string) {
  const lines = labelLines(label);
  return {
    width: Math.max(56, ...lines.map((line) => textCells(line) * 9 + 24)),
    height: lines.length * labelLineHeight + 16,
  };
}

const elkDirections = { TD: "DOWN", TB: "DOWN", BT: "UP", LR: "RIGHT", RL: "LEFT" } as const;
const layeredOptions = {
  "elk.algorithm": "layered",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
  "elk.layered.cycleBreaking.strategy": "GREEDY_MODEL_ORDER",
  "elk.layered.nodePlacement.bk.fixedAlignment": "RIGHTDOWN",
  "elk.spacing.nodeNode": "32",
  "elk.spacing.edgeNode": "16",
  "elk.layered.spacing.nodeNodeBetweenLayers": "48",
  "elk.layered.spacing.edgeNodeBetweenLayers": "16",
};

type Flowchart = NonNullable<ReturnType<typeof parseFlow>>;
type LayoutGroup = ElkNode & { edges: ElkExtendedEdge[]; ports: ElkPort[] };
type LayoutScope = { group: LayoutGroup; direction: (typeof elkDirections)[Direction]; ancestors: LayoutScope[] };

function layoutInput({ root, edges, groupIds }: Flowchart) {
  const scopes = new Map<string, LayoutScope>();

  function addGroup(group: FlowGroup, parent?: LayoutScope) {
    const direction = elkDirections[group.direction];
    const independent = parent && direction !== parent.direction;
    const heading = measureFlowLabel(group.label);
    const node: LayoutGroup = {
      id: group.id || "flowchart:root",
      edges: [],
      ports: [],
      layoutOptions: {
        ...(parent
          ? {
              "elk.padding": `[top=${heading.height + 6},left=${diagramPadding},bottom=${diagramPadding},right=${diagramPadding}]`,
              "elk.nodeSize.constraints": "[MINIMUM_SIZE]",
              "elk.nodeSize.minimum": `(${heading.width + diagramPadding}, 0)`,
            }
          : {}),
        ...(!parent || independent ? layeredOptions : {}),
        "elk.hierarchyHandling": independent ? "SEPARATE_CHILDREN" : "INCLUDE_CHILDREN",
        "elk.direction": direction,
        "elk.portConstraints": "FIXED_SIDE",
      },
      labels: parent ? [{ text: group.label }] : [],
    };
    const scope =
      !parent || independent
        ? { group: node, direction, ancestors: parent ? [...parent.ancestors, parent] : [] }
        : parent;
    if (parent) scopes.set(node.id, parent);
    node.children = group.children.flatMap<ElkNode>((child) => {
      if (child.kind === "group") return [addGroup(child, scope)];
      if (groupIds.has(child.id)) return [];
      scopes.set(child.id, scope);
      const { width, height } = measureFlowLabel(child.label);
      return [{ id: child.id, width, height, labels: [{ text: child.label }] }];
    });
    return node;
  }

  const graph = addGroup(root);
  const connections = edges.flatMap(({ from, to, link, label }, index) => {
    const sourceScope = scopes.get(from);
    const targetScope = scopes.get(to);
    if (!sourceScope || !targetScope) return [];
    const sourceTrail = [...sourceScope.ancestors, sourceScope];
    const targetTrail = [...targetScope.ancestors, targetScope];
    const branch = sourceTrail.findIndex((scope, index) => scope !== targetTrail[index]);
    const depth = branch === -1 ? sourceTrail.length : branch;
    const shared = sourceTrail[depth - 1];
    if (!shared) return [];
    const id = `edge:${index}`;

    // A separately laid out group connects to the enclosing graph through its own ports.
    function bridge(endpoint: string, trail: LayoutScope[], incoming: boolean) {
      const parts: string[] = [];
      for (const { group } of trail.slice(depth).reverse()) {
        const port = `${id}:${group.id}:${incoming ? "in" : "out"}`;
        group.ports.push({
          id: port,
          width: 0,
          height: 0,
          layoutOptions: { "elk.port.side": incoming ? "WEST" : "EAST" },
        });
        const part = `${port}:edge`;
        group.edges.push({
          id: part,
          sources: [incoming ? port : endpoint],
          targets: [incoming ? endpoint : port],
        });
        parts.push(part);
        endpoint = port;
      }
      return { endpoint, parts };
    }

    const source = bridge(from, sourceTrail, false);
    const target = bridge(to, targetTrail, true);
    const { width, height } = measureFlowLabel(label);
    shared.group.edges.push({
      id,
      sources: [source.endpoint],
      targets: [target.endpoint],
      ...(label
        ? { labels: [{ text: label, width, height }] }
        : { layoutOptions: { "elk.layered.priority.straightness": "1" } }),
    });
    return [{ id, link, parts: [...source.parts, id, ...target.parts.reverse()] }];
  });
  return { graph, connections };
}

function box({ x = 0, y = 0, width = 0, height = 0 }: ElkShape, origin: ElkPoint) {
  return { x: x + origin.x, y: y + origin.y, width, height };
}

let elk: ELK | undefined;

async function layoutFlowchart(flowchart: Flowchart) {
  const { default: Elk } = await import("elkjs/lib/elk.bundled.js");
  elk ??= new Elk({ algorithms: ["layered"] });
  const { graph, connections } = layoutInput(flowchart);
  const layout = await elk.layout(graph);
  type PositionedNode = ReturnType<typeof box> & { id: string; text: string };
  const nodes: PositionedNode[] = [];
  const groups: PositionedNode[] = [];
  const edges = new Map<string, ElkExtendedEdge>();
  const origins = new Map<string, ElkPoint>();

  function collect(node: ElkNode, origin: ElkPoint) {
    origins.set(node.id, origin);
    for (const edge of node.edges ?? []) edges.set(edge.id, edge);
    for (const child of node.children ?? []) {
      const absolute = { id: child.id, text: child.labels?.[0]?.text ?? "", ...box(child, origin) };
      (child.children ? groups : nodes).push(absolute);
      collect(child, absolute);
    }
  }
  const origin = { x: 0, y: 0 };
  collect(layout, origin);
  function edgeOrigin(edge: ElkExtendedEdge) {
    // ELK writes the containing node ID for edges routed within a subgraph.
    return "container" in edge && typeof edge.container === "string" ? (origins.get(edge.container) ?? origin) : origin;
  }
  return {
    nodes,
    groups,
    width: (layout.width ?? 0) + 2 * diagramPadding,
    height: (layout.height ?? 0) + 2 * diagramPadding,
    connections: connections.map(({ id, link, parts }) => {
      const points: ElkPoint[] = [];
      for (const part of parts) {
        const edge = edges.get(part);
        if (!edge) continue;
        const offset = edgeOrigin(edge);
        for (const { startPoint, bendPoints, endPoint } of edge.sections ?? []) {
          for (const { x, y } of [startPoint, ...(bendPoints ?? []), endPoint]) {
            const point = { x: x + offset.x, y: y + offset.y };
            const previous = points.at(-1);
            if (previous?.x !== point.x || previous?.y !== point.y) points.push(point);
          }
        }
      }
      const edge = edges.get(id);
      const label = edge?.labels?.[0];
      return { id, link, points, label: edge && label && { ...label, ...box(label, edgeOrigin(edge)) } };
    }),
  };
}

function FlowchartSvg({ flowchart, title }: { flowchart: Flowchart; title: string }) {
  const arrow = useId();
  const [layout, setLayout] = useState<Awaited<ReturnType<typeof layoutFlowchart>>>();
  useEffect(() => {
    let current = true;
    void layoutFlowchart(flowchart).then(
      (result) => {
        if (current) setLayout(result);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [flowchart]);
  if (!layout) return null;
  const { nodes, groups, connections, width, height } = layout;
  return (
    <svg
      className="doc-chat__diagram"
      role="img"
      aria-label={title}
      width={width}
      height={height}
      viewBox={`${-diagramPadding} ${-diagramPadding} ${width} ${height}`}
    >
      <defs>
        <marker
          id={arrow}
          markerWidth="8"
          markerHeight="8"
          refX="8"
          refY="4"
          orient="auto"
          markerUnits="userSpaceOnUse"
        >
          <path className="doc-chat__diagram-arrow" d="M0 0 L8 4 L0 8 Z" />
        </marker>
      </defs>
      {groups.map((group) => {
        const { x, y, width, height } = group;
        return (
          <g key={group.id}>
            <rect className="doc-chat__diagram-group" x={x} y={y} width={width} height={height} rx="8" />
            <DiagramLabel x={x + diagramPadding} y={y + labelLineHeight} lines={labelLines(group.text)} />
          </g>
        );
      })}
      {connections.map(({ id, points, link }) => (
        <g key={id} className="doc-chat__diagram-edge">
          <path
            d={points.map(({ x, y }, index) => `${index ? "L" : "M"}${x} ${y}`).join(" ")}
            markerEnd={link === "---" ? undefined : `url(#${arrow})`}
            strokeDasharray={link === "-.->" ? "4 3" : undefined}
            strokeWidth={link === "==>" ? 3 : 1.5}
          />
        </g>
      ))}
      {nodes.map((node) => {
        const { x, y, width, height } = node;
        return (
          <g key={node.id}>
            <rect className="doc-chat__diagram-node" x={x} y={y} width={width} height={height} rx="8" />
            <DiagramLabel x={x + width / 2} y={y + labelLineHeight + 2} lines={labelLines(node.text)} center />
          </g>
        );
      })}
      {connections.map(({ id, label }) => {
        if (!label) return null;
        const { x, y, width, height } = label;
        return (
          <g key={id} className="doc-chat__diagram-edge-label">
            <rect x={x} y={y} width={width} height={height} rx="8" />
            <DiagramLabel x={x + width / 2} y={y + labelLineHeight + 2} lines={labelLines(label.text ?? "")} center />
          </g>
        );
      })}
    </svg>
  );
}

function TimelineSvg({ heading, rows, title }: { heading: string; rows: TimelineRow[]; title: string }) {
  const spine = 16;
  const left = 34;
  const contentWidth = 272;
  const headingLines = heading ? labelLines(heading) : [];
  let nextY = labelLineHeight + headingLines.length * labelLineHeight;
  const entries = snapshotItems(rows).map(({ item: row, key }) => {
    const y = nextY;
    const lines = labelLines(row.label);
    nextY += lines.length * labelLineHeight;
    const events =
      row.kind === "period"
        ? snapshotItems(row.events).map(({ item, key }) => {
            const y = nextY;
            const lines = labelLines(item);
            nextY += lines.length * labelLineHeight;
            return <DiagramLabel key={key} lines={lines} x={left + diagramPadding} y={y} />;
          })
        : [];
    nextY += 14;
    return (
      <g key={key} className={row.kind === "section" ? "doc-chat__diagram-heading" : undefined}>
        {row.kind === "period" && <circle className="doc-chat__diagram-arrow" cx={spine} cy={y - 5} r="4" />}
        <DiagramLabel lines={lines} x={left} y={y} />
        {events}
      </g>
    );
  });
  return (
    <svg className="doc-chat__diagram" role="img" aria-label={title} width={left + contentWidth} height={nextY}>
      {heading && (
        <g className="doc-chat__diagram-heading">
          <DiagramLabel lines={headingLines} x={left} y={labelLineHeight} />
        </g>
      )}
      <path
        className="doc-chat__diagram-spine"
        d={`M${spine} ${labelLineHeight * (1 + headingLines.length) - 5} V${nextY - labelLineHeight}`}
      />
      {entries}
    </svg>
  );
}

function DiagramBody({ mermaid, sources, title }: Diagram) {
  const diagram = useMemo(() => parseDiagram(mermaid), [mermaid]);
  return (
    <>
      {diagram && (
        <section className="doc-chat__table-scroll" aria-label={`${title} diagram`}>
          {diagram.kind === "flowchart" ? (
            <FlowchartSvg key={mermaid} flowchart={diagram} title={title} />
          ) : (
            <TimelineSvg heading={diagram.title} rows={diagram.rows} title={title} />
          )}
        </section>
      )}
      <pre className="doc-chat__diagram-text">{mermaid}</pre>
      <SourceLinks sources={sources} />
    </>
  );
}

function VisualBody({ block }: { block: DocVisual }) {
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
      return <DiagramBody {...block} />;
  }
}

export function DocVisuals({ blocks }: { blocks: readonly DocVisual[] }) {
  const id = useId();
  return snapshotItems(blocks).map(({ item: block, key }) => (
    <section key={key} aria-labelledby={`${id}-${key}`} className="doc-chat__visual">
      <h3 id={`${id}-${key}`}>{block.title}</h3>
      <VisualBody block={block} />
    </section>
  ));
}
