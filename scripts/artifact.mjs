import { assetBudget } from "./asset-budget.ts";
import { parseSync } from "@babel/core";
import { APP_REPOSITORY, isAppRepository } from '../js/repository-identity.mjs';
import { init, parse } from "es-module-lexer";
import { offlineTourShell } from "./offline-tour-shell.mjs";
import tarStream from "tar-stream";
import { Readable } from "node:stream";
import { isUiAsset, UI_SOURCE, uiAssets } from "./ui-bundle.mjs";
import { CARR_INTERFACE, carrInterfaceText, composeCarrInterface } from "./carr-interface.mjs";
import { transform } from "esbuild";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { lstat, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";

const ROOT_FILES = ["manifest.webmanifest", "contracts/client-needs.v1.json"];
const GENERATED_PATH = "tours/day-shell.generated.js";
const isGenerated = path => path === GENERATED_PATH || isUiAsset(path);
const ROOT_DIRECTORIES = ["css", "data", "js", "public-shell", "tours", "portal"];
const BUILDER_INPUTS = [
  "scripts/artifact.mjs",
  "scripts/ui-bundle.mjs",
  "scripts/offline-tour-shell.mjs",
  "scripts/carr-interface.mjs",
  "scripts/asset-budget.ts",
  "package-lock.json",
];
const CONTRACT_INPUTS = {
  carr_interface: CARR_INTERFACE,
  route_contract: "js/routes.js",
};
const SHA = /^[0-9a-f]{64}$/;

const digest = (value) => createHash("sha256").update(value).digest("hex");

async function walk(root, directory) {
  const paths = [];
  for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
    const path = posix.join(directory, entry.name);
    if (entry.isDirectory()) paths.push(...await walk(root, path));
    else if (entry.isFile()) paths.push(path);
    else throw new Error(`artifact input must be a regular file: ${path}`);
  }
  return paths;
}

function sourceCommit(root) {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
}

async function tar(entries) {
  const pack = tarStream.pack();
  const chunks = [];
  const collecting = (async () => { for await (const chunk of pack) chunks.push(chunk); })();
  for (const { path, content } of entries) {
    await new Promise((resolve, reject) => pack.entry({ name: path, size: content.length, type: "file", mode: 0o644, mtime: new Date(0) }, content, error => error ? reject(error) : resolve()));
  }
  pack.finalize();
  await collecting;
  return Buffer.concat(chunks);
}

async function parseTar(archive) {
  const entries = new Map();
  const extract = tarStream.extract();
  const input = Readable.from([archive]);
  input.pipe(extract);
  for await (const entry of extract) {
    const { name: path, type } = entry.header;
    if (!path || path.startsWith("/") || path.includes("\\") || path.split("/").includes("..") || type !== "file") throw new Error(`unsafe artifact entry: ${path}`);
    if (entries.has(path)) throw new Error(`duplicate artifact entry: ${path}`);
    const chunks = [];
    for await (const chunk of entry) chunks.push(chunk);
    entries.set(path, Buffer.concat(chunks));
  }
  return entries;
}

// A contract input is one file or one directory of entry files.
async function contractPaths(root) {
  const paths = [];
  for (const path of Object.values(CONTRACT_INPUTS)) {
    paths.push(...((await lstat(join(root, path))).isDirectory() ? await walk(root, path) : [path]));
  }
  return paths.sort();
}
const isContractPath = (path) => Object.values(CONTRACT_INPUTS).some(input => path === input || path.startsWith(`${input}/`));

async function inputPaths(root, uiPaths) {
  const pages = (await readdir(root)).filter(path => path.endsWith(".html"));
  const paths = [...ROOT_FILES, ...pages, GENERATED_PATH, ...uiPaths];
  for (const directory of ROOT_DIRECTORIES) {
    if (!(await lstat(join(root, directory))).isDirectory()) throw new Error(`artifact input must be a directory: ${directory}`);
    paths.push(...(await walk(root, directory)).filter(path => !isGenerated(path)));
  }
  return [...new Set(paths)].sort();
}

async function generatedShell(readSource) {
  const shell = await offlineTourShell(readSource);
  return Buffer.from(`self.TOUR_DAY_SHELL = ${JSON.stringify(shell)};\n`);
}

// A page whose first read waits on deep module graphs lists every module up front, so the browser fetches them in one wave.
// Module scripts run in document order, so Leads' read also waits on the shell's graph.
const PRELOADED_ENTRIES = { "workspace.html": ["js/ui-inbox.generated.js"], "leads.html": ["js/app-shell.js", "js/leads-workspace-app.js"] };

