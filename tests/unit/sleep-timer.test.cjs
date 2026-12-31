// The sleep timer, its picker and its end screen, run together from the real files.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");
const { blankSyntax } = require("../support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const FILES = [
  "mods/shared/featureDeps.js",
  "mods/shared/clockFormat.js",
  "mods/features/sleepTimer/dialog.js",
  "mods/features/sleepTimer.js",
  "mods/features/sleepTimer/picker.js",
];
const MIN = 60000;

function element(tag) {
  return {
    tagName: tag.toUpperCase(), style: {}, children: [], parentNode: null, textContent: "",
    setAttribute() {},
    appendChild(el) { el.parentNode = this; this.children.push(el); return el; },
    removeChild(el) { this.children.splice(this.children.indexOf(el), 1); el.parentNode = null; },
  };
}

function harness({ config = {}, storage = {} } = {}) {
  const h = { now: 1e12, timers: [], toasts: [], commands: [], writes: {}, handler: null, storage, listeners: {} };
  const video = {
    tagName: "VIDEO", paused: false, ended: false, autoplay: true, removeAttribute() {},
    pause() { this.paused = true; }, play() { this.paused = false; },
  };
  const body = element("body");
  const document = {
    body, createElement: element,
    addEventListener(type, fn) { (h.listeners[type] = h.listeners[type] || []).push(fn); },
    removeEventListener(type, fn) { h.listeners[type] = (h.listeners[type] || []).filter((x) => x !== fn); },
  };
  const window = {
    document,
    sessionStorage: {
      getItem: (k) => (k in storage ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v); },
      removeItem: (k) => { delete storage[k]; },
    },
  };
  const ctx = chrome47.createContext({
    console, window, document,
    KEY_PRIORITIES: { MODAL: 10 },
    registerKeyHandler: (o) => { h.handler = o.handler; return () => { if (h.handler === o.handler) h.handler = null; }; },
    debugLog() {},
    configRead: (k) => config[k],
    configWrite: (k, v) => { h.writes[k] = v; },
    getCurrentVideo: () => video,
    isWatchPageActive: () => true,
    tryDispatchNativeCommand: (c) => { h.commands.push(c); return { dispatched: true }; },
    showToast: (title, text) => h.toasts.push(text),
    t: (key, fallback) => fallback,
    setTimeout: (fn, ms) => { const id = {}; h.timers.push({ id, at: h.now + ms, fn }); return id; },
    clearTimeout: (id) => { h.timers = h.timers.filter((x) => x.id !== id); },
    scheduleInterval: () => () => {},
  });
  for (const file of FILES) {
    vm.runInContext(blankSyntax(fs.readFileSync(path.join(ROOT, file), "utf8")), ctx, { filename: path.join(ROOT, file) });
  }
  const api = vm.runInContext(
    "({ initSleepTimer, destroySleepTimer, setSleepTimer, cycleSleepTimer, getSleepTimerState, getSleepTimerLabel, showSleepTimerPicker })", ctx);
  const deps = { now: () => h.now };
  api.initSleepTimer(deps);
  return Object.assign(h, {
    api, video, deps,
    // Time passes and due timers run in order.
    advance(ms) {
      const end = h.now + ms;
      for (;;) {
        const next = h.timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        h.timers.splice(h.timers.indexOf(next), 1);
        h.now = next.at;
        next.fn();
      }
      h.now = end;
    },
    key(keyCode, extra) { h.now += 1000; return h.handler(Object.assign({ keyCode }, extra)); },
    dialog: () => body.children[0] || null,
    texts() {
      const out = [];
      (function walk(el) { if (el.textContent) out.push(el.textContent); el.children.forEach(walk); })(body);
      return out;
    },
  });
}
const UP = 38, DOWN = 40, LEFT = 37, RIGHT = 39, OK = 13, BACK = 10009, PLAY = 415;

