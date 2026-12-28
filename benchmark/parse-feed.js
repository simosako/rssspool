import { XMLParser, XMLValidator } from "fast-xml-parser";

const parser = new XMLParser({
  ignoreAttributes: false,
  parseTagValue: false,
  isArray: (name) => name === "item",
});

export function parseFeed(xml) {
  if (XMLValidator.validate(xml) !== true) throw new Error("Invalid XML");
  const channel = parser.parse(xml)?.rss?.channel;
  if (!channel || typeof channel !== "object" || !Array.isArray(channel.item)) {
    throw new Error("Expected a non-empty RSS channel");
  }
  const seen = new Set();
  return channel.item.map((item) => {
    const episode = {
      guid: item.guid,
      title: item.title,
      description: item.description,
      audioUrl: item.enclosure?.["@_url"],
      imageUrl: item.image,
    };
    if (Object.values(episode).some((value) => typeof value !== "string" || !value)) {
      throw new Error("Invalid episode");
    }
    if (seen.has(episode.guid)) throw new Error("Duplicate GUID");
    seen.add(episode.guid);
    return episode;
  });
}
