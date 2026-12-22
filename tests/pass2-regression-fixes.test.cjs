const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");
const chrome47 = require("./support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..");

function importMod(relPath) {
  return import(pathToFileURL(path.join(ROOT, relPath)).href);
}

function loadLongPressModule() {
  const source = fs
    .readFileSync(path.join(ROOT, "mods/features/longPressMenu.js"), "utf8")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  const ctx = chrome47.createContext({
    configRead: () => true,
    cloneJSON: (value) => JSON.parse(JSON.stringify(value)),
    longPressData: (data) => ({ longPress: data }),
    queueMenuItem: () => ({}),
    showToast: () => {},
    t: (k) => k,
    Promise,
  });
  vm.runInContext(source, ctx, { filename: "longPressMenu.js" });
  return ctx;
}

test("xtagsDecoder: rejects negative/overflow 32-bit varints without hanging", async () => {
  const { decodeXtags, isAiSuperResolutionFormat } = await importMod("mods/shared/xtagsDecoder.js");
  // Wire type 2 (tag 0x0a) followed by a 5-byte varint with high bits set (0xff 0xff 0xff 0xff 0x0f -> -1 in signed 32-bit)
  const malicious = Buffer.from([0x0a, 0xff, 0xff, 0xff, 0xff, 0x0f, 0x01, 0x02]).toString("base64");
  const start = Date.now();
  const decoded = decodeXtags(malicious);
  assert.ok(Date.now() - start < 200, "decodeXtags must terminate immediately on overflow varint");
  assert.deepEqual(decoded, {});

  // Also test 0x80..0x80 0x10 (bit 4 set at shift 28 -> > 32 bits)
  const overflow = Buffer.from([0x0a, 0x80, 0x80, 0x80, 0x80, 0x10]).toString("base64");
  assert.deepEqual(decodeXtags(overflow), {});

  // Valid proto3 AI super-resolution tag still decodes properly
  assert.equal(isAiSuperResolutionFormat({ xtags: "CgcKAnNyEgEx" }), true);
  assert.deepEqual(decodeXtags("CgcKAnNyEgEx"), { sr: "1" });
});

test("dialServer: IPv6-mapped IPv4 subnet matching and multicast rejoin wiring", () => {
  const dialMod = require("../service/dialServer.js");
  const server = dialMod.createDialServer({ enableSsdp: false });
  const ifaces = [
    { address: "10.0.0.5", netmask: "255.255.255.0" },
    { address: "192.168.50.10", netmask: "255.255.255.0" },
  ];
  assert.equal(server.selectLocationIpForRemote("::ffff:192.168.50.99", ifaces), "192.168.50.10");
  assert.equal(server.selectLocationIpForRemote("[::ffff:192.168.50.42%eth0]", ifaces), "192.168.50.10");
  assert.equal(server.selectLocationIpForRemote("10.0.0.22", ifaces), "10.0.0.5");

  const src = fs.readFileSync(path.join(ROOT, "service/dialServer.js"), "utf8");
  assert.match(src, /rejoinSsdpMulticast\(sock\);/);
  assert.match(src, /ssdpRejoinTimer\s*=\s*setInterval/);
  assert.match(src, /clearInterval\(ssdpRejoinTimer\)/);
});

test("bundleUpdates: malformed non-empty SHA-256 fails closed instead of skipping verification", () => {
  const mod = require("../service/bundleUpdates.cjs");
  const expected = mod.extractExpectedSha256({ sha256: { "userScript.js": "not-a-valid-sha256" } }, "userScript.js");
  assert.equal(expected, "not-a-valid-sha256");
  assert.equal(mod.verifyDigest("AxoTube bundle content", expected), false);
  assert.equal(mod.extractExpectedSha256({ sha256: { "userScript.js": "   " } }, "userScript.js"), null);
});

test("longPressMenu: sends credentials: include, YouTubei headers, and handles circular objects", async () => {
  const ctx = loadLongPressModule();
  const cyclic = { text: { simpleText: "Not interested" }, feedbackToken: "tok_cycle" };
  cyclic.self = cyclic;
  const tokens = JSON.parse(JSON.stringify(ctx.extractFeedbackTokens(cyclic, "not interested")));
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].token, "tok_cycle");

  const calls = [];
  const res = await ctx.sendLongPressFeedback({
    videoId: "abc12345678",
    action: "AXO_NOT_INTERESTED",
    headers: { "X-Goog-AuthUser": "0" },
    fetch: async (url, init) => {
      calls.push({ url, init: JSON.parse(JSON.stringify(init)) });
      if (url.indexOf("get_panel") !== -1) {
        return { ok: true, json: async () => ({ text: { simpleText: "Not interested" }, feedbackToken: "fb_tok_1" }) };
      }
      return { ok: true, json: async () => ({}) };
    },
  });
  assert.equal(res.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.credentials, "include");
  assert.equal(calls[1].init.credentials, "include");
  assert.equal(calls[0].init.headers["X-Goog-AuthUser"], "0");
  assert.equal(calls[1].init.headers["X-Goog-AuthUser"], "0");
});

test("scheduleInterval calls pass (delayMs, callback) in liveTweaks, playerNotices, standaloneDiagnostics, androidTvUpgrades", () => {
  const files = [
    "mods/features/liveTweaks.js",
    "mods/features/playerNotices.js",
    "mods/features/standaloneDiagnostics.js",
    "mods/features/androidTvUpgrades.js",
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const badMatches = src.match(/scheduleInterval\(\s*(?:function\b|\(\s*\)\s*=>|watchNextTick\b)/g);
    assert.equal(badMatches, null, `${rel} has reversed scheduleInterval(cb, delayMs) arguments`);
  }
});
