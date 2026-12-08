import { device } from "@shared/device";
import { Screen, type Element } from "./screen";
import {
  getBool,
  getColor,
  getInt,
  getString,
  readSettings,
  type Values,
} from "./settings";
import {
  bytesToAscii,
  createPicker,
  printable,
  type CalendarEvent,
} from "./ics";
import { crawls, lineTops, wrapWords } from "./crawl";
import {
  DIE_TICK_MS,
  MAX_DICE_WITH_SPARKS,
  dieInView,
  dieXpm,
  isGone,
  spawnDice,
  stepDie,
  type Die,
} from "./dice";
import manifest from "./appmeta/manifest.json";

/** Our app id, also used as the drawing owner on the display. */
const APP = manifest.id;

const WHITE = "#FFFFFFFF";
const GRAY = "#8A8F9CFF";
const DIM = "#2A2D35FF";
/** The unlit part of a running bar, and the dark behind words that sit on it: almost black. */
const SUPER_DARK = "#0B0D10FF";
const BLUE = "#4FA8FFFF";
const TICK = "#000000FF";
/**
 * Dims the bar behind the words: black over the bar, 10% at the top (bar at 90% brightness) to 30% at the bottom (bar
 * at 70%). The top stays brighter, the bottom dims more. The text is drawn on top at full color.
 */
/** How far left the clock text sits from its dim box's edge: 1 pixel, so the text hangs past the box. */
const BACKDROP_TOP = "#0000001A";
const BACKDROP_BOTTOM = "#0000004D";
/** The dim box: a vertical gradient from BACKDROP_TOP to BACKDROP_BOTTOM. */
const backdropBox = (id: string, x: number, width: number, y: number) =>
  rect(id, x, width, BACKDROP_TOP, 2, y, LINE_H, {
    fill: "gradient_v",
    fill_colors: [BACKDROP_TOP, BACKDROP_BOTTOM],
  });
const MINUTE = 60_000;
/** How long the bar counts overtime after a session ends, before it goes back to waiting. */
const OVERTIME_MS = 60 * MINUTE;
/** The bar redraws this often. A 3 hour session moves the bar one pixel every 2.5 minutes, so this is plenty. */
const TICK_MS = 5000;
/** The next session's name crawls up one pixel per step. */
const CRAWL_MS = 300;
/** Overtime throbs: the text drops a pixel and comes back. */
const THROB_MS = 500;
/** Last call: sparks fly right to left. Every third spark is fast (3 pixels per step), the rest move 1 pixel per step. */
const SPARK_MS = 150;
/** After the last manual dial turn, the bars wait this long before they follow the time again. */
const BAR_HOLD_MS = 500;
/** Sparks in the air at once. Each one is two elements (the spark and its trail), redrawn every step. */
const SPARKS = 10;
/** Height of one line of the small font, for the crawl. Measured guess: check on the bar. */
const LINE_H = 6;
/** The wheel moves a manual session's length by this much, and a running session's end by the smaller step. */
const LENGTH_STEP = 15;
const EXTEND_STEP = 5;
const NOTE_MS = 2000;
const STORAGE_KEY = "pacer";
const SOUND = "shared/sounds/calendar_event_starts.snd";

/** The front display is 72x16; the bar fills all of it and the text line sits on top. */
const W = 72;
const H = 16;
/** Top of the text line (label and clock), so it sits in the middle of the bar. */
const TEXT_Y = 3;
/** The back display is 160x80. */
const BACK_W = 160;
const BACK_H = 80;

type Settings = {
  url: string;
  title: string;
  warnMinutes: number;
  warnText: string;
  finalMinutes: number;
  finalText: string;
  endText: string;
  acts: number;
  defaultMinutes: number;
  leadMinutes: number;
  refreshMinutes: number;
  sound: boolean;
  colorOk: string;
  colorWarn: string;
  colorFinal: string;
};

