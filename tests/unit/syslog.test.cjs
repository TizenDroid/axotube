// Opt-in syslog: service/syslog.js against a real UDP socket on localhost, and the
// page relay (mods/features/syslogRelay.js) against a fake console and fetch.
const test = require("node:test");
const assert = require("node:assert/strict");
const dgram = require("node:dgram");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");
const { createSyslog, formatFrame, normalizeTarget, DEFAULT_PORT } = require("../../service/syslog.js");

function receiver() {
  return new Promise((resolve) => {
    const sock = dgram.createSocket("udp4");
    const messages = [];
    const waiters = [];
    sock.on("message", (buf) => {
      messages.push(buf.toString("utf8"));
      while (waiters.length && waiters[0].count <= messages.length) waiters.shift().resolve(messages.slice());
    });
    sock.bind(0, "127.0.0.1", () => {
      resolve({
        port: sock.address().port,
        messages,
        waitFor(count) {
          if (messages.length >= count) return Promise.resolve(messages.slice());
          return new Promise((res, rej) => {
            waiters.push({ count, resolve: res });
            setTimeout(() => rej(new Error("only " + messages.length + " datagrams arrived")), 2000);
          });
        },
        close() {
          sock.close();
        },
      });
    });
  });
}

test("normalizeTarget: off unless enabled with a plain host; bad ports fall back to 514", () => {
  assert.equal(normalizeTarget({ syslogEnabled: false, syslogHost: "10.0.0.1" }), null);
  assert.equal(normalizeTarget({ syslogEnabled: true, syslogHost: "" }), null);
  assert.equal(normalizeTarget({ syslogEnabled: true, syslogHost: "udp://10.0.0.1:514" }), null);
  assert.equal(normalizeTarget({ syslogEnabled: true, syslogHost: "10.0.0.1 x" }), null);
  assert.deepEqual(normalizeTarget({ syslogEnabled: true, syslogHost: " 10.0.0.1 ", syslogPort: 5140 }), { host: "10.0.0.1", port: 5140 });
  assert.deepEqual(normalizeTarget({ syslogEnabled: true, syslogHost: "nas.local", syslogPort: 0 }), { host: "nas.local", port: DEFAULT_PORT });
});

test("formatFrame: RFC 5424 header, local0 severities, one line, capped length", () => {
  const frame = formatFrame({ level: "error", source: "page", message: "a\nb" }, "192.168.1.5");
  assert.match(frame, /^<131>1 \d{4}-\d\d-\d\dT[^ ]+Z 192\.168\.1\.5 AxoTube - page - a b$/);
  assert.match(formatFrame({ level: "log", message: "x" }, "h"), /^<134>1 /);
  assert.match(formatFrame({ level: "warn", message: "x" }, "h"), /^<132>1 /);
  assert.match(formatFrame({ level: "log", message: "x" }, " Living room TV "), /Z Living-room-TV AxoTube /);
  const long = formatFrame({ level: "info", message: "y".repeat(5000) }, "h");
  assert.ok(long.length < 1100, "long lines are cut");
});

test("syslog on: console lines and sent entries arrive as datagrams; off restores the console", async () => {
  const rx = await receiver();
  const before = console.log;
  const s = createSyslog({ getHostname: () => "tv-test" });
  try {
    assert.equal(s.configure({ syslogEnabled: true, syslogHost: "127.0.0.1", syslogPort: rx.port }), true);
    assert.notEqual(console.log, before, "console is hooked while on");
    console.log("[AxoTube:test] hello %s", "world");
    s.send({ level: "warn", source: "page", message: "from the page" });
    const got = await rx.waitFor(3);
    assert.match(got[0], /syslog on: sending to 127\.0\.0\.1:/);
    assert.ok(got.some((m) => / tv-test AxoTube - service - \[AxoTube:test\] hello world$/.test(m)), got.join("\n"));
    assert.ok(got.some((m) => /^<132>1 .* page - from the page$/.test(m)), got.join("\n"));
    assert.equal(s.status().enabled, true);

    assert.equal(s.configure({ syslogEnabled: false, syslogHost: "127.0.0.1" }), false);
    assert.equal(console.log, before, "console restored when off");
    assert.equal(s.send({ level: "info", message: "ignored" }), false);
  } finally {
    s.stop();
    rx.close();
  }
});

