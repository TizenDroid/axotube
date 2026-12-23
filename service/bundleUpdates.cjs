// Keeps the page scripts (userScript.js, early.js, and matching chunks/*.js)
// current without reinstalling the WGT. The bundles are published to npm
// (see scripts/make-bundle-package.js) and read through jsDelivr at @latest.
//
// Flow: read the remote package.json, compare its version with the one in use,
// and when it is newer download both core bundles and matching chunks at that
// exact version, validate them, stage into a versioned release directory, and
// atomically swap meta.json last so userScript.js and chunks/*.js are always
// from the same release.
//
// Strict ES5 / Node 4.4.3 compatible.
"use strict";

var fs = require("fs");
var path = require("path");
var crypto = require("crypto");
var fsUtils = require("./shared/fsUtils.cjs");
var semverUtils = require("./shared/semver.cjs");
var mkdirp = fsUtils.mkdirp;
var readJson = fsUtils.readJson;
var compareSemver = semverUtils.compareSemver;

var CDN = "https://cdn.jsdelivr.net/npm/";
// Name of the published npm package. Change this to match the package you publish.
var DEFAULT_PACKAGE = 'axotube';
var FILES = ["userScript.js", "early.js"];
var OPTIONAL_BUNDLES = ["userScript.modern.js", "userScript.legacy.js"];
var CHUNK_NAMES = [
    "settings.js",
    "subtitles.js",
    "modals.js",
    "audio-mode.js",
    "watch.js",
    "watch-playback.js",
    "watch-extras.js",
    "no-translation.js",
    "live-chat.js",
    "gif-comments.js",
    "tv-enhancements.js",
    "browse-extras.js",
    "platform-webos.js",
    "platform-android.js",
    "idle-services.js",
    "browse-ui.js",
    "browse-feeds.js"
];
var RELEASE_DIR_RE = /^bundle-[0-9]+\.[0-9]+\.[0-9]+-[a-zA-Z0-9-]+$/;
var MAX_BUNDLE_BYTES = 5 * 1024 * 1024;
var MIN_BUNDLE_BYTES = 1000;
var MIN_CHUNK_BYTES = 64;
var SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

function computeSha256(text) {
    return crypto.createHash("sha256").update(String(text || ""), "utf8").digest("hex");
}

function extractExpectedSha256(manifest, fileName) {
    if (!manifest || typeof manifest !== "object") return null;
    var map = manifest.sha256;
    if (!map || typeof map !== "object") return null;
    var candidate = map[fileName];
    if (!candidate && fileName.indexOf("chunks/") === 0) {
        candidate = map[fileName.slice("chunks/".length)];
    }
    if (typeof candidate !== "string") return null;
    var normalized = candidate.trim().toLowerCase();
    return normalized ? normalized : null;
}

function verifyDigest(text, expectedSha256) {
    if (!expectedSha256) return true;
    var normalized = String(expectedSha256).trim().toLowerCase();
    if (!SHA256_HEX_RE.test(normalized)) return false;
    return computeSha256(text) === normalized;
}

// Semver-style compare on major.minor.patch. Returns 1, 0 or -1. Pre-release tags
// are ignored: this project does not publish them to the bundle channel.
// compareSemver and readJson imported from ./shared/semver.cjs and ./shared/fsUtils.cjs

function exists(file) {
    try {
        return fs.statSync(file).isFile();
    } catch (e) {
        return false;
    }
}

// Light validation of a downloaded bundle. A bad or truncated response must
// never replace a working bundle.
function looksValid(text) {
    if (typeof text !== "string") return false;
    if (text.length < MIN_BUNDLE_BYTES || text.length > MAX_BUNDLE_BYTES) return false;
    return text.indexOf("AxoTube") !== -1;
}

