import { episodeDescription } from "./description.js";
import { AppError, isTimeoutError, safeErrorCode } from "./i18n.js";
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

function mediaUrl(value) {
  if (typeof value !== "string" || !URL.canParse(value)) return;
  const url = new URL(value);
  if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) {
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

async function episodePath(id) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id));
  const slug = Array.from(new Uint8Array(hash, 0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `episodes/${slug}.html`;
}

const maxFutureSkewMs = 15 * 60 * 1000;

const months = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

const timeZones = {
  ut: 0, utc: 0, gmt: 0, z: 0,
  edt: -240, est: -300, cdt: -300, cst: -360,
  mdt: -360, mst: -420, pdt: -420, pst: -480,
};

const rfc822DatePattern = /^(?:(?:mon|tue|wed|thu|fri|sat|sun)\s*,\s*)?(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\s+(\d{2}|\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s+(ut|utc|gmt|z|est|edt|cst|cdt|mst|mdt|pst|pdt|[+-]\d{2}:?\d{2})$/i;
const iso8601DatePattern = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})$/i;

function parseOffsetMinutes(zone) {
  const named = timeZones[zone.toLowerCase()];
  if (named !== undefined) return named;
  const sign = zone[0] === "-" ? -1 : 1;
  const digits = zone.slice(1).replace(":", "");
  const hours = Number(digits.slice(0, 2));
  const minutes = Number(digits.slice(2, 4));
  if (hours > 23 || minutes > 59) return null;
  return sign * (hours * 60 + minutes);
}

function toUtcTimestamp(year, month, day, hour, minute, second, millisecond, offsetMinutes) {
  if (hour > 23 || minute > 59 || second > 59 || day < 1 || day > 31) return null;
  const localAsUtc = Date.UTC(year, month, day, hour, minute, second, millisecond);
  const check = new Date(localAsUtc);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month || check.getUTCDate() !== day) {
    return null;
  }
  return localAsUtc - offsetMinutes * 60_000;
}

export function parseBuildDate(value, now = Date.now()) {
  if (typeof value !== "string" || !Number.isFinite(now)) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  let timestamp = null;
  const rfc822 = rfc822DatePattern.exec(trimmed);
  if (rfc822) {
    const [, rawDay, rawMonth, rawYear, rawHour, rawMinute, rawSecond = "0", zone] = rfc822;
    const offset = parseOffsetMinutes(zone);
    if (offset === null) return null;
    const numericYear = Number(rawYear);
    const year = rawYear.length === 2 ? (numericYear < 50 ? 2000 + numericYear : 1900 + numericYear) : numericYear;
    timestamp = toUtcTimestamp(
      year,
      months[rawMonth.toLowerCase()],
      Number(rawDay),
      Number(rawHour),
      Number(rawMinute),
      Number(rawSecond),
      0,
      offset
    );
  } else {
    const iso8601 = iso8601DatePattern.exec(trimmed);
    if (!iso8601) return null;
    const [, rawYear, rawMonth, rawDay, rawHour, rawMinute, rawSecond = "0", rawMs = "0", zone] = iso8601;
    const offset = parseOffsetMinutes(zone);
    if (offset === null) return null;
    const millisecond = Number(rawMs.padEnd(3, "0").slice(0, 3));
    timestamp = toUtcTimestamp(
      Number(rawYear),
      Number(rawMonth) - 1,
      Number(rawDay),
      Number(rawHour),
      Number(rawMinute),
      Number(rawSecond),
      millisecond,
      offset
    );
  }

  if (timestamp === null || !Number.isFinite(timestamp) || timestamp > now + maxFutureSkewMs) {
    return null;
  }
  return timestamp;
}

export async function parseFeedDocument(xml, now = Date.now()) {
  if (/<!DOCTYPE/i.test(xml) || XMLValidator.validate(xml) !== true) {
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
    episodes.push({
      id, audio, path: await episodePath(id),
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
  return (await parseFeedDocument(xml)).show;
}

export function mergeEpisodes(latest, saved) {
  const ids = new Set(latest.map(({ id }) => id));
  return latest.concat(saved.filter(({ id }) => !ids.has(id)));
}

export async function requestFeed(url, validators = {}) {
  if (!mediaUrl(url)) throw new AppError("feed_invalid_url");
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
  if (response.status === 304 && (validators.etag || validators.modified)) return null;
  if (!response.ok) throw new AppError("feed_http_error", { status: response.status });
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
