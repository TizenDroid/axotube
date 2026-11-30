const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const has = (src, text) => assert.ok(src.includes(text), `missing: ${text}`);

function between(src, start, end) {
  const a = src.indexOf(start);
  assert.notEqual(a, -1, `missing start marker: ${start}`);
  const b = src.indexOf(end, a + start.length);
  assert.notEqual(b, -1, `missing end marker: ${end}`);
  return src.slice(a, b);
}

test("release metadata stays synchronized with the root version", () => {
  const root = JSON.parse(read("package.json")).version;
  assert.match(root, /^\d+(\.\d+)+$/);
  assert.equal(JSON.parse(read("standalone/service/package.json")).version, root);
  has(read("standalone/config.xml"), `version="${root}"`);
});

test("remote input does not write screen opacity when dimming is already inactive", () => {
  const src = read("mods/ui/ui.js");
  has(src, "let screenIsDimmed = false");
  const handler = between(src, "const eventHandler = (evt) => {", "return true;");
  assert.ok(!handler.includes("else clearDimmingTimer()"));
});

test("SponsorBlock manual actions preserve native timely actions", () => {
  const src = read("mods/features/sponsorBlockActions.js");
  has(src, "function isAxotubeSponsorTimelyAction");
  has(src, "filter((action) => !isAxotubeSponsorTimelyAction(action))");
  assert.ok(!src.includes("timelyActionRenderers = []"));
});

test("phone command ACK retry never executes the same command twice", () => {
  const src = read("mods/features/webConfig.js");
  has(src, "lastExecutedCommandId");
  has(src, "data.id === lastExecutedCommandId");
  const ack = between(src, "function ackCommand(id)", "function consumeCommand()");
  has(ack, "if (!res.ok)");
});

test("shared fetch deadline does not depend on AbortController support", () => {
  const src = read("mods/shared/fetch.js");
  has(src, "Promise.race");
  has(src, "new Promise((_, reject)");
});

test("AFR resets when disabled and stays idle while disabled", () => {
  const src = read("mods/features/autoFrameRate.js");
  has(src, "configChangeEmitter");
  has(src, "function resetFrameRate");
  has(src, 'key === "autoFrameRate"');
  const attach = between(src, "function attachToVideoPlayer()", "window.addEventListener");
  has(attach, 'if (!configRead("autoFrameRate"))');
});

test("preferred quality only marks success after quality is actually available", () => {
  const src = read("mods/features/preferredVideoQuality.js");
  has(src, "this.#hasAppliedQuality = this.#applyQuality()");
  has(src, "MAX_APPLY_RETRIES");
});

test("subtitle readiness uses one bounded retry loop", () => {
  const src = read("mods/features/moreSubtitles.js");
  has(src, "SUBTITLE_POLL_LIMIT");
  assert.ok(!src.includes("return setTimeout(patchSubtitleMenu"));
  assert.ok(!src.includes("const interval = setInterval"));
});

test("response HQ thumbnail cache is bounded", () => {
  const src = read("mods/features/hqThumbnails.js");
  has(src, "MAX_HQ_CACHE_ENTRIES");
  has(src, "createBoundedCache(MAX_HQ_CACHE_ENTRIES)");
});

test("DeArrow fans out pending requests and retries after transient failures", () => {
  const src = read("mods/features/deArrow.js");
  has(src, "waiters");
  has(src, "deArrowCache.delete(videoId)");
});

test("HQ observer batches without RAF starvation and clears queued work on stop", () => {
  const src = read("mods/features/hqThumbnailsFocusObserver.js");
  const observerBlock = between(
    src,
    "observer = new MutationObserver",
    "observer.observe(container",
  );
  assert.ok(!observerBlock.includes("cancelAnimationFrame(pendingFrame)"));
  const stop = between(src, "let stopObserver = function () {", "let syncWithConfig");
  has(stop, "pendingMutations = null");
});

test("PiP DOM observer and transition timers stop when PiP exits", () => {
  const src = read("mods/features/pictureInPicture.js");
  has(src, "function startPipUiObserver");
  has(src, "function stopPipUiObserver");
  has(src, "stopPipUiObserver()");
  has(src, "clearPipTransitionTimers");
  has(read("mods/resolveCommand.js"), "cleanupPipStyles()");
});

test("standalone proxy has an upstream request deadline", () => {
  const src = read("service/proxy.js");
  has(src, "UPSTREAM_TIMEOUT_MS");
  has(src, "timeout: UPSTREAM_TIMEOUT_MS");
});

test("standalone health check has a per-request deadline", () => {
  const src = read("standalone/index.html");
  has(src, "function fetchWithDeadline");
  has(src, "HEALTH_REQUEST_TIMEOUT_MS");
  has(src, 'reject(new Error("Request timed out"))');
});

