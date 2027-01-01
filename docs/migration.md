# Migration from an Existing Site

[日本語訳](migration_ja.md)

This guide covers moving an existing podcast site to RssSpool while keeping old episode links working. Read [Configuration](configuration.md) for `episodeUrlPattern` and `redirects.txt` details.

## 1. Check the URL plan locally (no authentication needed)

Run `npm run preview` in your project directory. Two outputs help you verify URLs before anything is published:

- **`dist/`** — the generated static site with the new episode paths.
- **`.rssspool/episodes.csv`** — a local-only spreadsheet of the feed: `title`, `pubDate`, `hiddenKey` (the `id:` + 32 hex key used by `hiddenEpisodes`), and the generated `path`.

Notes:

- The CSV exists only on your machine (inside the managed `.rssspool/` directory). It is never uploaded, bundled into the Worker, published to the site, or included in the npm package. If `.rssspool/` contains files RssSpool did not create, generation stops instead of overwriting them.
- The CSV is safe to open in spreadsheets: fields are quoted, embedded newlines are preserved, and cells that could be interpreted as formulas (`=`, `+`, `-`, `@`) are prefixed with `'`.
- The CSV lists only episodes currently in the RSS feed. Episodes that already dropped off the feed but are still published by RssSpool keep their Cloudflare assignments, so local paths can differ from the real published URLs (see step 3).
- Titles starting with `=`, `+`, `-`, or `@` get a `'` prefix in the CSV to prevent formula injection.

## 2. Choose the episode URL rule

Set `episodeUrlPattern` in `rssspool.json` (see [Configuration](configuration.md#episodeurlpattern)):

```json
{ "episodeUrlPattern": "/{year}/{month}/ep{episode}.html" }
```

- Episodes without a usable value fall back to `/{id}.html`, so every episode gets a URL.
- Changing the rule (or correcting an episode number) renames episodes and regenerates all HTML. Old URLs disappear unless redirected (step 4).

## 3. Publish, then verify real URLs

Run `npm run deploy`. Because Cloudflare keeps the full episode history in SQLite (episodes that already left the RSS feed included), the real published URLs are the source of truth. After deployment:

1. Open the list page and confirm each episode link.
2. If you rely on the CSV, re-run `npm run preview` — it always reflects the current feed, not the cloud history — or check the URLs directly on the site.

## 4. Add redirects for old URLs

Create `redirects.txt` in your project directory:

```text
# Old URL -> New URL
/old/show/ep8.html -> /2024/11/ep8.html
/episodes/0123456789abcdef0123456789abcdef.html -> /ep8.html
```

- Only exact path matches on `GET`/`HEAD` are redirected with HTTP 301; the query string is preserved (`?ref=blog` stays on the Location).
- Publication fails (and the previous version keeps serving) if a rule is malformed, duplicated, chained, cyclic, points outside the site, targets a management path, or its source matches a generated page.
- Changing only `redirects.txt` and redeploying applies the change even when the RSS feed returns HTTP 304.
- Removing a rule returns the old path to HTTP 404.
- **Limitations to plan around:** HTTP 301 responses may be cached by browsers and proxies. You cannot use a path as a redirect source if a future episode will generate that same path (the publication is rejected instead of overwriting).

## 5. Switch the domain from your existing site

### Case A: existing site lives under `www.example.com`, podcast stays there

1. In Cloudflare DNS, point `www.example.com` (the name you give `rssspool deploy --domain`) at the Worker by letting `deploy` create the custom domain.
2. Keep the rest of `www.example.com` serving non-podcast paths from your existing server. Cloudflare routes only the Worker's custom domain traffic; other paths must be handled by your existing setup (for example, using separate subdomains or Cloudflare rules). Verify the routing before cutting over.

### Case B: switching the hostname (for example `old.example.com` → `podcast.example.com`)

1. Run `npm run deploy -- --domain podcast.example.com` on the new hostname first and verify the site.
2. Add `redirects.txt` entries that map important old paths to the new URLs.
3. Lower the DNS TTL of the old hostname a day in advance if you control the zone.
4. When ready, update the old hostname's DNS (CNAME/record) to the same Worker custom domain or add the old hostname as a second custom domain for the Worker. RssSpool does not modify DNS records other than the custom domain it deploys.

### Naked domain (`example.com`) redirect to `www.example.com`

RssSpool does not manage naked domains or redirects between hostnames. Configure a Cloudflare Redirect Rule (or your existing server) to send `https://example.com/...` to `https://www.example.com/...` (301). Keep the rule status code 301 so search engines follow the move, and test both `http://` and `https://` inputs.

## 6. Rollback

- **RssSpool level:** The previous published version keeps serving while an update fails. To undo a completed publication, redeploy the previous configuration: restore the old `rssspool.json` (including the old `episodeUrlPattern`), the old `redirects.txt`, and run `npm run deploy`. Episodes keep their history, so the old rule re-assigns the same URLs as before for unchanged naming inputs; old redirects (old → new) should be removed when you roll back.
- **DNS level:** Point the hostname back to your previous site. Because RssSpool deploys a Worker on a custom domain, removing the custom domain (or the DNS route) detaches the podcast site without deleting the R2 data; you can re-attach it later.
- **What rollback does not do:** RssSpool does not delete episode history on rollback, does not purge external caches or search engine indexes, and does not revert redirects that external systems already cached as 301s.

## Checklist

- [ ] `npm run preview` succeeds and `.rssspool/episodes.csv` matches your expected URLs
- [ ] `rssspool.json` sets the intended `episodeUrlPattern` (or omitted for the default)
- [ ] `redirects.txt` covers every old URL you need to keep working
- [ ] First `npm run deploy` verified: list, episode pages, CSS, audio playback
- [ ] Old URLs return 301 with the query preserved; hidden episodes return 404
- [ ] DNS switch performed during a low-traffic window; rollback plan ready
