const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
"use strict";
// The shim is ESM source. Strip the export keywords and run it in a VM with a
// fake window, so the real code is what gets tested.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.join(__dirname, "..", "..");
const hostProtocol = JSON.parse(fs.readFileSync(path.join(ROOT, "shared/host-protocol.json"), "utf8"));
const src = fs.readFileSync(path.join(ROOT, "mods/features/corsShim.js"), "utf8")
  .replace(BLANK_IMPORT, blank)
  .replace(BLANK_EXPORT_LIST, blank)
  .replace(BLANK_EXPORT, blank);

function makeWindow(origin) {
  const base = origin + "/watch";
  const win = {
    location: { origin, hostname: new URL(origin).hostname },
    document: {
      createElement() {
        const a = {};
        Object.defineProperty(a, "href", {
          set(v) { this._h = new URL(String(v), base).href; },
          get() { return this._h; },
        });
        return a;
      },
    },
    fetchCalls: [],
    xhrOpened: [],
  };
  win.fetch = function (input, init) { win.fetchCalls.push({ input, init }); return "resp"; };
  win.Request = function (url, init) { this.url = url; this.method = init.method; this.headers = init.headers; this.credentials = init.credentials; };
  win.XMLHttpRequest = function () {};
  win.XMLHttpRequest.prototype.open = function () { win.xhrOpened.push(Array.from(arguments)); return "xhr"; };
  return win;
}

function load(origin) {
  const win = makeWindow(origin);
  const sandbox = {
    window: win, URL, Array, String, RegExp, Object, Error, win,
    exactCorsHosts: hostProtocol.exactCorsHosts,
    cookieCorsHosts: hostProtocol.cookieCorsHosts,
  };
  chrome47.createContext(sandbox);
  vm.runInContext(src + "\n;installCorsShim(win);", sandbox);
  return { win, sandbox };
}

test("rewrites allowlisted https hosts from a localhost page", () => {
  const { win } = load("http://localhost:8081");
  win.fetch("https://www.gstatic.com/youtube/img/icons/web/a.svg");
  assert.strictEqual(win.fetchCalls[0].input, "http://localhost:8081/cors-bypass/https://www.gstatic.com/youtube/img/icons/web/a.svg");
});

test("rewrites youtube.com, googlevideo and yt3 hosts", () => {
  const { win } = load("http://127.0.0.1:8081");
  win.fetch("https://youtube.com/");
  win.fetch("https://rr3---sn-abc.googlevideo.com/videoplayback?x=1");
  win.fetch("https://yt3.ggpht.com/a.jpg");
  assert.strictEqual(win.fetchCalls[0].input, "http://127.0.0.1:8081/cors-bypass/https://youtube.com/");
  assert.match(win.fetchCalls[1].input, /^http:\/\/127\.0\.0\.1:8081\/cors-bypass\/https:\/\/rr3---sn-abc\.googlevideo\.com\/videoplayback\?x=1$/);
  assert.strictEqual(win.fetchCalls[2].input, "http://127.0.0.1:8081/cors-bypass/https://yt3.ggpht.com/a.jpg");
});

test("leaves other hosts and non-https targets alone", () => {
  const { win } = load("http://localhost:8081");
  win.fetch("https://www.google.com/x");
  win.fetch("https://evil.example.com/gstatic.com");
  win.fetch("http://evil.example.com/plain");
  win.fetch("/relative/path");
  assert.deepStrictEqual(win.fetchCalls.map((c) => c.input), [
    "https://www.google.com/x",
    "https://evil.example.com/gstatic.com",
    "http://evil.example.com/plain",
    "/relative/path",
  ]);
});

test("upgrades http targets on allowlisted hosts and sends them through the proxy", () => {
  const { win } = load("http://localhost:8081");
  win.fetch("http://www.youtube.com/api/stats/watchtime?ver=2");
  win.fetch("http://www.gstatic.com/plain");
  assert.deepStrictEqual(win.fetchCalls.map((c) => c.input), [
    "http://localhost:8081/cors-bypass/https://www.youtube.com/api/stats/watchtime?ver=2",
    "http://localhost:8081/cors-bypass/https://www.gstatic.com/plain",
  ]);
});

test("an explicit :80 on an upgraded http target is dropped", () => {
  const { win } = load("http://localhost:8081");
  win.fetch("http://www.youtube.com:80/api/x");
  assert.equal(win.fetchCalls[0].input, "http://localhost:8081/cors-bypass/https://www.youtube.com/api/x");
});

test("upgrades http XHR targets the same way", () => {
  const { win } = load("http://localhost:8081");
  const xhr = new win.XMLHttpRequest();
  xhr.open("POST", "http://www.youtube.com/api/stats/watchtime");
  assert.deepStrictEqual(win.xhrOpened[0], ["POST", "http://localhost:8081/cors-bypass/https://www.youtube.com/api/stats/watchtime"]);
});

