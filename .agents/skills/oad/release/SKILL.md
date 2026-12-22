---
name: oad/release
description: OpenAgentd release workflow — pick the version, bump every release file, ship the version PR, publish the CLI and desktop releases to one tag, and write user-facing release notes. Use when asked to cut, prepare, or publish a release.
---

One version, one tag (`v<X.Y.Z>`), two publishing workflows. The
`[workspace.package]` version in `appv3/Cargo.toml` is the single source of truth.
Repository: `lthoangg/openagentd`.

## 1. Pick the version

```bash
scripts/release_version.sh                       # current version (e.g. 3.5.0)
scripts/release_commits_since_last_tag.sh --stat # what ships
git status --short                               # must be clean; stop if not
```

Judge from the diff, not branch names:
- new capability → minor (`3.5.0` → `3.6.0`);
- fixes, maintenance, docs, tests → patch (`3.5.0` → `3.5.1`); a run of patch releases stays patch;
- breaking change → ask whether a major bump is intended.

Propose the version and wait for the user to confirm.

## 2. Issues and docs

```bash
gh issue list --repo lthoangg/openagentd --state open --search "<area from the diff>" --limit 20
```

- Triage related issues as fixed, partial, or unrelated. Fixed → `Fixes #<n>` in the
  PR body; related but open → `Refs #<n>`. Comment on an issue when the link is not obvious.
- The user-visible changes are the Impact sections of the commits since the last
  tag (`scripts/release_commits_since_last_tag.sh`); they become the release notes
  (step 5) and the bullets of the PR body.

## 3. Version PR

Check CI on `main` first; do not bump on a red `main`:

```bash
for wf in appv3.yml web.yml tauri.yml docs.yml; do gh run list --workflow=$wf --branch=main --limit=1; done
gh run view <run-id> --log-failed   # when one failed
```

Then bump and verify:

```bash
scripts/bump_version.sh <version>   # or --from-file after editing appv3/Cargo.toml by hand
make verify-version                 # every release file has the same version
make verify-signing                 # on macOS: the release signing script keeps one stable signature
```

`bump_version.sh` updates `appv3/Cargo.toml` + lock, `web/package.json`, the desktop
and mobile `tauri.conf.json` / `Cargo.toml` / `Cargo.lock`. Commit only those files:

```bash
git add appv3/Cargo.toml appv3/Cargo.lock web/package.json \
  desktop/src-tauri/tauri.conf.json desktop/src-tauri/Cargo.toml desktop/src-tauri/Cargo.lock \
  mobile/src-tauri/tauri.conf.json mobile/src-tauri/Cargo.toml mobile/src-tauri/Cargo.lock
git commit -m "chore: bump version to <version>"
git push -u origin <branch>
gh pr create --base main --title "<title>" --body "<bullets>"
```

- Reuse the feature branch when there is one. Title: `chore: bump version to <version>`
  for a metadata-only bump, otherwise the user-facing change with the range, e.g.
  `Fix desktop update restart (v3.5.0 -> v3.5.1)`.
- Body: one bullet per user-visible change, then the issue links, then
  "Update backend, web, desktop, mobile, and lockfile versions to <version>."
- Watch checks in this session (`gh pr checks <n> --watch`); version-check runs on
  version files. Do not schedule background follow-ups.
- **Build the mobile apps while CI runs.** CI runs `cargo check`, the crate's unit tests and
  clippy for mobile, but never links the iOS or Android binaries; a link error (it happened
  in v3.31.0) shows up only in a real build. Treat these local builds as part of CI, and
  start them right after
  `gh pr create`, on the PR branch, in the background:

  ```bash
  make -C mobile ios-testflight                        # iOS: build HEAD + TestFlight Internal (oad/ios-store)
  source ~/.android/openagentd-release-env.sh          # JAVA_HOME, keystore, Keychain password
  DRY_RUN=1 make -C mobile android-release             # build + sign APK, no upload
  ```

  The iOS build links the real binary from the checked-out PR branch and puts it
  on your phone through TestFlight Internal. `DRY_RUN=1` builds and signs the APK but uploads nothing;
  before the tag exists it skips the tag and release checks with a warning.
  If either fails, fix it on the PR branch before merging. Do not merge on a build
  that only CI has checked.
- Read review comments (`gh pr view <n> --comments`), fix valid ones on the branch,
  answer false positives with a one-line reason, and re-check CI after each push.
