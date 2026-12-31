import { descriptionParts } from "./description.js";
import { jsx as h } from "hono/jsx";

function page(title, css, ...children) {
  const html = h("html", { lang: "ja" },
    h("head", null,
      h("meta", { charset: "utf-8" }),
      h("meta", { name: "viewport", content: "width=device-width, initial-scale=1" }),
      h("title", null, title),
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

function home(show) {
  return page(show.title, "style.css",
    h("header", null,
      cover(show),
      h("div", null,
        h("small", null, "PODCAST"),
        h("h1", null, show.title),
        show.author && h("strong", null, show.author),
        h("p", null, show.description),
        show.episodes[0] && h("a", { class: "listen", href: show.episodes[0].path }, "▶　エピソードを聴く"))),
    h("h2", null, "エピソード", h("span", null, show.episodes.length)),
    h("ol", null, show.episodes.map((episode) =>
      h("li", null, h("a", { href: episode.path },
        date(episode), h("b", null, episode.title), h("i", { "aria-hidden": "true" }, "→"))))));
}

function detail(show, episode) {
  return page(`${episode.title} | ${show.title}`, "../style.css",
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

export function appearance(config, base, custom) {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("rssspool.json: オブジェクトを指定してください。");
  }
  for (const key of Object.keys(config)) {
    if (key !== "title" && key !== "accentColor" && key !== "hiddenEpisodes") {
      throw new Error(`rssspool.json: 未知の項目 ${key}`);
    }
  }
  const { title, accentColor, hiddenEpisodes } = config;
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
  const accent = accentColor && `:root { --accent: ${accentColor}; }`;
  return {
    title,
    css: [base, accent, custom.trim()].filter(Boolean).join("\n"),
    hiddenEpisodes: hiddenEpisodes ? [...new Set(hiddenEpisodes)].sort() : [],
  };
}

export function visibleEpisodes(episodes, hiddenEpisodes = []) {
  if (!hiddenEpisodes?.length) return episodes;
  const hidden = new Set(hiddenEpisodes);
  return episodes.filter((episode) => !hidden.has(episode.path));
}

export function indexPage(show, { title, hiddenEpisodes } = {}) {
  const episodes = visibleEpisodes(show.episodes, hiddenEpisodes);
  return { path: "index.html", content: home({ ...show, title: title ?? show.title, episodes }) };
}

export function episodePage(show, episode, { title } = {}) {
  return { path: episode.path, content: detail(title ? { ...show, title } : show, episode) };
}

export function* pages(show, theme = {}) {
  const episodes = visibleEpisodes(show.episodes, theme.hiddenEpisodes);
  const visible = { ...show, episodes };
  yield indexPage(visible, theme);
  for (const episode of episodes) yield episodePage(show, episode, theme);
}