/** The settings from the bar's saved values. Any value missing or wrong falls back to its default here. */
function settingsFrom(v: Values): Settings {
  const words = (key: string, fallback: string) =>
    printable(getString(v, key, fallback)).toUpperCase() || fallback;
  return {
    url: getString(v, "ics_url", "").replace(/^webcal:\/\//i, "https://"),
    title: printable(getString(v, "title", "")),
    warnMinutes: getInt(v, "warn_minutes", 30, 0, 240),
    warnText: words("warn_text", "WRAP UP"),
    finalMinutes: getInt(v, "final_minutes", 10, 0, 120),
    finalText: words("final_text", "LAST SCENE"),
    endText: words("end_text", "OVERTIME!"),
    acts: getInt(v, "acts", 3, 1, 6),
    defaultMinutes: getInt(v, "default_minutes", 180, 15, 720),
    leadMinutes: getInt(v, "lead_minutes", 60, 0, 1440),
    refreshMinutes: getInt(v, "refresh_minutes", 10, 2, 120),
    sound: getBool(v, "sound", true),
    colorOk: getColor(v, "color_ok", "#30E060FF"),
    colorWarn: getColor(v, "color_warn", "#FFB020FF"),
    colorFinal: getColor(v, "color_final", "#FF4030FF"),
  };
}

async function loadSettings(): Promise<Settings> {
  return settingsFrom(await readSettings());
}

// --------------------------------------------------------------------------------------------- saved between runs

/**
 * What the app keeps on the bar, so a restart (or a lost Wi-Fi) does not lose the session. Writes go to flash, so
 * they happen only when something changes: a new calendar answer, START, the wheel.
 */
type Saved = {
  /** The events the calendar last named: the one going on, the next one, and the one that just ended. */
  events: CalendarEvent[];
  /** A session started by hand. `left` is set while it is paused. */
  manual: (CalendarEvent & { left?: number; planned?: number }) | null;
  /** Minutes the wheel added to (or took from) a calendar event, by the event's start. */
  extend: { start: number; ms: number } | null;
  /** The end of a session whose overtime the person dismissed. */
  dismissed: number;
  syncedAt: number;
  /** The calendar link the events came from: a new link starts over. */
  url: string;
  /** The mode picked last time, picked again by default. */
  mode?: Mode;
};

function load(): Saved {
  const empty: Saved = {
    events: [],
    manual: null,
    extend: null,
    dismissed: 0,
    syncedAt: 0,
    url: "",
  };
  try {
    const saved = JSON.parse(
      localStorage.getItem(STORAGE_KEY) ?? "null",
    ) as Partial<Saved> | null;
    if (saved && Array.isArray(saved.events)) return { ...empty, ...saved };
  } catch {
    // Nothing saved, or not readable: start fresh.
  }
  return empty;
}

let lastWritten = "";
function save(state: Saved): void {
  const json = JSON.stringify(state);
  if (json === lastWritten) return;
  try {
    localStorage.setItem(STORAGE_KEY, json);
    lastWritten = json;
  } catch (err) {
    console.error(`${APP}: not saved: ${String(err)}`);
  }
}

// ------------------------------------------------------------------------------------------------ the calendar

/**
 * Reads the feed piece by piece and keeps only the event going on now and the next one. A full feed is often bigger
 * than the app's whole heap, so it is never held in memory at once. Never throws: returns the reason instead.
 */
async function readCalendar(
  url: string,
  now: number,
): Promise<
  { current: CalendarEvent | null; next: CalendarEvent | null } | string
> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch (err) {
    if (!(await online())) return "no Wi-Fi";
    return short(err);
  }
  if (!response.ok) return `HTTP ${response.status}`;
  const picker = createPicker(now);
  let bytes = 0;
  try {
    const reader = response.body?.getReader();
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          bytes += value.length;
          picker.push(bytesToAscii(value));
        }
      }
    } else {
      picker.push(printable(await response.text()));
    }
  } catch (err) {
    return short(err);
  }
  const pick = picker.finish();
  console.log(`calendar: ${pick.events} events, ${bytes} bytes`);
  if (pick.events === 0) return "no events in feed";
  return { current: pick.current, next: pick.next };
}

/** The bar's fetch errors, in a few words that fit the back display. */
function short(err: unknown): string {
  const reason = err instanceof Error ? err.message : String(err);
  if (/timeout/i.test(reason)) return "timed out";
  if (/TLS/i.test(reason)) return "TLS failed";
  if (/connect/i.test(reason)) return "can't connect";
  if (/incomplete|chunk/i.test(reason)) return "cut off";
  return reason.slice(0, 20);
}

async function online(): Promise<boolean> {
  try {
    return (await device.WifiStatusGet()).state === "connected";
  } catch {
    return true;
  }
}

// --------------------------------------------------------------------------------------------------- the session

type Phase =
  | "idle"
  | "upcoming"
  | "running"
  | "warn"
  | "final"
  | "overtime"
  | "paused";

/** AUTO follows the calendar. MANUAL is a timer started by hand. */
type Mode = "auto" | "manual";

/** A session's planned length is kept apart from its end, so the wheel can shorten it without shrinking the bar's full length. */
type Planned = CalendarEvent & { planned?: number };

type Session = {
  phase: Phase;
  event: Planned | null;
  manual: boolean;
  end: number;
  left: number;
};

/** Works out what to show at `now` from what is saved. Pure, so the display never waits on the network. */
function resolve(s: Settings, saved: Saved, now: number, mode: Mode): Session {
  if (mode === "manual") {
    const m = manualActive(saved, now);
    if (!m)
      return { phase: "idle", event: null, manual: true, end: 0, left: 0 };
    if (m.left !== undefined)
      return {
        phase: "paused",
        event: m,
        manual: true,
        end: now + m.left,
        left: m.left,
      };
    return phaseOf(s, m, m.end, now, true);
  }
  const extend = (e: CalendarEvent) =>
    saved.extend && saved.extend.start === e.start ? saved.extend.ms : 0;
  // The one going on now, if any; when two overlap, the later start wins.
  let best: CalendarEvent | null = null;
  for (const e of saved.events) {
    if (
      e.start <= now &&
      now < e.end + extend(e) &&
      (!best || e.start > best.start)
    )
      best = e;
  }
  if (best) return phaseOf(s, best, best.end + extend(best), now, false);
  // Next one soon?
  let soon: CalendarEvent | null = null;
  for (const e of saved.events) {
    if (
      e.start > now &&
      e.start - now <= s.leadMinutes * MINUTE &&
      (!soon || e.start < soon.start)
    )
      soon = e;
  }
  if (soon)
    return {
      phase: "upcoming",
      event: soon,
      manual: false,
      end: soon.start,
      left: soon.start - now,
    };
  // One that just ended: overtime.
  for (const e of saved.events) {
    const end = e.end + extend(e);
    if (end <= now && now < end + OVERTIME_MS && saved.dismissed !== end)
      return {
        phase: "overtime",
        event: e,
        manual: false,
        end,
        left: end - now,
      };
  }
  return { phase: "idle", event: null, manual: false, end: 0, left: 0 };
}

