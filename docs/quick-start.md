# Quick Start

[日本語訳](quick-start_ja.md)

This guide is split into two parts:

- **Part 1 — Try locally:** Requires only Node.js 24, npm, and a public RSS 2.0 URL. No Cloudflare account needed.
- **Part 2 — Publish on Cloudflare:** Connects a custom subdomain and deploys automated updates into your Cloudflare account.

## Part 1: Try locally (no Cloudflare account required)

### Prerequisites

- Node.js 24 or later and npm.
- A public `http://` or `https://` podcast RSS 2.0 feed URL you have permission to use (without embedded credentials).

### 1. Initialize a podcast project

Run `init` to create a standalone directory for your show. You can also pass `--lang ja` or `--lang en` to choose the CLI language (see [Configuration](configuration.md#languages)).

```sh
npx rssspool init my-podcast --rss 'https://example.com/feed.xml'
```

If you omit `--rss` in an interactive terminal, RssSpool prompts you for the feed URL. The command creates:

- `package.json` with scripts (`preview`, `doctor`, `deploy`, `sync`, `upgrade`) and dependencies (`rssspool` and `cf` at `~1.4.0`).
- `rssspool.feed.json` storing `{ "rssUrl": "..." }`.
- `rssspool.json` initialized to `{}`.
- `custom.css` initialized empty.
- `.gitignore` excluding `node_modules/`, `/dist/`, `/.rssspool/`, `/.rssspool-*/`, `.wrangler/`, `.cloudflare/`, `/.dev.vars*`, and `/.env*`.

RssSpool does not write your terminal language into `rssspool.json`.

### 2. Install dependencies and build a preview

```sh
cd my-podcast
npm install
npm run preview
```

No global `cf` or Wrangler installation is required. `npm install` places a compatible `cf` CLI (`~1.4.0`) inside this project's `node_modules` directory.

### 3. Inspect `dist/index.html`

Open the generated `dist/index.html` file in your browser (the CLI prints its `file://` URL). Check:

- Show cover, title, author, description, and episode list.
- Episode detail pages, show-note links, and `<audio>` playback.
- Pagination links (`dist/page-2.html`, etc.) if you set `episodesPerPage` in `rssspool.json`.

Notes on local previews:

- Cover artwork and audio are loaded from the original host, so an internet connection is required when browsing.
- Each run of `npm run preview` replaces the entire `dist/` directory with the current RSS contents. Do not place hand-edited files in `dist/`.
- If fetching, parsing, or validation fails, the previous `dist/` output is preserved.
- Local previews do **not** retain episodes that were already removed from the RSS feed.
- `dist/` is only for local checks and is not uploaded to Cloudflare.

If you want to customize the title, label, accent color, pagination, language, or CSS before deploying, see [Configuration](configuration.md). To manage ongoing updates via a private GitHub repository later, you can also pass `--ci github` to `init` (see [GitHub Actions](github-actions.md)).

## Part 2: Publish on Cloudflare

### Prerequisites

Before deploying, prepare and review the following:

1. Read [Before you publish with RssSpool](../DISCLAIMER.md) and the [Costs guide](costs.md).
2. A Cloudflare account with an active domain zone.
3. An **unused** subdomain under that zone (for example, `podcast.example.com`) with no existing DNS records or Worker attached.
4. **Enable R2 Object Storage manually** in the Cloudflare Dashboard for your account. RssSpool never enables R2, changes plans, or modifies billing automatically.

### 1. Run read-only diagnostics (`doctor`)

Check your Node.js version, local config, the project-local `cf` CLI (`~1.4.0`), Cloudflare prerequisites, and (for already-deployed sites with a local publish token) the live cloud runtime version and Durable Object schema version via authenticated `GET /publish`:

```sh
npm run doctor -- --domain podcast.example.com
```

**Important:** `npm run doctor` is strictly read-only. If you are not authenticated yet, **`doctor` does NOT start a browser login**; it reports that authentication is missing and exits with a non-zero status. It also lists what read-only checks cannot verify (write permissions, remaining Free tier quota, and live HTTPS/TLS reachability).

### 2. Optional: run a local dry-run build

Verify your configuration, build the Worker bundle, and run `cf` dry-run checks without writing to Cloudflare:

```sh
npm run deploy -- --dry-run --domain podcast.example.com
```

### 3. Deploy to Cloudflare

Start the interactive deployment:

```sh
npm run deploy -- --domain podcast.example.com
```

If you are not signed in yet, the interactive CLI asks whether to run browser authentication (`cf auth login`). After authentication, it:

1. Lets you select the Cloudflare account (if you have multiple) and verifies the zone, R2 availability, and absence of DNS/Worker/R2/Durable Object conflicts.
2. Prints the full deployment plan (account, custom domain, private R2 bucket, Worker with `workers.dev` and preview URLs disabled, SQLite-backed `Publisher` Durable Object, Cron `*/15 * * * *`, and `PUBLISH_TOKEN` secret action) along with a cost and billing notice.
3. Asks for explicit confirmation (`[y/N]`) before creating or modifying any cloud resources.
4. Generates a dedicated random `PUBLISH_TOKEN`, stores it in your user-private secret store outside the project directory, creates the private R2 bucket, deploys the Worker, and records resource identifiers in `.rssspool-state/deploy.json`.
5. Waits for the new Worker and Publisher Durable Object build to propagate via authenticated `GET /publish`, then triggers publication via `POST /publish`.

### 4. Verify the published site

- If the CLI prints **Publication complete** (HTTP 200), open `https://podcast.example.com/`.
- If the CLI prints **Publication accepted and running in the background** (HTTP 202), split publication is continuing via Durable Object Alarms (typically for feeds with more than 20 episodes or pages). Note the printed correlation ID and confirm completion in Cloudflare Worker logs (`publication_completed`) and by opening `https://podcast.example.com/`.
- Check the home page, `/style.css`, an episode page, show-note links, and audio playback. If `episodesPerPage` is set, also test the **Last** pagination link.
- If the initial TLS certificate takes a little longer to propagate, wait a few minutes and run `npm run sync`.

For day-to-day updates, manual sync, troubleshooting, secret protection, and manual removal, continue to [Operations](operations.md). If you prefer browser-based config edits and Dependabot upgrade PRs after your first deploy, see the optional [GitHub Actions guide](github-actions.md) (`npx rssspool ci init`).
