#!/usr/bin/env node
// Publishes a Job Finder release to this (public) repository:
//   1. reads the versions from the source project (release.config.json → sourceDir)
//   2. collects the installers: Windows from desktop-app/dist, Mac from the source repository's
//      "Build Mac installer" GitHub Actions run (or desktop-app/dist when built on a Mac),
//      the Mouse server from mouse-server/dist
//   3. copies the Chrome extensions into extensions/, checks them for secrets, zips them
//   4. updates the download table in README.md
//   5. commits and pushes this repository, then creates the GitHub release with every file
//
// Run `node tools/release.mjs --help` for the options. See RELEASING.md.
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, statSync, cpSync, readdirSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { zipDirectory, readZip, listFiles } from "./lib/zip.mjs";
import { GitHub, findToken, parseRepo } from "./lib/github.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "out");

const USAGE = `Usage: node tools/release.mjs [options]

  --dry-run           Do everything locally (copy, check, zip, README) but don't commit,
                      push or create the release. Review the result, then run without it.
  --tag <tag>         Release tag (default: v<Job Finder version>, e.g. v2.0.0).
  --replace           The tag's release exists already: delete it and publish it again.
  --notes <text>      Text to put at the top of the release notes.
  --draft             Create the release as a draft (publish it on GitHub yourself).
  --build-win         Build the Windows installers first (npm run dist in desktop-app).
  --build-mac         Start a new "Build Mac installer" run on GitHub and wait for it
                      (otherwise the latest successful run for this version is used).
  --no-mac            Release without the Mac installers.
  --no-mouse-server   Release without the Mouse server installer.
  --allow-secrets     Publish even if the secret check finds something (not recommended).
  --help              Show this help.`;

// ---------------------------------------------------------------------------------------------
// Options

const FLAGS = ["--dry-run", "--replace", "--draft", "--build-win", "--build-mac", "--no-mac", "--no-mouse-server", "--allow-secrets", "--help"];
const VALUES = ["--tag", "--notes"];
const args = process.argv.slice(2);
const opts = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (FLAGS.includes(a)) opts[a] = true;
  else if (VALUES.includes(a) && i + 1 < args.length) opts[a] = args[++i];
  else fail(`Unknown option: ${a}\n\n${USAGE}`);
}
if (opts["--help"]) {
  console.log(USAGE);
  process.exit(0);
}
const DRY = !!opts["--dry-run"];

// ---------------------------------------------------------------------------------------------
// Helpers

function fail(message) {
  console.error(`\n✖ ${message}`);
  process.exit(1);
}
const warnings = [];
function warn(message) {
  warnings.push(message);
  console.warn(`  ! ${message}`);
}
function step(title) {
  console.log(`\n▸ ${title}`);
}
function info(message) {
  console.log(`  ${message}`);
}

