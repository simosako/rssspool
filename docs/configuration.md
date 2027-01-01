# Configuration

[日本語訳](configuration_ja.md)

Every podcast project contains four user-editable configuration files:

- `rssspool.feed.json` — the public RSS 2.0 feed URL.
- `rssspool.json` — optional site settings (all 8 properties are optional).
- `custom.css` — optional CSS appended after the built-in stylesheet and accent color rule.
- `redirects.txt` — optional old-URL redirects (see below).

Keep the first three files in your project directory even when `rssspool.json` is `{}` and `custom.css` is empty. After changing `rssspool.json` or `custom.css`, run `npm run preview` to check locally and `npm run deploy` to update your Cloudflare site.

> **Never store secrets in these files.** Do not put API tokens, `PUBLISH_TOKEN`, private feed URLs, or signed URLs in `rssspool.feed.json`, `rssspool.json`, or `custom.css`.

## `rssspool.feed.json`

Defines the feed URL used by `preview`, `doctor`, and `deploy`. Only the `rssUrl` property is allowed; unknown properties cause a validation error.

```json
{
  "rssUrl": "https://example.com/feed.xml"
}
```

- Must be a public `http://` or `https://` URL without embedded credentials (`user:pass@`).
- Only use a feed URL you are comfortable disclosing; feed requests may appear in Worker logs or traces.
- If your podcast migrates to a new RSS URL, update `rssUrl` and run `npm run deploy`. RssSpool resets the `channel/lastBuildDate` comparison baseline for the new URL.

## `rssspool.json`

All properties are optional. Unknown properties or invalid values fail validation and preserve the last generated `dist/` or last published Cloudflare site.

### Complete example

```json
{
  "title": "Harbor Notes",
  "podcastLabel": "RADIO",
  "accentColor": "#245abc",
  "siteUrl": "https://podcast.example.com",
  "episodesPerPage": 25,
  "episodeUrlPattern": "/{year}/{month}/ep{episode}.html",
  "hiddenEpisodes": [
    "id:0123456789abcdef0123456789abcdef"
  ],
  "language": "en"
}
```

### Property reference

| Property | Type | Default (omitted) | How to reset / disable |
| --- | --- | --- | --- |
| `title` | Non-empty string | RSS `<channel><title>` | Omit `title` |
| `podcastLabel` | String | `"PODCAST"` | Omit for default; set `""` (or whitespace only) to hide |
| `accentColor` | `#RRGGBB` hex string | `#a53a18` (built-in CSS) | Omit `accentColor` |
| `siteUrl` | HTTPS origin string | Omitted (`og:url` omitted) | Omit `siteUrl` |
| `episodesPerPage` | Positive safe integer | All episodes on `index.html` | Omit `episodesPerPage` |
| `episodeUrlPattern` | Site-local `.html` path template | Episode number naming (`/ep8.html`, `/s2-ep8.html`) | Omit `episodeUrlPattern` |
| `hiddenEpisodes` | Array of hidden keys (`id:` + 32 hex) or legacy paths | `[]` (no episodes hidden) | Omit or set `[]` |
| `language` | `"en"` or `"ja"` | RSS `channel/language`, else `"en"` | Omit `language` |

To reset all site settings back to defaults, set `rssspool.json` to `{}` and empty `custom.css`, then redeploy.

### `title`

Overrides the show title displayed in the header, HTML `<title>`, and sharing tags (`og:site_name`, `og:title`, `twitter:title`). Must be a non-empty string when present.

### `podcastLabel`

Controls the small label above the show title on `index.html`.

- **Omitted or `"PODCAST"`:** Displays the default label (`● PODCAST` with the built-in CSS). Leading and trailing whitespace is trimmed; letter case is preserved. Changing between omitted and `"PODCAST"` (or trimming-only whitespace changes) produces no rebuild.
- **Custom string:** Rendered safely as plain text (HTML characters are escaped).
- **Hidden:** Set `""` (or whitespace-only string) to remove the `<small>` element, the `●` dot, and its vertical space completely.
- Non-string values fail validation.

```json
{
  "podcastLabel": ""
}
```

### `accentColor`

Sets `--accent` in the generated CSS (`#` followed by exactly 6 hexadecimal digits, case-insensitive). Used for the home label, hovered episode/navigation links, and links in episode descriptions.

### `siteUrl`

The HTTPS origin of your published site (for example, `https://podcast.example.com`). A trailing slash is normalized away.

- Paths, query strings, fragments, credentials, and `http://` are rejected.
- When set, outputs `og:url` as `https://podcast.example.com/` on the home page, `https://podcast.example.com/page-N.html` on paginated archive pages, and `https://podcast.example.com/ep56.html` for an episode at `/ep56.html`.
- When omitted, only `og:url` is omitted — RssSpool never substitutes the RSS URL or a guessed hostname.

### `episodesPerPage`

Splits visible episodes (after applying `hiddenEpisodes`, keeping RSS order with archived episodes appended) into static pages with no client-side JavaScript:

