import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { z } from "zod";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";

const mutation = z.object({ line: z.string(), id: z.string().min(1), result: z.enum(["killed", "survived"]) });
const shellCommand = z.object({ command: z.string() });
const contract = z
  .object({ mutation: shellCommand, production_check: shellCommand })
  .parse(parse(readFileSync(new URL("../.foreman/contract.yaml", import.meta.url), "utf8")));

function candidateCheckout(t: TestContext) {
  const scratch = temporaryDirectory("foreman-candidate-", t);
  execFileSync("git", ["init", "-q", "--template="], { cwd: scratch });
  for (const path of [".foreman/mutate.ts", ".foreman/production-check.ts", "scripts/app-release-reader.mjs"]) {
    const reviewed = readFileSync(new URL(`../${path}`, import.meta.url));
    execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: scratch, input: reviewed });
    mkdirSync(join(scratch, dirname(path)), { recursive: true });
    writeFileSync(join(scratch, path), 'throw new Error("Candidate code ran");\n');
  }
  return scratch;
}

test("the Foreman mutation command uses the reviewed adapter on candidate source", (t) => {
  const scratch = candidateCheckout(t);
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
    spawnSync("sh", ["-c", contract.mutation.command], { cwd: scratch, encoding: "utf8", input, timeout: 10_000 });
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

test("SIGKILL during a mutant test leaves the candidate checkout clean", (t) => {
  const scratch = temporaryDirectory("foreman-mutation-interrupt-", t);
  const candidate = join(scratch, "candidate");
  mkdirSync(join(candidate, "js"), { recursive: true });
  mkdirSync(join(candidate, "test"));
  writeFileSync(join(candidate, "js/allowed.mjs"), "export function allowed() {\n  return false;\n}\n");
  writeFileSync(
    join(candidate, "test/allowed-check.test.mjs"),
    `import test from "node:test";
import { allowed } from "../js/allowed.mjs";
test("signal once the mutant runs", () => {
  if (allowed()) process.kill(Number(process.env.MUTATION_RUNNER_PID), "SIGKILL");
});
`,
  );
  const git = (...args: string[]) => execFileSync("git", args, { cwd: candidate, encoding: "utf8" });
  git("init", "-q", "--template=");
  git("add", ".");
  git(
    "-c",
    "user.name=Foreman Test",
    "-c",
    "user.email=foreman@example.test",
    "commit",
    "-qm",
    "Fixture",
    "--no-gpg-sign",
  );
  const interrupted = spawnSync(
    "sh",
    [
      "-c",
      'export MUTATION_RUNNER_PID=$$; exec "$@"',
      "mutation-test",
      process.execPath,
      fileURLToPath(new URL("../.foreman/mutate.ts", import.meta.url)),
    ],
    {
      cwd: candidate,
      encoding: "utf8",
      env: { ...process.env, TMPDIR: scratch },
      input: "js/allowed.mjs:2\n",
      timeout: 10_000,
    },
  );
  assert.equal(interrupted.signal, "SIGKILL", interrupted.stderr);
  assert.equal(git("status", "--porcelain"), "");
});

test("the production command uses the reviewed adapter and reader to confirm the exact release", (t) => {
  const cwd = candidateCheckout(t);
  const requested = "a".repeat(40);
  function check(observed: string, status: number) {
    const mockFetch = `
      let clock = 0;
      Object.defineProperty(performance, "now", { value: () => clock += 3_100_000 });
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
    return spawnSync("sh", ["-c", contract.production_check.command, "production_check", requested], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(mockFetch)}` },
      timeout: 10_000,
    });
  }
  const deployed = check(requested, 200);
  assert.equal(deployed.status, 0, deployed.stderr);
  assert.match(deployed.stdout, new RegExp(requested));
  assert.equal(check("b".repeat(40), 200).status, 3);
  assert.equal(check(requested, 503).status, 3);
});
