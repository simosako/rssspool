import { episodeDescription } from "./description.js";
import { AppError, isTimeoutError, safeErrorCode } from "./i18n.js";
import { assignEpisodePaths, identifierKey, normalizeEpisodeNumber, parseBuildDate } from "./naming.js";
import { XMLParser, XMLValidator } from "fast-xml-parser";

const parser = new XMLParser({
  ignoreAttributes: false,
  parseTagValue: false,
  isArray: (name) => name === "item",
});

function text(value) {
  const content = typeof value === "string" ? value : value?.["#text"];
  return typeof content === "string" ? content.trim() : "";
}

function hasAuthorityAt(value) {
  const start = value.indexOf("://") + 3;
  const rest = value.slice(start);
  const end = rest.search(/[/?#]/);
  return (end === -1 ? rest : rest.slice(0, end)).includes("@");
}

function mediaUrl(value) {
  if (typeof value !== "string" || !/^https?:\/\/[^/?#]/i.test(value) ||
      /[\p{Cc}\\]/u.test(value) || hasAuthorityAt(value) || !URL.canParse(value)) return;
  const url = new URL(value);
  if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password && url.hostname) {
    return url.href;
  }
}

function description(entry) {
  return text(entry.description) || text(entry["itunes:summary"]) || text(entry["content:encoded"]);
}

function showDescription(entry) {
  return description(entry)
    .replace(/<\/?(?:p|br|li|div)\b[^<>]*>/gi, "\n")
    .replace(/<\/?[a-z][^<>]*>/gi, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function parseFeedDocument(xml, now = Date.now()) {
  if (typeof xml !== "string" || /<!DOCTYPE/i.test(xml) || XMLValidator.validate(xml) !== true) {
    throw new AppError("feed_invalid_xml");
  }
  const channel = parser.parse(xml)?.rss?.channel;
  const title = text(channel?.title);
  if (!title || !channel.item?.length) throw new AppError("feed_missing_channel");

  const episodes = [];
  const seen = new Set();
  for (const item of channel.item) {
    const audio = mediaUrl(item.enclosure?.["@_url"]);
    const id = text(item.guid) || audio;
    if (!id || !text(item.title)) throw new AppError("feed_missing_episode_fields");
    if (seen.has(id)) throw new AppError("feed_duplicate_episode_id");
    seen.add(id);
    const image = mediaUrl(item["itunes:image"]?.["@_href"]);
    const season = normalizeEpisodeNumber(text(item["itunes:season"]));
    const number = normalizeEpisodeNumber(text(item["itunes:episode"]));
    episodes.push({
      id, audio, key: await identifierKey(id),
      ...(season ? { season } : {}),
      ...(number ? { episode: number } : {}),
      title: text(item.title),
      ...episodeDescription(description(item)),
      date: text(item.pubDate),
      ...(image ? { image } : {}),
    });
  }
  const language = text(channel.language);
  return {
    show: {
      title, episodes,
      description: showDescription(channel),
      author: text(channel["itunes:author"]),
      cover: mediaUrl(channel["itunes:image"]?.["@_href"]) || mediaUrl(text(channel.image?.url)),
      ...(language ? { language } : {}),
    },
    lastBuildDate: parseBuildDate(text(channel.lastBuildDate), now),
  };
}

export async function parseFeed(xml) {
  const { show } = await parseFeedDocument(xml);
  await assignEpisodePaths(show.episodes);
  return show;
}

export function mergeEpisodes(latest, saved) {
  const ids = new Set(latest.map(({ id }) => id));
  return latest.concat(saved.filter(({ id }) => !ids.has(id)));
}

export async function requestFeed(url, validators = {}) {
  if (typeof url !== "string" || /[\s\\\p{Cc}]/u.test(url) || !mediaUrl(url)) throw new AppError("feed_invalid_url");
  const headers = new Headers();
  if (validators.etag) headers.set("If-None-Match", validators.etag);
  else if (validators.modified) headers.set("If-Modified-Since", validators.modified);
  let response;
  try {
    response = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
  } catch (error) {
    if (isTimeoutError(error)) {
      throw new AppError("feed_timeout", {}, { cause: error });
    }
    const code = safeErrorCode(error);
    throw new AppError(code ? "feed_network_error_code" : "feed_network_error", code ? { code } : {}, { cause: error });
  }
  if (response.status === 304 && (validators.etag || validators.modified)) {
    await response.body?.cancel?.().catch(() => {});
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => {});
    throw new AppError("feed_http_error", { status: response.status });
  }
  let xml;
  try {
    xml = await response.text();
  } catch (error) {
    if (isTimeoutError(error)) {
      throw new AppError("feed_timeout", {}, { cause: error });
    }
    const code = safeErrorCode(error);
    throw new AppError(code ? "feed_read_error_code" : "feed_read_error", code ? { code } : {}, { cause: error });
  }
  const { show, lastBuildDate } = await parseFeedDocument(xml, Date.now());
  return {
    show,
    lastBuildDate,
    validators: { url, etag: response.headers.get("etag"), modified: response.headers.get("last-modified") },
  };
}

export async function fetchFeed(url) {
  return (await requestFeed(url)).show;
}
