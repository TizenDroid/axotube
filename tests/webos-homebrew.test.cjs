"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const zlib = require("node:zlib");
const { blankSyntax } = require("./support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..");
const acorn = require(path.join(ROOT, "mods", "node_modules", "acorn"));

const LG_WEBOS_UA =
  "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/87.0.4280.88 Safari/537.36 WebAppManager, _TV_O18/03.33.65 (LG, OLED55C2PSA, WIRED)";
const TV_UA =
  "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.3 (KHTML, like Gecko) SamsungBrowser/2.1 TV Safari/537.3";
const ANDROID_TV_UA =
  "Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 TV Safari/537.36";

function runIndexJs(launchParams) {
  const src = fs.readFileSync(path.join(ROOT, "webos", "index.js"), "utf8");
  const win = {
    launchParams: launchParams !== undefined ? JSON.stringify(launchParams) : undefined,
    location: { href: "" },
  };
  new Function("window", src)(win);
  return win.location.href;
}

function parseArArchive(buf) {
  assert.equal(buf.subarray(0, 8).toString("ascii"), "!<arch>\n", "valid ar magic header");
  const members = {};
  let offset = 8;
  while (offset < buf.length) {
    const header = buf.subarray(offset, offset + 60).toString("ascii");
    assert.equal(header.slice(58, 60), "`\n", "valid ar member trailer");
    const rawName = header.slice(0, 16).trim();
    assert.equal(rawName.endsWith("/"), false, "ar member name must not have trailing / for opkg");
    const size = parseInt(header.slice(48, 58).trim(), 10);
    const start = offset + 60;
    const end = start + size;
    members[rawName] = buf.subarray(start, end);
    offset = end + (size % 2 === 1 ? 1 : 0);
  }
  return members;
}

function parseTarEntries(tarBuf) {
  const entries = {};
  let offset = 0;
  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    assert.equal(header.subarray(257, 263).toString("ascii"), "ustar\0", "POSIX ustar magic");
    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const sizeOct = header.subarray(124, 136).toString("ascii").replace(/\0.*$/, "").trim();
    const size = sizeOct ? parseInt(sizeOct, 8) : 0;
    const dataStart = offset + 512;
    entries[name] = tarBuf.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}

test("webos/appinfo.json defines required Homebrew fields and matches root package.json version", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const appinfo = JSON.parse(fs.readFileSync(path.join(ROOT, "webos", "appinfo.json"), "utf8"));

  assert.equal(appinfo.id, "org.axotube.tv");
  assert.equal(appinfo.version, pkg.version);
  assert.equal(appinfo.type, "web");
  assert.equal(appinfo.main, "index.html");
  assert.equal(appinfo.trustLevel, "netcast");
  assert.equal(appinfo.privilegedJail, true);
  assert.equal(appinfo.dialAppName, "YouTube");
  assert.equal(appinfo.vendorExtension.allowCrossDomain, true);
  assert.ok(appinfo.vendorExtension.userAgent.includes("_TV_O18/$firmwareVersion$"));
});

test("webos/index.js parses as strict ES5", () => {
  const src = fs.readFileSync(path.join(ROOT, "webos", "index.js"), "utf8");
  assert.doesNotThrow(() => acorn.parse(src, { ecmaVersion: 5 }));
});

test("webos/index.js builds launch URLs for plain, v=v=, same-origin, voice intent, and theme=k", () => {
  const plain = new URL(runIndexJs(undefined));
  assert.equal(plain.origin + plain.pathname + plain.hash, "https://www.youtube.com/tv#/");
  assert.equal(plain.searchParams.get("env_forceFullAnimation"), "1");
  assert.equal(plain.searchParams.get("env_enableWebSpeech"), "1");
  assert.equal(plain.searchParams.get("env_enableVoice"), "1");

  const dupV = new URL(runIndexJs({ contentTarget: "v=v=dQw4w9WgXcQ&t=42" }));
  assert.equal(dupV.searchParams.get("v"), "dQw4w9WgXcQ");
  assert.equal(dupV.searchParams.get("t"), "42");

  const sameOrigin = new URL(runIndexJs({ contentTarget: "https://www.youtube.com/tv?v=abc123&list=PL1" }));
  assert.equal(sameOrigin.href, "https://www.youtube.com/tv?v=abc123&list=PL1");

  const spoofedOrigin = new URL(runIndexJs({ contentTarget: "https://www.youtube.com.evil.com/tv?v=1" }));
  assert.equal(spoofedOrigin.origin, "https://www.youtube.com");

  const voice = new URL(
    runIndexJs({ target: { intent: "SearchContent", intentParam: "lofi hip hop" } }),
  );
  assert.equal(voice.searchParams.get("inApp"), "true");
  assert.equal(voice.searchParams.get("vs"), "9");
  assert.equal(voice.searchParams.get("va"), "search");
  assert.deepEqual(voice.searchParams.getAll("launch"), ["voice", "search"]);
  assert.equal(voice.searchParams.get("vq"), "lofi hip hop");

  const kids = new URL(runIndexJs({ target: "theme=k&v=kids123" }));
  assert.equal(kids.searchParams.get("theme"), "k");
  assert.equal(kids.searchParams.get("v"), "kids123");
  assert.equal(kids.searchParams.get("env_forceFullAnimation"), null);
  assert.equal(kids.searchParams.get("env_enableWebSpeech"), null);
  assert.equal(kids.searchParams.get("env_enableVoice"), null);
});

