"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const zlib = require("node:zlib");
const { Readable } = require("node:stream");
const acorn = require(path.resolve(__dirname, "..", "service", "node_modules", "acorn"));

const ROOT = path.resolve(__dirname, "..");
const SERVICE_DIR = path.join(ROOT, "service");

function collectJsFiles(dir, out) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "vendor" || entry.name === "bundle-cache") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectJsFiles(full, out);
    } else if (entry.name.endsWith(".js") || entry.name.endsWith(".cjs")) {
      out.push(full);
    }
  }
  return out;
}

test("zero express, cors, node-fetch, peer-dial, peer-ssdp, or uuid imports in service/", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(SERVICE_DIR, "package.json"), "utf8"));
  const deps = Object.keys(pkg.dependencies || {});
  for (const banned of [
    "express",
    "cors",
    "node-fetch",
    "@patrickkfkan/peer-dial",
    "@patrickkfkan/peer-ssdp",
    "uuid",
  ]) {
    assert.ok(!deps.includes(banned), "service/package.json must not depend on " + banned);
  }

  const files = collectJsFiles(SERVICE_DIR, []);
  const bannedRequire = /require\(\s*["'](?:express|cors|node-fetch|@patrickkfkan\/peer-dial|@patrickkfkan\/peer-ssdp|uuid)["']\s*\)/;
  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(src, bannedRequire, "banned dependency required in " + path.relative(ROOT, file));
  }
});

test("all non-vendor service/**/*.js files and built bundles parse strictly as ES5 (acorn ecmaVersion: 5)", () => {
  const files = collectJsFiles(SERVICE_DIR, []);
  files.push(
    path.join(ROOT, "dist", "service.js"),
    path.join(ROOT, "standalone", "service", "dist", "core.js"),
    path.join(ROOT, "webos", "dist-service", "index.js")
  );
  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    assert.doesNotThrow(
      () => acorn.parse(src, { ecmaVersion: 5, sourceType: "script" }),
      path.relative(ROOT, file) + " must parse cleanly as ES5"
    );
  }
});

