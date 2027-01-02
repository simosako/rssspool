# Operations, Troubleshooting, and Removal

[日本語訳](operations_ja.md)

This guide covers CLI commands, routine updates, incident response, secret protection, non-interactive API token usage, pausing updates, and manual removal.

## CLI command reference

Verified against `rssspool --help` and each subcommand's `--help` (both English and Japanese):

| Command | Purpose |
| --- | --- |
| `rssspool init <directory> [--rss <url>] [--ci github]` | Create a standalone podcast site project with local preview and Cloudflare deploy scripts (optionally generating GitHub Actions files) |
| `rssspool preview [--rss <url>]` | Generate a local static site in `dist/` using `rssspool.json`, `custom.css`, and `rssspool.feed.json` (`--rss` overrides temporarily) |
| `rssspool doctor [--domain <hostname>] [--no-update-check]` | Run read-only diagnostics on Node.js, local config, local `cf` CLI (`~1.4.0`), project scaffolding drift, Cloudflare auth, zone, R2, resource conflicts, live cloud runtime/schema status, and available npm updates (never starts login) |
| `rssspool deploy [--domain <hostname>] [--yes] [--dry-run] [--allow-schema-upgrade] [--rotate-publish-token]` | Build and deploy the Worker to Cloudflare using the project-local `cf` CLI |
| `rssspool sync [--domain <hostname>]` | Request authenticated manual publication on the deployed site without redeploying |
| `rssspool upgrade [--domain <hostname>] [--yes] [--dry-run] [--allow-schema-upgrade] [--rotate-publish-token] [--skip-deploy]` | Check Node.js requirements, non-destructively sync `package.json` and `.gitignore`, and safely upgrade an existing Cloudflare deployment |
| `rssspool ci init [--force] [--dry-run]` | Generate a private-repository GitHub Actions workflow, Dependabot config, and `.gitignore` rules tracking only `.rssspool-state/deploy.json` |

Global options:

- `--lang <en|ja>` — set CLI language (overrides `RSSSPOOL_LANG` and OS locale; works before or after the subcommand, or as `--lang=ja`).
- `-h`, `--help` — show help (`rssspool help <command>` also works).
- `-v`, `--version` — show package version.

Inside an initialized project, run them via npm scripts (e.g., `npm run preview`, `npm run doctor -- --domain podcast.example.com`, `npm run deploy -- --domain podcast.example.com`, `npm run sync`, `npm run upgrade`).

## Routine operations

### Automatic 15-minute RSS checks

Every deployed Worker registers a Cron trigger on `*/15 * * * *` (every 15 minutes). On each run, the SQLite-backed `Publisher` Durable Object:

1. Checks the RSS feed using conditional headers (`If-None-Match` / `If-Modified-Since`) when available.
2. Applies `channel/lastBuildDate` rollback protection for the same configured `rssUrl`: responses with a valid timezone-qualified `lastBuildDate` (up to 15 minutes ahead of fetch time) older than the stored baseline are ignored, while still applying pending config/CSS changes or retrying failed publications. Responses missing `lastBuildDate`, with invalid/far-future dates, or with an identical timestamp are compared normally. Changing `rssUrl` resets the baseline.
3. Merges new/updated episodes with retained archived episodes, calculates changed fingerprints, saves only changed files (up to 20 lists or episodes per batch via Alarms), updates `manifest.json` and `current`, and then runs garbage collection on unreferenced owned R2 keys (up to 500 keys per Cron run, protecting the current version, previous version, and any in-flight staging version).

### Episode retention (Cloudflare vs local preview)

- **Cloudflare deployment:** Episodes remain stored in Durable Object SQLite after they leave the RSS feed, keeping their existing URLs live. Episodes removed from the feed *before* the first Cloudflare sync cannot be recovered. Episodes without a `<guid>` change URL if their enclosure audio URL changes.
- **Local `npm run preview`:** Rebuilds `dist/` strictly from the current RSS feed with no history database and no `channel/lastBuildDate` rollback protection. Episode URLs are allocated fresh from the current naming rule, so they can differ from the published Cloudflare URLs when history exists. `.rssspool/episodes.csv` (title, pubDate, hidden key, path) is a local-only aid for checking URLs; see [Migration from an existing site](migration.md).
- Audio files and cover images are always loaded from the original host in v1.0.