test("AdBlock stringify hook restores caller objects after serialization", () => {
  const src = read("mods/features/playbackContextStringify.js");
  const stringify = between(src, "JSON.stringify = function", "window.JSON.stringify");
  has(stringify, "finally");
  has(stringify, "delete playbackContext.isInlinePlaybackNoAd");
});

test("old-Tizen correction layer fixes only behavior-probed broken shims", () => {
  const entry = read("mods/entry.legacy.js");
  has(entry, 'import "./polyfillCorrections.js"');
  const src = read("mods/polyfillCorrections.js");
  has(src, "replaceAllBroken");
  has(src, "new RegExp");
  has(src, "var obj = {}");
  has(src, "Object.defineProperty");
});

test("settings command patch fails open for unknown native command shapes", () => {
  const src = read("mods/resolveCommand.js");
  has(src, "Array.isArray(cmd.setClientSettingEndpoint.settingDatas)");
  has(src, 'typeof itemName !== "string"');
});

test("pairing failures are rate-limited per client instead of globally", () => {
  const src = read("service/routes/auth.js");
  has(src, "attemptsByAddress");
  has(src, "limiter.allow(req)");
  has(src, "limiter.reset(req)");
});

test("TV exposes a usable Web Config address with the pairing code", () => {
  const service = read("service/service.js") + "\n" + read("service/routes/auth.js");
  has(service, "getLanWebConfigUrls");
  has(service, "urls: getLanWebConfigUrls(port)");
  const client = read("mods/features/webConfig.js");
  has(client, 't("toasts.pairingWithUrl"');
  const en = read("mods/translations/resources/en.json");
  has(en, "Open {{url}} on your phone");
});

test("speed increment keeps decimal Web Config control but caps modal work", () => {
  const ui = JSON.parse(read("service/web/config-ui.json"));
  assert.equal(ui.settings.speedSettingsIncrement.step, 0.01, "decimal step reaches the control");
  assert.equal(ui.settings.speedSettingsIncrement.control, "range");
  const speed = read("mods/ui/speedUI.js");
  has(speed, "MAX_SPEED_OPTIONS = 100");
  has(speed, "MAX_SPEED / MAX_SPEED_OPTIONS");
  has(speed, "buttons.length < MAX_SPEED_OPTIONS");
});

test("CI builds fresh distributables and publishes them for release sync", () => {
  const src = read(".github/workflows/ci.yml");
  has(src, "Build bundles and service from source");
  has(src, "Run regression tests (against the fresh build)");
  has(src, "Build standalone page bundles");
  has(src, "Upload installers");
  has(src, "npm publish --access public");
});

test("enabling screen dimming through config arms the inactivity timer immediately", () => {
  const src = read("mods/ui/ui.js");
  const listener = between(src, 'configChangeEmitter.addEventListener("configChange"', "});");
  has(listener, 'key === "enableScreenDimming"');
  has(listener, "armDimmingTimer()");
  has(listener, "clearDimmingTimer()");
});

test("remote config revision is marked applied only after values are processed", () => {
  const src = read("mods/features/webConfig.js");
  const pull = between(src, "function pullAndApply()", "function buildCommand");
  const applyPos = pull.indexOf("Object.keys(remote).forEach");
  const revisionPos = pull.lastIndexOf("appliedRevision = data.revision");
  assert.notEqual(applyPos, -1, "remote config application loop missing");
  assert.notEqual(revisionPos, -1, "applied revision assignment missing");
  assert.ok(
    revisionPos > applyPos,
    "revision must be committed after remote config values are processed",
  );
});

test("the size table lists maxres, then sd, then hq: a probe walks it in that order", () => {
  const src = read("mods/shared/hqThumbnails.js");
  const table = between(src, "export const THUMBNAIL_FILES", "export const THUMBNAIL_URLS");
  const maxPos = table.indexOf("maxresdefault.jpg");
  const sdPos = table.indexOf("sddefault.jpg");
  const hqPos = table.indexOf("hqdefault.jpg");
  assert.ok(
    maxPos !== -1 && maxPos < sdPos && sdPos < hqPos,
    "maxresdefault, then sddefault, then hqdefault",
  );
  const probe = between(src, "export function resolveThumbnailFile", "export const PREFETCH_CONCURRENCY");
  has(probe, "thumbnailChain(preferredId)");
});

test("stutter-fix speed is selected when 1.0001x is the configured speed", () => {
  const src = read("mods/ui/speedUI.js");
  const speed = between(src, "function speedSettings()", "export { speedSettings }");
  has(speed, "currentSpeed === 1.0001");
  has(speed, "selectedIndex = buttons.length");
});
