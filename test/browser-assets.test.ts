import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";

const run = promisify(execFile);
const root = new URL("../", import.meta.url);

test("standalone browser harnesses prepare bundles together and reuse them on a warm run", async (t) => {
  const out = new URL("out/", root);
  await mkdir(out, { recursive: true });
  const checkout = temporaryDirectory(fileURLToPath(new URL("browser-assets-", out)), t);

  const files = [
    "contracts/client-needs.v1.json",
    "js",
    "scripts/chromium-safety-args.mjs",
    "scripts/fixture-server.mjs",
    "scripts/temp-directory.mjs",
    "scripts/ui-bundle.mjs",
    "src/ui",
    "test/browser-assets.ts",
    "test/browser-harness.mjs",
    "test/component-document.mjs",
    "test/fixture-probe.ts",
    "test/steady-history.ts",
  ];
  await Promise.all(
    files.map((path) =>
      cp(new URL(path, root), join(checkout, path), {
        recursive: true,
        filter: (path) => !path.endsWith(".generated.js"),
      }),
    ),
  );
  await mkdir(join(checkout, "public-shell"));

  const script = `
    import assert from 'node:assert/strict';
    await import('./test/browser-harness.mjs');
    const { mountClientAnniversaries } = await import('./js/ui-client-anniversaries.generated.js');
    assert.equal(typeof mountClientAnniversaries, 'function');
  `;
  const standalone = () => run(process.execPath, ["--input-type=module", "--eval", script], { cwd: checkout });
  const bundles = async () => {
    const generated = (await readdir(join(checkout, "js"))).filter((name) => name.endsWith(".generated.js")).sort();
    return Promise.all(
      generated.map(async (name) => {
        const { ino, mtimeNs } = await stat(join(checkout, "js", name), { bigint: true });
        return { name, ino, mtimeNs };
      }),
    );
  };

  assert.deepEqual(await bundles(), []);
  const cold = await Promise.allSettled([standalone(), standalone()]);
  for (const result of cold) if (result.status === "rejected") throw result.reason;
  const before = await bundles();
  assert.ok(before.some(({ name }) => name.startsWith("ui-shared-")));
  await standalone();
  assert.deepEqual(await bundles(), before);
});
