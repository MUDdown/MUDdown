import { describe, it, expect } from "vitest";
import { LinkEngine } from "../src/link-engine.js";
import type { LinkEffect } from "../src/link-engine.js";
import type { LinkAction, LinkConfig, LinkRecord, LinkSelection } from "@muddown/shared";

const send = (command: string): LinkAction => ({ kind: "send", command });
const local: LinkAction = { kind: "local" };

function engine(): LinkEngine {
  return new LinkEngine({ onEffects: () => {} });
}

/** An engine holding one link `k` with the given action and configuration. */
function one(action: LinkAction, config?: LinkConfig): LinkEngine {
  const e = engine();
  const record: LinkRecord = config ? { action, config } : { action };
  e.seen("k", record, 1);
  return e;
}

const radio = (value: string, extra: Partial<LinkSelection> = {}): LinkSelection =>
  ({ group: "stance", value, exclusive: true, toggle: true, selected: false, ...extra });

const red = { r: 255, g: 0, b: 0 };
const blue = { r: 0, g: 0, b: 255 };
const gray = { r: 128, g: 128, b: 128 };
const purple = { r: 128, g: 0, b: 128 };
const green = { r: 0, g: 128, b: 0 };

describe("LinkEngine: actions", () => {
  it("sends a command, then redraws", () => {
    const e = one(send("look"));
    expect(e.activate("k")).toEqual([{ kind: "send", line: "look" }, { kind: "redraw", keys: ["k"] }]);
    expect(e.view("k")?.visited).toBe(true);
  });
  it("fills the input line for prompt:", () => {
    const e = one({ kind: "prompt", text: "cast fireball" });
    expect(e.activate("k")).toEqual([{ kind: "fill", text: "cast fireball" }, { kind: "redraw", keys: ["k"] }]);
    expect(e.view("k")?.visited).toBe(true);
  });
  it("opens a web address", () => {
    const e = one({ kind: "web", url: "https://www.example.com/" });
    expect(e.activate("k")).toEqual([{ kind: "open", target: "web", url: "https://www.example.com/" }, { kind: "redraw", keys: ["k"] }]);
    expect(e.view("k")?.visited).toBe(true);
  });
  it("opens a mail address", () => {
    const e = one({ kind: "mail", url: "mailto:admin@example.com" });
    expect(e.activate("k")).toEqual([{ kind: "open", target: "mail", url: "mailto:admin@example.com" }, { kind: "redraw", keys: ["k"] }]);
    expect(e.view("k")?.visited).toBe(true);
  });
  it("only redraws a local: link with nothing to do", () => {
    const e = one(local);
    expect(e.activate("k")).toEqual([{ kind: "redraw", keys: ["k"] }]);
    expect(e.view("k")?.visited).toBe(true);
  });
});

