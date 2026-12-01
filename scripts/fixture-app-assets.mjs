import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { artifactInputFingerprint, buildArtifact } from './artifact.mjs';
import { loadFixtureAssets } from './fixture-assets.mjs';
import { temporaryDirectory } from './temp-directory.mjs';

const CACHE_ROOT = fileURLToPath(new URL('../node_modules/.cache/app-asset-snapshot', import.meta.url));
const memoryCache = new Map();

const isCacheAccessError = error => error?.code === 'EACCES' || error?.code === 'EROFS';

function cloneSnapshot(assets) {
  return new Map([...assets].map(([key, entry]) => [key, { ...entry, body: Buffer.from(entry.body) }]));
}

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

async function buildAndLoadCached(sourceRoot, fingerprint, cacheRoot) {
  const cachedSite = join(cacheRoot, fingerprint);
  let staging;
  try {
    try {
      return await loadFromSite(cachedSite);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    await mkdir(cacheRoot, { recursive: true });
    staging = join(cacheRoot, `.tmp-${fingerprint}-${process.pid}-${randomUUID()}`);
    await buildArtifact({ root: sourceRoot, outDir: staging });
    try {
      await rename(join(staging, 'site'), cachedSite);
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error?.code)) throw error;
    }
    return await loadFromSite(cachedSite);
  } catch (error) {
    if (!isCacheAccessError(error)) throw error;
    const scratch = temporaryDirectory('app-asset-snapshot-');
    try {
      await buildArtifact({ root: sourceRoot, outDir: scratch });
      return await loadFromSite(join(scratch, 'site'));
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  } finally {
    if (staging) {
      await rm(staging, { recursive: true, force: true }).catch(error => {
        if (!isCacheAccessError(error)) throw error;
      });
    }
  }
}

export async function appAssetSnapshot(builtRoot, sourceRoot = process.cwd(), cacheRoot = CACHE_ROOT) {
  if (builtRoot) return loadFromSite(builtRoot);
  const fingerprint = await artifactInputFingerprint(sourceRoot);
  const cacheKey = `${cacheRoot}\0${fingerprint}`;
  let pending = memoryCache.get(cacheKey);
  if (!pending) {
    pending = buildAndLoadCached(sourceRoot, fingerprint, cacheRoot).catch(error => {
      memoryCache.delete(cacheKey);
      throw error;
    });
    memoryCache.set(cacheKey, pending);
  }
  return cloneSnapshot(await pending);
}
