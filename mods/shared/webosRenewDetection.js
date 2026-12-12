// LG webOS Re:New Program Support & Chromium Engine Detection.
// Accurately maps Chromium engine version <-> webOS version across webOS 3 through 26+,
// detects LG webOS Re:New upgraded TVs (where OS/Chromium version is newer than the TV
// hardware model year, e.g., 2022 OLED55C2 running Chrome/108 webOS 24), and computes
// runtime capability flags strictly from the actual Chromium engine version.
// Strictly ES5 / Chromium 38+ safe (no URL, no URLSearchParams, no ES6 syntax).

export var WEBOS_CHROME_MATRIX = [
  { webos: 26, minChrome: 128 },
  { webos: 25, minChrome: 120 },
  { webos: 24, minChrome: 108 },
  { webos: 23, minChrome: 94 },
  { webos: 22, minChrome: 87 },
  { webos: 6, minChrome: 79 },
  { webos: 5, minChrome: 68 },
  { webos: 4, minChrome: 53 },
  { webos: 3, minChrome: 38 },
];

var MODEL_YEAR_TO_WEBOS = {
  2016: 3,
  2017: 3,
  2018: 4,
  2019: 4,
  2020: 5,
  2021: 6,
  2022: 22,
  2023: 23,
  2024: 24,
  2025: 25,
  2026: 26,
};

// LG webOS SDK major version -> marketing webOS version.
var SDK_MAJOR_TO_WEBOS = {
  3: 3,
  4: 4,
  5: 5,
  6: 6,
  7: 22,
  8: 23,
  9: 24,
  10: 25,
  11: 26,
};

var OLED_SERIES_YEAR = {
  "7": 2017,
  "8": 2018,
  "9": 2019,
  "X": 2020,
  "1": 2021,
  "2": 2022,
  "3": 2023,
  "4": 2024,
  "5": 2025,
};

export function parseChromeMajor(userAgent) {
  if (typeof userAgent !== "string" || !userAgent) return 0;
  var match = /(?:Chrom(?:e|ium))\/(\d+)/i.exec(userAgent);
  if (!match || !match[1]) return 0;
  var major = parseInt(match[1], 10);
  return isFinite(major) && major > 0 ? major : 0;
}

/**
 * Maps a Chromium major version to the corresponding LG webOS major version.
 * Matrix:
 *   Chrome 38+ -> webOS 3, 53+ -> 4, 68+ -> 5, 79+ -> 6,
 *   87+ -> 22, 94+ -> 23, 108+ -> 24, 120+ -> 25, 128+ -> 26.
 */
export function mapChromeMajorToWebosVersion(chromeMajor) {
  var major = parseInt(chromeMajor, 10);
  if (!isFinite(major) || major <= 0) return 0;
  for (var i = 0; i < WEBOS_CHROME_MATRIX.length; i++) {
    if (major >= WEBOS_CHROME_MATRIX[i].minChrome) {
      return WEBOS_CHROME_MATRIX[i].webos;
    }
  }
  return 3;
}

export function mapModelYearToWebosVersion(year) {
  var y = parseInt(year, 10);
  if (!isFinite(y) || y < 2016) return 0;
  if (MODEL_YEAR_TO_WEBOS[y]) return MODEL_YEAR_TO_WEBOS[y];
  if (y > 2026) return y - 2000;
  return 0;
}