/** The manual session, if there is one still worth showing (running, paused, or in overtime). */
function manualActive(saved: Saved, now: number): Saved["manual"] {
  const m = saved.manual;
  if (!m) return null;
  // Started "in the future": the clock was wrong when it began (not synced yet, or moved back). Not a real session.
  if (m.start > now + MINUTE) return null;
  if (m.left !== undefined) return m;
  return now < m.end + OVERTIME_MS && saved.dismissed !== m.end ? m : null;
}

/** The mode the chooser starts on: a running timer, a session on the calendar, or the last choice. */
function startPick(s: Settings, saved: Saved, now: number): Mode {
  if (manualActive(saved, now)) return "manual";
  if (s.url !== "" && resolve(s, saved, now, "auto").phase !== "idle")
    return "auto";
  return saved.mode ?? (s.url !== "" ? "auto" : "manual");
}

function phaseOf(
  s: Settings,
  e: CalendarEvent,
  end: number,
  now: number,
  manual: boolean,
): Session {
  const left = end - now;
  const phase: Phase =
    left <= 0
      ? "overtime"
      : s.finalMinutes > 0 && left <= s.finalMinutes * MINUTE
        ? "final"
        : s.warnMinutes > 0 && left <= s.warnMinutes * MINUTE
          ? "warn"
          : "running";
  return { phase, event: e, manual, end, left };
}

// ---------------------------------------------------------------------------------------------------- the screen

const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function when(ms: number, now: number): string {
  const d = new Date(ms);
  const sameDay = new Date(now).toDateString() === d.toDateString();
  return sameDay
    ? hhmm(ms)
    : `${DAYS[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1} ${hhmm(ms)}`;
}
/** "3:00" for 180 minutes, "45m" for 45. */
const length = (minutes: number) =>
  minutes >= 60
    ? `${Math.floor(minutes / 60)}:${pad(minutes % 60)}`
    : `${minutes}m`;

/** Rough width of `value` in the small font, for fitting the label next to the clock. */
/**
 * Pixel advance of each printable ASCII character (32 to 126) in the `small` font (busy_regular_5, LVGL glyph table):
 * how far the pen moves after it. Generated from lib/lvgl_addons/fonts/lv_font_busy_regular_5.c in the firmware repo.
 */
const SMALL_ADV = [
  2, 2, 4, 6, 4, 5, 5, 2, 3, 3, 4, 4, 2, 3, 2, 3, 4, 3, 4, 4, 4, 4, 4, 4, 4, 4,
  2, 3, 4, 4, 4, 4, 5, 5, 5, 5, 5, 5, 5, 5, 5, 2, 4, 5, 4, 6, 5, 5, 5, 5, 5, 5,
  4, 5, 4, 6, 4, 4, 4, 3, 3, 3, 4, 4, 0, 4, 4, 4, 4, 4, 3, 4, 4, 2, 3, 4, 2, 6,
  4, 4, 4, 4, 3, 4, 3, 4, 4, 6, 4, 4, 4, 4, 2, 4, 5,
];
/** Ink width of each printable ASCII character in the `small` font: the glyph's own pixels, from its left edge. */
const SMALL_INK = [
  1, 1, 3, 5, 3, 4, 4, 1, 2, 2, 3, 3, 1, 2, 1, 2, 3, 2, 3, 3, 3, 3, 3, 3, 3, 3,
  1, 2, 3, 3, 3, 3, 4, 4, 4, 4, 4, 4, 4, 4, 4, 1, 3, 4, 3, 5, 4, 4, 4, 4, 4, 4,
  3, 4, 3, 5, 3, 3, 3, 2, 2, 2, 3, 3, 0, 3, 3, 3, 3, 3, 2, 3, 3, 1, 2, 3, 1, 5,
  3, 3, 3, 3, 2, 3, 2, 3, 3, 5, 3, 3, 3, 3, 1, 3, 4,
];
const glyphIndex = (ch: string) => {
  const o = ch.charCodeAt(0) - 32;
  return o >= 0 && o < SMALL_ADV.length ? o : 0;
};
/** Pixels the text moves the pen across: the sum of the advances. */
const textWidth = (value: string) =>
  [...value].reduce((sum, ch) => sum + SMALL_ADV[glyphIndex(ch)]!, 0);
/** Pixels from the first letter's left edge to the last letter's furthest-right pixel. Used for the dim boxes. */
const inkWidth = (value: string) => {
  const chars = [...value];
  if (chars.length === 0) return 0;
  const last = chars.length - 1;
  const before = chars
    .slice(0, last)
    .reduce((sum, ch) => sum + SMALL_ADV[glyphIndex(ch)]!, 0);
  return before + SMALL_INK[glyphIndex(chars[last]!)]!;
};

function label(
  id: string,
  value: string,
  tint: string,
  width: number,
): Element {
  // A label too long for its room scrolls, slowly; a short one stands still.
  const scroll =
    textWidth(value) > width
      ? {
          scroll_rate: 900,
          scroll_start_delay: 2000,
          scroll_repeat_delay: 3000,
        }
      : {};
  return {
    id,
    type: "text",
    text: value || " ",
    font: "small",
    color: tint,
    x: 0,
    y: TEXT_Y,
    width,
    align: "top_left",
    z_index: 4,
    ...scroll,
  };
}

