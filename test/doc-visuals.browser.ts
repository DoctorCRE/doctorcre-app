import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import test, { type TestContext } from "node:test";
import { expect, type Locator, type Page } from "@playwright/test";
import { build } from "esbuild";
import worker from "../src/worker.js";
import { chromium, componentDocument } from "./browser-harness.mjs";

function showAnswer(page: Page, visuals?: unknown[]) {
  return page.evaluate(
    (answer) => {
      const show: unknown = Reflect.get(window, "showAnswer");
      if (typeof show !== "function") throw new Error("Missing Doc visuals fixture");
      show(answer);
    },
    { visuals },
  );
}

const suiteA = { label: "Example suite A", href: "/deals?deal=fixture-alpha" };
const suiteB = { label: "Example suite B", href: "/deals?deal=fixture-beta" };
const table = {
  kind: "table",
  title: "Recorded suite areas",
  columns: ["Suite", "Area"],
  rows: [
    [{ text: "Suite A", source: suiteA }, { text: "2,400 sq ft" }],
    [{ text: "Suite B", source: suiteB }, { text: "1,800 sq ft" }],
  ],
};
const bar = {
  kind: "chart",
  title: "Area by suite",
  chart: "bar",
  unit: "sqft",
  points: [
    { label: "Suite A", value: 2400, sources: [suiteA] },
    { label: "Suite B", value: 1800, sources: [suiteB] },
  ],
};
const line = {
  kind: "chart",
  title: "Suites found by month",
  chart: "line",
  unit: null,
  points: [
    { label: "2026-10", value: 1, sources: [suiteA] },
    { label: "2026-11", value: 2, sources: [suiteA, suiteB] },
  ],
};
const diagrams = [
  {
    kind: "diagram",
    title: "Approval steps",
    mermaid: "flowchart TD\nA[Compare terms] --> B[Review lease]",
    sources: [suiteA],
  },
  {
    kind: "diagram",
    title: "Suite choice",
    mermaid: "flowchart LR\nA[Compare suites] --> B[Choose suite]",
    sources: [suiteB],
  },
  {
    kind: "diagram",
    title: "Recorded sequence",
    mermaid: "timeline\n2026 : Compare terms : Review lease",
    sources: [suiteA],
  },
];
const browserModules = async () => {
  const result = await build({
    stdin: {
      contents: `
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { z } from "zod";
        z.config({ jitless: true });
        const visuals = await import("./src/ui/doc-visuals.tsx");
        const root = createRoot(document.getElementById("visuals"));
        window.showAnswer = (response) => flushSync(() => root.render(
          <visuals.DocVisuals blocks={visuals.docVisuals.parse(response.visuals)} />
        ));
      `,
      loader: "tsx",
      sourcefile: "visuals-fixture.tsx",
      resolveDir: process.cwd(),
    },
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    bundle: true,
    write: false,
    format: "esm",
    outdir: "out",
    splitting: true,
  });
  return result.outputFiles;
};

