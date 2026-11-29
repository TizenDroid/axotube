"use strict";

// axotube standalone content proxy (127.0.0.1:8081). Built into the standalone
// bundle together with service.js by service/rollup.config.mjs.
var express = require('express');
var app = express();
var PORT = 8081;
var UPSTREAM_TIMEOUT_MS = 10000;
var fetch = require('node-fetch');
var https = require('https');
// Reuse TLS connections to YouTube across requests. Page, script and segment
// fetches otherwise each pay a new TCP+TLS handshake on the TV.
var upstreamAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 16 });
var URL = require('url');
var path = require('path');
var fs = require('fs');
var net = require('net');

var bundleUpdates = require('./bundleUpdates.cjs');
var diagnostics = require('./diagnostics.js');
var diagnosticsPage = require('./diagnosticsPage.js').diagnosticsPage;
// Shipped bundles, read-only inside the WGT. Newer bundles from the CDN are cached
// in a writable folder and preferred once they are newer than the shipped ones.
// The built bundle lives in standalone/service/dist, so the shipped folder is two
// levels up. Run from source (service/), it is standalone/userscript. Whichever exists.
var DATA_DIR = global.axotubeDataDir || __dirname;
var BUNDLED_DIR = (function () {
    var candidates = [
        path.join(DATA_DIR, '..', '..', 'userscript'),
        path.join(DATA_DIR, '..', 'standalone', 'userscript'),
        path.join(__dirname, '..', '..', 'userscript'),
        path.join(__dirname, '..', 'standalone', 'userscript')
    ];
    for (var i = 0; i < candidates.length; i++) {
        if (fs.existsSync(path.join(candidates[i], 'userScript.js'))) return candidates[i];
    }
    return candidates[0];
})();
function mkdirp(dir) {
    if (fs.existsSync(dir)) return;
    var parent = path.dirname(dir);
    if (parent !== dir) mkdirp(parent);
    fs.mkdirSync(dir);
}
var BUNDLE_CACHE_DIR = (function () {
    var preferred = path.join(DATA_DIR, 'bundle-cache');
    try {
        mkdirp(preferred);
        fs.accessSync(preferred, fs.W_OK); // fs.constants is missing on Node 4
        return preferred;
    } catch (e) {
        return path.join(require('os').tmpdir(), 'axotube-bundle-cache');
    }
})();
var BUNDLE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
// The first /tv page waits at most this long for the first update check.
var FIRST_CHECK_WAIT_MS = 4000;
var bundleUpdater = bundleUpdates.createBundleUpdater({
    bundledDir: BUNDLED_DIR,
    cacheDir: BUNDLE_CACHE_DIR,
    packageName: bundleUpdates.DEFAULT_PACKAGE,
    fetchText: function (url) {
        return fetch(url, { timeout: 8000, agent: upstreamAgent }).then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
            return res.text();
        });
    },
    log: function (msg) { console.log('[AxoTube:bundles] ' + msg); }
});
// Early bundle: injected at the start of <head>, before YouTube's own scripts.

var EXACT_CORS_HOSTS = {
    'www.gstatic.com': true,
    'yt3.ggpht.com': true,
    'clients1.google.com': true,
    's.youtube.com': true,
    'jnn-pa.googleapis.com': true,
    'yt3.googleusercontent.com': true,
    'redirector.googlevideo.com': true,
    'www.youtube.com': true,
    'youtube.com': true
};

function isPrivateHostname(hostname) {
    var host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
    if (!host) return true;
    if (host === 'localhost' || host === 'localhost.localdomain') return true;
    if (net.isIP(host)) {
        if (host === '::1' || host === '0.0.0.0' || host === '::') return true;
        if (/^127\./.test(host) || /^10\./.test(host) || /^169\.254\./.test(host) || /^192\.168\./.test(host)) return true;
        var m = /^172\.(\d+)\./.exec(host);
        if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
        if (/^fc/i.test(host) || /^fd/i.test(host) || /^fe[89ab]/i.test(host)) return true;
    }
    return false;
}

function isAllowedCorsTarget(parsed) {
    if (!parsed || parsed.protocol !== 'https:') return false;
    if (parsed.auth || parsed.username || parsed.password) return false;
    var hostname = String(parsed.hostname || '').toLowerCase();
    if (!hostname || isPrivateHostname(hostname)) return false;
    if (EXACT_CORS_HOSTS[hostname]) return true;
    return hostname === 'googlevideo.com' || hostname.slice(-16) === '.googlevideo.com';
}