/** Text sits at z 4, above the act ticks (z 3), so a tick never cuts a letter. The time on the right, on the same line as the label. Minutes only: "1:23" or "45m". */
function clock(value: string, tint: string): Element {
  return {
    id: "clock_text",
    type: "text",
    text: value,
    font: "small",
    color: tint,
    x: W,
    y: TEXT_Y,
    align: "top_right",
    z_index: 4,
  };
}

/** Minutes left, rounded up, so "1m" shows until the very end. */
const minutesLeft = (ms: number) => length(Math.ceil(Math.max(0, ms) / MINUTE));

function rect(
  id: string,
  x: number,
  width: number,
  fill: string,
  z: number,
  y = 0,
  height = H,
  extra: Record<string, unknown> = {},
): Element {
  return {
    id,
    type: "rectangle",
    x,
    y,
    width,
    height,
    fill: "solid",
    fill_colors: [fill],
    border_width: 0,
    z_index: z,
    ...extra,
  };
}

/** The whole columns of the bar that have drained, counted from the left. */
function drainedColumns(fraction: number): number {
  const pixels = W * H;
  const gone =
    pixels - Math.max(0, Math.min(pixels, Math.ceil(pixels * fraction)));
  return Math.floor(gone / H);
}

/** The colored part of the bar is the time left: it drains from the left as the session goes on. */
function bar(
  s: Settings,
  fraction: number,
  tint: string,
  track: string,
): Element[] {
  // The bar empties from the left, one pixel at a time: each column loses its pixels top to bottom before the next
  // column starts, so the bar moves H times as often as a whole-column bar would.
  const elements: Element[] = [rect("track", 0, W, track, 0)];
  const pixels = W * H;
  const gone =
    pixels - Math.max(0, Math.min(pixels, Math.ceil(pixels * fraction)));
  const column = Math.floor(gone / H);
  const dark = gone % H;
  if (dark > 0)
    elements.push(rect("fill_edge", column, 1, tint, 1, dark, H - dark));
  const from = column + (dark > 0 ? 1 : 0);
  if (from < W) elements.push(rect("fill", from, W - from, tint, 1));
  for (let i = 1; i < s.acts; i++)
    elements.push(rect(`tick${i}`, Math.round((W * i) / s.acts), 1, TICK, 3));
  return elements;
}

function title(s: Settings, session: Session): string {
  return (s.title || session.event?.title || "SESSION").toUpperCase();
}

/** How full the bar is, 0 to 1, for both displays. */
function fraction(session: Session): number {
  const { phase, event, left } = session;
  if (phase === "idle" || phase === "upcoming") return 1;
  if (phase === "overtime") return 0;
  // The full length: a manual session's planned length, or a calendar event's own length (the wheel's extra time does not count).
  const total = !event ? 1 : (event.planned ?? event.end - event.start);
  return Math.max(0, Math.min(1, left / total));
}

/** The upcoming session's name, wrapped to the room left of the clock, one entry per line. */
function nextLines(s: Settings, session: Session): string[] {
  const room = W - textWidth(minutesLeft(session.left)) - 2;
  return wrapWords(
    `NEXT: ${title(s, session)}`,
    (line) => textWidth(line) <= room,
  );
}

/** The upcoming phase: the name on the left (wrapped, crawling if it is tall), the clock on the right, the full bar. */
function nextElements(s: Settings, session: Session, step: number): Element[] {
  const lines = nextLines(s, session);
  const tops = lineTops(lines.length, step, TEXT_Y, LINE_H, H);
  const text = lines.flatMap((line, i): Element[] => {
    const y = tops[i]!;
    // A line above or below the display is left out, so the screen clears it.
    if (y + LINE_H <= 0 || y >= H) return [];
    return [
      {
        id: `next_${i}`,
        type: "text",
        text: line,
        font: "small",
        color: BLUE,
        x: 0,
        y,
        align: "top_left",
        z_index: 4,
      },
    ];
  });
  return [
    ...text,
    clock(minutesLeft(session.left), BLUE),
    ...bar(s, 1, DIM, DIM),
  ];
}