describe("LinkEngine: the six steps", () => {
  it("reveals a covered spoiler and does nothing else, then runs the action", () => {
    const e = one(send("look"), { spoiler: true });
    expect(e.view("k")?.covered).toBe(true);
    expect(e.activate("k")).toEqual([{ kind: "redraw", keys: ["k"] }]);
    expect(e.view("k")?.covered).toBe(false);
    expect(e.view("k")?.visited).toBe(false);
    expect(e.activate("k")).toEqual([{ kind: "send", line: "look" }, { kind: "redraw", keys: ["k"] }]);
  });
  it("does nothing on a disabled link", () => {
    const e = one(send("look"), { disabled: true });
    expect(e.activate("k")).toEqual([]);
    expect(e.view("k")?.visited).toBe(false);
  });
  it("reveals a disabled spoiler, then does nothing", () => {
    const e = one(send("look"), { spoiler: true, disabled: true });
    expect(e.activate("k")).toEqual([{ kind: "redraw", keys: ["k"] }]);
    expect(e.view("k")?.covered).toBe(false);
    expect(e.activate("k")).toEqual([]);
  });
  it("sends the selection callback, not the bare command", () => {
    const e = one(send("stance defensive"), { selection: radio("defensive") });
    expect(e.activate("k")).toEqual([{ kind: "send", line: "stance defensive?selected=true" }, { kind: "redraw", keys: ["k"] }]);
  });
  it("runs the first item of a menu instead of the link's own action", () => {
    const e = one(send("look"), { menu: [{ kind: "item", label: "Wield", action: send("wield sword") }, { kind: "item", label: "Drop", action: send("drop sword") }] });
    expect(e.activate("k")).toEqual([{ kind: "send", line: "wield sword" }, { kind: "redraw", keys: ["k"] }]);
  });
  it("skips a separator to find the first item", () => {
    const e = one(send("look"), { menu: [{ kind: "separator" }, { kind: "item", label: "Wield", action: send("wield sword") }] });
    expect(e.activate("k")).toEqual([{ kind: "send", line: "wield sword" }, { kind: "redraw", keys: ["k"] }]);
  });
  it("sends nothing when the first item is grayed out", () => {
    const e = one(send("look"), { menu: [{ kind: "item", label: "Gone", action: null }, { kind: "item", label: "Drop", action: send("drop sword") }] });
    expect(e.activate("k")).toEqual([{ kind: "redraw", keys: ["k"] }]);
  });
  it("opens the menu of a local: link", () => {
    const e = one(local, { menu: [{ kind: "item", label: "Look", action: send("look sword") }] });
    expect(e.activate("k")).toEqual([{ kind: "menu", key: "k" }, { kind: "redraw", keys: ["k"] }]);
    expect(e.view("k")?.visited).toBe(true);
  });
  it("changes the selection of a link with a menu and sends no callback", () => {
    const e = one(send("stance defensive"), {
      selection: radio("defensive"),
      menu: [{ kind: "item", label: "Defend", action: send("stance defensive") }],
    });
    expect(e.activate("k")).toEqual([{ kind: "send", line: "stance defensive" }, { kind: "redraw", keys: ["k"] }]);
    expect(e.view("k")?.checked).toBe(true);
  });
  it("sends nothing for a local: selection and keeps the state", () => {
    const e = one(local, { selection: { group: "recipe", value: "flour", exclusive: false, toggle: true, selected: false } });
    expect(e.activate("k")).toEqual([{ kind: "redraw", keys: ["k"] }]);
    expect(e.view("k")?.checked).toBe(true);
  });
  it("opens a web selection link unchanged", () => {
    const e = one({ kind: "web", url: "https://example.com/" }, { selection: radio("web") });
    expect(e.activate("k")).toEqual([{ kind: "open", target: "web", url: "https://example.com/" }, { kind: "redraw", keys: ["k"] }]);
  });
});

