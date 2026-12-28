import test from "node:test";
import assert from "node:assert/strict";
import { feed } from "./fixtures.js";
import { parseFeed } from "./parse-feed.js";

test("parse synthetic feed without changing identifiers or media URLs", () => {
  const items = parseFeed(feed(100));
  assert.equal(items.length, 100);
  assert.equal(items[0].guid, "episode-00000");
  assert.equal(items[0].audioUrl, "https://example.invalid/audio/episode-00000.mp3");
  assert.equal(items[1].imageUrl, "https://example.invalid/images/episode-00001.svg");
});

for (const count of [100, 1000, 5000]) {
  test(`parse all ${count} synthetic GUIDs`, () => {
    const items = parseFeed(feed(count));
    assert.equal(items.length, count);
    assert.equal(new Set(items.map((item) => item.guid)).size, count);
    assert.equal(items[count - 1].guid, `episode-${String(count - 1).padStart(5, "0")}`);
  });
}

test("reject invalid XML and duplicate episode identifiers", () => {
  assert.throws(() => parseFeed("<rss>"));
  const xml = feed(2).replace("<guid>episode-00001</guid>", "<guid>episode-00000</guid>");
  assert.throws(() => parseFeed(xml), /Duplicate GUID/);
});