/** The front display: the bar fills the whole screen, the label and the clock sit on top of it. */
function front(
  s: Settings,
  session: Session,
  minutes: number,
  note: string | null,
  showTitle: boolean,
  idleText: string,
  crawlStep: number,
  throb: number,
): Element[] {
  const { phase, left } = session;
  const full = fraction(session);
  // `dy`: how far down the words and the clock sit (overtime throbs by one pixel).
  const over = (
    words: string,
    wordsTint: string,
    time: string,
    timeTint: string,
    fill: string,
    track = DIM,
    dy = 0,
  ) => {
    const shown = note ?? words;
    const text = [
      label("label", shown, note ? WHITE : wordsTint, W - textWidth(time) - 2),
      { ...clock(time, timeTint), x: W },
    ].map((el) => ({ ...el, y: (el.y as number) + dy }));
    // Dim boxes sized to the ink of each piece (the first letter's left pixel to the last letter's right pixel).
    const room = W - textWidth(time) - 2;
    const labelW = Math.min(inkWidth(shown), room);
    const clockX = W - textWidth(time);
    const boxes = [
      backdropBox("label_box", 0, labelW, TEXT_Y + dy + 2),
      backdropBox("clock_box", clockX, inkWidth(time), TEXT_Y + dy + 2),
    ].filter((el) => (el.width as number) > 0);
    return [...bar(s, full, fill, track), ...boxes, ...text];
  };
  if (phase === "idle" && !session.manual) {
    return [
      label("label", note ?? idleText, note ? WHITE : GRAY, W),
      ...bar(s, 1, DIM, DIM),
    ];
  }
  if (phase === "idle")
    return over(
      s.title.toUpperCase() || "READY",
      GRAY,
      length(minutes),
      WHITE,
      DIM,
    );
  if (phase === "upcoming" && note === null)
    return nextElements(s, session, crawlStep);
  if (phase === "upcoming")
    return over(
      `NEXT: ${title(s, session)}`,
      BLUE,
      minutesLeft(left),
      BLUE,
      DIM,
    );
  if (phase === "paused")
    return over("PAUSED", s.colorWarn, minutesLeft(left), s.colorWarn, GRAY);
  if (phase === "overtime") {
    // Throb: the text drops a pixel on odd beats.
    const down = throb % 2 === 1;
    return [
      ...over(
        s.endText,
        s.colorFinal,
        `+${length(Math.floor(-left / MINUTE))}`,
        s.colorFinal,
        s.colorFinal,
        "#401010FF",
        down ? 1 : 0,
      ),
    ];
  }
  // Running: the words go on a lit bar, so they are white whatever the phase color is.
  const tint =
    phase === "final"
      ? s.colorFinal
      : phase === "warn"
        ? s.colorWarn
        : s.colorOk;
  const words =
    phase === "final"
      ? s.finalText
      : phase === "warn"
        ? s.warnText
        : title(s, session);
  // Running has the super-dark track; wrap-up and last call keep the colored bar behind their words.
  if (phase === "running") {
    return over(
      showTitle ? title(s, session) : words,
      WHITE,
      minutesLeft(left),
      WHITE,
      tint,
      SUPER_DARK,
    );
  }
  return over(
    showTitle ? title(s, session) : words,
    WHITE,
    minutesLeft(left),
    WHITE,
    tint,
  );
}

/**
 * The d20s, one XPM bitmap per die, in front of everything (z 5). Each die is drawn in its own color, showing the side
 * it is on. A die above the top edge draws nothing until it falls into view.
 */
function dieElements(dice: Die[]): Element[] {
  return dice
    .filter(dieInView)
    .map((d) => ({
      id: `die${d.id}`,
      type: "xpmbitmap",
      x: Math.round(d.x),
      y: Math.round(d.y),
      data: dieXpm(d),
      z_index: 5,
    }));
}

/** How many act marks the drained part of the bar has passed. In overtime every act is over. */
function actsPassed(s: Settings, session: Session): number {
  if (session.phase === "overtime") return s.acts;
  const drained = drainedColumns(fraction(session));
  let n = 0;
  for (let i = 1; i < s.acts; i++)
    if (drained >= Math.round((W * i) / s.acts)) n++;
  return n;
}

/**
 * Last call: sparks fly across the bar from right to left. Each spark is a bright pixel with a dim trail one pixel
 * behind it. Sparks start at staggered times and rows, so the bar always has some in the air.
 */
function sparks(s: Settings, step: number): Element[] {
  const rgb = s.colorFinal.slice(0, 7);
  const period = W + 20; // a gap of 20 steps between one spark's last column and the next one's first
  const out: Element[] = [];
  for (let i = 0; i < SPARKS; i++) {
    const row = (i * 7) % H;
    const speed = i % 3 === 0 ? 3 : 1;
    const x = W - 1 - ((speed * step + ((i * 17) % period)) % period);
    if (x < 0 || x >= W) continue;
    out.push(rect(`spark${i}`, x, 1, "#FFC0B0FF", 2, row, 1));
    if (x + 1 < W) out.push(rect(`trail${i}`, x + 1, 1, `${rgb}80`, 2, row, 1));
  }
  return out;
}

/** Element ids of the bars on both displays: the front bar and its ticks, and the back bar. */
const BAR_ID = /^(b_)?(track|fill|fill_edge|tick\d+)$/;

/** The back display, 160x80: the time left, big and centered. Nothing when there is no time to show. */
function back(time: string | null, tint: string): Element[] {
  if (time === null) return [];
  return [
    {
      id: "b_time",
      type: "text",
      text: time,
      font: "normal",
      color: tint,
      x: Math.round(BACK_W / 2),
      y: Math.round(BACK_H / 2) - 6,
      align: "top_mid",
      display: "back",
      z_index: 4,
    },
  ];
}

/** What the back display shows: the front clock's time, nothing while idle. */
function backTime(session: Session): string | null {
  if (session.phase === "idle") return null;
  if (session.phase === "overtime")
    return `+${length(Math.floor(-session.left / MINUTE))}`;
  return minutesLeft(session.left);
}