// A target that already went through this proxy comes back as a prefix in front of
// the real URL: "http://localhost:8081/cors-bypass/...", or the malformed
// "http//localhost:8081/cors-bypass/..." that a page can build. Keep only what
// follows the last such prefix, so the request goes to the real host.
// A target that already went through this proxy comes back as a prefix in front of
// the real URL: "http://localhost:8081/cors-bypass/...", or the malformed
// "http//localhost:8081/cors-bypass/..." that a page can build. Keep only what
// follows the last such prefix, so the request goes to the real host.
function parseCorsTarget(rawTarget) {
    var decoded = String(rawTarget || '');
    try { decoded = decodeURIComponent(decoded); } catch (e) {}
    var SELF_CORS_PREFIX = /^(?:https?:\/\/)?(?:https?:?\/\/)?(?:localhost|127\.0\.0\.1)(?::\d+)?\/cors-bypass\//i;
    function unwrapSelfCorsPrefix(target) {
        var s = String(target || '');
        var m = SELF_CORS_PREFIX.exec(s);
        while (m) {
            s = s.substring(m[0].length);
            m = SELF_CORS_PREFIX.exec(s);
        }
        return s;
    }
    decoded = unwrapSelfCorsPrefix(decoded);
    if (decoded.indexOf('://') === -1) decoded = 'https://' + decoded;
    // Plain http to an allowed host is upgraded here, not refused. Runtime code
    // (and Chrome's HSTS upgrade) can produce http:// URLs for these hosts, and
    // YouTube would only answer with a redirect back to https.
    if (/^http:\/\//i.test(decoded)) decoded = 'https://' + decoded.slice('http://'.length).replace(/^([^\/?#]*?):80(?=[\/?#]|$)/, '$1');
    var parsed = URL.parse(decoded);
    return isAllowedCorsTarget(parsed) ? parsed : null;
}

// One retry for a request that died on a reused keep-alive socket (the server
// closed it while it sat idle). Seeks send several range requests at once, and
// a reset there surfaced as a 502 and a playback error. Only bodiless requests
// are retried, because a body stream cannot be sent twice.
function fetchUpstream(url, options, retriesLeft) {
    return fetch(url, options).catch(function (err) {
        var stale = err && (err.code === 'ECONNRESET' || err.code === 'EPIPE' || /socket hang up/i.test(String(err.message || '')));
        // A buffered body can be sent again. A stream cannot, so only those are not retried.
        var replayable = !options.body || Buffer.isBuffer(options.body);
        if (stale && retriesLeft > 0 && replayable) return fetchUpstream(url, options, retriesLeft - 1);
        throw err;
    });
}


// Node 4 has no AbortController, and node-fetch 2 accepts a signal only when its prototype
// constructor is named AbortSignal. The name comes from a string, so a minifier cannot
// rename the constructor (a plain function declaration was renamed, and every fetch failed).
var AbortSignalType = new Function(
    'return function AbortSignal() { this.aborted = false; this.listeners = []; };'
)();
AbortSignalType.prototype.addEventListener = function (type, fn) {
    if (type === 'abort') this.listeners.push(fn);
};
AbortSignalType.prototype.removeEventListener = function (type, fn) {
    var index = this.listeners.indexOf(fn);
    if (index !== -1) this.listeners.splice(index, 1);
};

function createUpstreamAbort() {
    var signal = new AbortSignalType();
    return {
        signal: signal,
        abort: function () {
            if (signal.aborted) return;
            signal.aborted = true;
            signal.listeners.slice().forEach(function (fn) { fn(); });
        }
    };
}

// Range requests that come back as errors or as a very small body are the seek
// failures. Logged so the failing request can be matched with the player log.
function logSuspiciousMedia(req, targetUrl, response) {
    var status = response.status;
    var rawLength = response.headers.get('content-length');
    var length = rawLength === null ? NaN : Number(rawLength);
    var isMedia = /\/videoplayback/.test(targetUrl);
    if (status >= 400 || (isMedia && req.headers.range && length > 0 && length < 4096)) {
        var parsed = URL.parse(targetUrl);
        var line = status + ' ' + parsed.pathname + ' range=' + (req.headers.range || '-') +
            ' length=' + (isNaN(length) ? '?' : length);
        console.warn('[AxoTube:proxy] ' + line);
        diagnostics.record('warn', 'media ' + line);
    }
}

// Keeps a cors-bypass redirect on the proxy when its target is an allowed host.
// Redirects to any other host are returned unchanged.
function rewriteCorsRedirect(location, fromUrl) {
    var absolute;
    try { absolute = URL.resolve(fromUrl, location); } catch (e) { return location; }
    return parseCorsTarget(absolute) ? 'http://localhost:' + PORT + '/cors-bypass/' + absolute : location;
}

// Browsers refuse a wildcard Access-Control-Allow-Origin on a request sent with
// credentials (the googlevideo playback POST does this). So the page's own origin
// is echoed back for the origins that can reach the proxy: the loopback page and
// youtube.com. Anything else keeps the wildcard, which is enough for plain requests.
function corsOriginFor(origin) {
    var o = String(origin || '');
    if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(o)) return o;
    if (o === 'https://www.youtube.com') return o;
    return null;
}

