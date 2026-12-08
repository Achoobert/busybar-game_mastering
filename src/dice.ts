/**
 * The dice fall in from the top of the front display, bounce, roll over and land on a random
 * side. Pure: no device calls and no timers, so the path can be tested. main.ts draws the dice and sets the pace.
 */

/** The front display is 72x16 and each die is 8x7 pixels. */
export const DIE_W = 8;
export const DIE_H = 7;
const SCREEN_W = 72;
const SCREEN_H = 16;
/** Left edge of a die that is as far right as it can go. */
const MAX_X = SCREEN_W - DIE_W;
/** Top of a die that sits on the bottom of the display. */
const FLOOR = SCREEN_H - DIE_H;

/** The outlines a die can show. Each one is a side; a landing picks one at random. */
export const D20_FRAMES: string[][] = [
  // Triangle pointing up
  [
    "..####..",
    ".#....#.",
    "#..##..#",
    "#.#..#.#",
    "#.####.#",
    ".#....#.",
    "..####..",
  ],
  // Triangle skewed right
  [
    "..####..",
    ".#....#.",
    "#...##.#",
    "#..#..##",
    "#...###.",
    ".#....#.",
    "..####..",
  ],
  // Triangle pointing down
  [
    "..####..",
    ".#....#.",
    "#.####.#",
    "#.#..#.#",
    "#..##..#",
    ".#....#.",
    "..####..",
  ],
  // Triangle skewed left
  [
    "..####..",
    ".#....#.",
    "#.##...#",
    "##..#..#",
    ".###...#",
    ".#....#.",
    "..####..",
  ],
];

/** The d4 sides: an upright pyramid and three tilts. */
export const D4_FRAMES: string[][] = [
  // Upright pyramid (front and right face visible)
  [
    "........",
    "...##...",
    "..#..#..",
    ".#..#.#.",
    "#..#...#",
    ".###.##.",
    "........",
  ],
  // Tilted right (spinning along vertical axis)
  [
    "........",
    "....#...",
    "..##.#..",
    ".#...#..",
    "..##..#.",
    "....##..",
    "........",
  ],
  // Inverted / tumbling over an edge
  [
    "........",
    ".###.##.",
    "#..#...#",
    ".#..#.#.",
    "..#..#..",
    "...##...",
    "........",
  ],
  // Tilted left
  [
    "........",
    "...#....",
    "..#.##..",
    "..#...#.",
    ".#..##..",
    "..##....",
    "........",
  ],
];

/** The d6 sides: an isometric corner, a flat face with depth, a tilted corner, and a flat face. */
export const D6_FRAMES: string[][] = [
  // Isometric corner view (top, left, right faces)
  [
    "........",
    "..####..",
    ".#....#.",
    ".##..##.",
    ".#.##.#.",
    "..####..",
    "........",
  ],
  // Flat front face with slight depth edge
  [
    "........",
    "..####..",
    "..#..##.",
    "..#..##.",
    "..####..",
    "........",
    "........",
  ],
  // Tilted isometric (rotated 90 degrees)
  [
    "........",
    "..####..",
    ".#.##.#.",
    ".##..##.",
    ".#....#.",
    "..####..",
    "........",
  ],
  // Flat front face (opposite depth edge)
  [
    "........",
    "..####..",
    ".##..#..",
    ".##..#..",
    "..####..",
    "........",
    "........",
  ],
];

export type DieKind = "d4" | "d6" | "d20";

/** The sides of each kind of die. */
export const DIE_FACES: Record<DieKind, string[][]> = {
  d4: D4_FRAMES,
  d6: D6_FRAMES,
  d20: D20_FRAMES,
};

/** The chance, for each die, of being a d4 and of being a d6. The rest are d20s. */
export const SPECIAL_CHANCE = 0.1;

/** Colors a die can wear. Bright, never black: the display shows black as a hole. */
export const DIE_COLORS = [
  "#FF4030FF",
  "#30E060FF",
  "#4FA8FFFF",
  "#FFB020FF",
  "#C070FFFF",
  "#FFFFFFFF",
];

/** One frame of the game loop lasts this long. */
export const DIE_TICK_MS = 60;

const GRAVITY = 0.5;
/** Fraction of speed kept after a bounce off the floor. */
const BOUNCE = 0.55;
/** Fraction of sideways speed kept after a bounce off the floor, and after each roll step. */
const FRICTION = 0.8;
/** Fraction of sideways speed kept off a side wall. */
const WALL = 0.7;
/** A landing this slow (pixels per tick) stops bouncing and starts to roll. */
const SETTLE_VY = 1;
/** After this many bounces the die rolls, even if it still bounces a little. */
const MAX_BOUNCES = 4;
/** How many ticks a die rolls for: it changes side each tick. */
const ROLL_MIN = 8;
const ROLL_MAX = 14;
/** How many ticks a landed die stays up before it is gone. */
const REST_TICKS = 25;

