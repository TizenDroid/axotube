"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");
const { blankSyntax, blank, BLANK_EXPORT, BLANK_EXPORT_LIST, BLANK_IMPORT } = require("../support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..", "..");

const authHeaders = require(path.join(ROOT, "service/proxy/authHeaders.js"));
const rewrite = require(path.join(ROOT, "service/proxy/rewrite.js"));
const httpClient = require(path.join(ROOT, "service/httpClient.js"));

// ============================================================================
// Fix 1a: userAgentSpoofing.js preserves native UA on Tizen 5.5+ / Chrome 60+
// ============================================================================
const UA_SOURCE =
  blankSyntax(fs.readFileSync(path.join(ROOT, "mods/core/runtimeState.js"), "utf8")) +
  "\n" +
  blankSyntax(fs.readFileSync(path.join(ROOT, "mods/features/userAgentSpoofing.js"), "utf8")) +
  "\n;exposeDebugHandle(window);initUserAgentSpoofing();";

const TIZEN_4_UA =
  "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.3 (KHTML, like Gecko) SamsungBrowser/2.1 TV Safari/537.3";
const TIZEN_5_UA =
  "Mozilla/5.0 (SMART-TV; LINUX; Tizen 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Version/5.0 Chrome/56.0.2924.0 TV Safari/537.36";
const TIZEN_55_UA =
  "Mozilla/5.0 (SMART-TV; LINUX; Tizen 5.5) AppleWebKit/537.36 (KHTML, like Gecko) Version/5.5 Chrome/69.0.3497.106 TV Safari/537.36";
const TIZEN_65_UA =
  "Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) Version/6.5 Chrome/85.0.4183.93 TV Safari/537.36";
const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";
const ANDROID_TV_UA =
  "Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 TV Safari/537.36";
const PHONE_UA =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";

function runUaSpoof({ profile, userAgent, tizen }) {
  const win = {
    tizen: tizen ? { websetting: { setUserAgentString: (ua) => { win.set = ua; } } } : undefined,
  };
  let reloads = 0;
  const store = {};
  new Function(
    "configRead",
    "window",
    "navigator",
    "location",
    "sessionStorage",
    "debugLogsOn",
    "console",
    UA_SOURCE
  )(
    (k) => (k === "userAgentProfile" ? profile : undefined),
    win,
    { userAgent },
    { reload: () => { reloads += 1; } },
    { getItem: (k) => store[k] || null, setItem: (k, v) => { store[k] = v; } },
    () => false,
    console
  );
  return {
    wanted: win.__AXOTUBE__.userAgent.wanted,
    actual: win.__AXOTUBE__.userAgent.actual,
    status: win.__AXOTUBE__.userAgent.status,
    reloads,
    set: win.set,
  };
}

test("Fix 1a: Tizen 5.5 and 6.5 keep native UA under auto profile without reloading", () => {
  const r55 = runUaSpoof({ profile: "auto", userAgent: TIZEN_55_UA, tizen: true });
  assert.equal(r55.wanted, TIZEN_55_UA);
  assert.equal(r55.status, "applied");
  assert.equal(r55.reloads, 0);
  assert.equal(r55.set, undefined);

  const r65 = runUaSpoof({ profile: "auto", userAgent: TIZEN_65_UA, tizen: true });
  assert.equal(r65.wanted, TIZEN_65_UA);
  assert.equal(r65.status, "applied");
  assert.equal(r65.reloads, 0);
  assert.equal(r65.set, undefined);
});

test("Fix 1a: Tizen 5.0 with Chromium 69+ keeps native UA under auto profile", () => {
  const tizen50Chrome69 =
    "Mozilla/5.0 (SMART-TV; LINUX; Tizen 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Version/5.0 Chrome/69.0.3497.106 TV Safari/537.36";
  const r = runUaSpoof({ profile: "auto", userAgent: tizen50Chrome69, tizen: true });
  assert.equal(r.wanted, tizen50Chrome69);
  assert.equal(r.status, "applied");
  assert.equal(r.reloads, 0);
});

test("Fix 1a: Older Tizen 4.0 / 5.0 (Chrome 56) still target Tizen 4.0 TV_USER_AGENT", () => {
  const r4 = runUaSpoof({ profile: "auto", userAgent: TIZEN_4_UA, tizen: true });
  assert.equal(r4.wanted, TIZEN_4_UA);
  assert.equal(r4.status, "applied");
  assert.equal(r4.reloads, 0);

  const r5 = runUaSpoof({ profile: "auto", userAgent: TIZEN_5_UA, tizen: true });
  assert.equal(r5.wanted, TIZEN_4_UA);
  assert.equal(r5.set, TIZEN_4_UA);
  assert.equal(r5.reloads, 1);
});

