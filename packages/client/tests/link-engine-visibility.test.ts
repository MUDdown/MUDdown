import { describe, it, expect } from "vitest";
import { LinkEngine } from "../src/link-engine.js";
import type { LinkClock, LinkEffect } from "../src/link-engine.js";
import type { LinkAction, LinkConfig, LinkRecord, LinkVisibility } from "@muddown/shared";

const send = (command: string): LinkAction => ({ kind: "send", command });

/** A clock whose timers fire only when the test moves time on. */
class TestClock implements LinkClock {
  time = 0;
  private next = 0;
  private readonly timers = new Map<number, { at: number; run: () => void }>();
  constructor(private readonly clears = true) {}
  now(): number {
    return this.time;
  }
  setTimeout(run: () => void, ms: number): unknown {
    this.next += 1;
    this.timers.set(this.next, { at: this.time + ms, run });
    return this.next;
  }
  clearTimeout(handle: unknown): void {
    if (this.clears && typeof handle === "number") this.timers.delete(handle);
  }
  get pending(): number {
    return this.timers.size;
  }
  advance(ms: number): void {
    this.time += ms;
    for (const [id, timer] of [...this.timers].sort((a, b) => a[1].at - b[1].at)) {
      if (timer.at > this.time) continue;
      this.timers.delete(id);
      timer.run();
    }
  }
}

function setup(clock = new TestClock()): { e: LinkEngine; clock: TestClock; delivered: LinkEffect[][] } {
  const delivered: LinkEffect[][] = [];
  const e = new LinkEngine({ onEffects: (effects) => delivered.push(effects), clock });
  return { e, clock, delivered };
}

const vis = (action: LinkVisibility["action"], extra: Partial<LinkVisibility> = {}): LinkVisibility =>
  ({ action, delay: 0, wholeline: false, ...extra });
const expire = (events: { input?: boolean; prompt?: boolean; output?: boolean; outputDelay?: number }): LinkVisibility["expire"] =>
  ({ input: false, prompt: false, output: false, outputDelay: 500, ...events });
const record = (config: LinkConfig, action: LinkAction = send("look")): LinkRecord => ({ action, config });

describe("LinkEngine visibility: conceal", () => {
  it("shows when printed", () => {
    const { e } = setup();
    expect(e.seen("k", record({ visibility: vis("conceal") }), 1)).toEqual([]);
    expect(e.view("k")).toMatchObject({ hidden: false, tabStop: true });
  });
  it("hides at the second prompt end after it was seen, not the first", () => {
    const { e } = setup();
    e.seen("k", record({ visibility: vis("conceal", { expire: expire({ prompt: true }) }) }), 1);
    expect(e.promptEnd()).toEqual([]);
    expect(e.view("k")?.hidden).toBe(false);
    expect(e.promptEnd()).toEqual([{ kind: "hide", key: "k", wholeline: false }]);
    expect(e.view("k")?.hidden).toBe(true);
  });
  it("hides at input", () => {
    const { e } = setup();
    e.seen("k", record({ visibility: vis("conceal", { expire: expire({ input: true }) }) }), 1);
    expect(e.promptEnd()).toEqual([]);
    expect(e.input()).toEqual([{ kind: "hide", key: "k", wholeline: false }]);
  });
  it("ignores an event it does not name", () => {
    const { e } = setup();
    e.seen("k", record({ visibility: vis("conceal", { expire: expire({ prompt: true }) }) }), 1);
    expect(e.input()).toEqual([]);
    expect(e.view("k")?.hidden).toBe(false);
  });
  it("hides at once when activated with no delay, and the action runs", () => {
    const { e } = setup();
    e.seen("k", record({ visibility: vis("conceal") }), 1);
    expect(e.activate("k")).toEqual([
      { kind: "hide", key: "k", wholeline: false },
      { kind: "send", line: "look" },
      { kind: "redraw", keys: ["k"] },
    ]);
  });
  it("hides through onEffects when the delay after activation passes", () => {
    const { e, clock, delivered } = setup();
    e.seen("k", record({ visibility: vis("conceal", { delay: 5000 }) }), 1);
    expect(e.activate("k")).toEqual([{ kind: "send", line: "look" }, { kind: "redraw", keys: ["k"] }]);
    clock.advance(4999);
    expect(delivered).toEqual([]);
    expect(e.view("k")?.hidden).toBe(false);
    clock.advance(1);
    expect(delivered).toEqual([[{ kind: "hide", key: "k", wholeline: false }]]);
    expect(e.view("k")?.hidden).toBe(true);
  });
  it("does not start the delay before activation (reading 11)", () => {
    const { e, clock, delivered } = setup();
    e.seen("k", record({ visibility: vis("conceal", { delay: 5000 }) }), 1);
    clock.advance(10_000);
    expect(delivered).toEqual([]);
    expect(clock.pending).toBe(0);
  });
  it("carries wholeline on the effect", () => {
    const { e } = setup();
    e.seen("k", record({ visibility: vis("conceal", { wholeline: true }) }), 1);
    expect(e.activate("k")[0]).toEqual({ kind: "hide", key: "k", wholeline: true });
  });
  it("does nothing once hidden, and is not hidden twice", () => {
    const { e, clock, delivered } = setup();
    e.seen("k", record({ visibility: vis("conceal", { delay: 5000, expire: expire({ input: true, prompt: true }) }) }), 1);
    e.activate("k");
    expect(e.input()).toEqual([{ kind: "hide", key: "k", wholeline: false }]);
    expect(e.view("k")).toMatchObject({ hidden: true, tabStop: false });
    expect(e.activate("k")).toEqual([]);
    expect(e.openMenu("k")).toEqual([]);
    expect(e.choose("k", 0)).toEqual([]);
    expect(e.input()).toEqual([]);
    e.promptEnd();
    expect(e.promptEnd()).toEqual([]);
    clock.advance(5000);
    expect(delivered).toEqual([]);
  });
});