async function visualsPage(t: TestContext, width: number, theme = "light", hasTouch = false) {
  const origin = "http://localhost";
  const env = {
    APP_ENV: "staging",
    GIT_SHA: "0".repeat(40),
    PARTNER_SIGN_IN: "engine",
    PARTNER_APP: { fetch: async () => Response.json({ actor: { slug: "joe" }, csrf_token: "fixture" }) },
    ASSETS: { fetch: async () => new Response(null) },
  };
  const secured = await worker.fetch(new Request(`${origin}/doc-chats`, { method: "HEAD" }), env);
  const policy = secured.headers.get("content-security-policy") ?? "";
  assert.match(policy, /script-src 'self'/);
  const modules = await browserModules();
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, hasTouch });
  const violations: string[] = [];
  await page.exposeFunction("recordCspViolation", (directive: string) => violations.push(directive));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      Reflect.get(
        window,
        "recordCspViolation",
      )([event.effectiveDirective, event.blockedURI, event.sourceFile, event.lineNumber].join(" "));
    });
  });
  t.after(async () => {
    try {
      assert.deepEqual(violations, [], "Doc visuals must render without Worker CSP violations");
    } finally {
      try {
        await page.close();
      } finally {
        await browser.close();
      }
    }
  });
  const stylesheets = ["css/tokens.css", "css/doc-chats.css"];
  for (const stylesheet of stylesheets) {
    const body = await readFile(stylesheet, "utf8");
    await page.route(`${origin}/${stylesheet}`, (route) => route.fulfill({ contentType: "text/css", body }));
  }
  for (const module of modules) {
    await page.route(`${origin}/${basename(module.path)}`, (route) =>
      route.fulfill({ contentType: "text/javascript", body: module.text }),
    );
  }
  await componentDocument(page, origin, {
    headers: { "content-security-policy": policy },
    dispose: (page) => showAnswer(page),
    html: `<!doctype html><html data-theme="${theme}"><meta name="viewport" content="width=device-width,initial-scale=1">
      ${stylesheets.map((stylesheet) => `<link rel="stylesheet" href="/${stylesheet}">`).join("")}
      <p>Both suites have measurements.</p><div id="visuals"></div><script type="module" src="/stdin.js"></script>`,
  });
  await page.waitForFunction(() => typeof Reflect.get(window, "showAnswer") === "function");
  return page;
}