function run(cmd, cmdArgs, { cwd = ROOT, inherit = false, allowFail = false, shell = false } = {}) {
  const r = spawnSync(cmd, cmdArgs, { cwd, encoding: "utf8", stdio: inherit ? "inherit" : "pipe", shell });
  if (r.error) fail(`Could not run ${cmd}: ${r.error.message}`);
  if (r.status !== 0 && !allowFail) fail(`${cmd} ${cmdArgs.join(" ")} failed (exit ${r.status}).\n${r.stderr || r.stdout || ""}`);
  return r;
}
const git = (cwd, ...a) => run("git", a, { cwd }).stdout.trim();
const gitTry = (cwd, ...a) => {
  const r = run("git", a, { cwd, allowFail: true });
  return r.status === 0 ? r.stdout.trim() : null;
};

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const mb = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function compareVersions(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

let gh = null;
function github() {
  if (gh) return gh;
  const found = findToken();
  if (!found) {
    fail(
      "No GitHub token found. Sign in to GitHub with Git once (git push asks for it), or set\n" +
        "  GITHUB_TOKEN to a token with access to both repositories (contents + actions: read/write)."
    );
  }
  info(`GitHub token from ${found.from}`);
  gh = new GitHub(found.token);
  return gh;
}

// ---------------------------------------------------------------------------------------------
// 1. Source project

const config = readJson(path.join(ROOT, "release.config.json"));
const SRC = path.resolve(ROOT, config.sourceDir);

step(`Source: ${SRC}`);
if (!existsSync(path.join(SRC, "desktop-app", "package.json"))) {
  fail(`No Job Finder source at ${SRC}. Set "sourceDir" in release.config.json.`);
}
const appVersion = readJson(path.join(SRC, "desktop-app", "package.json")).version;
const extensions = config.extensions.map((e) => {
  const dir = path.join(SRC, e.from);
  const manifestPath = path.join(dir, "manifest.json");
  if (!existsSync(manifestPath)) fail(`No extension at ${dir}`);
  const manifest = readJson(manifestPath);
  return { ...e, dir, name: manifest.name, version: manifest.version };
});
const sourceRepo = parseRepo(gitTry(SRC, "remote", "get-url", "origin"));
const sourceHead = git(SRC, "rev-parse", "HEAD");
const sourceBranch = git(SRC, "rev-parse", "--abbrev-ref", "HEAD");
const sourceCommitTime = Number(git(SRC, "log", "-1", "--format=%ct")) * 1000;
const tag = opts["--tag"] || `v${appVersion}`;

info(`Job Finder ${appVersion}  (branch ${sourceBranch}, ${sourceHead.slice(0, 7)}${sourceRepo ? `, ${sourceRepo}` : ""})`);
for (const e of extensions) info(`${e.name} ${e.version}`);
info(`Release tag: ${tag}`);

if (git(SRC, "status", "--porcelain")) warn("The source project has uncommitted changes: they go into the extensions as they are now.");

const syncScript = path.join(SRC, "scripts", "sync-shared.mjs");
if (existsSync(syncScript)) {
  const r = run(process.execPath, [syncScript, "--check"], { cwd: SRC, allowFail: true });
  if (r.status !== 0) fail(`The shared extension files are out of sync. In ${SRC} run: node scripts/sync-shared.mjs\n${r.stdout}${r.stderr}`);
  info("Shared extension files are in sync.");
}

// ---------------------------------------------------------------------------------------------
// 2. Installers

/** Files to upload: { name, path, size, what, version }. */
const assets = [];
function addAsset(file, what, version) {
  assets.push({ name: path.basename(file), path: file, size: statSync(file).size, what, version });
  info(`${path.basename(file)}  ${mb(statSync(file).size)}`);
}

const DIST = path.join(SRC, "desktop-app", "dist");

step("Windows installers");
if (opts["--build-win"]) {
  if (process.platform !== "win32") fail("--build-win needs Windows.");
  run("npm run dist", [], { cwd: path.join(SRC, "desktop-app"), inherit: true, shell: true });
}
{
  const wanted = [[`Job-Finder-Setup-${appVersion}.exe`, "Windows 10 / 11 — installer (recommended)"]];
  if (config.includePortable) wanted.push([`Job-Finder-${appVersion}-portable.exe`, "Windows 10 / 11 — portable, no install"]);
  const missing = wanted.filter(([f]) => !existsSync(path.join(DIST, f))).map(([f]) => f);
  if (missing.length) fail(`Not built yet: ${missing.join(", ")}\n  Build with: cd "${path.join(SRC, "desktop-app")}" && npm run dist   (or pass --build-win)`);
  for (const [f, what] of wanted) {
    const p = path.join(DIST, f);
    if (statSync(p).mtimeMs < sourceCommitTime) warn(`${f} was built before the source's latest commit. Rebuild with --build-win if the app changed.`);
    addAsset(p, what, appVersion);
  }
}

step("Mac installers");
const MAC = [
  ["arm64", "Mac with Apple chip (M1, M2, M3, M4…)"],
  ["x64", "Mac with Intel chip"],
];
const macName = (arch) => `Job-Finder-${appVersion}-mac-${arch}.dmg`;
const MAC_CACHE = path.join(OUT, "mac");

async function versionAt(sha) {
  const file = await github().req("GET", `/repos/${sourceRepo}/contents/desktop-app/package.json?ref=${sha}`, null, { allow404: true });
  if (!file?.content) return null;
  return JSON.parse(Buffer.from(file.content, "base64").toString("utf8")).version;
}

async function findMacRun() {
  const { workflow_runs: runs = [] } = await github().req("GET", `/repos/${sourceRepo}/actions/workflows/${config.macWorkflow}/runs?status=success&per_page=30`);
  const versions = new Map();
  for (const r of runs) {
    if (!versions.has(r.head_sha)) versions.set(r.head_sha, await versionAt(r.head_sha));
    if (versions.get(r.head_sha) === appVersion) return r;
  }
  return null;
}

async function startMacBuild() {
  const branch = await github().req("GET", `/repos/${sourceRepo}/branches/${encodeURIComponent(sourceBranch)}`, null, { allow404: true });
  if (!branch) fail(`The source branch "${sourceBranch}" is not on GitHub. Push it first.`);
  if (branch.commit.sha !== sourceHead) fail(`The source branch "${sourceBranch}" on GitHub is not at your local commit. Push it first, so the Mac build has the same code.`);
  const started = Date.now();
  await github().req("POST", `/repos/${sourceRepo}/actions/workflows/${config.macWorkflow}/dispatches`, { ref: sourceBranch });
  info(`Started "Build Mac installer" on ${sourceRepo} (${sourceBranch}). It takes about 10–15 minutes.`);

  let ghRun = null;
  for (let i = 0; i < 24 && !ghRun; i++) {
    await sleep(5000);
    const { workflow_runs: runs = [] } = await github().req("GET", `/repos/${sourceRepo}/actions/workflows/${config.macWorkflow}/runs?event=workflow_dispatch&per_page=10`);
    ghRun = runs.find((r) => r.head_sha === sourceHead && Date.parse(r.created_at) >= started - 60_000);
  }
  if (!ghRun) fail("The Mac build did not show up on GitHub Actions. Check the Actions tab of the source repository.");
  info(`Run: ${ghRun.html_url}`);

  const deadline = Date.now() + 90 * 60_000;
  let last = "";
  while (ghRun.status !== "completed") {
    if (Date.now() > deadline) fail(`The Mac build is still running after 90 minutes: ${ghRun.html_url}`);
    await sleep(30_000);
    ghRun = await github().req("GET", `/repos/${sourceRepo}/actions/runs/${ghRun.id}`);
    if (ghRun.status !== last) info(`… ${(last = ghRun.status)}`);
  }
  if (ghRun.conclusion !== "success") fail(`The Mac build ended with "${ghRun.conclusion}": ${ghRun.html_url}`);
  return ghRun;
}

async function downloadMac(ghRun) {
  const { artifacts = [] } = await github().req("GET", `/repos/${sourceRepo}/actions/runs/${ghRun.id}/artifacts?per_page=100`);
  const macArtifacts = artifacts.filter((a) => a.name.startsWith("Job-Finder-mac"));
  if (!macArtifacts.length) fail(`The run has no Mac artifacts: ${ghRun.html_url}`);
  mkdirSync(MAC_CACHE, { recursive: true });
  for (const a of macArtifacts) {
    if (a.expired) fail(`The artifacts of ${ghRun.html_url} have expired. Pass --build-mac to build again.`);
    info(`Downloading ${a.name} (${mb(a.size_in_bytes)})…`);
    let zip;
    try {
      zip = await github().download(a.archive_download_url);
    } catch (err) {
      fail(
        `Could not download ${a.name}: ${err.cause?.message || err.message}\n` +
          `  Download the artifacts yourself from ${ghRun.html_url} (Artifacts, at the bottom), unzip them\n` +
          `  and put the .dmg files in ${MAC_CACHE}, then run the release again.`
      );
    }
    for (const entry of readZip(zip)) {
      if (entry.name.endsWith(".dmg")) writeFileSync(path.join(MAC_CACHE, path.basename(entry.name)), entry.data);
    }
  }
}

if (opts["--no-mac"]) {
  info("Skipped (--no-mac).");
} else {
  if (opts["--build-mac"]) rmSync(MAC_CACHE, { recursive: true, force: true });
  const locate = (arch) => [DIST, MAC_CACHE].map((d) => path.join(d, macName(arch))).find((p) => existsSync(p));
  if (MAC.some(([arch]) => !locate(arch))) {
    if (!sourceRepo) fail("The source project has no GitHub remote, so the Mac installers can't be fetched. Pass --no-mac.");
    let ghRun = opts["--build-mac"] ? await startMacBuild() : await findMacRun();
    if (!ghRun) {
      fail(
        `No successful "Build Mac installer" run for Job Finder ${appVersion} on ${sourceRepo}.\n` +
          "  Pass --build-mac to start one and wait for it, or --no-mac to release without the Mac installers."
      );
    }
    info(`From ${ghRun.html_url}`);
    if (ghRun.head_sha !== sourceHead) {
      warn(
        `The Mac installers were built on ${ghRun.created_at.slice(0, 10)} from ${ghRun.head_branch} ${ghRun.head_sha.slice(0, 7)}, ` +
          `not from your current commit ${sourceHead.slice(0, 7)}. Pass --build-mac if the app changed since.`
      );
    }
    await downloadMac(ghRun);
  }
  for (const [arch, what] of MAC) {
    const p = locate(arch);
    if (!p) fail(`${macName(arch)} is missing after the download. Is the version in the Mac build ${appVersion}?`);
    addAsset(p, what, appVersion);
  }
}

step("Mouse server installer");
let mouseVersion = null;
if (opts["--no-mouse-server"] || !config.includeMouseServer) {
  info("Skipped.");
} else {
  const dir = path.join(SRC, "mouse-server", "dist");
  const found = (existsSync(dir) ? readdirSync(dir) : [])
    .map((f) => ({ f, m: /^Mouse-Server-Setup-(\d+(?:\.\d+)*)\.exe$/.exec(f) }))
    .filter((x) => x.m)
    .sort((a, b) => compareVersions(b.m[1], a.m[1]));
  if (!found.length) {
    warn("No Mouse-Server-Setup-*.exe in mouse-server/dist: released without it (build it with python build.py).");
  } else {
    mouseVersion = found[0].m[1];
    addAsset(path.join(dir, found[0].f), "Windows — optional, real mouse clicks for Site Bidder", mouseVersion);
  }
}

// ---------------------------------------------------------------------------------------------
// 3. Extensions

step("Chrome extensions");
const SKIP = new Set([".DS_Store", "Thumbs.db", "desktop.ini", "node_modules", ".git"]);
const EXT_DIR = path.join(ROOT, "extensions");
mkdirSync(EXT_DIR, { recursive: true });
mkdirSync(OUT, { recursive: true });

for (const e of extensions) {
  const dest = path.join(EXT_DIR, e.slug);
  rmSync(dest, { recursive: true, force: true });
  cpSync(e.dir, dest, {
    recursive: true,
    filter: (src) => !SKIP.has(path.basename(src)) && !path.basename(src).endsWith(".map"),
  });
  e.dest = dest;
  const zipPath = path.join(OUT, `${e.asset}-${e.version}.zip`);
  writeFileSync(zipPath, zipDirectory(dest, e.slug));
  addAsset(zipPath, `Chrome extension — ${e.name}`, e.version);
}
// Folders of extensions no longer in the config.
for (const d of readdirSync(EXT_DIR)) {
  if (!extensions.some((e) => e.slug === d)) rmSync(path.join(EXT_DIR, d), { recursive: true, force: true });
}

step("Secret check");
{
  const PATTERNS = [
    [/sk-(?:proj-)?[A-Za-z0-9_-]{20,}/, "OpenAI key"],
    [/gh[pousr]_[A-Za-z0-9]{30,}/, "GitHub token"],
    [/AIza[0-9A-Za-z_-]{30,}/, "Google API key"],
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key"],
    [/xox[abpr]-[A-Za-z0-9-]{10,}/, "Slack token"],
    [/client_secret["']?\s*[:=]\s*["'][^"']{8,}/i, "OAuth client secret"],
    [/(?:password|passwd|secret|api_?key|access_?key|auth_?token)\w*["']?\s*[:=]\s*["'][^"'\s]{6,}["']/i, "hard-coded password or key"],
  ];
  const TEXT = /\.(js|mjs|cjs|json|html|css|md|txt)$/i;
  const findings = [];
  for (const e of extensions) {
    for (const rel of listFiles(e.dest)) {
      if (!TEXT.test(rel)) continue;
      const lines = readFileSync(path.join(e.dest, rel), "utf8").split(/\r?\n/);
      lines.forEach((line, i) => {
        for (const [re, what] of PATTERNS) {
          if (re.test(line)) findings.push(`extensions/${e.slug}/${rel}:${i + 1}  ${what}\n      ${line.trim().slice(0, 140)}`);
        }
      });
    }
  }
  if (!findings.length) info("Nothing found.");
  else {
    console.log(findings.map((f) => `  ✖ ${f}`).join("\n"));
    if (opts["--allow-secrets"]) warn(`${findings.length} possible secret(s) published anyway (--allow-secrets).`);
    else fail(`${findings.length} possible secret(s) in the extensions. Move them out of the source, or pass --allow-secrets if they are safe to publish.`);
  }
}

// ---------------------------------------------------------------------------------------------
// 4. README

step("README.md");
const publicRepo = parseRepo(gitTry(ROOT, "remote", "get-url", "origin"));
if (!publicRepo) {
  if (!DRY) fail('This folder has no GitHub remote. Create the repository on GitHub, then: git remote add origin https://github.com/<owner>/<repo>.git');
  warn("No GitHub remote yet: README links use OWNER/REPO.");
}
const repoUrl = `https://github.com/${publicRepo || "OWNER/REPO"}`;
const downloadUrl = (name) => `${repoUrl}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;
const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

const downloads = [
  `**Latest release: [${tag}](${repoUrl}/releases/tag/${encodeURIComponent(tag)})** — ${today}`,
  "",
  "| Download | For | Version |",
  "|---|---|---|",
  ...assets.map((a) => `| [${a.name}](${downloadUrl(a.name)}) | ${a.what} | ${a.version} |`),
].join("\n");

{
  const readmePath = path.join(ROOT, "README.md");
  const readme = readFileSync(readmePath, "utf8");
  const re = /(<!-- release:downloads -->)[\s\S]*?(<!-- \/release:downloads -->)/;
  if (!re.test(readme)) fail("README.md has no <!-- release:downloads --> … <!-- /release:downloads --> block.");
  writeFileSync(readmePath, readme.replace(re, (_, a, b) => `${a}\n${downloads}\n${b}`));
  info("Download table updated.");
}

const notes = [
  opts["--notes"] ? `${opts["--notes"]}\n` : "",
  "| Part | Version |",
  "|---|---|",
  `| Job Finder app (Windows${opts["--no-mac"] ? "" : ", Mac"}) | ${appVersion} |`,
  ...extensions.map((e) => `| ${e.name} (Chrome extension) | ${e.version} |`),
  ...(mouseVersion ? [`| Mouse server (optional, Windows) | ${mouseVersion} |`] : []),
  "",
  `How to install and update: see the [README](${repoUrl}#readme).`,
  "",
  "Updating the extensions: unzip the new version into the **same folder** as before, then click ↻ (Reload) on each extension in `chrome://extensions`.",
].join("\n");

// ---------------------------------------------------------------------------------------------
// 5. Commit, push, release

if (DRY) {
  step("Dry run: nothing committed, pushed or released");
  info(`Extensions copied to ${EXT_DIR}, zips in ${OUT}, README.md updated.`);
  info(`Release ${tag} would upload ${assets.length} files (${mb(assets.reduce((s, a) => s + a.size, 0))}):`);
  for (const a of assets) info(`  ${a.name}`);
  if (warnings.length) console.log(`\n${warnings.length} warning(s) above.`);
  process.exit(0);
}

step(`Commit and push (${publicRepo})`);
// symbolic-ref, not rev-parse: it also works before the repository's first commit.
const branch = gitTry(ROOT, "symbolic-ref", "--short", "HEAD") || "(detached)";
if (branch !== config.branch) fail(`This repository is on branch "${branch}"; releases are made from "${config.branch}".`);
git(ROOT, "add", "-A");
if (run("git", ["diff", "--cached", "--quiet"], { allowFail: true }).status !== 0) {
  git(ROOT, "commit", "-m", `Release ${tag}`);
  info(`Committed "Release ${tag}".`);
} else info("Nothing changed in the repository.");
run("git", ["push", "-u", "origin", `HEAD:${config.branch}`], { inherit: true });
const commit = git(ROOT, "rev-parse", "HEAD");

step(`GitHub release ${tag}`);
const api = github();
let release = await api.req("GET", `/repos/${publicRepo}/releases/tags/${encodeURIComponent(tag)}`, null, { allow404: true });
if (!release) {
  // A draft release isn't found by tag: look in the list too.
  const list = await api.req("GET", `/repos/${publicRepo}/releases?per_page=50`);
  release = list.find((r) => r.tag_name === tag) || null;
}
if (release) {
  if (!opts["--replace"]) fail(`Release ${tag} exists already: ${release.html_url}\n  Pass --replace to publish it again, or --tag for another tag.`);
  await api.req("DELETE", `/repos/${publicRepo}/releases/${release.id}`);
  await api.req("DELETE", `/repos/${publicRepo}/git/refs/tags/${encodeURIComponent(tag)}`, null, { allow404: true });
  info("Deleted the old release and its tag.");
}
release = await api.req("POST", `/repos/${publicRepo}/releases`, {
  tag_name: tag,
  target_commitish: commit,
  name: `Job Finder ${appVersion}`,
  body: notes,
  draft: !!opts["--draft"],
  make_latest: opts["--draft"] ? undefined : "true",
});

const uploadBase = release.upload_url.replace(/\{.*\}$/, "");
for (const a of assets) {
  const data = readFileSync(a.path);
  for (let attempt = 1; ; attempt++) {
    const started = Date.now();
    process.stdout.write(`  Uploading ${a.name} (${mb(a.size)})… `);
    try {
      await api.req("POST", `${uploadBase}?name=${encodeURIComponent(a.name)}`, data, {
        headers: { "content-type": "application/octet-stream" },
      });
      console.log(`done in ${Math.round((Date.now() - started) / 1000)} s`);
      break;
    } catch (err) {
      console.log("failed");
      if (attempt >= 3) fail(`Upload of ${a.name} failed: ${err.message}\n  Run again with --replace.`);
      console.log(`  ${err.message}\n  Trying again…`);
      // A failed upload can leave a broken asset with the same name behind.
      const current = await api.req("GET", `/repos/${publicRepo}/releases/${release.id}/assets?per_page=100`);
      const broken = current.find((x) => x.name === a.name);
      if (broken) await api.req("DELETE", `/repos/${publicRepo}/releases/assets/${broken.id}`);
    }
  }
}

console.log(`\n✔ Released ${tag}${opts["--draft"] ? " as a draft" : ""}: ${release.html_url}`);
if (warnings.length) console.log(`${warnings.length} warning(s) above.`);
