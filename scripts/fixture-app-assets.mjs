import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { artifactInputFingerprint, buildArtifact } from './artifact.mjs';
import { loadFixtureAssets } from './fixture-assets.mjs';
import { temporaryDirectory } from './temp-directory.mjs';

const CACHE_ROOT = fileURLToPath(new URL('../node_modules/.cache/app-asset-snapshot', import.meta.url));
const memoryCache = new Map();

async function loadFromSite(siteRoot) {
  const manifest = JSON.parse(await readFile(join(siteRoot, 'artifact-manifest.json'), 'utf8'));
  return loadFixtureAssets({
    root: siteRoot,
    manifest: new Map([
      ...manifest.files.map(row => ['/' + row.path, row.path]),
      ['/artifact-manifest.json', 'artifact-manifest.json'],
    ]),
  });
}

async function buildAndLoadCached(sourceRoot, fingerprint) {
  const cachedSite = join(CACHE_ROOT, fingerprint);
  try {
    return await loadFromSite(cachedSite);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  let staging;
  try {
    await mkdir(CACHE_ROOT, { recursive: true });
    staging = join(CACHE_ROOT, `.tmp-${fingerprint}-${process.pid}-${randomUUID()}`);
    await buildArtifact({ root: sourceRoot, outDir: staging });
    try {
      await rename(join(staging, 'site'), cachedSite);
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error?.code)) throw error;
    }
    return await loadFromSite(cachedSite);
  } catch (error) {
    if (!['EACCES', 'EROFS'].includes(error?.code)) throw error;
    const scratch = temporaryDirectory('app-asset-snapshot-');
    try {
      await buildArtifact({ root: sourceRoot, outDir: scratch });
      return await loadFromSite(join(scratch, 'site'));
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true });
  }
}

export async function appAssetSnapshot(builtRoot, sourceRoot = process.cwd()) {
  if (builtRoot) return loadFromSite(builtRoot);
  const fingerprint = await artifactInputFingerprint(sourceRoot);
  let pending = memoryCache.get(fingerprint);
  if (!pending) {
    pending = buildAndLoadCached(sourceRoot, fingerprint).catch(error => {
      memoryCache.delete(fingerprint);
      throw error;
    });
    memoryCache.set(fingerprint, pending);
  }
  return new Map(await pending);
}
