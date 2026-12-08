# TTRPG Session Pacer

A [BUSY Bar](https://busy.app) app for StartPlaying.Games game masters. It shows a bar that drains as your session goes on, so you can pace the table at a glance. There is no movement until you are low on time, or the 'act' ends: I don't want to be distracted from my game.
Automatically starts and tracks sessions based on the calendar link from your Game master dashboard
This is still a work in progress, I'll be updating it once I have my physical busybar!
<img src="screenshots/front-1.jpg" width="320" alt="front screen, initial timer view">

| Mode menu                                                       | Running                                                         | Wrap up                                                       |
| --------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------- |
| <img src="screenshots/front-6.png" width="288" alt="Mode menu"> | <img src="screenshots/front-7.png" width="288" alt="Running">   | <img src="screenshots/front-2.png" width="288" alt="Wrap up"> |
| **Last call**                                                   | **Time's up**                                                   | **Paused**                                                    |
| <img src="screenshots/front-3.png" width="288" alt="Last call"> | <img src="screenshots/front-4.png" width="288" alt="Time's up"> | <img src="screenshots/front-5.png" width="288" alt="Paused">  |
| **Next session**                                                 | **Dice at act end**                                              |                                                               |
| <img src="screenshots/front-10.png" width="288" alt="Next session"> | <img src="screenshots/front-11.png" width="288" alt="Dice at act end"> |                                                     |

Back screen (faces the GM), running and in the mode menu:

<img src="screenshots/back-1.png" width="320" alt="Back screen, running"> <img src="screenshots/back-2.png" width="320" alt="Back screen, mode menu">

## Features

- **Mode menu.** When the app opens, pick AUTO or MANUAL with the wheel, then press START. (The BUSY Bar's own app card still says Start / Setup; that menu is part of the firmware.)
- **AUTO.** Watches your iCal (.ics) link (StartPlaying, Google Calendar, Outlook, ...). It finds the event going on now and counts it down. Before a session, it shows the next one.
- **MANUAL.** Starts a timer right away, no calendar or Wi-Fi needed.
- **Full-screen bar.** The bar fills the whole 72x16 front screen. The title and the minutes left (no seconds) sit on top of it, on one line.
- **Back screen.** Shows only the time left, big.
- **Phases.** Green while you play, amber at wrap-up time, red for the last scene, then an overtime counter.
- **Act marks.** Ticks split the bar into acts, so you can see if you are on pace.
- **Custom text.** Title, wrap-up, last call and time's up texts are all settings. So are the times, colors, act count and sound.
- **Running long?** Turn the wheel during a session to add or remove 5 minutes.
- **Next session.** Before a session, the name of the next one sits on the left and its clock on the right. A long name wraps to fit. If it is too tall for the screen, it crawls up from the bottom, like the title crawl at the start of a film.
- **Dice.** When an act ends, 1 to 3 dice fall in from the top in random colors, bounce, roll over and land on a random side. Mostly d20s. One time in ten each, a d4 or d6. In last call, only one die at a time, while the sparks fly.
- **Status light.** While the app is open, the BUSY Bar's light blinks once each time the session moves to a new phase. The colors follow your color settings.
- **Offline safe.** The last calendar answer is saved on the bar.

## Controls

| Control   | Mode menu          | AUTO                              | MANUAL                                 |
| --------- | ------------------ | --------------------------------- | -------------------------------------- |
| Wheel     | pick AUTO / MANUAL | end time +/- 5 min                | end time +/- 5 min (length when idle)  |
| START     | go                 | show title; clear after time's up | pause / resume; clear after time's up  |
| OK        | go                 | show the title                    | show the title                         |
| Long OK   |                    |                                   | restart the timer at full length       |
| Back      | quit               | back to the menu                  | back to the menu (timer keeps running) |
| Long Back | quit               | quit                              | quit                                   |

## Settings

Open the BUSY Bar's web page, go to Apps, then this app's settings.

| Setting                | Default               | Notes                                              |
| ---------------------- | --------------------- | -------------------------------------------------- |
| Manual session         | 180 min               |                                                    |
| Wrap-up warning / text | 30 min / `WRAP UP`    | 0 turns it off.                                    |
| Last call / text       | 10 min / `LAST SCENE` | 0 turns it off.                                    |
| Overtime text          | `OVERTIME!`           |                                                    |
| Acts                   | 3                     | 1 means no marks.                                  |
| Show next session      | 60 min before         |                                                    |
| Check calendar every   | 10 min                |                                                    |
| Sound                  | on                    | At last call and at time's up.                     |
| Calendar link (.ics)   | empty                 | For AUTO. Set it once; `webcal://` links work too. |
| Title                  | empty                 | Empty means the event's name.                      |
| Bar / wrap-up / last call colors | `#30E060` / `#FFB020` / `#FF4030` | Also set the status light's blink colors. |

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

1. Connect the BUSY Bar by USB and open <http://10.0.4.20>.
2. Apps, then **+ Add app**, select the `.tgz`, then **Install app**.

## License

[MIT](LICENSE)
