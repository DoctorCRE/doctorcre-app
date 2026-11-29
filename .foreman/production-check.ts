import { setTimeout } from "node:timers/promises";
import { readAppRelease } from "../scripts/app-release-reader.mjs";

const [, , commit, wait] = process.argv;
if (
  !commit ||
  !/^[a-f0-9]{40}$/u.test(commit) ||
  !wait ||
  !/^\d+$/u.test(wait) ||
  !Number.isSafeInteger(Number(wait))
) {
  console.error("Expected a full commit SHA and a wait in seconds");
  process.exit(1);
}

const deadline = performance.now() + Number(wait) * 1000;
let observation = "";
do {
  try {
    const remaining = Math.ceil(deadline - performance.now());
    const { source_commit } = await readAppRelease("https://app.doctorcre.com", {
      timeoutMs: Math.min(5_000, remaining > 0 ? remaining : 5_000),
    });
    if (source_commit === commit) {
      console.log(`Production serves ${commit}`);
      process.exit(0);
    }
    observation = `Production serves ${source_commit}`;
  } catch (error) {
    observation = error instanceof Error ? error.message : String(error);
  }
  const remaining = deadline - performance.now();
  if (remaining > 0) await setTimeout(Math.min(30_000, remaining));
} while (performance.now() < deadline);

console.log(`Production did not confirm ${commit}. ${observation}`);
process.exitCode = 3;
