#!/usr/bin/env node
// Decides what the source project's Release workflow (generator5/.github/workflows/release.yml)
// releases, from the versions in the source and the files of this repository's latest release:
//
//   Job Finder version not released yet         → tag v<app>, build the Windows and Mac installers
//   same app, new extension or Mouse server     → tag v<app>-ext.<n>, reuse the latest installers
//   nothing new                                 → no release
//
// The Mouse server installer is built only when its version isn't in the latest release.
// Prints the decision; on GitHub Actions also writes it to $GITHUB_OUTPUT and the job summary.
//
//   node tools/ci-plan.mjs [--replace]
//
// --replace: release the current Job Finder version again with fresh builds (for a release that
// failed half-way). release.mjs then deletes the old release and its tag first.
import { existsSync, readFileSync, appendFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { GitHub, findToken, parseRepo } from "./lib/github.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPLACE = process.argv.includes("--replace");

function fail(message) {
  console.error(`\n✖ ${message}`);
  process.exit(1);
}
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

// Source versions
const config = readJson(path.join(ROOT, "release.config.json"));
const SRC = path.resolve(ROOT, config.sourceDir);
if (!existsSync(path.join(SRC, "desktop-app", "package.json"))) fail(`No Job Finder source at ${SRC}.`);
const appVersion = readJson(path.join(SRC, "desktop-app", "package.json")).version;
const extensions = config.extensions.map((e) => {
  const manifest = readJson(path.join(SRC, e.from, "manifest.json"));
  return { ...e, name: manifest.name, version: manifest.version };
});
let mouseVersion = null;
if (config.includeMouseServer) {
  const file = path.join(SRC, "mouse-server", "mouse_server.py");
  const m = existsSync(file) && /^__version__ = "([^"]+)"/m.exec(readFileSync(file, "utf8"));
  if (!m) fail(`No __version__ in ${file}.`);
  mouseVersion = m[1];
}

// This repository's releases
const remote = spawnSync("git", ["remote", "get-url", "origin"], { cwd: ROOT, encoding: "utf8" });
const publicRepo = parseRepo(remote.stdout);
if (!publicRepo) fail("This repository has no GitHub remote.");
if (process.env.GITHUB_ACTIONS && !process.env.GITHUB_TOKEN) {
  fail("GITHUB_TOKEN is empty. Add the RELEASE_TOKEN secret to the source repository (see RELEASING.md).");
}
const found = findToken();
if (!found) fail("No GitHub token found. Set GITHUB_TOKEN.");
const api = new GitHub(found.token);

const releases = await api.req("GET", `/repos/${publicRepo}/releases?per_page=100`);
const latest = await api.req("GET", `/repos/${publicRepo}/releases/latest`, null, { allow404: true });
const inLatest = (name) => !!latest?.assets.some((a) => a.name === name && a.state === "uploaded");

const appTag = `v${appVersion}`;
const appReleased = releases.some((r) => r.tag_name === appTag);
const mouseFile = mouseVersion ? `Mouse-Server-Setup-${mouseVersion}.exe` : "";
const buildMouse = !!mouseFile && !inLatest(mouseFile);
const newExtensions = extensions.filter((e) => !inLatest(`${e.asset}-${e.version}.zip`));

const plan = {
  release: true,
  tag: appTag,
  build_app: true,
  build_mouse: buildMouse,
  replace: false,
  reuse_tag: latest?.tag_name || "",
  mouse_file: mouseFile,
  reason: "",
};

if (REPLACE) {
  plan.replace = appReleased;
  plan.reason = `Job Finder ${appVersion} released again with fresh builds (--replace).`;
} else if (!appReleased) {
  plan.reason = `Job Finder ${appVersion} is not released yet.`;
} else if (!newExtensions.length && !buildMouse) {
  plan.release = false;
  plan.reason = `Nothing new: Job Finder ${appVersion} and every extension${mouseFile ? " and the Mouse server" : ""} are in ${latest?.tag_name}.`;
} else {
  // Extensions-only release: the latest release must have this app version's installers to reuse.
  const installers = [`Job-Finder-Setup-${appVersion}.exe`, `Job-Finder-${appVersion}-mac-arm64.dmg`, `Job-Finder-${appVersion}-mac-x64.dmg`];
  if (config.includePortable) installers.push(`Job-Finder-${appVersion}-portable.exe`);
  const missing = installers.filter((f) => !inLatest(f));
  if (missing.length) {
    fail(
      `The latest release (${latest?.tag_name || "none"}) doesn't have ${missing.join(", ")} to reuse.\n` +
        `  Bump the Job Finder version, or run the Release workflow by hand with "replace" ticked.`
    );
  }
  const n = Math.max(0, ...releases.map((r) => Number(new RegExp(`^v${appVersion.replace(/\./g, "\\.")}-ext\\.(\\d+)$`).exec(r.tag_name)?.[1] || 0)));
  plan.tag = `${appTag}-ext.${n + 1}`;
  plan.build_app = false;
  const parts = newExtensions.map((e) => `${e.name} ${e.version}`);
  if (buildMouse) parts.push(`Mouse server ${mouseVersion}`);
  plan.reason = `New since ${latest.tag_name}: ${parts.join(", ")}. Job Finder ${appVersion} installers reused.`;
}

console.log(`Job Finder ${appVersion}; ${extensions.map((e) => `${e.name} ${e.version}`).join("; ")}${mouseVersion ? `; Mouse server ${mouseVersion}` : ""}`);
console.log(`Latest release: ${latest?.tag_name || "none"}`);
console.log(plan.reason);
for (const [k, v] of Object.entries(plan)) if (k !== "reason") console.log(`  ${k} = ${v}`);

if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(plan).map(([k, v]) => `${k}=${v}\n`).join(""));
}
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `### ${plan.release ? `Release ${plan.tag}` : "No release"}\n\n${plan.reason}\n\n` +
      `| Part | Version |\n|---|---|\n| Job Finder | ${appVersion} |\n` +
      extensions.map((e) => `| ${e.name} | ${e.version} |\n`).join("") +
      (mouseVersion ? `| Mouse server | ${mouseVersion} |\n` : "")
  );
}
