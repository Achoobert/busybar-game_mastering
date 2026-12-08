/**
 * The upcoming session's name on the front display. It wraps to the room beside the clock, and when it is too tall
 * for the display it crawls up from the bottom, like the title crawl at the start of a film.
 */

/**
 * Splits `text` into lines that each pass `fits`. Words stay whole when they can; a word too long for any line is
 * broken up. `fits` decides the width, so this knows nothing about fonts.
 */
export function wrapWords(text: string, fits: (line: string) => boolean): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const joined = line ? `${line} ${word}` : word;
    if (fits(joined)) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    // Break a word that is too long for a whole line, one piece at a time.
    let rest = word;
    while (rest.length > 1 && !fits(rest)) {
      let cut = rest.length - 1;
      while (cut > 1 && !fits(rest.slice(0, cut))) cut--;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    line = rest;
  }
  if (line) lines.push(line);
  return lines;
}

/** True when `count` lines starting at `start` do not fit in `height`, so they must crawl. */
export function crawls(count: number, start: number, lineH: number, height: number): boolean {
  return start + count * lineH > height;
}

/**
 * Top y of each line at `step`. Lines that fit stay where they start. Lines that do not fit start just below the
 * display and move up one pixel per step; once the last one has left the top, the crawl starts again.
 */
export function lineTops(count: number, step: number, start: number, lineH: number, height: number): number[] {
  if (!crawls(count, start, lineH, height)) return Array.from({ length: count }, (_, i) => start + i * lineH);
  const cycle = height + count * lineH;
  const offset = step % cycle;
  return Array.from({ length: count }, (_, i) => height - offset + i * lineH);
}