function applyCors(req, res) {
    var origin = corsOriginFor(req.get('Origin'));
    res.setHeader('Access-Control-Allow-Origin', origin || '*');
    if (origin) {
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Vary', 'Origin');
    }
}

app.use(function (req, res, next) {
    applyCors(req, res);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, PATCH, DELETE');
    // Echo the headers the browser asks for (for example x-goog-api-key) so a
    // preflight passes. Only plain header-name characters are echoed.
    var allowHeaders = 'Content-Type, Range, Accept, Origin, Referer';
    var requested = req.get('Access-Control-Request-Headers');
    if (requested && /^[A-Za-z0-9,\- ]{1,512}$/.test(requested)) allowHeaders += ', ' + requested;
    res.setHeader('Access-Control-Allow-Headers', allowHeaders);
    if (req.method === 'OPTIONS') return res.status(200).end();
    next();
});

// The splash compares this version with the WGT's own version and warns when they
// differ. The file is written by scripts/build-standalone.js next to core.js.
var SERVICE_VERSION = (function () {
    if (typeof global.axotubeServiceVersion === 'string' && global.axotubeServiceVersion) {
        return global.axotubeServiceVersion;
    }
    var files = [path.join(DATA_DIR, 'version.json'), path.join(__dirname, 'version.json')];
    for (var i = 0; i < files.length; i++) {
        try {
            var v = JSON.parse(fs.readFileSync(files[i], 'utf8')).version;
            if (v) return v;
        } catch (e) {
            // Try the next location.
        }
    }
    return 'unknown';
})();
diagnostics.setServiceVersion(SERVICE_VERSION);
diagnostics.setBundle(bundleUpdater.status());

app.get('/axotube/health', function (req, res) {
    res.status(200).json({ ok: true, version: SERVICE_VERSION });
});

// The same bundle files the proxy serves, read from disk. The CDP launcher inlines
// them into the page, so both paths run identical code.
function bundleText(name) {
    return fs.readFileSync(bundleUpdater.filePath(name), 'utf8');
}

// Starts YouTube under the debugger when the TV allows it (service/cdp/launcher.js).
// Mounted before the catch-all route, which would otherwise answer it.
// Kept so that a bundle change (check or apply) can re-register the page scripts.
var launcher = require('./cdp/launcher.js').mountRoutes(app, bundleText);
// Called after every check, so a newer cached bundle reaches the next page load.
function bundlesChanged() {
    try { launcher.refreshScripts(); } catch (err) { console.error('[AxoTube:launch] refresh failed: ' + err.message); }
}

// Scripts are revalidated on every load, but a 304 avoids the transfer when the
// file has not changed. The tag is built from size and mtime, which change on
// every build, so no content hashing is needed.
function serveScript(file, req, res) {
    fs.stat(file, function (statErr, stat) {
        if (statErr) return res.status(404).end();
        var etag = '"' + stat.size.toString(16) + '-' + Math.floor(stat.mtimeMs).toString(16) + '"';
        res.setHeader('ETag', etag);
        res.setHeader('Cache-Control', 'no-cache');
        if (req.headers['if-none-match'] === etag) return res.status(304).end();
        res.setHeader('Content-Type', 'application/javascript');
        fs.createReadStream(file).on('error', function () {
            if (!res.headersSent) res.status(404).end();
        }).pipe(res);
    });
}

app.get('/axotube/userScript.js', function (req, res) {
    serveScript(bundleUpdater.filePath('userScript.js'), req, res);
});

app.get('/axotube/early.js', function (req, res) {
    serveScript(bundleUpdater.filePath('early.js'), req, res);
});

function getServiceUpdateStatus() {
    if (global.axotubeServiceUpdater && typeof global.axotubeServiceUpdater.status === 'function') {
        return global.axotubeServiceUpdater.status();
    }
    return null;
}

function serviceErrorStatus(err) {
    var current = getServiceUpdateStatus();
    return {
        state: 'error',
        current: current && current.current ? current.current : null,
        latest: current && current.latest ? current.latest : null,
        error: String((err && err.message) || err),
        checkedAt: Date.now()
    };
}

