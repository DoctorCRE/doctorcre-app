import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, readFile, rm, symlink, writeFile } from "node:fs/promises";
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

test("appAssetSnapshot isolates entry and buffer mutations across callers", async () => {
  const first = await appAssetSnapshot();
  const workspace = first.get("/workspace.html");
  const manifest = first.get("/artifact-manifest.json");
  assert.ok(workspace && workspace.body.length > 0);
  assert.ok(manifest && manifest.body.length > 0);

  const originalWorkspaceBody = Buffer.from(workspace.body);
  const originalWorkspaceType = workspace.contentType;
  const originalManifestBody = Buffer.from(manifest.body);
  const originalManifestType = manifest.contentType;

  workspace.body[0] = (workspace.body[0] ?? 0) ^ 0xff;
  workspace.contentType = "text/plain";
  manifest.body = Buffer.from("synthetic-replaced-body");
  manifest.contentType = "text/plain";

  const second = await appAssetSnapshot();
  const nextWorkspace = second.get("/workspace.html");
  const nextManifest = second.get("/artifact-manifest.json");
  assert.ok(nextWorkspace);
  assert.ok(nextManifest);
  assert.equal(nextWorkspace.body.equals(originalWorkspaceBody), true, "in-place Buffer write does not leak");
  assert.equal(nextWorkspace.contentType, originalWorkspaceType, "contentType write does not leak");
  assert.equal(nextManifest.body.equals(originalManifestBody), true, "entry.body replacement does not leak");
  assert.equal(nextManifest.contentType, originalManifestType, "manifest contentType write does not leak");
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

test("appAssetSnapshot falls back to an in-memory build when the disk cache root is non-traversable", async (t) => {
  const lockedCache = temporaryDirectory("app-asset-locked-cache-", t);
  await chmod(lockedCache, 0o444);
  try {
    const snapshot = await appAssetSnapshot(undefined, ROOT, lockedCache);
    assert.ok((snapshot.get("/workspace.html")?.body.length ?? 0) > 0, "loads workspace HTML from fallback build");
    assert.ok(
      (snapshot.get("/artifact-manifest.json")?.body.length ?? 0) > 0,
      "loads artifact manifest from fallback build",
    );
  } finally {
    await chmod(lockedCache, 0o700);
  }
});
