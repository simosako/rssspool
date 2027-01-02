# Changelog

[日本語訳](CHANGELOG_ja.md)

## [1.3.0] - 2027-01-02

### Added

- **Update and drift awareness in `rssspool doctor` (Step 23):** Extends `rssspool doctor` (read-only, zero new dependencies, 19 packaged files unchanged) to warn on project scaffolding drift (`package.json` `cf` range / missing standard `scripts` / `.gitignore` entries via `planProjectScaffoldSync`), live cloud-vs-local drift (legacy `v1.0.0` Worker, version mismatch, `compatibility_date` diff, pending irreversible Durable Object SQLite schema upgrade), and running on the minimum supported Node.js line once a higher recommended line is set (`recommendedNodeRange`, currently `>=24`).
- **Non-fatal, opt-out npm update check in `doctor`:** Queries `https://registry.npmjs.org/rssspool/latest` with a 3-second timeout and `redirect: "manual"` during `doctor` only (never in `preview`, `deploy`, `sync`, or `upgrade`). Suggests `npm install rssspool@latest && npx rssspool upgrade` for patch/minor updates and links to `CHANGELOG.md` for major updates, ignores prereleases, keeps network/timeout/invalid responses non-fatal, and can be suppressed with `--no-update-check`, `CI`, `RSSSPOOL_NO_UPDATE_CHECK=1`, or `NO_UPDATE_NOTIFIER=1`. Local diagnostics and update checks still display even when Cloudflare is unauthenticated or local `cf` is missing.
- **Support and compatibility policy (EN/JA):** Adds a Supported Versions table (latest minor line `1.3.x`) to [SECURITY.md](SECURITY.md) / [SECURITY_ja.md](SECURITY_ja.md) and introduces [docs/support.md](docs/support.md) / [docs/support_ja.md](docs/support_ja.md) documenting SemVer guarantees, Durable Object SQLite forward-only migration rules, Node.js / `cf` / `compatibility_date` maintenance, deprecation notice rules, and Cloudflare platform boundaries, cross-linked from `README` and `docs/operations`.

### Verified & unverified scope

- **Verified:** Automated tests (`npm test` 111, `npm run test:workers` 83, `npm run pagination:verify` 1), public doc link/anchor audit (24 files, 204 links, 0 errors), and clean-environment tarball verification of `doctor --help` and `doctor --no-update-check`.
- **Still unverified:** Live npm registry response rendering in `doctor` (verified with mocks prior to publish), future `recommendedNodeRange` bump display in a real environment, end-to-end GitHub Actions execution with a strict minimum-permission API token on a fresh Cloudflare Free account, actual `v1 -> v2` schema migration on live Cloudflare (current schema version is `1`), macOS and Windows verification, real desktop OAuth browser login, real-podcast DNS cutover, live X card rendering, and live Cloudflare Free measurements for heavily paginated or 5,000-episode sites.

## [1.2.0] - 2027-01-02

### Added

- **Optional GitHub Actions & Dependabot automation (Step 22):** Adds `rssspool ci init [--force] [--dry-run]` and `rssspool init <directory> --ci github` via a new `src/ci.js` module (19 packaged files, zero new dependencies). Generates a self-contained `.github/workflows/rssspool.yml` (requiring a private repository, `permissions: { contents: read }`, `concurrency` serialization, secret-free PR checks, automatic `deploy --yes` on `main` pushes with safe stop on irreversible schema upgrades, and `workflow_dispatch` controls for `deploy` / `upgrade` / `sync` / `doctor` plus `allow_schema_upgrade`), `.github/dependabot.yml` (grouped weekly `rssspool` + `cf` updates and `github-actions` updates), and `.gitignore` rules tracking only `.rssspool-state/deploy.json`. Populates `RSSSPOOL_DOMAIN` and `CLOUDFLARE_ACCOUNT_ID` from `.rssspool-state/deploy.json` so users only register 2 GitHub Secrets (`CLOUDFLARE_API_TOKEN` and `RSSSPOOL_PUBLISH_TOKEN`). Local-only and non-interactive CLI workflows remain unchanged.
- **GitHub Actions guide (EN/JA):** Adds [docs/github-actions.md](docs/github-actions.md) and [docs/github-actions_ja.md](docs/github-actions_ja.md) covering the 4-step private-repository setup, browser and optional `gh` CLI secret registration, Dependabot updates, and irreversible schema upgrade approvals.