test("does nothing when the page is not served from localhost", () => {
  const { win } = load("https://www.youtube.com");
  win.fetch("https://www.gstatic.com/x.svg");
  assert.strictEqual(win.fetchCalls[0].input, "https://www.gstatic.com/x.svg");
});

test("does not double-wrap a URL that is already proxied", () => {
  const { win } = load("http://localhost:8081");
  win.fetch("http://localhost:8081/cors-bypass/https://www.gstatic.com/x.svg");
  assert.strictEqual(win.fetchCalls[0].input, "http://localhost:8081/cors-bypass/https://www.gstatic.com/x.svg");
});

test("rewrites a GET Request object and drops cookies", () => {
  const { win } = load("http://localhost:8081");
  win.fetch({ url: "https://www.gstatic.com/x.json", method: "GET", headers: { a: "b" } }, { mode: "cors" });
  const req = win.fetchCalls[0].input;
  assert.strictEqual(req.url, "http://localhost:8081/cors-bypass/https://www.gstatic.com/x.json");
  assert.strictEqual(req.credentials, "omit");
  assert.deepStrictEqual(win.fetchCalls[0].init, { mode: "cors" });
});

test("a GET Request for a YouTube cookie host keeps the session cookies (same-origin to localhost)", () => {
  const { win } = load("http://localhost:8081");
  win.fetch({ url: "https://s.youtube.com/api/stats/watchtime?ver=2", method: "GET", headers: { a: "b" } }, { mode: "cors" });
  const req = win.fetchCalls[0].input;
  assert.strictEqual(req.url, "http://localhost:8081/cors-bypass/https://s.youtube.com/api/stats/watchtime?ver=2");
  assert.strictEqual(req.credentials, "same-origin");
});

test("the browser cookie hosts match the proxy's cookie hosts", () => {
  const authHeaders = require(path.join(ROOT, "service/proxy/authHeaders.js"));
  const proxyHosts = Object.keys(authHeaders.COOKIE_CORS_HOSTS).filter((k) => authHeaders.COOKIE_CORS_HOSTS[k]).sort();
  const { sandbox } = load("http://localhost:8081");
  const shimHosts = Object.keys(sandbox.COOKIE_SHIM_HOSTS).filter((k) => sandbox.COOKIE_SHIM_HOSTS[k]).sort();
  assert.deepStrictEqual(shimHosts, proxyHosts);
  assert.deepStrictEqual(shimHosts, [...hostProtocol.cookieCorsHosts].sort());
});

test("rewrites a POST Request built with the page's Request constructor, body included", () => {
  const { win } = load("http://localhost:8081");
  const req = new win.Request("https://rr1---sn-abc.googlevideo.com/videoplayback?rn=5", {
    method: "POST",
    body: "seek",
    headers: { "content-type": "application/octet-stream" },
    credentials: "include",
  });
  assert.strictEqual(req.url, "http://localhost:8081/cors-bypass/https://rr1---sn-abc.googlevideo.com/videoplayback?rn=5");
  assert.strictEqual(req.method, "POST");
  assert.strictEqual(req.credentials, "include");
  assert.ok(req instanceof win.Request);
  win.fetch(req);
  assert.strictEqual(win.fetchCalls[0].input, req);
});

test("a POST built on a non-allowlisted host is left on its own URL", () => {
  const { win } = load("http://localhost:8081");
  const req = new win.Request("https://example.com/upload", { method: "POST", body: "x" });
  assert.strictEqual(req.url, "https://example.com/upload");
});

test("leaves a POST Request object built outside the shim on its original URL", () => {
  const { win } = load("http://localhost:8081");
  const post = { url: "https://www.youtube.com/api/x", method: "POST" };
  win.fetch(post);
  assert.strictEqual(win.fetchCalls[0].input, post);
});

test("rewrites XHR open and passes the other arguments through", () => {
  const { win } = load("http://localhost:8081");
  const xhr = new win.XMLHttpRequest();
  xhr.open("GET", "https://www.gstatic.com/lottie.json", true);
  assert.deepStrictEqual(win.xhrOpened[0], ["GET", "http://localhost:8081/cors-bypass/https://www.gstatic.com/lottie.json", true]);
});

test("installs once per window", () => {
  const { win, sandbox } = load("http://localhost:8081");
  const before = win.fetch;
  vm.runInContext(src + "\n;installCorsShim(win);", sandbox);
  assert.strictEqual(win.fetch, before);
});

test("host list matches the proxy allowlist", () => {
  const authHeaders = require(path.join(ROOT, "service/proxy/authHeaders.js"));
  const proxyHosts = Object.keys(authHeaders.EXACT_CORS_HOSTS).filter((k) => authHeaders.EXACT_CORS_HOSTS[k]).sort();
  const { sandbox } = load("http://localhost:8081");
  const shimHosts = Object.keys(sandbox.SHIM_HOSTS).filter((k) => sandbox.SHIM_HOSTS[k]).sort();
  assert.deepStrictEqual(shimHosts, proxyHosts);
  assert.deepStrictEqual(shimHosts, [...hostProtocol.exactCorsHosts].sort());
});
