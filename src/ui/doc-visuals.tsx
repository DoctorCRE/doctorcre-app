import { useId, useState } from "react";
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
            onFocus={() => selectPoint(index)}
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
  const nodes = new Map<string, FlowNode>();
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
          nodes.set(id, node);
          group.children.push(node);
        } else if (label !== undefined) {
          existing.label = label;
        }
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

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };
type LabelBox = Box & { lines: string[] };

function measureFlowLabel(label: string) {
  const lines = labelLines(label);
  return {
    lines,
    width: Math.max(56, ...lines.map((line) => textCells(line) * 9 + 24)),
    height: lines.length * labelLineHeight + 16,
  };
}

function orderFlowChildren(children: FlowGroup["children"], edges: FlowEdge[], groupIds: Set<string>) {
  type Layer = {
    child: FlowNode | FlowGroup;
    index: number;
    successors: Set<Layer>;
    state: "unvisited" | "visiting" | "done";
    rank: number;
  };
  const layers: Layer[] = [];
  const owner = new Map<string, Layer>();
  function indexMembers(item: FlowNode | FlowGroup, layer: Layer) {
    if (item.kind === "node" && groupIds.has(item.id)) return;
    owner.set(item.id, layer);
    if (item.kind === "group") for (const child of item.children) indexMembers(child, layer);
  }
  for (const child of children) {
    if (child.kind === "node" && groupIds.has(child.id)) continue;
    const layer: Layer = { child, index: layers.length, successors: new Set(), state: "unvisited", rank: 0 };
    layers.push(layer);
    indexMembers(child, layer);
  }
  for (const { from, to } of edges) {
    const source = owner.get(from);
    const target = owner.get(to);
    if (source && target && source !== target) source.successors.add(target);
  }

  const postorder: Layer[] = [];
  function visit(layer: Layer) {
    if (layer.state === "done") return;
    layer.state = "visiting";
    for (const target of [...layer.successors].sort((a, b) => a.index - b.index)) {
      // Back edges still draw, but they cannot constrain the order of layers.
      if (target.state === "visiting") layer.successors.delete(target);
      else visit(target);
    }
    layer.state = "done";
    postorder.push(layer);
  }
  for (const layer of layers) visit(layer);
  for (const layer of postorder.reverse()) {
    for (const target of layer.successors) target.rank = Math.max(target.rank, layer.rank + 1);
  }
  return layers.sort((a, b) => a.rank - b.rank || a.index - b.index).map(({ child }) => child);
}

function layoutFlow(root: FlowGroup, edges: FlowEdge[], groupIds: Set<string>, gap: Point) {
  const nodes = new Map<string, LabelBox>();
  const groups = new Map<string, LabelBox>();
  function place(item: FlowGroup | FlowNode, x: number, y: number): Box {
    const label = measureFlowLabel(item.label);
    if (item.kind === "node") {
      const box = { x, y, ...label };
      nodes.set(item.id, box);
      return box;
    }
    const horizontal = item.direction === "LR" || item.direction === "RL";
    const reversed = item.direction === "BT" || item.direction === "RL";
    const children = orderFlowChildren(item.children, edges, groupIds);
    if (reversed) children.reverse();
    const padding = item === root ? 0 : diagramPadding;
    const heading = item === root ? 0 : label.height;
    let nextX = x + padding;
    let nextY = y + heading;
    let right = Math.max(nextX, x + (item === root ? 0 : label.width));
    let bottom = nextY;
    for (const child of children) {
      const box = place(child, nextX, nextY);
      right = Math.max(right, box.x + box.width);
      bottom = Math.max(bottom, box.y + box.height);
      if (horizontal) nextX = right + gap.x;
      else nextY = bottom + gap.y;
    }
    const box = { x, y, width: right - x + padding, height: bottom - y + padding };
    if (item !== root) groups.set(item.id, { ...box, lines: label.lines });
    return box;
  }
  return { nodes, groups, bounds: place(root, 0, 0) };
}

