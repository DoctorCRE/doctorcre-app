import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  constants,
  cpSync,
  existsSync,
  globSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

function replacement(statement: string): string | undefined {
  const condition = /^if \((.+)\) \{$/u.exec(statement);
  if (condition) return `if (!(${condition[1]})) {`;
  if (statement === "return false;") return "return true;";
  if (statement === "return true;") return "return false;";
}

async function runTests(tests: string[], cwd: string) {
  try {
    await exec(process.execPath, ["--test", "--test-concurrency=4", ...tests], {
      env: { ...process.env, NODE_TEST_CONTEXT: undefined },
      cwd,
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

async function mutate(samples: string[], cwd: string) {
  const tests = globSync(["{test,src}/**/*.test.ts", "test/*-check.test.mjs"], { cwd })
    .sort()
    .map((file) => ({ file, source: readFileSync(join(cwd, file), "utf8") }));
  const baselines = new Set<string>();
  for (const line of samples) {
    const match = /^((?:js|src)\/[\w./-]+\.(?:js|mjs|ts|tsx)):([1-9]\d*)$/u.exec(line);
    const [, file, number] = match ?? [];
    if (
      !file ||
      !number ||
      file.split("/").some((part) => part === ".." || part === "test" || part === "tests") ||
      /\.(?:d|test|spec|generated|browser)\.[^.]+$/u.test(file)
    )
      continue;
    const path = resolve(cwd, file);
    if (!existsSync(path) || realpathSync(path) !== path) continue;

    const original = readFileSync(path, "utf8");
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
      const failure = await runTests(matching, cwd);
      if (failure) throw Error(`Tests failed before mutating ${file}\n${failure}`);
      baselines.add(file);
    }

    const occurrence = lines.slice(0, index).filter((prior) => prior.trim() === statement).length;
    const id = createHash("sha256").update(`${file}\n${statement}\n${occurrence}`).digest("hex").slice(0, 12);
    lines[index] = content.replace(statement, () => changed);
    let failed: string | undefined;
    try {
      writeFileSync(path, lines.join("\n"));
      failed = await runTests(matching, cwd);
    } finally {
      writeFileSync(path, original);
    }
    console.log(JSON.stringify({ line, id: `${file}:${id}`, result: failed ? "killed" : "survived" }));
  }
}

function processExited(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ESRCH";
  }
}

async function run(samples: string[]) {
  if (!samples.some(Boolean)) return;
  const checkout = realpathSync(process.cwd());
  const temp = realpathSync(tmpdir());
  if (temp === checkout || temp.startsWith(`${checkout}${sep}`)) {
    throw Error("Mutation tests need a temporary directory outside the checkout");
  }
  const git = (args: string[]) => exec("git", args, { cwd: checkout });
  await git(["worktree", "prune"]);
  // Git keeps registrations whose directories survived an interrupted run.
  const { stdout } = await git(["worktree", "list", "--porcelain", "-z"]);
  for (const entry of stdout.split("\0")) {
    if (!entry.startsWith("worktree ")) continue;
    const path = entry.slice("worktree ".length);
    if (path === checkout || dirname(path) !== temp) continue;
    const owner = /^foreman-mutation-([1-9]\d*)-[A-Za-z0-9]{6}$/u.exec(basename(path))?.[1];
    if (!owner || !existsSync(path) || !processExited(Number(owner))) continue;
    try {
      await git(["worktree", "remove", "--force", path]);
    } catch (error) {
      if (existsSync(path)) throw error;
    }
  }

  using copy = mkdtempDisposableSync(join(temp, `foreman-mutation-${process.pid}-`));
  await git(["worktree", "add", "--detach", "--no-checkout", copy.path, "HEAD"]);
  try {
    // Seed the index without restoring files the candidate deleted.
    await exec("git", ["read-tree", "HEAD"], { cwd: copy.path });
    cpSync(checkout, copy.path, {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
      filter: (path) => path !== join(checkout, ".git"),
    });
    await mutate(samples, copy.path);
  } finally {
    await git(["worktree", "remove", "--force", copy.path]);
  }
}

try {
  await run(readFileSync(0, "utf8").split(/\r?\n/u));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 126;
}
