import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { artifactInputFingerprint, buildArtifact } from "../scripts/artifact.mjs";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { proofAssetSnapshot } from "./proof-asset-snapshot.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const CACHE_ROOT = join(ROOT, "node_modules", ".cache", "app-asset-snapshot");

test("appAssetSnapshot caches content-addressed builds on disk and isolates map mutations", async (t) => {
  const fingerprint = await artifactInputFingerprint(ROOT);
  assert.match(fingerprint, /^[0-9a-f]{64}$/);
  const cachedSite = join(CACHE_ROOT, fingerprint);

  const builtDir = temporaryDirectory("app-asset-reference-", t);
  await buildArtifact({ root: ROOT, outDir: builtDir });
  const reference = await appAssetSnapshot(join(builtDir, "site"));

  const first = await appAssetSnapshot();
  assert.equal(existsSync(join(cachedSite, "artifact-manifest.json")), true, "disk cache is populated");
  assert.deepEqual([...first.keys()].sort(), [...reference.keys()].sort());
  for (const [key, entry] of reference) {
    const actual = first.get(key);
    assert.ok(actual, `missing ${key}`);
    assert.equal(actual.contentType, entry.contentType);
    assert.equal(actual.body.equals(entry.body), true, `bytes match for ${key}`);
  }

  first.set("/synthetic-mutation", { body: Buffer.from("mutated"), contentType: "text/plain" });
  first.delete("/workspace.html");

  const second = await appAssetSnapshot();
  assert.equal(second.has("/synthetic-mutation"), false, "caller Map.set does not leak into cache");
  assert.equal(second.has("/workspace.html"), true, "caller Map.delete does not leak into cache");

  const proof = await proofAssetSnapshot();
  const expectedJsKeys = [...reference.keys()].filter((key) => key.startsWith("/js/")).sort();
  assert.deepEqual([...proof.keys()].sort(), expectedJsKeys);
});

test("appAssetSnapshot invalidates when any tracked source input changes", async (t) => {
  const clone = temporaryDirectory("app-asset-invalidation-", t);
  execFileSync("git", ["clone", "--quiet", "--shared", "--no-hardlinks", ROOT, clone], { stdio: "pipe" });
  await symlink(join(ROOT, "node_modules"), join(clone, "node_modules"), "dir");

  const beforeHash = await artifactInputFingerprint(clone);
  const before = await appAssetSnapshot(undefined, clone);
  const marker = "<!-- synthetic-invalidation-marker -->";
  const pagePath = join(clone, "workspace.html");
  const original = await readFile(pagePath, "utf8");
  await writeFile(pagePath, `${original}\n${marker}`);

  const afterHash = await artifactInputFingerprint(clone);
  assert.notEqual(afterHash, beforeHash, "fingerprint changes when a source file changes");
  const after = await appAssetSnapshot(undefined, clone);
  t.after(() => rm(join(CACHE_ROOT, afterHash), { recursive: true, force: true }));

  const beforeHtml = before.get("/workspace.html")?.body.toString("utf8") ?? "";
  const afterHtml = after.get("/workspace.html")?.body.toString("utf8") ?? "";
  assert.equal(beforeHtml.includes(marker), false);
  assert.equal(afterHtml.includes(marker), true, "snapshot reflects edited source bytes");
});
