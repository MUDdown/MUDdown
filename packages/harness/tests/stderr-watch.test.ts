import { describe, it, expect } from "vitest";
import { StderrWatch } from "../src/stderr-watch.js";

const NOTICE_1 =
  "No OAuth/OIDC providers configured — players will connect as anonymous guests.";
const NOTICE_2 =
  "Set DISCORD_CLIENT_ID/SECRET, GITHUB_CLIENT_ID/SECRET, MICROSOFT_CLIENT_ID/SECRET, or GOOGLE_CLIENT_ID/SECRET to enable authentication.";

describe("StderrWatch", () => {
  it("splits chunks into lines across chunk boundaries", () => {
    const w = new StderrWatch();
    w.endBoot();
    w.push("a\nb");
    w.push("c\n");
    expect(w.takeUnexpected()).toEqual(["a", "bc"]);
  });

  it("exempts only the exact no-OAuth notice at boot", () => {
    const w = new StderrWatch();
    w.push(`${NOTICE_1}\n${NOTICE_2}\nFatal: x\n`);
    w.endBoot();
    expect(w.unexpectedBootLines()).toEqual(["Fatal: x"]);
  });

  it("ignores the exempt no-OAuth notices when they arrive after boot", () => {
    const w = new StderrWatch();
    w.endBoot();
    w.push(`${NOTICE_1}\n${NOTICE_2}\nboom\n`);
    expect(w.takeUnexpected()).toEqual(["boom"]);
  });

  it("removes lines matching a declared pattern", () => {
    const w = new StderrWatch();
    w.endBoot();
    w.expect(/rate-limit/);
    w.push("[rate-limit] throttled\nboom\n");
    expect(w.takeUnexpected()).toEqual(["boom"]);
  });

  it("ignores the g flag so a pattern matches every line", () => {
    const w = new StderrWatch();
    w.endBoot();
    w.expect(/boom/g);
    w.push("boom\nboom\nboom\n");
    expect(w.takeUnexpected()).toEqual([]);
  });

  it("takeUnexpected drains", () => {
    const w = new StderrWatch();
    w.endBoot();
    w.push("boom\n");
    expect(w.takeUnexpected()).toEqual(["boom"]);
    expect(w.takeUnexpected()).toEqual([]);
  });

  it("clearExpectations ends a declaration", () => {
    const w = new StderrWatch();
    w.endBoot();
    w.expect(/rate-limit/);
    w.clearExpectations();
    w.push("[rate-limit] throttled\n");
    expect(w.takeUnexpected()).toEqual(["[rate-limit] throttled"]);
  });
});
