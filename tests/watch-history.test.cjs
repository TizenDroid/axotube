"use strict";
// Regression tests for YouTube watch-history preservation across telemetry rules,
// corsShim transport (sendBeacon, fetch credentials, Image.src), and proxy.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blank, blankSyntax, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");
const chrome47 = require("./support/chrome47.cjs");

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

// ---- 1. Telemetry endpoint rules -----------------------------------------------------------

const { shouldBlockRequestUrl, AD_TELEMETRY_PATHS, VIEW_STATS_PATHS, EVENT_LOG_PATHS } = new Function(
  blankSyntax(read("mods/features/telemetry/endpoints.js")) +
    "\nreturn { shouldBlockRequestUrl, AD_TELEMETRY_PATHS, VIEW_STATS_PATHS, EVENT_LOG_PATHS };",
)();

test("watch-history endpoints (/api/stats/watchtime, /api/stats/playback, /ptracking) are never blocked under any flag combination", () => {
  const protectedUrls = [
    "https://s.youtube.com/api/stats/watchtime?ver=2&docid=abc",
    "https://www.youtube.com/api/stats/watchtime?ver=2&docid=abc",
    "https://s.youtube.com/api/stats/playback?ver=2&docid=abc",
    "https://www.youtube.com/api/stats/playback?ver=2&docid=abc",
    "https://www.youtube.com/ptracking?html5=1&video_id=abc",
    "https://s.youtube.com/ptracking?html5=1&video_id=abc",
  ];
  const bools = [false, true];
  for (const ads of bools) {
    for (const viewStats of bools) {
      for (const eventLogging of bools) {
        const flags = { ads, viewStats, eventLogging };
        for (const url of protectedUrls) {
          assert.equal(
            shouldBlockRequestUrl(url, flags),
            false,
            `expected ${url} to stay unblocked with flags=${JSON.stringify(flags)}`,
          );
        }
      }
    }
  }
  assert.deepEqual(AD_TELEMETRY_PATHS, ["/pagead/", "/eligibility_check"]);
  assert.deepEqual(VIEW_STATS_PATHS, ["/api/stats/qoe", "/api/stats/atr"]);
  assert.deepEqual(EVENT_LOG_PATHS, ["/youtubei/v1/log_event"]);
});

test("non-history telemetry endpoints remain blocked according to their flags", () => {
  const allOn = { ads: true, viewStats: true, eventLogging: true };
  assert.equal(shouldBlockRequestUrl("https://www.youtube.com/pagead/interaction", allOn), true);
  assert.equal(shouldBlockRequestUrl("https://www.youtube.com/eligibility_check", allOn), true);
  assert.equal(shouldBlockRequestUrl("https://www.youtube.com/api/stats/qoe?ver=2", allOn), true);
  assert.equal(shouldBlockRequestUrl("https://www.youtube.com/api/stats/atr?ver=2", allOn), true);
  assert.equal(shouldBlockRequestUrl("https://www.youtube.com/youtubei/v1/log_event", allOn), true);

  assert.equal(shouldBlockRequestUrl("https://www.youtube.com/api/stats/qoe?ver=2", { ads: true, viewStats: false, eventLogging: true }), false);
  assert.equal(shouldBlockRequestUrl("https://www.youtube.com/api/stats/atr?ver=2", { ads: true, viewStats: false, eventLogging: true }), false);
  assert.equal(shouldBlockRequestUrl("https://www.youtube.com/youtubei/v1/log_event", { ads: true, viewStats: true, eventLogging: false }), false);
});

// ---- 2. corsShim transport (sendBeacon, fetch credentials, Image.src) ----------------------

const corsShimSrc = read("mods/features/corsShim.js")
  .replace(BLANK_EXPORT_LIST, blank)
  .replace(BLANK_EXPORT, blank);

