// Guards for the timer consolidation and the early-bundle injection.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

test("SponsorBlock runs from media events and owns no timers: the bar is refreshed from timeupdate", () => {
  const src = read("mods/features/sponsorblock/controller.js") + "\n" + read("mods/features/sponsorblock.js");
  assert.ok(!src.includes("setInterval"), "no setInterval");
  assert.ok(src.includes("refreshBar()"), "bar refreshed from timeupdate, not a timer");
  assert.ok(src.includes("this.done["), "skips are tracked per segment");
});

test("preferred quality has no player polling; watchPlayer drives attachment", () => {
  const src = read("mods/features/preferredVideoQuality.js");
  assert.ok(!src.includes("setInterval"));
  assert.ok(!src.includes("pollForPlayer"));
  assert.ok(src.includes("watchPlayer((player) => this.#attachPlayer(player))"));
});

test("early-bundle features install once and reload only when the change matters", () => {
  const res = read("mods/features/experimentalResolution.js");
  assert.ok(res.includes("__axotubeResolutionOwner"));
  assert.ok(res.includes('key === "experimentalMaxResolution" && configRead("enableExperimentalResolution")'));
  const codec = read("mods/features/codecPreference.js");
  assert.ok(codec.includes("__axotubeCodecOwner"));
});

test("standalone proxy injects the early bundle right after <head>, before the main bundle", () => {
  const src = read("service/proxy/rewrite.js") + "\n" + read("service/proxy/bundleServe.js");
  assert.ok(src.includes("/<head(\\s[^>]*)?>/i"), "head regex is a real whitespace match");
  assert.ok(src.includes('"/axotube/early.js"'), "early bundle is served");
  const earlyAt = src.indexOf("var earlyTag");
  const mainAt = src.indexOf('out += \'<script src="http://localhost:\' + port + "/axotube/" + selectedBundle + \'"></script>\';');
  assert.ok(earlyAt !== -1 && mainAt !== -1 && earlyAt < mainAt, "early tag is built before the main tag");
});

test("rollup builds the main bundle and the early bundle, and the build copies early.js", () => {
  const rollup = read("mods/rollup.config.js");
  assert.ok(rollup.includes('input: "early.js"'));
  assert.ok(rollup.includes("../dist/early.js"));
  assert.ok(read("mods/early.js").includes("experimentalResolution.js"));
  assert.ok(read("scripts/build-standalone.js").includes("early.js"));
});

test("proxy reuses upstream connections and revalidates scripts with ETag/304", () => {
  const src = read("service/proxy.js") + "\n" + read("service/proxy/bundleServe.js");
  assert.ok(src.includes("new https.Agent({ keepAlive: true"), "keep-alive agent");
  assert.ok(src.includes("agent: upstreamAgent"), "agent is used for upstream fetches");
  assert.ok(src.includes('req.headers["if-none-match"] === etag'), "conditional request");
  assert.ok(src.includes("res.status(304)"), "304 response");
});

test("the native-parser rescan is bounded", () => {
  const src = read("mods/shared/responsePipeline.js");
  assert.ok(src.includes("if (checks >= PARSER_RESCAN_LIMIT) return;"));
});

test("shared service guards its DIAL listen so a busy port cannot crash the process", () => {
  const src = read("service/service.js");
  assert.ok(src.includes('dialListener.on("error"'), "error handler on the 8090 listener");
  assert.ok(src.includes("dialServer.startSsdp();"), "DIAL starts only after the port binds");
});
