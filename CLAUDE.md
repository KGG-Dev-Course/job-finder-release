# job-finder-release

Public download page for Job Finder: the README, the unpacked Chrome extensions in `extensions/`,
and `tools/release.mjs`, which publishes a GitHub release with the installers and extension zips.
The source project is `../generator5` (`sourceDir` in `release.config.json`). Add it to the
session (`/add-dir ../generator5`) before changing anything there. RELEASING.md has every option.

Don't edit `extensions/` or the README's `<!-- release:downloads -->` block by hand: the release
tool rewrites both. The rest of the README is ordinary text.

## Making a release

When asked to release (e.g. "release 2.0.2: fixed Workday sign-in"):

1. **Source project** (`../generator5`):
   - Check that the work is committed (`git status`). Ask before committing someone's unfinished changes.
   - Bump the versions that changed. If the user didn't give them, propose them and ask:
     - Job Finder app: `desktop-app/package.json` and the first two `"version"` fields of `desktop-app/package-lock.json`
     - Site Bidder: `site-extension/manifest.json`
     - Job Link Scraper: `link-scraper/manifest.json`
     - Mail Box: `mail-extension/manifest.json`
   - Run `node scripts/sync-shared.mjs` (the extensions share files; the release stops when they differ).
   - Commit (e.g. "Job Finder 2.0.2, Site Bidder 1.25.2: <what changed>") and push the current
     branch. The Mac build runs on GitHub from the pushed branch.
2. **Dry run** in this folder. It is slow (Windows build ~5 min, Mac build 10–15 min on GitHub), so run it in the background:
   - App changed: `node tools/release.mjs --dry-run --build-win --build-mac`
   - Only extensions changed (app version unchanged): `node tools/release.mjs --dry-run --tag v<app version>-ext.<n>`,
     with no build options. The existing installers are reused. Don't use `--no-mac`: the README's
     download table lists only the latest release's files, so the Mac rows would disappear.
3. **Show the user** the files, their versions and any warnings, and ask before publishing.
   Publishing is public. Never publish without the user's yes.
4. **Publish** with the same tag options as the dry run, without the build options. The files the
   dry run built and downloaded are reused. Add `--notes "<what changed>"` for the release notes.
5. **Verify**: the release isn't a draft, every file shows `uploaded` with its full size
   (GitHub API `GET /repos/{owner}/{repo}/releases/tags/<tag>`), and a README download link answers 200.

## Rules

- A tag can be released only once. Re-releasing the same tag needs `--replace`; use it only when the user asks.
- If the secret check finds something, fix it in the source project and release again. Don't use
  `--allow-secrets` unless the user says that exact finding is safe to publish.
- Warnings that the installers or Mac build are older than the source's latest commit are expected
  for an extensions-only release. For an app release they mean a rebuild is missing.

## Known problems

- This computer's DNS gives a wrong address for GitHub's artifact storage (`*.blob.core.windows.net`).
  `tools/lib/github.mjs` then retries with public DNS. If the Mac download still fails, the user
  downloads the artifacts from the Actions run page and puts the `.dmg` files in `out/mac/`. The
  tool uses them from there.
- GitHub keeps Actions artifacts for 90 days. Older Mac builds need `--build-mac`.
