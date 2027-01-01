# Changelog

[日本語訳](CHANGELOG_ja.md)

## Unreleased (v1.0.0 candidate)

> **Status:** RssSpool v1.0.0 has **not yet been published** to npm or GitHub Releases (`package.json` is currently `"private": true`).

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
- **Unverified areas before public release:** End-to-end verification from the final tarball and public guides alone (Step 19), the Cloudflare live verification of configurable episode URLs (Step 19.5: first publication, duplicate numbers, renames, redirects, privacy, and failure protection were verified in Workers tests but not on real Cloudflare because the ambient API token cannot read DNS for the verification zone), real desktop OAuth browser login, strict minimum API token permissions, macOS and Windows verification, live X card rendering, and live Cloudflare Free measurements for heavily paginated sites.
- **Free tier is not guaranteed:** See [Costs](docs/costs.md) for usage estimates and limits.

For setup, configuration, costs, and recovery instructions, see [README.md](README.md).
