import { descriptionParts } from "./description.js";
import { AppError, isSupportedLanguage, resolveSiteLanguage, siteText } from "./i18n.js";
import { encodeEpisodePath, listPath, listPathPattern, normalizeHiddenEntries, validateEpisodeUrlPattern } from "./naming.js";
import { jsx as h } from "hono/jsx";

export { listPath, listPathPattern };

function summary(value) {
  if (typeof value !== "string") return "";
  return Array.from(value.replace(/\s+/g, " ").trim()).slice(0, 200).join("").trimEnd();
}

function relativePrefix(path) {
  const depth = path.split("/").length - 1;
  return depth ? "../".repeat(depth) : "";
}

function canonicalUrl(siteUrl, path) {
  if (!siteUrl) return;
  return path === "index.html" ? `${siteUrl}/` : `${siteUrl}/${encodeEpisodePath(path)}`;
}

export function episodeSocialImage(show, episode) {
  return episode.image || show.cover;
}

function page({ lang, title, css, type, siteName, description, image, url }, ...children) {
  const excerpt = summary(description);
  const html = h("html", { lang },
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
  const year = value.getUTCFullYear();
  if (year < 0 || year > 9999) return null;
  const day = value.toISOString().slice(0, 10);
  return h("time", { datetime: day }, day.replaceAll("-", "."));
}

function cover(show) {
  return show.cover && h("img", { src: show.cover, alt: "", referrerpolicy: "no-referrer" });
}

function entries(episodes) {
  return h("ol", null, episodes.map((episode) =>
    h("li", null, h("a", { href: encodeEpisodePath(episode.path) },
      date(episode), h("b", null, episode.title), h("i", { "aria-hidden": "true" }, "→")))));
}

function navigation(page, pages, lang) {
  const link = (target, label, rel) => h("a", { href: listPath(target), rel }, label);
  return h("nav", { class: "pages", "aria-label": siteText(lang, "paginationLabel") },
    page > 2 && link(1, siteText(lang, "firstPage"), "first"),
    page > 1 && link(page - 1, siteText(lang, "previousPage"), "prev"),
    h("span", { "aria-current": "page" }, `${page} / ${pages}`),
    page < pages && link(page + 1, siteText(lang, "nextPage"), "next"),
    page < pages - 1 && link(pages, siteText(lang, "lastPage"), "last"));
}

function home(show, { page: number, pages, total }, siteUrl, podcastLabel = defaultPodcastLabel, lang = "en") {
  return page({
    lang,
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
        show.episodes[0] && h("a", { class: "listen", href: encodeEpisodePath(show.episodes[0].path) }, siteText(lang, "listenToEpisode")))),
    h("h2", null, siteText(lang, "episodesHeading"), h("span", null, total)),
    pages > 1 && navigation(number, pages, lang),
    entries(show.episodes));
}

function archive(show, { page: number, pages }, siteUrl, lang = "en") {
  return page({
    lang,
    title: `${show.title} (${number}/${pages})`,
    css: "style.css",
    type: "website",
    siteName: show.title,
    description: show.description,
    image: show.cover,
    url: canonicalUrl(siteUrl, listPath(number)),
  },
    h("nav", null, h("a", { href: "index.html" }, siteText(lang, "backArrow"), cover(show), show.title)),
    h("h1", null, siteText(lang, "episodesHeading")),
    navigation(number, pages, lang),
    entries(show.episodes));
}

function detail(show, episode, siteUrl, lang = "en") {
  const prefix = relativePrefix(episode.path);
  return page({
    lang,
    title: `${episode.title} | ${show.title}`,
    css: `${prefix}style.css`,
    type: "article",
    siteName: show.title,
    description: episode.description,
    image: episodeSocialImage(show, episode),
    url: canonicalUrl(siteUrl, episode.path),
  },
    h("nav", null, h("a", { href: `${prefix}index.html` }, siteText(lang, "backArrow"), cover(show), show.title, siteText(lang, "backToListSuffix"))),
    h("article", null,
      date(episode),
      h("h1", null, episode.title),
      episode.audio
        ? h("audio", { controls: true, preload: "none", src: episode.audio })
        : h("p", null, siteText(lang, "noAudio")),
      h("p", null, Array.from(descriptionParts(episode), ({ text, href }) =>
        href ? h("a", { href }, text) : text))));
}

export const defaultPodcastLabel = "PODCAST";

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
    throw new AppError("config_invalid_site_url", { field: "siteUrl" });
  }
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash || url.origin === "null") {
    throw new AppError("config_invalid_site_url", { field: "siteUrl" });
  }
  return url.origin;
}