test("accepts 10 minutes to 24 hours and nothing outside", () => {
  const h = harness();
  for (const bad of [9, 1441, 10.5, "x", -30]) assert.equal(h.api.setSleepTimer(bad), false, String(bad));
  assert.equal(h.api.setSleepTimer(1440), true);
  assert.equal(h.api.getSleepTimerLabel(), "24h 0m left");
  h.advance(1440 * MIN - 1);
  assert.equal(h.video.paused, false);
  h.advance(1);
  assert.equal(h.video.paused, true);
  assert.equal(h.api.getSleepTimerState().sleeping, true);
});

test("the remote button cycles the presets and goes on from a picked time", () => {
  const h = harness();
  const seen = [];
  for (let i = 0; i < 6; i++) seen.push(h.api.cycleSleepTimer());
  assert.deepEqual(seen, [15, 30, 60, 90, "endOfVideo", "off"]);
  assert.deepEqual(h.toasts, ["15 min", "30 min", "1 h", "1 h 30 min", "End of current video", "Off"]);
  h.api.setSleepTimer(40);
  assert.equal(h.api.cycleSleepTimer(), 60);
  h.api.setSleepTimer(300);
  assert.equal(h.api.cycleSleepTimer(), "endOfVideo");
});

test("the picker starts at the saved time, stops at both limits and saves the choice", () => {
  const h = harness({ config: { sleepTimerMinutes: 20 } });
  let changes = 0;
  h.api.showSleepTimerPicker(() => { changes++; });
  assert.ok(h.texts().includes("20 min"));
  h.key(DOWN); h.key(DOWN); h.key(DOWN);
  assert.ok(h.texts().includes("10 min"));
  for (let i = 0; i < 200; i++) h.key(UP, { repeat: true });
  assert.ok(h.texts().includes("24 h"));
  h.key(OK, { repeat: true });
  assert.ok(h.dialog(), "a held OK must not choose");
  h.key(OK);
  assert.equal(h.dialog(), null);
  assert.equal(h.api.getSleepTimerState().mode, 1440);
  assert.equal(h.writes.sleepTimerMinutes, 1440);
  assert.deepEqual(h.toasts, [], "a picked time shows in the menu, not in a toast");
  assert.equal(changes, 1);
});

test("the picker offers end of video, turns a running timer off, and Back changes nothing", () => {
  const h = harness();
  h.api.showSleepTimerPicker();
  assert.ok(!h.texts().includes("Turn off"));
  h.key(RIGHT); h.key(OK);
  assert.equal(h.api.getSleepTimerState().mode, "endOfVideo");
  assert.equal(h.writes.sleepTimerMinutes, undefined);
  h.api.showSleepTimerPicker(() => assert.fail("Back is no change"));
  h.key(BACK);
  assert.equal(h.dialog(), null);
  assert.equal(h.api.getSleepTimerState().mode, "endOfVideo");
  h.api.showSleepTimerPicker();
  h.key(RIGHT); h.key(RIGHT); h.key(OK);
  assert.equal(h.api.getSleepTimerState().active, false);
});

test("end screen: keeps the video stopped, then Keep watching, Back or Play resume it", () => {
  for (const code of [OK, BACK, PLAY]) {
    const h = harness();
    h.api.setSleepTimer(10);
    h.advance(10 * MIN);
    assert.ok(h.texts().includes("Keep watching"));
    h.video.play();
    h.listeners.play.slice().forEach((fn) => fn({ target: h.video }));
    assert.equal(h.video.paused, true, "autoplay behind the end screen");
    h.key(code);
    assert.equal(h.dialog(), null);
    assert.equal(h.video.paused, false);
    assert.equal(h.listeners.play.length, 0);
  }
});

test("end screen: a video that was paused stays paused, an early OK is ignored", () => {
  const h = harness();
  h.video.paused = true;
  h.api.setSleepTimer(10);
  h.advance(10 * MIN);
  h.handler({ keyCode: OK });
  assert.equal(h.key(447), false, "volume reaches the TV");
  assert.ok(h.dialog(), "a press right as the screen opens must not choose");
  h.key(OK);
  assert.equal(h.dialog(), null);
  assert.equal(h.video.paused, true);
});

