# Support and Compatibility Policy

[日本語訳](support_ja.md)

This policy explains which versions of RssSpool are supported, what compatibility guarantees apply across updates, how database and runtime changes are handled, and what falls outside RssSpool's control.

## Supported versions and security fixes

Only the **latest minor release line** (currently `1.3.x`) receives bug fixes and security fixes. Older minor lines (`< 1.3`) do not receive backports.

- See [SECURITY.md](../SECURITY.md) for the current Supported Versions table and private vulnerability reporting instructions.
- To check for updates and local/cloud drift, run `npm run doctor`. To update, run `npm install rssspool@latest && npx rssspool upgrade`.
- Review [CHANGELOG.md](../CHANGELOG.md) before upgrading, especially across major versions.

## Versioning and compatibility (SemVer)

RssSpool follows [Semantic Versioning](https://semver.org/):

| Release type | What to expect |
| --- | --- |
| **Patch** (`1.3.x`) | Bug fixes, security fixes, documentation updates, and safe internal improvements. No breaking changes to config files, CLI flags, or episode URLs. |
| **Minor** (`1.x.0`) | Backwards-compatible features, optional config keys, new CLI options, non-breaking diagnostic warnings, or forward-only Durable Object SQLite schema migrations (guarded by explicit confirmation). Existing settings and published episode URLs remain compatible. |
| **Major** (`x.0.0`) | Breaking changes to configuration schemas, CLI contracts, generated URLs, minimum Node.js version, or supported migration paths. Always review [CHANGELOG.md](../CHANGELOG.md) and migration notes before upgrading. |

## Durable Object SQLite migrations and downgrades

- **Forward-only migrations:** RssSpool tracks the Durable Object SQLite schema version in a dedicated `schema_version` table and applies migrations forward step by step (`v1 -> v2 -> ...`) atomically inside `blockConcurrencyWhile`. Reverse migrations are **not** supported.
- **Irreversible upgrade gate:** When an update would increase the schema version (or when the live schema version cannot be verified for a build targeting `v2+`), `deploy` and `upgrade` warn before uploading. Interactive runs require explicit confirmation; non-interactive runs require `--allow-schema-upgrade` in addition to `--yes`.
- **Downgrade protection:** If the cloud schema is newer than your local RssSpool build, `deploy` and `upgrade` refuse to upload regardless of flags. At runtime, an older Worker rejects write/publish requests with HTTP 426 (`schema_downgrade_rejected`) while existing static pages continue to be served from R2 (`GET`/`HEAD`).
- **Live source of truth:** `doctor`, `deploy`, and `upgrade` query authenticated `GET /publish` directly rather than caching `compatibilityDate` or `doSchemaVersion` in `.rssspool-state/deploy.json`.

See [Operations guide](operations.md#schema-migration-gate-and-downgrade-protection) for recovery commands.

## Runtime and tooling policy

- **Node.js:** Minimum required version is declared in `package.json` `engines.node` (currently `>=24`). Running below the minimum stops CLI execution. When a future release raises the recommended Node.js line while keeping the older minimum working, `npm run doctor` will warn you in advance so you have time to upgrade. RssSpool does not hardcode Node.js EOL date tables or warn solely on odd-numbered Node.js versions.
- **Cloudflare CLI (`cf`):** Each RssSpool project declares a tested patch-tracking range in `package.json` (currently `~1.4.0`). RssSpool resolves only the project-local `node_modules/cf` and never falls back to a global `cf` on `PATH`. `npm run upgrade` keeps `dependencies.cf` synced non-destructively.
- **Workers `compatibility_date`:** The Worker build compatibility date is bundled by RssSpool (currently `2026-12-28`). When an updated RssSpool changes it, `npm run doctor` reports the difference against the live Worker until you redeploy with `npm run upgrade`.
- **Optional GitHub Actions automation:** Projects using [GitHub Actions automation](github-actions.md) receive weekly Dependabot update PRs for `rssspool` and `cf` (grouped as `rssspool-runtime`). `npm run doctor` can also check the npm registry manually for local-only setups (disable with `--no-update-check`, `CI`, `RSSSPOOL_NO_UPDATE_CHECK=1`, or `NO_UPDATE_NOTIFIER=1`).

## Deprecation policy

Before removing a documented configuration option, CLI command, CLI flag, or URL format:

1. RssSpool announces the deprecation in [CHANGELOG.md](../CHANGELOG.md) and relevant guides **at least one minor release** in advance (or more when practical), along with the replacement or migration steps.
2. Removal happens only in a subsequent major release unless an urgent security issue requires immediate change (in which case release notes document the reason and remediation).

## Platform boundaries and unverified scope

- **Cloudflare platform:** RssSpool targets the Cloudflare Free plan, but pricing, quotas, R2 availability, and Workers/Durable Objects runtime behavior are controlled by Cloudflare and can change outside RssSpool's releases. Review [Costs guide](costs.md) and [Disclaimer](../DISCLAIMER.md).
- **External media hosts:** In v1.x, audio and artwork are linked from your original podcast host; availability depends on that host.
- **Unverified environments:** End-to-end verification currently covers Linux x86_64 with Node.js 24 and API-token/Cloudflare Free workflows as documented in [Operations guide](operations.md). macOS, Windows, desktop browser OAuth login flows, strict minimum API token permission sets, and large-scale Cloudflare Free pagination timings remain unverified.