function checkServiceUpdate() {
    if (global.axotubeServiceUpdater && typeof global.axotubeServiceUpdater.check === 'function') {
        try {
            return Promise.resolve(global.axotubeServiceUpdater.check()).catch(serviceErrorStatus);
        } catch (err) {
            return Promise.resolve(serviceErrorStatus(err));
        }
    }
    return Promise.resolve(null);
}

function withServiceStatus(bundleStatus, serviceStatus) {
    var out = {};
    if (bundleStatus && typeof bundleStatus === 'object') {
        var keys = Object.keys(bundleStatus);
        for (var i = 0; i < keys.length; i++) {
            out[keys[i]] = bundleStatus[keys[i]];
        }
    }
    out.service = serviceStatus;
    return out;
}

// Update status for the page's popup, and an apply that re-checks and reports
// back. The page reloads itself after apply, which picks up the new bundles.
app.get('/axotube/update', function (req, res) {
    res.json(withServiceStatus(bundleUpdater.status(), getServiceUpdateStatus()));
});

app.post('/axotube/update/apply', function (req, res) {
    Promise.all([
        Promise.resolve().then(function () { return bundleUpdater.apply(); }).catch(function () { return null; }),
        checkServiceUpdate()
    ]).then(function (results) {
        bundlesChanged();
        var status = bundleUpdater.status();
        var serviceStatus = results[1] || getServiceUpdateStatus();
        diagnostics.setBundle(status);
        if (serviceStatus) diagnostics.setServiceUpdate(serviceStatus);
        diagnostics.record(status.error ? 'error' : 'info', 'update apply: ' + (status.error || 'bundle ' + status.current));
        res.json(withServiceStatus(status, serviceStatus));
    }).catch(function (err) {
        var msg = String((err && err.message) || err);
        diagnostics.record('error', 'update apply: ' + msg);
        res.status(500).json(withServiceStatus({ current: null, latest: null, available: false, error: msg }, getServiceUpdateStatus()));
    });
});

// Runs a fresh CDN check. GET /axotube/update only reports the last cached result,
// so "Check for updates" needs this to learn about a release published since boot.
app.post('/axotube/update/check', function (req, res) {
    Promise.all([
        Promise.resolve().then(function () { return bundleUpdater.check(); }).catch(function () { return null; }),
        checkServiceUpdate()
    ]).then(function (results) {
        bundlesChanged();
        var status = bundleUpdater.status();
        var serviceStatus = results[1] || getServiceUpdateStatus();
        diagnostics.setBundle(status);
        if (serviceStatus) diagnostics.setServiceUpdate(serviceStatus);
        diagnostics.record(status.error ? 'error' : 'info', 'update check: ' + (status.error || (status.available ? 'bundle ' + status.latest + ' available' : 'up to date')));
        res.json(withServiceStatus(status, serviceStatus));
    }).catch(function (err) {
        var msg = String((err && err.message) || err);
        diagnostics.record('error', 'update check: ' + msg);
        res.status(500).json(withServiceStatus({ current: null, latest: null, available: false, error: msg }, getServiceUpdateStatus()));
    });
});

// The diagnostics page the red key opens on the TV, and the data it reads. Served
// from the proxy, so it still works when YouTube's page is not loaded.
app.get('/axotube/diagnostics', function (req, res) {
    res.type('html').send(diagnosticsPage);
});

app.get('/axotube/diagnostics.json', function (req, res) {
    diagnostics.setBundle(bundleUpdater.status());
    var serviceStatus = getServiceUpdateStatus();
    if (serviceStatus) diagnostics.setServiceUpdate(serviceStatus);
    var summary = diagnostics.summary();
    // The phone-readable report and its QR code. Null when the TV has no LAN address.
    summary.exportUrl = diagnostics.exportUrl();
    res.json(summary);
});

// The same report as plain text, for the page's copy button (same origin as the page).
app.get('/axotube/diagnostics.txt', function (req, res) {
    diagnostics.setBundle(bundleUpdater.status());
    var serviceStatus = getServiceUpdateStatus();
    if (serviceStatus) diagnostics.setServiceUpdate(serviceStatus);
    res.type('text/plain; charset=utf-8').send(diagnostics.exportText(diagnostics.lanAddress()));
});

// The QR code of the export link, for the page.
app.get('/axotube/diagnostics/qr', function (req, res) {
    var gif = diagnostics.qrGif();
    if (!gif) return res.status(503).type('text/plain').send('No LAN address');
    res.type('image/gif').send(gif);
});

