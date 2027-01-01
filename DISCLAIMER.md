# Before you publish with RssSpool

[日本語訳](DISCLAIMER_ja.md)

RssSpool runs in your Cloudflare account. You decide what to publish and operate the site. **Removing an episode from your RSS feed may leave its page online.**

## Content and removal

- Use a public feed you have permission to republish. Check the rights to descriptions, artwork, audio and other material. The [MIT license](LICENSE) covers the software. It grants no rights to podcast content.
- The Cloudflare deployment retains episode metadata across feed updates. To hide an episode, add its page path to `hiddenEpisodes`, deploy the change and verify that the published page returns HTTP 404. Check the episode list as well.
- Hiding a page does not erase stored metadata, remove the original media or clear third-party caches and social previews. If you need to remove content at its source, contact the relevant provider.

## Privacy and security

Audio and artwork URLs can appear in public HTML. A listener's browser may contact those hosts directly, exposing information such as the listener's IP address. Consider what you need to tell visitors about these requests.

Use only URLs safe to disclose. Feed requests can appear in logs or traces. Keep private feeds, subscriber links, signed URLs and credentials out of the site and its repository. Keep R2 private and store the publication token as a Worker secret. See [security guidance](SECURITY.md).

## Costs and continuity

You are responsible for charges on your accounts. Check usage, pricing and limits, including storage and requests during retries. Free usage is not guaranteed. When retiring a site, check for remaining scheduled jobs, storage and other billable resources.

Keep independent backups of your feed history, media, configuration and custom CSS. RssSpool references the original audio and artwork. Playback or images may stop working if a host changes or removes them. A failed update may leave an earlier version visible.

## Warranty and support

The [MIT license](LICENSE) sets out the warranty disclaimer and limitation of liability. This guide does not change those terms. The project makes no commitment to uptime, data recovery, support response times or continued compatibility with external services.

RssSpool is an independent project. References to Cloudflare and podcast providers do not imply endorsement or affiliation.
