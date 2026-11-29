import { device } from "@shared/device";
import { Screen, type Element } from "./screen";
import { getBool, getColor, getInt, getString, readSettings } from "./settings";
import {
  bytesToAscii,
  createPicker,
  printable,
  type CalendarEvent,
} from "./ics";
import manifest from "./appmeta/manifest.json";

/** Our app id, also used as the drawing owner on the display. */
const APP = manifest.id;

const WHITE = "#FFFFFFFF";
const GRAY = "#8A8F9CFF";
const DIM = "#2A2D35FF";
const BLUE = "#4FA8FFFF";
const TICK = "#000000FF";

const MINUTE = 60_000;
/** How long the bar counts overtime after a session ends, before it goes back to waiting. */
const OVERTIME_MS = 60 * MINUTE;
/** The bar redraws this often. A 3 hour session moves the bar one pixel every 2.5 minutes, so this is plenty. */
const TICK_MS = 5000;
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

async function loadSettings(): Promise<Settings> {
  const v = await readSettings();
  const words = (key: string, fallback: string) =>
    printable(getString(v, key, fallback)).toUpperCase() || fallback;
  return {
    url: getString(v, "ics_url", "").replace(/^webcal:\/\//i, "https://"),
    title: printable(getString(v, "title", "")),
    warnMinutes: getInt(v, "warn_minutes", 30, 0, 240),
    warnText: words("warn_text", "WRAP UP"),
    finalMinutes: getInt(v, "final_minutes", 10, 0, 120),
    finalText: words("final_text", "LAST SCENE"),
    endText: words("end_text", "TIME!"),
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

// --------------------------------------------------------------------------------------------- saved between runs

/**
 * What the app keeps on the bar, so a restart (or a lost Wi-Fi) does not lose the session. Writes go to flash, so
 * they happen only when something changes: a new calendar answer, START, the wheel.
 */
type Saved = {
  /** The events the calendar last named: the one going on, the next one, and the one that just ended. */
  events: CalendarEvent[];
  /** A session started by hand. `left` is set while it is paused. */
  manual: (CalendarEvent & { left?: number }) | null;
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

type Session = {
  phase: Phase;
  event: CalendarEvent | null;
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
const textWidth = (value: string) => Math.ceil(value.length * 4.5);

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
  const { phase, event, end, left } = session;
  if (phase === "idle" || phase === "upcoming") return 1;
  if (phase === "overtime") return 0;
  const total = !event ? 1 : phase === "paused" ? event.end - event.start : end - event.start;
  return Math.max(0, Math.min(1, left / total));
}

/** The front display: the bar fills the whole screen, the label and the clock sit on top of it. */
function front(
  s: Settings,
  session: Session,
  minutes: number,
  note: string | null,
  showTitle: boolean,
  idleText: string,
): Element[] {
  const { phase, left } = session;
  const full = fraction(session);
  const over = (words: string, wordsTint: string, time: string, timeTint: string, fill: string, track = DIM) => [
    label("label", note ?? words, note ? WHITE : wordsTint, W - textWidth(time) - 2),
    clock(time, timeTint),
    ...bar(s, full, fill, track),
  ];
  if (phase === "idle" && !session.manual) {
    return [label("label", note ?? idleText, note ? WHITE : GRAY, W), ...bar(s, 1, DIM, DIM)];
  }
  if (phase === "idle") return over(s.title.toUpperCase() || "READY", GRAY, length(minutes), WHITE, DIM);
  if (phase === "upcoming") return over(`NEXT: ${title(s, session)}`, BLUE, minutesLeft(left), BLUE, DIM);
  if (phase === "paused") return over("PAUSED", s.colorWarn, minutesLeft(left), s.colorWarn, GRAY);
  if (phase === "overtime") {
    return over(s.endText, s.colorFinal, `+${length(Math.floor(-left / MINUTE))}`, s.colorFinal, s.colorFinal, "#401010FF");
  }
  // Running: the words go on a lit bar, so they are white whatever the phase color is.
  const tint = phase === "final" ? s.colorFinal : phase === "warn" ? s.colorWarn : s.colorOk;
  const words = phase === "final" ? s.finalText : phase === "warn" ? s.warnText : title(s, session);
  return over(showTitle ? title(s, session) : words, WHITE, minutesLeft(left), WHITE, tint);
}

/** The back display, 160x80 in gray: only a loading bar, no text. */
function back(s: Settings, full: number, lit: boolean): Element[] {
  const opts = { display: "back" };
  const elements: Element[] = [rect("b_track", 0, BACK_W, DIM, 0, 0, BACK_H, opts)];
  const width = Math.round(BACK_W * Math.max(0, Math.min(1, full)));
  // Drains from the left, like the front bar.
  if (width > 0) elements.push(rect("b_fill", BACK_W - width, width, lit ? WHITE : GRAY, 1, 0, BACK_H, opts));
  for (let i = 1; i < s.acts; i++)
    elements.push(rect(`b_tick${i}`, Math.round((BACK_W * i) / s.acts), 2, TICK, 3, 0, BACK_H, opts));
  return elements;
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

/** The mode chooser, shown when the app opens and after a short Back. The back display shows an empty bar. */
function chooser(s: Settings, pick: Mode): Element[] {
  return [
    ...option("o_auto", 0, "AUTO", pick === "auto", BLUE),
    ...option("o_manual", 37, "MANUAL", pick === "manual", s.colorOk),
    ...back(s, 0, false),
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
  let settings: Settings | null = null;
  let minutes = 180;
  let note: string | null = null;
  let showTitle = false;
  let lastPhase: Phase | null = null;
  /** null while the chooser is up. */
  let mode: Mode | null = null;
  let pick: Mode = "auto";
  let syncing = false;
  let stopped = false;
  let tick: ReturnType<typeof setTimeout> | undefined;
  let sync: ReturnType<typeof setTimeout> | undefined;
  let noteTimer: ReturnType<typeof setTimeout> | undefined;
  const cancel = (id: ReturnType<typeof setTimeout> | undefined) => {
    if (id !== undefined) clearTimeout(id);
  };
  const report = (err: unknown) =>
    console.error(
      `${APP}: ${err instanceof Error ? err.message : String(err)}`,
    );

  function render(): void {
    if (stopped || !settings) return;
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
    screen.draw(
      [
        ...front(
          settings,
          session,
          minutes,
          note,
          showTitle,
          idleText(settings, saved, syncing, now),
        ),
        ...back(
          settings,
          fraction(session),
          session.phase !== "idle" &&
            session.phase !== "upcoming" &&
            session.phase !== "paused",
        ),
      ],
      led,
    );
  }

  function loop(): void {
    // A timer that has run is gone; clearing it again makes the firmware log "Interval with ID N is not found".
    tick = undefined;
    if (stopped) return;
    render();
    tick = setTimeout(loop, TICK_MS);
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

  async function refresh(): Promise<void> {
    if (stopped || syncing || !settings || settings.url === "") return;
    if (mode === "manual") {
      // A manual session needs no calendar; check again later, in case of a switch to AUTO.
      cancel(sync);
      sync = later(settings.refreshMinutes * MINUTE);
      return;
    }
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
    sync = later(settings.refreshMinutes * MINUTE);
  }

  // While this input handler is attached the app stays running. Holding Back quits (the firmware does that).
  const unbind = listen("input", (event) => {
    if (stopped || !settings) return;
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
        flash(
          saved.manual
            ? `${length(Math.ceil((session.left + step) / MINUTE))} LEFT`
            : total === 0
              ? "ON TIME"
              : `${total > 0 ? "+" : ""}${total} MIN`,
        );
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
      if (session.event) {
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
    setTimeout(unbind, 0);
  }

  function startManual(now: number, message = "GO!"): void {
    saved.manual = {
      start: now,
      end: now + minutes * MINUTE,
      title: settings?.title || "Session",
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
    if (
      chosen === "auto" &&
      settings &&
      now - saved.syncedAt > settings.refreshMinutes * MINUTE
    )
      void refresh();
  }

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
    // Pick what is most likely wanted: a running timer, a session on the calendar, or the last choice.
    const now = Date.now();
    const auto = resolve(settings, saved, now, "auto");
    pick = manualActive(saved, now)
      ? "manual"
      : settings.url !== "" && auto.phase !== "idle"
        ? "auto"
        : (saved.mode ?? (settings.url !== "" ? "auto" : "manual"));
    loop();
    await refresh();
  })().catch(report);
}

main();
