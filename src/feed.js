import { episodeDescription } from "./description.js";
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

export async function parseFeed(xml) {
  if (/<!DOCTYPE/i.test(xml) || XMLValidator.validate(xml) !== true) {
    throw new Error("RSS の XML が不正か、未対応の文書型宣言を含んでいます。");
  }
  const channel = parser.parse(xml)?.rss?.channel;
  const title = text(channel?.title);
  if (!title || !channel.item?.length) throw new Error("番組名またはエピソードがありません。");

  const episodes = [];
  const seen = new Set();
  for (const item of channel.item) {
    const audio = mediaUrl(item.enclosure?.["@_url"]);
    const id = text(item.guid) || audio;
    if (!id || !text(item.title)) throw new Error("各回には識別子とタイトルが必要です。");
    if (seen.has(id)) throw new Error("エピソードの識別子が重複しています。");
    seen.add(id);
    episodes.push({
      id, audio, path: await episodePath(id),
      title: text(item.title),
      ...episodeDescription(description(item)),
      date: text(item.pubDate),
    });
  }
  return {
    title, episodes,
    description: showDescription(channel),
    author: text(channel["itunes:author"]),
    cover: mediaUrl(channel["itunes:image"]?.["@_href"]) || mediaUrl(text(channel.image?.url)),
  };
}

export function mergeEpisodes(latest, saved) {
  const ids = new Set(latest.map(({ id }) => id));
  return latest.concat(saved.filter(({ id }) => !ids.has(id)));
}

export async function requestFeed(url, validators = {}) {
  if (!mediaUrl(url)) throw new Error("公開 RSS の HTTP(S) URL を指定してください。");
  const headers = new Headers();
  if (validators.etag) headers.set("If-None-Match", validators.etag);
  else if (validators.modified) headers.set("If-Modified-Since", validators.modified);
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
  if (response.status === 304 && (validators.etag || validators.modified)) return null;
  if (!response.ok) throw new Error(`RSS の取得に失敗しました (HTTP ${response.status})`);
  return {
    show: await parseFeed(await response.text()),
    validators: { url, etag: response.headers.get("etag"), modified: response.headers.get("last-modified") },
  };
}

export async function fetchFeed(url) {
  return (await requestFeed(url)).show;
}
