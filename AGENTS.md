# AGENTS.md

## Project Overview

**RssSpool** turns a podcast RSS feed into a self-hosted static website in the publisher's Cloudflare account. It preserves episode metadata and will support optional media archives. The project is in design and feasibility testing.

## Tech Stack

- Language: JavaScript. Evaluate Hono JSX for HTML rendering.
- Proposed runtime: Cloudflare Workers, Cron Triggers, SQLite-backed Durable Objects, Alarms, and R2.
- Workflow: OpenSpec (`openspec/`), roadmap, and architecture decision records (ADRs).

## Core Requirements

- Generate a clean, customizable show page, episode list, and playable episode pages.
- Automate updates, minimize setup and maintenance, and target the Cloudflare Free plan.
- Preserve the last successful publication on failure. Treat RSS and linked content as untrusted.
- Use original audio URLs in v1.0. Require explicit opt-in before copying audio in future versions.

## Development Workflow & Tools

- Read `docs/roadmap.md`, `docs/architecture.md`, and relevant ADRs in `docs/decisions/` before proposing or implementing changes. Update the roadmap when work starts or decisions change.
- Record durable decisions and alternatives in ADRs. Keep unverified assumptions marked as proposed.
- Define and refine behavior in OpenSpec before implementation. Link relevant ADRs from each change's `design.md`. Start with the Step 0 feasibility study.
- Use CodeGraph first for code navigation; in a new worktree without `.codegraph/`, run `codegraph init` when `codegraph` is available (never commit `.codegraph/`). Use `rg` for searches outside the index. Keep project skills local.
- Run applicable formatting, lint, and test checks once configured. For platform limits, distinguish local results from measurements on the target Cloudflare plan.
- Prefer an available integrated browser over downloading standalone browsers for verification.

## Rules

- Write commit messages in English.
- Communicate in Japanese. Keep `AGENTS.md` concise and in English. Use English originals and matching `_ja.md` translations for bilingual public guides. Write internal documentation and OpenSpec artifacts in Japanese, retaining OpenSpec headings and `SHALL`/`MUST` in English.
- Apply YAGNI. Review new dependencies and Cloudflare resources for maintenance and cost.
- Do not add source code comments. Use clear names, types, and structure.
- Keep credentials, private feeds, and machine-specific paths out of published files. Use public URLs for external project references.
