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
