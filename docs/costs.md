# Costs and Cloudflare Free Tier Guide

[日本語訳](costs_ja.md)

RssSpool targets the Cloudflare Free tier, **but free operation is not guaranteed**. You are responsible for all charges on your Cloudflare account, and you must enable R2 manually before deploying.

> **Reference date:** All limits and prices below were last checked on **2026-12-29**. Always re-check official Cloudflare pricing pages before publishing or scaling your site.

For full formulas and benchmark notes, see [usage-estimation.md](usage-estimation.md) (Japanese).

## Official limits and pricing references

| Resource | Period | Free allowance | Paid / overage reference | Source |
| --- | --- | --- | --- | --- |
| Workers requests | Daily (00:00 UTC) | 100,000 / day | Moves to monthly quota on Workers Paid | [Workers Pricing](https://developers.cloudflare.com/workers/platform/pricing/) |
| Workers CPU time | Per request | 10 ms / request | Expanded on Workers Paid | [Workers Limits](https://developers.cloudflare.com/workers/platform/limits/) |
| Durable Objects requests | Daily (00:00 UTC) | 100,000 / day | Moves to monthly quota on Workers Paid | [DO Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| Durable Objects duration | Daily (00:00 UTC) | 13,000 GB-s / day | $12.50 / 1M GB-s (Paid overage) | [DO Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| DO SQLite rows read | Daily (00:00 UTC) | 5,000,000 / day | Moves to monthly quota on Workers Paid | [DO Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| DO SQLite rows written | Daily (00:00 UTC) | 100,000 / day | Moves to monthly quota on Workers Paid | [DO Pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| DO SQLite storage | Account total | 5 GB (10 GB per DO) | Paid overage | [DO Limits](https://developers.cloudflare.com/durable-objects/platform/limits/) |
| R2 Class A (`PutObject`, `ListObjects`, etc.) | Monthly | 1,000,000 / month | $4.50 / 1M ops | [R2 Pricing](https://developers.cloudflare.com/r2/pricing/) |
| R2 Class B (`GetObject`, `HeadObject`, etc.) | Monthly | 10,000,000 / month | $0.36 / 1M ops | [R2 Pricing](https://developers.cloudflare.com/r2/pricing/) |
| R2 deletes | Monthly | Free | Free | [R2 Pricing](https://developers.cloudflare.com/r2/pricing/) |
| R2 Standard storage | Monthly (GB-month) | 10 GB-month / month | Existing PAYGO (until 2027-03-15): $0.015 / GB-month; new (from 2027-01-01) and from 2027-03-15: $0.0185 / GB-month | [R2 Pricing](https://developers.cloudflare.com/r2/pricing/) |
| R2 egress | Monthly | Free | Free | [R2 Pricing](https://developers.cloudflare.com/r2/pricing/) |

## Example scenarios (single list, no pagination)

Assumptions: default 15-minute Cron (96 checks/day, 30 days/month), 2 changed episodes per minor update (1 new + 1 edited), modeled episode HTML size 4,096 B, 1 page view = 2 requests (HTML + CSS, `no-store`), no other apps sharing the account.

| Scenario | Peak-day Workers (`/100k`) | Peak-day DO req (`/100k`) | Peak-day DO GB-s (`/13k`) | Peak-day SQLite reads (`/5M`) | Peak-day SQLite writes (`/100k`) | SQLite storage (`/5 GB`) | Monthly R2 A (`/1M`) | Monthly R2 B (`/10M`) | R2 storage (`/10 GB-m`) | Single-quota check |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 100 eps, weekly update, 300 PV/day (1,500 peak) | 3,096 | 96 | 2.54 | 10,772 | 25 | 0.50 MB | 124 | 64,080 | 0.0009 | Within Free |
| 1,000 eps, 2x/week, 2,000 PV/day (10,000 peak, 1 full rebuild) | 20,096 | 146 | 29.81 | 102,222 | 4,140 | 4.60 MB | 1,044 | 410,880 | 0.0085 | Within Free |
| 5,000 eps, daily update, 5,000 PV/day (25,000 peak, 1 full rebuild) | 50,096 | 346 | 128.89 | 507,222 | 20,540 | 22.79 MB | 5,154 | 1,022,880 | 0.0423 | Within Free |
| 5,000 eps, 60,000 PV spike on one day | **120,096** | 346 | 128.89 | 507,222 | 20,540 | 22.79 MB | 5,154 | 1,232,880 | 0.0423 | **Exceeds Workers daily** |
| 5,000 eps, 6 full rebuilds in one day (10,000 GC deletes) | 2,096 | 1,596 | 759.90 | 578,460 | **103,090** | 22.79 MB | 30,044 | 182,880 | 0.0423 | **Exceeds SQLite daily writes** |

Note: Some modeled values (SQLite rows, DO billed GB-s) are **estimates**, not billed figures from Cloudflare's billing API. Do not treat unmeasured items as zero.

## What can push you past the Free tier

### Shared account-wide quotas

All allowances above are **shared across every Worker, Durable Object, and R2 bucket in your Cloudflare account**. Other websites or projects on the same account reduce the remaining allowance for RssSpool.

### Traffic spikes (Workers daily requests)

Each page view requests HTML and CSS (2 Workers requests). Without any other traffic, roughly **49,952 PV in a single UTC day** hits the 100,000 Workers requests/day Free limit before R2 Class B becomes a constraint.

### Repeated full rebuilds on large shows (SQLite writes)

Changing `title`, show cover, `siteUrl`, or resolved `language` regenerates every HTML page. On a 5,000-episode show, repeating full rebuilds 5–6 times in the same UTC day can exceed the 100,000 SQLite row writes/day Free limit. Normal minor updates consume very few writes.

### Impact of pagination and retries

- **Pagination (`episodesPerPage`):** Page numbers reflect list position. Prepending a single new episode shifts and regenerates **every** list page:
  - 500 episodes, `episodesPerPage: 25` (20 list pages): adding 1 new episode takes **23 PUTs** (vs 4 PUTs without pagination).
  - 5,000 episodes, `episodesPerPage: 25` (200 list pages): adding 1 new episode takes **203 PUTs** across 10 list batches.
  - 5,000 episodes, `episodesPerPage: 1`: initial build takes **10,003 PUTs**. Avoid extremely small values on large shows.
  - Live Cloudflare Free measurements for paginated builds (CPU time, billed DO GB-s, and billed SQLite rows) have **not** been measured yet.
- **Retries and restarts:** Each transient R2 `10001` write failure adds up to 3 extra PUT attempts (and up to 1.7 seconds of wait) within the same invocation. Interrupted runs resumed by Cron or manual `sync`, plus config changes made during a split build, add further DO calls, SQLite writes, and R2 Class A operations.

Monitor your usage in the Cloudflare Dashboard regularly, especially after changing site-wide settings or publishing to a large audience.