- Merge: `gh pr merge <n> --merge --delete-branch` (keep history; `--squash` only for a
  single logical change). `--admin` bypasses branch protection: ask first.
  `main` requires one approving review, so a self-authored PR is blocked without
  `--admin`: ask about `--admin` as soon as CI is green, not after a failed merge.
- Run the merge as its own command. Never chain it with `;`, a pipe, or the
  publish commands: a pipe like `| tail` hides the failure and the release then
  runs on the old `main`.

## 4. Publish

Publish only after the merge is confirmed. The gate must pass first; `set -e` stops
here on any mismatch:

```bash
set -e
test "$(gh pr view <n> --json state -q .state)" = MERGED
git checkout main && git pull --ff-only
git status -sb | head -1                          # must be "## main...origin/main", not ahead/behind
test "$(scripts/release_version.sh)" = <version>  # origin/main carries the bump
```

If any check fails, stop and fix the merge. Do not dispatch `release.yml`.

```bash
gh workflow run release.yml -f confirm=release        # creates v<version>, CLI archives (~5 min)
gh run watch "$(gh run list --workflow=release.yml --limit=1 --json databaseId -q '.[0].databaseId')"
```

Check that the run's `headSha` is the merge commit
(`gh run list --workflow=release.yml --limit=1 --json headSha`). If you dispatched
on the wrong commit, cancel the run at once (`gh run cancel <id>`).

The release workflows start with `scripts/check_release_ci.sh` on the checked-out
commit: it refuses when the newest push run of appv3.yml, web.yml or tauri.yml
did not succeed (fix or rerun the CI run on `main`, then dispatch again; there
is no bypass input).

The release is created with `--latest=false`: it becomes
GitHub's "latest" only when its full asset set — every CLI archive with its
`.sha256`, plus the `.dmg`, `.msi` and `.deb` with theirs — is on the tag,
marked by `scripts/mark_release_latest.sh` from whichever workflow finishes
last. Until then `install.sh`, `install.ps1`, `agentd upgrade` and
`releases/latest` still resolve the previous version, which is the point:
never advertise a release whose installers are not there yet.

If a publish run is abandoned or ends partial, the release stays not-latest.
See what is missing on the tag and finish the job:

```bash
gh release view v<version> --json assets --jq '.assets[].name'  # compare with the full set
scripts/mark_release_latest.sh v<version>   # once the full set is there
```

Rerun the failed publish workflow when its uploads never landed; the script
is idempotent. Use `gh release edit v<version> --latest` only when the
maintainer decides to ship without one of the platforms.

Write the notes (step 5) and apply them before the desktop build:

```bash
gh release edit v<version> --repo lthoangg/openagentd --notes-file /tmp/release-notes-v<version>.md
gh workflow run release-desktop.yml -f confirm=release-desktop -f channel=stable   # ~25 min
```

- `release-desktop.yml` stops at the `sign` job until you approve the
  `release-macos` environment (Actions → the run → Review deployments, or
  `scripts/release_approve.sh <run-id>` once the maintainer has approved). It signs with
  the Developer ID, notarizes and staples the app and DMG, and writes the updater
  `.sig` files. A notarization failure prints `notarytool log` in that job.
  Signing secrets, renewal, revocation and Windows signing (SignPath):
  [references/desktop-signing.md](references/desktop-signing.md).
- `release-desktop.yml` also takes `platform` (`all`, `windows`, `macos`, `linux`) and
  `run_id` (republish artifacts of an earlier run). The CI gate checks that
  run's head commit, not the dispatch commit, so a republish is only accepted
  for a commit whose CI passed, and `scripts/check_release_version.sh`
  refuses when the version at that commit differs from the dispatched one
  (artifacts from before a bump must not publish under the new tag):
  republish only from a dispatch whose checkout carries the same version.
  It bundles the CLI archive `release.yml` published, so run it second.
- It uploads the installers and `latest.json` to the same tag and mirrors
  `latest.json` to the rolling `latest-desktop` release the updater reads.
- It also uploads `<installer>.sha256` for the `.deb` and `.msi`; `install.sh` and
  `install.ps1` refuse a package without a matching one, so check both exist on the tag.
  `scripts/mark_release_latest.sh` requires them to mark the release latest.
- The Homebrew formula publishes when Release completes, for the version that
  run built (it finds the release by the run's commit, because
  `releases/latest` still names the previous version until the desktop
  installers land); the cask publishes when Release Desktop completes.
- If the push-triggered `tauri.yml` fails after the bump, the usual cause is a
  stale desktop or mobile `Cargo.lock`: fix it on `main` before rerunning.

