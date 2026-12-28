import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { CHAPTERS, END, MOMENTS } from "../web/story/story";
import { even, Track } from "../web/story/timeline";

test("a change goes from the value at its start to the new one", () => {
  const track = new Track(1);
  track.change(5, 10, 2, even);
  assert.deepEqual([0, 10, 11, 12, 99].map((time) => track.at(time)), [1, 1, 3, 5, 5]);
});

test("a change that begins during another one starts from where that one is", () => {
  const track = new Track(0);
  track.change(10, 0, 10, even);
  track.change(0, 5, 5, even);
  assert.deepEqual([4, 5, 7.5, 10].map((time) => track.at(time)), [4, 5, 2.5, 0]);
});

test("a real run reaches the moments in the order in which the story tells them", () => {
  const moments = Object.values(MOMENTS);
  assert.deepEqual(moments, [...moments].sort((a, b) => a - b));
  assert.deepEqual([...CHAPTERS, END], [...CHAPTERS, END].sort((a, b) => a - b));
});

test("the town has every part that the story moves", async () => {
  const read = (name: string) => readFile(new URL(`../web/story/${name}`, import.meta.url), "utf8");
  const [story, town] = [await read("story.ts"), await read("town.svg")];
  const parts = [...story.matchAll(/\b(?:part|word|find)\("([^"]+)"/g)].map(([, id]) => id!);
  assert.ok(parts.length > 30);
  assert.deepEqual(parts.filter((id) => !town.includes(`id="${id}"`)), []);
});