function flowConnection(from: Box, to: Box, horizontal: boolean, track: number | undefined, offset = 0) {
  if (from === to) {
    const x = from.x + from.width / 2;
    const y = from.y;
    const right = from.x + from.width;
    const lane = (track ?? y - 14) + offset;
    return {
      points: [
        { x: right, y: y + 14 },
        { x: right + 12, y: y + 14 },
        { x: right + 12, y: lane },
        { x, y: lane },
        { x, y: lane < y ? y : y + from.height },
      ],
      anchor: { x: (right + x) / 2, y: lane },
    };
  }
  const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  const end = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
  if (track !== undefined) {
    const lane = track + offset;
    if (horizontal) {
      return {
        points: [
          { x: start.x, y: lane < start.y ? from.y : from.y + from.height },
          { x: start.x, y: lane },
          { x: end.x, y: lane },
          { x: end.x, y: lane < end.y ? to.y : to.y + to.height },
        ],
        anchor: { x: (start.x + end.x) / 2, y: lane },
      };
    }
    return {
      points: [
        { x: lane < start.x ? from.x : from.x + from.width, y: start.y },
        { x: lane, y: start.y },
        { x: lane, y: end.y },
        { x: lane < end.x ? to.x : to.x + to.width, y: end.y },
      ],
      anchor: { x: lane, y: (start.y + end.y) / 2 },
    };
  }
  if (horizontal) {
    const sign = Math.sign(end.x - start.x);
    start.x += (sign * from.width) / 2;
    end.x -= (sign * to.width) / 2;
  } else {
    const sign = Math.sign(end.y - start.y);
    start.y += (sign * from.height) / 2;
    end.y -= (sign * to.height) / 2;
  }
  const anchor = {
    x: (start.x + end.x) / 2 + (horizontal ? 0 : offset),
    y: (start.y + end.y) / 2 + (horizontal ? offset : 0),
  };
  return { points: offset ? [start, anchor, end] : [start, end], anchor };
}

type MeasuredEdge = FlowEdge & { measure: ReturnType<typeof measureFlowLabel> | undefined };

function placeEdgeLabel(
  measure: NonNullable<MeasuredEdge["measure"]>,
  anchor: Point,
  horizontal: boolean,
  occupied: Box[],
) {
  const clearance = 6;
  const axis = horizontal ? "y" : "x";
  const size = horizontal ? "height" : "width";
  const step = measure[size] + clearance;
  const preferred = { ...measure, x: anchor.x - measure.width / 2, y: anchor.y - measure.height / 2 };
  const origin = preferred[axis];
  const farEdge = occupied.reduce((edge, box) => Math.max(edge, box[axis] + box[size] + clearance), origin);
  const limit = Math.ceil((farEdge - origin) / step) * step;
  const shifted = (offset: number) => ({ ...preferred, [axis]: origin + offset });
  // eslint-disable-next-line no-restricted-syntax -- Stop at the first offset beyond all occupied boxes.
  for (let offset = 0; offset < limit; offset = offset > 0 ? -offset : step - offset) {
    const label = shifted(offset);
    const clear = occupied.every(
      (box) =>
        label.x + label.width + clearance <= box.x ||
        box.x + box.width + clearance <= label.x ||
        label.y + label.height + clearance <= box.y ||
        box.y + box.height + clearance <= label.y,
    );
    if (clear) return { label, offset };
  }
  return { label: shifted(limit), offset: limit };
}

function layoutEdges(edges: MeasuredEdge[], nodes: Map<string, LabelBox>, groups: Map<string, LabelBox>, gap: Point) {
  const boxes = [...nodes.values()];
  const occupied: Box[] = [...boxes];
  const lanes = new Map<string, number>();
  return edges.flatMap(({ from, to, link, measure }) => {
    const start = groups.get(from) ?? nodes.get(from);
    const end = groups.get(to) ?? nodes.get(to);
    if (!start || !end) return [];
    const horizontal = start === end || start.x + start.width <= end.x || end.x + end.width <= start.x;
    const separate = horizontal || start.y + start.height <= end.y || end.y + end.height <= start.y;
    const between = boxes.filter((box) =>
      horizontal
        ? box.x > Math.min(start.x, end.x) && box.x < Math.max(start.x, end.x)
        : box.y > Math.min(start.y, end.y) && box.y < Math.max(start.y, end.y),
    );
    const pair = [from, to].sort().join("/");
    const lane = lanes.get(pair) ?? 0;
    lanes.set(pair, lane + 1);
    const inset = 12 + lane * (horizontal ? gap.y : gap.x);
    let track: number | undefined;
    if (start === end || !separate || between.length || lane) {
      const span = [start, end, ...between];
      track = horizontal
        ? Math.min(...span.map((box) => box.y)) - inset - (measure?.height ?? 0) / 2
        : Math.max(...span.map((box) => box.x + box.width)) + inset + (measure?.width ?? 0) / 2;
    }
    const route = flowConnection(start, end, horizontal, track);
    const placement = measure && placeEdgeLabel(measure, route.anchor, horizontal, occupied);
    if (placement) occupied.push(placement.label);
    const { points } = placement?.offset ? flowConnection(start, end, horizontal, track, placement.offset) : route;
    return [{ link, points, label: placement?.label }];
  });
}