async function assembleArtifact(commit, paths, sourceContracts, readSource) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("source commit must be a full Git SHA");
  const payload = [];
  const files = new Map();
  for (const path of paths) {
    let content = await readSource(path);
    if (Object.hasOwn(PRELOADED_ENTRIES, path)) {
      await init;
      const dependencies = new Set(PRELOADED_ENTRIES[path]);
      const visit = async module => {
        const [imports] = parse((await readSource(module)).toString());
        for (const entry of imports.filter(entry => entry.d === -1 && entry.n?.startsWith('.'))) {
          const dependency = posix.normalize(posix.join(posix.dirname(module), entry.n));
          if (dependencies.has(dependency)) continue;
          dependencies.add(dependency);
          await visit(dependency);
        }
      };
      for (const entry of PRELOADED_ENTRIES[path]) await visit(entry);
      const preload = [...dependencies].map(module => `<link rel="modulepreload" href="/${module}">`).join('\n');
      content = Buffer.from(content.toString().replace('</head>', `${preload}\n</head>`));
    }
    if (path.startsWith("js/") && /\.m?js$/.test(path)) {
      const result = await transform(content.toString("utf8"), {
        target: "es2022", legalComments: "none", minify: true, charset: "utf8",
      });
      content = Buffer.from(result.code);
    }
    if (path.startsWith("css/") && path.endsWith(".css")) {
      const result = await transform(content.toString("utf8"), { loader: "css", minify: true, legalComments: "none" });
      content = Buffer.from(result.code);
    }
    if (["tours/app.js", "tours/planner.js"].includes(path)) {
      const result = await transform(content.toString("utf8"), { loader: "js", format: "esm", target: "es2022", minifyWhitespace: true, legalComments: "none" });
      content = Buffer.from(result.code);
    }
    files.set(path, content);
    payload.push({ path, bytes: content.length, sha256: digest(content) });
  }

  const contract = async (path) => {
    if (path.endsWith(".js")) {
      const content = await readSource(path);
      const ast = parseSync(content.toString('utf8'), { configFile: false, babelrc: false, sourceType: 'module' });
      const declaration = ast.program.body.flatMap(node => node.type === 'ExportNamedDeclaration'
        ? node.declaration?.declarations || [] : []).find(node => node.id.name === 'routeContract');
      if (declaration?.init?.type !== 'ObjectExpression' || declaration.init.properties.some(node => node.type === 'SpreadElement' || node.computed)) throw new Error('routeContract must be declared as an object');
      const parsed = {};
      for (const key of ['schema', 'version']) {
        const fields = declaration.init.properties.filter(node => node.type === 'ObjectProperty' && (node.key.name || node.key.value) === key);
        if (fields.length !== 1) throw new Error(`routeContract.${key} must occur once`);
        const [field] = fields;
        if (field?.value.type !== 'StringLiteral') throw new Error(`routeContract.${key} must be a literal string`);
        parsed[key] = field.value.value;
      }
      return { path, schema: parsed.schema, version: parsed.version, sha256: digest(content) };
    }
    const entries = [];
    for (const file of sourceContracts.filter(file => file.startsWith(`${path}/`))) {
      entries.push([file.slice(path.length + 1), (await readSource(file)).toString("utf8")]);
    }
    const parsed = composeCarrInterface(entries);
    return { path, schema: parsed.schema, version: parsed.version, sha256: digest(carrInterfaceText(parsed)) };
  };
  const contracts = {};
  for (const [key, path] of Object.entries(CONTRACT_INPUTS)) contracts[key] = await contract(path);
  const manifest = {
    schema: "doctorcre-static-artifact.v1",
    repository: APP_REPOSITORY,
    source_commit: commit,
    entrypoint: "workspace.html",
    ...contracts,
    files: payload,
  };
  assetBudget(payload.length);
  const manifestContent = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  const entries = [{ path: "artifact-manifest.json", content: manifestContent }];
  for (const path of paths) entries.push({ path, content: files.get(path) });
  entries.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  const archive = await tar(entries);
  const archiveSha256 = digest(archive);
  return { archive, archiveSha256, manifest, manifestContent, files };
}

