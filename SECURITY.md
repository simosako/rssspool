# Security Policy

[日本語訳](SECURITY_ja.md)

## Supported versions

Only the latest minor release line receives bug fixes and security updates. Older minor lines are not backported; upgrade to the latest release using `npm install rssspool@latest && npx rssspool upgrade`.

| Version | Supported |
| --- | --- |
| `1.2.x` (latest minor) | Yes |
| `< 1.2` | No (upgrade recommended) |

For versioning guarantees, compatibility rules, database migration policy, runtime requirements, and deprecation notice rules, see the [Support and Compatibility Policy](docs/support.md).

## Reporting a vulnerability (private)

Do **not** report security vulnerabilities in public issues or pull requests.

- If **"Report a vulnerability"** is enabled on the [GitHub Security page](https://github.com/simosako/rssspool/security), submit your report privately there.
- If private vulnerability reporting is not available, open a public issue asking **only** for a private contact channel, and wait for maintainer instructions. Do not include vulnerability details, proof-of-concept data, or logs in the public issue.

When reporting privately, please include:

- The version, tag, or commit hash.
- Whether the issue affects local preview or Cloudflare deployment.
- Impact scope, expected behavior, and actual behavior.

Replace real podcast data with synthetic feeds, and remove tokens, cookies, signed URLs, and account identifiers before sending.

## Regular bugs and feature requests

For non-security bugs, documentation issues, or feature requests, use [GitHub Issues](https://github.com/simosako/rssspool/issues) and follow [CONTRIBUTING.md](CONTRIBUTING.md).

## Security guidance for publishers

- Use only public RSS feeds you intend to publish. Audio and artwork URLs appear in public HTML, and feed requests may appear in logs or traces.
- Never put `CLOUDFLARE_API_TOKEN`, `PUBLISH_TOKEN`, private feeds, or signed URLs in `rssspool.feed.json`, `rssspool.json`, `custom.css`, Git repositories, or screenshots.
- Keep your R2 bucket private (do not enable `r2.dev` or R2 custom domains).
- Keep the project's secret store (`${XDG_STATE_HOME:-${XDG_CONFIG_HOME:-~/.config}}/rssspool/secrets/` or `RSSSPOOL_SECRET_DIR`) private to your OS user.
- If you suspect a `PUBLISH_TOKEN` leak, rotate it with `npm run deploy -- --rotate-publish-token`. If you suspect a `CLOUDFLARE_API_TOKEN` leak, revoke it in the Cloudflare Dashboard immediately.
- Note that hiding an episode with `hiddenEpisodes` does not delete stored metadata, original media files, or third-party caches. Verify HTTP 404 after deployment completes.
- Only include trusted CSS in `custom.css` and trusted code updates when deploying.