describe("LinkEngine: selection", () => {
  it("moves an exclusive group's selection and calls back only from the activated link", () => {
    const e = engine();
    e.seen("a", { action: send("stance offensive"), config: { selection: radio("offensive") } }, 1);
    e.seen("b", { action: send("stance defensive"), config: { selection: radio("defensive") } }, 1);
    e.activate("a");
    expect(e.activate("b")).toEqual([{ kind: "send", line: "stance defensive?selected=true" }, { kind: "redraw", keys: ["b", "a"] }]);
    expect(e.view("a")?.checked).toBe(false);
    expect(e.view("b")?.checked).toBe(true);
  });
  it("clears a selected link when activated again", () => {
    const e = one(send("stance defensive"), { selection: radio("defensive", { selected: true }) });
    expect(e.activate("k")).toEqual([{ kind: "send", line: "stance defensive?selected=false" }, { kind: "redraw", keys: ["k"] }]);
    expect(e.view("k")?.checked).toBe(false);
  });
  it("keeps a selected link selected with toggle: false, and still sends selected=true", () => {
    const e = one(send("stance defensive"), { selection: radio("defensive", { toggle: false, selected: true }) });
    expect(e.activate("k")).toEqual([{ kind: "send", line: "stance defensive?selected=true" }, { kind: "redraw", keys: ["k"] }]);
    expect(e.view("k")?.checked).toBe(true);
  });
  it("toggles each link of a non-exclusive group alone", () => {
    const e = engine();
    const box = (value: string): LinkRecord =>
      ({ action: send(`pref ${value}`), config: { selection: { group: "prefs", value, exclusive: false, toggle: true, selected: false } } });
    e.seen("a", box("hints"), 1);
    e.seen("b", box("colour"), 1);
    e.activate("a");
    expect(e.activate("b")).toEqual([{ kind: "send", line: "pref colour?selected=true" }, { kind: "redraw", keys: ["b"] }]);
    expect(e.view("a")?.checked).toBe(true);
    expect(e.activate("a")).toEqual([{ kind: "send", line: "pref hints?selected=false" }, { kind: "redraw", keys: ["a"] }]);
    expect(e.view("a")?.checked).toBe(false);
    expect(e.view("b")?.checked).toBe(true);
  });
  it("shows a link printed selected as checked", () => {
    const e = one(send("stance defensive"), { selection: radio("defensive", { selected: true }) });
    expect(e.view("k")?.checked).toBe(true);
  });
  it("clears the rest of an exclusive group when a link arrives selected", () => {
    const e = engine();
    e.seen("a", { action: send("stance offensive"), config: { selection: radio("offensive", { selected: true }) } }, 1);
    expect(e.seen("b", { action: send("stance defensive"), config: { selection: radio("defensive", { selected: true }) } }, 1))
      .toEqual([{ kind: "redraw", keys: ["a"] }]);
    expect(e.view("a")?.checked).toBe(false);
    expect(e.view("b")?.checked).toBe(true);
  });
  it("does not change a disabled selection link", () => {
    const e = one(send("stance defensive"), { disabled: true, selection: radio("defensive") });
    expect(e.activate("k")).toEqual([]);
    expect(e.view("k")?.checked).toBe(false);
  });
  it("keeps groups apart", () => {
    const e = engine();
    e.seen("a", { action: send("stance offensive"), config: { selection: radio("offensive", { selected: true }) } }, 1);
    e.seen("b", { action: send("mood happy"), config: { selection: { ...radio("happy"), group: "mood" } } }, 1);
    expect(e.activate("b")).toEqual([{ kind: "send", line: "mood happy?selected=true" }, { kind: "redraw", keys: ["b"] }]);
    expect(e.view("a")?.checked).toBe(true);
  });
});

