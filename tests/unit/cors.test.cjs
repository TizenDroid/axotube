"use strict";

// --- Merged from cors-credentials.test.cjs ---
{
// Credentialed requests (the googlevideo playback POST) need an echoed origin,
// because browsers refuse "Access-Control-Allow-Origin: *" with credentials.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const proxy = fs.readFileSync(path.join(ROOT, "service/proxy/authHeaders.js"), "utf8");
const java = fs.readFileSync(path.join(ROOT, "android/app/src/main/java/org/axotube/tv/LocalProxy.java"), "utf8");

test("proxy.js echoes allowed origins with credentials and keeps the wildcard otherwise", () => {
  assert.match(proxy, /function corsOriginFor\(origin\)/);
  assert.match(proxy, /\/\^https\?:\\\/\\\/\(localhost\|127\\\.0\\\.0\\\.1\)\(:\\d\+\)\?\$\/i/);
  assert.match(proxy, /applyCorsHeaders\(res,\s*\{/);
  assert.match(proxy, /origin:\s*origin \|\| ['"]\*['"]/);
  assert.match(proxy, /credentials:\s*!!origin/);
  // Every CORS response path goes through applyCors, none sets a bare wildcard.
  assert.doesNotMatch(proxy, /setHeader\(['"]Access-Control-Allow-Origin['"], ['"]\*['"]\);\s*\n\s*(?!\s*\/\/)/);
  assert.ok((proxy.match(/applyCors\(req,\s*res\b/g) || []).length >= 2, "applyCors defined and called");
});

test("LocalProxy.java echoes allowed origins with credentials", () => {
  assert.match(java, /static String corsOrigin\(String origin\)/);
  assert.match(java, /Access-Control-Allow-Credentials: true/);
  assert.match(java, /sendPreflight\(output, req\.headers\.get\("access-control-request-headers"\), req\.headers\.get\("origin"\)\)/);
  assert.match(java, /startResponse\(output, code, rewritten, true, hasBody, (?:streamLength|-1), req\.headers\.get\("origin"\)\)/);
});

test("corsOriginFor behaves as intended (evaluated from the source)", () => {
  const body = /function corsOriginFor\(origin\) \{([\s\S]*?)\n\}/.exec(proxy)[1];
  const corsOriginFor = new Function("origin", body);
  assert.strictEqual(corsOriginFor("http://localhost:8081"), "http://localhost:8081");
  assert.strictEqual(corsOriginFor("http://127.0.0.1:8081"), "http://127.0.0.1:8081");
  assert.strictEqual(corsOriginFor("https://www.youtube.com"), "https://www.youtube.com");
  assert.strictEqual(corsOriginFor("https://evil.example"), null);
  assert.strictEqual(corsOriginFor("http://localhost.evil.example"), null);
  assert.strictEqual(corsOriginFor(undefined), null);
});
}

// --- Merged from cors-prefix-and-launch-dir.test.cjs ---
{
// Two service fixes:
// - a cors-bypass target that already carries this proxy's prefix (including the
//   malformed "http//localhost:..." form) resolves to the real host, and the text
//   rewriter never stacks the prefix twice;
// - the launch mode file is one shared file, not one per running core copy.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

function loadFn(file, startMarker, endMarker, extra) {
  const code = read(file);
  const start = code.indexOf(startMarker);
  assert.ok(start >= 0, startMarker + " exists");
  const end = code.indexOf(endMarker, start) + endMarker.length;
  return code.slice(start, end);
}

function loadParseCorsTarget() {
  return require(path.join(ROOT, "service/proxy/authHeaders.js")).parseCorsTarget;
}

test("the malformed https://http// prefix resolves to the real host", () => {
  const parse = loadParseCorsTarget();
  const bad = "https://http//localhost:8081/cors-bypass/https://www.gstatic.com/youtube/img/x.png";
  const parsed = parse(bad);
  assert.ok(parsed, "allowed");
  assert.equal(parsed.hostname, "www.gstatic.com");
  assert.equal(parsed.pathname, "/youtube/img/x.png");
});

test("a doubly prefixed target resolves to the real host", () => {
  const parse = loadParseCorsTarget();
  const p = "http://localhost:8081/cors-bypass/";
  const parsed = parse(p + p + "https://www.gstatic.com/a");
  assert.equal(parsed.hostname, "www.gstatic.com");
});

test("an ordinary target is unchanged, and a disallowed host is still refused", () => {
  const parse = loadParseCorsTarget();
  assert.equal(parse("https://www.gstatic.com/a").hostname, "www.gstatic.com");
  assert.equal(parse("https://example.com/a"), null);
  assert.equal(parse("http://localhost:8081/cors-bypass/https://example.com/a"), null);
});

test("rewriting already-rewritten text does not stack the prefix", () => {
  const rw = require(path.join(ROOT, "service/proxy/rewrite.js"));
  const rewrite = (text) => rw.rewriteTrustedText(text, 8081);
  const once = rewrite('var a="https://www.gstatic.com/x.png";');
  const twice = rewrite(once);
  assert.equal(twice, once);
  assert.ok(!twice.includes("cors-bypass/http://localhost:8081/cors-bypass/"), twice);
});

test("the launch mode file is in the loader's shared folder, not the running copy's folder", () => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), "axo-shared-"));
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "axo-copy-"));
  const modPath = require.resolve(path.join(ROOT, "service/launchSettings.js"));
  delete require.cache[modPath];
  global.axotubeDataDir = shared;
  try {
    const settings = require(modPath);
    assert.equal(path.dirname(settings.filePath()), shared);
    settings.setDebugger(true);
    assert.ok(fs.existsSync(path.join(shared, "axotube-launch.json")));
    assert.equal(settings.read().debugger, true);
  } finally {
    delete global.axotubeDataDir;
    delete require.cache[modPath];
    fs.rmSync(shared, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
});

test("the loader publishes the shared folder before it starts any core", () => {
  const loader = read("service/loader.js");
  const setData = loader.indexOf("global.axotubeDataDir = dataDir;");
  const setShipped = loader.indexOf("global.axotubeShippedDir = SHIPPED_DIR;");
  assert.ok(setData >= 0, "shared writable data folder is set");
  assert.ok(setShipped >= 0, "shipped folder is set");
  assert.ok(setData < loader.indexOf("require(choice.file)"), "data dir set before the core is required");
  assert.ok(setShipped < loader.indexOf("require(choice.file)"), "shipped dir set before the core is required");
});
}

// --- Merged from cors-redirect.test.cjs ---
{
// A redirect from /cors-bypass/ must stay on the proxy when it points at an allowed
// googlevideo host. Otherwise the browser follows it straight to the media host from
// the localhost page, without Access-Control-Allow-Origin, and playback fails.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const URL = require("node:url");

const ROOT = path.resolve(__dirname, "..", "..");
const code = fs.readFileSync(path.join(ROOT, "service/proxy/authHeaders.js"), "utf8").replace(/\r\n/g, "\n");

// Load the real helper and the allowlist it depends on from the shipped source.
function load() {
  const auth = require(path.join(ROOT, "service/proxy/authHeaders.js"));
  return (loc, from) => auth.rewriteCorsRedirect(loc, from, 8081);
}

test("a googlevideo redirect from cors-bypass stays on the proxy", () => {
  const rewrite = load();
  const from = "https://redirector.googlevideo.com/videoplayback?id=abc";
  const out = rewrite("https://rr4---sn-test.googlevideo.com/videoplayback?id=abc&x=1", from);
  assert.equal(out, "http://localhost:8081/cors-bypass/https://rr4---sn-test.googlevideo.com/videoplayback?id=abc&x=1");
});

test("a relative redirect is resolved against the upstream URL before it is wrapped", () => {
  const rewrite = load();
  const out = rewrite("/videoplayback?id=abc", "https://rr4---sn-test.googlevideo.com/x");
  assert.equal(out, "http://localhost:8081/cors-bypass/https://rr4---sn-test.googlevideo.com/videoplayback?id=abc");
});

test("a redirect to a host outside the allowlist is returned unchanged", () => {
  const rewrite = load();
  const from = "https://redirector.googlevideo.com/x";
  assert.equal(rewrite("https://example.com/y", from), "https://example.com/y");
  // An allowed host over plain http stays on the proxy; the proxy upgrades it to https.
  assert.equal(rewrite("http://rr4---sn-test.googlevideo.com/y", from), "http://localhost:8081/cors-bypass/http://rr4---sn-test.googlevideo.com/y");
});

test("rewriteCorsRedirect preserves an explicit origin such as 127.0.0.1:8081", () => {
  const auth = require(path.join(ROOT, "service/proxy/authHeaders.js"));
  const from = "https://redirector.googlevideo.com/videoplayback?id=abc";
  const out = auth.rewriteCorsRedirect(
    "https://rr4---sn-test.googlevideo.com/videoplayback?id=abc&x=1",
    from,
    "http://127.0.0.1:8081"
  );
  assert.equal(out, "http://127.0.0.1:8081/cors-bypass/https://rr4---sn-test.googlevideo.com/videoplayback?id=abc&x=1");
});

test("the proxy routes cors-bypass redirects through the helper", () => {
  const src = fs.readFileSync(path.join(ROOT, "service/proxy.js"), "utf8");
  assert.match(src, /if \(lower === ['"]location['"]\) \{/);
  assert.match(src, /isCorsBypass\s*\?\s*(?:authHeaders\.)?rewriteCorsRedirect\(location, targetUrl(?:, (?:PORT|reqOrigin))?\)/);
});
}

// --- Merged from cors-shim.test.cjs ---
{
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
}

// --- PNA preflight test (from audit-10-fixes.test.cjs) ---
{
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const ROOT = path.resolve(__dirname, "..", "..");
const authHeaders = require(path.join(ROOT, "service", "proxy", "authHeaders.js"));

test("PNA preflight: createCorsMiddleware sets Access-Control-Allow-Private-Network when requested", () => {
  const mw = authHeaders.createCorsMiddleware();
  const headers = {};
  let statusCode = null;
  let ended = false;
  const req = {
    method: "OPTIONS",
    headers: {
      origin: "https://www.youtube.com",
      "access-control-request-private-network": "true",
    },
    get(name) {
      return this.headers[String(name).toLowerCase()] || "";
    },
  };
  const res = {
    setHeader(k, v) {
      headers[k] = v;
    },
    getHeader(k) {
      return headers[k];
    },
    status(code) {
      statusCode = code;
      return {
        end() {
          ended = true;
        },
      };
    },
  };
  mw(req, res, () => {
    throw new Error("next should not be called on OPTIONS");
  });
  assert.equal(statusCode, 200);
  assert.equal(ended, true);
  assert.equal(headers["Access-Control-Allow-Private-Network"], "true");
});
}
