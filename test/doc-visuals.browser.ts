import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium, componentDocument } from "./browser-harness.mjs";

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
        let configuration;
        const renderDiagram = visuals.mermaidDiagramRenderer({
          initialize(value) { configuration = value; },
          async render(id, source) {
            if (configuration.securityLevel !== "strict" || configuration.startOnLoad !== false) {
              throw Error("Strict Mermaid required");
            }
            if (source.includes("Fixture unavailable")) throw Error("Fixture renderer unavailable");
            return { svg: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20"/></svg>' };
          },
        });
        window.showAnswer = (response) => flushSync(() => root.render(
          <visuals.DocVisuals blocks={visuals.parseDocVisuals(response)} renderDiagram={renderDiagram} />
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
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await componentDocument(page, "http://localhost", {
      owner: "Doc answer visuals",
      html: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><p>Both suites have measurements.</p><div id="visuals"></div>',
    });
    await page.addScriptTag({ content: script });
    const show = (visuals?: unknown[]) =>
      page.evaluate(
        (answer) => {
          if (!("showAnswer" in window) || typeof window.showAnswer !== "function")
            throw new Error("Missing answer fixture");
          window.showAnswer(answer);
        },
        { visuals },
      );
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

    await show([table, bar]);
    await host.getByRole("region", { name: bar.title }).evaluate((element) => {
      element.dataset.retained = "yes";
    });
    await show([bar, table]);
    assert.equal(await host.getByRole("region", { name: bar.title }).getAttribute("data-retained"), "yes");
    assert.equal(await host.locator("section > div[tabindex]").count(), 0);

    await show(diagrams);
    assert.deepEqual(
      await host.getByRole("heading").allTextContents(),
      diagrams.map((diagram) => diagram.title),
    );
    for (const diagram of diagrams) {
      const scope = host.getByRole("region", { name: diagram.title });
      await scope.getByRole("img", { name: diagram.title }).waitFor();
      assert.equal(await scope.locator("pre").textContent(), diagram.mermaid);
    }
    await show([{ ...diagrams[2], mermaid: "timeline\n2026 : Fixture unavailable : Compare terms" }]);
    const fallback = host.getByRole("region", { name: "Recorded sequence" });
    assert.equal(await fallback.getByRole("img").count(), 0);
    assert.match((await fallback.locator("pre").textContent()) ?? "", /Fixture unavailable : Compare terms/);
    assert.equal(await fallback.getByRole("link", { name: suiteA.label }).getAttribute("href"), suiteA.href);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  });
}
