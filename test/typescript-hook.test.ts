import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { codeRuleIssues } from "../scripts/client-lint-rules.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";

for (const source of [
  "let x: any;",
  "const x = value!;",
  "enum Kind { A }",
  "namespace Kind {}",
  "class A { constructor(public x: string) {} }",
  "// @ts-ignore\nconst x = value;",
  "// @ts-expect-error\nconst x = value;",
  "const x = value as string;",
]) {
  test(`code rules reject ${source}`, () => assert.notEqual(codeRuleIssues(source).length, 0));
}

test("code rules accept narrowing, const literals and an explained cast", () => {
  assert.deepEqual(codeRuleIssues('const value: unknown = 1; if (typeof value === "number") value.toFixed();'), []);
  assert.deepEqual(codeRuleIssues('const value = {kind: "ready"} as const;'), []);
  assert.deepEqual(
    codeRuleIssues("// The schema checked this value before the call.\nconst value = input as string;"),
    [],
  );
});

test("shared hook injects rules once, reports Biome violations and rejects malformed syntax", (t) => {
  const root = temporaryDirectory("typescript-hook-", t);
  execFileSync("git", ["init", "-q", root]);
  mkdirSync(join(root, "node_modules"));
  symlinkSync(new URL("../node_modules/.bin", import.meta.url).pathname, join(root, "node_modules/.bin"), "dir");
  copyFileSync(new URL("../biome.json", import.meta.url), join(root, "biome.json"));
  writeFileSync(join(root, "good.ts"), "export const value = 1;\n");
  const script = new URL("../scripts/agent-typescript-hook.ts", import.meta.url).pathname;
  const run = (file: string) =>
    spawnSync(process.execPath, [script, "test-session", file], { cwd: root, encoding: "utf8" });
  const first = run("good.ts");
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Use unknown/);
  assert.doesNotMatch(run("good.ts").stdout, /Use unknown/);
  writeFileSync(join(root, "bad.ts"), "export const value:number=1;");
  assert.equal(run("bad.ts").status, 1);
  writeFileSync(join(root, "broken.ts"), "export const = ;");
  assert.equal(run("broken.ts").status, 1);
  writeFileSync(join(root, "floating.ts"), "async function work() {\n  return 1;\n}\nwork();\n");
  const floating = run("floating.ts");
  assert.equal(floating.status, 1);
  assert.match(floating.stderr + floating.stdout, /noFloatingPromises/);
  writeFileSync(join(root, "inferrable.ts"), "export let count: number = 1;\n");
  const inferrable = run("inferrable.ts");
  assert.equal(inferrable.status, 1);
  assert.match(inferrable.stderr + inferrable.stdout, /noInferrableTypes/);
  writeFileSync(join(root, "good file.ts"), "export const value = 1;\n");
  const event = spawnSync(process.execPath, [script], {
    cwd: root,
    encoding: "utf8",
    input: JSON.stringify({ session_id: "../../another-agent", tool_input: { file_path: "good file.ts" } }),
  });
  assert.equal(event.status, 0, event.stderr);
  assert.match(event.stdout, /Use unknown/);
  const empty = spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8", input: "{}" });
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(empty.stdout, "");
  const malformed = spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8", input: "{" });
  assert.equal(malformed.status, 1);
  const javascript = spawnSync(process.execPath, [script, "test-session", "legacy.js"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(javascript.status, 0);
  assert.equal(javascript.stdout, "");
});

test("hook works with a read-only Git directory", (t) => {
  const root = temporaryDirectory("typescript-hook-readonly-", t);
  execFileSync("git", ["init", "-q", root]);
  mkdirSync(join(root, "node_modules"));
  symlinkSync(new URL("../node_modules/.bin", import.meta.url).pathname, join(root, "node_modules/.bin"), "dir");
  copyFileSync(new URL("../biome.json", import.meta.url), join(root, "biome.json"));
  writeFileSync(join(root, "good.ts"), "export const value = 1;\n");
  chmodSync(join(root, ".git"), 0o555);

  const script = new URL("../scripts/agent-typescript-hook.ts", import.meta.url).pathname;
  const result = spawnSync(process.execPath, [script, "readonly-session", "good.ts"], {
    cwd: root,
    env: { ...process.env, TMPDIR: root },
    encoding: "utf8",
  });
  chmodSync(join(root, ".git"), 0o755);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Use unknown/);
});

test("hook keeps session state bounded per checkout", (t) => {
  const root = temporaryDirectory("typescript-hook-bounded-", t);
  mkdirSync(join(root, "node_modules"));
  symlinkSync(new URL("../node_modules/.bin", import.meta.url).pathname, join(root, "node_modules/.bin"), "dir");
  copyFileSync(new URL("../biome.json", import.meta.url), join(root, "biome.json"));
  writeFileSync(join(root, "good.ts"), "export const value = 1;\n");
  const script = new URL("../scripts/agent-typescript-hook.ts", import.meta.url).pathname;
  for (let i = 0; i < 4; i++) {
    const result = spawnSync(process.execPath, [script, `session-${i}`, "good.ts"], {
      cwd: root,
      env: { ...process.env, TMPDIR: root },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Use unknown/);
  }
  assert.equal(readdirSync(root).filter((name) => name.startsWith("typescript-hook-")).length, 0);
  assert.equal(readdirSync(join(root, "node_modules/.cache")).length, 1);
});

for (const { scenario, cacheExists } of [
  { scenario: "read-only cache and marker", cacheExists: true },
  { scenario: "missing cache under read-only node_modules", cacheExists: false },
]) {
  test(`hook runs both lint checks with a ${scenario}`, (t) => {
    const root = temporaryDirectory("typescript-hook-unwritable-", t);
    const modules = join(root, "node_modules");
    const cache = join(modules, ".cache");
    mkdirSync(modules);
    symlinkSync(new URL("../node_modules/.bin", import.meta.url).pathname, join(modules, ".bin"), "dir");
    copyFileSync(new URL("../biome.json", import.meta.url), join(root, "biome.json"));
    writeFileSync(join(root, "good.ts"), "export const value = 1;\n");
    writeFileSync(join(root, "bad.ts"), "export const value: any=1;");

    if (cacheExists) {
      const marker = join(cache, "typescript-hook-session");
      mkdirSync(cache);
      writeFileSync(marker, "previous-session");
      chmodSync(marker, 0o444);
    }

    const readOnlyDirectory = cacheExists ? cache : modules;
    chmodSync(readOnlyDirectory, 0o555);
    const script = new URL("../scripts/agent-typescript-hook.ts", import.meta.url).pathname;
    const run = (file: string) =>
      spawnSync(process.execPath, [script, "current-session", file], { cwd: root, encoding: "utf8" });
    try {
      const good = run("good.ts");
      assert.equal(good.status, 0, good.stderr);
      assert.match(good.stdout, /Use unknown/);
      const bad = run("bad.ts");
      assert.equal(bad.status, 1);
      assert.match(bad.stderr, /TSAnyKeyword is forbidden/);
      assert.match(bad.stderr + bad.stdout, /noExplicitAny/);
    } finally {
      chmodSync(readOnlyDirectory, 0o755);
    }
  });
}
