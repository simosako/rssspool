const origin = "https://example.invalid";

export function episodeId(index) {
  return `episode-${String(index).padStart(5, "0")}`;
}

export function imagePath(index) {
  return index % 2 === 0 ? "/images/shared.svg" : `/images/${episodeId(index)}.svg`;
}

export function image(path) {
  const match = /^\/images\/(shared|episode-\d{5})\.svg$/.exec(path);
  if (!match) return null;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#456"/><text x="4" y="32" fill="white">${match[1]}</text></svg>`;
}

export function feed(count) {
  if (!Number.isSafeInteger(count) || count < 0 || count > 5000) {
    throw new RangeError("count must be an integer from 0 to 5000");
  }
  const items = Array.from({ length: count }, (_, index) => {
    const id = episodeId(index);
    return `<item><guid>${id}</guid><title>Episode ${index}</title><description>Synthetic description ${index}</description><enclosure url="${origin}/audio/${id}.mp3" type="audio/mpeg" length="0"/><image>${origin}${imagePath(index)}</image></item>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Synthetic podcast</title><link>${origin}/</link><description>Synthetic benchmark feed</description>${items.join("")}</channel></rss>`;
}