test("service/httpRouter.js handles routes, params, query, CORS, JSON limits, and error middleware", async () => {
  const httpRouter = require(path.join(SERVICE_DIR, "httpRouter.js"));
  const app = httpRouter();
  app.use(httpRouter.cors({ origin: "*", optionsSuccessStatus: 204 }));
  app.use(httpRouter.json({ limit: "64b" }));

  app.use("/api", function (req, res, next) {
    res.setHeader("X-Api-Mw", "yes");
    next();
  });

  app.get("/api/items/:id", function (req, res) {
    res.json({ id: req.params.id, q: req.query.q || "", hdr: req.get("X-Test") || "" });
  });

  app.post("/api/echo", function (req, res) {
    res.status(201).json({ received: req.body });
  });

  app.delete("/api/items/:id", function (req, res) {
    res.status(200).json({ deleted: req.params.id });
  });

  app.use(function (err, req, res, _next) {
    res.status(err.status || 400).json({ ok: false, error: err.message });
  });

  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = "http://127.0.0.1:" + server.address().port;

  try {
    const r1 = await fetch(base + "/api/items/42?q=hello", { headers: { "X-Test": "ok" } });
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get("x-api-mw"), "yes");
    assert.equal(r1.headers.get("access-control-allow-origin"), "*");
    assert.deepEqual(await r1.json(), { id: "42", q: "hello", hdr: "ok" });

    const rOpt = await fetch(base + "/api/items/42", {
      method: "OPTIONS",
      headers: { "Access-Control-Request-Headers": "X-Custom" },
    });
    assert.equal(rOpt.status, 204);
    assert.equal(rOpt.headers.get("access-control-allow-headers"), "X-Custom");

    const rPost = await fetch(base + "/api/echo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ a: 1 }),
    });
    assert.equal(rPost.status, 201);
    assert.deepEqual(await rPost.json(), { received: { a: 1 } });

    const rBadJson = await fetch(base + "/api/echo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad-json",
    });
    assert.equal(rBadJson.status, 400);
    assert.equal((await rBadJson.json()).ok, false);

    const rTooBig = await fetch(base + "/api/echo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ big: "x".repeat(128) }),
    });
    assert.equal(rTooBig.status, 413);

    const rDel = await fetch(base + "/api/items/99", { method: "DELETE" });
    assert.equal(rDel.status, 200);
    assert.deepEqual(await rDel.json(), { deleted: "99" });

    const r404 = await fetch(base + "/nope");
    assert.equal(r404.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("service/httpClient.js supports redirects, gzip, raw passthrough, timeouts, and abort", async () => {
  const httpClient = require(path.join(SERVICE_DIR, "httpClient.js"));

  const server = http.createServer((req, res) => {
    if (req.url === "/redirect") {
      res.writeHead(302, { Location: "/json" });
      res.end();
      return;
    }
    if (req.url === "/json") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, from: "server" }));
      return;
    }
    if (req.url === "/gzip") {
      const gz = zlib.gzipSync(Buffer.from("hello-gzip", "utf8"));
      res.writeHead(200, { "Content-Type": "text/plain", "Content-Encoding": "gzip" });
      res.end(gz);
      return;
    }
    if (req.url === "/slow") {
      setTimeout(() => {
        if (!res.finished) {
          res.writeHead(200);
          res.end("late");
        }
      }, 400);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;

  try {
    const rFollow = await httpClient(base + "/redirect");
    assert.equal(rFollow.status, 200);
    assert.deepEqual(await rFollow.json(), { ok: true, from: "server" });

    const rManual = await httpClient(base + "/redirect", { redirect: "manual" });
    assert.equal(rManual.status, 302);
    assert.equal(rManual.headers.get("location"), "/json");
    rManual.body.resume();

    const rGz = await httpClient(base + "/gzip");
    assert.equal(await rGz.text(), "hello-gzip");

    const rRaw = await httpClient(base + "/gzip", { decompress: false });
    const rawBuf = await rRaw.buffer();
    assert.equal(zlib.gunzipSync(rawBuf).toString("utf8"), "hello-gzip");

    await assert.rejects(
      () => httpClient(base + "/slow", { timeout: 60 }),
      (err) => err && err.code === "ETIMEDOUT"
    );

    const ac = httpClient.createAbortController();
    setTimeout(() => ac.abort(), 40);
    await assert.rejects(
      () => httpClient(base + "/slow", { signal: ac.signal }),
      (err) => err && err.name === "AbortError"
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("service/proxy.js streams binary/image responses directly without buffering and aborts upstream on client disconnect", async () => {
  const realHttpClient = require(path.join(SERVICE_DIR, "httpClient.js"));
  const proxyPath = path.join(SERVICE_DIR, "proxy.js");
  const clientPath = path.resolve(SERVICE_DIR, "httpClient.js");

  // Validate shouldRewriteResponse classification by loading proxy in an isolated mock of httpClient.
  let upstreamReleaseSecondChunk = null;
  let upstreamAborted = false;

  const mockClient = function (url, opts) {
    if (String(url).indexOf("yt3.ggpht.com/thumb.jpg") !== -1) {
      let chunkCount = 0;
      const stream = new Readable({
        read() {
          if (chunkCount === 0) {
            chunkCount += 1;
            this.push(Buffer.from("CHUNK1-IMAGE-BYTES-"));
          } else if (chunkCount === 1) {
            chunkCount += 1;
            upstreamReleaseSecondChunk = () => {
              this.push(Buffer.from("CHUNK2-END"));
              this.push(null);
            };
          }
        },
      });
      if (opts && opts.signal) {
        opts.signal.addEventListener("abort", () => {
          upstreamAborted = true;
          stream.destroy();
        });
      }
      return Promise.resolve({
        status: 200,
        ok: true,
        headers: {
          get: (k) => {
            const lower = k.toLowerCase();
            if (lower === "content-type") return "image/jpeg";
            if (lower === "content-length") return "29";
            return null;
          },
          raw: () => ({
            "content-type": ["image/jpeg"],
            "content-length": ["29"],
          }),
        },
        body: stream,
      });
    }
    if (String(url).indexOf("yt3.ggpht.com/abort-me.bin") !== -1) {
      const stream = new Readable({ read() {} });
      stream.push(Buffer.from("PARTIAL"));
      if (opts && opts.signal) {
        opts.signal.addEventListener("abort", () => {
          upstreamAborted = true;
          stream.destroy();
        });
      }
      return Promise.resolve({
        status: 200,
        ok: true,
        headers: {
          get: (k) => (k.toLowerCase() === "content-type" ? "application/octet-stream" : null),
          raw: () => ({ "content-type": ["application/octet-stream"] }),
        },
        body: stream,
      });
    }
    return Promise.reject(new Error("offline"));
  };
  mockClient.fetch = mockClient;
  mockClient.createAbortController = realHttpClient.createAbortController;
  mockClient.decompressStream = realHttpClient.decompressStream;

  const origClientCache = require.cache[clientPath];
  const origProxyCache = require.cache[proxyPath];
  require.cache[clientPath] = { id: clientPath, filename: clientPath, loaded: true, exports: mockClient };
  delete require.cache[proxyPath];

  const proxyMod = require(proxyPath);
  const testServer = http.createServer(proxyMod.app);
  await new Promise((resolve) => testServer.listen(0, "127.0.0.1", resolve));
  const port = testServer.address().port;

  try {
    // 1. Verify shouldRewriteResponse classifications
    assert.equal(proxyMod.shouldRewriteResponse("image/jpeg", 200, "GET"), false);
    assert.equal(proxyMod.shouldRewriteResponse("image/webp", 200, "GET"), false);
    assert.equal(proxyMod.shouldRewriteResponse("video/mp4", 206, "GET"), false);
    assert.equal(proxyMod.shouldRewriteResponse("audio/webm", 206, "GET"), false);
    assert.equal(proxyMod.shouldRewriteResponse("font/woff2", 200, "GET"), false);
    assert.equal(proxyMod.shouldRewriteResponse("application/octet-stream", 200, "GET"), false);
    assert.equal(proxyMod.shouldRewriteResponse("text/html", 302, "GET"), false);
    assert.equal(proxyMod.shouldRewriteResponse("text/html", 200, "HEAD"), false);
    assert.equal(proxyMod.shouldRewriteResponse("text/html; charset=utf-8", 200, "GET"), true);
    assert.equal(proxyMod.shouldRewriteResponse("application/json", 200, "POST"), true);
    assert.equal(proxyMod.shouldRewriteResponse("application/javascript", 200, "GET"), true);
    assert.equal(proxyMod.shouldRewriteResponse("text/css", 200, "GET"), true);

    // 2. Verify chunk-by-chunk streaming passthrough (chunk 1 arrives BEFORE chunk 2 is emitted upstream!)
    const streamed = await new Promise((resolve, reject) => {
      const req = http.get(
        { host: "127.0.0.1", port, path: "/cors-bypass/https://yt3.ggpht.com/thumb.jpg" },
        (res) => {
          assert.equal(res.statusCode, 200);
          assert.equal(res.headers["content-type"], "image/jpeg");
          assert.equal(res.headers["content-length"], "29");
          const chunks = [];
          let released = false;
          res.on("data", (chunk) => {
            chunks.push(chunk);
            if (!released) {
              released = true;
              // Receiving data while upstream hasn't ended proves zero full-body buffering!
              assert.ok(typeof upstreamReleaseSecondChunk === "function", "chunk 1 arrived before upstream ended");
              upstreamReleaseSecondChunk();
            }
          });
          res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
          res.on("error", reject);
        }
      );
      req.on("error", reject);
    });
    assert.equal(streamed, "CHUNK1-IMAGE-BYTES-CHUNK2-END");

    // 3. Verify client disconnect mid-stream aborts upstream request cleanly
    upstreamAborted = false;
    await new Promise((resolve) => {
      const req = http.get(
        { host: "127.0.0.1", port, path: "/cors-bypass/https://yt3.ggpht.com/abort-me.bin" },
        (res) => {
          res.once("data", () => {
            req.destroy();
            setTimeout(resolve, 60);
          });
        }
      );
      req.on("error", () => {});
    });
    assert.equal(upstreamAborted, true, "aborting client request must abort upstream request");
  } finally {
    await new Promise((resolve) => testServer.close(resolve));
    await new Promise((resolve) => proxyMod.stop(resolve));
    if (origClientCache) require.cache[clientPath] = origClientCache;
    else delete require.cache[clientPath];
    if (origProxyCache) require.cache[proxyPath] = origProxyCache;
    else delete require.cache[proxyPath];
  }
});