describe("LinkEngine: menus", () => {
  const menu: LinkConfig["menu"] = [
    { kind: "item", label: "Attack", action: send("attack") },
    { kind: "item", label: "Defend", action: send("defend") },
    { kind: "separator" },
    { kind: "item", label: "Flee", action: null },
  ];
  it("reveals a covered spoiler instead of opening the menu", () => {
    const e = one(send("attack"), { spoiler: true, menu });
    expect(e.openMenu("k")).toEqual([{ kind: "redraw", keys: ["k"] }]);
    expect(e.view("k")?.covered).toBe(false);
    expect(e.openMenu("k")).toEqual([{ kind: "menu", key: "k" }]);
  });
  it("does not open the menu of a disabled link", () => {
    expect(one(send("attack"), { disabled: true, menu }).openMenu("k")).toEqual([]);
  });
  it("opens the menu", () => {
    const e = one(send("attack"), { menu });
    expect(e.openMenu("k")).toEqual([{ kind: "menu", key: "k" }]);
    expect(e.view("k")?.visited).toBe(false);
  });
  it("opens no menu on a link without one", () => {
    expect(one(send("attack")).openMenu("k")).toEqual([]);
  });
  it("lists labels, separators, grayed-out items and the title", () => {
    const e = one(send("attack"), { menu, title: { text: "Rat", look: { bold: true } } });
    expect(e.menu("k")).toEqual({
      title: { text: "Rat", look: { bold: true } },
      items: [
        { kind: "item", label: "Attack", enabled: true, hint: "Send: attack" },
        { kind: "item", label: "Defend", enabled: true, hint: "Send: defend" },
        { kind: "separator" },
        { kind: "item", label: "Flee", enabled: false, hint: "" },
      ],
    });
  });
  it("leaves out a title the menu does not have", () => {
    expect(one(send("attack"), { menu }).menu("k")).not.toHaveProperty("title");
  });
  it("gives labels, titles and hints in their honest form", () => {
    const e = one(send("attack"), {
      menu: [{ kind: "item", label: "<b>Hit</b>\u{202E}", action: send("a\u{202E}b") }],
      title: { text: "<i>Rat</i>\u{202E}" },
    });
    expect(e.menu("k")).toEqual({
      title: { text: "<i>Rat</i>\\u{202E}" },
      items: [{ kind: "item", label: "<b>Hit</b>\\u{202E}", enabled: true, hint: "Send: a\\u{202E}b" }],
    });
  });
  it("gives no menu for a link without one", () => {
    expect(one(send("attack")).menu("k")).toBeNull();
  });
  it("runs a chosen item and marks the link visited", () => {
    const e = one(send("attack"), { menu });
    expect(e.choose("k", 1)).toEqual([{ kind: "send", line: "defend" }, { kind: "redraw", keys: ["k"] }]);
    expect(e.view("k")?.visited).toBe(true);
  });
  it("sends no selection callback for a chosen item", () => {
    const e = one(send("stance defensive"), {
      selection: radio("defensive"),
      menu: [{ kind: "item", label: "Defend", action: send("stance defensive") }],
    });
    expect(e.choose("k", 0)).toEqual([{ kind: "send", line: "stance defensive" }, { kind: "redraw", keys: ["k"] }]);
  });
  it("gives nothing for an item out of range, a separator or a grayed-out item", () => {
    const e = one(send("attack"), { menu });
    expect(e.choose("k", 99)).toEqual([]);
    expect(e.choose("k", -1)).toEqual([]);
    expect(e.choose("k", 2)).toEqual([]);
    expect(e.choose("k", 3)).toEqual([]);
    expect(e.view("k")?.visited).toBe(false);
  });
  it("gives nothing for a choice on a disabled link or a covered spoiler", () => {
    expect(one(send("attack"), { disabled: true, menu }).choose("k", 0)).toEqual([]);
    expect(one(send("attack"), { spoiler: true, menu }).choose("k", 0)).toEqual([]);
  });
});

describe("LinkEngine: roles and Tab stops", () => {
  it.each<[string, LinkAction]>([
    ["send", send("look")],
    ["prompt", { kind: "prompt", text: "say " }],
    ["web", { kind: "web", url: "https://example.com/" }],
    ["mail", { kind: "mail", url: "mailto:a@example.com" }],
  ])("is a link for %s", (_, action) => {
    expect(one(action).view("k")).toMatchObject({ role: "link", tabStop: true });
  });
  it("is a button while covered, then what it is", () => {
    const e = one(send("look"), { spoiler: true });
    expect(e.view("k")).toMatchObject({ role: "button", tabStop: true });
    e.activate("k");
    expect(e.view("k")).toMatchObject({ role: "link", tabStop: true });
  });
  it("is a radio button for an exclusive selection", () => {
    expect(one(send("stance defensive"), { selection: radio("defensive") }).view("k")).toMatchObject({ role: "radio", checked: false, tabStop: true });
  });
  it("is a checkbox for a non-exclusive selection", () => {
    const e = one(local, { selection: { group: "recipe", value: "flour", exclusive: false, toggle: true, selected: true } });
    expect(e.view("k")).toMatchObject({ role: "checkbox", checked: true, tabStop: true });
  });
  it("gives checked only to a selection link", () => {
    expect(one(send("look")).view("k")).not.toHaveProperty("checked");
  });
  it("is a note, not a Tab stop, for a local: link with nothing to do", () => {
    expect(one(local, { tooltip: "It needs a silver key" }).view("k")).toMatchObject({ role: "note", tabStop: false });
  });
  it("is a note once a local: spoiler is revealed", () => {
    const e = one(local, { spoiler: true });
    expect(e.view("k")).toMatchObject({ role: "button", tabStop: true });
    e.activate("k");
    expect(e.view("k")).toMatchObject({ role: "note", tabStop: false });
  });
  it("is a Tab stop for a local: link with a menu", () => {
    const e = one(local, { menu: [{ kind: "item", label: "Look", action: send("look") }] });
    expect(e.view("k")).toMatchObject({ role: "button", tabStop: true, hasMenu: true });
  });
  it("is a Tab stop for a local: link with a selection", () => {
    expect(one(local, { selection: radio("x") }).view("k")).toMatchObject({ role: "radio", tabStop: true });
  });
  it.each(["conceal", "reveal-then-conceal"] as const)("is a Tab stop for a local: link a click hides (%s)", (action) => {
    expect(one(local, { visibility: { action, delay: 0, wholeline: false } }).view("k")).toMatchObject({ role: "button", tabStop: true });
  });
  it("is a note for a local: link that only reveals", () => {
    expect(one(local, { visibility: { action: "reveal", delay: 0, wholeline: false } }).view("k")).toMatchObject({ role: "note", tabStop: false });
  });
  it("reports disabled, hasMenu and hidden", () => {
    expect(one(send("look"), { disabled: true }).view("k")).toMatchObject({ disabled: true, hasMenu: false, hidden: false });
  });
});

