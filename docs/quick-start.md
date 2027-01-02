# Quick Start

[日本語訳](quick-start_ja.md)

This guide walks you through two steps:

- **Part 1 — Try locally:** Preview your podcast site on your computer with no Cloudflare account.
- **Part 2 — Publish on Cloudflare:** Put your site live on your own subdomain with automatic 15-minute updates.

## Part 1: Try locally (no Cloudflare account required)

### What you need

- **Node.js 24 or later** (includes npm).
- A public `http://` or `https://` podcast RSS 2.0 URL that you have permission to publish.

### 1. Create a project for your show

Run `init` with your podcast RSS URL (add `--lang ja` or `--lang en` if you want to switch the CLI language):

```sh
npx rssspool init my-podcast --rss 'https://example.com/feed.xml'
```

If you leave out `--rss`, the CLI prompts you for the URL. This creates a folder containing your show settings (`rssspool.feed.json`, `rssspool.json`, `custom.css`) and project scripts.

### 2. Install dependencies and build a preview

```sh
cd my-podcast
npm install
npm run preview
```

All required tools are installed inside this folder automatically — you do not need to install `cf` or Wrangler globally. The generated `package.json` also includes safe `allowScripts` and scoped `overrides` defaults; avoid running `npm audit fix --force` (which can downgrade `cf` to an incompatible version).

### 3. Open `dist/index.html`

Open the generated `dist/index.html` file in your browser (the CLI prints a clickable `file://` URL) and check:

- Your show cover, title, description, and episode list.
- An episode page, show-note links, and audio playback.

Good to know about local previews:

- Artwork and audio stream directly from your podcast host, so you need an internet connection while previewing.
- Running `npm run preview` refreshes the whole `dist/` folder from your current RSS feed (do not hand-edit files inside `dist/`). If anything fails, your previous preview stays intact.
- `dist/` is only for local viewing and is never uploaded to Cloudflare.

Want to customize the title, accent color, pagination, URLs, language, or CSS before going live? See [Configuration](configuration.md).

## Part 2: Publish on Cloudflare

### Before you start

1. Read [Before you publish with RssSpool](../DISCLAIMER.md) and the [Costs guide](costs.md).
2. Prepare a Cloudflare account with an active domain and an **unused** subdomain (for example, `podcast.example.com`).
3. **Enable R2 Object Storage manually** in the Cloudflare Dashboard for your account. RssSpool never turns on paid features or changes your billing plan automatically.

### 1. Deploy your site

Run the interactive deploy command with your chosen subdomain:

```sh
npm run deploy -- --domain podcast.example.com
```

RssSpool guides you step by step:

1. **Sign in:** If you are not signed in to Cloudflare yet, it asks to open your browser to log in.
2. **Choose account & check conflicts:** If you have multiple Cloudflare accounts, pick one. RssSpool checks that your domain zone is ready, R2 is enabled, and no existing DNS record or resource would be overwritten.
3. **Review and confirm:** It prints the exact deployment target and a cost notice, then asks for your confirmation (`[y/N]`) before creating anything.
4. **Build and publish:** Once confirmed, RssSpool sets up your Cloudflare site, saves ownership identifiers in `.rssspool-state/deploy.json` (and stores the sync secret safely outside your project folder), and publishes your first version.

### 2. Verify your live site

- When the CLI reports **Publication complete**, open `https://podcast.example.com/`.
- If your show has many episodes (typically more than 20), the CLI reports **Publication accepted and running in the background** with a Correlation ID. Wait briefly, then open `https://podcast.example.com/` (or check Cloudflare Worker logs for `publication_completed`).
- Check the home page, an episode page, show-note links, and audio playback.
- If the initial HTTPS certificate takes a few minutes to activate, wait briefly and run `npm run sync`.

### Optional checks before deploying

If you want to inspect your setup without changing anything on Cloudflare:

- **Read-only diagnostics (`doctor`):** Checks your Node.js version, config files, and Cloudflare prerequisites. If you are not logged in yet, `doctor` reports that and exits **without** starting a browser login.
  ```sh
  npm run doctor -- --domain podcast.example.com
  ```
- **Local dry-run build:** Verifies your config and builds the Worker bundle locally without touching Cloudflare.
  ```sh
  npm run deploy -- --dry-run --domain podcast.example.com
  ```

## Next steps

- **Customize appearance & URLs:** [Configuration](configuration.md)
- **Automate future edits & upgrades via GitHub (optional):** Run `npx rssspool ci init` after your first deploy and follow the [GitHub Actions guide](github-actions.md)
- **Move from an existing podcast website:** [Migration guide](migration.md)
- **Routine updates, troubleshooting, and removal:** [Operations](operations.md)