### Improved

- **Streamlined onboarding documentation:** Reorganized `README.md` / `README_ja.md` and `docs/quick-start.md` / `docs/quick-start_ja.md` to put the 1-minute local preview up front, simplify first-time Cloudflare deployment to a single guided path, and keep internal implementation details in the operations and architecture docs.

### Verified & unverified scope

- **Verified:** Automated tests (`npm test` 108, `npm run test:workers` 83, `npm run pagination:verify` 1), temporary Git repository `git check-ignore` checks, and clean-environment tarball install verifying `init --ci github` and `ci init --dry-run` / apply / conflict protection / `--force`.
- **Still unverified:** End-to-end execution of the generated GitHub Actions template against a fresh Cloudflare Free account with a strict minimum-permission API token, actual `v1 -> v2` schema migration on live Cloudflare (current schema version is `1`), macOS and Windows verification, real desktop OAuth browser login, real-podcast DNS cutover, live X card rendering, and live Cloudflare Free measurements for heavily paginated or 5,000-episode sites.

## [1.1.0] - 2027-01-02

### Added

- **`rssspool upgrade` command and project scaffold sync (Step 21):** Adds `rssspool upgrade` (`npm run upgrade`) with `--domain`, `--yes`, `--dry-run`, `--allow-schema-upgrade`, `--rotate-publish-token`, and `--skip-deploy`. Checks Node.js requirements (`>=24`), atomically and non-destructively updates `package.json` (`dependencies.cf` range and missing standard scripts while preserving custom fields/scripts) and `.gitignore`, verifies local `cf`, and runs a safe cloud redeploy.
- **Compatible `cf` version range management:** Switches project `cf` dependency from exact `1.4.0` to patch range `~1.4.0` (`1.4.x` compatible) using lightweight zero-dependency semver checks in `doctor`, `deploy`, and `upgrade`.
- **Live cloud runtime & schema self-reporting:** Extends authenticated `GET /publish` to return `rssspoolVersion`, `compatibilityDate`, `doSchemaVersion`, `targetSchemaVersion`, `r2Format`, and `schemaCompatible` alongside `workerBuildId` and `publisherBuildId`. The CLI always queries live cloud status without caching versions in `.rssspool-state/deploy.json`, with backward-compatible fallback (`doSchemaVersion = 1`) for existing `v1.0.0` Workers.
- **Forward-only Durable Object SQLite schema migrations and downgrade protection:** Manages schema versions in a single-row `schema_version` table via `ctx.blockConcurrencyWhile()` and per-step `storage.transactionSync()` transactions (`0 -> 1` normalization for `v1.0.0` data and `v1 -> v2 -> ...` step upgrades). Rejects downgrades (`schema_version > targetSchemaVersion`) without writing to SQLite (HTTP 426 + `schema_downgrade_rejected` log) while keeping R2 static site serving online. Adds a pre-upload schema upgrade confirmation gate (`--allow-schema-upgrade`; `--yes` alone intentionally stops on irreversible migrations) and unconditional pre-upload downgrade rejection.

### Fixed

- **Security and reliability hardening:** Rejects empty/malformed URL credentials (`https://@host`, `https:host`, backslashes, control characters), non-string XML, and invalid description link spans; adds a 90-second timeout to `POST /publish`; cancels unconsumed HTTP/R2 response streams (including `HEAD`); limits `isNodeScript` header reads to 256 bytes with guaranteed FD closure; enforces a 10,000-rule limit on `redirects.txt` with early 422/CLI rejection; prevents surrogate-pair truncation in title slugs and out-of-range years in `<time>`; hardens `redactText`, `isPathInside`, `siteUrl` comparison, `hashesEqual`, and deterministic manifest redirect ordering.

### Verified & unverified scope

