import { device } from "@shared/device";
import { Screen, type Element } from "./screen";
import { getBool, getColor, getInt, getString, readSettings } from "./settings";
import { bytesToAscii, createPicker, printable, type CalendarEvent } from "./ics";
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

/** The front display is 72 px wide; the bar sits under the text line. */
const W = 72;
const BAR_Y = 10;
const BAR_H = 6;
/** The countdown in the top right corner takes about this much room at most ("1:23:45"). */
const CLOCK_W = 30;
/** And this much without hours ("23:45"). */
const CLOCK_SHORT_W = 23;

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
  const words = (key: string, fallback: string) => printable(getString(v, key, fallback)).toUpperCase() || fallback;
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
  const empty: Saved = { events: [], manual: null, extend: null, dismissed: 0, syncedAt: 0, url: "" };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<Saved> | null;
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
async function readCalendar(url: string, now: number): Promise<{ current: CalendarEvent | null; next: CalendarEvent | null } | string> {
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

type Phase = "idle" | "upcoming" | "running" | "warn" | "final" | "overtime" | "paused";

/** AUTO follows the calendar. MANUAL is a timer started by hand. */
type Mode = "auto" | "manual";

type Session = { phase: Phase; event: CalendarEvent | null; manual: boolean; end: number; left: number };

/** Works out what to show at `now` from what is saved. Pure, so the display never waits on the network. */
function resolve(s: Settings, saved: Saved, now: number, mode: Mode): Session {
  if (mode === "manual") {
    const m = manualActive(saved, now);
    if (!m) return { phase: "idle", event: null, manual: true, end: 0, left: 0 };
    if (m.left !== undefined) return { phase: "paused", event: m, manual: true, end: now + m.left, left: m.left };
    return phaseOf(s, m, m.end, now, true);
  }
  const extend = (e: CalendarEvent) => (saved.extend && saved.extend.start === e.start ? saved.extend.ms : 0);
  // The one going on now, if any; when two overlap, the later start wins.
  let best: CalendarEvent | null = null;
  for (const e of saved.events) {
    if (e.start <= now && now < e.end + extend(e) && (!best || e.start > best.start)) best = e;
  }
  if (best) return phaseOf(s, best, best.end + extend(best), now, false);
  // Next one soon?
  let soon: CalendarEvent | null = null;
  for (const e of saved.events) {
    if (e.start > now && e.start - now <= s.leadMinutes * MINUTE && (!soon || e.start < soon.start)) soon = e;
  }
  if (soon) return { phase: "upcoming", event: soon, manual: false, end: soon.start, left: soon.start - now };
  // One that just ended: overtime.
  for (const e of saved.events) {
    const end = e.end + extend(e);
    if (end <= now && now < end + OVERTIME_MS && saved.dismissed !== end) return { phase: "overtime", event: e, manual: false, end, left: end - now };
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

function phaseOf(s: Settings, e: CalendarEvent, end: number, now: number, manual: boolean): Session {
  const left = end - now;
  const phase: Phase =
    left <= 0 ? "overtime" : s.finalMinutes > 0 && left <= s.finalMinutes * MINUTE ? "final" : s.warnMinutes > 0 && left <= s.warnMinutes * MINUTE ? "warn" : "running";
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
  return sameDay ? hhmm(ms) : `${DAYS[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1} ${hhmm(ms)}`;
}
/** "3:00" for 180 minutes, "45m" for 45. */
const length = (minutes: number) => (minutes >= 60 ? `${Math.floor(minutes / 60)}:${pad(minutes % 60)}` : `${minutes}m`);

function countdown(id: string, at: number, direction: "time_left" | "time_since", tint: string, extra: Record<string, unknown>): Element {
  return { id, type: "countdown", timestamp: String(Math.round(at / 1000)), direction, show_hours: "when_non_zero", color: tint, ...extra };
}

function label(id: string, value: string, tint: string, width: number): Element {
  // A label too long for its room scrolls, slowly; a short one stands still.
  const scroll = value.length * 4.5 > width ? { scroll_rate: 900, scroll_start_delay: 2000, scroll_repeat_delay: 3000 } : {};
  return { id, type: "text", text: value || " ", font: "small", color: tint, x: 0, y: -2, width, align: "top_left", z_index: 2, ...scroll };
}

function rect(id: string, x: number, width: number, fill: string, z: number): Element {
  return { id, type: "rectangle", x, y: BAR_Y, width, height: BAR_H, fill: "solid", fill_colors: [fill], border_width: 0, z_index: z };
}

/** The colored part of the bar is the time left: it drains from the right as the session goes on. */
function bar(s: Settings, fraction: number, tint: string, track: string): Element[] {
  const elements: Element[] = [rect("track", 0, W, track, 0)];
  const width = Math.max(0, Math.min(W, Math.ceil(W * fraction)));
  if (width > 0) elements.push(rect("fill", 0, width, tint, 1));
  for (let i = 1; i < s.acts; i++) elements.push(rect(`tick${i}`, Math.round((W * i) / s.acts), 1, TICK, 3));
  return elements;
}

function title(s: Settings, session: Session): string {
  return (s.title || session.event?.title || "SESSION").toUpperCase();
}

function front(s: Settings, session: Session, minutes: number, note: string | null, showTitle: boolean, idleText: string): Element[] {
  const { phase, event, end } = session;
  // The countdown is wider once it shows hours ("1:23:45" against "23:45").
  const room = W - (phase === "idle" || phase === "paused" ? CLOCK_SHORT_W : Math.abs(session.left) >= 3600_000 ? CLOCK_W : CLOCK_SHORT_W) - 2;
  if (phase === "idle" && !session.manual) {
    return [label("label", note ?? idleText, note ? WHITE : GRAY, W), ...bar(s, 1, DIM, DIM)];
  }
  if (phase === "idle") {
    return [label("label", note ?? (s.title.toUpperCase() || "READY"), note ? WHITE : GRAY, room), { id: "clock_text", type: "text", text: length(minutes), font: "small", color: WHITE, x: W, y: -2, align: "top_right", z_index: 2 }, ...bar(s, 1, DIM, DIM)];
  }
  if (phase === "upcoming") {
    return [label("label", note ?? `NEXT: ${title(s, session)}`, note ? WHITE : BLUE, room), countdown("clock", end, "time_left", BLUE, { x: W, y: 0, align: "top_right", z_index: 2 }), ...bar(s, 1, DIM, DIM)];
  }
  if (phase === "paused") {
    const left = session.left;
    const total = event ? event.end - event.start : 1;
    return [
      label("label", note ?? "PAUSED", note ? WHITE : s.colorWarn, room),
      { id: "clock_text", type: "text", text: length(Math.ceil(left / MINUTE)), font: "small", color: s.colorWarn, x: W, y: -2, align: "top_right", z_index: 2 },
      ...bar(s, left / total, GRAY, DIM),
    ];
  }
  if (phase === "overtime") {
    return [label("label", note ?? s.endText, note ? WHITE : s.colorFinal, room), countdown("clock", end, "time_since", s.colorFinal, { x: W, y: 0, align: "top_right", z_index: 2 }), ...bar(s, 0, s.colorFinal, "#401010FF")];
  }
  const tint = phase === "final" ? s.colorFinal : phase === "warn" ? s.colorWarn : s.colorOk;
  const words = phase === "final" ? s.finalText : phase === "warn" ? s.warnText : title(s, session);
  const text = note ?? (showTitle ? title(s, session) : words);
  const total = event ? end - event.start : 1;
  return [label("label", text, note ? WHITE : phase === "running" || showTitle ? WHITE : tint, room), countdown("clock", end, "time_left", tint, { x: W, y: 0, align: "top_right", z_index: 2 }), ...bar(s, session.left / total, tint, DIM)];
}

const HEADING: Record<Phase, string> = { idle: "READY", upcoming: "NEXT SESSION", running: "IN SESSION", warn: "WRAP UP", final: "LAST CALL", overtime: "OVERTIME", paused: "PAUSED" };

/** The back display, 160x80 in gray, faces the GM: the details, the next event, the calendar's state and the keys. */
function back(s: Settings, saved: Saved, session: Session, minutes: number, status: string, now: number): Element[] {
  const line = (id: string, value: string, font: string, y: number): Element => ({ id, type: "text", text: printable(value).slice(0, 36) || " ", font, x: 74, y, align: "top_mid", display: "back" });
  const { phase, event } = session;
  const elements: Element[] = [line("b_head", HEADING[phase], "normal", 0)];
  if (event) {
    elements.push(line("b_title", s.title || event.title || "Session", "small", 15));
    const extended = session.end - event.end;
    const ext = phase === "upcoming" || extended === 0 ? "" : `  (${extended > 0 ? "+" : "-"}${Math.round(Math.abs(extended) / MINUTE)}m)`;
    elements.push(line("b_times", `${when(event.start, now)} - ${hhmm(event.end)}${ext}`, "small", 25));
    if (phase !== "upcoming" && phase !== "overtime") {
      const total = session.end - event.start;
      const done = Math.max(0, Math.min(1, 1 - session.left / total));
      const act = Math.min(s.acts, Math.floor(done * s.acts) + 1);
      elements.push(line("b_pace", s.acts > 1 ? `${Math.round(done * 100)}% done, act ${act} of ${s.acts}` : `${Math.round(done * 100)}% done`, "small", 35));
    }
  } else if (session.manual) {
    elements.push(line("b_title", `manual session: ${length(minutes)}`, "small", 15));
  } else {
    elements.push(line("b_title", s.url === "" ? "no calendar link: add it in Setup" : "no session right now", "small", 15));
  }
  let next: CalendarEvent | null = null;
  for (const e of saved.events) if (e.start > now && e !== event && (!next || e.start < next.start)) next = e;
  elements.push(line("b_next", next && !session.manual ? `next: ${when(next.start, now)}` : " ", "small", 44));
  elements.push(line("b_sync", session.manual ? " " : status, "small", 53));
  let keys: string;
  if (session.manual) {
    keys = phase === "idle" ? "START begin  WHEEL length" : phase === "paused" ? "START go on  WHEEL +/-5m" : phase === "overtime" ? "START done" : "START pause  WHEEL +/-5m";
  } else {
    keys = phase === "idle" || phase === "upcoming" ? "waiting for the calendar" : phase === "overtime" ? "START done" : "START title  WHEEL +/-5m";
  }
  elements.push(line("b_keys", keys, "small", 63));
  elements.push(line("b_back", "BACK  change mode", "small", 71));
  return elements;
}

/** One of the two choices on the front display: a filled box when picked, a dim one when not. */
function option(id: string, x: number, word: string, picked: boolean, tint: string): Element[] {
  return [
    { id: `${id}_box`, type: "rectangle", x, y: 0, width: 35, height: 16, radius: 2, fill: "solid", fill_colors: [picked ? tint : DIM], border_width: 0, z_index: 0 },
    { id: `${id}_word`, type: "text", text: word, font: "small", color: picked ? "#000000FF" : GRAY, x: x + 18, y: 8, align: "center", z_index: 1 },
  ];
}

/** The mode chooser, shown when the app opens and after a short Back. */
function chooser(s: Settings, saved: Saved, pick: Mode, minutes: number, status: string, now: number): Element[] {
  const line = (id: string, value: string, font: string, y: number): Element => ({ id, type: "text", text: printable(value).slice(0, 36) || " ", font, x: 74, y, align: "top_mid", display: "back" });
  const auto = resolve(s, saved, now, "auto");
  const manual = manualActive(saved, now);
  const calendar =
    s.url === ""
      ? "no calendar link: add it in Setup"
      : auto.event && auto.phase !== "upcoming" && auto.phase !== "overtime"
        ? `now: ${auto.event.title || "a session"}`
        : auto.event && auto.phase === "upcoming"
          ? `next: ${when(auto.event.start, now)}`
          : status;
  return [
    ...option("o_auto", 0, "AUTO", pick === "auto", BLUE),
    ...option("o_manual", 37, "MANUAL", pick === "manual", s.colorOk),
    line("b_head", "CHOOSE A MODE", "normal", 0),
    line("b_auto", `${pick === "auto" ? "> " : ""}AUTO: follow the calendar`, "small", 16),
    line("b_cal", calendar, "small", 26),
    line("b_manual", `${pick === "manual" ? "> " : ""}MANUAL: ${manual ? "back to your timer" : `start ${length(minutes)} now`}`, "small", 40),
    line("b_keys", "WHEEL choose   START go", "small", 63),
    line("b_back", "hold BACK to quit", "small", 71),
  ];
}

/** The front display's one line when AUTO has nothing to count. */
function idleText(s: Settings, saved: Saved, syncing: boolean, now: number): string {
  if (s.url === "") return "ADD LINK IN SETUP";
  if (syncing && saved.syncedAt === 0) return "READING CALENDAR";
  let next: CalendarEvent | null = null;
  for (const e of saved.events) if (e.start > now && (!next || e.start < next.start)) next = e;
  return next ? `NEXT ${when(next.start, now).toUpperCase()}` : "NO SESSIONS";
}

// ------------------------------------------------------------------------------------------------------- the app

/** Starts the app. The bar just runs this file, so main() is called at the bottom. */
function main(): void {
  const screen = new Screen(APP);
  const saved = load();
  let settings: Settings | null = null;
  let minutes = 180;
  let status = "";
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
  const report = (err: unknown) => console.error(`${APP}: ${err instanceof Error ? err.message : String(err)}`);

  function syncStatus(now: number): string {
    if (!settings || settings.url === "") return "no calendar: manual timer";
    if (syncing && saved.syncedAt === 0) return "reading calendar...";
    const ago = saved.syncedAt ? Math.round((now - saved.syncedAt) / MINUTE) : -1;
    const when = ago < 0 ? "never synced" : ago < 1 ? "synced just now" : `synced ${ago}m ago`;
    return status ? `${status}, ${when}` : when;
  }

  function render(): void {
    if (stopped || !settings) return;
    const now = Date.now();
    if (mode === null) {
      screen.draw(chooser(settings, saved, pick, minutes, syncStatus(now), now));
      return;
    }
    const session = resolve(settings, saved, now, mode);
    let led: string | null = null;
    if (lastPhase !== null && session.phase !== lastPhase) {
      // Light and sound only on the way into a phase, never on every redraw.
      if (session.phase === "warn") led = settings.colorWarn;
      if (session.phase === "final" || session.phase === "overtime") {
        led = settings.colorFinal;
        if (settings.sound) void device.AudioPlay({ application_name: APP, stock_path: SOUND } as never).catch(report);
      }
      if (session.phase === "running" || session.phase === "upcoming") led = session.phase === "running" ? settings.colorOk : BLUE;
    }
    lastPhase = session.phase;
    screen.draw([...front(settings, session, minutes, note, showTitle, idleText(settings, saved, syncing, now)), ...back(settings, saved, session, minutes, syncStatus(now), now)], led);
  }

  function loop(): void {
    if (stopped) return;
    render();
    tick = setTimeout(loop, TICK_MS);
  }

  function flash(message: string): void {
    note = message;
    cancel(noteTimer);
    noteTimer = setTimeout(() => {
      note = null;
      showTitle = false;
      render();
    }, NOTE_MS);
    render();
  }

  async function refresh(): Promise<void> {
    if (stopped || syncing || !settings || settings.url === "") return;
    if (mode === "manual") {
      // A manual session needs no calendar; check again later, in case of a switch to AUTO.
      cancel(sync);
      sync = setTimeout(() => void refresh(), settings.refreshMinutes * MINUTE);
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
      status = answer;
      report(`calendar: ${answer}`);
    } else {
      status = "";
      // Keep the event that just ended, for its overtime; the feed no longer calls it current.
      const ended = saved.events.filter((e) => e.end <= now && now < e.end + OVERTIME_MS).slice(-1);
      const events = [...ended, answer.current, answer.next].filter((e): e is CalendarEvent => e !== null);
      saved.events = events.filter((e, i) => events.findIndex((o) => o.start === e.start && o.end === e.end) === i);
      if (saved.extend && !saved.events.some((e) => e.start === saved.extend!.start)) saved.extend = null;
      saved.syncedAt = now;
      save(saved);
    }
    render();
    sync = setTimeout(() => void refresh(), settings.refreshMinutes * MINUTE);
  }

  // While this input handler is attached the app stays running. Holding Back quits (the firmware does that).
  const unbind = listen("input", (event) => {
    if (stopped || !settings) return;
    const now = Date.now();
    if (mode === null) {
      if (event.key === "encoder") {
        pick = pick === "auto" ? "manual" : "auto";
        render();
      } else if ((event.key === "start" || event.key === "ok") && event.action === "short") {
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
        minutes = Math.max(LENGTH_STEP, Math.min(720, minutes + event.delta * LENGTH_STEP));
        flash(`SESSION ${length(minutes)}`);
      } else if (session.phase !== "overtime" && session.event) {
        const step = event.delta * EXTEND_STEP * MINUTE;
        // Never closer than a minute to now, so the wheel cannot end a session by accident.
        if (session.left + step < MINUTE) return;
        if (saved.manual) {
          if (saved.manual.left !== undefined) saved.manual.left += step;
          else saved.manual.end += step;
        } else {
          const ms = (saved.extend && saved.extend.start === session.event.start ? saved.extend.ms : 0) + step;
          saved.extend = { start: session.event.start, ms };
        }
        save(saved);
        const total = Math.round((session.end + step - (saved.manual ? saved.manual.end : session.event.end)) / MINUTE);
        flash(saved.manual ? `${length(Math.ceil((session.left + step) / MINUTE))} LEFT` : total === 0 ? "ON TIME" : `${total > 0 ? "+" : ""}${total} MIN`);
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
          saved.manual = { start: m.start + paused, end: now + m.left, title: m.title };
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
    } else if (event.key === "ok" && event.action === "long" && session.manual) {
      // A long OK ends a manual session early.
      saved.manual = null;
      save(saved);
      flash("ENDED");
    }
  });

  function quit(): void {
    stopped = true;
    cancel(tick);
    cancel(sync);
    cancel(noteTimer);
    setTimeout(unbind, 0);
  }

  function startManual(now: number): void {
    saved.manual = { start: now, end: now + minutes * MINUTE, title: settings?.title || "Session" };
    save(saved);
    flash("GO!");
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
    if (chosen === "auto" && settings && now - saved.syncedAt > settings.refreshMinutes * MINUTE) void refresh();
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
    pick = manualActive(saved, now) ? "manual" : settings.url !== "" && auto.phase !== "idle" ? "auto" : (saved.mode ?? (settings.url !== "" ? "auto" : "manual"));
    loop();
    await refresh();
  })().catch(report);
}

main();