// Light validation of a downloaded on-demand chunk.
function looksValidChunk(text) {
    if (typeof text !== "string") return false;
    if (text.length < MIN_CHUNK_BYTES || text.length > MAX_BUNDLE_BYTES) return false;
    return text.indexOf("__AXOTUBE_CHUNKS__") !== -1 || text.indexOf("AxoTube") !== -1;
}

function isNotFoundError(err) {
    if (!err) return false;
    if (err.status === 404 || err.statusCode === 404) return true;
    var msg = String(err.message || err);
    return /\b404\b/.test(msg);
}

// Node 4 (the TV service runtime) has no fs.rmSync({ recursive: true }).
function rmrf(target) {
    try {
        var st = fs.lstatSync(target);
        if (st.isDirectory()) {
            var entries = fs.readdirSync(target);
            for (var i = 0; i < entries.length; i++) {
                rmrf(path.join(target, entries[i]));
            }
            fs.rmdirSync(target);
        } else {
            fs.unlinkSync(target);
        }
    } catch (e) {
        // Best-effort cleanup.
    }
}

// options:
//   bundledDir   directory shipped inside the WGT (holds version.json and the bundles)
//   cacheDir     writable directory for downloaded bundles
//   packageName  npm package to read from jsDelivr
//   fetchText    function(url) -> Promise<string>, rejects on HTTP or network error
//   log          optional logger
function createBundleUpdater(options) {
    var bundledDir = options.bundledDir;
    var cacheDir = options.cacheDir;
    var packageName = options.packageName || DEFAULT_PACKAGE;
    var fetchText = options.fetchText;
    var log = options.log || function () {};

    var latest = null; // { version, available } from the last successful check
    var lastError = null;
    var inFlight = null;
    var inFlightApply = null;

    function bundledVersion() {
        var meta = readJson(path.join(bundledDir, "version.json"));
        return meta && meta.version ? String(meta.version) : "0.0.0";
    }

    function resolveCachedRoot(meta) {
        if (meta && typeof meta.dir === "string" && RELEASE_DIR_RE.test(meta.dir)) {
            return path.join(cacheDir, meta.dir);
        }
        return cacheDir;
    }

    function cachedMeta() {
        var meta = readJson(path.join(cacheDir, "meta.json"));
        if (!meta || !meta.version) return null;
        if (meta.dir !== undefined && (typeof meta.dir !== "string" || !RELEASE_DIR_RE.test(meta.dir))) {
            return null;
        }
        var root = resolveCachedRoot(meta);
        var complete = FILES.every(function (name) {
            return exists(path.join(root, name));
        });
        if (complete && Array.isArray(meta.chunks)) {
            for (var i = 0; i < meta.chunks.length; i++) {
                if (!exists(path.join(root, "chunks", meta.chunks[i]))) {
                    complete = false;
                    break;
                }
            }
        }
        return complete ? meta : null;
    }

    // The version in use: the cached bundle when it is newer than the one shipped
    // with the WGT, otherwise the shipped one.
    function activeVersion() {
        var cached = cachedMeta();
        var shipped = bundledVersion();
        return cached && compareSemver(cached.version, shipped) > 0 ? cached.version : shipped;
    }

    // Path of the bundle or chunk file the proxy should serve right now.
    function filePath(name) {
        var cached = cachedMeta();
        var shipped = bundledVersion();
        if (cached && compareSemver(cached.version, shipped) > 0) {
            return path.join(resolveCachedRoot(cached), name);
        }
        return path.join(bundledDir, name);
    }


    function writeAtomic(file, text) {
        var suffix = String(process.pid) + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
        var tmp = file + "." + suffix + ".tmp";
        fs.writeFileSync(tmp, text, "utf8");
        fs.renameSync(tmp, file);
    }

    function downloadChunks(base, manifest) {
        return Promise.all(
            CHUNK_NAMES.map(function (chunkName) {
                return fetchText(base + "chunks/" + chunkName).then(
                    function (text) {
                        if (!looksValidChunk(text)) {
                            throw new Error("downloaded chunk " + chunkName + " failed validation");
                        }
                        var expected = extractExpectedSha256(manifest, "chunks/" + chunkName);
                        if (expected && !verifyDigest(text, expected)) {
                            throw new Error("downloaded chunk " + chunkName + " failed sha256 verification");
                        }
                        return { name: chunkName, text: text };
                    },
                    function (err) {
                        // Skip chunks that return HTTP 404 (not yet published in that release).
                        // Any other error (network failure, 5xx, timeout) aborts the update.
                        if (isNotFoundError(err)) return null;
                        throw err;
                    }
                );
            })
        ).then(function (results) {
            var present = [];
            for (var i = 0; i < results.length; i++) {
                if (results[i]) present.push(results[i]);
            }
            return present;
        });
    }

    function downloadOptionalBundles(base, manifest) {
        return Promise.all(
            OPTIONAL_BUNDLES.map(function (name) {
                return fetchText(base + name).then(
                    function (text) {
                        if (!looksValid(text)) {
                            throw new Error("downloaded " + name + " failed validation");
                        }
                        var expected = extractExpectedSha256(manifest, name);
                        if (expected && !verifyDigest(text, expected)) {
                            throw new Error("downloaded " + name + " failed sha256 verification");
                        }
                        return { name: name, text: text };
                    },
                    function (err) {
                        // Older releases may not publish split modern/legacy bundles.
                        if (isNotFoundError(err)) return null;
                        throw err;
                    }
                );
            })
        ).then(function (results) {
            var present = [];
            for (var i = 0; i < results.length; i++) {
                if (results[i]) present.push(results[i]);
            }
            return present;
        });
    }

    function download(remoteVersion, manifest) {
        var base = CDN + packageName + "@" + remoteVersion + "/dist/";
        var corePromise = Promise.all(
            FILES.map(function (name) {
                return fetchText(base + name).then(function (text) {
                    if (!looksValid(text)) {
                        throw new Error("downloaded " + name + " failed validation");
                    }
                    var expected = extractExpectedSha256(manifest, name);
                    if (expected && !verifyDigest(text, expected)) {
                        throw new Error("downloaded " + name + " failed sha256 verification");
                    }
                    return { name: name, text: text };
                });
            })
        );
        return Promise.all([corePromise, downloadOptionalBundles(base, manifest), downloadChunks(base, manifest)]).then(function (triple) {
            return {
                parts: triple[0].concat(triple[1]),
                chunks: triple[2]
            };
        });
    }

    function pruneOldReleases(keepDirName) {
        try {
            var entries = fs.readdirSync(cacheDir);
            for (var i = 0; i < entries.length; i++) {
                var entry = entries[i];
                if (entry !== keepDirName && RELEASE_DIR_RE.test(entry)) {
                    rmrf(path.join(cacheDir, entry));
                }
            }
        } catch (e) {
            // Harmless: old cache directories can be cleaned on a later update.
        }
    }

    function swapIn(remoteVersion, downloaded) {
        mkdirp(cacheDir);
        var parts = Array.isArray(downloaded) ? downloaded : downloaded.parts;
        var chunks = Array.isArray(downloaded) ? [] : (downloaded.chunks || []);
        var stamp = Date.now().toString(36) + "-" + Math.floor(Math.random() * 1000000).toString(36);
        var releaseDirName = "bundle-" + remoteVersion + "-" + stamp;
        var stageDir = path.join(cacheDir, releaseDirName);

        try {
            mkdirp(stageDir);
            for (var i = 0; i < parts.length; i++) {
                writeAtomic(path.join(stageDir, parts[i].name), parts[i].text);
            }
            if (chunks.length > 0) {
                var chunksStageDir = path.join(stageDir, "chunks");
                mkdirp(chunksStageDir);
                for (var j = 0; j < chunks.length; j++) {
                    writeAtomic(path.join(chunksStageDir, chunks[j].name), chunks[j].text);
                }
            }
            // Written last: until meta.json names this release directory, the
            // previous bundle + chunks remain active atomically.
            var chunkList = [];
            for (var k = 0; k < chunks.length; k++) {
                chunkList.push(chunks[k].name);
            }
            writeAtomic(
                path.join(cacheDir, "meta.json"),
                JSON.stringify({ version: remoteVersion, dir: releaseDirName, chunks: chunkList })
            );
        } catch (err) {
            rmrf(stageDir);
            throw err;
        }
        pruneOldReleases(releaseDirName);
    }

    // applyNow: install a newer bundle. Without it, a newer bundle is only reported,
    // unless nothing is cached yet: the very first check installs the latest, so a
    // first-time user gets the current version without a popup.
    function runCheck(applyNow) {
        var current = activeVersion();
        var install = applyNow || !cachedMeta();
        return fetchText(CDN + packageName + "@latest/package.json")
            .then(function (text) {
                var manifest = JSON.parse(text);
                var remote = manifest.version;
                if (!remote || !/^\d+\.\d+\.\d+/.test(String(remote))) {
                    throw new Error("remote package.json has no usable version");
                }
                remote = String(remote);
                if (compareSemver(remote, current) <= 0) {
                    latest = { version: remote };
                    lastError = null;
                    return latest;
                }
                if (!install) {
                    latest = { version: remote };
                    lastError = null;
                    log("bundle " + remote + " is available");
                    return latest;
                }
                return download(remote, manifest).then(function (downloaded) {
                    swapIn(remote, downloaded);
                    log("bundle updated to " + remote);
                    latest = { version: remote };
                    lastError = null;
                    return latest;
                });
            })
            .catch(function (err) {
                lastError = String((err && err.message) || err);
                log("bundle check failed: " + lastError);
                return latest;
            });
    }

    // Single-flight: concurrent callers share one check (or wait on an active apply).
    function check() {
        if (inFlightApply) return inFlightApply;
        if (!inFlight) {
            var p = runCheck(false).then(
                function (result) {
                    if (inFlight === p) inFlight = null;
                    return result;
                },
                function () {
                    if (inFlight === p) inFlight = null;
                    return latest;
                }
            );
            inFlight = p;
        }
        return inFlight;
    }

    // Installs the newest bundle now, serialized after any in-flight check.
    function apply() {
        if (inFlightApply) return inFlightApply;
        var runApply = function () {
            return runCheck(true);
        };
        var base = inFlight ? inFlight.then(runApply, runApply) : runApply();
        var p = base.then(
            function (result) {
                if (inFlightApply === p) inFlightApply = null;
                return result;
            },
            function () {
                if (inFlightApply === p) inFlightApply = null;
                return latest;
            }
        );
        inFlightApply = p;
        return p;
    }

    // The status the page uses to decide whether to show the update popup. A newer
    // version is reported as available until it has been applied.
    function status() {
        var current = activeVersion();
        var remote = latest && latest.version;
        return {
            current: current,
            latest: remote || null,
            available: !!remote && compareSemver(remote, current) > 0,
            error: lastError
        };
    }

    return {
        check: check,
        apply: apply,
        status: status,
        filePath: filePath,
        activeVersion: activeVersion,
        bundledVersion: bundledVersion
    };
}

module.exports = {
    compareSemver: compareSemver,
    createBundleUpdater: createBundleUpdater,
    looksValid: looksValid,
    looksValidChunk: looksValidChunk,
    computeSha256: computeSha256,
    extractExpectedSha256: extractExpectedSha256,
    verifyDigest: verifyDigest,
    CDN: CDN,
    DEFAULT_PACKAGE: DEFAULT_PACKAGE,
    FILES: FILES,
    OPTIONAL_BUNDLES: OPTIONAL_BUNDLES,
    CHUNK_NAMES: CHUNK_NAMES
};