for (const width of [390, 1440]) {
  test(`Doc shows sourced answer blocks in order with text equivalents at ${width}px`, async (t) => {
    const page = await visualsPage(t, width);
    const show = (visuals?: unknown[]) => showAnswer(page, visuals);
    const host = page.locator("#visuals");
    await show();
    assert.equal(await host.getByRole("heading").count(), 0, "an old answer has no typed blocks");

    const response = [table, bar, line];
    for (const blocks of [response, JSON.parse(JSON.stringify(response))]) {
      await show(blocks);
      assert.deepEqual(await host.getByRole("heading").allTextContents(), [
        "Recorded suite areas",
        "Area by suite",
        "Suites found by month",
      ]);
      assert.deepEqual(await host.getByRole("columnheader").allTextContents(), ["Suite", "Area"]);
      const suite = host.getByRole("table").getByRole("link", { name: "Suite A" });
      assert.equal(await suite.getAttribute("href"), suiteA.href);
      assert.equal(await host.getByRole("cell", { name: "2,400 sq ft" }).getByRole("link").count(), 0);
      const area = host.getByRole("region", { name: bar.title });
      assert.match((await area.textContent()) ?? "", /Suite A.*2,400 sq ft.*Suite B.*1,800 sq ft/);
      assert.deepEqual(await area.getByRole("link").allTextContents(), [suiteA.label, suiteB.label]);
      const months = host.getByRole("region", { name: line.title });
      assert.match((await months.textContent()) ?? "", /2026-10.*1.*2026-11.*2/);
      assert.equal(await area.locator("rect:not([role])").count(), 2);
      assert.equal(await months.locator("polyline").count(), 1);
    }

    const area = host.getByRole("region", { name: bar.title });
    const mark = area.getByRole("button", { name: "Suite A", exact: true });
    const selection = area.getByRole("region", { name: "Selected point" });
    await host.getByRole("link", { name: "Suite B", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(mark).toBeFocused();
    await expect(selection).toContainText("Suite A 2,400 sq ft");
    await expect(selection.getByRole("link", { name: suiteA.label })).toHaveAttribute("href", suiteA.href);

    await show(diagrams);
    assert.deepEqual(
      await host.getByRole("heading").allTextContents(),
      diagrams.map((diagram) => diagram.title),
    );
    for (const diagram of diagrams) {
      const scope = host.getByRole("region", { name: diagram.title });
      await expect(scope.getByRole("img", { name: diagram.title })).toBeVisible();
      assert.equal(await scope.locator("pre").textContent(), diagram.mermaid);
    }
    const [approval, , timeline] = diagrams;
    assert.ok(approval && timeline);
    for (const direction of ["RL", "BT"]) {
      const diagram = { ...approval, mermaid: `flowchart ${direction}\nA[First step] --> B[Next step]` };
      await show([diagram]);
      const image = host.getByRole("img", { name: diagram.title });
      const first = await image.getByText("First step").boundingBox();
      const next = await image.getByText("Next step").boundingBox();
      assert.ok(first && next);
      const axis = direction === "RL" ? "x" : "y";
      assert.ok(first[axis] > next[axis]);
    }
    const blocked = { ...approval, mermaid: "flowchart TD\nA[<b>Example label</b>]" };
    await show([blocked]);
    const blockedRegion = host.getByRole("region", { name: "Approval steps" });
    assert.equal(await blockedRegion.locator("pre").textContent(), blocked.mermaid);
    await expect(blockedRegion.locator("b")).toHaveCount(0);
    await expect(blockedRegion.getByRole("img")).toHaveCount(0);
    await expect(blockedRegion.getByRole("link", { name: suiteA.label })).toHaveAttribute("href", suiteA.href);

    const invalid = [
      { ...approval, mermaid: "flowchart TD\nsubgraph Work\nA\nend\nend" },
      { ...approval, mermaid: "flowchart TD\nstate --> B" },
      { ...approval, mermaid: "flowchart TD\nx-->B" },
      { ...approval, mermaid: "flowchart TD\nA---oB" },
      { ...timeline, mermaid: "timeline\n2026 :Review lease" },
      { ...timeline, mermaid: "timeline\n2026 : Review lease\nsection Later\n  : Plan tour" },
    ];
    for (const diagram of invalid) {
      await show([diagram]);
      const fallback = host.getByRole("region", { name: diagram.title });
      await expect(fallback.getByRole("img")).toHaveCount(0);
      assert.equal(await fallback.locator("pre").textContent(), diagram.mermaid);
      await expect(fallback.getByRole("link", { name: suiteA.label })).toHaveAttribute("href", suiteA.href);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  });
}

test("Doc chart marks show exact sourced values under Worker CSP without inline styles", async (t) => {
  for (const width of [390, 1440]) {
    await t.test(`${width}px`, async (t) => {
      const hasTouch = width === 390;
      const page = await visualsPage(t, width, "light", hasTouch);
      const host = page.locator("#visuals");
      await showAnswer(page, [table, bar, line]);
      assert.equal(await host.locator("[style]").count(), 0, "tables and charts must have no inline styles");
      for (const [chart, firstLabel, firstValue, secondLabel, secondValue] of [
        [bar, "Suite A", "2,400 sq ft", "Suite B", "1,800 sq ft"],
        [line, "2026-10", "1", "2026-11", "2"],
      ] as const) {
        const region = host.getByRole("region", { name: chart.title });
        const first = region.getByRole("button", { name: firstLabel });
        const second = region.getByRole("button", { name: secondLabel });
        const selection = region.getByRole("region", { name: "Selected point" });
        await expect(selection).toHaveCount(0);
        if (hasTouch) {
          const target = await second.boundingBox();
          assert.ok(target && target.width >= 44 && target.height >= 44, "chart point has a 44px touch target");
          await second.tap();
        } else {
          await second.hover();
        }
        await expect(selection).toContainText(`${secondLabel} ${secondValue}`);
        await expect(selection.getByRole("link", { name: suiteB.label })).toHaveAttribute("href", suiteB.href);

        if (!hasTouch) {
          await first.click();
          await expect(selection).toContainText(`${firstLabel} ${firstValue}`);
          await expect(selection.getByRole("link", { name: suiteA.label })).toHaveAttribute("href", suiteA.href);
        }
        await second.focus();
        await page.keyboard.press("Shift+Tab");
        await expect(first).toBeFocused();
        await expect(first).toHaveCSS("outline-style", "solid");
        await expect(selection).toContainText(`${firstLabel} ${firstValue}`);
        await expect(selection.getByRole("link", { name: suiteA.label })).toHaveAttribute("href", suiteA.href);
      }

      await showAnswer(page, diagrams);
      for (const diagram of diagrams) await expect(host.getByRole("img", { name: diagram.title })).toBeVisible();
      assert.equal(await host.locator("[style]").count(), 0, "flowcharts and timelines must have no inline styles");
    });
  }
});

test("Doc shows the current text equivalent while the flowchart module loads", async (t) => {
  const page = await visualsPage(t, 1440);
  await showAnswer(page, [table, diagrams[2]]);
  await expect(page.getByRole("img", { name: "Recorded sequence" })).toBeVisible();
  const loadedElk = await page.evaluate(() =>
    performance.getEntriesByType("resource").some(({ name }) => name.includes("/elk.bundled-")),
  );
  assert.equal(loadedElk, false, "table and timeline answers never fetch ELK");

  const release = Promise.withResolvers<void>();
  const elkChunk = "**/elk.bundled-*.js";
  await page.route(elkChunk, async (route) => {
    await release.promise;
    await route.fallback();
  });
  const [first, second] = diagrams;
  assert.ok(first && second);
  try {
    await Promise.all([page.waitForRequest(elkChunk, { timeout: 5000 }), showAnswer(page, [first])]);
    await expect(page.locator("pre")).toHaveText(first.mermaid);
    await expect(page.getByRole("img")).toHaveCount(0);

    await showAnswer(page, [second]);
    await expect(page.locator("pre")).toHaveText(second.mermaid);
  } finally {
    release.resolve();
  }
  await expect(page.getByRole("img", { name: second.title })).toContainText("Choose suite");
  await expect(page.getByRole("img")).toHaveCount(1);
});

test("Doc keeps multiline flowchart edge labels visible between nodes", async (t) => {
  for (const width of [390, 1440]) {
    for (const theme of ["light", "dark"]) {
      await t.test(`${width}px in ${theme}`, async (t) => {
        const page = await visualsPage(t, width, theme);
        for (const orientation of ["TD", "LR"]) {
          const title = "Lease package flow";
          await showAnswer(page, [
            {
              kind: "diagram",
              title,
              mermaid: `flowchart ${orientation}\nA[Review lease package] -->|"Close when document review confirms all required lease terms and dates"| B[Send the lease package]`,
              sources: [suiteA],
            },
          ]);
          const image = page.getByRole("img", { name: title });
          const firstLine = image.locator("tspan").filter({ hasText: /^Close when/ });
          await expect(firstLine).toBeVisible();
          await firstLine.scrollIntoViewIfNeeded();
          const label = firstLine.locator("..");
          const lines = label.locator("tspan");
          assert.ok((await lines.count()) > 1, "the edge label wraps");
          const bounds = await label.boundingBox();
          const nodes = await image.locator(".doc-chat__diagram-node").all();
          assert.ok(bounds);
          assert.equal(nodes.length, 2);
          const hitTests = await lines.evaluateAll((lines) =>
            lines.map((line) => {
              const { x, y, width, height } = line.getBoundingClientRect();
              return document.elementFromPoint(x + width / 2, y + height / 2) === line;
            }),
          );
          for (const node of nodes) {
            const box = await node.boundingBox();
            assert.ok(box);
            assert.ok(
              bounds.x + bounds.width <= box.x ||
                box.x + box.width <= bounds.x ||
                bounds.y + bounds.height <= box.y ||
                box.y + box.height <= bounds.y,
              `edge label overlaps a node (hit tests: ${hitTests.join(", ")})`,
            );
          }
          const frame = await image.boundingBox();
          assert.ok(
            frame && bounds.y >= frame.y && bounds.y + bounds.height <= frame.y + frame.height,
            "the SVG shows the full height of the edge label",
          );
          assert.ok(hitTests.every(Boolean), "all edge label lines can be hit-tested");
        }
      });
    }
  }
});

test("Doc keeps every edge-label pill visible in a cyclic flowchart", async (t) => {
  for (const width of [390, 1440]) {
    for (const theme of ["light", "dark"]) {
      await t.test(`${width}px in ${theme}`, async (t) => {
        const page = await visualsPage(t, width, theme);
        for (const orientation of ["TD", "LR"]) {
          await t.test(orientation, async () => {
            const title = "Cyclic lease review";
            await showAnswer(page, [
              {
                kind: "diagram",
                title,
                mermaid: `flowchart ${orientation}
A[Step A] --> B[Step B] --> C[Step C] --> D[Step D] --> E[Step E]
A -->|Alpha review needs the example lease before sending| E
B -->|Bravo review needs the example lease before sending| D
E --> A`,
                sources: [suiteA],
              },
            ]);
            const image = page.getByRole("img", { name: title });
            const pills = image.locator(".doc-chat__diagram-edge-label > rect");
            const nodes = image.locator(".doc-chat__diagram-node");
            await expect(pills).toHaveCount(2);
            await expect(nodes).toHaveCount(5);
            const frame = await image.boundingBox();
            assert.ok(frame);
            const nodeBoxes = await nodes.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect()));
            const pillBoxes = await pills.evaluateAll((pills) => pills.map((pill) => pill.getBoundingClientRect()));
            for (const [index, pill] of pillBoxes.entries()) {
              for (const other of [...nodeBoxes, ...pillBoxes.slice(0, index)]) {
                assert.ok(
                  pill.right <= other.left ||
                    other.right <= pill.left ||
                    pill.bottom <= other.top ||
                    other.bottom <= pill.top,
                  "edge-label pills must clear every node and each other",
                );
              }
              assert.ok(
                pill.left > frame.x &&
                  pill.right < frame.x + frame.width &&
                  pill.top > frame.y &&
                  pill.bottom < frame.y + frame.height,
                "the SVG frame contains the full pill",
              );
            }
            const paths = image.locator(".doc-chat__diagram-edge > path");
            await expect(paths).toHaveCount(7);
            const pathBoxes = await paths.evaluateAll((paths) => paths.map((path) => path.getBoundingClientRect()));
            for (const path of pathBoxes) {
              assert.ok(
                path.left > frame.x &&
                  path.right < frame.x + frame.width &&
                  path.top > frame.y &&
                  path.bottom < frame.y + frame.height,
                "the SVG frame contains the full edge path",
              );
            }
            for (const pill of await pills.all()) {
              await pill.scrollIntoViewIfNeeded();
              assert.ok(
                await pill.evaluate((rect) => {
                  const { x, y, height } = rect.getBoundingClientRect();
                  return document.elementFromPoint(x + 8, y + height / 2) === rect;
                }),
                "each pill is hit-testable",
              );
              const lines = await pill.locator("..").locator("tspan").all();
              assert.ok(lines.length > 1, "the pill contains a multiline edge label");
              for (const line of lines) {
                assert.ok(
                  await line.evaluate((element) => {
                    const { x, y, width, height } = element.getBoundingClientRect();
                    return document.elementFromPoint(x + width / 2, y + height / 2) === element;
                  }),
                  "each label line is hit-testable",
                );
              }
            }
          });
        }
      });
    }
  }
});

async function assertFlowchartGeometry(
  image: Locator,
  {
    targets,
    sources,
    labelCount,
    directEdges = 0,
  }: {
    targets: string[];
    sources?: string[];
    labelCount: number;
    directEdges?: number;
  },
) {
  const geometry = await image.evaluate((element) => {
    if (!(element instanceof SVGSVGElement)) throw new Error("Expected a flowchart SVG");
    const bounds = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }) => ({
      x,
      y,
      width,
      height,
      left: x,
      top: y,
      right: x + width,
      bottom: y + height,
    });
    const boxes = (selector: string) =>
      Array.from(element.querySelectorAll<SVGGraphicsElement>(selector), (item) => bounds(item.getBBox()));
    return {
      frame: bounds(element.viewBox.baseVal),
      nodes: Array.from(element.querySelectorAll<SVGRectElement>(".doc-chat__diagram-node"), (node) => ({
        name: node.parentElement?.textContent,
        box: bounds(node.getBBox()),
      })),
      labels: boxes(".doc-chat__diagram-edge-label > rect"),
      headings: boxes(".doc-chat__diagram-group + text"),
      groups: boxes(".doc-chat__diagram-group"),
      paths: Array.from(element.querySelectorAll<SVGPathElement>(".doc-chat__diagram-edge > path"), (path) => ({
        box: bounds(path.getBBox()),
        arrow: path.hasAttribute("marker-end"),
        points: Array.from((path.getAttribute("d") ?? "").matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g), ([, x, y]) => ({
          x: Number(x),
          y: Number(y),
        })),
      })),
    };
  });
  const { frame, nodes, labels, headings, groups, paths } = geometry;
  const nodeBoxes = nodes.map(({ box }) => box);
  assert.equal(paths.length, targets.length);
  for (const [index, target] of targets.entries()) {
    const path = paths[index];
    const box = nodes.find(({ name }) => name === target)?.box;
    assert.ok(box && path?.arrow, `edge ${index + 1} has an arrow to ${target}`);
    if (index < directEdges) assert.equal(path.points.length, 2, "the direct edge is straight");
    const endpoint = path.points.at(-1);
    const approach = path.points.at(-2);
    assert.ok(endpoint && approach);
    const along = (a: number, b: number) => Math.abs(a - b) < 0.001;
    assert.ok(
      (along(endpoint.x, box.left) && approach.x <= box.left - 8) ||
        (along(endpoint.x, box.right) && approach.x >= box.right + 8) ||
        (along(endpoint.y, box.top) && approach.y <= box.top - 8) ||
        (along(endpoint.y, box.bottom) && approach.y >= box.bottom + 8),
      `edge ${index + 1} must approach ${target} from outside its node with room for the arrowhead`,
    );
    const obstacles = [
      ...headings,
      ...nodes.filter(({ name }) => sources && name !== sources[index] && name !== target).map(({ box }) => box),
    ];
    for (const [pointIndex, start] of path.points.slice(0, -1).entries()) {
      const end: typeof start | undefined = path.points[pointIndex + 1];
      assert.ok(end);
      assert.ok(along(start.x, end.x) || along(start.y, end.y), "each edge segment is orthogonal");
      for (const obstacle of obstacles) {
        assert.ok(
          Math.max(start.x, end.x) <= obstacle.left ||
            Math.min(start.x, end.x) >= obstacle.right ||
            Math.max(start.y, end.y) <= obstacle.top ||
            Math.min(start.y, end.y) >= obstacle.bottom,
          `edge ${index + 1} segment ${pointIndex + 1} must clear subgraph headings and unrelated nodes`,
        );
      }
    }
  }
  assert.equal(labels.length, labelCount);
  for (const [index, pill] of labels.entries()) {
    for (const other of [...nodeBoxes, ...headings, ...labels.slice(0, index)]) {
      assert.ok(
        pill.right <= other.left || other.right <= pill.left || pill.bottom <= other.top || other.bottom <= pill.top,
        `edge-label pill ${index + 1} must clear nodes, headings and other pills`,
      );
    }
  }
  for (const box of [...nodeBoxes, ...groups, ...headings, ...labels, ...paths.map(({ box }) => box)]) {
    assert.ok(
      box.left > frame.x &&
        box.right < frame.x + frame.width &&
        box.top > frame.y &&
        box.bottom < frame.y + frame.height,
      "the SVG frame contains all flowchart geometry",
    );
  }
}