function FlowchartSvg({ root, edges, groupIds, title }: NonNullable<ReturnType<typeof parseFlow>> & { title: string }) {
  const arrow = useId();
  const measuredEdges = edges.map((edge) => ({
    ...edge,
    measure: edge.label ? measureFlowLabel(edge.label) : undefined,
  }));
  const gap = {
    x: Math.max(48, ...measuredEdges.map(({ measure }) => (measure?.width ?? 0) + 12)),
    y: Math.max(44, ...measuredEdges.map(({ measure }) => (measure?.height ?? 0) + 12)),
  };
  const { nodes, groups, bounds } = layoutFlow(root, edges, groupIds, gap);
  const connections = snapshotItems(layoutEdges(measuredEdges, nodes, groups, gap));
  const extent = connections.flatMap(({ item: { points, label } }) =>
    label ? [...points, label, { x: label.x + label.width, y: label.y + label.height }] : points,
  );
  const left = Math.min(0, ...extent.map(({ x }) => x)) - diagramPadding;
  const top = Math.min(0, ...extent.map(({ y }) => y)) - diagramPadding;
  const right = Math.max(bounds.width, ...extent.map(({ x }) => x)) + diagramPadding;
  const width = right - left;
  const bottom = Math.max(bounds.height, ...extent.map(({ y }) => y)) + diagramPadding;
  const height = bottom - top;
  return (
    <svg
      className="doc-chat__diagram"
      role="img"
      aria-label={title}
      width={width}
      height={height}
      viewBox={`${left} ${top} ${width} ${height}`}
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
      {[...groups].reverse().map(([id, { x, y, width, height, lines }]) => (
        <g key={id}>
          <rect className="doc-chat__diagram-group" x={x} y={y} width={width} height={height} rx="8" />
          <DiagramLabel x={x + diagramPadding} y={y + labelLineHeight} lines={lines} />
        </g>
      ))}
      {connections.map(({ item: { points, link }, key }) => (
        <g key={key} className="doc-chat__diagram-edge">
          <path
            d={points.map(({ x, y }, index) => `${index ? "L" : "M"}${x} ${y}`).join(" ")}
            markerEnd={link === "---" ? undefined : `url(#${arrow})`}
            strokeDasharray={link === "-.->" ? "4 3" : undefined}
            strokeWidth={link === "==>" ? 3 : 1.5}
          />
        </g>
      ))}
      {[...nodes].map(([id, { x, y, width, height, lines }]) => (
        <g key={id}>
          <rect className="doc-chat__diagram-node" x={x} y={y} width={width} height={height} rx="8" />
          <DiagramLabel x={x + width / 2} y={y + labelLineHeight + 2} lines={lines} center />
        </g>
      ))}
      {connections.map(
        ({ item: { label }, key }) =>
          label && (
            <g key={key} className="doc-chat__diagram-edge-label">
              <rect x={label.x} y={label.y} width={label.width} height={label.height} rx="8" />
              <DiagramLabel
                x={label.x + label.width / 2}
                y={label.y + labelLineHeight + 2}
                lines={label.lines}
                center
              />
            </g>
          ),
      )}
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
  const diagram = parseDiagram(mermaid);
  return (
    <>
      {diagram && (
        <section className="doc-chat__table-scroll" aria-label={`${title} diagram`}>
          {diagram.kind === "flowchart" ? (
            <FlowchartSvg {...diagram} title={title} />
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
