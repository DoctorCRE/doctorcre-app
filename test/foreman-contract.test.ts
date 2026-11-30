import assert from "node:assert/strict";
import { execFileSync, type SpawnSyncOptionsWithStringEncoding, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { z } from "zod";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";

const mutation = z.object({ line: z.string(), id: z.string().min(1), result: z.enum(["killed", "survived"]) });
const shellCommand = z.object({ command: z.string() });
const contract = z
  .object({ check: z.string(), mutation: shellCommand, production_check: shellCommand })
  .parse(parse(readFileSync(new URL("../.foreman/contract.yaml", import.meta.url), "utf8")));

test("the Foreman commands are literal tracked launchers", () => {
  assert.equal(contract.check, ".foreman/check.sh");
  assert.equal(contract.mutation.command, ".foreman/mutate.sh");
  assert.equal(contract.production_check.command, '.foreman/production-check.sh "$1"');
});

function candidateCheckout(t: TestContext) {
  const scratch = temporaryDirectory("foreman-candidate-", t);
  execFileSync("git", ["init", "-q", "--template="], { cwd: scratch });
  for (const path of [
    ".foreman/mutate.sh",
    ".foreman/mutate.ts",
    ".foreman/production-check.sh",
    ".foreman/production-check.ts",
    ".foreman/app-release-reader.mjs",
  ]) {
    mkdirSync(join(scratch, dirname(path)), { recursive: true });
    cpSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), join(scratch, path));
  }
  return scratch;
}

function commitFixture(cwd: string) {
  execFileSync("git", ["add", "."], { cwd });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Foreman Test",
      "-c",
      "user.email=foreman@example.test",
      "commit",
      "-qm",
      "Fixture",
      "--no-gpg-sign",
    ],
    { cwd },
  );
}

test("the mutation launcher runs Git-dependent tests with read-only candidate Git metadata", (t) => {
  const scratch = candidateCheckout(t);
  const source = "export function allowed(value) {\n  if (value) {\n    return true;\n  }\n  return false;\n}\n";
  const file = join(scratch, "js/allowed.mjs");
  mkdirSync(join(scratch, "js"));
  mkdirSync(join(scratch, "test"));
  writeFileSync(file, source);
  writeFileSync(
    join(scratch, "test/allowed-check.test.mjs"),
    `import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { allowed } from "../js/allowed.mjs";
test("uses the checkout's ignore rules", () => {
  assert.equal(execFileSync("git", ["check-ignore", "ignored.txt"], { encoding: "utf8" }).trim(), "ignored.txt");
});
test("accepts a truthy value", () => assert.equal(allowed(true), true));
`,
  );
  commitFixture(scratch);
  writeFileSync(join(scratch, ".gitignore"), "ignored.txt\n");
  const input = "js/allowed.mjs:2\njs/allowed.mjs:5\njs/allowed.mjs:1\n";
  const run = (input: string) =>
    spawnSync("sh", ["-c", contract.mutation.command], { cwd: scratch, encoding: "utf8", input, timeout: 10_000 });
  const empty = run("");
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(empty.stdout, "");

  const gitDir = join(scratch, ".git");
  execFileSync("chmod", ["-R", "a-w", gitDir]);
  let first: ReturnType<typeof run>;
  let repeat: ReturnType<typeof run>;
  try {
    first = run(input);
    repeat = run(input);
  } finally {
    execFileSync("chmod", ["-R", "u+w", gitDir]);
  }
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
  assert.equal(repeat.status, 0, repeat.stderr);
  assert.equal(repeat.stdout, first.stdout);
});

test("SIGKILL leaves the candidate checkout clean and allows another run", (t) => {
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
  if (allowed() && process.env.MUTATION_RUNNER_PID) process.kill(Number(process.env.MUTATION_RUNNER_PID), "SIGKILL");
});
`,
  );
  const git = (...args: string[]) => execFileSync("git", args, { cwd: candidate, encoding: "utf8" });
  git("init", "-q", "--template=");
  commitFixture(candidate);
  const worktrees = git("worktree", "list", "--porcelain");
  const adapter = fileURLToPath(new URL("../.foreman/mutate.ts", import.meta.url));
  const options: SpawnSyncOptionsWithStringEncoding = {
    cwd: candidate,
    encoding: "utf8",
    env: { ...process.env, TMPDIR: scratch, MUTATION_RUNNER_PID: undefined },
    input: "js/allowed.mjs:2\n",
    timeout: 10_000,
  };
  const interrupted = spawnSync(
    "sh",
    ["-c", 'export MUTATION_RUNNER_PID=$$; exec "$@"', "mutation-test", process.execPath, adapter],
    options,
  );
  assert.equal(interrupted.signal, "SIGKILL", interrupted.stderr);
  assert.equal(git("worktree", "list", "--porcelain"), worktrees);
  assert.equal(git("status", "--porcelain"), "");

  const next = spawnSync(process.execPath, [adapter], options);
  assert.equal(next.status, 0, next.stderr);
  assert.equal(git("status", "--porcelain"), "");
});

test("the production launcher passes the merge SHA to the adapter", (t) => {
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