test("Doc draws all arrows and edge labels clear of a six-step cycle", async (t) => {
  for (const width of [390, 1440]) {
    for (const theme of ["light", "dark"]) {
      await t.test(`${width}px in ${theme}`, async (t) => {
        const page = await visualsPage(t, width, theme);
        for (const orientation of ["TD", "LR"] as const) {
          await t.test(orientation, async () => {
            const title = "Package review cycle";
            await showAnswer(page, [
              {
                kind: "diagram",
                title,
                mermaid: `flowchart ${orientation}
A[Step A] --> B[Step B] --> C[Step C] --> D[Step D] --> E[Step E] --> F[Step F]
A -->|Alpha| F
B -->|Bravo| E
A -->|Alpha again| F
B -->|Crosses Alpha when the example package is ready| F
F --> A`,
                sources: [suiteA],
              },
            ]);
            await assertFlowchartGeometry(page.getByRole("img", { name: title }), {
              targets: [
                "Step B",
                "Step C",
                "Step D",
                "Step E",
                "Step F",
                "Step F",
                "Step E",
                "Step F",
                "Step F",
                "Step A",
              ],
              labelCount: 4,
              directEdges: 5,
              sources: [
                "Step A",
                "Step B",
                "Step C",
                "Step D",
                "Step E",
                "Step A",
                "Step B",
                "Step A",
                "Step B",
                "Step F",
              ],
            });
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          });
        }
      });
    }
  }
});

