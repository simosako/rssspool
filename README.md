# RssSpool

[日本語訳](https://github.com/simosako/rssspool/blob/main/README_ja.md)

RssSpool turns a podcast RSS 2.0 feed into a clean, self-hosted static website running in your own Cloudflare account. It preserves episode metadata after episodes leave the feed, updates automatically on a schedule, and keeps the last successful publication online if an update fails.

> **Before you publish:** Read [Before you publish with RssSpool (Disclaimer)](https://github.com/simosako/rssspool/blob/main/DISCLAIMER.md). Removing an episode from your RSS feed does not automatically remove its page on the Cloudflare site, and free operation is not guaranteed.

## What RssSpool generates

RssSpool generates a lightweight show page with episode list and optional pagination, plus individual episode pages with HTML audio playback and safe show-note links. No client-side JavaScript is required to browse episodes.

### Show page (desktop and mobile, 360 CSS px)

| English (`en`) | Japanese (`ja`) |
| --- | --- |
| ![English show page on desktop showing the Harbor Notes cover, show description, listen button, pagination, and episode list](https://raw.githubusercontent.com/simosako/rssspool/main/docs/images/home-en-desktop.png) | ![Japanese show page on desktop showing the Minato no Kiroku cover, show description, listen button, pagination, and episode list](https://raw.githubusercontent.com/simosako/rssspool/main/docs/images/home-ja-desktop.png) |
| ![English show page on a 360 px mobile viewport with no horizontal scrolling](https://raw.githubusercontent.com/simosako/rssspool/main/docs/images/home-en-mobile.png) | ![Japanese show page on a 360 px mobile viewport with no horizontal scrolling](https://raw.githubusercontent.com/simosako/rssspool/main/docs/images/home-ja-mobile.png) |

### Episode page (desktop and mobile, 360 CSS px)

| English (`en`) | Japanese (`ja`) |
| --- | --- |
| ![English episode page on desktop with back link, publication date, audio player, and clickable show-note links](https://raw.githubusercontent.com/simosako/rssspool/main/docs/images/episode-en-desktop.png) | ![Japanese episode page on desktop with back link, publication date, audio player, and clickable show-note links](https://raw.githubusercontent.com/simosako/rssspool/main/docs/images/episode-ja-desktop.png) |
| ![English episode page on a 360 px mobile viewport with audio player and wrapped show-note links](https://raw.githubusercontent.com/simosako/rssspool/main/docs/images/episode-en-mobile.png) | ![Japanese episode page on a 360 px mobile viewport with audio player and wrapped show-note links](https://raw.githubusercontent.com/simosako/rssspool/main/docs/images/episode-ja-mobile.png) |

All screenshots above were generated locally from synthetic podcast RSS feeds and original vector cover artwork with no external dependencies.

## Key features and current limitations

### What v1.0 supports

- **Static site from RSS 2.0:** Generates show home page, paginated archive pages (`page-N.html`), individual episode pages (season/number URLs by default such as `/ep8.html` and `/s2-ep8.html`, with short-ID fallback, customizable via `episodeUrlPattern`), optional HTTP 301 legacy redirects (`redirects.txt`), and `style.css`.
- **Safe show-note links:** Turns valid absolute `http://` and `https://` URLs (without credentials) and linked anchor text into links, stripping unsafe markup and event attributes.
- **Social sharing previews:** Outputs Open Graph and X `summary` card tags (prefers each item's `itunes:image` when valid, falls back to the show cover, and sets `og:url` when `siteUrl` is configured).
- **Customization:** Configure `title`, `podcastLabel` (customize or hide), `accentColor`, `siteUrl`, `episodesPerPage`, `episodeUrlPattern`, `hiddenEpisodes`, `language`, `custom.css`, and `redirects.txt`.
- **Independent English and Japanese support:** Choose site UI language (`en` / `ja`, or follow RSS `channel/language`, defaulting to `en`) independently from CLI language (`--lang`, `RSSSPOOL_LANG`, OS locale, defaulting to `en`). Show content itself is never translated.
- **Automated Cloudflare updates:** Uses a project-local `cf` CLI dependency (`cf@~1.4.0`) — no global `cf` or Wrangler install required. Runs a 15-minute Cron check, preserves episode metadata in SQLite-backed Durable Objects with forward-only schema migrations and downgrade protection, protects against older `channel/lastBuildDate` responses, publishes incrementally via versioned manifests, retries transient R2 error `10001`, garbage-collects obsolete versions up to 500 keys per Cron run, and provides `rssspool upgrade` (`npm run upgrade`) for safe project and cloud upgrades.

### Limitations and non-goals in v1.0

- **Audio and artwork stay on the original host:** v1.0 does not copy media to R2. If the host deletes an audio file, playback stops working.
- **History starts at the first sync:** Episodes that left the RSS feed before the first Cloudflare sync cannot be recovered.
- **Unlisted episodes stay online until hidden:** Use `hiddenEpisodes` and redeploy to return HTTP 404. Hiding does not delete stored metadata, original media, or third-party caches.
- **No automatic uninstall command:** Pausing updates and removing Cloudflare resources are manual procedures documented in the operations guide.
- **No viewer-side language switcher or machine translation.**
- **Free plan usage is not guaranteed:** Review account-wide usage and limits before publishing.

Future ideas (optional media archiving, browser-based configuration, automated cleanup helpers, additional languages) are under consideration with no committed schedule.

## Requirements

- **Local preview (no Cloudflare needed):** Node.js 24 or later, npm, and a public HTTP(S) podcast RSS 2.0 feed URL.
- **Cloudflare deployment:** A Cloudflare account with an active domain zone, an unused subdomain (for example, `podcast.example.com`), and R2 Object Storage enabled manually in the Cloudflare Dashboard.

Global installation of `cf` or Wrangler is **not** required. RssSpool installs and uses a compatible project-local `cf` CLI (`~1.4.0`) inside your podcast project's `node_modules`.

## Try it locally

You can preview your show locally before creating a Cloudflare account:

```sh
npx rssspool init my-podcast --rss 'https://example.com/feed.xml'
cd my-podcast
npm install
npm run preview
```

Open `dist/index.html` in your browser. See the [Quick Start guide](https://github.com/simosako/rssspool/blob/main/docs/quick-start.md) for both local preview (Part 1) and Cloudflare deployment (Part 2).

## Guides and reference

- [Quick Start (Part 1: Local preview / Part 2: Publish on Cloudflare)](https://github.com/simosako/rssspool/blob/main/docs/quick-start.md) ([日本語](https://github.com/simosako/rssspool/blob/main/docs/quick-start_ja.md))
- [Configuration (`rssspool.feed.json`, `rssspool.json`, `custom.css`, `redirects.txt`, languages)](https://github.com/simosako/rssspool/blob/main/docs/configuration.md) ([日本語](https://github.com/simosako/rssspool/blob/main/docs/configuration_ja.md))
- [Migration from an Existing Site (URL verification, redirects, DNS switch, rollback)](https://github.com/simosako/rssspool/blob/main/docs/migration.md) ([日本語](https://github.com/simosako/rssspool/blob/main/docs/migration_ja.md))
- [GitHub Actions Automation (optional private-repo CI & Dependabot)](https://github.com/simosako/rssspool/blob/main/docs/github-actions.md) ([日本語](https://github.com/simosako/rssspool/blob/main/docs/github-actions_ja.md))
- [Operations, Troubleshooting, Secrets, and Removal](https://github.com/simosako/rssspool/blob/main/docs/operations.md) ([日本語](https://github.com/simosako/rssspool/blob/main/docs/operations_ja.md))
- [Costs and Cloudflare Free Tier Guide](https://github.com/simosako/rssspool/blob/main/docs/costs.md) ([日本語](https://github.com/simosako/rssspool/blob/main/docs/costs_ja.md))

## Support, policies, and development

- [Before you publish with RssSpool (Disclaimer)](https://github.com/simosako/rssspool/blob/main/DISCLAIMER.md) ([日本語](https://github.com/simosako/rssspool/blob/main/DISCLAIMER_ja.md))
- [Security Policy & Private Vulnerability Reporting](https://github.com/simosako/rssspool/blob/main/SECURITY.md) ([日本語](https://github.com/simosako/rssspool/blob/main/SECURITY_ja.md))
- [Changelog](https://github.com/simosako/rssspool/blob/main/CHANGELOG.md) ([日本語](https://github.com/simosako/rssspool/blob/main/CHANGELOG_ja.md))
- [Contributing & Local Development](https://github.com/simosako/rssspool/blob/main/CONTRIBUTING.md) ([日本語](https://github.com/simosako/rssspool/blob/main/CONTRIBUTING_ja.md))
- [MIT License](LICENSE) and [Third-Party Notices](THIRD_PARTY_NOTICES.md)

Internal design documents (Japanese): [Roadmap](https://github.com/simosako/rssspool/blob/main/docs/roadmap.md), [Architecture](https://github.com/simosako/rssspool/blob/main/docs/architecture.md), and [Usage Estimation](https://github.com/simosako/rssspool/blob/main/docs/usage-estimation.md).