const allowedConfigKeys = new Set([
  "title",
  "accentColor",
  "hiddenEpisodes",
  "episodeUrlPattern",
  "siteUrl",
  "podcastLabel",
  "episodesPerPage",
  "language",
]);

export function appearance(config, base, custom) {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new AppError("config_not_object");
  }
  for (const key of Object.keys(config)) {
    if (!allowedConfigKeys.has(key)) {
      throw new AppError("config_unknown_key", { field: key });
    }
  }
  const { title, accentColor, hiddenEpisodes, episodeUrlPattern, siteUrl, podcastLabel, episodesPerPage, language } = config;
  if (title !== undefined && (typeof title !== "string" || !title.trim())) {
    throw new AppError("config_invalid_title", { field: "title" });
  }
  if (accentColor !== undefined && (typeof accentColor !== "string" || !/^#[0-9a-f]{6}$/i.test(accentColor))) {
    throw new AppError("config_invalid_accent_color", { field: "accentColor" });
  }
  let normalizedHidden = [];
  if (hiddenEpisodes !== undefined) {
    if (!Array.isArray(hiddenEpisodes)) {
      throw new AppError("config_invalid_hidden_episodes_type", { field: "hiddenEpisodes" });
    }
    const normalized = normalizeHiddenEntries(hiddenEpisodes);
    if (!normalized) {
      throw new AppError("config_invalid_hidden_episode_path", { field: "hiddenEpisodes" });
    }
    normalizedHidden = normalized;
  }
  const validatedPattern = validateEpisodeUrlPattern(episodeUrlPattern);
  if (podcastLabel !== undefined && typeof podcastLabel !== "string") {
    throw new AppError("config_invalid_podcast_label", { field: "podcastLabel" });
  }
  if (episodesPerPage !== undefined && (!Number.isSafeInteger(episodesPerPage) || episodesPerPage <= 0)) {
    throw new AppError("config_invalid_episodes_per_page", { field: "episodesPerPage" });
  }
  if (language !== undefined && !isSupportedLanguage(language)) {
    throw new AppError("config_invalid_language", { field: "language" });
  }
  const normalizedPodcastLabel = podcastLabel === undefined ? defaultPodcastLabel : podcastLabel.trim();
  const normalizedSiteUrl = siteUrl === undefined ? undefined : normalizeSiteUrl(siteUrl);
  const accent = accentColor && `:root { --accent: ${accentColor}; }`;
  return {
    title,
    css: [base, accent, custom.trim()].filter(Boolean).join("\n"),
    hiddenEpisodes: normalizedHidden,
    siteUrl: normalizedSiteUrl,
    ...(validatedPattern !== undefined ? { episodeUrlPattern: validatedPattern } : {}),
    ...(normalizedPodcastLabel !== defaultPodcastLabel ? { podcastLabel: normalizedPodcastLabel } : {}),
    ...(episodesPerPage !== undefined ? { episodesPerPage } : {}),
    ...(language !== undefined ? { language } : {}),
  };
}

export function visibleEpisodes(episodes, hiddenEpisodes = []) {
  if (!hiddenEpisodes?.length) return episodes;
  const hidden = new Set(hiddenEpisodes);
  return episodes.filter((episode) => !hidden.has(`id:${episode.key}`));
}

export function listPage(show, list, { title, siteUrl, podcastLabel, language } = {}) {
  const view = title ? { ...show, title } : show;
  const lang = resolveSiteLanguage(language, show.language);
  return {
    path: listPath(list.page),
    content: list.page === 1 ? home(view, list, siteUrl, podcastLabel, lang) : archive(view, list, siteUrl, lang),
  };
}

export function episodePage(show, episode, { title, siteUrl, language } = {}) {
  const lang = resolveSiteLanguage(language, show.language);
  return { path: episode.path, content: detail(title ? { ...show, title } : show, episode, siteUrl, lang) };
}

export function* pages(show, theme = {}) {
  const resolvedTheme = { ...theme, language: resolveSiteLanguage(theme.language, show.language) };
  const episodes = visibleEpisodes(show.episodes, resolvedTheme.hiddenEpisodes);
  for (const list of paginate(episodes.length, resolvedTheme.episodesPerPage)) {
    yield listPage({ ...show, episodes: episodes.slice(list.start, list.end) }, list, resolvedTheme);
  }
  for (const episode of episodes) yield episodePage(show, episode, resolvedTheme);
}
