"use strict";

// --- Merged from proxy-fixes.test.cjs ---
{
// The proxy's changed functions, run for real. They are cut out of service/proxy.js
// by name, so the tests exercise the shipped code rather than a copy.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const URL = require("node:url");

const { readProxyAll } = require("../support/service-source.cjs");
const SRC = readProxyAll();

// Returns the source of a top-level "function name(...) { ... }" by brace matching.
function functionSource(name) {
  const start = SRC.indexOf("function " + name + "(");
  if (start === -1) throw new Error("missing " + name);
  let depth = 0;
  let i = SRC.indexOf("{", start);
  for (; i < SRC.length; i++) {
    if (SRC[i] === "{") depth++;
    else if (SRC[i] === "}") {
      depth--;
      if (depth === 0) return SRC.slice(start, i + 1);
    }
  }
  throw new Error("unterminated " + name);
}

const corsTarget = require(path.join(__dirname, "..", "..", "service", "proxy", "authHeaders.js"));

test("plain http to an allowed host is upgraded to https", () => {
  const p = corsTarget.parseCorsTarget("http://www.youtube.com/api/stats/watchtime?x=1");
  assert.ok(p, "accepted");
  assert.equal(p.protocol, "https:");
  assert.equal(p.hostname, "www.youtube.com");
  assert.equal(p.path, "/api/stats/watchtime?x=1");
});

test("an explicit :80 on an upgraded http URL is dropped, so it reaches the https port", () => {
  const p = corsTarget.parseCorsTarget("http://www.youtube.com:80/x");
  assert.ok(p);
  assert.equal(p.port, null);
  assert.equal(p.protocol, "https:");
});

test("the upgrade also covers googlevideo hosts and percent-encoded targets", () => {
  assert.equal(corsTarget.parseCorsTarget("http://rr4---sn-test.googlevideo.com/y").protocol, "https:");
  assert.equal(corsTarget.parseCorsTarget(encodeURIComponent("http://www.gstatic.com/a")).protocol, "https:");
});

test("hosts outside the allowlist, and private addresses, are still refused", () => {
  assert.equal(corsTarget.parseCorsTarget("http://evil.example.com/x"), null);
  assert.equal(corsTarget.parseCorsTarget("http://127.0.0.1/x"), null);
  assert.equal(corsTarget.parseCorsTarget("http://localhost/x"), null);
  assert.equal(corsTarget.parseCorsTarget("http://10.0.0.1/x"), null);
  assert.equal(corsTarget.parseCorsTarget("https://user:pw@www.youtube.com/x"), null, "credentials refused");
});

test("a stale keep-alive reset is retried once, and the second answer is used", async () => {
  let calls = 0;
  const fakeFetch = (url) => {
    calls++;
    if (calls === 1) return Promise.reject(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }));
    return Promise.resolve({ status: 206 });
  };
  const run = new Function("fetch", functionSource("fetchUpstream") + "\nreturn fetchUpstream;")(fakeFetch);
  const res = await run("https://www.youtube.com/x", { headers: {} }, 1);
  assert.equal(res.status, 206);
  assert.equal(calls, 2);
});

test("a request with a body is never replayed", async () => {
  let calls = 0;
  const run = new Function("fetch", functionSource("fetchUpstream") + "\nreturn fetchUpstream;")(() => {
    calls++;
    return Promise.reject(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }));
  });
  await assert.rejects(run("https://www.youtube.com/x", { body: { pipe() {} } }, 1));
  assert.equal(calls, 1);
});

test("other failures are not retried", async () => {
  let calls = 0;
  const run = new Function("fetch", functionSource("fetchUpstream") + "\nreturn fetchUpstream;")(() => {
    calls++;
    return Promise.reject(new Error("getaddrinfo ENOTFOUND"));
  });
  await assert.rejects(run("https://www.youtube.com/x", {}, 1));
  assert.equal(calls, 1);
});

function headersOf(map) {
  return { get: (k) => (Object.prototype.hasOwnProperty.call(map, k.toLowerCase()) ? map[k.toLowerCase()] : null) };
}

function captureWarnings(fn) {
  const lines = [];
  const original = console.warn;
  console.warn = (m) => lines.push(String(m));
  try {
    fn();
  } finally {
    console.warn = original;
  }
  return lines;
}

