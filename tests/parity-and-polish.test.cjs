"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const vm = require("node:vm");
const chrome47 = require("./support/chrome47.cjs");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("./support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

// ── 1. Android LocalProxy.java parity ────────────────────────────────────────
test("LocalProxy.java captures x-goog-authuser and attaches auth headers on /api/stats/ and /ptracking", () => {
  const src = read("android/app/src/main/java/org/axotube/tv/LocalProxy.java");
  assert.match(src, /lastYoutubeAuthUser/);
  assert.match(src, /req\.headers\.get\("x-goog-authuser"\)/);
  assert.match(src, /isAccountStatsPath\(String upstreamPath\)/);
  assert.match(src, /"\/ptracking"\.equals\(upstreamPath\)/);
  assert.match(src, /upstreamPath\.startsWith\("\/ptracking\/"\)/);
  assert.match(src, /upstreamPath\.startsWith\("\/ptracking\?"\)/);
  assert.match(src, /conn\.setRequestProperty\("x-goog-authuser",\s*lastYoutubeAuthUser\)/);
  assert.match(src, /"\/axotube\/update\/check"\.equals\(path\)\s*&&\s*"POST"\.equals\(req\.method\)/);
  assert.match(src, /bundles\.check\(false\)/);
});

test("LocalProxy.java rewrites JSON-escaped and protocol-relative s.youtube.com without double-prefixing", () => {
  const src = read("android/app/src/main/java/org/axotube/tv/LocalProxy.java");
  assert.ok(src.includes('https:\\\\/\\\\/s.youtube.com'), "rewrites JSON-escaped s.youtube.com");
  assert.ok(src.includes('\\"//s.youtube.com'), "rewrites protocol-relative s.youtube.com");
  assert.ok(src.includes("String doubled = proxy + proxy;"), "collapses doubled proxy prefix");
  assert.ok(src.includes("String escapedDoubled = escapedSingle + escapedSingle;"), "collapses escaped doubled prefix");
});

// ── 2. Legacy moduleName fix in service/service.js ───────────────────────────
test("service/service.js uses moduleName 'axotube' instead of legacy '@foxreis/tizentube'", () => {
  const src = read("service/service.js");
  assert.doesNotMatch(src, /@foxreis\/tizentube/);
  assert.match(src, /moduleName:\s*"axotube"/);
});

// ── 3. webOS settings hiding & updater boot skip ─────────────────────────────
test("mods/ui/settings.js imports getPlatformCapabilities and gates proxy/service-only items", () => {
  const src = read("mods/ui/settings/metadata.js") + "\n" + read("mods/ui/settings/sections.js") + "\n" + read("mods/ui/settings/treeBuilder.js") + "\n" + read("mods/ui/settings.js");
  assert.match(src, /import\s+\{\s*getPlatformCapabilities\s*\}\s+from\s+"(?:\.\.\/)+platforms\/index\.js"/);
  assert.match(src, /(?:const|var) caps = platformCaps\(\);/);
  assert.match(src, /!caps\.hasControlServer\s*\?\s*null\s*:\s*withHint\(/);
  assert.match(src, /!caps\.hasNativeUpdater\s*\?\s*null\s*:\s*submenu\(\s*t\("settings\.system\.updates\.title"\)/);
  assert.match(src, /!caps\.hasControlServer\s*\?\s*null\s*:\s*\{\s*name:\s*t\("settings\.system\.restartCast"\)/);
  assert.match(src, /!caps\.hasLocalProxy\s*\?\s*null\s*:\s*\{\s*name:\s*t\("settings\.advanced\.diagnostics\.title"\)/);
  assert.match(src, /!caps\.hasControlServer\s*\?\s*null\s*:\s*submenu\(\s*t\("settings\.advanced\.launch\.title"\)/);
});

test("mods/features/updater.js skips boot update check on webOS while preserving proxyUrl", () => {
  const src = read("mods/features/updater.js");
  assert.match(src, /import\s+\{\s*isWebOS\s*\}\s+from\s+"\.\.\/shared\/webos\.js"/);
  assert.match(src, /if\s*\(\s*!isWebOS\(\)\s*&&\s*configRead\("enableUpdater"\)/);
  assert.match(src, /function proxyUrl\(path\) \{/);
});

// ── 4. webOS 25 cast block & screensaver fix ─────────────────────────────────
test("webosCastBlock.js blocks /wake_cast_core, passes other URLs, and gates on webOS 25+ non-simulator", async () => {
  const raw = read("mods/platforms/webos/castBlock.js")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);
  const ctx = chrome47.createContext({
    debugLogsOn: () => false,
    isWebOS: () => false,
    getWebOSVersion: () => 6,
    console,
    Promise,
    TypeError,
  });
  vm.runInContext(raw + "\n;globalThis.__mod = { isCastWakeUp, isWebOSSimulator, initBlockWebOSCast };", ctx, {
    filename: "webosCastBlock.js",
  });
  const mod = ctx.__mod;
  assert.equal(mod.isCastWakeUp("https://www.youtube.com/wake_cast_core"), true);
  assert.equal(mod.isCastWakeUp("https://www.youtube.com/wake_cast_core?foo=1"), true);
  assert.equal(mod.isCastWakeUp("https://www.youtube.com/wake_cast_core#bar"), true);
  assert.equal(mod.isCastWakeUp("https://www.youtube.com/wake_cast_core_other"), false);
  assert.equal(mod.isCastWakeUp("https://www.youtube.com/youtubei/v1/player"), false);

  assert.equal(mod.isWebOSSimulator({}, { userAgent: "webOS TV Simulator" }), true);
  assert.equal(mod.isWebOSSimulator({ webOSSystem: { isSimulated: true } }, { userAgent: "Web0S" }), true);
  assert.equal(mod.isWebOSSimulator({ webOSSystem: {} }, { userAgent: "Mozilla/5.0 (Web0S; Linux/SmartTV) webOS.TV-2025" }), false);

  let forwarded = null;
  const fakeWin = {
    fetch(resource) {
      forwarded = resource;
      return Promise.resolve({ ok: true });
    },
  };
  assert.equal(mod.initBlockWebOSCast(fakeWin), true);
  await assert.rejects(() => fakeWin.fetch("https://www.youtube.com/wake_cast_core?x=1"), /Failed to fetch/);
  await assert.rejects(() => fakeWin.fetch({ url: "https://www.youtube.com/wake_cast_core" }), /Failed to fetch/);
  const ok = await fakeWin.fetch("https://www.youtube.com/tv");
  assert.equal(ok.ok, true);
  assert.equal(forwarded, "https://www.youtube.com/tv");

  const us = read("mods/userScript.js");
  assert.match(us, /import \{[^}]*initActivePlatform[^}]*\} from "\.\/platforms\/index\.js";/);
  assert.match(us, /initActivePlatform\(\);/);
});

test("webosScreensaverFix.js is gated behind isWebOS and avoids unguarded modern-only APIs", () => {
  const src = read("mods/platforms/webos/screensaverFix.js");
  assert.match(src, /!isWebOS\(\)/);
  assert.match(src, /WEB_PAGE_TYPE_WATCH/);
  assert.match(src, /WEB_PAGE_TYPE_SHORTS/);
  assert.match(src, /YELLOW_KEY_CODE = 405/);
  assert.match(src, /YELLOW_ALT_CODE = 170/);
  assert.match(src, /function isNodeConnected\(node\)/);
});

// ── 5. Android DIAL casting ──────────────────────────────────────────────────
test("Android DIAL casting is wired across DialServer, ControlServer, MainActivity, Manifest, and docs", () => {
  const dial = read("android/app/src/main/java/org/axotube/tv/DialServer.java");
  assert.match(dial, /239\.255\.255\.250/);
  assert.match(dial, /SSDP_PORT = 1900/);
  assert.match(dial, /urn:dial-multiscreen-org:service:dial:1/);
  assert.match(dial, /upnp:rootdevice/);
  assert.match(dial, /ssdp:all/);
  assert.match(dial, /ssdp:alive/);
  assert.match(dial, /ssdp:byebye/);
  assert.match(dial, /synchronized void restart\(\)/);

  const ctrl = read("android/app/src/main/java/org/axotube/tv/ControlServer.java");
  assert.match(ctrl, /\/dial\/ssdp\/device-desc\.xml/);
  assert.match(ctrl, /Application-URL/);
  assert.match(ctrl, /\/dial\/apps\/YouTube/);
  assert.match(ctrl, /dial\.restart\(\)/);

  const main = read("android/app/src/main/java/org/axotube/tv/MainActivity.java");
  assert.match(main, /new DialServer\(/);
  assert.match(main, /dial\.start\(\)/);
  assert.match(main, /dial\.stop\(\)/);

  const manifest = read("android/app/src/main/AndroidManifest.xml");
  assert.match(manifest, /android\.permission\.CHANGE_WIFI_MULTICAST_STATE/);

  const androidDoc = read("docs/android.md");
  assert.match(androidDoc, /DIAL casting/);
  const readme = read("README.md");
  assert.doesNotMatch(readme, /DIAL casting is not yet implemented/);
});

// ── 6. webOS Homebrew Channel Repo Feed ──────────────────────────────────────
test("scripts/build-webos-repo.js generates valid packages.json, index.json, and manifest", () => {
  const { buildWebosRepo } = require(path.join(ROOT, "scripts/build-webos-repo.js"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "axo-webos-repo-"));
  const fakeIpk = path.join(tmp, "AxoTube-webOS-1.52.0.ipk");
  fs.writeFileSync(fakeIpk, Buffer.from("fake-ipk-bytes"));
  const outDir = path.join(tmp, "out");

  const res = buildWebosRepo({
    ipk: fakeIpk,
    outDir,
    repo: "TizenDroid/axotube",
    tag: "v1.52.0",
  });

  const packages = JSON.parse(fs.readFileSync(res.packagesPath, "utf8"));
  const index = JSON.parse(fs.readFileSync(res.indexPath, "utf8"));
  const manifest = JSON.parse(fs.readFileSync(res.manifestPath, "utf8"));

  assert.deepEqual(packages, index);
  assert.equal(packages.paging.count, 1);
  assert.equal(packages.packages.length, 1);
  assert.equal(packages.packages[0].id, "org.axotube.tv");
  assert.equal(manifest.id, "org.axotube.tv");
  assert.equal(manifest.ipkHash.sha256.length, 64);
  assert.match(manifest.ipkUrl, /AxoTube-webOS-1\.52\.0\.ipk$/);
  assert.ok(fs.existsSync(path.join(outDir, "icon.png")));

  const workflow = read(".github/workflows/webos-repo.yml");
  assert.match(workflow, /release:\s*\n\s*types:\s*\[published\]/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /deploy-pages@v4/);

  const lgtvDoc = read("docs/lgtv.md");
  assert.match(lgtvDoc, /packages\.json/);
});

// ── 7. Single version-bump script (scripts/sync-version.cjs) ─────────────────
test("scripts/sync-version.cjs checks and syncs standalone/config.xml, standalone/service/package.json, and webos/appinfo.json", () => {
  const { checkVersion, syncVersion } = require(path.join(ROOT, "scripts/sync-version.cjs"));

  // Current repo must be in sync.
  const live = checkVersion(ROOT);
  assert.equal(live.ok, true, JSON.stringify(live.mismatches));

  // Verify mismatch detection & sync on a temp copy.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "axo-ver-"));
  fs.mkdirSync(path.join(tmp, "standalone/service"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "webos"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ name: "axotube", version: "2.0.0" }, null, 2) + "\n");
  fs.writeFileSync(path.join(tmp, "standalone/config.xml"), read("standalone/config.xml"));
  fs.writeFileSync(path.join(tmp, "standalone/service/package.json"), read("standalone/service/package.json"));
  fs.writeFileSync(path.join(tmp, "webos/appinfo.json"), read("webos/appinfo.json"));

  const before = checkVersion(tmp);
  assert.equal(before.ok, false);
  assert.equal(before.mismatches.length, 3);

  const synced = syncVersion(tmp);
  assert.equal(synced.expected, "2.0.0");
  assert.equal(synced.updated.length, 3);

  const after = checkVersion(tmp);
  assert.equal(after.ok, true);

  // CLI --check passes on repo.
  const cli = spawnSync(process.execPath, [path.join(ROOT, "scripts/sync-version.cjs"), "--check"], { encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr);

  // package.json scripts & CI check
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.scripts["sync:version"], "node scripts/sync-version.cjs");
  assert.equal(pkg.scripts["check:version"], "node scripts/sync-version.cjs --check");
  assert.equal(pkg.scripts["version"], "node scripts/sync-version.cjs");

  const ci = read(".github/workflows/ci.yml");
  assert.match(ci, /node scripts\/sync-version\.cjs --check/);
});