function parseDeviceInfoObject(raw) {
  if (!raw) return null;
  if (typeof raw === "object") return raw;
  if (typeof raw === "string") {
    try {
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (e) {
      return null;
    }
  }
  return null;
}

function extractDeviceInfo(env) {
  var win = env && env.window ? env.window : typeof window !== "undefined" ? window : null;
  var webOSObj = (env && env.webOS) || (win && win.webOS) || null;
  var palmObj = (env && env.PalmSystem) || (win && win.PalmSystem) || null;
  var webOSSys = (env && env.webOSSystem) || (win && win.webOSSystem) || null;

  var info = {};
  var candidates = [];

  if (env && env.deviceInfo) {
    candidates.push(parseDeviceInfoObject(env.deviceInfo));
  }
  if (webOSObj && webOSObj.deviceInfo && typeof webOSObj.deviceInfo !== "function") {
    candidates.push(parseDeviceInfoObject(webOSObj.deviceInfo));
  }
  if (palmObj && palmObj.deviceInfo) {
    candidates.push(parseDeviceInfoObject(palmObj.deviceInfo));
  }
  if (webOSSys && webOSSys.deviceInfo) {
    candidates.push(parseDeviceInfoObject(webOSSys.deviceInfo));
  }

  for (var i = 0; i < candidates.length; i++) {
    var src = candidates[i];
    if (!src) continue;
    var keys = Object.keys(src);
    for (var j = 0; j < keys.length; j++) {
      var k = keys[j];
      if (info[k] === undefined && src[k] !== undefined) {
        info[k] = src[k];
      }
    }
  }
  return info;
}

function parseWebosVersionFromDeviceInfo(info) {
  if (!info || typeof info !== "object") return 0;

  var candidates = [info.platformVersion, info.version, info.webosVersion];
  for (var i = 0; i < candidates.length; i++) {
    var val = candidates[i];
    if (val === undefined || val === null) continue;
    var m = /^(\d+)/.exec(String(val).trim());
    if (m) {
      var num = parseInt(m[1], 10);
      if (num >= 22) return num;
      if (SDK_MAJOR_TO_WEBOS[num]) return SDK_MAJOR_TO_WEBOS[num];
    }
  }

  if (info.sdkVersion !== undefined && info.sdkVersion !== null) {
    var sm = /^(\d+)/.exec(String(info.sdkVersion).trim());
    if (sm) {
      var sdkMajor = parseInt(sm[1], 10);
      if (SDK_MAJOR_TO_WEBOS[sdkMajor]) return SDK_MAJOR_TO_WEBOS[sdkMajor];
      if (sdkMajor >= 22) return sdkMajor;
    }
  }

  if (info.versionMajor !== undefined && info.versionMajor !== null) {
    var vm = parseInt(info.versionMajor, 10);
    if (vm >= 22) return vm;
    if (SDK_MAJOR_TO_WEBOS[vm]) return SDK_MAJOR_TO_WEBOS[vm];
  }

  return 0;
}

/**
 * Infers the original hardware model year from an LG TV model string (e.g. OLED55C2PSA -> 2022)
 * or a `webOS.TV-YYYY` token in the User-Agent string.
 */
export function inferHardwareModelYear(modelName, userAgent, chromeMajor) {
  var model = typeof modelName === "string" ? modelName.trim().toUpperCase() : "";
  if (model) {
    // OLED series: e.g. OLED55C2, OLED65G3, OLED48CX, OLED77B4, OLED55C6 (2016 vs 2026)
    var oledMatch = /OLED\d{2,3}[ABCEGMRWZ]([1-9X])/.exec(model);
    if (oledMatch && oledMatch[1]) {
      var token = oledMatch[1];
      if (token === "6") {
        // C6/B6/E6/G6 existed in 2016 (Chrome 38-53) and potentially 2026 (Chrome 120+).
        return chromeMajor && chromeMajor >= 120 ? 2026 : 2016;
      }
      if (OLED_SERIES_YEAR[token]) {
        return OLED_SERIES_YEAR[token];
      }
    }

    // UHD / NanoCell / QNED series codes
    if (/\d{2}UH\d/.test(model)) return 2016;
    if (/\d{2}(?:UJ|SJ)\d/.test(model)) return 2017;
    if (/\d{2}(?:UK|SK|LK)\d/.test(model)) return 2018;
    if (/\d{2}(?:UM|SM|LM)\d/.test(model)) return 2019;
    if (/\d{2}UN\d/.test(model)) return 2020;
    if (/\d{2}UP\d/.test(model) || /QNED\d{2,3}P/.test(model) || /NANO\d{2,3}P/.test(model)) return 2021;
    if (/\d{2}UQ\d/.test(model) || /QNED\d{2,3}Q/.test(model)) return 2022;
    if (/\d{2}UR\d/.test(model) || /QNED\d{2,3}R/.test(model)) return 2023;
    if (/\d{2}UT\d/.test(model) || /QNED\d{2,3}T/.test(model)) return 2024;
    if (/\d{2}UA\d/.test(model) || /QNED\d{2,3}A/.test(model)) return 2025;
  }

  var ua = typeof userAgent === "string" ? userAgent : "";
  var uaYearMatch = /webOS\.TV-(\d{4})/i.exec(ua);
  if (uaYearMatch && uaYearMatch[1]) {
    var uaYear = parseInt(uaYearMatch[1], 10);
    if (uaYear >= 2016 && uaYear <= 2035) {
      return uaYear;
    }
  }

  return 0;
}

/**
 * Computes runtime capabilities strictly from the actual Chromium engine major version,
 * never from a stale TV hardware model year.
 */
export function computeEngineCapabilities(chromeMajor) {
  var major = parseInt(chromeMajor, 10);
  if (!isFinite(major) || major < 0) major = 0;

  var supportsModernEs = major >= 88;
  var needsLegacyPolyfills = !supportsModernEs;
  var supportsNoReloadSpeed = major >= 79;
  var supportsWebAudioWorklet = major >= 66;
  var recommendedBundleTier = supportsModernEs ? "modern" : "legacy";

  return {
    needsLegacyPolyfills: needsLegacyPolyfills,
    supportsModernEs: supportsModernEs,
    supportsNoReloadSpeed: supportsNoReloadSpeed,
    supportsWebAudioWorklet: supportsWebAudioWorklet,
    recommendedBundleTier: recommendedBundleTier,
  };
}

/**
 * Detects LG webOS platform details, Chromium engine version, webOS Re:New upgrade status,
 * and engine-driven capability flags.
 */
export function detectWebosPlatform(env) {
  var opts = env && typeof env === "object" ? env : {};
  var win = opts.window !== undefined ? opts.window : typeof window !== "undefined" ? window : null;
  var nav =
    opts.navigator !== undefined
      ? opts.navigator
      : win && win.navigator
        ? win.navigator
        : typeof navigator !== "undefined"
          ? navigator
          : null;

  var ua =
    typeof opts.userAgent === "string"
      ? opts.userAgent
      : nav && typeof nav.userAgent === "string"
        ? nav.userAgent
        : "";

  var hasWebosGlobals = !!(
    opts.webOS ||
    opts.webOSSystem ||
    opts.PalmSystem ||
    (win && (win.webOS || win.webOSSystem || win.PalmSystem))
  );
  var isWebOS = hasWebosGlobals || /Web0S|webOS\.TV/i.test(ua);

  var chromeMajor = parseChromeMajor(ua);
  var deviceInfo = extractDeviceInfo(opts);
  var hardwareModelName = typeof deviceInfo.modelName === "string" ? deviceInfo.modelName.trim() : "";

  var chromeDerivedWebos = chromeMajor > 0 ? mapChromeMajorToWebosVersion(chromeMajor) : 0;
  var deviceInfoWebos = parseWebosVersionFromDeviceInfo(deviceInfo);

  var uaYearMatch = /webOS\.TV-(\d{4})/i.exec(ua);
  var uaYear = uaYearMatch && uaYearMatch[1] ? parseInt(uaYearMatch[1], 10) : 0;
  var uaReportedWebos = uaYear > 0 ? mapModelYearToWebosVersion(uaYear) : 0;

  var hardwareModelYear = 0;
  if (typeof deviceInfo.hardwareYear === "number" && deviceInfo.hardwareYear >= 2016) {
    hardwareModelYear = Math.floor(deviceInfo.hardwareYear);
  } else {
    hardwareModelYear = inferHardwareModelYear(hardwareModelName, ua, chromeMajor);
  }
  var shippedWebosVersion = hardwareModelYear > 0 ? mapModelYearToWebosVersion(hardwareModelYear) : 0;

  // Effective webOS version prioritizes actual Chromium engine version over stale UA year tokens.
  var webosVersion = 0;
  if (isWebOS) {
    if (chromeDerivedWebos > 0) {
      webosVersion = chromeDerivedWebos;
      if (deviceInfoWebos > webosVersion) {
        webosVersion = deviceInfoWebos;
      }
    } else if (deviceInfoWebos > 0) {
      webosVersion = deviceInfoWebos;
    } else if (uaReportedWebos > 0) {
      webosVersion = uaReportedWebos;
    } else {
      webosVersion = 6;
    }
  }

  var isWebosReNew = !!(
    isWebOS &&
    shippedWebosVersion > 0 &&
    webosVersion > shippedWebosVersion
  );

  var capabilities = computeEngineCapabilities(chromeMajor);

  return {
    isWebOS: isWebOS,
    chromeMajor: chromeMajor,
    webosVersion: webosVersion,
    reportedWebosVersion: uaReportedWebos || deviceInfoWebos || 0,
    hardwareModelName: hardwareModelName,
    hardwareModelYear: hardwareModelYear,
    shippedWebosVersion: shippedWebosVersion,
    isWebosReNew: isWebosReNew,
    capabilities: capabilities,
    needsLegacyPolyfills: capabilities.needsLegacyPolyfills,
    supportsModernEs: capabilities.supportsModernEs,
    supportsNoReloadSpeed: capabilities.supportsNoReloadSpeed,
    supportsWebAudioWorklet: capabilities.supportsWebAudioWorklet,
    recommendedBundleTier: capabilities.recommendedBundleTier,
  };
}
