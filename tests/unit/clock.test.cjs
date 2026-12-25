"use strict";

// --- Merged from clock-format.test.cjs ---
{
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const source = fs
  .readFileSync(path.join(ROOT, "mods/shared/clockFormat.js"), "utf8")
  .replace(BLANK_EXPORT_LIST, blank).replace(BLANK_EXPORT, blank);
const ctx = chrome47.createContext({});
vm.runInContext(source + "\n;globalThis.formatClock = formatClock;", ctx);
const formatClock = ctx.formatClock;

const at = (h, m, s = 0) => new Date(2026, 9, 31, h, m, s);

test("24-hour time pads hours and minutes", () => {
  assert.equal(formatClock(at(0, 5), "24h", false), "00:05");
  assert.equal(formatClock(at(14, 5), "24h", false), "14:05");
});

test("24-hour time can show seconds", () => {
  assert.equal(formatClock(at(14, 5, 9), "24h", true), "14:05:09");
});

test("12-hour with AM/PM: midnight and noon are 12, and PM is marked", () => {
  assert.equal(formatClock(at(0, 5), "12h", false), "12:05 AM");
  assert.equal(formatClock(at(12, 0), "12h", false), "12:00 PM");
  assert.equal(formatClock(at(13, 30), "12h", false), "1:30 PM");
  assert.equal(formatClock(at(9, 15), "12h", false), "9:15 AM");
});

test("12-hour without AM/PM has no suffix and no leading zero", () => {
  assert.equal(formatClock(at(13, 30), "12hNoAmPm", false), "1:30");
  assert.equal(formatClock(at(0, 5), "12hNoAmPm", false), "12:05");
  assert.equal(formatClock(at(9, 15, 7), "12hNoAmPm", true), "9:15:07");
});
}

// --- Merged from clock-route.test.cjs ---
{
// The clock hides only for real playback on the watch page. A preview that plays in a
// browse tile must not hide it, and leaving the watch page must bring it back at once.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { blankSyntax } = require("../support/module-source.cjs");

const ROOT = path.join(__dirname, "..", "..");
const SOURCE = blankSyntax(fs.readFileSync(path.join(ROOT, "mods/shared/scheduler.js"), "utf8")) + "\n" + blankSyntax(fs.readFileSync(path.join(ROOT, "mods/shared/eventBus.js"), "utf8")) + "\n" + blankSyntax(fs.readFileSync(path.join(ROOT, "mods/shared/styleManager.js"), "utf8")) + "\nvar removeManagedStyle = removeStyle;\n" + blankSyntax(fs.readFileSync(path.join(ROOT, "mods/features/clock.js"), "utf8")) + "\n;initClock();";

function makeWorld({ hash, config = {}, previewVideo, mainVideo }) {
  const body = {
    children: [],
    appendChild(n) {
      n.parentNode = this;
      this.children.push(n);
      return n;
    },
    removeChild(n) {
      this.children = this.children.filter((c) => c !== n);
      n.parentNode = null;
    },
  };
  const head = { appendChild() {} };
  const document = {
    body,
    head,
    documentElement: head,
    getElementById: (id) => body.children.find((c) => c.id === id) || null,
    createElement: () => ({ id: "", className: "", textContent: "", parentNode: null }),
    addEventListener() {},
  };
  const listeners = [];
  const win = {
    location: { hash },
    addEventListener(type, fn) {
      if (type === "hashchange") listeners.push(fn);
    },
  };
  const player = mainVideo ? { querySelector: () => mainVideo } : null;
  const cfg = { clockMode: "notPlaying", clockFormat: "24h", clockPosition: "topRight", clockShowSeconds: false, ...config };
  const mod = new Function(
    "configRead",
    "configChangeEmitter",
    "getCurrentPlayer",
    "getCurrentVideo",
    "formatClock",
    "document",
    "window",
    "setTimeout",
    "clearTimeout",
    SOURCE + "\nreturn { syncClock };",
  )(
    (key) => cfg[key],
    { addEventListener() {} },
    () => player,
    () => previewVideo || mainVideo || null,
    () => "12:00",
    document,
    win,
    () => 1,
    () => {},
  );
  const shown = () => body.children.some((c) => c.id === "axo-clock");
  return {
    mod,
    shown,
    setHash(h) {
      win.location.hash = h;
      listeners.forEach((fn) => fn());
    },
  };
}

const playing = { paused: false, ended: false };
const paused = { paused: true, ended: false };

test("a preview playing on a browse page does not hide the clock", () => {
  const w = makeWorld({ hash: "#/browse", previewVideo: playing });
  w.mod.syncClock();
  assert.equal(w.shown(), true);
});

test("the main video playing on the watch page hides the clock", () => {
  const w = makeWorld({ hash: "#/watch?v=abc", mainVideo: playing });
  w.mod.syncClock();
  assert.equal(w.shown(), false);
});

test("a paused video on the watch page shows the clock", () => {
  const w = makeWorld({ hash: "#/watch?v=abc", mainVideo: paused });
  w.mod.syncClock();
  assert.equal(w.shown(), true);
});

test("the player's own video is used, not the first <video> in the page (a preview)", () => {
  const w = makeWorld({ hash: "#/watch?v=abc", previewVideo: playing, mainVideo: paused });
  w.mod.syncClock();
  assert.equal(w.shown(), true, "the paused main video decides, not the playing preview");
});

test("leaving the watch page brings the clock back without waiting for a media event", () => {
  const w = makeWorld({ hash: "#/watch?v=abc", mainVideo: playing });
  w.mod.syncClock();
  assert.equal(w.shown(), false);
  w.setHash("#/browse");
  assert.equal(w.shown(), true);
});
}
