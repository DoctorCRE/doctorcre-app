import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { UI_ENTRIES, uiAssets } from "../scripts/ui-bundle.mjs";

const root = new URL("../", import.meta.url);

export async function ensureBrowserAssets() {
  try {
    const pending = Object.keys(UI_ENTRIES).map((name) => `js/${name}.generated.js`);
    const seen = new Set<string>();
    while (pending.length) {
      const path = pending.pop();
      if (!path || seen.has(path)) continue;
      seen.add(path);
      const source = await readFile(new URL(path, root), "utf8");
      for (const match of source.matchAll(/\.\/ui-shared-[\w-]+\.generated\.js/g)) {
        pending.push(`js/${match[0]}`);
      }
    }
    return;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  const assets = await uiAssets((path) => readFile(new URL(path, root), "utf8"));
  const entries = new Set(Object.keys(UI_ENTRIES).map((name) => `js/${name}.generated.js`));
  await mkdir(new URL("node_modules/.cache/", root), { recursive: true });
  for (const [path, bytes] of [...assets].sort(([a], [b]) => Number(entries.has(a)) - Number(entries.has(b)))) {
    const target = new URL(path, root);
    const temporary = new URL(`node_modules/.cache/${path.replaceAll("/", "_")}.${process.pid}.tmp`, root);
    await writeFile(temporary, bytes);
    await rename(temporary, target);
  }
}