// Hosts that get the page's login cookies on cors-bypass requests. Without a
// proxy, the page sends these cookies to YouTube itself, so the proxied player's
// innertube, attestation and watch-history reports need them to look like the same
// session. s.youtube.com carries those reports. Googlevideo and every other bypass
// host stay cookie-free.
var COOKIE_CORS_HOSTS = { 'www.youtube.com': true, 'youtube.com': true, 's.youtube.com': true };

// The TV client identifies the signed-in account by its Authorization header as well
// as by cookies. Its /youtubei/ calls carry that header, but a watch-history report is
// an image or beacon request that cannot carry one, so YouTube records it against no
// one. The proxy keeps the last header the page sent on a /youtubei/ call to these
// hosts, and gives it to /api/stats/ requests that have none. The page's own
// Authorization header is still dropped on cors-bypass.
var ACCOUNT_CORS_HOSTS = { 'www.youtube.com': true, 'youtube.com': true, 's.youtube.com': true };
var lastYoutubeAuthorization = null;
var lastYoutubeAuthUser = null;

function rememberYoutubeAuthorization(req, parsedTarget) {
    if (!req || !req.headers || !parsedTarget || !parsedTarget.pathname) return;
    var host = String(parsedTarget.hostname || '').toLowerCase();
    if (!ACCOUNT_CORS_HOSTS[host] || parsedTarget.pathname.indexOf('/youtubei/') !== 0) return;
    var auth = req.headers.authorization;
    if (auth) lastYoutubeAuthorization = String(auth);
    var authUser = req.headers['x-goog-authuser'];
    if (authUser !== undefined && authUser !== null && String(authUser) !== '') {
        lastYoutubeAuthUser = String(authUser);
    }
}

function buildUpstreamHeaders(req, parsedTarget, isCorsBypass) {
    var headers = {};
    var sendCookies = !isCorsBypass || !!COOKIE_CORS_HOSTS[String(parsedTarget.hostname || '').toLowerCase()];
    var blocked = {
        host: true,
        connection: true,
        'proxy-connection': true,
        'content-length': true,
        'transfer-encoding': true,
        'accept-encoding': true
    };
    if (isCorsBypass) {
        if (!sendCookies) {
            blocked.cookie = true;
        }
        blocked.authorization = true;
        blocked['proxy-authorization'] = true;
        blocked['x-axotube-token'] = true;
    }

    Object.keys(req.headers || {}).forEach(function (key) {
        var lower = key.toLowerCase();
        if (blocked[lower]) return;
        headers[lower] = req.headers[key];
    });

    if (sendCookies && req.headers.cookie) {
        headers.cookie = req.headers.cookie
            .replace(/__LocalSecure-/g, '__Secure-')
            .replace(/__LocalHost-/g, '__Host-');
    }

    headers.host = parsedTarget.host;
    // A watch-history report names the account only through this header (see above).
    var statsPath = String(parsedTarget.pathname || '');
    var isAccountStats = (statsPath.indexOf('/api/stats/') === 0 ||
        statsPath === '/ptracking' ||
        statsPath.indexOf('/ptracking/') === 0 ||
        statsPath.indexOf('/ptracking?') === 0) &&
        ACCOUNT_CORS_HOSTS[String(parsedTarget.hostname || '').toLowerCase()];
    if (isAccountStats) {
        if (!headers.authorization && lastYoutubeAuthorization) {
            headers.authorization = lastYoutubeAuthorization;
        }
        if (!headers['x-goog-authuser'] && lastYoutubeAuthUser !== null) {
            headers['x-goog-authuser'] = lastYoutubeAuthUser;
        }
    }
    headers.origin = 'https://www.youtube.com';
    if (headers.referer) headers.referer = 'https://www.youtube.com/tv';
    headers['accept-encoding'] = 'gzip, deflate';
    return headers;
}

