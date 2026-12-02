import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { UI_ENTRIES, uiAssets } from "../scripts/ui-bundle.mjs";

const root = new URL("../", import.meta.url);
const entries = new Set(Object.keys(UI_ENTRIES).map((name) => `js/${name}.generated.js`));
let preparation: Promise<void> | undefined;

export function ensureBrowserAssets() {
  preparation ??= prepare().catch((error: unknown) => {
    preparation = undefined;
    throw error;
  });
  return preparation;
}

async function prepare() {
  try {
    const pending = new Set([...entries, "public-shell/sw.js"]);
    for (const path of pending) {
      const source = await readFile(new URL(path, root), "utf8");
      for (const [chunk] of source.matchAll(/\.\/ui-shared-[\w-]+\.generated\.js/g)) {
        pending.add(`js/${chunk.slice(2)}`);
      }
    }
    return;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }

  const assets = await uiAssets((path) => readFile(new URL(path, root), "utf8"));
  const cache = new URL("node_modules/.cache/", root);
  await mkdir(cache, { recursive: true });
  const temporary = new URL(`browser-assets-${randomUUID()}.tmp`, cache);
  try {
    // Publish shared chunks before the entries that import them.
    for (const [path, bytes] of [...assets].sort(([a], [b]) => Number(entries.has(a)) - Number(entries.has(b)))) {
      await writeFile(temporary, bytes);
      await rename(temporary, new URL(path, root));
    }
  } finally {
    await rm(temporary, { force: true });
  }
}
