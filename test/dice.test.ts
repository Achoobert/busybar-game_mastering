import { test } from "node:test";
import assert from "node:assert/strict";
import { DIE_COLORS, DIE_FACES, DIE_H, DIE_W, D20_FRAMES, MAX_DICE, dieInView, dieXpm, isGone, pickKind, spawnDice, stepDie, type Die } from "../src/dice.ts";

/** A repeatable random source: the same seed always gives the same numbers. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const MAX_X = 72 - DIE_W;
const FLOOR = 16 - DIE_H;

test("one to three dice, each starting above the top edge inside the width", () => {
  for (let seed = 1; seed <= 200; seed++) {
    const dice = spawnDice(seeded(seed));
    assert.ok(dice.length >= 1 && dice.length <= MAX_DICE, `count ${dice.length}`);
    for (const d of dice) {
      assert.ok(d.y < 0, "starts above the display");
      assert.ok(d.x >= 0 && d.x <= MAX_X, `x ${d.x}`);
      assert.ok(d.vy >= 0.5 && d.vy <= 3, "falls at a speed of its own");
      assert.ok(DIE_COLORS.includes(d.color), "a palette color");
      assert.equal(d.phase, "fly");
    }
  }
});

test("starting speeds vary between dice", () => {
  const dice = spawnDice(seeded(7));
  const speeds = new Set(dice.map((d) => d.vy.toFixed(3)));
  if (dice.length > 1) assert.ok(speeds.size > 1);
});

test("a die falls, bounces off the floor and lands on the floor", () => {
  const rng = seeded(3);
  const d = spawnDice(rng)[0]!;
  let landed = false;
  for (let t = 0; t < 200 && d.phase === "fly"; t++) {
    stepDie(d, rng);
    if (d.y >= FLOOR) landed = true;
    assert.ok(d.y <= FLOOR, "never below the floor");
  }
  assert.ok(landed, "reached the floor");
  assert.notEqual(d.phase, "fly", "stops flying once it bounces down");
});

test("a landed die rolls, then rests on a random side, then is gone", () => {
  const rng = seeded(11);
  const d = spawnDice(rng)[0]!;
  let ticks = 0;
  const sides = new Set<number>();
  while (!isGone(d)) {
    stepDie(d, rng);
    if (d.phase === "roll") {
      assert.notEqual(d.side, -1);
      sides.add(d.side);
    }
    assert.ok(d.side >= 0 && d.side < D20_FRAMES.length, "a real side");
    assert.ok(++ticks < 1000, "a die always ends");
  }
  assert.ok(sides.size > 1, "it turns to more than one side while rolling");
  assert.equal(d.phase, "rest");
});

test("the side never repeats on the next roll tick", () => {
  const rng = seeded(21);
  const d = spawnDice(rng)[0]!;
  while (d.phase !== "roll") stepDie(d, rng);
  for (let i = 0; i < 5 && d.phase === "roll"; i++) {
    const before = d.side;
    stepDie(d, rng);
    if (d.phase === "roll") assert.notEqual(d.side, before);
  }
});

/** A die at a fixed spot, showing side 0 (the up triangle). */
const at = (x: number, y: number): Die => ({
  id: 0, x, y, vx: 0, vy: 0, color: "#FFFFFFFF", kind: "d20", faces: D20_FRAMES, side: 0, phase: "fly", bounces: 0, left: 0,
});

test("each die is a d4 one time in ten, a d6 one time in ten, else a d20", () => {
  const rng = seeded(99);
  const counts = { d4: 0, d6: 0, d20: 0 };
  const n = 20000;
  for (let i = 0; i < n; i++) counts[pickKind(rng)]++;
  assert.ok(Math.abs(counts.d4 / n - 0.1) < 0.01, `d4 ${counts.d4 / n}`);
  assert.ok(Math.abs(counts.d6 / n - 0.1) < 0.01, `d6 ${counts.d6 / n}`);
  assert.ok(Math.abs(counts.d20 / n - 0.8) < 0.01, `d20 ${counts.d20 / n}`);
});

test("a d4 and a d6 draw from their own art, all 8 by 7", () => {
  for (const kind of ["d4", "d6"] as const) {
    const faces = DIE_FACES[kind];
    assert.equal(faces.length, 4);
    for (const f of faces) {
      assert.equal(f.length, DIE_H);
      for (const row of f) assert.equal(row.length, DIE_W);
    }
    const d = { ...at(10, 2), kind, faces };
    assert.ok(dieXpm(d).includes("#"), `${kind} draws something`);
  }
});

test("a side is one XPM2 bitmap: header, transparent '.', die color '#', then the rows", () => {
  const d = { ...at(10, 2), color: "#4FA8FFFF" };
  const lines = dieXpm(d).split("\n");
  assert.equal(lines[0], "! XPM2");
  assert.equal(lines[1], "8 7 2 1");
  assert.equal(lines[2], ". c none");
  assert.equal(lines[3], "# c #4FA8FF", "color without its alpha byte");
  assert.deepEqual(lines.slice(4), D20_FRAMES[0]);
});

test("a die is drawn only once any part of it is on the display", () => {
  assert.equal(dieInView(at(10, -7)), false, "fully above the top");
  assert.equal(dieInView(at(10, -6)), true, "one row showing");
  assert.equal(dieInView(at(10, 15)), true, "one row showing at the bottom");
  assert.equal(dieInView(at(10, 16)), false, "fully below the bottom");
});

test("three dice at once stay well under the bar's element cap", () => {
  for (let seed = 1; seed <= 100; seed++) {
    const dice = spawnDice(seeded(seed));
    assert.ok(dice.filter(dieInView).length <= MAX_DICE, `dice ${dice.length} at seed ${seed}`);
  }
});

test("a die stays inside the display sideways", () => {
  for (let seed = 1; seed <= 100; seed++) {
    const rng = seeded(seed);
    const dice = spawnDice(rng);
    for (const d of dice) {
      for (let t = 0; t < 300 && !isGone(d); t++) {
        stepDie(d, rng);
        assert.ok(d.x >= 0 && d.x <= MAX_X, `x ${d.x} at seed ${seed}`);
      }
    }
  }
});
