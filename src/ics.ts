/**
 * A small iCalendar (.ics) reader for BUSY Bar.
 *
 * A calendar feed can be hundreds of KiB, but the app's heap is about 128 KiB. So the feed is read piece by piece,
 * one line at a time, and only two events are kept: the one happening now and the next one. Memory use stays flat
 * no matter how big the feed is.
 */

/** One calendar event, times in ms since the epoch. */
export type CalendarEvent = { start: number; end: number; title: string };

/** What the feed says about now. */
export type Pick = { current: CalendarEvent | null; next: CalendarEvent | null; events: number };

/** Long lines (descriptions, attachments) are cut here: the app never shows them. */
const MAX_LINE = 400;

/** The BUSY Bar fonts are printable ASCII. Anything else (emoji, accents) is dropped. */
export function printable(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const ch = value.charCodeAt(i);
    if (ch >= 0x20 && ch <= 0x7e) out += value[i];
  }
  return out.replace(/\s+/g, " ").trim();
}

/** Undoes iCalendar text escapes: \, \; \n \\ */
function unescape(value: string): string {
  return value.replace(/\\([,;\\nN])/g, (_m, ch: string) => (ch === "n" || ch === "N" ? " " : ch));
}

/**
 * Reads an iCalendar date or date-time.
 * - `20260713T063000Z` is UTC.
 * - `20260713T063000` (with or without TZID) is taken as the bar's own local time.
 * - `20260713` (all day) returns null: an all-day event is not a game session.
 */
export function parseIcsDate(value: string): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(value.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6]].map(Number) as [number, number, number, number, number, number];
  return m[7] === "Z" ? Date.UTC(y, mo - 1, d, h, mi, s) : new Date(y, mo - 1, d, h, mi, s).getTime();
}

/** `PT2H30M`, `P1DT1H` → ms; null when it cannot be read. */
export function parseDuration(value: string): number | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
  if (!m || m[1] === "-") return null;
  const n = (i: number) => Number(m[i] ?? 0);
  return ((((n(2) * 7 + n(3)) * 24 + n(4)) * 60 + n(5)) * 60 + n(6)) * 1000;
}

/**
 * Takes the lines of a feed one by one and keeps only the event happening at `now` and the next one after it.
 * Feed it text with `push()`, in pieces of any size, then call `finish()`.
 */
export function createPicker(now: number) {
  let current: CalendarEvent | null = null;
  let next: CalendarEvent | null = null;
  let count = 0;

  /** Text after the last line break, waiting for the rest of its line. */
  let carry = "";
  /** The logical line being built: iCalendar folds long lines, and a line that starts with a space continues the last. */
  let line = "";
  let inEvent = false;
  let start: number | null = null;
  let end: number | null = null;
  let duration: number | null = null;
  let title = "";
  let cancelled = false;

  function offer(event: CalendarEvent): void {
    count += 1;
    if (event.start <= now && now < event.end) {
      // Two at once: the one that started last is the one being played.
      if (!current || event.start > current.start) current = event;
    } else if (event.start > now) {
      if (!next || event.start < next.start) next = event;
    }
  }

  function handle(raw: string): void {
    const colon = raw.indexOf(":");
    if (colon < 0) return;
    const key = raw.slice(0, colon);
    const value = raw.slice(colon + 1);
    const name = key.split(";")[0]!.toUpperCase();
    if (name === "BEGIN" && value.toUpperCase() === "VEVENT") {
      inEvent = true;
      start = end = duration = null;
      title = "";
      cancelled = false;
    } else if (!inEvent) {
      return;
    } else if (name === "END" && value.toUpperCase() === "VEVENT") {
      inEvent = false;
      const stop = end ?? (start !== null && duration !== null ? start + duration : null);
      if (start !== null && stop !== null && stop > start && !cancelled) offer({ start, end: stop, title: printable(unescape(title)) });
    } else if (name === "DTSTART") {
      start = parseIcsDate(value);
    } else if (name === "DTEND") {
      end = parseIcsDate(value);
    } else if (name === "DURATION") {
      duration = parseDuration(value);
    } else if (name === "SUMMARY") {
      title = value;
    } else if (name === "STATUS") {
      cancelled = value.trim().toUpperCase() === "CANCELLED";
    }
  }

  function take(physical: string): void {
    const text = physical.endsWith("\r") ? physical.slice(0, -1) : physical;
    if (text.startsWith(" ") || text.startsWith("\t")) {
      if (line.length < MAX_LINE) line += text.slice(1, 1 + MAX_LINE - line.length);
      return;
    }
    if (line !== "") handle(line);
    line = text.length > MAX_LINE ? text.slice(0, MAX_LINE) : text;
  }

  return {
    push(text: string): void {
      let from = 0;
      let at = text.indexOf("\n");
      if (at >= 0) {
        take(carry + text.slice(0, at));
        carry = "";
        from = at + 1;
        while ((at = text.indexOf("\n", from)) >= 0) {
          take(text.slice(from, at));
          from = at + 1;
        }
      }
      carry += text.slice(from);
      // A feed with no line breaks at all must not fill the heap.
      if (carry.length > MAX_LINE * 4) carry = carry.slice(0, MAX_LINE * 4);
    },
    finish(): Pick {
      if (carry !== "") take(carry);
      carry = "";
      if (line !== "") handle(line);
      line = "";
      return { current, next, events: count };
    },
  };
}

/**
 * Bytes → text, keeping printable ASCII and line breaks. Multi-byte UTF-8 characters (emoji, accents) become nothing,
 * which is all the bar's fonts can show anyway. The bar has no TextDecoder.
 */
export function bytesToAscii(bytes: Uint8Array): string {
  let out = "";
  const STEP = 1024;
  for (let i = 0; i < bytes.length; i += STEP) {
    const part: number[] = [];
    const stop = Math.min(bytes.length, i + STEP);
    for (let j = i; j < stop; j++) {
      const b = bytes[j]!;
      if ((b >= 0x20 && b < 0x7f) || b === 0x0a || b === 0x0d || b === 0x09) part.push(b);
    }
    out += String.fromCharCode.apply(null, part);
  }
  return out;
}
