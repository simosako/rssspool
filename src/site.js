import { descriptionParts } from "./description.js";
import { jsx as h } from "hono/jsx";

function summary(value) {
  if (typeof value !== "string") return "";
  return Array.from(value.replace(/\s+/g, " ").trim()).slice(0, 200).join("").trimEnd();
}

function canonicalUrl(siteUrl, path) {
  if (!siteUrl) return;
  return path === "index.html" ? `${siteUrl}/` : `${siteUrl}/${path}`;
}

export function episodeSocialImage(show, episode) {
  return episode.image || show.cover;
}

function page({ title, css, type, siteName, description, image, url }, ...children) {
  const excerpt = summary(description);
  const html = h("html", { lang: "ja" },
    h("head", null,
      h("meta", { charset: "utf-8" }),
      h("meta", { name: "viewport", content: "width=device-width, initial-scale=1" }),
      h("title", null, title),
      h("meta", { property: "og:type", content: type }),
      h("meta", { property: "og:site_name", content: siteName }),
      h("meta", { property: "og:title", content: title }),
      excerpt && h("meta", { property: "og:description", content: excerpt }),
      image && h("meta", { property: "og:image", content: image }),
      url && h("meta", { property: "og:url", content: url }),
      h("meta", { name: "twitter:card", content: "summary" }),
      h("meta", { name: "twitter:title", content: title }),
      excerpt && h("meta", { name: "twitter:description", content: excerpt }),
      image && h("meta", { name: "twitter:image", content: image }),
      h("link", { rel: "stylesheet", href: css })),
    h("body", null, h("main", null, ...children)));
  return `<!doctype html>${html}`;
}

function date(episode) {
  const value = new Date(episode.date);
  if (Number.isNaN(value.getTime())) return null;
  const day = value.toISOString().slice(0, 10);
  return h("time", { datetime: day }, day.replaceAll("-", "."));
}

function cover(show) {
  return show.cover && h("img", { src: show.cover, alt: "", referrerpolicy: "no-referrer" });
}

export const defaultPodcastLabel = "PODCAST";

function entries(episodes) {
  return h("ol", null, episodes.map((episode) =>
    h("li", null, h("a", { href: episode.path },
      date(episode), h("b", null, episode.title), h("i", { "aria-hidden": "true" }, "→")))));
}

function navigation(page, pages) {
  const link = (target, label, rel) => h("a", { href: listPath(target), rel }, label);
  return h("nav", { class: "pages", "aria-label": "ページ移動" },
    page > 2 && link(1, "先頭", "first"),
    page > 1 && link(page - 1, "前へ", "prev"),
    h("span", { "aria-current": "page" }, `${page} / ${pages}`),
    page < pages && link(page + 1, "次へ", "next"),
    page < pages - 1 && link(pages, "末尾", "last"));
}

function home(show, { page: number, pages, total }, siteUrl, podcastLabel = defaultPodcastLabel) {
  return page({
    title: show.title,
    css: "style.css",
    type: "website",
    siteName: show.title,
    description: show.description,
    image: show.cover,
    url: canonicalUrl(siteUrl, "index.html"),
  },
    h("header", null,
      cover(show),
      h("div", null,
        podcastLabel && h("small", null, podcastLabel),
        h("h1", null, show.title),
        show.author && h("strong", null, show.author),
        h("p", null, show.description),
        show.episodes[0] && h("a", { class: "listen", href: show.episodes[0].path }, "▶　エピソードを聴く"))),
    h("h2", null, "エピソード", h("span", null, total)),
    pages > 1 && navigation(number, pages),
    entries(show.episodes));
}

function archive(show, { page: number, pages }, siteUrl) {
  return page({
    title: `${show.title} (${number}/${pages})`,
    css: "style.css",
    type: "website",
    siteName: show.title,
    description: show.description,
    image: show.cover,
    url: canonicalUrl(siteUrl, listPath(number)),
  },
    h("nav", null, h("a", { href: "index.html" }, "←　", cover(show), show.title)),
    h("h1", null, "エピソード"),
    navigation(number, pages),
    entries(show.episodes));
}

function detail(show, episode, siteUrl) {
  return page({
    title: `${episode.title} | ${show.title}`,
    css: "../style.css",
    type: "article",
    siteName: show.title,
    description: episode.description,
    image: episodeSocialImage(show, episode),
    url: canonicalUrl(siteUrl, episode.path),
  },
    h("nav", null, h("a", { href: "../index.html" }, "←　", cover(show), show.title, " / 一覧")),
    h("article", null,
      date(episode),
      h("h1", null, episode.title),
      episode.audio
        ? h("audio", { controls: true, preload: "none", src: episode.audio })
        : h("p", null, "再生できる音源がありません。"),
      h("p", null, Array.from(descriptionParts(episode), ({ text, href }) =>
        href ? h("a", { href }, text) : text))));
}

