import assert from "node:assert/strict";
import test from "node:test";
import { expect, type Page } from "@playwright/test";
import { build } from "esbuild";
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
const browserScript = async () => {
  const result = await build({
    stdin: {
      contents: `
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import * as visuals from "./src/ui/doc-visuals.tsx";
        const root = createRoot(document.getElementById("visuals"));
        window.showAnswer = (response) => flushSync(() => root.render(
          <visuals.DocVisuals blocks={visuals.docVisuals.parse(response.visuals)} />
        ));
      `,
      loader: "tsx",
      resolveDir: process.cwd(),
    },
    jsx: "automatic",
    bundle: true,
    write: false,
    format: "iife",
  });
  const script = result.outputFiles[0]?.text;
  assert.ok(script);
  return script;
};

for (const width of [390, 1440]) {
  test(`Doc shows sourced answer blocks in order with text equivalents at ${width}px`, async (t) => {
    const script = await browserScript();
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
    t.after(async () => {
      try {
        await page.close();
      } finally {
        await browser.close();
      }
    });
    await componentDocument(page, "http://localhost", {
      dispose: (page) => showAnswer(page),
      html: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><p>Both suites have measurements.</p><div id="visuals"></div>',
    });
    await page.addScriptTag({ content: script });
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
      assert.equal(await area.locator("rect").count(), 2);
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
