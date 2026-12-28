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
        h("a", { class: "listen", href: show.episodes[0].path }, "▶　エピソードを聴く"))),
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
      h("p", null, episode.description)));
}

export function* pages(show) {
  yield { path: "index.html", content: home(show) };
  for (const episode of show.episodes) {
    yield { path: episode.path, content: detail(show, episode) };
  }
}
