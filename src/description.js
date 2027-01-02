import { decodeHTMLAttribute } from "entities";
import { Parser } from "htmlparser2";

export function hasAuthorityAt(value) {
  const start = value.indexOf("://") + 3;
  const rest = value.slice(start);
  const end = rest.search(/[/?#]/);
  return (end === -1 ? rest : rest.slice(0, end)).includes("@");
}

function linkUrl(value) {
  if (typeof value !== "string" || !/^https?:\/\/[^/?#]/i.test(value) ||
      /[\s\\<>"\p{Cc}]/u.test(value) || hasAuthorityAt(value) || !URL.canParse(value)) return null;
  const url = new URL(value);
  return url.username || url.password ? null : value;
}

const breaks = new Set(["p", "br", "li", "div"]);

export function episodeDescription(html) {
  let description = "";
  const links = [];
  let anchor;

  function append(value) {
    let chunk = value.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\n{3,}/g, "\n\n");
    if (!description) chunk = chunk.trimStart();
    if (description.endsWith("\n\n")) chunk = chunk.replace(/^\n+/, "");
    else if (description.endsWith("\n")) chunk = chunk.replace(/^\n\n/, "\n");
    description += chunk;
  }

  function closeAnchor() {
    if (anchor && description.length > anchor.start) links.push({ ...anchor, end: description.length });
    anchor = undefined;
  }

  new Parser({
    ontext: append,
    onopentag(name, attributes) {
      if (breaks.has(name)) append("\n");
      if (name === "a") {
        closeAnchor();
        const href = decodeHTMLAttribute(attributes.href ?? "").trim();
        anchor = { start: description.length, href: linkUrl(href) };
      }
    },
    onclosetag(name, implied) {
      if (name === "a") closeAnchor();
      if (!implied && breaks.has(name)) append("\n");
    },
  }, { decodeEntities: false }).end(html);

  description = description.trimEnd();
  while (links.length && links.at(-1).start >= description.length) links.pop();
  if (!links.length) return { description };
  links.at(-1).end = Math.min(links.at(-1).end, description.length);
  return { description, links };
}

function trimUrl(candidate) {
  let parentheses = 0;
  let brackets = 0;
  for (const char of candidate) {
    if (char === "(") parentheses++;
    if (char === ")") parentheses--;
    if (char === "[") brackets++;
    if (char === "]") brackets--;
  }
  let end = candidate.length;
  while (end) {
    const char = candidate[end - 1];
    if (char === ")" && parentheses < 0) parentheses++;
    else if (char === "]" && brackets < 0) brackets++;
    else if (!".,;:!?".includes(char)) break;
    end--;
  }
  return candidate.slice(0, end);
}

export function* descriptionParts({ description, links = [] }) {
  const text = typeof description === "string" ? description : "";
  let offset = 0;
  for (const link of Array.isArray(links) ? links : []) {
    if (!Number.isInteger(link?.start) || !Number.isInteger(link?.end) ||
        link.start < offset || link.end <= link.start || link.end > text.length) continue;
    yield* plainParts(text.slice(offset, link.start));
    yield { text: text.slice(link.start, link.end), href: linkUrl(link.href) };
    offset = link.end;
  }
  yield* plainParts(text.slice(offset));
}

function* plainParts(value) {
  const urls = /https?:\/\/[^\s<>"'“”‘’、。，．！？「」『』【】（）〈〉《》]+/gi;
  let offset = 0;
  for (const match of value.matchAll(urls)) {
    const text = trimUrl(match[0]);
    const href = linkUrl(text);
    if (!href) continue;
    yield { text: value.slice(offset, match.index) };
    yield { text, href };
    offset = match.index + text.length;
  }
  yield { text: value.slice(offset) };
}
