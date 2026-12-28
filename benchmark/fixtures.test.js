import test from "node:test";
import assert from "node:assert/strict";
import { episodeId, feed, image, imagePath } from "./fixtures.js";

for (const count of [100, 1000, 5000]) {
  test(`fixture is reproducible for ${count} episodes`, () => {
    const first = feed(count);
    const second = feed(count);
    const guids = [...first.matchAll(/<guid>([^<]+)<\/guid>/g)].map((match) => match[1]);
    const secondGuids = [...second.matchAll(/<guid>([^<]+)<\/guid>/g)].map((match) => match[1]);
    assert.equal(first, second);
    assert.equal(guids.length, count);
    assert.equal(new Set(guids).size, count);
    assert.deepEqual(guids, secondGuids);
    assert.deepEqual(guids, Array.from({ length: count }, (_, i) => episodeId(i)));
    for (let i = 0; i < count; i++) {
      const path = imagePath(i);
      assert.ok(first.includes(`https://example.invalid${path}`));
      assert.ok(image(path)?.startsWith("<svg "));
    }
  });
}

test("invalid counts and image paths are rejected", () => {
  for (const count of [-1, 5001, 1.5, NaN]) assert.throws(() => feed(count), RangeError);
  assert.equal(image("/images/other.svg"), null);
});