### Episode URLs and corrections

Episode URLs follow `episodeUrlPattern` (see [Configuration](configuration.md#episodeurlpattern)); by default episode numbers are preferred (`/ep8.html`, `/s2-ep8.html`) with a short-ID fallback. Assignments are stored in SQLite and kept stable across syncs and restarts. When you correct an episode number (or any value the naming rule uses), affected episodes are renamed, all HTML is regenerated, and the old URLs disappear unless you list them in `redirects.txt`. A rule change also renames episodes, including those no longer in the RSS feed, using the stored history. Publication failures during a rename keep serving the previous version; the retry resumes without duplicating work.

### Redirects for old URLs

`redirects.txt` maps old paths to new ones with HTTP 301 on `GET`/`HEAD` (query preserved). See [Configuration](configuration.md#redirectstxt-optional) for the format and [Migration from an existing site](migration.md) for the workflow. Invalid redirect configurations fail publication while the previous version keeps serving, and the structured log shows the failing field (`redirects.txt`).

### Configuration and CSS updates

Edit `rssspool.json` or `custom.css`, optionally check locally with `npm run preview`, and run:

```sh
npm run deploy
```

Changes are bundled into the Worker and applied even when the RSS feed returns HTTP 304. Before triggering publication, `deploy` verifies via authenticated `GET /publish` and `x-rssspool-build-id` that both the edge Worker and the `Publisher` Durable Object are serving the new build, preventing accidental publication against a propagating older version.

### Manual sync

Trigger an immediate RSS check and publication without redeploying:

```sh
npm run sync
```

If you pass `RSSSPOOL_PUBLISH_TOKEN` in an environment without an out-of-project trusted target record (such as CI), you must also pass `--domain <hostname>` explicitly:

```sh
npm run sync -- --domain podcast.example.com
```

### Checking for updates (`rssspool doctor`)

`npm run doctor` performs read-only checks without modifying local files or Cloudflare resources. In addition to checking prerequisites and resource conflicts, it warns when:

- **Project scaffolding has updates:** `package.json` (`dependencies.cf` range or missing standard `scripts`) or `.gitignore` differs from the current template (suggesting `npm run upgrade`).
- **Cloud runtime differs from local:** The live Worker is legacy `v1.0.0`, runs a different RssSpool version or `compatibility_date`, or has a pending irreversible Durable Object SQLite schema migration (`doSchemaVersion < targetSchemaVersion`).
- **Node.js is at the minimum supported line:** Node.js satisfies `engines.node` but is below the recommended line for future releases.
- **A newer stable RssSpool version is on npm:** `doctor` queries `https://registry.npmjs.org/rssspool/latest` with a 3-second timeout and `redirect: "manual"`. Patch/minor updates suggest `npm install rssspool@latest && npx rssspool upgrade`; major updates point to [CHANGELOG](../CHANGELOG.md). Failures, timeouts, redirects, or invalid responses are non-fatal (recorded as unverified). `preview`, `deploy`, `sync`, and `upgrade` never query the npm registry automatically.

To suppress the npm registry check:

- Pass `--no-update-check` (`npm run doctor -- --no-update-check`).
- Set `CI` (any non-empty value), `RSSSPOOL_NO_UPDATE_CHECK=1`, or `NO_UPDATE_NOTIFIER=1` (case-insensitive `1`, `true`, or `yes`).

Even when Cloudflare is unauthenticated or local `cf` is missing, `doctor` still prints the local Node.js status, scaffolding drift warning, and (unless suppressed) the npm update check result.

### Updating RssSpool (`rssspool upgrade`)

Update inside your podcast project directory while keeping `rssspool.feed.json`, `rssspool.json`, `custom.css`, `redirects.txt` (if used), and `.rssspool-state/deploy.json`:

```sh
npm install rssspool@latest
npx rssspool upgrade --dry-run
npx rssspool upgrade
```

Once `package.json` has been synced with the `upgrade` script, you can run `npm run upgrade -- --dry-run` and `npm run upgrade` for future updates.

What `rssspool upgrade` does:

1. **Node.js requirement check:** Verifies that your Node.js version satisfies `engines.node` (for example, `>=24`).
2. **Non-destructive project scaffold sync:** Updates `dependencies.cf` in `package.json` to the recommended patch-tracking range (`~1.4.0`, compatible with `1.4.x`), adds any missing standard `scripts` (`preview`, `doctor`, `deploy`, `sync`, `upgrade`), and appends missing entries to `.gitignore` — without overwriting custom `package.json` fields, custom scripts, or user `.gitignore` entries. Use `--dry-run` to preview all file and cloud changes with zero writes.
3. **Local `cf` compatibility check:** Verifies that `node_modules/cf` satisfies `~1.4.0` (never falling back to a global `cf` on `PATH`). If missing or out of range, interactive runs offer to run `npm install`; non-interactive runs stop and ask you to run `npm install` first.
4. **Safe cloud redeploy:** If `--skip-deploy` is passed or the project has not been deployed yet, `upgrade` stops cleanly after local sync and directs you to `npm run deploy` (it never creates new Cloudflare resources unexpectedly). For already-deployed sites, it queries authenticated `GET /publish` for the live cloud runtime state and runs the full pre-upload verification and redeploy workflow.

#### Schema migration gate and downgrade protection

- **Live cloud status as single source of truth:** `doctor`, `deploy`, and `upgrade` query authenticated `GET /publish` directly for the running `rssspoolVersion`, `compatibilityDate`, and Durable Object SQLite schema version (`doSchemaVersion`). RssSpool does not cache `compatibilityDate` or `doSchemaVersion` in `.rssspool-state/deploy.json`. Legacy v1.0.0 Workers (without extended status fields) are handled seamlessly as `doSchemaVersion = 1`.
- **Forward-only schema migrations:** Durable Object SQLite tracks its schema version in a dedicated `schema_version` table and applies forward migrations (`v1 → v2 → ...`) atomically one step at a time inside `blockConcurrencyWhile`. **Reverse migrations are not supported.**
- **Pre-upload confirmation for irreversible upgrades:** Whenever a deployment would increase `doSchemaVersion` (or when live status cannot be verified for a build targeting schema `v2+`), `deploy` and `upgrade` warn before uploading that the migration cannot be rolled back. Interactive runs ask for explicit confirmation; non-interactive runs require `--allow-schema-upgrade` in addition to `--yes` (`--yes` alone refuses to proceed).
- **Downgrade rejection (fail-closed, site stays online):** If the cloud Durable Object schema is newer than the local RssSpool build, `deploy` and `upgrade` refuse to upload regardless of `--yes` or `--allow-schema-upgrade`. On the Worker side as well, a downgraded Durable Object rejects all write/publish operations (HTTP 426, structured log `schema_downgrade_rejected`) while R2 static site delivery (`GET`/`HEAD`) continues uninterrupted.

Review [CHANGELOG](../CHANGELOG.md) before updating for any breaking changes or dependency notes, and see the [Support and Compatibility Policy](support.md) for version support, SemVer, runtime, and deprecation rules.

### HTTP 200 vs HTTP 202

When `deploy` or `sync` triggers publication (`POST /publish`):

- **HTTP 200 (`Publication complete`):** Publication finished within that single request. Verify `https://<your-domain>/`.
- **HTTP 202 (`Publication accepted and running in the background`):** Split publication (typically feeds/lists exceeding 20 changed files) is continuing via Durable Object Alarms. Save the printed **Correlation ID** and check Cloudflare Worker logs for that `version`:
  - `publication_accepted` — batch progress (`stage`, `position`, `total`)
  - `publication_completed` — finished and switched live
  - `publication_restarted` — job was restarted (`previous`, `reason`)
  - `publication_failed` — stopped (`stage`); previous published site stays online
  - `publication_retry` — transient R2 error `10001` retried (`stage`, `retries`)

During the very first publication, visitors see HTTP 404 until completion. During subsequent updates, visitors continue seeing the previous published version.

### Emergency episode takedown

If you must hide an episode immediately:

1. Find the episode's hidden key (`id:` + 32 lowercase hex chars). Easiest source: the `hiddenKey` column of `.rssspool/episodes.csv` from `npm run preview`. The legacy form `episodes/<32 lowercase hex chars>.html` is also accepted.
2. Add it to `hiddenEpisodes` in `rssspool.json`.
3. Run `npm run deploy` (if `202`, wait for `publication_completed`).
4. Confirm with a direct request that the episode URL returns **HTTP 404** and that it no longer appears on `index.html` or `page-N.html`. Hiding also removes the episode from any redirect source, so old links return 404 without disclosing the target.

Limits to remember:

- Hiding does **not** erase metadata from Durable Object SQLite.
- Hiding does **not** delete or stop audio/artwork on the original podcast host.
- Hiding does **not** clear third-party caches, RSS readers, or social media preview caches.
- In R2, the previous version's HTML stays protected until the next publication completes and replaces the `previous` role, after which Cron garbage collection deletes unreferenced owned keys (up to 500 keys per Cron). Keep the R2 bucket private.

## Troubleshooting

Check Cloudflare Worker logs for structured events: `scheduled_publication_failed`, `publisher_rpc_failed`, `invalid_site_settings`, `schema_downgrade_rejected`, `publication_failed`, `publication_retry`, `gc_failed`, and `gc_completed`.

| Symptom | Likely cause | What to check and how to recover |
| --- | --- | --- |
| Node.js version or local `cf` out of range | Node.js below `>=24`, or `node_modules/cf` outside `~1.4.0` | Upgrade Node.js to 24+, or update local `cf` with `npm install cf@~1.4.0` (or `npm run upgrade`). Global `cf` on `PATH` is never used. |
| `npm warn install-scripts` (`esbuild`, `workerd`) or `npm audit` reporting `ws` via `miniflare` | Newer npm (`allowScripts`) warns on `esbuild`/`workerd` postinstall scripts, or `cf` → `miniflare` pins a vulnerable `ws` (`<=8.23.3`) in older projects | Do **not** run `npm audit fix --force` (it downgrades `cf` to an incompatible version). Update RssSpool and run `npm run upgrade` followed by `npm install` to add the safe `allowScripts` (`esbuild: false`, `workerd: false` — both work via `optionalDependencies` without running postinstall) and scoped `overrides` (`miniflare` → `ws@>=8.0.0 <=8.23.3`: `^8.23.4`). Existing explicit entries you added are preserved. |
| Downgrade rejected / HTTP 426 / `schema_downgrade_rejected` | Cloud Durable Object SQLite schema is newer than the local or deployed RssSpool build | Reverse migrations are not supported. Existing published pages remain online via R2. Upgrade RssSpool (`npm install rssspool@latest`) and run `npm run upgrade`. |
| Non-interactive deploy stopped at schema upgrade gate | New RssSpool build requires an irreversible DO SQLite schema upgrade (or live status could not be verified) | Review the release notes, confirm you want to apply the irreversible migration, and re-run with `--allow-schema-upgrade` in addition to `--yes`. |
| Unauthenticated / expired token | Missing or expired OAuth profile or `CLOUDFLARE_API_TOKEN` | Run `npm run deploy` interactively to re-authenticate via `cf auth login`, or refresh `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Note `doctor` never starts login. |
| Permission denied (403 / forbidden) | Missing account or zone API permission | Re-authenticate via OAuth or check the API token permission checklist below. |
| Resource / target conflict (`worker_conflict`, `dns_conflict`, `r2_conflict`, `do_conflict`, `trusted-target` mismatch) | Existing Worker, custom domain, DNS record, R2 bucket (`creation_date` mismatch or public access enabled), non-SQLite DO, or tampered `.rssspool-state/deploy.json` | Inspect resources in the Cloudflare Dashboard. RssSpool refuses to adopt/overwrite unverified resources. Choose an unused subdomain, disable public `r2.dev`/custom domain on R2, or clean up a leftover failed first deploy manually. |
| DNS error / Cloudflare 1104 / TLS timeout | Propagation delay immediately after first deploy | Wait a few minutes, check custom domain status in Dashboard, then run `npm run sync`. |
| Propagation timeout or HTTP 412 | Newly deployed Worker or `Publisher` DO has not finished propagating | Wait briefly for Cloudflare propagation and run `npm run sync`. Publication was not executed against the older build. |
| HTTP 401 / 403 / 503 on `/publish` | Propagating secret/Worker right after deploy, or mismatched/missing `PUBLISH_TOKEN` | Right after deploy, wait briefly and retry `npm run sync`. If it persists, verify `RSSSPOOL_PUBLISH_TOKEN` or your secret store before rotating with `npm run deploy -- --rotate-publish-token`. |
| HTTP 409 | Another publication is already running | Wait for the active job to finish and check Worker logs before running `npm run sync`. |
| HTTP 422 | Invalid `rssspool.json` setting | Search Worker logs for `invalid_site_settings` (`field`), fix `rssspool.json`, verify with `npm run preview`, and run `npm run deploy`. Previous site remains live. |
| HTTP 502 / RSS fetch failure | RSS unreachable, invalid XML, Worker limit, or DO/R2 binding failure | Test the feed with `npm run preview`, inspect `publisher_rpc_failed` / `publication_failed` (`stage`) in logs, and check account quotas. Note 502 alone does not prove the RSS feed failed. |
| Stopped mid-publication (`stage`: `migrate`, `sync`, `lists`, `css`, `episodes`, `manifest`, `alarm`, `switch`) | Interrupted batch or transient failure | Resolve the underlying cause, then wait for the next 15-minute Cron or run `npm run sync`. The job resumes from the saved batch (up to 20 lists/episodes per step). |
| `Exceeded allowed rows written in Durable Objects free tier.` | Account-wide DO SQLite daily write quota exhausted (resets 00:00 UTC) | Avoid repeated manual retries. Wait for the daily reset and check whether the next scheduled Cron recovers automatically. |
| R2 internal error `10001` | Transient R2 write failure | RssSpool automatically retries only the failed write after 200 ms, 500 ms, and 1,000 ms (up to 3 retries / 4 attempts total, logged as `publication_retry`). If all attempts fail (`publication_failed`), wait for the next Cron or run `npm run sync`. |
| Previously live page suddenly returns 404 | Episode added to `hiddenEpisodes`, pagination changed, or R2 object missing | Check `hiddenEpisodes` and `episodesPerPage` first. `npm run sync` does **not** automatically repair deleted R2 objects; pause updates and restore the missing key from backup if deleted accidentally. |
| `gc_failed` in logs | Garbage collection could not verify `current` or delete old keys | Does not roll back the live site; GC retries on the next successful Cron. Check Worker logs and R2 status. |

### Retry vs rotating `PUBLISH_TOKEN`

- **Prefer retrying `npm run sync`** for transient TLS/DNS delays, propagation waits, HTTP 409, HTTP 502, R2 `10001`, or brief post-deploy HTTP 401/503 responses.
- **Rotate with `npm run deploy -- --rotate-publish-token`** only when a token is suspected compromised, lost from the local secret store, or persistently rejected after propagation. If the Worker upload fails, RssSpool keeps the previous local token. If the upload succeeds but `deploy_triggers` fails, the new token is already saved. Resolve the trigger error and run `npm run deploy` without rotating again.

## Local state, secrets, and machine migration

- **`.rssspool-state/deploy.json`:** Stores non-secret resource identifiers (`projectId`, `accountId`, `zoneId`, `hostname`, `workerName`, `bucketName`, `workerId`, `r2CreationDate`, `customDomainId`, `buildId`, `stage`). Keep it private and back it up; losing it prevents RssSpool from proving ownership of existing resources.
- **User-private secret store (outside the project directory):**
  - Default location: `${XDG_STATE_HOME:-${XDG_CONFIG_HOME:-~/.config}}/rssspool/secrets/` (overridable via `RSSSPOOL_SECRET_DIR`).
  - Contains `<projectId>.json` (`PUBLISH_TOKEN`) and `targets/<projectId>.json` (trusted target binding), written with directory mode `0700` and file mode `0600`.
- **`RSSSPOOL_PUBLISH_TOKEN`:** Optional environment variable for CI/non-interactive use. Must be at least 16 characters with no whitespace and must differ from `CLOUDFLARE_API_TOKEN`. RssSpool never writes it to disk.
- **Moving to another machine or losing local files:** Back up `rssspool.feed.json`, `rssspool.json`, `custom.css`, `.rssspool-state/deploy.json`, and the secret/target JSON files securely. RssSpool will **not** adopt existing cloud resources without a complete `deploy.json`. If only the secret file is lost while `deploy.json` is intact, either supply `RSSSPOOL_PUBLISH_TOKEN` with `--domain` or rotate the token after verifying ownership.

## Non-interactive / CI deployment (API token)

If you want a ready-made private-repository GitHub Actions and Dependabot setup (requiring only 2 Secrets: `CLOUDFLARE_API_TOKEN` and `RSSSPOOL_PUBLISH_TOKEN`), run `npx rssspool ci init` after your first local deploy and follow the [GitHub Actions guide](github-actions.md).

For automated or headless environments, set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` from your secret manager and pass `--domain` and `--yes`:

```sh
CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... \
  npm run deploy -- --domain podcast.example.com --yes
```

For existing deployments, `--yes` alone intentionally stops before uploading if an irreversible Durable Object SQLite schema upgrade is required. After reviewing the release notes, pass `--allow-schema-upgrade` explicitly alongside `--yes` (for either `deploy` or `upgrade`).

Reference API token permissions (target account/zone only):

- **Account:** `Workers Scripts: Edit`, `Workers R2 Storage: Edit` (`Read` is sufficient for `doctor`), `Account Settings: Read`
- **Target Zone:** `Zone: Read`, `DNS: Read`, `Workers Routes: Edit`

**Unverified scope:** This list reflects the operations RssSpool invokes — the strict minimum permission combination, real desktop OAuth browser login flow, and non-Linux operating systems (macOS / Windows) have not yet been verified end-to-end.

## Pausing updates and manual removal

RssSpool v1.0 does **not** include an automatic pause or uninstall command.

### Pause automatic updates (keep site online)

1. In the Cloudflare Dashboard, open your Worker (find `workerName` in `.rssspool-state/deploy.json`) → **Settings** → **Triggers** → remove the `*/15 * * * *` Cron trigger.
2. Wait for any in-flight Alarm batch to finish (removing the Cron does not cancel already-scheduled Alarms).
3. Your site remains live and `npm run sync` still works manually.
4. To resume automatic updates, restore `*/15 * * * *` or run `npm run deploy`.

### Manual full removal

> **Warning:** Deleting the Durable Object permanently erases episode metadata and sync history, including episodes already removed from your RSS feed. Emptying the R2 bucket permanently deletes all live, previous, and staging HTML/CSS files. Your original RSS feed and hosted audio are **not** affected. Back up anything you need first.

Confirm the exact names in `.rssspool-state/deploy.json` (`workerName`, `bucketName`, `hostname`, `projectId`) so you do not touch unrelated resources:

1. **Remove Cron & detach custom domain:** In the Cloudflare Dashboard, remove the Worker's Cron trigger and detach the custom domain (`hostname`). If any dedicated DNS record for `hostname` remains, delete only that record.
2. **Delete the Worker:** Delete `workerName` from Workers & Pages. Confirm the Worker's `Publisher` Durable Object namespace is also removed.
3. **Empty and delete the R2 bucket:** Delete all objects inside `bucketName` (including `current` and all version prefixes), then delete the empty bucket.
4. **Verify cloud cleanup:** Re-check Workers, Durable Objects, Custom Domains, DNS records, and R2 buckets to confirm zero leftovers.
5. **Clean up local state & credentials:** Delete `<projectId>.json` and `targets/<projectId>.json` from your secret store, remove `.rssspool-state/`, and revoke any API token created specifically for this site.