test("Doc routes compound flowcharts clear of headings and unrelated steps", async (t) => {
  for (const width of [390, 1440]) {
    for (const theme of ["light", "dark"]) {
      await t.test(`${width}px in ${theme}`, async (t) => {
        const page = await visualsPage(t, width, theme);
        await t.test("a labelled self-loop", async () => {
          const title = "Review retry";
          await showAnswer(page, [
            {
              kind: "diagram",
              title,
              mermaid: "flowchart LR\nsubgraph Work[Review plan]\nA[Step A] -->|Retry| A\nend",
              sources: [suiteA],
            },
          ]);
          const image = page.getByRole("img", { name: title });
          await expect(image.getByText("Review plan")).toBeVisible();
          await assertFlowchartGeometry(image, { sources: ["Step A"], targets: ["Step A"], labelCount: 1 });
        });
        await t.test("a top-down subgraph in a left-to-right chart", async () => {
          const title = "Review plan handoff";
          await showAnswer(page, [
            {
              kind: "diagram",
              title,
              mermaid: `flowchart LR
subgraph Work[Review plan]
direction TD
A[Step A] --> B[Step B]
end
C[Step C] --> B
C -->|Retry| B`,
              sources: [suiteA],
            },
          ]);
          const image = page.getByRole("img", { name: title });
          await expect(image.getByText("Review plan")).toBeVisible();
          const first = await image.getByText("Step A").boundingBox();
          const next = await image.getByText("Step B").boundingBox();
          assert.ok(first && next && first.y + first.height < next.y, "steps follow the subgraph's top-down direction");
          await assertFlowchartGeometry(image, {
            sources: ["Step A", "Step C", "Step C"],
            targets: ["Step B", "Step B", "Step B"],
            labelCount: 1,
          });
        });
      });
    }
  }
});

