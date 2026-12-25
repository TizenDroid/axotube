"use strict";

// --- Merged from ua-platform.test.cjs ---
{
// The user agent check, per platform. On Tizen the module sets the agent and reloads once. On
// Android the app sets it natively, so the module only checks what the page reports.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { blankSyntax } = require("../support/module-source.cjs");

const ROOT = path.join(__dirname, "..", "..");
const SOURCE = blankSyntax(fs.readFileSync(path.join(ROOT, "mods/core/runtimeState.js"), "utf8")) + "\n" + blankSyntax(fs.readFileSync(path.join(ROOT, "mods/features/userAgentSpoofing.js"), "utf8")) + "\n;exposeDebugHandle(window);initUserAgentSpoofing();";
const TV = "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.3 (KHTML, like Gecko) SamsungBrowser/2.1 TV Safari/537.3";
const WV = "Mozilla/5.0 (Linux; Android 14; SM-S911B; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/125.0.6422.147 Mobile Safari/537.36";
const WV_STRIPPED = WV.replace("; wv", "");

function run({ profile, userAgent, tizen }) {
  const win = { tizen: tizen ? { websetting: { setUserAgentString: (ua) => (win.set = ua) } } : undefined };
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
    SOURCE,
  )(
    (k) => (k === "userAgentProfile" ? profile : undefined),
    win,
    { userAgent },
    { reload: () => reloads++ },
    { getItem: (k) => store[k] || null, setItem: (k, v) => (store[k] = v) },
    () => false,
    console,
  );
  return { status: win.__AXOTUBE__.userAgent.status, reloads, set: win.set };
}

const ANDROID_TV = "Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 TV Safari/537.36";

test("Android: auto is the Android TV agent, and the page reports it", () => {
  assert.deepEqual(run({ profile: "auto", userAgent: ANDROID_TV }), { status: "applied", reloads: 0, set: undefined });
});

test("Android: auto with the WebView's own agent is reported as not applied, not overridden", () => {
  assert.deepEqual(run({ profile: "auto", userAgent: WV }), { status: "not-applied", reloads: 0, set: undefined });
});

test("Android: android is the phone layout: the WebView agent with the wv marker removed", () => {
  assert.deepEqual(run({ profile: "android", userAgent: WV_STRIPPED }), { status: "applied", reloads: 0, set: undefined });
});

test("Android: the Samsung profile is checked against the TV agent", () => {
  assert.equal(run({ profile: "samsung", userAgent: TV }).status, "applied");
});

test("Tizen: the profile's agent is set once and the page reloads to pick it up", () => {
  const r = run({ profile: "auto", userAgent: WV, tizen: true });
  assert.equal(r.set, TV);
  assert.equal(r.reloads, 1);
});
}

// --- Merged from ua-profile.test.cjs ---
{
// The user agent profile selector: schema, phone page, and APK wiring.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { validateConfigValue } = require("../../shared/configPolicy.js");

const root = path.join(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const schema = JSON.parse(read("config-schema.json"));

test("schema defines userAgentProfile with auto as the default", () => {
  assert.equal(schema.defaults.userAgentProfile, "auto");
  assert.deepEqual(schema.enums.userAgentProfile, ["auto", "samsung", "android", "ps4", "rotate"]);
});

test("shared validation accepts only the three profiles", () => {
  for (const ok of ["auto", "samsung", "android"]) {
    assert.equal(validateConfigValue("userAgentProfile", ok), true, ok);
  }
  assert.equal(validateConfigValue("userAgentProfile", "chrome"), false);
  assert.equal(validateConfigValue("userAgentProfile", 1), false);
});

test("phone settings page lists the key in a category", () => {
  const ui = JSON.parse(read("service/web/config-ui.json"));
  assert.equal(ui.settings.userAgentProfile.section, "system");
  assert.ok(ui.sections.some((s) => s.id === "system"), "System section exists");
});

test("MainActivity resolves the profile and no longer hardcodes the TV agent", () => {
  const src = read("android/app/src/main/java/org/axotube/tv/MainActivity.java");
  assert.ok(src.includes("static String resolveUserAgent(String profile, String webViewDefault)"));
  assert.ok(src.includes('replace("; wv", "")'), "embedded-WebView marker must be removed");
  assert.equal(src.includes("setUserAgentString(TV_USER_AGENT)"), false);
  assert.ok(src.includes("WebSettings.getDefaultUserAgent(this)"));
});

test("ControlServer runs the save hook only when config changed", () => {
  const src = read("android/app/src/main/java/org/axotube/tv/ControlServer.java");
  assert.ok(src.includes("void setOnConfigSaved(Runnable callback)"));
  assert.ok(src.includes("if (result.changed && onConfigSaved != null) onConfigSaved.run();"));
});

test("MainActivity wires the save hook to the UI-thread apply", () => {
  const src = read("android/app/src/main/java/org/axotube/tv/MainActivity.java");
  assert.ok(src.includes("control.setOnConfigSaved(() -> applyUserAgentFromSave());"));
  assert.ok(src.includes("runOnUiThread("));
});

test("MainActivity sends the Android TV agent for auto, and the WebView agent only for android", () => {
  const src = read("android/app/src/main/java/org/axotube/tv/MainActivity.java");
  assert.ok(src.includes("ANDROID_TV_USER_AGENT"), "Android TV agent constant");
  assert.ok(/if \("android"\.equals\(profile\)\)/.test(src), "android is the only profile that uses the WebView agent");
  assert.ok(/return ANDROID_TV_USER_AGENT;/.test(src), "auto falls through to the Android TV agent");
});
}
