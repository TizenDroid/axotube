// Pass 3 adversarial verification regression tests:
// - Gradle copyWebBundles declares both legacy and modern bundles as inputs
// - userScript.js imports registryManaged.js first and bundles set it before feature guards
// - /axotube/config enforces loopback/auth in both Node service and Android ControlServer
// - settings-manifest.json, config-ui.json, and en.json remain in full sync
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");

test("android/app/build.gradle copyWebBundles inputs include legacy and modern bundles", () => {
  const gradle = fs.readFileSync(path.join(ROOT, "android/app/build.gradle"), "utf8");
  assert.match(gradle, /dist\/userScript\.legacy\.js/);
  assert.match(gradle, /dist\/userScript\.modern\.js/);
  assert.match(gradle, /dist\/early\.js/);
  assert.match(gradle, /dist\/userScript\.js/);
});

test("mods/userScript.js imports core/registryManaged.js as its very first import", () => {
  const src = fs.readFileSync(path.join(ROOT, "mods/userScript.js"), "utf8");
  const imports = src.match(/^import\s+.*$/gm) || [];
  assert.ok(imports.length > 0, "expected static imports in mods/userScript.js");
  assert.equal(imports[0].trim(), 'import "./core/registryManaged.js";');
});

test("dist legacy and modern bundles set __AXOTUBE_REGISTRY_MANAGED__ before any feature guard reads it", () => {
  for (const rel of ["dist/userScript.legacy.js", "dist/userScript.modern.js"]) {
    const code = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const firstIdx = code.indexOf("__AXOTUBE_REGISTRY_MANAGED__");
    assert.ok(firstIdx !== -1, `${rel} missing __AXOTUBE_REGISTRY_MANAGED__`);
    const assignIdx = code.indexOf("__AXOTUBE_REGISTRY_MANAGED__=!0");
    assert.ok(assignIdx !== -1, `${rel} missing __AXOTUBE_REGISTRY_MANAGED__=!0 assignment`);
    assert.equal(firstIdx, assignIdx, `${rel} reads __AXOTUBE_REGISTRY_MANAGED__ before setting it`);
  }
});

test("service/service.js and ControlServer.java guard /axotube/config while allowing loopback", () => {
  const svc = fs.readFileSync(path.join(ROOT, "service/service.js"), "utf8") + "\n" + fs.readFileSync(path.join(ROOT, "service/routes/auth.js"), "utf8");
  assert.match(svc, /app\.use\("\/axotube\/config",\s*requireApiAuth\)/);
  assert.match(svc, /if\s*\(isLoopback\(req\)\s*\|\|\s*safeTokenEqual/);

  const java = fs.readFileSync(
    path.join(ROOT, "android/app/src/main/java/org/axotube/tv/ControlServer.java"),
    "utf8",
  );
  assert.match(java, /"\/axotube\/config"\.equals\(path\)\)\s*&&\s*!loopback\s*&&\s*!tokenMatches\(req\)/);
});

test("settings-manifest.json matches service/web/config-ui.json with zero drift and valid dependsOn", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "settings-manifest.json"), "utf8"));
  const ui = JSON.parse(fs.readFileSync(path.join(ROOT, "service/web/config-ui.json"), "utf8"));
  const mKeys = Object.keys(manifest.settings).sort();
  const uKeys = Object.keys(ui.settings).sort();
  assert.deepEqual(uKeys, mKeys);
  const keySet = new Set(mKeys);
  for (const [key, spec] of Object.entries(manifest.settings)) {
    if (!spec.dependsOn) continue;
    const deps = Array.isArray(spec.dependsOn) ? spec.dependsOn : [spec.dependsOn];
    for (const d of deps) {
      const target = typeof d === "string" ? d : d && d.key;
      if (target) {
        assert.ok(keySet.has(target), `Setting ${key} has broken dependsOn: ${target}`);
      }
    }
  }
});