function loadCorsShim(origin) {
  const base = origin + "/tv";
  const beaconCalls = [];
  const fetchCalls = [];
  const imgSrcWrites = [];

  function FakeHTMLImageElement() {}
  Object.defineProperty(FakeHTMLImageElement.prototype, "src", {
    configurable: true,
    enumerable: true,
    get() {
      return this._src || "";
    },
    set(v) {
      this._src = v;
      imgSrcWrites.push(v);
    },
  });

  const win = {
    location: { origin, hostname: new URL(origin).hostname },
    document: {
      createElement() {
        const a = {};
        Object.defineProperty(a, "href", {
          set(v) {
            this._h = new URL(String(v), base).href;
          },
          get() {
            return this._h;
          },
        });
        return a;
      },
    },
    navigator: {
      sendBeacon(url, data) {
        beaconCalls.push({ url, data });
        return true;
      },
    },
    HTMLImageElement: FakeHTMLImageElement,
    fetch(input, init) {
      fetchCalls.push({ input, init });
      return "resp";
    },
    Request(url, init) {
      this.url = url;
      this.method = init && init.method;
      this.headers = init && init.headers;
      this.credentials = init && init.credentials;
    },
    XMLHttpRequest: function () {},
  };
  win.XMLHttpRequest.prototype.open = function () {};

  const sandbox = { window: win, URL, Array, String, RegExp, Object, Error, win };
  chrome47.createContext(sandbox);
  vm.runInContext(corsShimSrc + "\n;installCorsShim(win);", sandbox);
  return { win, beaconCalls, fetchCalls, imgSrcWrites };
}

test("corsShim rewrites navigator.sendBeacon for watch-history hosts and leaves other hosts alone", () => {
  const { win, beaconCalls } = loadCorsShim("http://localhost:8081");
  assert.equal(win.navigator.sendBeacon("https://s.youtube.com/api/stats/watchtime?ver=2", "payload"), true);
  assert.equal(win.navigator.sendBeacon("https://www.youtube.com/api/stats/playback?ver=2", "p2"), true);
  assert.equal(win.navigator.sendBeacon("https://example.com/beacon", "p3"), true);

  assert.deepEqual(beaconCalls, [
    { url: "http://localhost:8081/cors-bypass/https://s.youtube.com/api/stats/watchtime?ver=2", data: "payload" },
    { url: "http://localhost:8081/cors-bypass/https://www.youtube.com/api/stats/playback?ver=2", data: "p2" },
    { url: "https://example.com/beacon", data: "p3" },
  ]);
});

test("corsShim sets credentials: 'same-origin' on string fetch() to cookie hosts when omitted or 'omit'", () => {
  const { win, fetchCalls } = loadCorsShim("http://localhost:8081");

  win.fetch("https://s.youtube.com/api/stats/watchtime?ver=2");
  const callerInit = { method: "GET", headers: { "x-test": "1" } };
  win.fetch("https://s.youtube.com/api/stats/playback?ver=2", callerInit);
  const omitInit = { method: "GET", credentials: "omit" };
  win.fetch("https://www.youtube.com/api/stats/watchtime?ver=2", omitInit);
  win.fetch("https://www.youtube.com/api/stats/watchtime?ver=2", { credentials: "include" });
  win.fetch("https://www.gstatic.com/youtube/img/icons/a.svg");

  assert.equal(fetchCalls[0].input, "http://localhost:8081/cors-bypass/https://s.youtube.com/api/stats/watchtime?ver=2");
  assert.equal(fetchCalls[0].init.credentials, "same-origin");

  assert.equal(fetchCalls[1].init.credentials, "same-origin");
  assert.equal(fetchCalls[1].init.method, "GET");
  assert.equal("credentials" in callerInit, false, "caller init object is not mutated");

  assert.equal(fetchCalls[2].init.credentials, "same-origin");
  assert.equal(omitInit.credentials, "omit", "caller omit init object is not mutated");

  assert.equal(fetchCalls[3].init.credentials, "include", "explicit include is preserved");
  assert.equal(fetchCalls[4].init, undefined, "non-cookie hosts keep original init");
});