test("Fix 1a: Explicit samsung/android profiles and non-Tizen desktop UA preserve existing behavior", () => {
  const rSamsung = runUaSpoof({ profile: "samsung", userAgent: TIZEN_65_UA, tizen: true });
  assert.equal(rSamsung.wanted, TIZEN_4_UA);
  assert.equal(rSamsung.set, TIZEN_4_UA);
  assert.equal(rSamsung.reloads, 1);

  const rAndroid = runUaSpoof({ profile: "android", userAgent: TIZEN_65_UA, tizen: true });
  assert.equal(rAndroid.wanted, PHONE_UA);
  assert.equal(rAndroid.set, PHONE_UA);
  assert.equal(rAndroid.reloads, 1);

  const rDesktop = runUaSpoof({ profile: "auto", userAgent: DESKTOP_UA, tizen: false });
  assert.equal(rDesktop.wanted, ANDROID_TV_UA);
  assert.equal(rDesktop.status, "not-applied");
  assert.equal(rDesktop.reloads, 0);
});

// ============================================================================
// Fix 1b & Fix 2: Sec-CH-UA* stripping, Origin rules, Sec-Fetch-Site/Mode
// ============================================================================
test("Fix 1b: strips all conflicting Sec-CH-UA* headers for TV/non-desktop UAs", () => {
  const tracker = authHeaders.createAuthHeaderTracker();
  const chHeaders = {
    "sec-ch-ua": '"Chromium";v="125", "Not.A/Brand";v="24"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"Windows"',
    "sec-ch-ua-full-version": '"125.0.0.0"',
    "sec-ch-ua-full-version-list": '"Chromium";v="125.0.0.0"',
    "sec-ch-ua-arch": '"x86"',
    "sec-ch-ua-bitness": '"64"',
    "sec-ch-ua-model": '""',
    "sec-ch-ua-platform-version": '"15.0.0"',
  };

  const outTv = tracker.buildUpstreamHeaders(
    {
      method: "GET",
      headers: Object.assign({ "user-agent": TIZEN_65_UA }, chHeaders),
    },
    { host: "www.youtube.com", hostname: "www.youtube.com", pathname: "/tv" },
    false
  );
  for (const key of Object.keys(chHeaders)) {
    assert.equal(outTv[key], undefined, "expected header stripped: " + key);
  }

  const outDesktop = tracker.buildUpstreamHeaders(
    {
      method: "GET",
      headers: Object.assign({ "user-agent": DESKTOP_UA }, chHeaders),
    },
    { host: "www.youtube.com", hostname: "www.youtube.com", pathname: "/tv" },
    false
  );
  assert.equal(outDesktop["sec-ch-ua"], chHeaders["sec-ch-ua"]);
  assert.equal(outDesktop["sec-ch-ua-platform"], chHeaders["sec-ch-ua-platform"]);
});

test("Fix 2: Origin is NOT injected on plain GET/HEAD without Origin, IS set on POST/PUT/PATCH/DELETE/OPTIONS or when incoming Origin exists", () => {
  const tracker = authHeaders.createAuthHeaderTracker();
  const target = { host: "www.youtube.com", hostname: "www.youtube.com", pathname: "/tv" };

  const plainGet = tracker.buildUpstreamHeaders({ method: "GET", headers: {} }, target, false);
  assert.equal(plainGet.origin, undefined);

  const plainHead = tracker.buildUpstreamHeaders({ method: "HEAD", headers: {} }, target, false);
  assert.equal(plainHead.origin, undefined);

  const getWithOrigin = tracker.buildUpstreamHeaders(
    { method: "GET", headers: { origin: "http://localhost:8081" } },
    target,
    false
  );
  assert.equal(getWithOrigin.origin, "https://www.youtube.com");

  for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
    const out = tracker.buildUpstreamHeaders({ method, headers: {} }, target, false);
    assert.equal(out.origin, "https://www.youtube.com", "Origin expected on " + method);
  }
});

