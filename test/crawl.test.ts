import { test } from "node:test";
import assert from "node:assert/strict";
import { crawls, lineTops, wrapWords } from "../src/crawl.ts";

/** Fits when the line is at most `chars` long. */
const within = (chars: number) => (line: string) => line.length <= chars;

test("wraps on spaces and keeps words whole", () => {
  assert.deepEqual(wrapWords("NEXT: Dragon hoard heist", within(12)), ["NEXT: Dragon", "hoard heist"]);
  assert.deepEqual(wrapWords("NEXT: Dragon hoard heist", within(10)), ["NEXT:", "Dragon", "hoard", "heist"]);
});

test("breaks a word too long for one line", () => {
  assert.deepEqual(wrapWords("Supercalifragilistic", within(8)), ["Supercal", "ifragili", "stic"]);
});

test("one short line stays one line", () => {
  assert.deepEqual(wrapWords("NEXT: Go", within(20)), ["NEXT: Go"]);
});

test("empty text gives no lines", () => {
  assert.deepEqual(wrapWords("   ", within(5)), []);
});

test("a block that fits the display does not crawl", () => {
  // Start 3, lines of 6 px: two lines end at 15, inside 16 px.
  assert.equal(crawls(2, 3, 6, 16), false);
  assert.deepEqual(lineTops(2, 99, 3, 6, 16), [3, 9]);
});

test("a tall block crawls: starts below the display and climbs one pixel a step", () => {
  assert.equal(crawls(3, 3, 6, 16), true);
  assert.deepEqual(lineTops(3, 0, 3, 6, 16), [16, 22, 28]);
  assert.deepEqual(lineTops(3, 1, 3, 6, 16), [15, 21, 27]);
});

test("the crawl starts again once the last line has left the top", () => {
  // Cycle = height + count * lineH = 16 + 18 = 34 steps.
  assert.deepEqual(lineTops(3, 34, 3, 6, 16), lineTops(3, 0, 3, 6, 16));
});