test("corsShim rewrites HTMLImageElement.prototype.src only for /api/stats/ and /ptracking on cookie hosts on localhost", () => {
  const { win, imgSrcWrites } = loadCorsShim("http://localhost:8081");
  const img = new win.HTMLImageElement();

  img.src = "https://s.youtube.com/api/stats/watchtime?ver=2";
  img.src = "https://www.youtube.com/api/stats/playback?ver=2";
  img.src = "https://www.youtube.com/ptracking?html5=1&video_id=abc";
  img.src = "https://s.youtube.com/ptracking?html5=1";
  img.src = "https://s.youtube.com/other/pixel.gif";
  img.src = "https://www.gstatic.com/api/stats/ignore.gif";
  img.src = "https://www.gstatic.com/ptracking?ignore=1";
  img.src = "https://i.ytimg.com/vi/abc/hqdefault.jpg";

  assert.deepEqual(imgSrcWrites, [
    "http://localhost:8081/cors-bypass/https://s.youtube.com/api/stats/watchtime?ver=2",
    "http://localhost:8081/cors-bypass/https://www.youtube.com/api/stats/playback?ver=2",
    "http://localhost:8081/cors-bypass/https://www.youtube.com/ptracking?html5=1&video_id=abc",
    "http://localhost:8081/cors-bypass/https://s.youtube.com/ptracking?html5=1",
    "https://s.youtube.com/other/pixel.gif",
    "https://www.gstatic.com/api/stats/ignore.gif",
    "https://www.gstatic.com/ptracking?ignore=1",
    "https://i.ytimg.com/vi/abc/hqdefault.jpg",
  ]);

  const nonLocal = loadCorsShim("https://www.youtube.com");
  const img2 = new nonLocal.win.HTMLImageElement();
  img2.src = "https://s.youtube.com/api/stats/watchtime?ver=2";
  assert.deepEqual(nonLocal.imgSrcWrites, ["https://s.youtube.com/api/stats/watchtime?ver=2"]);
});

// ---- 3. proxy.js escaped s.youtube.com rewrite & Authorization + x-goog-authuser -----------

function loadProxyHelpers() {
  const code = read("service/proxy.js");
  const mapStart = code.indexOf("var COOKIE_CORS_HOSTS");
  const fnStart = code.indexOf("function buildUpstreamHeaders(");
  const fnEnd = code.indexOf("\n}\n", fnStart) + 3;
  const headerMod = new Function(
    code.slice(mapStart, fnEnd) +
      "\nreturn { build: buildUpstreamHeaders, remember: rememberYoutubeAuthorization };",
  )();

  const rwStart = code.indexOf("function rewriteTrustedText(text)");
  const rwEnd = code.indexOf("\n}\n", rwStart) + 3;
  const rewriteTrustedText = new Function("PORT", code.slice(rwStart, rwEnd) + "\nreturn rewriteTrustedText;")(8081);

  return { ...headerMod, rewriteTrustedText };
}