const logSuspiciousMedia = new Function("URL", "diagnostics", functionSource("logSuspiciousMedia") + "\nreturn logSuspiciousMedia;")(URL, { record() {} });

test("a small range answer on videoplayback is logged, with its range and length", () => {
  const lines = captureWarnings(() => logSuspiciousMedia(
    { headers: { range: "bytes=1000-2000" } },
    "https://rr4.googlevideo.com/videoplayback?rn=13&id=x",
    { status: 200, headers: headersOf({ "content-length": "1234" }) },
  ));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /200 \/videoplayback range=bytes=1000-2000 length=1234/);
});

test("a normal-sized range answer is not logged", () => {
  const lines = captureWarnings(() => logSuspiciousMedia(
    { headers: { range: "bytes=0-99999" } },
    "https://rr4.googlevideo.com/videoplayback?rn=1",
    { status: 206, headers: headersOf({ "content-length": "90000" }) },
  ));
  assert.equal(lines.length, 0);
});

test("an error status is logged even with no content-length, and the length reads as unknown", () => {
  const lines = captureWarnings(() => logSuspiciousMedia(
    { headers: {} },
    "https://www.youtube.com/api/stats/watchtime",
    { status: 502, headers: headersOf({}) },
  ));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /502 \/api\/stats\/watchtime range=- length=\?/);
});
}

// --- Merged from proxy-rewrite-regressions.test.cjs ---
{
// Regression checks for the standalone rewrite and early-bundle fixes:
// - the redirector host is prefixed once, not twice;
// - an euri value that contains an argument list is left alone instead of being
//   cut at its inner comma (which produced invalid JavaScript);
// - the early bundle loads the polyfills before config.js needs EventTarget;
// - WGT toasts and phone commands are gated on the Tizen web API too.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

// Load rewriteTrustedText from the real proxy source, so the test exercises the
// code that ships rather than a copy of it.
function loadRewriteTrustedText() {
  const rw = require(path.join(ROOT, "service/proxy/rewrite.js"));
  return (text) => rw.rewriteTrustedText(text, 8081);
}

test("the redirector host is prefixed exactly once", () => {
  const rewrite = loadRewriteTrustedText();
  const prefix = "http://localhost:8081/cors-bypass/https://redirector.googlevideo.com";
  const out = rewrite('a="https://redirector.googlevideo.com/initplayback?x=1";');
  assert.ok(out.includes('"' + prefix + '/initplayback?x=1"'), out);
  assert.ok(!out.includes("https://http://"), "no doubled scheme");
  assert.equal(out.split("/cors-bypass/").length - 1, 1, "one cors-bypass prefix");
});

test("a bare redirector hostname is still prefixed", () => {
  const rewrite = loadRewriteTrustedText();
  const out = rewrite('a="redirector.googlevideo.com/x";');
  assert.ok(out.includes("http://localhost:8081/cors-bypass/https://redirector.googlevideo.com/x"), out);
});

test("euri values with an argument list are not cut into invalid JavaScript", () => {
  const rewrite = loadRewriteTrustedText();
  const input = "{euri:f(x,y),c:1}";
  const out = rewrite(input);
  assert.equal(out, input, "left unchanged");
  assert.doesNotThrow(() => new Function("return " + out));
});

test("a simple euri value is still rewritten to the youtube.com origin, and stays valid", () => {
  const rewrite = loadRewriteTrustedText();
  const out = rewrite("{euri:a.b,c:1}");
  assert.ok(out.includes('euri:document.location.toString().replace("http://localhost:8081", "https://www.youtube.com"),c:1'), out);
  assert.doesNotThrow(() => new Function("return " + out));
});

test("the Java proxy uses the same euri rule as the Node proxy", () => {
  const java = read("android/app/src/main/java/org/axotube/tv/LocalProxy.java");
  assert.ok(java.includes('"euri:(?:[^,(){}]+|[\\\\w$.]+\\\\(\\\\)),"'), "Java euri pattern matches proxy.js");
  assert.ok(!java.includes('"euri:[^,]+,"'), "old unanchored pattern removed");
});

test("early.js stays zero-dependency without polyfills or config.js", () => {
  const early = read("mods/early.js");
  assert.equal(early.includes('import "./polyfills.js"'), false, "early.js should not import polyfills.js");
  assert.equal(early.includes('from "./config.js"'), false, "early.js should not import config.js");
  assert.ok(early.includes("experimentalResolutionEarly.js"), "early.js imports experimentalResolutionEarly.js");
  assert.ok(early.includes("codecPreferenceEarly.js"), "early.js imports codecPreferenceEarly.js");
  assert.ok(early.includes("youtubeTurboEarly.js"), "early.js imports youtubeTurboEarly.js");
});

test("the service is reached from the WGT page, not only from the native host", () => {
  const webConfig = read("mods/features/webConfig.js");
  assert.match(webConfig, /typeof window\.tizen !== "undefined"/);
  // The native-host check is kept, so the Tizen module path is unchanged.
  assert.match(webConfig, /!!nativeHost\(\)/);
});
}

