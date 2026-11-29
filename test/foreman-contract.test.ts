import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";

const command = (name: string) => fileURLToPath(new URL(`../.foreman/${name}.ts`, import.meta.url));
const mutation = z.object({ line: z.string(), id: z.string().min(1), result: z.enum(["killed", "survived"]) });

test("the Foreman mutation command reports results and restores the app source", (t) => {
  const scratch = temporaryDirectory("foreman-mutation-test-", t);
  const source = "export function allowed(value) {\n  if (value) {\n    return true;\n  }\n  return false;\n}\n";
  const file = join(scratch, "js/allowed.mjs");
  mkdirSync(join(scratch, "js"));
  mkdirSync(join(scratch, "test"));
  writeFileSync(file, source);
  writeFileSync(
    join(scratch, "test/allowed-check.test.mjs"),
    `import assert from "node:assert/strict";
import test from "node:test";
import { allowed } from "../js/allowed.mjs";
test("accepts a truthy value", () => assert.equal(allowed(true), true));
`,
  );
  const input = "js/allowed.mjs:2\njs/allowed.mjs:5\njs/allowed.mjs:1\n";
  const run = (input: string) =>
    spawnSync(process.execPath, [command("mutate")], { cwd: scratch, encoding: "utf8", input, timeout: 10_000 });
  const empty = run("");
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(empty.stdout, "");

  const first = run(input);
  assert.equal(first.status, 0, first.stderr);
  const [condition, result] = z.tuple([mutation, mutation]).parse(
    first.stdout
      .trim()
      .split("\n")
      .map((line): unknown => JSON.parse(line)),
  );
  assert.deepEqual([condition.line, condition.result], ["js/allowed.mjs:2", "killed"]);
  assert.deepEqual([result.line, result.result], ["js/allowed.mjs:5", "survived"]);
  assert.notEqual(condition.id, result.id);
  assert.equal(readFileSync(file, "utf8"), source);
  assert.equal(run(input).stdout, first.stdout);
});

test("the production command confirms only the requested live release", () => {
  const requested = "a".repeat(40);
  function check(observed: string, status: number) {
    const mockFetch = `
      globalThis.fetch = async (url, options) => {
        if (String(url) !== "https://app.doctorcre.com/app-release" ||
            new Headers(options.headers).get("x-doctorcre-release-reader") !== "1") {
          throw new Error("Wrong release request");
        }
        return Response.json({
          service: "doctorcre-app", environment: "production", source_commit: ${JSON.stringify(observed)}
        }, { status: ${status} });
      };
    `;
    return spawnSync(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(mockFetch)}`,
        command("production-check"),
        requested,
        "0",
      ],
      { encoding: "utf8", timeout: 10_000 },
    );
  }
  const deployed = check(requested, 200);
  assert.equal(deployed.status, 0, deployed.stderr);
  assert.match(deployed.stdout, new RegExp(requested));
  assert.equal(check("b".repeat(40), 200).status, 3);
  assert.equal(check(requested, 503).status, 3);
});
