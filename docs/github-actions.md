# GitHub Actions Automation Guide (Optional)

[日本語訳](github-actions_ja.md)

After your first local deploy, you can optionally hand off ongoing updates and RssSpool upgrades to a **private** GitHub repository using GitHub Actions and Dependabot. Editing `rssspool.json` or `custom.css` in your browser and merging Dependabot pull requests then updates your Cloudflare site automatically.

Your existing local-only workflow remains fully supported without GitHub.

## Prerequisites

- **Node.js 24 or later** and npm (for the initial local setup only).
- **Git**.
- **Cloudflare account** with an active domain zone and R2 Object Storage enabled manually.
- **GitHub account** (a **private** repository is required).

Global installation of `cf` or GitHub CLI (`gh`) is **not** required.

## Setup steps

### 1. Start from a deployed project (or initialize with `--ci github`)

If you already deployed your show locally (see [Quick Start](quick-start.md)), go directly to Step 2.

If you are creating a brand-new project and want the GitHub Actions files included right away:

```sh
npx rssspool init my-podcast --rss 'https://example.com/feed.xml' --ci github
cd my-podcast
npm install
npm run preview
npm run deploy
```

When initialized with `--ci github`, the generated workflow contains empty placeholders for `RSSSPOOL_DOMAIN` and `CLOUDFLARE_ACCOUNT_ID` so it cannot run accidentally before the first local deploy. Once your first local `npm run deploy` finishes, run `npx rssspool ci init --force` to fill them in from `.rssspool-state/deploy.json`.

### 2. Generate the GitHub Actions configuration

Inside your deployed podcast project directory, preview what will be created without writing any files:

```sh
npx rssspool ci init --dry-run
```

Then generate the files:

```sh
npx rssspool ci init
```

This creates or updates three items:

- `.github/workflows/rssspool.yml` — self-contained workflow that validates pull requests without secrets, deploys on pushes to `main`, and supports manual actions from the GitHub Actions tab.
- `.github/dependabot.yml` — weekly Dependabot checks for `rssspool` and `cf` (grouped into one PR) and for `github-actions`.
- `.gitignore` — appends three rules so Git tracks **only** `.rssspool-state/deploy.json` while continuing to ignore all other `.rssspool-*` directories, `.rssspool/`, and secret files:
  ```gitignore
  !/.rssspool-state/
  /.rssspool-state/*
  !/.rssspool-state/deploy.json
  ```

If you already have `.github/workflows/rssspool.yml` or `.github/dependabot.yml`, `rssspool ci init` refuses to overwrite them unless you pass `--force`.

### 3. Push to a **private** GitHub repository

> **Private repository required:** `.rssspool-state/deploy.json` contains non-secret deployment identifiers (`accountId`, `zoneId`, `hostname`, `workerName`, `bucketName`, etc.). Keep the repository **private**. The workflow checks `github.event.repository.private` as its very first step and stops immediately on public repositories.

Create a new **Private** repository on GitHub, then commit and push your project files (including `.rssspool-state/deploy.json`, `.github/workflows/rssspool.yml`, `.github/dependabot.yml`, and `.gitignore`):

```sh
git init -b main
git add .
git status
git commit -m "Set up RssSpool with GitHub Actions"
git remote add origin https://github.com/<your-user>/<your-private-repo>.git
git push -u origin main
```

Double-check `git status` before committing to confirm that `.rssspool-state/deploy.json` is staged and that no secret files, `.env*`, `.dev.vars*`, or `.rssspool/` files are included.

### 4. Register 2 GitHub Actions secrets

Because `rssspool ci init` records your hostname and account ID inside the private workflow's `env` block, you only need to register **two** repository secrets:

- `CLOUDFLARE_API_TOKEN` — a Cloudflare API token scoped to your target account and zone (see [Cloudflare API token permissions](#cloudflare-api-token-permissions) below).
- `RSSSPOOL_PUBLISH_TOKEN` — the existing `publishToken` generated during your first local deploy.

By default, your existing `publishToken` lives **outside** the project directory at:

```text
~/.config/rssspool/secrets/<projectId>.json
```

(Or under `$XDG_STATE_HOME/rssspool/secrets/`, `$XDG_CONFIG_HOME/rssspool/secrets/`, or `$RSSSPOOL_SECRET_DIR/` if customized.) `rssspool ci init` prints the exact file path without printing the token value.

#### Browser setup (standard)

1. Open your private repository on GitHub.
2. Go to **Settings** → **Secrets and variables** → **Actions**.
3. Click **New repository secret**.
4. Create `CLOUDFLARE_API_TOKEN` and paste your Cloudflare API token.
5. Click **New repository secret** again, create `RSSSPOOL_PUBLISH_TOKEN`, and paste only the `publishToken` string from your local secret JSON file.

#### Optional `gh` CLI shortcut

If you already use GitHub CLI (`gh`), you can set both secrets safely without putting their values into command-line arguments or shell history:

```sh
gh secret set CLOUDFLARE_API_TOKEN
```

Paste the token when prompted and press Enter. For `RSSSPOOL_PUBLISH_TOKEN`, either run `gh secret set RSSSPOOL_PUBLISH_TOKEN` interactively, or read only the `publishToken` field from your local secret file via Node.js:

```sh
node -e '
const fs = require("node:fs");
const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
process.stdout.write(data.publishToken);
' ~/.config/rssspool/secrets/<projectId>.json | gh secret set RSSSPOOL_PUBLISH_TOKEN
```

Replace `<projectId>` with the value printed by `npx rssspool ci init` (or found in `.rssspool-state/deploy.json`).

## Day-to-day operations

### Updating show settings, CSS, or redirects

Edit `rssspool.json`, `custom.css`, or `redirects.txt` in the GitHub web editor (or locally and push):

- **On a pull request:** The workflow runs `npm ci`, `npm run preview`, and `npm run deploy -- --dry-run` without accessing any Secrets.
- **On push to `main`:** The workflow runs `npm run preview` and `npm run deploy -- --domain "$RSSSPOOL_DOMAIN" --yes`.

Only one deployment runs at a time (`concurrency: rssspool-deploy`, `cancel-in-progress: false`).

### Updating RssSpool via Dependabot PRs

Dependabot checks weekly for updates to `rssspool`, `cf` (grouped as `rssspool-runtime`), and `github-actions`:

1. Dependabot opens a pull request.
2. The PR check verifies installation, `preview`, and `deploy --dry-run` without needing Secrets.
3. Review the changelog if needed and merge the pull request.
4. Merging to `main` deploys the updated build automatically.

### Running manual operations (`workflow_dispatch`)

Open the **Actions** tab → **RssSpool** → **Run workflow** to choose:

- **`action`:**
  - `deploy` — rebuild and deploy the current repository state.
  - `upgrade` — sync project scaffolding (`package.json` / `.gitignore`) and safely redeploy.
  - `sync` — trigger immediate RSS publication without redeploying.
  - `doctor` — run read-only diagnostics against the deployed site.
- **`allow_schema_upgrade`:** checkbox (default **unchecked**).

### Approving irreversible schema upgrades

If a new RssSpool release requires an irreversible Durable Object SQLite schema upgrade:

- Automatic `main` pushes and normal manual runs (`allow_schema_upgrade` unchecked) **stop safely before uploading**. Your live site continues serving unchanged.
- Review the release notes in [CHANGELOG](../CHANGELOG.md).
- To authorize the migration, open **Actions** → **RssSpool** → **Run workflow**, select `deploy` or `upgrade`, check **`allow_schema_upgrade`**, and start the run.

Downgrades to an older schema are always rejected regardless of this checkbox.

### Refreshing the workflow template later

When a future RssSpool release updates the recommended workflow template (for example, a newer Node.js LTS version), update `rssspool` and re-run:

```sh
npx rssspool ci init --force
```

Review `git diff` and commit the updated workflow file.

## Cloudflare API token permissions

Scope the token to **only** the target Cloudflare account and target domain zone:

- **Account:**
  - `Workers Scripts: Edit`
  - `Workers R2 Storage: Edit` (`Read` is enough for `doctor` only)
  - `Account Settings: Read`
- **Target Zone:**
  - `Zone: Read`
  - `DNS: Read`
  - `Workers Routes: Edit`

**Verification note:** This permission list reflects the Cloudflare API operations RssSpool calls. The strict minimum permission combination has not yet been re-verified end-to-end on a fresh Cloudflare Free account specifically for this GitHub Actions template.

## Troubleshooting

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| Fails at `Require private repository` | Repository visibility is Public | Change the repository to **Private** in GitHub Settings. Do not bypass this check. |
| `RSSSPOOL_DOMAIN and CLOUDFLARE_ACCOUNT_ID are not set` | Workflow was generated before the first local deploy | Finish local `npm run deploy`, run `npx rssspool ci init --force`, commit `.github/workflows/rssspool.yml` and `.rssspool-state/deploy.json`, and push. |
| `Missing required GitHub Actions secret(s)` | One or both Secrets are not registered | Add `CLOUDFLARE_API_TOKEN` and `RSSSPOOL_PUBLISH_TOKEN` under **Settings** → **Secrets and variables** → **Actions**. |
| Stopped at schema upgrade gate | New RssSpool build needs an irreversible DO SQLite schema upgrade | Review [CHANGELOG](../CHANGELOG.md), then run **Actions** → **RssSpool** → **Run workflow** with `allow_schema_upgrade` checked. |
| HTTP 409 / waiting job | Another publication or deployment is in progress | Wait for the queued job or active publication to finish. See [Operations](operations.md) for details. |

## Related guides

- [Quick Start](quick-start.md)
- [Configuration](configuration.md)
- [Operations, Troubleshooting, Secrets, and Removal](operations.md)