// --- Merged from proxy-seek.test.cjs ---
{
// The proxy's media path, end to end, through a fake upstream: parallel Range
// requests as a seek makes them, a stale-socket retry during a range request,
// redirects, an http:// target, errors, and the small-answer log.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const lock = require(path.join(ROOT, "tests", "support", "port-lock.cjs"));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function bodyFor(start, end) {
  const b = Buffer.alloc(end - start + 1);
  for (let i = 0; i < b.length; i++) b[i] = (start + i) % 251;
  return b;
}

function startProxy() {
  const child = spawn(process.execPath, [path.join(ROOT, "tests", "support", "proxy-upstream-harness.cjs")], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const out = { text: "" };
  child.stdout.on("data", (c) => { out.text += c.toString("utf8"); });
  child.stderr.on("data", (c) => { out.text += c.toString("utf8"); });
  out.stop = () => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once("exit", () => resolve());
    child.kill("SIGKILL");
  });
  return out;
}

async function waitForProxy() {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const ok = await new Promise((resolve) => {
      const req = http.get("http://127.0.0.1:8081/axotube/health", (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      });
      req.on("error", () => resolve(false));
      req.setTimeout(1000, () => { req.abort(); resolve(false); });
    });
    if (ok) return;
    await sleep(150);
  }
  throw new Error("proxy did not start");
}

// GET through the proxy. Resolves { status, headers, body (Buffer) }.
function get(pathAndQuery, headers) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port: 8081, path: pathAndQuery, headers: headers || {} }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on("error", reject);
    });
    req.on("error", reject);
  });
}

const MEDIA = "/cors-bypass/https://rr1---sn-test.googlevideo.com/videoplayback?";

async function withProxy(fn) {
  await lock.acquire();
  const proxy = startProxy();
  try {
    await waitForProxy();
    return await fn(proxy);
  } finally {
    await proxy.stop();
    lock.release();
  }
}

test("parallel range requests, as a seek sends them, each get their own bytes and 206", { timeout: 60000 }, async () => {
  await withProxy(async (proxy) => {
    const ranges = [[1000, 1999], [3000, 3099], [0, 499]];
    const results = await Promise.all(ranges.map(([a, b]) =>
      get(MEDIA + "rn=1&id=seek", { range: "bytes=" + a + "-" + b })));
    results.forEach((r, i) => {
      const [a, b] = ranges[i];
      assert.equal(r.status, 206, "range " + a + "-" + b);
      assert.equal(r.headers["content-range"], "bytes " + a + "-" + b + "/5000");
      assert.equal(r.body.length, b - a + 1, "length of " + a + "-" + b);
      assert.ok(r.body.equals(bodyFor(a, b)), "bytes of " + a + "-" + b);
    });
    assert.match(proxy.text, /upstream GET https:\/\/rr1---sn-test\.googlevideo\.com\/videoplayback rn=1 range=bytes=1000-1999/);
  });
});

test("a range request whose reused socket was reset is retried once and still answers", { timeout: 60000 }, async () => {
  await withProxy(async (proxy) => {
    const r = await get(MEDIA + "rn=7", { range: "bytes=100-199" });
    assert.equal(r.status, 206);
    assert.ok(r.body.equals(bodyFor(100, 199)));
    const attempts = proxy.text.split("\n").filter((l) => /upstream GET .*rn=7/.test(l));
    assert.equal(attempts.length, 2, "the reset request was sent twice");
  });
});