Ship iOS from CI while `release-desktop.yml` runs. Dispatch the Public Beta
**on the tag**:

```bash
gh workflow run release-ios.yml --ref v<version> -f confirm=release-ios
```

- `build` archives the app unsigned (no secrets). `sign` waits for your approval of
  the `release-ios` environment, signs with the Apple Distribution certificate and App
  Store profiles, uploads (build number = the run number), then adds the build to the
  "Public Beta" TestFlight group and submits it for Beta App Review.
- App Store Connect processes the build (10-30 min) before it is added. The first
  build of a version waits for Beta App Review before the public link offers it.
- To ship to the App Store, submit that same tested build for review in App Store
  Connect with release type `AFTER_APPROVAL` (see `oad/ios-store`). After Apple
  approves a version its train closes: the next upload needs a version bump.
- If the build broke only after tagging, fix it on `main` and dispatch the public run
  from that commit's tag after a patch bump. Leave the tag alone: the CLI, desktop and
  Homebrew assets are already published from it, so moving it breaks them.
- If the build uploaded and only the Public Beta step failed, do not dispatch again:
  `publish-ios-beta.yml` sends the uploaded build (`oad/ios-store`, section 2).
- Failed runs, App Store Connect setup and App Review: `oad/ios-store`.

Build and upload the Android APK locally the same way. CI does not build
Android. You need JDK 17+, the Android SDK and NDK (see `mobile/README.md`),
and the **release keystore**. Android only installs updates signed with the
key that signed the installed app, so always use the same keystore and never
lose it:

```bash
git fetch --tags && git checkout v<version>   # HEAD must be the tagged commit
export ANDROID_KEYSTORE=/path/to/openagentd-release.jks ANDROID_KEY_ALIAS=openagentd
export ANDROID_KEYSTORE_PASSWORD=...          # ANDROID_KEY_PASSWORD if it differs
DRY_RUN=1 make -C mobile android-release      # optional preview: build + checks, no upload
make -C mobile android-release                # build, sign, upload APK + .sha256
git checkout main
```

- `android-release` uploads `OpenAgentd_<version>_Android.apk` and its
  `.sha256` to `v<version>`, then the in-app update feed `latest.json` to the
  rolling `latest-android` pre-release (installed apps offer the update once
  it is there). It refuses to start without `ANDROID_KEYSTORE`.
  `publish-apk.sh` refuses a debug-signed APK, a dirty tree, a HEAD other than
  the tag, or a missing release. Re-running is safe (`--clobber`).
- If the Android build cannot run, say so in the release report; the rest of
  the release does not depend on it.

## 5. Release notes

```bash
PREV_TAG=$(git describe --tags --abbrev=0 HEAD^)
git log ${PREV_TAG}..HEAD --no-merges --format=fuller
```

- Read each commit's body and changed files, not just subjects; skip version bumps
  and commits unrelated to this release.
- `## What's changed`: one bullet per user-visible outcome, grouping commits that ship
  one outcome. Lead with the behavior change; paraphrase, no internals or file paths.
- Link every issue the release resolves or contains work for at the end of its bullet:
  `(fixes #<n>)` when it resolves the issue, `(#<n>)` when it ships part of it. Take them
  from the commits' `Fixes`/`Closes`/`Refs` lines, the merged PRs' linked issues and
  step 2's triage. After publishing, comment the release link on each resolved issue
  that is still open, then close it.
- `## Breaking Changes` only when users must migrate, with just the steps.
- `## Thanks`: credit by GitHub handle each outside contributor whose PR shipped
  (`@login` and what it changed, `(#PR)`) and each person whose issue led to a
  shipped change (`@login` for the idea or report, `(#issue)`). Leave out the
  maintainer and bots, and name people by handle only, never by email. Find them with:

  ```bash
  SINCE=$(git log -1 --format=%cI ${PREV_TAG})
  gh pr list --repo lthoangg/openagentd --state merged --search "merged:>=${SINCE}" --limit 100 --json number,author,title
  git log ${PREV_TAG}..HEAD --format=%B | grep -oE '(Fixes|Closes|Refs) #[0-9]+' | sort -u
  gh issue view <n> --repo lthoangg/openagentd --json author,title   # these, the merged PRs' linked issues and step 2's
  ```
- No install, upgrade, or test sections (installation lives in the README), no marketing language.
- End with `**Full changelog:** https://github.com/lthoangg/openagentd/compare/<prev>...v<version>`.
- Write the file under `/tmp`, never in the repository.