function rewriteTrustedText(text) {
    var proxyPrefix = 'http://localhost:' + PORT + '/cors-bypass/';

    text = text.replace(/https:\/\/([a-zA-Z0-9-.]+)\.googlevideo\.com/g, proxyPrefix + 'https://$1.googlevideo.com');
    text = text.replace(/https:\\\/\\\/([a-zA-Z0-9-.]+)\.googlevideo\.com/g, 'http:\\\/\\\/localhost:' + PORT + '\\\/cors-bypass\\\/https:\\\/\\\/$1.googlevideo.com');
    text = text.replace(/"\/\/([a-zA-Z0-9-.]+)\.googlevideo\.com/g, '"' + proxyPrefix + 'https://$1.googlevideo.com');

    text = text.replace(/https:\/\/www\.gstatic\.com/g, proxyPrefix + 'https://www.gstatic.com');
    text = text.replace(/http:\/\/www\.gstatic\.com/g, proxyPrefix + 'https://www.gstatic.com');
    text = text.replace(/"\/\/www\.gstatic\.com/g, '"' + proxyPrefix + 'https://www.gstatic.com');
    text = text.replace(/\(\/\/www\.gstatic\.com/g, '(' + proxyPrefix + 'https://www.gstatic.com');
    // TV lounge pairing calls www.youtube.com/api/lounge from the page origin
    // (localhost), which YouTube does not allow. Route those through cors-bypass.
    // The lookahead-style guard keeps an already prefixed URL from being
    // prefixed again.
    text = text.replace(/(^|[^\/.:A-Za-z0-9])(?:https?:)?\/\/www\.youtube\.com\/api\/lounge/g, function (match, before) {
        return before + proxyPrefix + 'https://www.youtube.com/api/lounge';
    });
    text = text.replace(/https:\/\/yt3\.ggpht\.com/g, proxyPrefix + 'https://yt3.ggpht.com');
    text = text.replace(/https:\/\/clients1\.google\.com/g, proxyPrefix + 'https://clients1.google.com');
    text = text.replace(/http:\/\/clients1\.google\.com/g, proxyPrefix + 'https://clients1.google.com');
    text = text.replace(/"\/\/clients1\.google\.com/g, '"' + proxyPrefix + 'https://clients1.google.com');
    text = text.replace('Set(["www.youtube.com","accounts.google.com"]);', 'Set(["www.youtube.com", "accounts.google.com", "localhost"]);');
    text = text.replace(/:document\.location\.toString\(\)/g, ':document.location.toString().replace("http://localhost:' + PORT + '", "https://www.youtube.com")');
    // Only rewrite a value that cannot span an argument list: no commas, parens or
    // braces, or a plain name() call. A call such as f(x,y) is left alone rather
    // than cut at its inner comma, which used to produce invalid JavaScript.
    text = text.replace(/euri:(?:[^,(){}]+|[\w$.]+\(\)),/g, 'euri:document.location.toString().replace("http://localhost:' + PORT + '", "https://www.youtube.com"),');
    text = text.replace(/https:\/\/s\.youtube\.com/g, proxyPrefix + 'https://s.youtube.com');
    text = text.replace(/https:\\\/\\\/s\.youtube\.com/g, 'http:\\\/\\\/localhost:' + PORT + '\\\/cors-bypass\\\/https:\\\/\\\/s.youtube.com');
    text = text.replace(/"\/\/s\.youtube\.com/g, '"' + proxyPrefix + 'https://s.youtube.com');
    // A bare hostname only: skip one already preceded by a URL character. The
    // googlevideo rules above have already prefixed "https://redirector...", and
    // matching it again produced a double proxy prefix. No lookbehind, so this
    // runs on the older JS engine the Tizen service uses.
    text = text.replace(/(^|[^\/.A-Za-z0-9])redirector\.googlevideo\.com/g, function (match, before) {
        return before + proxyPrefix + 'https://redirector.googlevideo.com';
    });
    text = text.replace(/this\.scheme="https"/, 'this.scheme="http"');
    text = text.replace(/https\:\/\/jnn-pa\.googleapis\.com/g, proxyPrefix + 'https://jnn-pa.googleapis.com');
    text = text.replace(/https:\/\/yt3\.googleusercontent\.com/g, proxyPrefix + 'https://yt3.googleusercontent.com');
    text = text.replace(/"\/\/yt3\.googleusercontent\.com/g, '"' + proxyPrefix + 'https://yt3.googleusercontent.com');
    text = text.replace(/=window\.location\.href;/, '=window.location.href.replace("http://localhost:' + PORT + '", "https://www.youtube.com");');
    text = text.replace(/=document\.location\.href/, '=document.location.href.replace("http://localhost:' + PORT + '", "https://www.youtube.com")');
    // The rules above can wrap a host that is already behind the prefix. A second
    // pass over the same text must not stack the prefix, so collapse any repeat.
    var doubled = 'http://localhost:' + PORT + '/cors-bypass/http://localhost:' + PORT + '/cors-bypass/';
    var single = 'http://localhost:' + PORT + '/cors-bypass/';
    while (text.indexOf(doubled) !== -1) text = text.split(doubled).join(single);
    var escapedDoubled = 'http:\\/\\/localhost:' + PORT + '\\/cors-bypass\\/http:\\/\\/localhost:' + PORT + '\\/cors-bypass\\/';
    var escapedSingle = 'http:\\/\\/localhost:' + PORT + '\\/cors-bypass\\/';
    while (text.indexOf(escapedDoubled) !== -1) text = text.split(escapedDoubled).join(escapedSingle);
    return text;
}

// Messages for the TV's toast queue. standalone service.js registers the queue;
// until then (and in the Tizen-only build) messages are dropped.
function notify(text) {
    if (typeof global.axotubeNotify === 'function') global.axotubeNotify(text);
}

// A failed check is usually a network that is not up yet when the TV boots, so it
// is retried on a short backoff. If every retry fails, the user hears about it once.
var CHECK_RETRY_DELAYS_MS = [30 * 1000, 2 * 60 * 1000, 10 * 60 * 1000];
function checkWithRetry(attempt) {
    return bundleUpdater.check().then(function () {
        bundlesChanged();
        if (!bundleUpdater.status().error) return;
        if (attempt < CHECK_RETRY_DELAYS_MS.length) {
            setTimeout(function () { checkWithRetry(attempt + 1); }, CHECK_RETRY_DELAYS_MS[attempt]);
        } else {
            notify('Could not check for AxoTube updates. Restart the app to try again.');
        }
    });
}
// Start the first check now. The /tv page waits briefly for it, so the first load
// after an update already gets the new bundle, and the wait never exceeds the cap.
var firstBundleCheck = checkWithRetry(0);
var firstBundleCheckDone = false;
firstBundleCheck.then(function () { firstBundleCheckDone = true; });
setInterval(function () { bundleUpdater.check().then(bundlesChanged); }, BUNDLE_CHECK_INTERVAL_MS);
app.use(function (req, res, next) {
    if (firstBundleCheckDone || req.url.indexOf('/tv') !== 0 || req.url.indexOf('/tv_config') !== -1) {
        return next();
    }
    var cap = new Promise(function (resolve) { setTimeout(resolve, FIRST_CHECK_WAIT_MS); });
    Promise.race([firstBundleCheck, cap]).then(function () { next(); });
});

// Reads a POST, PUT or PATCH body into memory before it is forwarded. Playback
// seeks send these (the player's segment requests), and a body held in a buffer
// can be sent again when the upstream socket was reset. A stream could not be.
var MAX_REQUEST_BODY_BYTES = 16 * 1024 * 1024;
app.use(function (req, res, next) {
    if (['POST', 'PUT', 'PATCH'].indexOf(req.method) === -1) return next();
    var chunks = [];
    var size = 0;
    var failed = false;
    req.on('data', function (chunk) {
        size += chunk.length;
        if (size > MAX_REQUEST_BODY_BYTES) {
            failed = true;
            if (!res.headersSent) res.status(413).send('Request body too large');
            req.resume();
            return;
        }
        chunks.push(chunk);
    });
    req.on('end', function () {
        if (failed) return;
        req.rawBody = Buffer.concat(chunks);
        next();
    });
    req.on('error', function () {
        if (!res.headersSent) res.status(400).send('Bad request body');
    });
});

app.all('*', function (req, res) {
    var isCorsBypass = req.path.indexOf('/cors-bypass/') === 0;
    var parsedTarget;

    if (isCorsBypass) {
        parsedTarget = parseCorsTarget(req.url.substring('/cors-bypass/'.length));
        if (!parsedTarget) return res.status(403).send('Blocked CORS proxy target');
    } else {
        parsedTarget = URL.parse('https://www.youtube.com' + req.url);
    }

    var targetUrl = URL.format(parsedTarget);
    rememberYoutubeAuthorization(req, parsedTarget);
    var hasBody = ['POST', 'PUT', 'PATCH'].indexOf(req.method) !== -1;
    var fetchOptions = {
        method: req.method,
        headers: buildUpstreamHeaders(req, parsedTarget, isCorsBypass),
        body: hasBody ? req.rawBody : undefined,
        redirect: 'manual',
        timeout: UPSTREAM_TIMEOUT_MS,
        agent: upstreamAgent
    };
    // The player closes its side when a seek moves on. Abort the upstream request then:
    // otherwise its keep-alive socket stays busy until the whole body arrives, and the
    // range requests of later seeks queue behind it in the socket pool.
    var upstreamAbort = createUpstreamAbort();
    fetchOptions.signal = upstreamAbort.signal;
    res.on('close', function () {
        if (!res.finished) upstreamAbort.abort();
    });

    fetchUpstream(targetUrl, fetchOptions, 1)
        .then(function (response) {
            logSuspiciousMedia(req, targetUrl, response);
            res.status(req.method === 'OPTIONS' ? 200 : response.status);
            var rawHeaders = response.headers.raw();
            Object.keys(rawHeaders).forEach(function (key) {
                var lower = key.toLowerCase();
                var skip = {
                    'content-encoding': true,
                    'content-length': true,
                    'transfer-encoding': true,
                    'content-security-policy': true,
                    'alt-svc': true,
                    'access-control-allow-origin': true,
                    connection: true
                };
                if (skip[lower]) return;
                if (lower === 'set-cookie') {
                    if (isCorsBypass) return;
                    var cookies = rawHeaders[key];
                    if (Array.isArray(cookies)) {
                        res.setHeader('Set-Cookie', cookies.map(function (cookieStr) {
                            return cookieStr
                                .replace(/^__Secure-/i, '__LocalSecure-')
                                .replace(/^__Host-/i, '__LocalHost-')
                                .replace(/Domain=[^;]+/i, 'Domain=localhost')
                                .replace(/;\s*Secure/i, '')
                                .replace(/;\s*SameSite=None/i, '')
                                .replace(/;\s*;/g, ';')
                                .replace(/;\s*$/, '');
                        }));
                    }
                    return;
                }
                if (lower === 'location') {
                    // Redirects must stay on the proxy. Otherwise the WebView follows
                    // them out of the proxy and loses every rewrite. LocalProxy.java
                    // does the same rewrite for youtube.com; cors-bypass redirects
                    // (for example redirector.googlevideo.com -> a media host) need it
                    // too, or the follow-up request fails CORS from the localhost page.
                    var location = response.headers.get(key);
                    if (location !== null) {
                        res.setHeader(key, isCorsBypass
                            ? rewriteCorsRedirect(location, targetUrl)
                            : location.replace('https://www.youtube.com/', 'http://localhost:' + PORT + '/'));
                    }
                    return;
                }
                var value = response.headers.get(key);
                if (value !== null) res.setHeader(key, value);
            });
            applyCors(req, res);

            var contentType = response.headers.get('content-type') || '';
            var textLike = contentType.indexOf('text/html') !== -1 ||
                contentType.indexOf('application/json') !== -1 ||
                contentType.indexOf('javascript') !== -1 ||
                contentType.indexOf('text/css') !== -1;

            if (!textLike) {
                if (response.body) {
                    // A body that breaks mid-stream must end the response. Without this the
                    // player waits on a response that never finishes, until its own timeout.
                    response.body.on('error', function () {
                        if (!res.finished) res.end();
                    });
                    response.body.pipe(res);
                } else {
                    res.end();
                }
                return;
            }

            return response.text().then(function (text) {
                if (!isCorsBypass && req.url.indexOf('/tv') === 0 && req.url.indexOf('/tv_config') === -1) {
                    // Early bundle first, right after <head>, so its overrides exist
                    // before YouTube reads them. The main bundle stays at the end.
                    // The marker tells the page that this AxoTube service answers on
                    // 8090. The page checks it, not the user agent, so the APK and the
                    // WGT both get the control features whatever their UA string is.
                    var earlyTag = '<script>window.__axotubeServiceUrl="http://127.0.0.1:8090";</script>'
                        + '<script src="http://localhost:' + PORT + '/axotube/early.js"></script>';
                    text = /<head(\s[^>]*)?>/i.test(text)
                        ? text.replace(/<head(\s[^>]*)?>/i, function (m) { return m + earlyTag; })
                        : earlyTag + text;
                    text += '<script src="http://localhost:' + PORT + '/axotube/userScript.js"></script>';
                }
                text = rewriteTrustedText(text);
                res.send(text);
            });
        })
        .catch(function (error) {
            console.error('Proxy Error for [' + targetUrl + ']: ' + error);
            if (!res.headersSent) res.status(502).send('Proxy Connection Broken');
        });
});

// The content proxy is intentionally loopback-only; DIAL/phone control stays on 8090.
// Lets the loader (service/loader.js) know this copy is listening, and when it has
// failed to. The loader rolls back a downloaded core that never gets here.
global.axotubeListenStarted = true;
var server = app.listen(PORT, '127.0.0.1', function () {
    console.log('[AxoTube:service] listening on 127.0.0.1:' + PORT);
    if (typeof global.axotubeOnHealthy === 'function') {
        try { global.axotubeOnHealthy(); } catch (err) { console.error('[AxoTube:service] health hook failed: ' + err.message); }
    }
});
// Without this, a busy port (e.g. an earlier instance still running) fails
// silently and the splash only ever times out.
server.on('error', function (err) {
    console.error('[AxoTube:service] could not listen on port ' + PORT + ': ' + err.code);
    if (typeof global.axotubeOnListenError === 'function') {
        try { global.axotubeOnListenError(err.code); } catch (hookErr) { /* the loader is best effort */ }
    }
});
