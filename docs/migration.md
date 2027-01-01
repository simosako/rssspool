# Migration from an Existing Site

[日本語訳](migration_ja.md)

This guide covers moving an existing podcast site to RssSpool while keeping old episode links working. Read [Configuration](configuration.md) for `episodeUrlPattern` and `redirects.txt` details.

## 1. Check the URL plan locally (no authentication needed)

Run `npm run preview` in your project directory. Two outputs help you verify URLs before anything is published:

- **`dist/`** — the generated static site with the new episode paths.
- **`.rssspool/episodes.csv`** — a local-only spreadsheet of the feed: `title`, `pubDate`, `hiddenKey` (the `id:` + 32 hex key used by `hiddenEpisodes`), and the generated `path`.

Notes:

- The CSV exists only on your machine (inside the managed `.rssspool/` directory). It is never uploaded, bundled into the Worker, published to the site, or included in the npm package. If `.rssspool/` contains files RssSpool did not create, generation stops instead of overwriting them.
- Edit a copy outside this directory. Preview checks the CSV against `.generated` and stops if the CSV has changed.
- The CSV covers the current feed only. Archived episodes and previous assignments for duplicate numbers can affect the published paths.

## 2. Choose the episode URL rule

Set `episodeUrlPattern` in `rssspool.json` (see [Configuration](configuration.md#episodeurlpattern)):

```json
{ "episodeUrlPattern": "/{year}/{month}/ep{episode}.html" }
```

- Episodes without a usable value fall back to `/{id}.html`, so every episode gets a URL.
- Changing the rule (or correcting an episode number) renames episodes and regenerates all HTML. Old URLs disappear unless redirected (step 4).

## 3. Compare paths before cutover

Export the old links while the site still works. Compare them with the CSV and, for an existing RssSpool installation, the live episode list. Prepare the redirects below before the first deployment.

## 4. Add redirects for old URLs

Create `redirects.txt` in your project directory:

```text
# Old URL -> New URL
/old/show/ep8.html -> /2024/11/ep8.html
/episodes/0123456789abcdef0123456789abcdef.html -> /2024/11/ep8.html
```

- Only exact path matches on `GET`/`HEAD` are redirected with HTTP 301; the query string is preserved (`?ref=blog` stays on the Location).
- Publication fails (and the previous version keeps serving) if a rule is malformed, duplicated, chained, cyclic, points outside the site, targets a management path, or its source matches a generated page.
- Changing only `redirects.txt` and redeploying applies the change even when the RSS feed returns HTTP 304.
- Removing a rule returns the old path to HTTP 404.
- **Limitations to plan around:** HTTP 301 responses may be cached by browsers and proxies. You cannot use a path as a redirect source if a future episode will generate that same path (the publication is rejected instead of overwriting).

## 5. Switch domains

### Keep the same hostname

1. The Worker handles every path on `www.example.com`. If the old site must continue serving that hostname, choose a separate unused subdomain for the podcast.
2. Keep the old service running and record its DNS record type, value, proxy setting and TTL. Allow for a brief interruption during cutover.
3. At cutover, remove only conflicting records or bindings for that hostname. Keep mail records intact. The deployment creates the custom domain without a manual CNAME.
4. Match `siteUrl` to the public origin if set. Run `npm run deploy -- --domain www.example.com`. After publication completes, verify the list, episode pages, CSS, old links and hidden episodes.

### Change hostnames

Deploy and verify the new, unused hostname first. Redirect the old host to the new host while preserving paths and query strings. Use `redirects.txt` on the new site to translate individual paths.

### Redirect the apex domain

Check for existing redirects on the proxied apex `example.com`. If needed, use Cloudflare Redirect Rules to match only the hostname `example.com` and redirect to `concat("https://www.example.com", http.request.uri.path)`. Preserve the query string. Verify HTTP and HTTPS before making the redirect permanent (301).

## 6. Roll back

- Restore the previous settings and redirects and redeploy. Recheck duplicate episode assignments. Cached 301 responses cannot be recalled.
- To restore the old site, detach the Worker custom domain and restore the recorded DNS settings. Keep R2 and episode history intact.

## Checklist

- [ ] `npm run preview` succeeds and `.rssspool/episodes.csv` matches your expected URLs
- [ ] `rssspool.json` sets the intended `episodeUrlPattern` (or omitted for the default)
- [ ] `redirects.txt` covers every old URL you need to keep working
- [ ] First `npm run deploy` verified: list, episode pages, CSS, audio playback
- [ ] Old URLs return 301 with the query preserved; hidden episodes return 404
- [ ] DNS switch performed during a low-traffic window; rollback plan ready