export const episodePathPattern = /^episodes\/[a-f0-9]{32}\.html$/;
export const listPathPattern = /^page-(?:[2-9]|[1-9]\d+)\.html$/;

export function listPath(page) {
  return page === 1 ? "index.html" : `page-${page}.html`;
}

export function paginate(total, perPage) {
  const size = perPage ?? Math.max(total, 1);
  const pages = Math.max(1, Math.ceil(total / size));
  return Array.from({ length: pages }, (_, index) => {
    const start = index * size;
    return { page: index + 1, pages, total, start, end: Math.min(start + size, total) };
  });
}

function normalizeSiteUrl(value) {
  if (typeof value !== "string" || !/^https:\/\/[^/]/i.test(value) || /[\s\\@?#\p{Cc}]/u.test(value) || !URL.canParse(value)) {
    throw new Error("rssspool.json: siteUrl はパスやクエリを含まない https:// のオリジンで指定してください。");
  }
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash || url.origin === "null") {
    throw new Error("rssspool.json: siteUrl はパスやクエリを含まない https:// のオリジンで指定してください。");
  }
  return url.origin;
}

export function appearance(config, base, custom) {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("rssspool.json: オブジェクトを指定してください。");
  }
  for (const key of Object.keys(config)) {
    if (key !== "title" && key !== "accentColor" && key !== "hiddenEpisodes" && key !== "siteUrl" && key !== "podcastLabel" && key !== "episodesPerPage") {
      throw new Error(`rssspool.json: 未知の項目 ${key}`);
    }
  }
  const { title, accentColor, hiddenEpisodes, siteUrl, podcastLabel, episodesPerPage } = config;
  if (title !== undefined && (typeof title !== "string" || !title.trim())) {
    throw new Error("rssspool.json: title は空でない文字列にしてください。");
  }
  if (accentColor !== undefined && (typeof accentColor !== "string" || !/^#[0-9a-f]{6}$/i.test(accentColor))) {
    throw new Error("rssspool.json: accentColor は #RRGGBB 形式で指定してください。");
  }
  if (hiddenEpisodes !== undefined) {
    if (!Array.isArray(hiddenEpisodes)) {
      throw new Error("rssspool.json: hiddenEpisodes は配列で指定してください。");
    }
    for (const path of hiddenEpisodes) {
      if (typeof path !== "string" || !episodePathPattern.test(path)) {
        throw new Error("rssspool.json: hiddenEpisodes は episodes/ と小文字16進数32桁と .html のパスで指定してください。");
      }
    }
  }
  if (podcastLabel !== undefined && typeof podcastLabel !== "string") {
    throw new Error("rssspool.json: podcastLabel は文字列で指定してください。");
  }
  if (episodesPerPage !== undefined && (!Number.isSafeInteger(episodesPerPage) || episodesPerPage <= 0)) {
    throw new Error("rssspool.json: episodesPerPage は正の整数で指定してください。");
  }
  const normalizedPodcastLabel = podcastLabel === undefined ? defaultPodcastLabel : podcastLabel.trim();
  const normalizedSiteUrl = siteUrl === undefined ? undefined : normalizeSiteUrl(siteUrl);
  const accent = accentColor && `:root { --accent: ${accentColor}; }`;
  return {
    title,
    css: [base, accent, custom.trim()].filter(Boolean).join("\n"),
    hiddenEpisodes: hiddenEpisodes ? [...new Set(hiddenEpisodes)].sort() : [],
    siteUrl: normalizedSiteUrl,
    ...(normalizedPodcastLabel !== defaultPodcastLabel ? { podcastLabel: normalizedPodcastLabel } : {}),
    ...(episodesPerPage !== undefined ? { episodesPerPage } : {}),
  };
}

export function visibleEpisodes(episodes, hiddenEpisodes = []) {
  if (!hiddenEpisodes?.length) return episodes;
  const hidden = new Set(hiddenEpisodes);
  return episodes.filter((episode) => !hidden.has(episode.path));
}

export function listPage(show, list, { title, siteUrl, podcastLabel } = {}) {
  const view = title ? { ...show, title } : show;
  return {
    path: listPath(list.page),
    content: list.page === 1 ? home(view, list, siteUrl, podcastLabel) : archive(view, list, siteUrl),
  };
}

export function episodePage(show, episode, { title, siteUrl } = {}) {
  return { path: episode.path, content: detail(title ? { ...show, title } : show, episode, siteUrl) };
}

export function* pages(show, theme = {}) {
  const episodes = visibleEpisodes(show.episodes, theme.hiddenEpisodes);
  for (const list of paginate(episodes.length, theme.episodesPerPage)) {
    yield listPage({ ...show, episodes: episodes.slice(list.start, list.end) }, list, theme);
  }
  for (const episode of episodes) yield episodePage(show, episode, theme);
}
