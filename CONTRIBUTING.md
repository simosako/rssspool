# Contributing to RssSpool

[日本語訳](CONTRIBUTING_ja.md)

Bug reports, documentation fixes, translations and code contributions are welcome.

## Report a problem

For a suspected vulnerability, use [GitHub's private reporting option](https://github.com/simosako/rssspool/security) if available. Otherwise, open an issue asking only for a private contact. Keep details out of public issues and pull requests. See [SECURITY.md](SECURITY.md).

For other problems, [search existing issues](https://github.com/simosako/rssspool/issues) and include the version or commit, operating system, Node.js version, local or Cloudflare environment, steps to reproduce, expected result and actual result. Use a small synthetic feed. Remove tokens, account IDs, private URLs and personal data from examples, logs and screenshots.

For a feature request, describe what a publisher or listener is trying to do and where the current workflow falls short.

## Work on a change

1. Fork the repository, clone your fork and create a branch from the latest main.
2. Use Node.js 24 and npm. Run the following commands from the repository root.

   ```sh
   npm ci
   npm test
   npm run test:workers
   npm run pagination:verify
   ```

   These checks run locally. You do not need Cloudflare credentials or a live deployment.
3. For behavior changes, review the [roadmap](docs/roadmap.md), [architecture](docs/architecture.md) and relevant decisions. Describe the behavior and examples in an OpenSpec change before implementation. Run `openspec validate --all --strict` with the OpenSpec CLI when editing specifications.
4. Add regression coverage for bugs and rerun the relevant checks. Treat RSS and links as untrusted. Preserve the last good publication on failure.

## Submit a pull request

Keep the change focused. Use English commit messages. Describe the user impact, tests run and any checks you could not run. Include screenshots for visual changes and mention new dependencies, permissions, costs or migration steps. Distinguish local tests from Cloudflare measurements.

For bilingual guides, edit the English original and update the matching `_ja.md` translation. Project planning documents and OpenSpec text use Japanese. See [project conventions](AGENTS.md).

Only submit material you have the right to contribute under the project's [MIT license](LICENSE). Identify third-party material and include any required notices.