describe("LinkEngine: tooltips", () => {
  const menu: LinkConfig["menu"] = [{ kind: "item", label: "Look", action: send("look") }];
  it("uses the game's tooltip", () => {
    expect(one(send("examine gate"), { tooltip: "Examine the iron gate" }).view("k")?.tooltip).toBe("Examine the iron gate");
  });
  it("describes the action when there is none", () => {
    expect(one(send("examine gate")).view("k")?.tooltip).toBe("Send: examine gate");
    expect(one({ kind: "web", url: "https://example.com/" }).view("k")?.tooltip).toBe("Open browser to: https://example.com/");
  });
  it("says a link has a menu", () => {
    expect(one(send("look"), { menu }).view("k")?.tooltip).toBe("Send: look. Right-click for menu");
  });
  it("says only that it has a menu when the first item is grayed out", () => {
    expect(one(send("look"), { menu: [{ kind: "item", label: "Gone", action: null }] }).view("k")?.tooltip).toBe("Right-click for menu");
  });
  it("says a local: link opens its menu on a click", () => {
    expect(one(local, { menu }).view("k")?.tooltip).toBe("Click for menu");
  });
  it("keeps the game's tooltip on a link with a menu", () => {
    expect(one(send("look"), { menu, tooltip: "The sword" }).view("k")?.tooltip).toBe("The sword");
  });
  it("says how to reveal a covered spoiler", () => {
    const e = one(send("look"), { spoiler: true });
    expect(e.view("k")?.tooltip).toBe("Click to reveal");
    e.activate("k");
    expect(e.view("k")?.tooltip).toBe("Send: look");
    expect(one(send("look"), { spoiler: true, tooltip: "A secret" }).view("k")?.tooltip).toBe("A secret");
  });
  it("gives a note with no tooltip none", () => {
    expect(one(local).view("k")?.tooltip).toBe("");
  });
  it("keeps markup and escapes a direction control", () => {
    expect(one(send("look"), { tooltip: "<b>bold</b>\u{202E}evil" }).view("k")?.tooltip).toBe("<b>bold</b>\\u{202E}evil");
  });
});