/** One of the two choices on the front display: a filled box when picked, a dim one when not. */
function option(
  id: string,
  x: number,
  word: string,
  picked: boolean,
  tint: string,
): Element[] {
  return [
    {
      id: `${id}_box`,
      type: "rectangle",
      x,
      y: 0,
      width: 35,
      height: 16,
      radius: 2,
      fill: "solid",
      fill_colors: [picked ? tint : DIM],
      border_width: 0,
      z_index: 0,
    },
    {
      id: `${id}_word`,
      type: "text",
      text: word,
      font: "small",
      color: picked ? "#000000FF" : GRAY,
      x: x + 18,
      y: 8,
      align: "center",
      z_index: 1,
    },
  ];
}

/** The mode chooser, shown when the app opens and after a short Back. The back display is blank. */
function chooser(s: Settings, pick: Mode): Element[] {
  return [
    ...option("o_auto", 0, "AUTO", pick === "auto", BLUE),
    ...option("o_manual", 37, "MANUAL", pick === "manual", s.colorOk),
    ...back(null, GRAY),
  ];
}

/** The front display's one line when AUTO has nothing to count. */
function idleText(
  s: Settings,
  saved: Saved,
  syncing: boolean,
  now: number,
): string {
  if (s.url === "") return "ADD LINK IN SETUP";
  if (syncing && saved.syncedAt === 0) return "READING CALENDAR";
  let next: CalendarEvent | null = null;
  for (const e of saved.events)
    if (e.start > now && (!next || e.start < next.start)) next = e;
  return next ? `NEXT ${when(next.start, now).toUpperCase()}` : "NO SESSIONS";
}

// ------------------------------------------------------------------------------------------------------- the app