test("an unreachable receiver never throws into the caller", () => {
  const s = createSyslog({});
  try {
    s.configure({ syslogEnabled: true, syslogHost: "203.0.113.1", syslogPort: 9 });
    assert.doesNotThrow(() => console.warn("[AxoTube:test] still fine"));
  } finally {
    s.stop();
  }
});

// The page relay is an ES module; load it into a sandbox with fakes for its imports.
function loadRelay() {
  const src = fs
    .readFileSync(path.join(ROOT, "mods", "features", "syslogRelay.js"), "utf8")
    .replace(/^import .*$/gm, "")
    .replace(/^export function /gm, "function ");
  const posts = [];
  const calls = [];
  const fakeConsole = {};
  for (const m of ["log", "info", "debug", "warn", "error"]) fakeConsole[m] = (...args) => calls.push([m, args]);
  let tick = null;
  const sandbox = {
    console: fakeConsole,
    getServiceUrl: () => null,
    nativeJSONStringify: JSON.stringify,
    fetchWithTimeout: (url, opts) => {
      posts.push({ url, body: JSON.parse(opts.body) });
      return Promise.resolve({ ok: true });
    },
    scheduleInterval: (ms, fn) => {
      tick = fn;
      return () => {
        tick = null;
      };
    },
    Error,
    Object,
    String,
  };
  vm.runInNewContext(src + "\nthis.api = { initSyslogRelay, destroySyslogRelay };", sandbox);
  return { api: sandbox.api, console: fakeConsole, posts, calls, flush: () => tick && tick() };
}

test("page relay: sends AxoTube lines and all warnings/errors, skips YouTube's plain logs, and unhooks", async () => {
  const r = loadRelay();
  const originalLog = r.console.log;
  r.api.initSyslogRelay();
  r.console.log("[AxoTube] player ready", { q: 1080 });
  r.console.log("yt noise");
  r.console.error(new Error("boom"));
  assert.equal(r.calls.length, 3, "the console still prints everything");
  r.flush();
  await Promise.resolve();
  assert.equal(r.posts.length, 1);
  assert.equal(r.posts[0].url, "http://127.0.0.1:8090/api/log");
  const msgs = r.posts[0].body.lines.map((l) => l.level + " " + l.message);
  assert.deepEqual(msgs, [
    "info [AxoTube:syslog] page logs are sent to syslog",
    'log [AxoTube] player ready {"q":1080}',
    "error Error: boom",
  ]);

  r.api.destroySyslogRelay();
  assert.equal(r.console.log, originalLog, "console restored");
  r.console.warn("[AxoTube] after off");
  r.flush();
  assert.equal(r.posts.length, 1, "nothing is sent once it is off");
});

test("page relay: hooks again when the page replaces the console, without double lines", async () => {
  const r = loadRelay();
  r.api.initSyslogRelay();
  const ours = r.console.log;
  r.console.log = (...args) => ours(...args); // still calls our wrapper
  r.console.info = () => {}; // drops everything
  r.flush();
  await Promise.resolve();
  await Promise.resolve();
  r.console.log("[AxoTube] one");
  r.console.info("[AxoTube] two");
  await new Promise((resolve) => setImmediate(resolve));
  r.flush();
  await new Promise((resolve) => setImmediate(resolve));
  const msgs = r.posts.flatMap((p) => p.body.lines.map((l) => l.message));
  assert.ok(msgs.some((m) => /replaced the console/.test(m)), msgs.join("\n"));
  assert.equal(msgs.filter((m) => m === "[AxoTube] one").length, 1);
  assert.equal(msgs.filter((m) => m === "[AxoTube] two").length, 1);
});
