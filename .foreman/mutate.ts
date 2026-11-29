import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, globSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const stop = new AbortController();
process.once("SIGINT", () => stop.abort(130));
process.once("SIGTERM", () => stop.abort(143));

function replacement(statement: string): string | undefined {
  const condition = /^if \((.+)\) \{$/u.exec(statement);
  if (condition) return `if (!(${condition[1]})) {`;
  if (statement === "return false;") return "return true;";
  if (statement === "return true;") return "return false;";
}

async function runTests(tests: string[]) {
  try {
    await exec(process.execPath, ["--test", "--test-concurrency=4", ...tests], {
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
      signal: stop.signal,
      timeout: 75_000,
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === 1) {
      return "stdout" in error && typeof error.stdout === "string" ? error.stdout || error.message : error.message;
    }
    throw error;
  }
}

async function mutate(samples: string[]) {
  if (!samples.some(Boolean)) return;
  const tests = globSync(["{test,src}/**/*.test.ts", "test/*-check.test.mjs"])
    .sort()
    .map((file) => ({ file, source: readFileSync(file, "utf8") }));
  const baselines = new Set<string>();
  for (const line of samples) {
    stop.signal.throwIfAborted();
    const match = /^((?:js|src)\/[\w./-]+\.(?:js|mjs|ts|tsx)):([1-9]\d*)$/u.exec(line);
    const [, file, number] = match ?? [];
    if (
      !file ||
      !number ||
      file.split("/").some((part) => part === ".." || part === "test" || part === "tests") ||
      /\.(?:d|test|spec|generated|browser)\.[^.]+$/u.test(file)
    )
      continue;
    if (!existsSync(file) || realpathSync(file) !== resolve(file)) continue;

    const original = readFileSync(file, "utf8");
    const lines = original.split("\n");
    const index = Number(number) - 1;
    const content = lines[index];
    const statement = content?.trim();
    if (!content || !statement) continue;
    const changed = replacement(statement);
    if (!changed) continue;

    const matching = tests
      .filter((test) => {
        const path = relative(dirname(test.file), file);
        const specifier = path.startsWith("../") ? path : `./${path}`;
        return ["'", '"', "`"].some(
          (quote) =>
            test.source.includes(`${quote}${specifier}${quote}`) || test.source.includes(`${quote}${file}${quote}`),
        );
      })
      .map((test) => test.file);
    if (!matching.length) continue;
    if (!baselines.has(file)) {
      const failure = await runTests(matching);
      if (failure) throw Error(`Tests failed before mutating ${file}\n${failure}`);
      baselines.add(file);
    }

    const occurrence = lines.slice(0, index).filter((prior) => prior.trim() === statement).length;
    const id = createHash("sha256").update(`${file}\n${statement}\n${occurrence}`).digest("hex").slice(0, 12);
    lines[index] = content.replace(statement, () => changed);
    stop.signal.throwIfAborted();
    let failed: string | undefined;
    try {
      writeFileSync(file, lines.join("\n"));
      failed = await runTests(matching);
    } finally {
      writeFileSync(file, original);
    }
    stop.signal.throwIfAborted();
    console.log(JSON.stringify({ line, id: `${file}:${id}`, result: failed ? "killed" : "survived" }));
  }
}

try {
  await mutate(readFileSync(0, "utf8").split(/\r?\n/u));
} catch (error) {
  const reason: unknown = stop.signal.reason;
  if (typeof reason === "number") process.exitCode = reason;
  else {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 126;
  }
}