- First page: `index.html`
- Subsequent pages: `page-2.html`, `page-3.html`, ..., `page-N.html`
- When omitted, or when visible episodes are fewer than or equal to `episodesPerPage`, only `index.html` is generated with no pagination navigation.

Constraints and behavior:

- Must be a positive safe integer (`1` through `2^53 - 1`). Zero, negative numbers, decimals, strings, booleans, `null`, arrays, and objects fail validation.
- Episode URLs do **not** change when `episodesPerPage` changes.
- Because page numbers reflect list position, adding a new episode at the top shifts every subsequent list page and regenerates all list pages (see [Costs](costs.md#impact-of-pagination-and-retries)). Avoid extremely small values such as `1` on large shows.
- Removing or increasing `episodesPerPage` makes obsolete `page-N.html` pages return HTTP 404 after the next completed publication.

### `episodeUrlPattern`

Controls each episode's public URL. The value must be a site-local path starting with `/`, ending with `.html`, and built from these variables:

| Variable | Value | Missing value |
| --- | --- | --- |
| `{id}` | 12 hex chars derived from the episode GUID (or audio URL when the GUID is absent) | Always present |
| `{episode}` | `itunes:episode` normalized to a decimal integer without leading zeros | Falls back to `{id}` |
| `{season}` | `itunes:season`, normalized the same way | Falls back to `{id}` |
| `{year}`, `{month}`, `{day}` | `pubDate` converted to UTC (4-digit year, 2-digit month/day) | Falls back to `{id}` |
| `{slug}` | Title normalized with NFKC, lowercased, runs of non-letter/non-number collapsed to `-`, trimmed, and capped at 80 characters | Falls back to `{id}` |

```json
{ "episodeUrlPattern": "/{year}/{month}/ep{episode}.html" }
```

- An episode missing any value its template uses falls back to `/{id}.html`, so every episode always gets a unique URL.
- **Default (omitted):** `/ep8.html` with a season, `/s2-ep8.html`; without an episode number, the `ep8` part becomes the short ID (`/s2-4f2a839c12b7.html`). RSS order is never used as a substitute for the episode number.
- **Stable assignments:** An episode keeps its URL unless its rule or the values that rule uses change. Correcting a value the template does not use (for example, the episode number under a `{slug}` template) does not rename the episode.
- **Duplicates:** When two episodes compete for the same path, the existing assignment wins and the other episode gets `-<short id>` appended before `.html` (for example `/s2-ep56-4f2a839c12b7.html`). If even that collides, publication stops without overwriting anything.
- **Changing the rule renames episodes.** All HTML is regenerated; old URLs disappear unless you list them in `redirects.txt` (see [Migration from an existing site](migration.md)). Correcting an episode number produces the same rename behavior.
- **Reserved names** (`index.html`, `page-N.html`, `style.css`, `manifest.json`, `redirects.txt`, `current`, `publish`) and dangerous values (`.`, `..`, `%`, `\`, control characters, `?`, `#`, unknown variables, external URLs) are rejected before any output changes.
- Relative links (stylesheet, back-to-list) are generated from the path depth, so nested templates such as `/{year}/{month}/ep{episode}.html` work in local preview and on Cloudflare.

### `hiddenEpisodes`

An array of stable hidden keys in `id:` + 32 lowercase hex form, or legacy `episodes/<32 lowercase hex chars>.html` paths. Both forms identify the same episode and are normalized internally, so a rename or rule change never unhides an episode. Copy the key from the `hiddenKey` column of the preview CSV (see [Migration from an existing site](migration.md)).

- Duplicates and order are normalized automatically (deduplicated and sorted).
- You may pre-register a key before that episode appears in the feed.
- Hidden episodes are removed from list pages and redirect sources, and return HTTP 404 on direct GET/HEAD requests after publication completes.
- **Metadata is retained in SQLite.** Removing a key and redeploying republishes that episode at its current URL.
- Hiding does **not** delete original audio/artwork on the podcast host or clear external caches and social previews.

### `language`

Explicitly sets the static site UI language (HTML `lang` attribute, headings, listen button, pagination labels and `aria-label`, back link, and missing-audio notice).

- Allowed values: strictly `"en"` or `"ja"`. Any other value (including `"ja-JP"` or `"EN"`) fails validation.
- Omit `language` to derive it from the RSS feed's `channel/language` tag (or fall back to `"en"`).

## Languages

Site language and CLI language are **completely independent**.

### Site display language precedence

1. `rssspool.json` → `language` (`"en"` or `"ja"`).
2. RSS `<channel><language>` → BCP 47 primary subtag, case-insensitive (for example, `ja-JP` or `JA-jp` resolves to `"ja"`; `en-US` resolves to `"en"`).
3. Fallback when missing, invalid, or unsupported: **`"en"` (English)**.

### CLI interface language precedence

1. `--lang <en|ja>` (supported before or after subcommand, and `--lang=ja`). An invalid explicit `--lang` fails immediately without running the command.
2. `RSSSPOOL_LANG` environment variable (unsupported values fall through to the next candidate).
3. First non-empty variable among `LC_ALL`, `LC_MESSAGES`, `LANG` (`C` / `POSIX` and unsupported locales fall back to `"en"`).
4. System `Intl` locale (checked **only** when none of `LC_ALL`, `LC_MESSAGES`, `LANG` are set).
5. Fallback: **`"en"` (English)**.

`rssspool init` never writes your terminal locale into `rssspool.json`.

### Example: Japanese CLI managing an English site

Run CLI prompts and diagnostics in Japanese while keeping the generated podcast website explicitly in English:

```sh
RSSSPOOL_LANG=ja npm run doctor -- --domain podcast.example.com
```

With `rssspool.json`:

```json
{
  "language": "en"
}
```

Or pass `--lang ja` on any single command:

```sh
npx rssspool --lang ja preview
```

### What is NOT translated

RssSpool only translates fixed UI labels (`Episodes`, `Listen to episode`, pagination labels, back links, and the no-audio message). It **never** translates:

- Show title, author, or description from the RSS feed
- Episode titles or show notes
- Custom `title` or `podcastLabel` values
- URLs, slugs, or file paths

## `custom.css`

Appended after the built-in stylesheet and the `accentColor` rule:

```css
small { color: #82349b; }
```

- Keep `custom.css` in your project directory even if empty.
- Only include CSS you trust: CSS can trigger external network requests (such as fonts or background images). Do not put secrets in `custom.css`.

## `redirects.txt` (optional)

An optional UTF-8 text file listing one redirect per line for old episode URLs:

```text
# Old path -> New path (both are site-local absolute paths)
/old/show/ep8.html -> /2024/11/ep8.html
/legacy -> /
```

- Only `GET` and `HEAD` requests are redirected, with an HTTP 301 that preserves the query string (`/old/show/ep8.html?ref=blog` → `/2024/11/ep8.html?ref=blog`). Similar paths do not match.
- Blank lines and lines starting with `#` are ignored; surrounding whitespace is trimmed.
- Both sides must be site-local absolute paths (`/...`). `/` as a destination means the top page. External destinations, chained or cyclic redirects, duplicate sources, management paths, and sources that collide with generated pages are rejected before publication.
- Generated pages always win: a source that matches a generated page is rejected as a configuration error.
- If the redirect target is missing or hidden, the source also returns HTTP 404 without disclosing the target.
- Removing a rule (or the file) and redeploying restores HTTP 404 for that old path. Redirects are stored per published version, so a failed update keeps serving the previous version's redirects.
- This file is read by `preview` and bundled into the Worker by `deploy`. It is never published or delivered as a site file, and requests for `/redirects.txt` return HTTP 404.

## Rebuild scope on Cloudflare

After initial migration, Cloudflare deploys only regenerate files whose rendering inputs changed:

| Change | What gets regenerated | Reused |
| --- | --- | --- |
| `title`, show cover, `siteUrl` (add/change/remove) | All list HTML and visible episode HTML | `style.css` |
| Resolved site `language` changes | All list HTML and visible episode HTML | `style.css` |
| `podcastLabel` (change/hide/reset to default) | `index.html` only | `page-N.html`, episode HTML, `style.css` |
| `episodesPerPage` (add/change/remove) | List pages (`index.html`, `page-N.html`) only | Episode HTML, `style.css` |
| Prepending a new episode while paginated | All shifted list pages + new episode HTML | Unchanged episode HTML, `style.css` |
| `accentColor` or `custom.css` only | `style.css` only | All HTML |
| Single episode description or `itunes:image` change | That episode HTML only (plus its list page if title/date changed) | All other HTML, `style.css` |
| `episodeUrlPattern` change or any rename (including an episode-number correction) | All HTML | `style.css` when unchanged |
| `redirects.txt` change | `manifest.json` only | All HTML and `style.css` |

## Show-note links and social sharing previews

### Show-note links

Episode descriptions convert valid absolute `http://` and `https://` URLs (without embedded credentials) and linked anchor text into clickable links. Relative paths and unsupported schemes remain plain text. RSS formatting tags and event attributes are stripped. The show description on the home page is displayed as plain text.

### Open Graph and X `summary` cards

Every page `<head>` includes Open Graph (`og:type`, `og:site_name`, `og:title`, `og:description`, `og:image`, `og:url`) and X `summary` card tags (`twitter:card`, `twitter:title`, `twitter:description`, `twitter:image`):

- **Description:** Whitespace and newlines collapsed, truncated to 200 Unicode code points. Omitted if empty (episode pages do not fall back to the show description).
- **Image:** Home and archive pages use the show cover. Episode pages prefer a valid `<item>`-level `itunes:image` (absolute HTTP/HTTPS without credentials) and fall back to the show cover. Omitted if neither is valid. Body and navigation images always use the show cover.
- **URL:** `og:url` is output only when `siteUrl` is configured.
- Actual appearance on X or social platforms depends on each platform's fetcher and cache; live rendering on X has not been verified by the project.