describe("LinkEngine visibility: reveal", () => {
  it("arrives hidden, keeping its space, and shows after the delay", () => {
    const { e, clock, delivered } = setup();
    expect(e.seen("k", record({ visibility: vis("reveal", { delay: 5000, wholeline: true }) }), 1))
      .toEqual([{ kind: "hide", key: "k", wholeline: false }]);
    expect(e.view("k")).toMatchObject({ hidden: true, tabStop: false });
    expect(e.activate("k")).toEqual([]);
    clock.advance(5000);
    expect(delivered).toEqual([[{ kind: "show", key: "k" }]]);
    expect(e.view("k")).toMatchObject({ hidden: false, tabStop: true });
  });
  it("shows sooner at an expire event, and the timer then does nothing", () => {
    const { e, clock, delivered } = setup();
    e.seen("k", record({ visibility: vis("reveal", { delay: 5000, expire: expire({ input: true }) }) }), 1);
    expect(e.input()).toEqual([{ kind: "show", key: "k" }]);
    clock.advance(5000);
    expect(delivered).toEqual([]);
    expect(e.input()).toEqual([]);
  });
  it("shows at once with neither a delay nor an expire event", () => {
    const { e } = setup();
    expect(e.seen("k", record({ visibility: vis("reveal") }), 1)).toEqual([]);
    expect(e.seen("j", record({ visibility: vis("reveal", { expire: expire({}) }) }), 1)).toEqual([]);
    expect(e.view("k")?.hidden).toBe(false);
    expect(e.view("j")?.hidden).toBe(false);
  });
  it("stays shown when activated", () => {
    const { e } = setup();
    e.seen("k", record({ visibility: vis("reveal", { expire: expire({ input: true }) }) }), 1);
    e.input();
    expect(e.activate("k")).toEqual([{ kind: "send", line: "look" }, { kind: "redraw", keys: ["k"] }]);
  });
});

describe("LinkEngine visibility: reveal-then-conceal", () => {
  it("is hidden when seen, shows as reveal does, and hides at once when activated", () => {
    const { e, clock, delivered } = setup();
    const config = { visibility: vis("reveal-then-conceal", { delay: 5000, wholeline: true, expire: expire({ input: true }) }) };
    expect(e.seen("k", record(config), 1)).toEqual([{ kind: "hide", key: "k", wholeline: false }]);
    clock.advance(5000);
    expect(delivered).toEqual([[{ kind: "show", key: "k" }]]);
    expect(e.input()).toEqual([]);
    expect(e.view("k")?.hidden).toBe(false);
    expect(e.activate("k")).toEqual([
      { kind: "hide", key: "k", wholeline: true },
      { kind: "send", line: "look" },
      { kind: "redraw", keys: ["k"] },
    ]);
    expect(e.view("k")?.hidden).toBe(true);
  });
});

