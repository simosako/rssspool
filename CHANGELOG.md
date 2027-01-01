# Changelog

[日本語訳](CHANGELOG_ja.md)

## Unreleased (v1.0.0 candidate)

> **Status:** RssSpool v1.0.0 has **not yet been published** to npm or GitHub Releases (`package.json` is currently `"private": true`).

### Added

- **Static site generation from RSS 2.0:** Show home page, paginated archive pages (`page-N.html`), individual episode pages (`episodes/<32-hex>.html`), HTML `<audio>` playback using original media URLs, safe show-note linkification (absolute HTTP/HTTPS without credentials), and Open Graph / X `summary` card metadata (preferring item-level `itunes:image` and optional `siteUrl`).
- **Customization (`rssspool.json` and `custom.css`):** Optional `title`, `podcastLabel` (custom or hidden), `accentColor`, `siteUrl`, `episodesPerPage`, `hiddenEpisodes`, and `language`.
- **npm CLI foundation (Step 15):** Standalone `rssspool init` and `rssspool preview` commands with managed `dist/` output and atomic replacement preserving the last output on failure.
- **Simplified Cloudflare setup (Step 16):** Project-local `cf@1.4.0` dependency (no global `cf` or Wrangler required), `esbuild`-bundled Worker with inline validated config/CSS and build-ID propagation checks (`GET /publish` and `x-rssspool-build-id`), plus `doctor` (read-only, never triggers login), `deploy`, and `sync` commands.
- **Independent English and Japanese localization (Step 17):** `src/i18n.js` supporting `en` and `ja` separately for site display (`rssspool.json` `language` → RSS `channel/language` → `en`) and CLI messages (`--lang` → `RSSSPOOL_LANG` → `LC_ALL`/`LC_MESSAGES`/`LANG` → `Intl` locale when env unset → `en`). Show content itself is not translated.
- **Reliability and incremental publishing:** 15-minute Cron checks, SQLite-backed Durable Object episode retention, `channel/lastBuildDate` rollback protection (up to +15 min future skew), versioned manifest incremental updates (20-item Alarm batches), automatic retries for transient R2 error `10001` (200 ms, 500 ms, 1,000 ms), and automatic garbage collection of obsolete owned R2 keys (up to 500 keys per Cron).
- **Bilingual public documentation and screenshots (Step 18):** English originals and matching `_ja.md` translations for `README`, Quick Start, Configuration, Operations, Costs, Security, Changelog, Disclaimer, and Contributing, plus synthetic desktop and 360 px mobile screenshots.

### Known limitations

- **Original media hosting only:** v1.0 does not copy audio or artwork into R2. Episodes removed from RSS before the first Cloudflare sync cannot be recovered.
- **Manual pause and removal:** No automatic pause or uninstall CLI command is provided yet; see [Operations](docs/operations.md#pausing-updates-and-manual-removal).
- **Unverified areas before public release:** End-to-end verification from the final tarball and public guides alone (Step 19), real desktop OAuth browser login, strict minimum API token permissions, macOS and Windows verification, live X card rendering, and live Cloudflare Free measurements for heavily paginated sites.
- **Free tier is not guaranteed:** See [Costs](docs/costs.md) for usage estimates and limits.

For setup, configuration, costs, and recovery instructions, see [README.md](README.md).