test("proxy.js rewrites JSON-escaped https:\\/\\/s.youtube.com URLs without doubling on a second pass", () => {
  const { rewriteTrustedText } = loadProxyHelpers();
  const input = '{"videostatsWatchtimeUrl":{"baseUrl":"https:\\/\\/s.youtube.com\\/api\\/stats\\/watchtime?ver=2"},"videostatsPlaybackUrl":{"baseUrl":"https:\\/\\/s.youtube.com\\/api\\/stats\\/playback?ver=2"}}';
  const once = rewriteTrustedText(input);
  assert.ok(
    once.includes('http:\\/\\/localhost:8081\\/cors-bypass\\/https:\\/\\/s.youtube.com\\/api\\/stats\\/watchtime?ver=2'),
    once,
  );
  assert.ok(
    once.includes('http:\\/\\/localhost:8081\\/cors-bypass\\/https:\\/\\/s.youtube.com\\/api\\/stats\\/playback?ver=2'),
    once,
  );
  // Valid JSON after rewrite
  const parsed = JSON.parse(once);
  assert.equal(
    parsed.videostatsWatchtimeUrl.baseUrl,
    "http://localhost:8081/cors-bypass/https://s.youtube.com/api/stats/watchtime?ver=2",
  );
  assert.equal(
    parsed.videostatsPlaybackUrl.baseUrl,
    "http://localhost:8081/cors-bypass/https://s.youtube.com/api/stats/playback?ver=2",
  );
  // Idempotent on second pass
  assert.equal(rewriteTrustedText(once), once);

  // Protocol-relative "//s.youtube.com" is rewritten and stays idempotent
  const protoRel = '"//s.youtube.com/api/stats/watchtime?ver=2"';
  const protoOnce = rewriteTrustedText(protoRel);
  assert.equal(protoOnce, '"http://localhost:8081/cors-bypass/https://s.youtube.com/api/stats/watchtime?ver=2"');
  assert.equal(rewriteTrustedText(protoOnce), protoOnce);
});

test("proxy.js captures and forwards Authorization and x-goog-authuser on /api/stats/watchtime and /api/stats/playback", () => {
  const { build, remember } = loadProxyHelpers();
  const at = (hostname, pathname) => ({ host: hostname, hostname, pathname });

  remember(
    {
      headers: {
        authorization: "SAPISIDHASH 1700_xyz",
        "x-goog-authuser": "0",
      },
    },
    at("www.youtube.com", "/youtubei/v1/player"),
  );

  const watchtimeHeaders = build(
    { headers: { cookie: "__LocalSecure-3PSID=abc" } },
    at("s.youtube.com", "/api/stats/watchtime?ver=2"),
    true,
  );
  assert.equal(watchtimeHeaders.authorization, "SAPISIDHASH 1700_xyz");
  assert.equal(watchtimeHeaders["x-goog-authuser"], "0");
  assert.equal(watchtimeHeaders.cookie, "__Secure-3PSID=abc");

  const playbackHeaders = build(
    { headers: { cookie: "__LocalSecure-3PSID=abc" } },
    at("www.youtube.com", "/api/stats/playback?ver=2"),
    true,
  );
  assert.equal(playbackHeaders.authorization, "SAPISIDHASH 1700_xyz");
  assert.equal(playbackHeaders["x-goog-authuser"], "0");

  const ptrackingHeaders = build(
    { headers: { cookie: "__LocalSecure-3PSID=abc" } },
    at("www.youtube.com", "/ptracking"),
    true,
  );
  assert.equal(ptrackingHeaders.authorization, "SAPISIDHASH 1700_xyz");
  assert.equal(ptrackingHeaders["x-goog-authuser"], "0");
  assert.equal(ptrackingHeaders.cookie, "__Secure-3PSID=abc");

  const ptrackingQueryHeaders = build(
    { headers: { cookie: "__LocalSecure-3PSID=abc" } },
    at("s.youtube.com", "/ptracking?html5=1&video_id=abc"),
    true,
  );
  assert.equal(ptrackingQueryHeaders.authorization, "SAPISIDHASH 1700_xyz");
  assert.equal(ptrackingQueryHeaders["x-goog-authuser"], "0");

  // Non-stats request does not receive remembered x-goog-authuser or authorization
  const nextHeaders = build(
    { headers: { cookie: "__LocalSecure-3PSID=abc" } },
    at("www.youtube.com", "/youtubei/v1/next"),
    true,
  );
  assert.equal(nextHeaders.authorization, undefined);
  assert.equal(nextHeaders["x-goog-authuser"], undefined);

  // Explicit x-goog-authuser on stats request is preserved
  const explicitUser = build(
    { headers: { cookie: "__LocalSecure-3PSID=abc", "x-goog-authuser": "2" } },
    at("s.youtube.com", "/api/stats/watchtime?ver=2"),
    true,
  );
  assert.equal(explicitUser["x-goog-authuser"], "2");
});