test("Fix 2: Sec-Fetch-Site and Sec-Fetch-Mode are computed relative to https://www.youtube.com", () => {
  const tracker = authHeaders.createAuthHeaderTracker();

  const sameOrigin = tracker.buildUpstreamHeaders(
    {
      method: "GET",
      headers: { "sec-fetch-site": "same-origin", "sec-fetch-mode": "same-origin" },
    },
    { host: "www.youtube.com", hostname: "www.youtube.com", pathname: "/tv" },
    false
  );
  assert.equal(sameOrigin["sec-fetch-site"], "same-origin");
  assert.equal(sameOrigin["sec-fetch-mode"], "same-origin");

  const sameSite = tracker.buildUpstreamHeaders(
    {
      method: "GET",
      headers: { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" },
    },
    { host: "s.youtube.com", hostname: "s.youtube.com", pathname: "/api/stats/playback" },
    true
  );
  assert.equal(sameSite["sec-fetch-site"], "same-site");
  assert.equal(sameSite["sec-fetch-mode"], "cors");

  const crossSiteNoOrigin = tracker.buildUpstreamHeaders(
    {
      method: "GET",
      headers: { "sec-fetch-site": "same-origin", "sec-fetch-mode": "same-origin" },
    },
    { host: "rr1---sn-abc.googlevideo.com", hostname: "rr1---sn-abc.googlevideo.com", pathname: "/videoplayback" },
    true
  );
  assert.equal(crossSiteNoOrigin["sec-fetch-site"], "cross-site");
  assert.equal(crossSiteNoOrigin["sec-fetch-mode"], "no-cors");

  const crossSiteWithOrigin = tracker.buildUpstreamHeaders(
    {
      method: "POST",
      headers: {
        origin: "http://localhost:8081",
        "sec-fetch-site": "same-origin",
        "sec-fetch-mode": "same-origin",
      },
    },
    { host: "jnn-pa.googleapis.com", hostname: "jnn-pa.googleapis.com", pathname: "/$rpc/google.internal.waa.v1.Waa/GenerateIT" },
    true
  );
  assert.equal(crossSiteWithOrigin["sec-fetch-site"], "cross-site");
  assert.equal(crossSiteWithOrigin["sec-fetch-mode"], "cors");
});

// ============================================================================
// Fix 3: this.scheme BotGuard guard + www.google.com/js/th/ + jnn-pa variants
// ============================================================================
test("Fix 3: this.scheme is NOT downgraded when BotGuard /js/th/ path is present, and http/protocol-relative /js/th/ upgrades to https", () => {
  const bgSnippet =
    'this.scheme="https";var u="http://www.google.com/js/th/abc123.js";var p="//www.google.com/js/th/def456.js";var q=\'//www.google.com/js/th/ghi789.js\';';
  const out = rewrite.rewriteTrustedText(bgSnippet, { port: 8081, origin: "http://192.168.1.10:8081" });
  assert.ok(out.includes('this.scheme="https"'), "must keep this.scheme=https when /js/th/ present");
  assert.ok(out.includes('"https://www.google.com/js/th/abc123.js"'), out);
  assert.ok(out.includes('"https://www.google.com/js/th/def456.js"'), out);
  assert.ok(out.includes("'https://www.google.com/js/th/ghi789.js'"), out);

  // Generic script without /js/th/ preserves existing rewrite behavior
  const genericSnippet = 'this.scheme="https";';
  const genericOut = rewrite.rewriteTrustedText(genericSnippet, 8081);
  assert.ok(genericOut.includes('this.scheme=(typeof location!=="undefined"&&location.protocol==="https:"?"https":"http")'));
});

test("Fix 3: rewrites all 5 jnn-pa.googleapis.com URL variants", () => {
  const origin = "http://192.168.1.10:8081";
  const prefix = origin + "/cors-bypass/";
  const escapedPrefix = origin.replace(/\//g, "\\/") + "\\/cors-bypass\\/";
  const input = [
    'a="https://jnn-pa.googleapis.com/v1";',
    'b="http://jnn-pa.googleapis.com/v2";',
    'c="https:\\/\\/jnn-pa.googleapis.com\\/v3";',
    'd="//jnn-pa.googleapis.com/v4";',
    "e='//jnn-pa.googleapis.com/v5';",
  ].join("\n");

  const out = rewrite.rewriteTrustedText(input, { port: 8081, origin });
  assert.ok(out.includes('a="' + prefix + 'https://jnn-pa.googleapis.com/v1";'), out);
  assert.ok(out.includes('b="' + prefix + 'https://jnn-pa.googleapis.com/v2";'), out);
  assert.ok(out.includes('c="' + escapedPrefix + 'https:\\/\\/jnn-pa.googleapis.com\\/v3";'), out);
  assert.ok(out.includes('d="' + prefix + 'https://jnn-pa.googleapis.com/v4";'), out);
  assert.ok(out.includes("e='" + prefix + "https://jnn-pa.googleapis.com/v5';"), out);
});

// ============================================================================
// Fix 4: document.cookie __LocalSecure- / __LocalHost- translation shim
// ============================================================================
const HOST_PROTOCOL = JSON.parse(
  fs.readFileSync(path.join(ROOT, "shared/host-protocol.json"), "utf8")
);
const CORS_SHIM_SRC = fs
  .readFileSync(path.join(ROOT, "mods/features/corsShim.js"), "utf8")
  .replace(BLANK_IMPORT, blank)
  .replace(BLANK_EXPORT_LIST, blank)
  .replace(BLANK_EXPORT, blank);

function makeCookieWindow(origin) {
  const parsed = new URL(origin);
  let rawCookie = "";
  function FakeDoc() {}
  Object.defineProperty(FakeDoc.prototype, "cookie", {
    configurable: true,
    enumerable: true,
    get: function () { return rawCookie; },
    set: function (v) { rawCookie = String(v); },
  });
  const doc = new FakeDoc();
  doc.createElement = function () {
    const a = {};
    Object.defineProperty(a, "href", {
      set(v) { this._h = new URL(String(v), origin + "/tv").href; },
      get() { return this._h; },
    });
    return a;
  };
  const win = {
    location: { origin, protocol: parsed.protocol, hostname: parsed.hostname, host: parsed.host },
    Document: FakeDoc,
    document: doc,
    getRawCookie: () => rawCookie,
    setRawCookie: (v) => { rawCookie = v; },
  };
  return win;
}

test("Fix 4: document.cookie translates __LocalSecure-/__LocalHost- on HTTP proxy origins and strips ; Secure", () => {
  const win = makeCookieWindow("http://127.0.0.1:8081");
  const sandbox = { window: win, win, URL, Array, String, RegExp, Object, Error, exactCorsHosts: HOST_PROTOCOL.exactCorsHosts, cookieCorsHosts: HOST_PROTOCOL.cookieCorsHosts };
  chrome47.createContext(sandbox);
  vm.runInContext(CORS_SHIM_SRC + "\n;installCookiePrefixShim(win);", sandbox);

  assert.equal(win.__axotubeCookiePrefixShim, true);

  win.document.cookie = "__Secure-3PSID=xyz123; Path=/; Secure; SameSite=Lax";
  assert.equal(win.getRawCookie(), "__LocalSecure-3PSID=xyz123; Path=/; SameSite=Lax");
  assert.equal(win.document.cookie, "__Secure-3PSID=xyz123; Path=/; SameSite=Lax");

  win.document.cookie = "__Host-GAPS=abc; Path=/; secure";
  assert.equal(win.getRawCookie(), "__LocalHost-GAPS=abc; Path=/");
  assert.equal(win.document.cookie, "__Host-GAPS=abc; Path=/");

  // Translates only on cookie name boundaries, not inside values
  win.setRawCookie("OTHER=foo__LocalSecure-bar; __LocalSecure-1PSID=tok; __LocalHost-SID=s2");
  assert.equal(win.document.cookie, "OTHER=foo__LocalSecure-bar; __Secure-1PSID=tok; __Host-SID=s2");
});

test("Fix 4: document.cookie shim is a complete no-op on HTTPS https://www.youtube.com", () => {
  const win = makeCookieWindow("https://www.youtube.com");
  const origDesc = Object.getOwnPropertyDescriptor(win.Document.prototype, "cookie");
  const sandbox = { window: win, win, URL, Array, String, RegExp, Object, Error, exactCorsHosts: HOST_PROTOCOL.exactCorsHosts, cookieCorsHosts: HOST_PROTOCOL.cookieCorsHosts };
  chrome47.createContext(sandbox);
  vm.runInContext(CORS_SHIM_SRC + "\n;installCookiePrefixShim(win);", sandbox);

  assert.equal(win.__axotubeCookiePrefixShim, undefined);
  const afterDesc = Object.getOwnPropertyDescriptor(win.Document.prototype, "cookie");
  assert.equal(afterDesc.get, origDesc.get);
  assert.equal(afterDesc.set, origDesc.set);

  win.document.cookie = "__Secure-3PSID=keep; Secure";
  assert.equal(win.getRawCookie(), "__Secure-3PSID=keep; Secure");
});

// ============================================================================
// Fix 5a: IPv4-first DNS lookup + fallback to family 0
// ============================================================================
test("Fix 5a: createIpv4FirstLookup prefers family 4 and falls back to family 0 only on ENOTFOUND/ENODATA/empty", async () => {
  const calls1 = [];
  const lookup1 = httpClient.createIpv4FirstLookup((host, opts, cb) => {
    calls1.push({ host, family: opts.family });
    cb(null, "142.250.183.14", 4);
  });
  const res1 = await new Promise((resolve, reject) => {
    lookup1("www.youtube.com", (err, addr, fam) => (err ? reject(err) : resolve({ addr, fam })));
  });
  assert.deepEqual(res1, { addr: "142.250.183.14", fam: 4 });
  assert.deepEqual(calls1, [{ host: "www.youtube.com", family: 4 }]);

  const calls2 = [];
  const lookup2 = httpClient.createIpv4FirstLookup((host, opts, cb) => {
    calls2.push({ host, family: opts.family });
    if (opts.family === 4) {
      const err = new Error("no A record");
      err.code = "ENODATA";
      return cb(err);
    }
    cb(null, "2404:6800:4009::200e", 6);
  });
  const res2 = await new Promise((resolve, reject) => {
    lookup2("ipv6only.example", (err, addr, fam) => (err ? reject(err) : resolve({ addr, fam })));
  });
  assert.deepEqual(res2, { addr: "2404:6800:4009::200e", fam: 6 });
  assert.deepEqual(calls2, [
    { host: "ipv6only.example", family: 4 },
    { host: "ipv6only.example", family: 0 },
  ]);

  // Non-ENOTFOUND/ENODATA errors must NOT fall back to family 0
  const calls3 = [];
  const lookup3 = httpClient.createIpv4FirstLookup((host, opts, cb) => {
    calls3.push({ host, family: opts.family });
    const err = new Error("refused");
    err.code = "EAI_AGAIN";
    cb(err);
  });
  await assert.rejects(
    () => new Promise((resolve, reject) => {
      lookup3("flaky.example", (err, addr) => (err ? reject(err) : resolve(addr)));
    }),
    /refused/
  );
  assert.deepEqual(calls3, [{ host: "flaky.example", family: 4 }]);
});

// ============================================================================
// Fix 5b & Fix 6: BotGuard hard timeout predicate + GenerateIT debug diagnostic
// ============================================================================
test("Fix 5b & Fix 6: BotGuard predicate, 8000ms timeout constant, and safe GenerateIT diagnostic formatting", () => {
  const proxyPath = path.resolve(ROOT, "service/proxy.js");
  const proxyMod = require(proxyPath);
  try {
    assert.equal(proxyMod.BOTGUARD_HARD_TIMEOUT_MS, 8000);
    assert.equal(
      proxyMod.isBotGuardOrAttestationRequest({ hostname: "www.google.com", pathname: "/js/th/abc.js" }),
      true
    );
    assert.equal(
      proxyMod.isBotGuardOrAttestationRequest({ hostname: "www.gstatic.com", pathname: "/js/th/xyz.js" }),
      true
    );
    assert.equal(
      proxyMod.isBotGuardOrAttestationRequest({ hostname: "jnn-pa.googleapis.com", pathname: "/$rpc/google.internal.waa.v1.Waa/GenerateIT" }),
      true
    );
    assert.equal(
      proxyMod.isBotGuardOrAttestationRequest({ hostname: "www.youtube.com", pathname: "/api/jnn/v1/GenerateIT" }),
      true
    );
    assert.equal(
      proxyMod.isBotGuardOrAttestationRequest({ hostname: "www.youtube.com", pathname: "/youtubei/v1/att/get" }),
      true
    );
    assert.equal(
      proxyMod.isBotGuardOrAttestationRequest({ hostname: "www.youtube.com", pathname: "/tv" }),
      false
    );

    // GenerateIT healthy token (86 chars) must NOT leak raw token string
    const healthyToken = "H".repeat(86);
    const healthyDiag = proxyMod.formatGenerateItDiagnostic(200, JSON.stringify([healthyToken, 43200, 3600]));
    assert.equal(healthyDiag, "GenerateIT status=200 elements=3 tokenLen=86 health=healthy");
    assert.equal(healthyDiag.includes(healthyToken), false);

    // GenerateIT degraded token (96 chars) must NOT leak raw token string
    const degradedToken = "D".repeat(96);
    const degradedDiag = proxyMod.formatGenerateItDiagnostic(200, JSON.stringify([degradedToken, 3600, 300]));
    assert.equal(degradedDiag, "GenerateIT status=200 elements=3 tokenLen=96 health=degraded");
    assert.equal(degradedDiag.includes(degradedToken), false);

    // Oversized (>= 16KB) or non-array JSON returns null
    assert.equal(proxyMod.formatGenerateItDiagnostic(200, "x".repeat(16384)), null);
    assert.equal(proxyMod.formatGenerateItDiagnostic(200, '{"ok":true}'), null);
    assert.equal(proxyMod.formatGenerateItDiagnostic(200, "not-json"), null);
  } finally {
    proxyMod.stop();
  }
});

// ============================================================================
// Pass 2 Audit Edge-Case Tests
// ============================================================================
test("Pass 2: m.youtube.com is same-site (not same-origin) relative to https://www.youtube.com", () => {
  assert.equal(authHeaders.computeSecFetchSite("www.youtube.com"), "same-origin");
  assert.equal(authHeaders.computeSecFetchSite("m.youtube.com"), "same-site");
  assert.equal(authHeaders.computeSecFetchSite("music.youtube.com"), "same-site");
  assert.equal(authHeaders.computeSecFetchSite("s.youtube.com"), "same-site");
  assert.equal(authHeaders.computeSecFetchSite("youtube.com"), "same-site");
  assert.equal(authHeaders.computeSecFetchSite("jnn-pa.googleapis.com"), "cross-site");
});

test("Pass 2: att/get JSON with escaped \\/\\/www.google.com\\/js\\/th\\/ rewrites to https:\\/\\/ and jnn-pa does not double-rewrite", () => {
  const origin = "http://192.168.1.10:8081";
  const attGetJson = JSON.stringify({
    interpreterUrl: {
      privateDoNotAccessOrElseTrustedResourceUrlWrappedValue: "//www.google.com/js/th/abc123/abc123.js",
    },
  }).replace(/\//g, "\\/");

  const outJson = rewrite.rewriteTrustedText(attGetJson, {
    port: 8081,
    origin,
    contentType: "application/json; charset=UTF-8",
  });
  assert.ok(
    outJson.includes('"https:\\/\\/www.google.com\\/js\\/th\\/abc123\\/abc123.js"'),
    "expected escaped https:// /js/th/ in att/get JSON: " + outJson
  );

  // Idempotency: rewriting already-proxied jnn-pa URLs must NOT double-rewrite
  const prefix = origin + "/cors-bypass/";
  const once = rewrite.rewriteTrustedText(
    'a="https://jnn-pa.googleapis.com/v1";b="https:\\/\\/jnn-pa.googleapis.com\\/v2";',
    { port: 8081, origin }
  );
  const twice = rewrite.rewriteTrustedText(once, { port: 8081, origin });
  assert.equal(twice, once);
  assert.equal(twice.indexOf(prefix + prefix), -1, "must not double-prefix jnn-pa URL");
});

test("Pass 2: cookie shim supports HTMLDocument.prototype (Chromium 47-69) and strips ;Secure/; secure; without corrupting values", () => {
  const origin = "http://127.0.0.1:8081";
  const parsed = new URL(origin);
  let rawCookie = "";
  function FakeDocument() {}
  function FakeHTMLDocument() {}
  FakeHTMLDocument.prototype = Object.create(FakeDocument.prototype);
  Object.defineProperty(FakeHTMLDocument.prototype, "cookie", {
    configurable: true,
    enumerable: true,
    get: function () { return rawCookie; },
    set: function (v) { rawCookie = String(v); },
  });
  const doc = new FakeHTMLDocument();
  doc.createElement = function () {
    const a = {};
    Object.defineProperty(a, "href", {
      set(v) { this._h = new URL(String(v), origin + "/tv").href; },
      get() { return this._h; },
    });
    return a;
  };
  const win = {
    location: { origin, protocol: parsed.protocol, hostname: parsed.hostname, host: parsed.host },
    Document: FakeDocument,
    HTMLDocument: FakeHTMLDocument,
    document: doc,
    getRawCookie: () => rawCookie,
  };
  const sandbox = { window: win, win, URL, Array, String, RegExp, Object, Error, exactCorsHosts: HOST_PROTOCOL.exactCorsHosts, cookieCorsHosts: HOST_PROTOCOL.cookieCorsHosts };
  chrome47.createContext(sandbox);
  vm.runInContext(CORS_SHIM_SRC + "\n;installCookiePrefixShim(win);", sandbox);

  assert.equal(win.__axotubeCookiePrefixShim, true);

  win.document.cookie = "__Secure-1PSID=value_is_secure; Path=/;Secure";
  assert.equal(win.getRawCookie(), "__LocalSecure-1PSID=value_is_secure; Path=/");

  win.document.cookie = "__Host-TOK=keep_secure_word; secure;";
  assert.equal(win.getRawCookie(), "__LocalHost-TOK=keep_secure_word;");
});

test("Pass 2: createIpv4FirstLookup handles { all: true } (hit + fallback) and numeric family 4/6", async () => {
  const callsHit = [];
  const lookupAllHit = httpClient.createIpv4FirstLookup((host, opts, cb) => {
    callsHit.push({ host, opts: Object.assign({}, opts) });
    cb(null, [{ address: "142.250.183.14", family: 4 }]);
  });
  const allRes1 = await new Promise((resolve, reject) => {
    lookupAllHit("www.youtube.com", { all: true }, (err, list) => (err ? reject(err) : resolve(list)));
  });
  assert.deepEqual(allRes1, [{ address: "142.250.183.14", family: 4 }]);
  assert.deepEqual(callsHit, [{ host: "www.youtube.com", opts: { all: true, family: 4 } }]);

  const callsEmpty = [];
  const lookupAllFallback = httpClient.createIpv4FirstLookup((host, opts, cb) => {
    callsEmpty.push({ host, opts: Object.assign({}, opts) });
    if (opts.family === 4) return cb(null, []);
    cb(null, [{ address: "2404:6800:4009::200e", family: 6 }]);
  });
  const allRes2 = await new Promise((resolve, reject) => {
    lookupAllFallback("ipv6only.example", { all: true }, (err, list) => (err ? reject(err) : resolve(list)));
  });
  assert.deepEqual(allRes2, [{ address: "2404:6800:4009::200e", family: 6 }]);
  assert.deepEqual(callsEmpty, [
    { host: "ipv6only.example", opts: { all: true, family: 4 } },
    { host: "ipv6only.example", opts: { all: true, family: 0 } },
  ]);

  const callsNum = [];
  const lookupNum = httpClient.createIpv4FirstLookup((host, opts, cb) => {
    callsNum.push({ host, opts });
    cb(null, opts === 6 ? "::1" : "127.0.0.1", opts);
  });
  await new Promise((resolve, reject) => {
    lookupNum("example.com", 6, (err, addr, fam) => (err ? reject(err) : resolve({ addr, fam })));
  });
  assert.deepEqual(callsNum, [{ host: "example.com", opts: 6 }]);
});

test("Persisted Tizen 4.0 UA trap: Tizen 5.5+ resets WebView UA to empty string once under auto profile", () => {
  const store = {};
  let reloads = 0;
  let lastSet = undefined;
  const makeWin = () => ({
    tizen: {
      systeminfo: {
        getCapability: (cap) => (cap === "http://tizen.org/feature/platform.version" ? "5.5" : ""),
      },
      websetting: {
        setUserAgentString: (ua) => { lastSet = ua; },
      },
    },
  });
  const runOnce = () => {
    const win = makeWin();
    new Function(
      "configRead",
      "window",
      "navigator",
      "location",
      "sessionStorage",
      "debugLogsOn",
      "console",
      UA_SOURCE
    )(
      (k) => (k === "userAgentProfile" ? "auto" : undefined),
      win,
      { userAgent: TIZEN_4_UA },
      { reload: () => { reloads += 1; } },
      { getItem: (k) => store[k] || null, setItem: (k, v) => { store[k] = v; } },
      () => false,
      console
    );
    return win.__AXOTUBE__.userAgent;
  };

  // First boot: detects Tizen 5.5 via systeminfo, clears persisted Tizen 4.0 UA, reloads once
  const first = runOnce();
  assert.equal(lastSet, "");
  assert.equal(first.status, "reset");
  assert.equal(reloads, 1);

  // Second boot if firmware ignored reset: stops without reload loop
  const second = runOnce();
  assert.equal(second.status, "not-applied");
  assert.equal(reloads, 1);
});

test("Persisted Tizen 4.0 UA trap: Tizen 4.0 with polyfilled AbortController does NOT reset UA", () => {
  let reloads = 0;
  let lastSet = undefined;
  const win = {
    __axotubePolyfills: { AbortController: "installed" },
    AbortController: function PolyfillAbortController() {},
    tizen: {
      systeminfo: {
        getCapability: (cap) => (cap === "http://tizen.org/feature/platform.version" ? "4.0" : ""),
      },
      websetting: {
        setUserAgentString: (ua) => { lastSet = ua; },
      },
    },
  };
  new Function(
    "configRead",
    "window",
    "navigator",
    "location",
    "sessionStorage",
    "debugLogsOn",
    "console",
    UA_SOURCE
  )(
    (k) => (k === "userAgentProfile" ? "auto" : undefined),
    win,
    { userAgent: TIZEN_4_UA },
    { reload: () => { reloads += 1; } },
    { getItem: () => null, setItem: () => {} },
    () => false,
    console
  );
  assert.equal(lastSet, undefined);
  assert.equal(win.__AXOTUBE__.userAgent.status, "applied");
  assert.equal(reloads, 0);
});

test("getAttestationEndpointLabel classifies GenerateIT, Waa/Create, att/get, att/esr", () => {
  const proxyMod = require(path.resolve(ROOT, "service/proxy.js"));
  try {
    assert.equal(proxyMod.getAttestationEndpointLabel({ pathname: "/$rpc/google.internal.waa.v1.Waa/GenerateIT" }), "GenerateIT");
    assert.equal(proxyMod.getAttestationEndpointLabel({ pathname: "/api/jnn/v1/GenerateIT" }), "GenerateIT");
    assert.equal(proxyMod.getAttestationEndpointLabel({ pathname: "/$rpc/google.internal.waa.v1.Waa/Create" }), "Waa/Create");
    assert.equal(proxyMod.getAttestationEndpointLabel({ pathname: "/youtubei/v1/att/get" }), "att/get");
    assert.equal(proxyMod.getAttestationEndpointLabel({ pathname: "/youtubei/v1/att/esr" }), "att/esr");
    assert.equal(proxyMod.getAttestationEndpointLabel({ pathname: "/youtubei/v1/player" }), null);
  } finally {
    proxyMod.stop();
  }
});

test("proxy isAdTrackingEndpoint never blocks /api/stats/atr attestation reports", () => {
  const proxyMod = require("../../service/proxy.js");
  try {
    assert.equal(proxyMod.isAdTrackingEndpoint({ pathname: "/api/stats/atr" }), false);
    assert.equal(proxyMod.isAdTrackingEndpoint({ pathname: "/api/stats/atr/v2" }), false);
    assert.equal(proxyMod.isAdTrackingEndpoint({ pathname: "/api/stats/playback" }), false);
    assert.equal(proxyMod.isAdTrackingEndpoint({ pathname: "/api/stats/watchtime" }), false);
    assert.equal(proxyMod.isAdTrackingEndpoint({ pathname: "/pagead/adview" }), true);
    assert.equal(proxyMod.isAdTrackingEndpoint({ pathname: "/api/stats/qoe" }), true);
  } finally {
    proxyMod.stop();
  }
});

test("formatGenerateItDiagnostic extraOpts logs host, request bg shape, and response element shape without leaking secrets", () => {
  const proxyMod = require("../../service/proxy.js");
  try {
    const secretBg = "!ERR_VM_SECRET_PAYLOAD";
    const fallbackSecret = "FALLBACK_SECRET_TOKEN_XYZ";
    const reqBuf = Buffer.from(JSON.stringify(["REQ_KEY_SECRET", secretBg]), "utf8");
    const respBody = JSON.stringify([null, 600, 300, fallbackSecret]);
    const diag = proxyMod.formatGenerateItDiagnostic(200, respBody, {
      parsedTarget: { hostname: "jnn-pa.googleapis.com" },
      reqBody: reqBuf
    });
    assert.equal(
      diag,
      "GenerateIT status=200 elements=4 tokenLen=-1 health=unknown host=jnn-pa.googleapis.com req=" +
        reqBuf.length + " bg=" + secretBg.length + " bgErr=1 shape=[null,num(600),num(300),str(" + fallbackSecret.length + ")]"
    );
    assert.equal(diag.includes(secretBg), false);
    assert.equal(diag.includes(fallbackSecret), false);
    assert.equal(diag.includes("REQ_KEY_SECRET"), false);
  } finally {
    proxyMod.stop();
  }
});