describe("LinkEngine visibility: output", () => {
  it("counts output only after the game is quiet for outputDelay", () => {
    const { e, clock } = setup();
    e.seen("k", record({ visibility: vis("conceal", { expire: expire({ output: true, outputDelay: 500 }) }) }), 1);
    expect(e.output()).toEqual([]);
    clock.advance(200);
    expect(e.output()).toEqual([]);
    clock.advance(600);
    expect(e.output()).toEqual([{ kind: "hide", key: "k", wholeline: false }]);
  });
  it("counts from when the link was seen", () => {
    const { e, clock } = setup();
    e.output();
    clock.advance(1000);
    e.seen("k", record({ visibility: vis("reveal", { expire: expire({ output: true, outputDelay: 500 }) }) }), 1);
    clock.advance(200);
    expect(e.output()).toEqual([]);
    clock.advance(500);
    expect(e.output()).toEqual([{ kind: "show", key: "k" }]);
  });
  it("needs a quiet gap after the last output, and not only after the link was seen", () => {
    const { e, clock } = setup();
    e.seen("k", record({ visibility: vis("conceal", { expire: expire({ output: true, outputDelay: 500 }) }) }), 1);
    for (const at of [400, 800, 1200]) {
      clock.advance(at - clock.time);
      expect(e.output(), `output at ${at} ms`).toEqual([]);
    }
    clock.advance(1700 - clock.time);
    expect(e.output()).toEqual([{ kind: "hide", key: "k", wholeline: false }]);
  });
});

describe("LinkEngine visibility: prompts", () => {
  it("counts prompt ends for each link, from when it was seen", () => {
    const { e } = setup();
    e.promptEnd();
    e.seen("k", record({ visibility: vis("conceal", { expire: expire({ prompt: true }) }) }), 1);
    expect(e.promptEnd()).toEqual([]);
    expect(e.view("k")?.hidden).toBe(false);
  });
});

describe("LinkEngine visibility: one line only", () => {
  it("ignores visibility on a link drawn on two lines", () => {
    const { e, clock, delivered } = setup();
    expect(e.seen("k", record({ visibility: vis("reveal", { delay: 5000 }) }), 2)).toEqual([]);
    expect(e.view("k")?.hidden).toBe(false);
    expect(clock.pending).toBe(0);
    clock.advance(5000);
    expect(delivered).toEqual([]);
  });
  it("ignores conceal on a link drawn on two lines", () => {
    const { e } = setup();
    e.seen("k", record({ visibility: vis("conceal", { expire: expire({ input: true }) }) }), 2);
    expect(e.input()).toEqual([]);
    expect(e.activate("k")).toEqual([{ kind: "send", line: "look" }, { kind: "redraw", keys: ["k"] }]);
  });
  it("shows a hidden link continued in a later message and cancels its timer", () => {
    const { e, clock, delivered } = setup();
    const r = record({ visibility: vis("reveal", { delay: 5000, expire: expire({ input: true }) }) });
    e.seen("k", r, 1);
    expect(e.seen("k", r, 1)).toEqual([{ kind: "show", key: "k" }]);
    expect(e.view("k")?.hidden).toBe(false);
    expect(clock.pending).toBe(0);
    clock.advance(5000);
    expect(delivered).toEqual([]);
    expect(e.input()).toEqual([]);
  });
});

describe("LinkEngine: the links switch", () => {
  it("stops links while off and revives them when on", () => {
    const { e } = setup();
    const menu: LinkConfig["menu"] = [{ kind: "item", label: "Look", action: send("look") }];
    e.seen("a", record({ tooltip: "Look around" }), 1);
    e.seen("b", record({ menu }, { kind: "local" }), 1);
    e.seen("c", record({ selection: { group: "g", value: "v", exclusive: true, toggle: true, selected: false } }), 1);
    expect(e.setEnabled(false)).toEqual([{ kind: "redraw", keys: ["a", "b", "c"] }]);
    for (const key of ["a", "b", "c"]) {
      expect(e.activate(key)).toEqual([]);
      expect(e.openMenu(key)).toEqual([]);
      expect(e.choose(key, 0)).toEqual([]);
      expect(e.view(key)).toMatchObject({ tabStop: false, tooltip: "", visited: false });
    }
    expect(e.view("c")?.checked).toBe(false);
    expect(e.setEnabled(true)).toEqual([{ kind: "redraw", keys: ["a", "b", "c"] }]);
    expect(e.view("a")).toMatchObject({ tabStop: true, tooltip: "Look around" });
    expect(e.openMenu("b")).toEqual([{ kind: "menu", key: "b" }]);
    expect(e.choose("b", 0)).toEqual([{ kind: "send", line: "look" }, { kind: "redraw", keys: ["b"] }]);
    expect(e.activate("a")).toEqual([{ kind: "send", line: "look" }, { kind: "redraw", keys: ["a"] }]);
  });
  it("still reveals a covered spoiler, which stays a Tab stop", () => {
    const { e } = setup();
    e.seen("k", record({ spoiler: true }), 1);
    e.setEnabled(false);
    expect(e.view("k")).toMatchObject({ covered: true, tabStop: true });
    expect(e.activate("k")).toEqual([{ kind: "redraw", keys: ["k"] }]);
    expect(e.view("k")).toMatchObject({ covered: false, tabStop: false });
    expect(e.activate("k")).toEqual([]);
  });
  it("reveals a covered spoiler from the menu key while off", () => {
    const { e } = setup();
    e.seen("k", record({ spoiler: true }), 1);
    e.setEnabled(false);
    expect(e.openMenu("k")).toEqual([{ kind: "redraw", keys: ["k"] }]);
    expect(e.view("k")?.covered).toBe(false);
  });
  it("keeps timers and events going while off", () => {
    const { e, clock, delivered } = setup();
    e.seen("a", record({ visibility: vis("reveal", { delay: 1000 }) }), 1);
    e.seen("b", record({ visibility: vis("conceal", { expire: expire({ input: true }) }) }), 1);
    e.setEnabled(false);
    clock.advance(1000);
    expect(delivered).toEqual([[{ kind: "show", key: "a" }]]);
    expect(e.input()).toEqual([{ kind: "hide", key: "b", wholeline: false }]);
  });
  it("gives no effects with no links held", () => {
    const { e } = setup();
    expect(e.setEnabled(false)).toEqual([]);
  });
});