test("end screen: Leave YouTube exits; the exit option skips the question", () => {
  const h = harness();
  h.api.setSleepTimer(10);
  h.advance(10 * MIN);
  h.key(RIGHT); h.key(LEFT); h.key(RIGHT); h.key(OK);
  assert.equal(h.commands[0].signalAction.signal, "EXIT_APP");

  const exit = harness({ config: { sleepTimerExitApp: true } });
  exit.api.setSleepTimer(10);
  exit.advance(10 * MIN);
  assert.equal(exit.commands[0].signalAction.signal, "EXIT_APP");
  assert.equal(exit.dialog(), null);
});

test("end of video: asks at the end and does not restart the ended video", () => {
  const h = harness();
  h.api.setSleepTimer("endOfVideo");
  let stopped = 0;
  h.listeners.ended[0]({ target: h.video, stopImmediatePropagation() { stopped++; } });
  assert.equal(stopped, 1);
  assert.ok(h.texts().includes("Leave YouTube"));
  h.key(OK);
  assert.equal(h.video.paused, true);
});

test("a timer that ran out while the TV slept is dropped, not shown the next day", () => {
  const h = harness();
  h.api.setSleepTimer(30);
  h.now += 9 * 60 * MIN; // timeouts stood still
  h.timers.splice(0)[0].fn();
  assert.equal(h.video.paused, false);
  assert.equal(h.dialog(), null);
  assert.equal(h.api.getSleepTimerState().active, false);
});

test("a running timer survives a page reload and is forgotten once off", () => {
  const storage = {};
  const first = harness({ storage });
  first.api.setSleepTimer(120);
  const second = harness({ storage });
  assert.equal(second.api.getSleepTimerState().mode, 120);
  assert.deepEqual(second.toasts, []);
  second.advance(120 * MIN);
  assert.ok(second.texts().includes("Keep watching"));
  assert.deepEqual(storage, {});
  assert.equal(harness({ storage: { "axotube:sleepTimer": "{broken" } }).api.getSleepTimerState().active, false);
});

test("the service passes the phone's choice on and never answers with an outdated timer", (t) => {
  const { createCommandStore, normalizeCommand } = require("../../service/routes/commands.js");
  t.mock.timers.enable({ apis: ["Date"], now: 1e12 });
  for (const mode of [9, 1441, 10.5, "30", null, undefined]) assert.equal(normalizeCommand({ action: "sleepTimer", mode }), null);
  const s = createCommandStore();
  const answer = () => s.requestSleepTimer().sleepTimer;

  assert.equal(s.sleepTimerWanted(), false, "no cost until a phone asks");
  assert.equal(answer(), null);
  assert.equal(s.sleepTimerWanted(), true);
  assert.equal(s.setSleepTimer({ mode: "off", expiresAt: null }), true);
  assert.deepEqual(answer(), { mode: "off", remainingMs: null });
  assert.equal(s.sleepTimerWanted(), false);

  const item = s.enqueue(normalizeCommand({ action: "sleepTimer", mode: 90 }));
  assert.equal(answer(), null, "the old state is gone");
  assert.equal(s.sleepTimerWanted(), false, "not asked before the command ran");
  s.setSleepTimer({ mode: "off", expiresAt: null });
  assert.equal(answer(), null, "an answer from before the command is dropped");
  assert.equal(s.ack(item.id).ok, true);
  s.setSleepTimer({ mode: 90, expiresAt: Date.now() + 90 * MIN });
  t.mock.timers.setTime(Date.now() + 5000);
  assert.deepEqual(answer(), { mode: 90, remainingMs: 90 * MIN - 5000 });
  t.mock.timers.setTime(Date.now() + 15000);
  assert.equal(answer(), null, "an older answer is asked for again");

  for (const bad of [null, {}, { mode: 5, expiresAt: 1 }, { mode: 30, expiresAt: null }]) assert.equal(s.setSleepTimer(bad), false);
  s.enqueue({ action: "sleepTimer", mode: 30 });
  s.enqueue({ action: "search", query: "x" });
  t.mock.timers.setTime(Date.now() + 40000);
  assert.equal(s.peek().command.action, "search", "a timer YouTube did not take in time is dropped");
});