- **Verified:** Live Cloudflare upgrade from published `rssspool@1.0.0` to `v1.1.0` candidate (preserving archived episodes, custom `package.json` scripts, and 15-minute Cron), clean-environment tarball install, and local `workerd` tests for multi-step `v1 -> v2 -> v3` migrations, rollback/idempotent restart, and HTTP 426 downgrade protection.
- **Still unverified:** Live Cloudflare execution of an actual `v1 -> v2` schema step (current schema version is `1`), macOS and Windows verification, real desktop OAuth browser login, strict minimum API token permissions, real-podcast DNS cutover, live X card rendering, and live Cloudflare Free measurements for heavily paginated or 5,000-episode sites.

## [1.0.0] - 2027-01-02

### Added

- **Configurable episode URLs and legacy redirects (Step 19.5):** `episodeUrlPattern` templates (`{id}`, `{year}`, `{month}`, `{day}`, `{episode}`, `{season}`, `{slug}`) with season/number naming by default (`/ep8.html`, `/s2-ep8.html`, short-ID fallback), SQLite-backed stable assignments with duplicate-number suffixes and rename handling across HTTP 304, stable `hiddenEpisodes` keys (`id:` + 32 hex, legacy paths still accepted), optional `redirects.txt` for HTTP 301 legacy redirects with query preservation (stored per published version), and a local-only `.rssspool/episodes.csv` for URL verification before migration. BREAKING: the default episode path changed from `episodes/<32-hex>.html` to number-based URLs; old URLs require explicit `redirects.txt` entries when migrating.
- **Static site generation from RSS 2.0:** Show home page, paginated archive pages (`page-N.html`), individual episode pages, HTML `<audio>` playback using original media URLs, safe show-note linkification (absolute HTTP/HTTPS without credentials), and Open Graph / X `summary` card metadata (preferring item-level `itunes:image` and optional `siteUrl`).
- **Customization (`rssspool.json`, `custom.css`, and `redirects.txt`):** Optional `title`, `podcastLabel` (custom or hidden), `accentColor`, `siteUrl`, `episodesPerPage`, `episodeUrlPattern`, `hiddenEpisodes`, `redirects.txt`, and `language`.
- **npm CLI foundation (Step 15):** Standalone `rssspool init` and `rssspool preview` commands with managed `dist/` output and atomic replacement preserving the last output on failure.
- **Simplified Cloudflare setup (Step 16):** Project-local `cf@1.4.0` dependency (no global `cf` or Wrangler required), `esbuild`-bundled Worker with inline validated config/CSS and build-ID propagation checks (`GET /publish` and `x-rssspool-build-id`), plus `doctor` (read-only, never triggers login), `deploy`, and `sync` commands.
- **Independent English and Japanese localization (Step 17):** `src/i18n.js` supporting `en` and `ja` separately for site display (`rssspool.json` `language` → RSS `channel/language` → `en`) and CLI messages (`--lang` → `RSSSPOOL_LANG` → `LC_ALL`/`LC_MESSAGES`/`LANG` → `Intl` locale when env unset → `en`). Show content itself is not translated.
- **Reliability and incremental publishing:** 15-minute Cron checks, SQLite-backed Durable Object episode retention, `channel/lastBuildDate` rollback protection (up to +15 min future skew), versioned manifest incremental updates (20-item Alarm batches), automatic retries for transient R2 error `10001` (200 ms, 500 ms, 1,000 ms), and automatic garbage collection of obsolete owned R2 keys (up to 500 keys per Cron).
- **Bilingual public documentation and screenshots (Step 18):** English originals and matching `_ja.md` translations for `README`, Quick Start, Configuration, Operations, Costs, Security, Changelog, Disclaimer, and Contributing, plus synthetic desktop and 360 px mobile screenshots.

### Known limitations

- **Original media hosting only:** v1.0 does not copy audio or artwork into R2. Episodes removed from RSS before the first Cloudflare sync cannot be recovered.
- **Manual pause and removal:** No automatic pause or uninstall CLI command is provided yet; see [Operations](docs/operations.md#pausing-updates-and-manual-removal).
- **Unverified areas in v1.0.0:** Real desktop OAuth browser login, strict minimum API token permissions, macOS and Windows verification, real-podcast DNS cutover, live X card rendering, and live Cloudflare Free measurements for heavily paginated or 5,000-episode sites.
- **Free tier is not guaranteed:** See [Costs](docs/costs.md) for usage estimates and limits.

For setup, configuration, costs, and recovery instructions, see [README.md](README.md).