/** Starts the app. The bar just runs this file, so main() is called at the bottom. */
function main(): void {
  const screen = new Screen(APP);
  const saved = load();
  // The defaults until the bar's saved settings arrive, so the chooser can be drawn at once.
  let settings: Settings = settingsFrom(null);
  let minutes = 180;
  let note: string | null = null;
  let showTitle = false;
  let lastPhase: Phase | null = null;
  /** null while the chooser is up. */
  let mode: Mode | null = null;
  let pick: Mode = startPick(settings, saved, Date.now());
  let syncing = false;
  let stopped = false;
  let tick: ReturnType<typeof setTimeout> | undefined;
  let sync: ReturnType<typeof setTimeout> | undefined;
  /** The next session's crawl: its step, and the timer that moves it on. */
  let crawlStep = 0;
  let crawlTimer: ReturnType<typeof setTimeout> | undefined;
  /** Overtime's throb: its beat, and the timer that moves it on. */
  let throbStep = 0;
  let throbTimer: ReturnType<typeof setTimeout> | undefined;
  let noteTimer: ReturnType<typeof setTimeout> | undefined;
  /** Last call's sparks: their step, and the timer that moves them on. */
  let sparkStep = 0;
  let sparkTimer: ReturnType<typeof setTimeout> | undefined;
  /** The d20s in the air (none when empty), and the timer that moves them on. */
  let dice: Die[] = [];
  let dieTimer: ReturnType<typeof setTimeout> | undefined;
  /** The act marks passed at the last render, or -1 when no session is running. */
  let lastActs = -1;
  const cancel = (id: ReturnType<typeof setTimeout> | undefined) => {
    if (id !== undefined) clearTimeout(id);
  };
  const report = (err: unknown) =>
    console.error(
      `${APP}: ${err instanceof Error ? err.message : String(err)}`,
    );

  /** The bars as they were last sent. A manual dial turn re-sends them, so only the time changes on screen. */
  let shownBars: Element[] = [];
  /** Set by a manual dial turn: draws keep shownBars until the timer below releases them. */
  let holdBars = false;
  let barTimer: ReturnType<typeof setTimeout> | undefined;

  /** The bar elements to send with `drawn`: the last shown ones while holding, else the new ones. */
  function withBars(drawn: Element[]): Element[] {
    const isBar = (e: Element) => BAR_ID.test(e.id);
    if (!holdBars) shownBars = drawn.filter(isBar);
    return holdBars && shownBars.length > 0
      ? [...shownBars, ...drawn.filter((e) => !isBar(e))]
      : drawn;
  }

  function render(): void {
    if (stopped) return;
    const now = Date.now();
    if (mode === null) {
      screen.draw(chooser(settings, pick));
      return;
    }
    const session = resolve(settings, saved, now, mode);
    let led: string | null = null;
    if (lastPhase !== null && session.phase !== lastPhase) {
      // Light and sound only on the way into a phase, never on every redraw.
      if (session.phase === "warn") led = settings.colorWarn;
      if (session.phase === "final" || session.phase === "overtime") {
        led = settings.colorFinal;
        if (settings.sound)
          void device
            .AudioPlay({ application_name: APP, stock_path: SOUND })
            .catch(report);
      }
      if (session.phase === "running" || session.phase === "upcoming")
        led = session.phase === "running" ? settings.colorOk : BLUE;
    }
    lastPhase = session.phase;
    // The next session's name crawls only when it is too tall for the display; otherwise it stands still.
    const crawling =
      session.phase === "upcoming" &&
      note === null &&
      crawls(nextLines(settings, session).length, TEXT_Y, LINE_H, H);
    if (crawling) {
      if (crawlTimer === undefined)
        crawlTimer = setTimeout(crawlLoop, CRAWL_MS);
    } else {
      cancel(crawlTimer);
      crawlTimer = undefined;
      crawlStep = 0;
    }
    // An act ends when the drained part passes one of its marks, and the session ends after the last one: the d20 rolls.
    if (["running", "warn", "final", "overtime"].includes(session.phase)) {
      const passed = actsPassed(settings, session);
      if (lastActs >= 0 && passed > lastActs) startDie(false);
      lastActs = passed;
    } else {
      lastActs = -1;
    }
    // Overtime throbs on its own timer; every other phase stops it.
    if (session.phase === "overtime") {
      if (throbTimer === undefined)
        throbTimer = setTimeout(throbLoop, THROB_MS);
    } else {
      cancel(throbTimer);
      throbTimer = undefined;
      throbStep = 0;
    }
    // The sparks fly only in last call; they move faster than the bar, so they have their own timer.
    const flying = session.phase === "final";
    // With the sparks up, only one die may stay in the air. The rest leave at once.
    if (flying && dice.length > MAX_DICE_WITH_SPARKS)
      dice = dice.slice(0, MAX_DICE_WITH_SPARKS);
    if (flying) {
      if (sparkTimer === undefined)
        sparkTimer = setTimeout(sparkLoop, SPARK_MS);
    } else {
      cancel(sparkTimer);
      sparkTimer = undefined;
      sparkStep = 0;
    }
    const drawn: Element[] = [
        ...front(
          settings,
          session,
          minutes,
          note,
          showTitle,
          idleText(settings, saved, syncing, now),
          crawlStep,
          throbStep,
        ),
        ...(flying ? sparks(settings, sparkStep) : []),
        // The d20 comes last, so it is drawn in front of the bar, the numbers and the titles.
        ...dieElements(dice),
        ...back(backTime(session), WHITE),
    ];
    screen.draw(withBars(drawn), led);
  }

  function loop(): void {
    // A timer that has run is gone; clearing it again makes the firmware log "Interval with ID N is not found".
    tick = undefined;
    if (stopped) return;
    render();
    tick = setTimeout(loop, TICK_MS);
  }

  /**
   * Starts a roll of 1 to MAX_DICE dice (d20s, now and then a d4 or d6), or starts it over. `redraw` is false when render() is the caller: it draws anyway.
   */
  function startDie(redraw = true): void {
    cancel(dieTimer);
    dice = spawnDice(Math.random);
    dieTimer = setTimeout(dieLoop, DIE_TICK_MS);
    if (redraw) render();
  }

  /** One tick of the d20s: each die moves on, and the ones that have rested long enough are removed. */
  function dieLoop(): void {
    dieTimer = undefined;
    if (stopped) return;
    for (const d of dice) stepDie(d, Math.random);
    dice = dice.filter((d) => !isGone(d));
    if (dice.length > 0) dieTimer = setTimeout(dieLoop, DIE_TICK_MS);
    render();
  }

  /** One step of the last-call sparks. render() starts the next step while the sparks are still flying. */
  function sparkLoop(): void {
    sparkTimer = undefined;
    if (stopped) return;
    sparkStep++;
    render();
  }

  /** One beat of overtime's throb. render() starts the next beat while overtime lasts. */
  function throbLoop(): void {
    throbTimer = undefined;
    if (stopped) return;
    throbStep++;
    render();
  }

  /** One step of the next session's crawl. render() starts the next step while the crawl is still going. */
  function crawlLoop(): void {
    crawlTimer = undefined;
    if (stopped) return;
    crawlStep++;
    render();
  }

  function flash(message: string): void {
    note = message;
    cancel(noteTimer);
    noteTimer = setTimeout(() => {
      noteTimer = undefined;
      note = null;
      showTitle = false;
      render();
    }, NOTE_MS);
    render();
  }

  /** The next calendar read. The timer forgets itself first, so refresh() never clears the timer that runs it. */
  function later(ms: number): ReturnType<typeof setTimeout> {
    return setTimeout(() => {
      sync = undefined;
      void refresh();
    }, ms);
  }

  /**
   * Reads the calendar. Only while AUTO is on screen: the feed is never downloaded for MANUAL or the chooser. Leaving
   * AUTO ends the refresh timer; enter() starts it again.
   */
  async function refresh(): Promise<void> {
    if (stopped || syncing || settings.url === "" || mode !== "auto") return;
    syncing = true;
    cancel(sync);
    render();
    const now = Date.now();
    const answer = await readCalendar(settings.url, now);
    syncing = false;
    if (stopped) return;
    if (typeof answer === "string") {
      report(`calendar: ${answer}`);
    } else {
      // Keep the event that just ended, for its overtime; the feed no longer calls it current.
      const ended = saved.events
        .filter((e) => e.end <= now && now < e.end + OVERTIME_MS)
        .slice(-1);
      const events = [...ended, answer.current, answer.next].filter(
        (e): e is CalendarEvent => e !== null,
      );
      saved.events = events.filter(
        (e, i) =>
          events.findIndex((o) => o.start === e.start && o.end === e.end) === i,
      );
      if (
        saved.extend &&
        !saved.events.some((e) => e.start === saved.extend!.start)
      )
        saved.extend = null;
      saved.syncedAt = now;
      save(saved);
    }
    render();
    if (mode === "auto") sync = later(settings.refreshMinutes * MINUTE);
  }

  // While this input handler is attached the app stays running. Holding Back quits (the firmware does that).
  const unbind = listen("input", (event) => {
    if (stopped) return;
    const now = Date.now();
    if (mode === null) {
      if (event.key === "encoder") {
        pick = pick === "auto" ? "manual" : "auto";
        render();
      } else if (
        (event.key === "start" || event.key === "ok") &&
        event.action === "short"
      ) {
        enter(pick, now);
      } else if (event.key === "back" && event.action === "short") {
        quit();
      }
      return;
    }
    const session = resolve(settings, saved, now, mode);
    if (event.key === "back" && event.action === "short") {
      // Back to the chooser. A manual session keeps running in the background.
      mode = null;
      note = null;
      showTitle = false;
      lastPhase = null;
      screen.reset();
      render();
      return;
    }
    if (event.key === "encoder") {
      if (session.phase === "idle" && session.manual) {
        minutes = Math.max(
          LENGTH_STEP,
          Math.min(720, minutes + event.delta * LENGTH_STEP),
        );
        flash(`SESSION ${length(minutes)}`);
      } else if (session.phase !== "overtime" && session.event) {
        const step = event.delta * EXTEND_STEP * MINUTE;
        // Never closer than a minute to now, so the wheel cannot end a session by accident.
        if (session.left + step < MINUTE) return;
        if (saved.manual) {
          if (saved.manual.left !== undefined) saved.manual.left += step;
          else saved.manual.end += step;
        } else {
          const ms =
            (saved.extend && saved.extend.start === session.event.start
              ? saved.extend.ms
              : 0) + step;
          saved.extend = { start: session.event.start, ms };
        }
        save(saved);
        const total = Math.round(
          (session.end +
            step -
            (saved.manual ? saved.manual.end : session.event.end)) /
            MINUTE,
        );
        if (saved.manual) {
          // A manual session shows no note on the dial. Only the time moves: the bars wait until the dial has been still.
          holdBars = true;
          cancel(barTimer);
          barTimer = setTimeout(() => {
            barTimer = undefined;
            holdBars = false;
            render();
          }, BAR_HOLD_MS);
          render();
        } else {
          // A calendar event shows how far it moved.
          flash(total === 0 ? "ON TIME" : `${total > 0 ? "+" : ""}${total} MIN`);
        }
      }
    } else if (event.key === "start" && event.action === "short") {
      if (session.phase === "idle" || session.phase === "upcoming") {
        if (session.manual) startManual(now);
      } else if (session.phase === "overtime") {
        if (saved.manual && session.manual) saved.manual = null;
        else saved.dismissed = session.end;
      } else if (session.manual && saved.manual) {
        const m = saved.manual;
        if (m.left !== undefined) {
          // Go on: the pause is added to the end, and the start moves too, so the bar picks up where it was.
          const paused = now + m.left - m.end;
          saved.manual = {
            start: m.start + paused,
            end: now + m.left,
            title: m.title,
            planned: m.planned,
          };
        } else {
          saved.manual = { ...m, left: m.end - now };
        }
      } else {
        showTitle = !showTitle;
      }
      save(saved);
      render();
    } else if (event.key === "ok" && event.action === "short") {
      startDie();
      // Only a calendar event shows its title. A manual session has an event too, so it must be left out here.
      if (session.event && !session.manual) {
        showTitle = true;
        flash(title(settings, session));
      }
    } else if (
      event.key === "ok" &&
      event.action === "long" &&
      session.manual
    ) {
      // A long OK starts the manual timer over at its full length.
      startManual(now, "RESET");
    }
  });

  function quit(): void {
    stopped = true;
    cancel(tick);
    cancel(sync);
    cancel(noteTimer);
    cancel(crawlTimer);
    cancel(throbTimer);
    cancel(sparkTimer);
    cancel(dieTimer);
    cancel(barTimer);
    setTimeout(unbind, 0);
  }

  function startManual(now: number, message = "GO!"): void {
    saved.manual = {
      start: now,
      end: now + minutes * MINUTE,
      title: settings.title || "Session",
      planned: minutes * MINUTE,
    };
    save(saved);
    flash(message);
  }

  /** Leaves the chooser. MANUAL starts a new session, or goes back to the one already running. */
  function enter(chosen: Mode, now: number): void {
    mode = chosen;
    saved.mode = chosen;
    lastPhase = null;
    screen.reset();
    if (chosen === "manual" && !manualActive(saved, now)) startManual(now);
    else {
      save(saved);
      render();
    }
    if (chosen === "auto" && settings.url !== "") {
      // The calendar is read now if the last read is old; otherwise the timer picks up where it left off.
      const age = now - saved.syncedAt;
      cancel(sync);
      if (age >= settings.refreshMinutes * MINUTE) void refresh();
      else sync = later(settings.refreshMinutes * MINUTE - age);
    }
  }

  // The chooser is up at once, on the defaults. The bar's saved settings replace them when they arrive. The calendar is
  // not read here: AUTO reads it when it is chosen (see enter()).
  loop();
  void (async () => {
    settings = await loadSettings();
    minutes = settings.defaultMinutes;
    if (saved.url !== settings.url) {
      saved.events = [];
      saved.extend = null;
      saved.syncedAt = 0;
      saved.url = settings.url;
      save(saved);
    }
    // A manual session that ended long ago, or that began under a wrong clock, is not worth keeping.
    if (saved.manual && !manualActive(saved, Date.now())) saved.manual = null;
    pick = startPick(settings, saved, Date.now());
    render();
  })().catch(report);
}

main();
