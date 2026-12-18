# Releasing

This repository is the public download page for Job Finder. It holds:

- the unpacked Chrome extensions in [`extensions/`](extensions), copied from the source project
- the end-user [README](README.md)
- the release tool [`tools/release.mjs`](tools/release.mjs)

The installers are **not** committed. At 140–200 MB each they are over GitHub's 100 MB file
limit, so they are uploaded as files of a GitHub release. Release files can be up to 2 GB.

Don't edit `extensions/` by hand. Each release replaces it with a fresh copy from the source.

## Setup (once)

1. Create an **empty public repository** on GitHub, with no README, license or .gitignore.
2. In this folder:
   ```
   git remote add origin https://github.com/<owner>/<repo>.git
   ```
3. Node.js 22.2 or newer. The tool has no npm dependencies.
4. The source project sits next to this folder, at `../generator5` (`sourceDir` in
   [release.config.json](release.config.json)).

GitHub access: the tool uses `GITHUB_TOKEN` or `GH_TOKEN` if set, otherwise the GitHub CLI's
login, otherwise the credential Git already has for github.com (Git Credential Manager). The token
needs access to this repository (contents: write) and to the source repository (actions: read, and
write for `--build-mac`; contents: read).

## Make a release

1. In the source project: bump the versions (`desktop-app/package.json`, each extension's
   `manifest.json`), commit and push.
2. Build the Windows installers: `cd desktop-app && npm run dist`. Or pass `--build-win` below.
3. Try it without publishing:
   ```
   npm run release:dry
   ```
   This copies the extensions, runs the checks, makes the zips in `out/` and updates the download
   table in `README.md`. Look at `git diff` to see what will change.
4. Publish:
   ```
   npm run release -- --build-mac
   ```
   This commits and pushes this repository, creates the release `v<app version>` and uploads every
   file.

| Option | |
|---|---|
| `--dry-run` | Everything except commit, push and release. |
| `--build-win` | Run `npm run dist` in the source's `desktop-app` first (Windows only). |
| `--build-mac` | Start the source repository's **Build Mac installer** workflow on the current source branch and wait for it (about 10–15 min). The branch must be pushed. Without this option, the latest successful run built from the same app version is used. Its artifacts expire after 90 days. |
| `--no-mac` | Release without the Mac installers. |
| `--no-mouse-server` | Release without `Mouse-Server-Setup-*.exe`. |
| `--tag <tag>` | Another tag than `v<app version>`, e.g. `v2.0.0-ext.1` for an extensions-only release. |
| `--replace` | The tag's release exists already: delete the release and its tag, and publish again. |
| `--notes <text>` | Text at the top of the release notes. |
| `--draft` | Create a draft release. Publish it on GitHub yourself. |
| `--allow-secrets` | Publish even when the secret check finds something. |

## Automatic releases (GitHub Actions)

The source project's **Release** workflow (`generator5/.github/workflows/release.yml`) releases
by itself when a version bump reaches the source's `main` branch. Everything runs on GitHub, so
no local computer is needed. [`tools/ci-plan.mjs`](tools/ci-plan.mjs) compares the source's versions with the files of
this repository's latest release, and the workflow then:

| What is new | Release | Installers |
|---|---|---|
| Job Finder version (`desktop-app/package.json`) | `v<version>` | built on Windows and Mac runners |
| Only an extension or the Mouse server | `v<version>-ext.<n>` | reused from the latest release; a new Mouse server version is built |
| Nothing | none | – |

It then runs `tools/release.mjs` with the same checks as a release made by hand, pushes the
README and `extensions/` to this repository's `dev` branch, and checks the published release.

- **Setup (once):** create a fine-grained token for this repository only, with
  *Contents: Read and write*. Add it to the source repository as the Actions secret
  `RELEASE_TOKEN`. The organization that owns this repository must allow fine-grained tokens.
  Otherwise use a classic token with the `repo` scope.
- **Release notes** are the subjects of the new source commits. To write them yourself, run the
  workflow by hand: Actions → Release → Run workflow.
- **A release that failed half-way:** run the workflow by hand with *replace* ticked. It rebuilds
  and releases the current Job Finder version again.
- The README on `main` changes when `dev` is merged into `main` here, as before.

The steps below make a release from this computer instead.

## What the tool checks

- The source's shared extension files are in sync (`scripts/sync-shared.mjs --check`).
- The installers for the current app version exist. It warns if they are older than the
  source's latest commit.
- **Secret check**: every text file of the copied extensions is scanned for API keys, tokens,
  private keys and hard-coded passwords. Any finding stops the release. Everything in
  `extensions/` becomes public, so fix the source instead of using `--allow-secrets`.
- The release tag doesn't exist yet (unless `--replace`).

## Files

```
README.md               the public page; the tool rewrites only the block between
                        <!-- release:downloads --> and <!-- /release:downloads -->
RELEASING.md            this file
release.config.json     source folder, branch, which parts to release
extensions/             the unpacked extensions (written by the tool)
tools/release.mjs       the release tool
tools/ci-plan.mjs       decides what the source's Release workflow releases (tag, builds, reuse)
tools/lib/zip.mjs       zip writer/reader (for the extension zips and the Mac artifacts)
tools/lib/github.mjs    GitHub API client and token lookup
out/                    built zips and the downloaded Mac installers (git-ignored)
```
