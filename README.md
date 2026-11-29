# TTRPG Session Pacer

A [BUSY Bar](https://busy.app) app for game masters. It shows a bar that drains as your session goes on, so you can pace the table at a glance.

![Mode menu](screenshots/front-6.png) ![Running](screenshots/front-1.png) ![Wrap up](screenshots/front-2.png) ![Last scene](screenshots/front-3.png) ![Time's up](screenshots/front-4.png)

![Back screen](screenshots/back-1.png)

## Features

- **Mode menu.** When the app opens, pick AUTO or MANUAL with the wheel, then press START. (The BUSY Bar's own app card still says Start / Setup; that menu is part of the firmware.)
- **AUTO.** Watches your iCal (.ics) link (StartPlaying, Google Calendar, Outlook, ...). It finds the event going on now and counts it down. Before a session, it shows the next one.
- **MANUAL.** Starts a timer right away, no calendar or Wi-Fi needed.
- **Phases.** Green while you play, amber at wrap-up time, red for the last scene, then an overtime counter.
- **Act marks.** Ticks split the bar into acts, so you can see if you are on pace.
- **Custom text.** Title, wrap-up, last call and time's up texts are all settings. So are the times, colors, act count and sound.
- **Running long?** Turn the wheel during a session to add or remove 5 minutes.
- **Offline safe.** The last calendar answer is saved on the bar.

## Controls

| Control | Mode menu | AUTO | MANUAL |
|---|---|---|---|
| Wheel | pick AUTO / MANUAL | end time +/- 5 min | end time +/- 5 min (length when idle) |
| START | go | show title; clear after time's up | pause / resume; clear after time's up |
| OK | go | show the title | show the title |
| Long OK | | | end the session |
| Back | quit | back to the menu | back to the menu (timer keeps running) |
| Long Back | quit | quit | quit |

## Settings

Open the BUSY Bar's web page, go to Apps, then this app's settings.

| Setting | Default | Notes |
|---|---|---|
| Title | empty | Empty means the event's name. |
| Wrap-up warning / text | 30 min / `WRAP UP` | 0 turns it off. |
| Last call / text | 10 min / `LAST SCENE` | 0 turns it off. |
| Time's up text | `TIME!` | |
| Acts | 3 | 1 means no marks. |
| Manual session | 180 min | |
| Show next session | 60 min before | |
| Check calendar every | 10 min | |
| Sound | on | At last call and at time's up. |
| Colors | green / amber / red | |
| Calendar link (.ics) | empty | For AUTO. Set it once; `webcal://` links work too. |

The BUSY Bar fonts are plain ASCII, so emoji and accents in event names are dropped.

## How the calendar is read

Calendar feeds are often bigger than the app's whole memory (128 KiB). So the app reads the feed in pieces with `res.body.getReader()`, one line at a time, and keeps only two events: the one going on now and the next one. A 240 KB feed with 460 events takes about 20 seconds on the bar and stays under 100 KiB of heap. See [`src/ics.ts`](src/ics.ts).

Supported: UTC times (`...Z`), local times (taken as the bar's own time zone), `DTEND` or `DURATION`, folded lines, cancelled events. All-day events and repeating rules (`RRULE`) are skipped.

## Development

Needs Node 24 (`.nvmrc`).

```sh
npm install
npm test          # unit tests for the calendar reader
npm run typecheck
npm run build     # dist/io.github.achoobert.gm_pacer.tgz
```

Run it on the [BUSY Bar Emulator](https://github.com/busy-app/busybar-emulator) or a real BUSY Bar:

```sh
npm run app:install -- --addr 127.0.0.1:8640
npm run app:run -- --addr 127.0.0.1:8640
```

## Install a built package by hand

1. Connect the BUSY Bar by USB and open http://10.0.4.20.
2. Apps, then **+ Add app**, select the `.tgz`, then **Install app**.

## License

[MIT](LICENSE)
