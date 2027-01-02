# GitHub Actions Automation Guide (Optional)

[日本語訳](github-actions_ja.md)

After your first local deploy, you can optionally connect your podcast project to a **private** GitHub repository. Once set up, you can edit `rssspool.json` or `custom.css` directly in your browser and merge weekly Dependabot pull requests to keep your site and RssSpool up to date — without having to maintain Node.js on your computer.

GitHub is completely optional; local-only operation continues to work without it.

## What you need

- **Node.js 24 or later** and npm (only for the initial local setup).
- **Git**.
- **Cloudflare account** (with your site already deployed once locally via [Quick Start](quick-start.md)).
- **GitHub account** (a **private** repository is required).

Global installation of `cf` or GitHub CLI (`gh`) is **not** required.

## Setup (4 steps)

### 1. Finish your first local deploy

If you have not deployed your show to Cloudflare yet, complete [Quick Start](quick-start.md) first so `.rssspool-state/deploy.json` and your sync secret exist.

> **Starting from scratch?** You can also pass `--ci github` to `npx rssspool init my-podcast --rss '...' --ci github`. After finishing your first local `npm run deploy`, run `npx rssspool ci init --force` to fill in your domain and Cloudflare account ID automatically.

### 2. Generate the GitHub Actions files

Inside your podcast project folder, run:

```sh
npx rssspool ci init
```

(Want to check what will change first? Run `npx rssspool ci init --dry-run`.)

This creates or updates three items:

- `.github/workflows/rssspool.yml` — checks pull requests automatically, deploys when you push to `main`, and adds manual buttons in the GitHub Actions tab.
- `.github/dependabot.yml` — opens weekly pull requests when new versions of `rssspool`, `cf`, or GitHub Actions are released.
- `.gitignore` — allows Git to track `.rssspool-state/deploy.json` while continuing to ignore all other temporary and secret files.

Existing workflow or Dependabot files are never overwritten unless you pass `--force`.

### 3. Push to a **private** GitHub repository

> **Private repository required:** `.rssspool-state/deploy.json` does not contain passwords or tokens, but it does contain your Cloudflare account ID, domain, and resource names. Keep this repository **Private**. As a safety guard, the workflow stops immediately if it ever detects a public repository.

Create a new **Private** repository on GitHub, then push your project (making sure `package-lock.json` and `.rssspool-state/deploy.json` are included):

```sh
git init -b main
git add .
git status
git commit -m "Set up RssSpool with GitHub Actions"
git remote add origin https://github.com/<your-user>/<your-private-repo>.git
git push -u origin main
```

Before committing, check `git status` to verify that `.rssspool-state/deploy.json` and `package-lock.json` are staged and no `.env*`, `.dev.vars*`, or `.rssspool/` files are included.

### 4. Add 2 Secrets in GitHub

Because `rssspool ci init` already writes your domain and account ID into the private workflow file, you only need to add **two** Secrets:

1. **`CLOUDFLARE_API_TOKEN`** — a Cloudflare API token limited to your account and domain zone (see [Cloudflare API token permissions](#cloudflare-api-token-permissions) below).
2. **`RSSSPOOL_PUBLISH_TOKEN`** — the sync token created during your first local deploy.

Your sync token is saved **outside** the project folder at:

```text
~/.config/rssspool/secrets/<projectId>.json
```

`npx rssspool ci init` prints the exact file path on your machine without displaying the token itself.

#### In the GitHub browser UI (standard)

1. Open your private repository on GitHub.
2. Go to **Settings** → **Secrets and variables** → **Actions**.
3. Click **New repository secret**, name it `CLOUDFLARE_API_TOKEN`, and paste your Cloudflare API token.
4. Click **New repository secret** again, name it `RSSSPOOL_PUBLISH_TOKEN`, and paste only the `publishToken` string from your local secret JSON file.

#### Optional shortcut with GitHub CLI (`gh`)

If you already use `gh`, you can register both Secrets without putting token values in your shell history:

```sh
gh secret set CLOUDFLARE_API_TOKEN
```

Paste the token when prompted and press Enter. For `RSSSPOOL_PUBLISH_TOKEN`, paste interactively or pipe only the `publishToken` field from your local secret file:

```sh
node -e '
const fs = require("node:fs");
const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
process.stdout.write(data.publishToken);
' ~/.config/rssspool/secrets/<projectId>.json | gh secret set RSSSPOOL_PUBLISH_TOKEN
```

## Day-to-day use

### Editing show settings, CSS, or redirects

Edit `rssspool.json`, `custom.css`, or `redirects.txt` in the GitHub web editor (or locally and push):

- **Pull requests:** Automatically verify your site build (`preview` and `deploy --dry-run`) without needing Secrets.
- **Pushes to `main`:** Automatically build and deploy to Cloudflare. Runs are queued one at a time so concurrent updates never collide.

### Upgrading RssSpool with Dependabot

1. Dependabot opens a weekly pull request when `rssspool` or `cf` has an update.
2. The pull request check verifies the build automatically.
3. Click **Merge** to deploy the updated version to Cloudflare.

### Manual actions from the GitHub Actions tab

Open **Actions** → **RssSpool** → **Run workflow** to run:

- **`deploy`** — rebuild and deploy the current repository contents.
- **`upgrade`** — sync project files (`package.json` / `.gitignore`) and safely redeploy.
- **`sync`** — refresh from your RSS feed immediately without redeploying.
- **`doctor`** — run read-only health checks on your live deployment.

### Approving major database upgrades

If a future RssSpool version requires an irreversible database schema upgrade on Cloudflare (cannot be rolled back):

- Normal pushes and merges **stop safely before uploading**, leaving your current site online.
- Review [CHANGELOG](../CHANGELOG.md).
- To proceed, open **Actions** → **RssSpool** → **Run workflow**, choose `deploy` or `upgrade`, check **`allow_schema_upgrade`**, and start the run.

Downgrading to an older schema is always refused even if this box is checked.

### Updating the workflow file itself

When a future RssSpool release updates the workflow template (for example, for a newer Node.js version), update `rssspool` and run:

```sh
npx rssspool ci init --force
```

Review `git diff` and commit the updated file.

## Cloudflare API token permissions

Create a custom API token in the Cloudflare Dashboard scoped **only** to your target account and domain zone:

- **Account:** `Workers Scripts: Edit`, `Workers R2 Storage: Edit` (`Read` is enough for `doctor` only), `Account Settings: Read`
- **Target Zone:** `Zone: Read`, `DNS: Read`, `Workers Routes: Edit`

**Verification note:** This list matches the API operations RssSpool calls. The strict minimum permission combination has not yet been re-verified end-to-end on a fresh Cloudflare Free account specifically with this workflow template.

## Troubleshooting

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| Fails at `Require private repository` | Repository is Public | Change repository visibility to **Private** in GitHub Settings. |
| `RSSSPOOL_DOMAIN and CLOUDFLARE_ACCOUNT_ID are not set` | Workflow was created before the first local deploy | Finish local `npm run deploy`, run `npx rssspool ci init --force`, commit `.github/workflows/rssspool.yml` and `.rssspool-state/deploy.json`, and push. |
| `Missing required GitHub Actions secret(s)` | Required Secret is missing | Add `CLOUDFLARE_API_TOKEN` and `RSSSPOOL_PUBLISH_TOKEN` under **Settings** → **Secrets and variables** → **Actions**. |
| Stopped at schema upgrade gate | New release needs an irreversible database upgrade | Check [CHANGELOG](../CHANGELOG.md), then run **Actions** → **RssSpool** → **Run workflow** with `allow_schema_upgrade` checked. |
| HTTP 409 / waiting job | Another update is already running | Wait for the active job to finish. See [Operations](operations.md). |

## Related guides

- [Quick Start](quick-start.md)
- [Configuration](configuration.md)
- [Operations, Troubleshooting, Secrets, and Removal](operations.md)