test("Doc keeps a step inside its subgraph regardless of incoming link order", async (t) => {
  const title = "Review plan entry";
  const incoming = "C[Step C] --> B";
  const subgraph = "subgraph Work[Review plan]\ndirection LR\nA[Step A] --> B[Step B]\nend";
  for (const width of [390, 1440]) {
    for (const theme of ["light", "dark"]) {
      await t.test(`${width}px in ${theme}`, async (t) => {
        const page = await visualsPage(t, width, theme);
        for (const [order, statements] of [
          ["after", [subgraph, incoming]],
          ["before", [incoming, subgraph]],
        ] as const) {
          await t.test(`incoming link ${order} the subgraph`, async () => {
            await showAnswer(page, [
              { kind: "diagram", title, mermaid: ["flowchart TD", ...statements].join("\n"), sources: [suiteA] },
            ]);
            const image = page.getByRole("img", { name: title });
            await expect(image.getByText("Review plan", { exact: true })).toBeVisible();
            const group = await image.locator(".doc-chat__diagram-group").boundingBox();
            const step = await image
              .locator("g")
              .filter({ hasText: /^Step B$/ })
              .locator(".doc-chat__diagram-node")
              .boundingBox();
            assert.ok(
              group &&
                step &&
                step.x >= group.x &&
                step.x + step.width <= group.x + group.width &&
                step.y >= group.y &&
                step.y + step.height <= group.y + group.height,
              "Step B is inside Review plan",
            );
          });
        }
      });
    }
  }
});