export async function buildArtifact({ root, outDir, commit = sourceCommit(root) }) {
  const ui = await uiAssets(path => readFile(join(root, path)));
  const shell = await generatedShell(path => ui.get(path) ?? readFile(join(root, path)));
  const paths = await inputPaths(root, ui.keys());
  const readSource = async (path) => {
    if (path === GENERATED_PATH) return shell;
    if (ui.has(path)) return ui.get(path);
    const sourcePath = join(root, path);
    if (!(await lstat(sourcePath)).isFile()) throw new Error(`artifact input is not a file: ${path}`);
    return readFile(sourcePath);
  };
  const { archive, archiveSha256, manifest, manifestContent, files } = await assembleArtifact(commit, paths, await contractPaths(root), readSource);
  const siteDir = join(outDir, "site");
  await rm(siteDir, { recursive: true, force: true });
  await mkdir(siteDir, { recursive: true });
  await writeFile(join(siteDir, "artifact-manifest.json"), manifestContent);
  for (const [path, content] of files) {
    const deploymentPath = join(siteDir, path);
    await mkdir(dirname(deploymentPath), { recursive: true });
    await writeFile(deploymentPath, content);
  }
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, "doctorcre-app.tar"), archive);
  await writeFile(join(outDir, "doctorcre-app.manifest.json"), manifestContent);
  await writeFile(join(outDir, "doctorcre-app.tar.sha256"), `${archiveSha256}  doctorcre-app.tar\n`);
  return { archive, archiveSha256, manifest };
}

export async function verifyArtifact(archive, expectedSha256 = null) {
  const archiveSha256 = digest(archive);
  if (expectedSha256 && archiveSha256 !== expectedSha256) throw new Error("artifact archive digest mismatch");
  const entries = await parseTar(archive);
  const manifestContent = entries.get("artifact-manifest.json");
  if (!manifestContent) throw new Error("artifact manifest is missing");
  const manifest = JSON.parse(manifestContent);
  if (!isAppRepository(manifest.repository) || manifest.schema !== "doctorcre-static-artifact.v1" || !/^[0-9a-f]{40}$/.test(manifest.source_commit)) throw new Error("artifact manifest identity is invalid");
  if (!Array.isArray(manifest.files) || manifest.files.length + 1 !== entries.size) throw new Error("artifact manifest file set is incomplete");
  const manifestPaths = new Set();
  for (const file of manifest.files) {
    if (!file || typeof file.path !== "string" || file.path === "artifact-manifest.json" || file.path.startsWith("/") || file.path.split("/").includes("..") || !SHA.test(file.sha256) || !Number.isSafeInteger(file.bytes) || file.bytes < 0) throw new Error("artifact manifest file row is invalid");
    if (manifestPaths.has(file.path)) throw new Error(`duplicate artifact manifest path: ${file.path}`);
    manifestPaths.add(file.path);
    const content = entries.get(file.path);
    if (!content || content.length !== file.bytes || digest(content) !== file.sha256) throw new Error(`artifact payload mismatch: ${file.path}`);
  }
  return { archiveSha256, manifest, fileCount: manifest.files.length };
}

async function artifactSourcePaths(root) {
  const [paths, sourceContracts, uiPaths] = await Promise.all([
    inputPaths(root, []),
    contractPaths(root),
    walk(root, UI_SOURCE),
  ]);
  return {
    paths,
    sourceContracts,
    sourcePaths: [...new Set([...paths, ...sourceContracts, ...uiPaths])].filter(path => !isGenerated(path)).sort(),
  };
}

export async function artifactInputFingerprint(root) {
  const commit = sourceCommit(root);
  const { sourcePaths } = await artifactSourcePaths(root);
  const allPaths = [...new Set([...sourcePaths, ...BUILDER_INPUTS])].sort();
  const entries = await Promise.all(allPaths.map(async (path) => {
    try {
      return [path, await readFile(join(root, path))];
    } catch (error) {
      if (error?.code === "ENOENT" && BUILDER_INPUTS.includes(path)) return [path, null];
      throw error;
    }
  }));
  const hash = createHash("sha256");
  hash.update(commit).update("\0");
  for (const [path, bytes] of entries) {
    if (bytes === null) continue;
    hash.update(path).update("\0").update(String(bytes.length)).update("\0").update(bytes).update("\0");
  }
  return hash.digest("hex");
}

function readCommittedBlobs(root, commit, paths) {
  const blobs = new Map();
  if (!paths.length) return blobs;
  for (const path of paths) {
    if (path.includes("\n") || path.includes("\r")) throw new Error(`invalid committed path: ${path}`);
  }
  const input = paths.map(path => `${commit}:${path}\n`).join("");
  const output = execFileSync("git", ["cat-file", "--batch"], { cwd: root, input, maxBuffer: 256 * 1024 * 1024 });
  let offset = 0;
  for (const path of paths) {
    const newline = output.indexOf(0x0a, offset);
    if (newline === -1) throw new Error(`artifact source input missing: ${path}`);
    const header = output.subarray(offset, newline).toString("utf8");
    const match = header.match(/^[0-9a-f]{40} blob (\d+)$/);
    if (!match) throw new Error(`artifact source input mismatch: ${path}`);
    const size = Number(match[1]);
    const start = newline + 1;
    const end = start + size;
    if (end >= output.length || output[end] !== 0x0a) throw new Error(`artifact source stream truncated: ${path}`);
    blobs.set(path, output.subarray(start, end));
    offset = end + 1;
  }
  if (offset !== output.length) throw new Error("artifact source stream has trailing bytes");
  return blobs;
}

