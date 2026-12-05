import { describe, it, expect, afterEach } from "vitest";
import { parseSeed, seedRandom, resetRandom, random, rollD20, rollDice, resolveAttack, buildNpcAcknowledgement, buildTalkFillerMessages } from "../src/helpers.js";

afterEach(() => resetRandom());

describe("parseSeed", () => {
  it.each([["0", 0], ["1", 1], ["4294967295", 4294967295]])("accepts %s", (raw, n) => expect(parseSeed(raw)).toBe(n));
  it.each([undefined, "", "abc", "-1", "1.5", "4294967296"])("rejects %s", (raw) => expect(parseSeed(raw)).toBeUndefined());
});

describe("seeded random", () => {
  const draw = (n: number) => Array.from({ length: n }, () => random());
  it("repeats the same sequence for the same seed", () => {
    seedRandom(42); const a = draw(20);
    seedRandom(42); const b = draw(20);
    expect(a).toEqual(b);
  });
  it("produces the pinned sequence for seed 1", () => {
    seedRandom(1);
    expect(draw(3)).toEqual([0.6270739405881613, 0.002735721180215478, 0.5274470399599522]);
  });
  it("seeds the default rng of the talk filler helpers", () => {
    const run = () => {
      seedRandom(5);
      return Array.from({ length: 10 }, () => [buildNpcAcknowledgement("x", "X"), buildTalkFillerMessages("x", "X", "hello")]);
    };
    expect(run()).toEqual(run());
  });
  it("differs between seeds", () => {
    seedRandom(1); const a = draw(20);
    seedRandom(2); const b = draw(20);
    expect(a).not.toEqual(b);
  });
  it("stays in [0, 1)", () => {
    seedRandom(7);
    for (const v of draw(1000)) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThan(1); }
  });
  it("drives the dice", () => {
    seedRandom(3); const a = [rollD20(), rollDice("2d6+1").total, resolveAttack(2, "1d6", 10)];
    seedRandom(3); const b = [rollD20(), rollDice("2d6+1").total, resolveAttack(2, "1d6", 10)];
    expect(a).toEqual(b);
  });
});
