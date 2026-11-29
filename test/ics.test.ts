import { test } from "node:test";
import assert from "node:assert/strict";
import { bytesToAscii, createPicker, parseDuration, parseIcsDate, printable } from "../src/ics.ts";

const FEED = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "DTSTART:20261129T180000Z",
  "DTEND:20261129T210000Z",
  "SUMMARY:Masks of Nyarlathotep: Shiang Hai \u{1F3F3}️",
  "DESCRIPTION:Adventure Link: https://example.com/a-very-long-link-that-is",
  " -folded-onto-two-lines",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "DTSTART:20261206T180000Z",
  "DURATION:PT2H30M",
  "SUMMARY:Next week\\, part 2",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "DTSTART:20261130T180000Z",
  "DTEND:20261130T200000Z",
  "SUMMARY:Cancelled one",
  "STATUS:CANCELLED",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "DTSTART;VALUE=DATE:20261129",
  "DTEND;VALUE=DATE:20261130",
  "SUMMARY:All day",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

const at = (iso: string) => Date.parse(iso);

function pick(feed: string, now: number, pieceSize: number) {
  const bytes = new TextEncoder().encode(feed);
  const picker = createPicker(now);
  for (let i = 0; i < bytes.length; i += pieceSize) picker.push(bytesToAscii(bytes.subarray(i, i + pieceSize)));
  return picker.finish();
}

test("dates", () => {
  assert.equal(parseIcsDate("20261129T180000Z"), at("2026-11-29T18:00:00Z"));
  assert.equal(parseIcsDate("20261129"), null);
  assert.equal(parseDuration("PT2H30M"), 9000_000);
  assert.equal(parseDuration("P1DT1H"), 25 * 3600_000);
});

test("printable drops emoji", () => {
  assert.equal(printable("Hai \u{1F3F3}️‍\u{1F308}"), "Hai");
});

test("finds the current and the next event, whatever the piece size", () => {
  for (const size of [1, 7, 64, 100_000]) {
    const result = pick(FEED, at("2026-11-29T19:00:00Z"), size);
    assert.equal(result.current?.title, "Masks of Nyarlathotep: Shiang Hai", `size ${size}`);
    assert.equal(result.current?.end, at("2026-11-29T21:00:00Z"));
    assert.equal(result.next?.title, "Next week, part 2");
    assert.equal(result.next?.end, at("2026-12-06T20:30:00Z"));
    assert.equal(result.events, 2);
  }
});

test("no current event before the first one starts", () => {
  const result = pick(FEED, at("2026-11-29T10:00:00Z"), 50);
  assert.equal(result.current, null);
  assert.equal(result.next?.start, at("2026-11-29T18:00:00Z"));
});

test("nothing after the last one", () => {
  const result = pick(FEED, at("2027-01-01T00:00:00Z"), 50);
  assert.equal(result.current, null);
  assert.equal(result.next, null);
});