async function verifyCommittedSource(root, archive, result = null) {
  result ||= await verifyArtifact(archive);
  const commit = sourceCommit(root);
  if (result.manifest.source_commit !== commit) throw new Error("artifact source commit mismatch");
  const { paths, sourceContracts, sourcePaths } = await artifactSourcePaths(root);
  const committedPaths = execFileSync("git", ["ls-tree", "-r", "--name-only", "-z", commit],
    { cwd: root, encoding: "utf8" }).split("\0").filter(path => path && !isGenerated(path) && (
      ROOT_FILES.includes(path) || isContractPath(path) || path.startsWith(UI_SOURCE + "/") || ROOT_DIRECTORIES.some(directory => path.startsWith(directory + "/"))
      || (!path.includes("/") && path.endsWith(".html"))
    )).sort();
  if (JSON.stringify(sourcePaths) !== JSON.stringify(committedPaths)) throw new Error("artifact source input set mismatch");

  // Compare the bytes themselves, not Git's working-tree status/cache. A forged
  // archive and sidecars can agree internally while disagreeing with the commit.
  const source = readCommittedBlobs(root, commit, sourcePaths);
  await Promise.all(sourcePaths.map(async (path) => {
    const committed = source.get(path);
    const sourcePath = join(root, path);
    if (!(await lstat(sourcePath)).isFile() || !(await readFile(sourcePath)).equals(committed)) {
      throw new Error(`artifact source input mismatch: ${path}`);
    }
  }));
  for (const [path, bytes] of await uiAssets(async path => source.get(path))) {
    source.set(path, bytes);
    paths.push(path);
  }
  paths.sort();
  source.set(GENERATED_PATH, await generatedShell(async path => source.get(path)));
  const expected = await assembleArtifact(commit, paths, sourceContracts, async (path) => source.get(path));
  if (!archive.equals(expected.archive)) throw new Error("artifact does not match committed source");
  return expected;
}

export async function runCli(root, args = process.argv.slice(2)) {
  const outDir = join(root, "dist");
  const command = args[0] || "build";
  if (command === "build") {
    const result = await buildArtifact({ root, outDir, commit: process.env.DOCTORCRE_SOURCE_COMMIT || sourceCommit(root) });
    console.log(JSON.stringify({ staticAssets: assetBudget(result.manifest.files.length) }));
    console.log(`built doctorcre-app.tar: ${result.manifest.files.length} files, sha256:${result.archiveSha256}`);
    return;
  }
  if (command === "verify" || command === "prepare-deployment") {
    if (!(await lstat(outDir)).isDirectory()) throw new Error("artifact output must be a directory, never a symlink");
    for (const name of ["doctorcre-app.tar", "doctorcre-app.tar.sha256", "doctorcre-app.manifest.json"]) {
      if (!(await lstat(join(outDir, name))).isFile()) throw new Error("artifact handoff must contain regular files");
    }
    const archive = await readFile(join(outDir, "doctorcre-app.tar"));
    const sidecar = await readFile(join(outDir, "doctorcre-app.tar.sha256"), "utf8");
    const match = sidecar.match(/^([0-9a-f]{64})  doctorcre-app\.tar\n?$/);
    if (!match) throw new Error("artifact digest sidecar is invalid");
    const result = await verifyArtifact(archive, match[1]);
    const expected = await verifyCommittedSource(root, archive, result);
    if (!(await readFile(join(outDir, "doctorcre-app.manifest.json"))).equals(expected.manifestContent)) {
      throw new Error("published manifest mismatch");
    }
    if (command === "prepare-deployment") {
      // Use the reconstructed, committed source bytes, never a restored dist/site.
      const siteDir = join(outDir, "site");
      await rm(siteDir, { recursive: true, force: true });
      await mkdir(siteDir, { recursive: true });
      await writeFile(join(siteDir, "artifact-manifest.json"), expected.manifestContent);
      for (const [path, bytes] of expected.files) {
        await mkdir(dirname(join(siteDir, path)), { recursive: true });
        await writeFile(join(siteDir, path), bytes);
      }
    }
    console.log(`verified doctorcre-app.tar: ${result.fileCount} files, sha256:${result.archiveSha256}`);
    return;
  }
  throw new Error(`unknown artifact command: ${command}`);
}