test("an http:// media target goes upstream over https", { timeout: 60000 }, async () => {
  await withProxy(async (proxy) => {
    const r = await get("/cors-bypass/http://rr1---sn-test.googlevideo.com/videoplayback?rn=2", { range: "bytes=0-9" });
    assert.equal(r.status, 206);
    assert.match(proxy.text, /upstream GET https:\/\/rr1---sn-test\.googlevideo\.com\/videoplayback rn=2/);
    assert.doesNotMatch(proxy.text, /upstream GET http:\/\//);
  });
});

test("a redirect to another media host stays on the proxy", { timeout: 60000 }, async () => {
  await withProxy(async () => {
    const r = await get("/cors-bypass/https://rr1---sn-test.googlevideo.com/redirect");
    assert.equal(r.status, 302);
    assert.equal(r.headers.location, "http://127.0.0.1:8081/cors-bypass/https://rr2---sn-test.googlevideo.com/videoplayback?rn=99");
  });
});

test("an upstream error is passed on and logged with its status", { timeout: 60000 }, async () => {
  await withProxy(async (proxy) => {
    const r = await get(MEDIA + "rn=403", { range: "bytes=0-9" });
    assert.equal(r.status, 403);
    assert.match(proxy.text, /\[AxoTube:proxy\] 403 \/videoplayback range=bytes=0-9 length=\?/);
  });
});

test("a much-too-small range answer is logged for the seek investigation", { timeout: 60000 }, async () => {
  await withProxy(async (proxy) => {
    const r = await get(MEDIA + "rn=tiny", { range: "bytes=1000-4999" });
    assert.equal(r.status, 206);
    // The fake answers the first 1200 bytes of the file, so a range starting at 1000
    // gets 200 bytes back: far less than asked for.
    assert.match(proxy.text, /\[AxoTube:proxy\] 206 \/videoplayback range=bytes=1000-4999 length=200/);
  });
});

test("hosts outside the allowlist are still refused", { timeout: 60000 }, async () => {
  await withProxy(async () => {
    const r = await get("/cors-bypass/https://evil.example.com/videoplayback?rn=1");
    assert.equal(r.status, 403);
  });
});
}

// --- Merged from post-body-retry.test.cjs ---
{
// A POST whose body was buffered is retried once after a reset on a reused
// socket (the seek failure). A streamed body is still not retried.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");
// Normalise first: a Windows checkout holds CRLF, and the slice below looks for "\n}\n".
const code = fs.readFileSync(path.join(ROOT, "service/proxy.js"), "utf8").replace(/\r\n/g, "\n");

function loadFetchUpstream(fakeFetch) {
  const start = code.indexOf("function fetchUpstream(url, options, retriesLeft)");
  assert.ok(start >= 0, "fetchUpstream exists");
  const end = code.indexOf("\n}\n", start) + 3;
  return new Function("fetch", code.slice(start, end) + "\nreturn fetchUpstream;")(fakeFetch);
}

function resetError() {
  const e = new Error("socket hang up");
  e.code = "ECONNRESET";
  return e;
}

test("a buffered POST body is sent again after a stale-socket reset", async () => {
  const bodies = [];
  let calls = 0;
  const fakeFetch = (url, options) => {
    calls += 1;
    bodies.push(options.body);
    if (calls === 1) return Promise.reject(resetError());
    return Promise.resolve({ status: 200 });
  };
  const fetchUpstream = loadFetchUpstream(fakeFetch);
  const body = Buffer.from("segment-request");
  const res = await fetchUpstream("https://rr1.googlevideo.com/videoplayback", { body }, 1);
  assert.equal(res.status, 200);
  assert.equal(calls, 2);
  assert.equal(bodies[1].toString(), "segment-request");
});

test("a streamed POST body is still not retried", async () => {
  let calls = 0;
  const fakeFetch = () => {
    calls += 1;
    return Promise.reject(resetError());
  };
  const fetchUpstream = loadFetchUpstream(fakeFetch);
  await assert.rejects(fetchUpstream("https://rr1.googlevideo.com/videoplayback", { body: { pipe() {} } }, 1));
  assert.equal(calls, 1);
});

test("the proxy buffers the body before forwarding it", () => {
  assert.ok(code.includes("req.rawBody = Buffer.concat(chunks);"), "body is buffered");
  assert.ok(code.includes("body: hasBody ? req.rawBody : undefined,"), "buffered body is forwarded");
});
}
