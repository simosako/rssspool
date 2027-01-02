# RssSpool

[日本語訳](https://github.com/simosako/rssspool/blob/main/README_ja.md)

RssSpool turns your podcast RSS feed into a fast, clean static website hosted in your own Cloudflare account. Once published, it checks your feed automatically every 15 minutes, keeps past episodes available even after they drop off your RSS feed, and leaves your existing site online if an update fails.

> **Before you publish:** Read [Before you publish with RssSpool (Disclaimer)](https://github.com/simosako/rssspool/blob/main/DISCLAIMER.md). Removing an episode from your RSS feed does not automatically remove it from your Cloudflare site, and free operation is not guaranteed.

## What RssSpool generates

RssSpool builds a show home page (with episode list and optional pagination) and individual episode pages with a built-in audio player and clickable show-note links. No client-side JavaScript is required to browse or listen.

### Show page (desktop and mobile)

| English (`en`) | Japanese (`ja`) |
| --- | --- |
| ![English show page on desktop showing the Harbor Notes cover, show description, listen button, pagination, and episode list](https://raw.githubusercontent.com/simosako/rssspool/main/docs/images/home-en-desktop.png) | ![Japanese show page on desktop showing the Minato no Kiroku cover, show description, listen button, pagination, and episode list](https://raw.githubusercontent.com/simosako/rssspool/main/docs/images/home-ja-desktop.png) |
| ![English show page on a 360 px mobile viewport with no horizontal scrolling](https://raw.githubusercontent.com/simosako/rssspool/main/docs/images/home-en-mobile.png) | ![Japanese show page on a 360 px mobile viewport with no horizontal scrolling](https://raw.githubusercontent.com/simosako/rssspool/main/docs/images/home-ja-mobile.png) |

### Episode page (desktop and mobile)

| English (`en`) | Japanese (`ja`) |
| --- | --- |
| ![English episode page on desktop with back link, publication date, audio player, and clickable show-note links](https://raw.githubusercontent.com/simosako/rssspool/main/docs/images/episode-en-desktop.png) | ![Japanese episode page on desktop with back link, publication date, audio player, and clickable show-note links](https://raw.githubusercontent.com/simosako/rssspool/main/docs/images/episode-ja-desktop.png) |
| ![English episode page on a 360 px mobile viewport with audio player and wrapped show-note links](https://raw.githubusercontent.com/simosako/rssspool/main/docs/images/episode-en-mobile.png) | ![Japanese episode page on a 360 px mobile viewport with audio player and wrapped show-note links](https://raw.githubusercontent.com/simosako/rssspool/main/docs/images/episode-ja-mobile.png) |

All screenshots above were generated locally from synthetic podcast feeds and original cover artwork.

## Try it locally in 1 minute

You can preview your show locally before creating a Cloudflare account (only Node.js 24+ and a public podcast RSS URL are needed):

```sh
npx rssspool init my-podcast --rss 'https://example.com/feed.xml'
cd my-podcast
npm install
npm run preview
```

Open `dist/index.html` in your browser. When you are ready to publish on your own domain, follow the [Quick Start guide](https://github.com/simosako/rssspool/blob/main/docs/quick-start.md).

## What you need

- **To try locally:** Node.js 24 or later (includes npm) and a public podcast RSS 2.0 URL.
- **To publish on Cloudflare:** A Cloudflare account with an active domain, an unused subdomain (for example, `podcast.example.com`), and R2 Object Storage enabled in the Cloudflare Dashboard. No separate `cf` or Wrangler install is needed.
- **Optional — GitHub Actions automation:** Git and a **private** GitHub repository to edit settings in your browser and accept Dependabot updates without keeping Node.js updated locally.

## Key features

- **Clean static podcast site:** Generates your show page, optional paginated lists, individual episode pages with readable episode-number URLs (such as `/ep8.html` or `/s2-ep8.html`), and optional redirects (`redirects.txt`) for migrating from an existing site.
- **Safe show-note links and social cards:** Automatically turns safe `http://` and `https://` URLs in episode notes into clickable links, strips unsafe markup, and outputs Open Graph and X preview metadata.
- **Flexible customization:** Customize the title, top label, accent color, pagination, episode URL pattern, hidden episodes, site language, and custom CSS (`rssspool.json` and `custom.css`).
- **English and Japanese support:** Choose the site language (`en` / `ja`, or follow your RSS feed language) independently from the CLI language. Your show's own text is never translated.
- **Automatic updates and safe upgrades:** Checks your RSS feed every 15 minutes on Cloudflare, retains past episodes that leave the feed, keeps the previous version live if an update fails, and includes `rssspool upgrade` and optional [GitHub Actions automation](https://github.com/simosako/rssspool/blob/main/docs/github-actions.md) for ongoing maintenance.

## Limitations to know before publishing

- **Audio and artwork stay on your podcast host:** RssSpool links to your existing media URLs rather than copying audio files. If your host deletes an audio file, playback stops.
- **Episode history starts at your first Cloudflare sync:** Episodes removed from the RSS feed before your first sync cannot be recovered.
- **Past episodes stay online until hidden:** To take an episode offline, add it to `hiddenEpisodes` and redeploy. Hiding does not delete original media or third-party caches.
- **Pausing and full removal are manual:** Step-by-step instructions are in the [Operations guide](https://github.com/simosako/rssspool/blob/main/docs/operations.md).
- **No viewer language switcher or machine translation.**
- **Cloudflare Free tier is not guaranteed:** Review the [Costs guide](https://github.com/simosako/rssspool/blob/main/docs/costs.md) before publishing.

## Guides and reference

- [Quick Start (Local preview & publish on Cloudflare)](https://github.com/simosako/rssspool/blob/main/docs/quick-start.md) ([日本語](https://github.com/simosako/rssspool/blob/main/docs/quick-start_ja.md))
- [Configuration (Title, colors, CSS, URLs, redirects, languages)](https://github.com/simosako/rssspool/blob/main/docs/configuration.md) ([日本語](https://github.com/simosako/rssspool/blob/main/docs/configuration_ja.md))
- [GitHub Actions Automation (Optional private-repo updates & Dependabot)](https://github.com/simosako/rssspool/blob/main/docs/github-actions.md) ([日本語](https://github.com/simosako/rssspool/blob/main/docs/github-actions_ja.md))
- [Migration from an Existing Site (URL checks, redirects, DNS switch)](https://github.com/simosako/rssspool/blob/main/docs/migration.md) ([日本語](https://github.com/simosako/rssspool/blob/main/docs/migration_ja.md))
- [Operations, Troubleshooting, Secrets, and Removal](https://github.com/simosako/rssspool/blob/main/docs/operations.md) ([日本語](https://github.com/simosako/rssspool/blob/main/docs/operations_ja.md))
- [Costs and Cloudflare Free Tier Guide](https://github.com/simosako/rssspool/blob/main/docs/costs.md) ([日本語](https://github.com/simosako/rssspool/blob/main/docs/costs_ja.md))

## Support, policies, and development

- [Before you publish with RssSpool (Disclaimer)](https://github.com/simosako/rssspool/blob/main/DISCLAIMER.md) ([日本語](https://github.com/simosako/rssspool/blob/main/DISCLAIMER_ja.md))
- [Support and Compatibility Policy](https://github.com/simosako/rssspool/blob/main/docs/support.md) ([日本語](https://github.com/simosako/rssspool/blob/main/docs/support_ja.md))
- [Security Policy & Private Vulnerability Reporting](https://github.com/simosako/rssspool/blob/main/SECURITY.md) ([日本語](https://github.com/simosako/rssspool/blob/main/SECURITY_ja.md))
- [Changelog](https://github.com/simosako/rssspool/blob/main/CHANGELOG.md) ([日本語](https://github.com/simosako/rssspool/blob/main/CHANGELOG_ja.md))
- [Contributing & Local Development](https://github.com/simosako/rssspool/blob/main/CONTRIBUTING.md) ([日本語](https://github.com/simosako/rssspool/blob/main/CONTRIBUTING_ja.md))
- [MIT License](LICENSE) and [Third-Party Notices](THIRD_PARTY_NOTICES.md)

Internal design documents (Japanese): [Roadmap](https://github.com/simosako/rssspool/blob/main/docs/roadmap.md), [Architecture](https://github.com/simosako/rssspool/blob/main/docs/architecture.md), and [Usage Estimation](https://github.com/simosako/rssspool/blob/main/docs/usage-estimation.md).