describe("LinkEngine: closing", () => {
  it("shows every link still waiting to be shown and cancels every timer", () => {
    const { e, clock, delivered } = setup();
    e.seen("a", record({ visibility: vis("reveal", { delay: 5000 }) }), 1);
    e.seen("b", record({ visibility: vis("reveal-then-conceal", { expire: expire({ prompt: true }) }) }), 1);
    e.seen("c", record({ visibility: vis("conceal", { delay: 5000, expire: expire({ input: true }) }) }), 1);
    e.seen("d", record({}), 1);
    e.activate("c");
    expect(clock.pending).toBe(2);
    expect(e.close()).toEqual([
      { kind: "show", key: "a" },
      { kind: "show", key: "b" },
      { kind: "redraw", keys: ["a", "b", "c", "d"] },
    ]);
    expect(clock.pending).toBe(0);
    clock.advance(10_000);
    expect(delivered).toEqual([]);
    expect(e.view("a")?.hidden).toBe(false);
    expect(e.view("c")?.hidden).toBe(false);
  });
  it("leaves links as with the switch off, for good", () => {
    const { e } = setup();
    e.seen("k", record({ tooltip: "Look around" }), 1);
    e.seen("s", record({ spoiler: true }), 1);
    e.close();
    expect(e.activate("k")).toEqual([]);
    expect(e.view("k")).toMatchObject({ tabStop: false, tooltip: "" });
    expect(e.setEnabled(true)).toEqual([]);
    expect(e.activate("k")).toEqual([]);
    expect(e.view("k")).toMatchObject({ tabStop: false, tooltip: "" });
    expect(e.view("s")).toMatchObject({ covered: true, tabStop: true });
    expect(e.activate("s")).toEqual([{ kind: "redraw", keys: ["s"] }]);
  });
  it("gives no effects for events after closing", () => {
    const { e, clock } = setup();
    e.seen("a", record({ visibility: vis("conceal", { expire: expire({ input: true, prompt: true, output: true }) }) }), 1);
    e.close();
    clock.advance(1000);
    expect(e.input()).toEqual([]);
    expect(e.promptEnd()).toEqual([]);
    expect(e.promptEnd()).toEqual([]);
    expect(e.output()).toEqual([]);
    expect(e.close()).toEqual([]);
    expect(e.view("a")?.hidden).toBe(false);
  });
});

describe("LinkEngine visibility: forgotten links", () => {
  it("cancels the timer of a forgotten link", () => {
    const { e, clock, delivered } = setup();
    e.seen("k", record({ visibility: vis("reveal", { delay: 5000 }) }), 1);
    e.forget(["k"]);
    expect(clock.pending).toBe(0);
    clock.advance(5000);
    expect(delivered).toEqual([]);
  });
  it("delivers nothing and does not throw when a timer fires after forget", () => {
    const { e, clock, delivered } = setup(new TestClock(false));
    e.seen("k", record({ visibility: vis("reveal", { delay: 5000 }) }), 1);
    e.forget(["k"]);
    expect(() => clock.advance(5000)).not.toThrow();
    expect(delivered).toEqual([]);
  });
  it("does not let a forgotten link's timer act on a new link with its key", () => {
    const { e, clock, delivered } = setup(new TestClock(false));
    e.seen("k", record({ visibility: vis("reveal", { delay: 1000 }) }), 1);
    e.forget(["k"]);
    e.seen("k", record({ visibility: vis("reveal", { delay: 5000 }) }), 1);
    clock.advance(1000);
    expect(delivered).toEqual([]);
    expect(e.view("k")?.hidden).toBe(true);
  });
});