describe("LinkEngine: looks (reading 13)", () => {
  it("is the base style alone", () => {
    expect(one(send("look"), { style: { color: red, bold: true } }).view("k")?.look).toEqual({ color: red, bold: true });
  });
  it("is empty with no style", () => {
    expect(one(send("look")).view("k")?.look).toEqual({});
  });
  it("puts any-link over the base", () => {
    expect(one(send("look"), { style: { color: red, bold: true, states: { "any-link": { color: blue } } } }).view("k")?.look)
      .toEqual({ color: blue, bold: true });
  });
  it("puts hover over visited", () => {
    const e = one(send("look"), { style: { states: { hover: { color: red }, visited: { color: purple } } } });
    e.activate("k");
    expect(e.view("k", { hover: true })?.look).toEqual({ color: red });
    expect(e.view("k")?.look).toEqual({ color: purple });
  });
  it("puts disabled over hover", () => {
    const e = one(send("look"), { disabled: true, style: { states: { hover: { color: red }, disabled: { color: gray } } } });
    expect(e.view("k", { hover: true, active: true, focus: true })?.look).toEqual({ color: gray });
  });
  it("puts selected over visited", () => {
    const e = one(send("stance defensive"), { selection: radio("defensive"), style: { states: { selected: { color: green }, visited: { color: purple } } } });
    e.activate("k");
    expect(e.view("k")?.look).toEqual({ color: green });
  });
  it("applies link only while unvisited", () => {
    const e = one(send("look"), { style: { states: { link: { color: blue } } } });
    expect(e.view("k")?.look).toEqual({ color: blue });
    e.activate("k");
    expect(e.view("k")?.look).toEqual({});
  });
  it("falls from hover with no style to visited", () => {
    const e = one(send("look"), { style: { states: { visited: { color: purple } } } });
    e.activate("k");
    expect(e.view("k", { hover: true })?.look).toEqual({ color: purple });
  });
  it("keeps the base bold under a state that sets only a colour", () => {
    expect(one(send("look"), { style: { bold: true, states: { hover: { color: red } } } }).view("k", { hover: true })?.look)
      .toEqual({ bold: true, color: red });
  });
  it.each<[string, { active?: boolean; hover?: boolean; focusVisible?: boolean; focus?: boolean }]>([
    ["active", { active: true, hover: true, focusVisible: true, focus: true }],
    ["hover", { hover: true, focusVisible: true, focus: true }],
    ["focus-visible", { focusVisible: true, focus: true }],
    ["focus", { focus: true }],
  ])("follows the pointer states in priority (%s)", (state, pointer) => {
    const e = one(send("look"), {
      style: { states: { active: { color: red }, hover: { color: blue }, "focus-visible": { color: green }, focus: { color: purple } } },
    });
    const expected = { active: red, hover: blue, "focus-visible": green, focus: purple }[state];
    expect(e.view("k", pointer)?.look).toEqual({ color: expected });
  });
});

describe("LinkEngine: unknown and forgotten keys", () => {
  it("gives nothing and does not throw", () => {
    const e = one(send("look"), { menu: [{ kind: "item", label: "Look", action: send("look") }] });
    e.forget(["k"]);
    for (const key of ["k", "nope"]) {
      expect(e.activate(key)).toEqual([]);
      expect(e.openMenu(key)).toEqual([]);
      expect(e.menu(key)).toBeNull();
      expect(e.choose(key, 0)).toEqual([]);
      expect(e.view(key)).toBeNull();
    }
  });
  it("names only links it still holds after one of a radio group is forgotten", () => {
    const e = engine();
    e.seen("a", { action: send("stance offensive"), config: { selection: radio("offensive", { selected: true }) } }, 1);
    e.seen("b", { action: send("stance defensive"), config: { selection: radio("defensive") } }, 1);
    e.seen("c", { action: send("stance evasive"), config: { selection: radio("evasive") } }, 1);
    e.activate("b");
    e.forget(["b"]);
    const effects: LinkEffect[] = e.activate("c");
    expect(effects).toEqual([{ kind: "send", line: "stance evasive?selected=true" }, { kind: "redraw", keys: ["c"] }]);
    expect(e.view("a")?.checked).toBe(false);
  });
  it("keeps a link's state when it is seen again on more lines", () => {
    const e = one(send("look"));
    e.activate("k");
    expect(e.seen("k", { action: send("look") }, 2)).toEqual([]);
    expect(e.view("k")?.visited).toBe(true);
  });
});