test("mods/shared/webos.js: isWebOS, getWebOSVersion, hasLaunchTarget, buildYouTubeLaunchUrl (Chrome 38/47 safe)", async () => {
  const src = fs.readFileSync(path.join(ROOT, "mods", "shared", "webos.js"), "utf8");
  assert.equal(/new\s+URLSearchParams\s*\(/.test(src), false, "must not rely on URLSearchParams (Chrome 49+)");
  assert.equal(/new\s+URL\s*\(/.test(src), false, "must not rely on URL.searchParams (Chrome 49+)");

  const webos = await import(pathToFileURL(path.join(ROOT, "mods", "shared", "webos.js")).href);

  // isWebOS detection
  assert.equal(webos.isWebOS({ webOSSystem: {} }, { userAgent: "" }), true);
  assert.equal(webos.isWebOS({ PalmSystem: {} }, { userAgent: "" }), true);
  assert.equal(webos.isWebOS({}, { userAgent: LG_WEBOS_UA }), true);
  assert.equal(webos.isWebOS({}, { userAgent: "Mozilla/5.0 (webOS.TV-2022)" }), true);
  assert.equal(webos.isWebOS({}, { userAgent: TV_UA }), false);
  assert.equal(webos.isWebOS({}, { userAgent: ANDROID_TV_UA }), false);

  // getWebOSVersion across webOS 3, 4, 5, 6, 22, 25, and Chrome simulators
  assert.equal(webos.getWebOSVersion("Mozilla/5.0 (Web0S; Linux/SmartTV) webOS.TV-2016"), 3);
  assert.equal(webos.getWebOSVersion("Mozilla/5.0 (Web0S; Linux/SmartTV) webOS.TV-2017"), 3);
  assert.equal(webos.getWebOSVersion("Mozilla/5.0 (Web0S; Linux/SmartTV) webOS.TV-2018"), 4);
  assert.equal(webos.getWebOSVersion("Mozilla/5.0 (Web0S; Linux/SmartTV) webOS.TV-2019"), 4);
  assert.equal(webos.getWebOSVersion("Mozilla/5.0 (Web0S; Linux/SmartTV) webOS.TV-2020"), 5);
  assert.equal(webos.getWebOSVersion("Mozilla/5.0 (Web0S; Linux/SmartTV) webOS.TV-2021"), 6);
  assert.equal(webos.getWebOSVersion("Mozilla/5.0 (Web0S; Linux/SmartTV) webOS.TV-2022"), 22);
  assert.equal(webos.getWebOSVersion("Mozilla/5.0 (Web0S; Linux/SmartTV) webOS.TV-2024"), 24);
  assert.equal(webos.getWebOSVersion("Mozilla/5.0 (Web0S; Linux/SmartTV) _TV_O18/33.10.20 (LG, OLED)"), 25);
  assert.equal(webos.getWebOSVersion("Mozilla/5.0 Chrome/120.0.0.0 Safari/537.36"), 25);
  assert.equal(webos.getWebOSVersion("Mozilla/5.0 Chrome/94.0.4606.128 Safari/537.36"), 22);
  assert.equal(webos.getWebOSVersion("Mozilla/5.0 Chrome/53.0.2785.34 Safari/537.36"), 4);
  assert.equal(webos.getWebOSVersion("Mozilla/5.0 Chrome/79.0.3945.79 Safari/537.36"), 6);
  assert.equal(webos.getWebOSVersion("Unknown/1.0"), 6);

  // hasLaunchTarget
  assert.equal(webos.hasLaunchTarget(null), false);
  assert.equal(webos.hasLaunchTarget({}), false);
  assert.equal(webos.hasLaunchTarget({ target: "q=cats" }), true);
  assert.equal(webos.hasLaunchTarget({ contentTarget: "v=abc" }), true);

  // buildYouTubeLaunchUrl
  const u1 = new URL(webos.buildYouTubeLaunchUrl({ contentTarget: "v=v=xyz987" }));
  assert.equal(u1.searchParams.get("v"), "xyz987");
  assert.equal(u1.searchParams.get("env_enableVoice"), "1");

  const u2 = new URL(webos.buildYouTubeLaunchUrl({ target: { intent: "PlayContent", intentParam: "jazz" } }));
  assert.equal(u2.searchParams.get("va"), "play");
  assert.deepEqual(u2.searchParams.getAll("launch"), ["voice"]);
  assert.equal(u2.searchParams.get("vq"), "jazz");

  const u3 = new URL(webos.buildYouTubeLaunchUrl({ target: "theme=k" }));
  assert.equal(u3.searchParams.get("env_forceFullAnimation"), null);

  const u4 = new URL(webos.buildYouTubeLaunchUrl({ contentTarget: "https://www.youtube.com/tv?v=abc123" }));
  assert.equal(u4.href, "https://www.youtube.com/tv?v=abc123");
});

test("mods/platforms/webos/relaunch.js is a no-op off webOS and ignores plain relaunches on webOS", async () => {
  const webos = await import(pathToFileURL(path.join(ROOT, "mods", "shared", "webos.js")).href);
  const source = blankSyntax(
    fs.readFileSync(path.join(ROOT, "mods", "platforms", "webos", "relaunch.js"), "utf8"),
  );

  function mountRelaunch({ onWebOS }) {
    const listeners = [];
    const navCalls = [];
    const doc = {
      addEventListener: (type, fn, capture) => listeners.push({ type, fn, capture }),
    };
    const initWebOSRelaunch = new Function(
      "debugLogsOn",
      "isWebOS",
      "hasLaunchTarget",
      "handleWebOSLaunch",
      "document",
      "console",
      source + "\nreturn initWebOSRelaunch;",
    )(
      () => false,
      () => onWebOS,
      webos.hasLaunchTarget,
      (detail) => navCalls.push(webos.buildYouTubeLaunchUrl(detail)),
      doc,
      console,
    );
    assert.equal(listeners.length, 0, "must not auto-register on import");
    initWebOSRelaunch();
    return { listeners, navCalls };
  }

  // Non-webOS (Tizen/Android): does not register any listener
  const nonWebOS = mountRelaunch({ onWebOS: false });
  assert.equal(nonWebOS.listeners.length, 0);

  // webOS: registers webOSRelaunch listener, ignores plain relaunch, navigates on target
  const onWeb = mountRelaunch({ onWebOS: true });
  assert.equal(onWeb.listeners.length, 1);
  assert.equal(onWeb.listeners[0].type, "webOSRelaunch");
  onWeb.listeners[0].fn({ detail: {} });
  onWeb.listeners[0].fn({});
  assert.equal(onWeb.navCalls.length, 0, "plain relaunch must not interrupt playback");

  onWeb.listeners[0].fn({ detail: { contentTarget: "v=dQw4w9WgXcQ" } });
  assert.equal(onWeb.navCalls.length, 1);
  assert.ok(onWeb.navCalls[0].includes("v=dQw4w9WgXcQ"));
});

test("mods/features/userAgentSpoofing.js handles webOS without reloads and preserves Tizen/Android", () => {
  const source = blankSyntax(fs.readFileSync(path.join(ROOT, "mods", "core", "runtimeState.js"), "utf8")) + "\n" + blankSyntax(fs.readFileSync(path.join(ROOT, "mods", "features", "userAgentSpoofing.js"), "utf8")) + "\n;exposeDebugHandle(window);initUserAgentSpoofing();";

  function runUA({ profile, userAgent, tizen, webOSSystem }) {
    const win = {
      tizen: tizen ? { websetting: { setUserAgentString: (ua) => (win.set = ua) } } : undefined,
      webOSSystem,
    };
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
      source,
    )(
      (k) => (k === "userAgentProfile" ? profile : undefined),
      win,
      { userAgent },
      { reload: () => reloads++ },
      { getItem: (k) => store[k] || null, setItem: (k, v) => (store[k] = v) },
      () => false,
      console,
    );
    return { result: win.__AXOTUBE__.userAgent, reloads, set: win.set };
  }

  // webOS auto -> applied with native LG UA and zero reloads
  const autoRes = runUA({ profile: "auto", userAgent: LG_WEBOS_UA, webOSSystem: {} });
  assert.equal(autoRes.result.status, "applied");
  assert.equal(autoRes.result.wanted, LG_WEBOS_UA);
  assert.equal(autoRes.reloads, 0);

  // webOS samsung -> checked against TV_USER_AGENT without reloading
  const samsungRes = runUA({ profile: "samsung", userAgent: LG_WEBOS_UA, webOSSystem: {} });
  assert.equal(samsungRes.result.status, "not-applied");
  assert.equal(samsungRes.result.wanted, TV_UA);
  assert.equal(samsungRes.reloads, 0);

  // webOS android -> checked against PHONE_USER_AGENT without reloading
  const webosAndroidRes = runUA({ profile: "android", userAgent: LG_WEBOS_UA, webOSSystem: {} });
  assert.equal(webosAndroidRes.result.status, "not-applied");
  assert.equal(webosAndroidRes.reloads, 0);

  // Android auto untouched
  const androidRes = runUA({ profile: "auto", userAgent: ANDROID_TV_UA });
  assert.equal(androidRes.result.status, "applied");
  assert.equal(androidRes.reloads, 0);

  // Tizen 5.5+ / Chrome 60+ auto keeps native UA instead of downgrading to Tizen 4.0
  const tizenRes = runUA({ profile: "auto", userAgent: ANDROID_TV_UA, tizen: true });
  assert.equal(tizenRes.result.status, "applied");
  assert.equal(tizenRes.result.wanted, ANDROID_TV_UA);
  assert.equal(tizenRes.set, undefined);
  assert.equal(tizenRes.reloads, 0);
});

test("end-to-end scripts/build-webos.js + scripts/package-ipk.py produces valid .ipk and manifest", () => {
  const hasStagedWebos =
    fs.existsSync(path.join(ROOT, "webos", "dist", "appinfo.json")) &&
    fs.existsSync(path.join(ROOT, "webos", "dist-service", "index.js"));
  if (!hasStagedWebos) {
    execFileSync(process.execPath, [path.join(ROOT, "scripts", "build-webos.js")], {
      cwd: ROOT,
      stdio: "pipe",
    });
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-webos-test-"));
  const ipkPath = path.join(tmpDir, "axotube-test.ipk");
  const manifestPath = path.join(tmpDir, "org.axotube.tv.manifest.json");

  try {
    execFileSync(
      "python3",
      [
        path.join(ROOT, "scripts", "package-ipk.py"),
        "--input",
        path.join(ROOT, "webos", "dist"),
        "--output",
        ipkPath,
        "--manifest",
        manifestPath,
        "--ipk-url",
        "AxoTube-webOS-test.ipk",
      ],
      { cwd: ROOT, stdio: "pipe" },
    );

    const ipkBytes = fs.readFileSync(ipkPath);
    const members = parseArArchive(ipkBytes);
    assert.deepEqual(Object.keys(members), ["debian-binary", "control.tar.gz", "data.tar.gz"]);
    assert.equal(members["debian-binary"].toString("ascii"), "2.0\n");

    const controlEntries = parseTarEntries(zlib.gunzipSync(members["control.tar.gz"]));
    assert.ok(controlEntries["control"], "control.tar.gz contains control (ares-package format)");
    const controlText = controlEntries["control"].toString("utf8");
    assert.ok(controlText.endsWith("\n"), "control file ends with trailing newline");
    assert.ok(controlText.includes("Package: org.axotube.tv\n"));
    assert.ok(controlText.includes("Architecture: all\n"));
    assert.ok(controlText.includes("webOS-Package-Format-Version: 2\n"));
    assert.ok(controlText.includes("webOS-Packager-Version: x.y.x\n"));

    const dataEntries = parseTarEntries(zlib.gunzipSync(members["data.tar.gz"]));
    for (const rel of [
      "usr/palm/applications/org.axotube.tv/appinfo.json",
      "usr/palm/applications/org.axotube.tv/index.html",
      "usr/palm/applications/org.axotube.tv/index.js",
      "usr/palm/applications/org.axotube.tv/icon.png",
      "usr/palm/applications/org.axotube.tv/largeIcon.png",
      "usr/palm/applications/org.axotube.tv/splash.png",
      "usr/palm/applications/org.axotube.tv/webOSUserScripts/userScript.js",
      "usr/palm/packages/org.axotube.tv/packageinfo.json",
    ]) {
      assert.ok(dataEntries[rel] && dataEntries[rel].length > 0, `data.tar.gz contains ${rel}`);
    }
    assert.equal(
      dataEntries["usr/palm/applications/org.axotube.tv/webOSUserScripts/userScript.legacy.js"],
      undefined,
      "IPK omits duplicate userScript.legacy.js"
    );
    assert.equal(
      dataEntries["usr/palm/applications/org.axotube.tv/webOSUserScripts/userScript.modern.js"],
      undefined,
      "IPK omits userScript.modern.js so older webOS does not auto-inject ES2020"
    );
    const pkgInfo = JSON.parse(
      dataEntries["usr/palm/packages/org.axotube.tv/packageinfo.json"].toString("utf8")
    );
    assert.equal(pkgInfo.id, "org.axotube.tv");
    assert.equal(pkgInfo.app, "org.axotube.tv");

    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const expectedSha = crypto.createHash("sha256").update(ipkBytes).digest("hex");
    assert.equal(manifest.id, "org.axotube.tv");
    assert.equal(manifest.rootRequired, false);
    assert.equal(manifest.ipkUrl, "AxoTube-webOS-test.ipk");
    assert.equal(manifest.ipkHash.sha256, expectedSha);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
