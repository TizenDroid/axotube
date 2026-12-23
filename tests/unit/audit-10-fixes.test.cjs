"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");
const authHeaders = require(path.join(ROOT, "service", "proxy", "authHeaders.js"));
const launcher = require(path.join(ROOT, "service", "cdp", "launcher.js"));
const bundleUpdates = require(path.join(ROOT, "service", "bundleUpdates.cjs"));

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

test("CDP buildInjectedSource embeds early and main directly without eval()", () => {
  const src = launcher.buildInjectedSource("var __tEarly = 1;", "var __tMain = 2;");
  assert.equal(src.indexOf("(0, eval)"), -1, "must not use indirect eval");
  assert.equal(src.indexOf("eval("), -1, "must not call eval");
  assert.ok(src.indexOf("var __tEarly = 1;") !== -1);
  assert.ok(src.indexOf("var __tMain = 2;") !== -1);
});

test("bundleUpdater serializes overlapping check() and apply() without ENOENT race", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "axo-bundle-race-"));
  const bundledDir = path.join(tmpRoot, "bundled");
  const cacheDir = path.join(tmpRoot, "cache");
  fs.mkdirSync(bundledDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(path.join(bundledDir, "version.json"), JSON.stringify({ version: "1.91.0" }));
  fs.writeFileSync(path.join(bundledDir, "userScript.js"), "/* AxoTube */" + "x".repeat(1200));
  fs.writeFileSync(path.join(bundledDir, "early.js"), "/* AxoTube */" + "x".repeat(1200));

  let fetchCalls = 0;
  const updater = bundleUpdates.createBundleUpdater({
    bundledDir,
    cacheDir,
    packageName: "axotube",
    fetchText(url) {
      fetchCalls += 1;
      return new Promise((resolve, reject) => {
        setTimeout(() => {
          if (url.endsWith("package.json")) {
            resolve(JSON.stringify({ version: "1.92.0" }));
            return;
          }
          if (url.indexOf("/chunks/") !== -1) {
            const err = new Error("HTTP 404");
            err.status = 404;
            reject(err);
            return;
          }
          resolve("/* AxoTube 1.92.0 */" + "y".repeat(1200));
        }, 15);
      });
    },
  });

  const [r1, r2, r3] = await Promise.all([updater.check(), updater.apply(), updater.apply()]);
  assert.equal(r1.version, "1.92.0");
  assert.equal(r2.version, "1.92.0");
  assert.equal(r3.version, "1.92.0");
  assert.equal(updater.status().current, "1.92.0");
  assert.equal(updater.status().error, null);
  assert.ok(fetchCalls >= 1);
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test("static regression guards for frontend audit fixes (#1, #5, #6, #7, #8, #9, #10)", () => {
  const chunkLoader = fs.readFileSync(path.join(ROOT, "mods/core/chunkLoader.js"), "utf8");
  assert.ok(chunkLoader.includes("options && options.notifyUser"), "handleChunkError supports notifyUser toast");

  const updater = fs.readFileSync(path.join(ROOT, "mods/features/updater.js"), "utf8");
  assert.ok(updater.includes('t("toasts.checkingForUpdates")'), "manual checkForUpdates shows immediate checking toast");

  const playbackRecovery = fs.readFileSync(path.join(ROOT, "mods/features/playbackRecovery.js"), "utf8");
  assert.ok(playbackRecovery.includes("axotube_sabr_force_itag18"), "progressive360p persists to sessionStorage");
  assert.equal(playbackRecovery.includes("guestHandoff"), false, "dead guestHandoff removed");

  const streamFormats = fs.readFileSync(path.join(ROOT, "mods/features/streamFormats.js"), "utf8");
  assert.ok(streamFormats.includes("consumeForcedProgressiveFallback"), "streamFormats consumes progressive360p fallback");

  const cdnResilience = fs.readFileSync(path.join(ROOT, "mods/features/cdnResilience.js"), "utf8");
  assert.ok(cdnResilience.includes("stallEpisodeId"), "cdnResilience uses per-episode stall ID");
  assert.ok(cdnResilience.includes("lastObservedVideoHost"), "cdnResilience tracks MSE/SABR host from fetch");

  const metadata = fs.readFileSync(path.join(ROOT, "mods/ui/settings/metadata.js"), "utf8");
  const sections = fs.readFileSync(path.join(ROOT, "mods/ui/settings/sections.js"), "utf8");
  assert.ok(metadata.includes('import { isWebOS } from "../../shared/webos.js"'));
  assert.ok(sections.includes('import { isWebOS } from "../../shared/webos.js"'));

  const watchLazy = fs.readFileSync(path.join(ROOT, "mods/chunks/watchLazy.js"), "utf8");
  assert.ok(watchLazy.includes('export var closeChapterStrip = callIfLoaded("closeChapterStrip", undefined);'));

  const browseFeedsLazy = fs.readFileSync(path.join(ROOT, "mods/chunks/browseFeedsLazy.js"), "utf8");
  const peekBlock = browseFeedsLazy.slice(browseFeedsLazy.indexOf("export function applyDeArrowPeek"));
  assert.equal(peekBlock.slice(0, 260).includes("loadBrowseFeeds"), false, "applyDeArrowPeek must not eagerly load chunk");

  const resolveCmd = fs.readFileSync(path.join(ROOT, "mods/resolveCommand.js"), "utf8");
  assert.ok(resolveCmd.includes("t(\"toasts.continueWatchingRemoved\")"));
  assert.ok(resolveCmd.includes("res.then(finishRemove)"));

  const renderers = fs.readFileSync(path.join(ROOT, "mods/ui/settings/renderers.js"), "utf8");
  const actions = fs.readFileSync(path.join(ROOT, "mods/ui/settings/actions.js"), "utf8");
  assert.ok(renderers.includes("index: 0") && renderers.includes("index: 2"));
  assert.ok(actions.includes("typeof p.index === \"number\" ? p.index : 1"));
});