test("Doc routes incoming top-down edges around subgraph headings", async (t) => {
  const page = await visualsPage(t, 1440);
  const title = "Review plan entry";
  await showAnswer(page, [
    {
      kind: "diagram",
      title,
      mermaid: "flowchart TD\nsubgraph Work[Review plan]\nA[Step A]\nend\nC[Step C] --> A",
      sources: [suiteA],
    },
  ]);
  const image = page.getByRole("img", { name: title });
  await expect(image.getByText("Review plan")).toBeVisible();
  await assertFlowchartGeometry(image, { sources: ["Step C"], targets: ["Step A"], labelCount: 0 });
});

test("Doc keeps a direct edge straight when its label moves outside a heading", async (t) => {
  const page = await visualsPage(t, 1440);
  const title = "Package handoff";
  await showAnswer(page, [
    {
      kind: "diagram",
      title,
      mermaid: `flowchart LR
subgraph Work[Package review for the sample renewal]
A[Step A]
end
A -->|Continue| B[Step B]`,
      sources: [suiteA],
    },
  ]);
  await assertFlowchartGeometry(page.getByRole("img", { name: title }), {
    targets: ["Step B"],
    labelCount: 1,
    directEdges: 1,
  });
});

test("Doc follows directed edges regardless of flowchart declaration order", async (t) => {
  const page = await visualsPage(t, 1440);
  for (const orientation of ["LR", "TD", "RL", "BT"]) {
    await t.test(orientation, async () => {
      const title = "Lease workflow";
      await showAnswer(page, [
        {
          kind: "diagram",
          title,
          mermaid: `flowchart ${orientation}\nC[Send lease]\nB[Sign lease]\nA[Review terms]\nA-->B==>C`,
          sources: [suiteA],
        },
      ]);
      const image = page.getByRole("img", { name: title });
      const review = await image.getByText("Review terms").boundingBox();
      const sign = await image.getByText("Sign lease").boundingBox();
      const send = await image.getByText("Send lease").boundingBox();
      assert.ok(review && sign && send);
      const axis = orientation === "LR" || orientation === "RL" ? "x" : "y";
      const signOfFlow = orientation === "RL" || orientation === "BT" ? -1 : 1;
      assert.ok(signOfFlow * (sign[axis] - review[axis]) > 0, "Review terms should be upstream of Sign lease");
      assert.ok(signOfFlow * (send[axis] - sign[axis]) > 0, "Sign lease should be upstream of Send lease");
    });
  }
});

test("Doc follows a cycle in declaration order and keeps its outgoing steps downstream", async (t) => {
  const page = await visualsPage(t, 1440);
  const title = "Review cycle";
  await showAnswer(page, [
    {
      kind: "diagram",
      title,
      mermaid: 'flowchart LR\nC[Send lease]\nA["Review --- terms"]\nB[Sign lease]\nB -.-> A\nB --- C\nA --> B',
      sources: [suiteA],
    },
  ]);
  const image = page.getByRole("img", { name: title });
  const review = await image.getByText("Review --- terms").boundingBox();
  const sign = await image.getByText("Sign lease").boundingBox();
  const send = await image.getByText("Send lease").boundingBox();
  assert.ok(review && sign && send);
  assert.ok(review.x < sign.x && sign.x < send.x);
});