export type Die = {
  /** Stable within one roll (0 to 4), so the display can tell the dice apart when one of them leaves. */
  id: number;
  /** Top-left corner, in pixels. Fractional while moving; drawn rounded. */
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
  kind: DieKind;
  /** The sides of this die's kind. */
  faces: string[][];
  /** Index into faces: the side showing now. */
  side: number;
  phase: "fly" | "roll" | "rest";
  bounces: number;
  /** Ticks left to roll (roll phase) or to stay up (rest phase). */
  left: number;
};

const between = (rng: () => number, lo: number, hi: number) =>
  lo + rng() * (hi - lo);
const pick = <T>(rng: () => number, list: readonly T[]): T =>
  list[Math.floor(rng() * list.length)]!;

/**
 * Most dice in one roll. The bar caps the number of elements in one draw, and a die takes a dozen or so, so more than
 * three overflows the cap and the heap.
 */
export const MAX_DICE = 3;

/** Most dice while last call's sparks fly. One die, so the device keeps up with the sparks. */
export const MAX_DICE_WITH_SPARKS = 1;

/** 1 to MAX_DICE dice. Each starts above the top edge at a random x, with its own sideways and downward speed. */
export function spawnDice(rng: () => number): Die[] {
  const count = 1 + Math.floor(rng() * MAX_DICE);
  return Array.from({ length: count }, (_, id) => {
    const kind = pickKind(rng);
    const faces = DIE_FACES[kind];
    return {
      id,
      x: between(rng, 0, MAX_X),
      y: -DIE_H - between(rng, 0, 4),
      vx: between(rng, -2.5, 2.5),
      vy: between(rng, 0.5, 3),
      color: pick(rng, DIE_COLORS),
      kind,
      faces,
      side: Math.floor(rng() * faces.length),
      phase: "fly" as const,
      bounces: 0,
      left: 0,
    };
  });
}

/** A d4 one time in ten, a d6 one time in ten, otherwise a d20. */
export function pickKind(rng: () => number): DieKind {
  const r = rng();
  if (r < SPECIAL_CHANCE) return "d4";
  if (r < 2 * SPECIAL_CHANCE) return "d6";
  return "d20";
}

/** Moves one die one tick: fall and bounce, then roll over to a random side, then rest. */
export function stepDie(d: Die, rng: () => number): void {
  if (d.phase === "fly") {
    d.vy += GRAVITY;
    d.x += d.vx;
    d.y += d.vy;
    if (d.x < 0) {
      d.x = 0;
      d.vx = -d.vx * WALL;
    } else if (d.x > MAX_X) {
      d.x = MAX_X;
      d.vx = -d.vx * WALL;
    }
    if (d.y >= FLOOR) {
      d.y = FLOOR;
      d.bounces++;
      d.vx *= FRICTION;
      if (Math.abs(d.vy) < SETTLE_VY || d.bounces >= MAX_BOUNCES) {
        d.phase = "roll";
        d.vy = 0;
        d.left = Math.round(between(rng, ROLL_MIN, ROLL_MAX));
      } else {
        d.vy = -d.vy * BOUNCE;
      }
    }
  } else if (d.phase === "roll") {
    d.x = Math.min(MAX_X, Math.max(0, d.x + d.vx));
    d.vx *= FRICTION;
    // A new side each tick, never the same one twice in a row.
    const n = d.faces.length;
    d.side = (d.side + 1 + Math.floor(rng() * (n - 1))) % n;
    d.left--;
    if (d.left <= 0) {
      d.phase = "rest";
      d.side = Math.floor(rng() * n);
      d.left = REST_TICKS;
    }
  } else {
    d.left--;
  }
}

/** True once a die has landed and stayed up for its time. */
export const isGone = (d: Die): boolean => d.phase === "rest" && d.left <= 0;

/**
 * True when some part of the die is on the display. A die still above the top edge is not drawn until it falls into
 * view. A die that is partly off an edge is drawn, and the display cuts off the part outside.
 */
export const dieInView = (d: Die): boolean =>
  Math.round(d.y) + DIE_H > 0 && Math.round(d.y) < SCREEN_H;

/**
 * The side a die shows, as an XPM2 bitmap: "." is transparent, "#" is the die's color. One bitmap per die, so a die
 * is one element on the bar, not one rectangle per run of lit pixels.
 */
export function dieXpm(d: Die): string {
  // The palette colors are #RRGGBBAA. XPM takes #RRGGBB; the bar's dice are always opaque.
  const rgb = d.color.slice(1, 7);
  return [
    "! XPM2",
    `${DIE_W} ${DIE_H} 2 1`,
    ". c none",
    `# c #${rgb}`,
    ...d.faces[d.side]!,
  ].join("\n");
}
