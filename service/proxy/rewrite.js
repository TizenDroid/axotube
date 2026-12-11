"use strict";

var SCRIPT_NONCE_RE = /<script\b[^>]*\bnonce\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>\x60]+))/i;
var VALID_NONCE_RE = /^[A-Za-z0-9+/=_-]{4,128}$/;

function extractScriptNonce(html) {
  if (!html || typeof html !== "string") return "";
  var m = SCRIPT_NONCE_RE.exec(html);
  if (!m) return "";
  var candidate = m[1] || m[2] || m[3] || "";
  return VALID_NONCE_RE.test(candidate) ? candidate : "";
}

function extractHostname(origin) {
  var match = /^https?:\/\/([^\/?#:]+)/i.exec(String(origin || ""));
  return match ? match[1] : "";
}

function hasRewritableToken(text) {
  return (
    text.indexOf("youtube.com") !== -1 ||
    text.indexOf("youtu.be") !== -1 ||
    text.indexOf("ytimg.com") !== -1 ||
    text.indexOf("googlevideo.com") !== -1 ||
    text.indexOf("gstatic.com") !== -1 ||
    text.indexOf("ggpht.com") !== -1 ||
    text.indexOf("clients1.google.com") !== -1 ||
    text.indexOf("googleapis.com") !== -1 ||
    text.indexOf("yt3.googleusercontent.com") !== -1 ||
    text.indexOf("location.href") !== -1 ||
    text.indexOf("location.toString") !== -1 ||
    text.indexOf("euri:") !== -1 ||
    text.indexOf("this.scheme") !== -1
  );
}

function rewriteTrustedText(text, portOrOpts, contentTypeArg) {
  if (!text || typeof text !== "string") return text;
  if (!hasRewritableToken(text)) return text;

  var isObj = portOrOpts && typeof portOrOpts === "object";
  var isContentTypeSecond = typeof portOrOpts === "string";
  var contentType = "";
  if (typeof contentTypeArg === "string") {
    contentType = contentTypeArg;
  } else if (isContentTypeSecond) {
    contentType = portOrOpts;
  } else if (isObj && typeof portOrOpts.contentType === "string") {
    contentType = portOrOpts.contentType;
  }

  var targetPort =
    (isObj ? portOrOpts.port : (typeof portOrOpts === "number" ? portOrOpts : 8081)) || 8081;
  var origin =
    isObj && typeof portOrOpts.origin === "string" && portOrOpts.origin
      ? portOrOpts.origin.replace(/\/+$/, "")
      : "http://localhost:" + targetPort;
  var isHttps =
    isObj && typeof portOrOpts.isHttps === "boolean"
      ? portOrOpts.isHttps
      : /^https:\/\//i.test(origin);

  var ct = String(contentType || "").toLowerCase();
  var isJson = ct.indexOf("application/json") !== -1 || ct.indexOf("+json") !== -1;
  var isCss = ct.indexOf("text/css") !== -1;
  var runJsRules = !isJson && !isCss;
  var runNonCssApiRules = !isCss;

  var proxyPrefix = origin + "/cors-bypass/";
  var escapedOrigin = origin.replace(/\//g, "\\/");
  var escapedProxyPrefix = escapedOrigin + "\\/cors-bypass\\/";
  var originHost = extractHostname(origin);

  if (text.indexOf("googlevideo.com") !== -1) {
    text = text.replace(/https:\/\/([a-zA-Z0-9-.]+)\.googlevideo\.com/g, proxyPrefix + "https://$1.googlevideo.com");
    if (runNonCssApiRules) {
      text = text.replace(
        /https:\\\/\\\/([a-zA-Z0-9-.]+)\.googlevideo\.com/g,
        escapedProxyPrefix + "https:\\/\\/$1.googlevideo.com"
      );
      text = text.replace(/"\/\/([a-zA-Z0-9-.]+)\.googlevideo\.com/g, '"' + proxyPrefix + "https://$1.googlevideo.com");
    }
  }

  if (text.indexOf("gstatic.com") !== -1) {
    text = text.replace(/https:\/\/www\.gstatic\.com/g, proxyPrefix + "https://www.gstatic.com");
    text = text.replace(/http:\/\/www\.gstatic\.com/g, proxyPrefix + "https://www.gstatic.com");
    text = text.replace(/"\/\/www\.gstatic\.com/g, '"' + proxyPrefix + "https://www.gstatic.com");
    text = text.replace(/\(\/\/www\.gstatic\.com/g, "(" + proxyPrefix + "https://www.gstatic.com");
  }

  if (runNonCssApiRules && text.indexOf("youtube.com") !== -1) {
    // TV lounge pairing calls www.youtube.com/api/lounge from the page origin
    // (localhost or proxy origin), which YouTube does not allow. Route those through cors-bypass.
    if (text.indexOf("api/lounge") !== -1) {
      text = text.replace(/(^|[^\/.:A-Za-z0-9])(?:https?:)?\/\/www\.youtube\.com\/api\/lounge/g, function (match, before) {
        return before + proxyPrefix + "https://www.youtube.com/api/lounge";
      });
    }
    if (text.indexOf("suggestqueries-clients6.youtube.com") !== -1) {
      text = text.replace(
        /https:\/\/suggestqueries-clients6\.youtube\.com/g,
        proxyPrefix + "https://suggestqueries-clients6.youtube.com"
      );
      text = text.replace(
        /http:\/\/suggestqueries-clients6\.youtube\.com/g,
        proxyPrefix + "https://suggestqueries-clients6.youtube.com"
      );
      text = text.replace(
        /https:\\\/\\\/suggestqueries-clients6\.youtube\.com/g,
        escapedProxyPrefix + "https:\\/\\/suggestqueries-clients6.youtube.com"
      );
      text = text.replace(
        /"\/\/suggestqueries-clients6\.youtube\.com/g,
        '"' + proxyPrefix + "https://suggestqueries-clients6.youtube.com"
      );
    }
  }

  if (text.indexOf("yt3.ggpht.com") !== -1) {
    text = text.replace(/https:\/\/yt3\.ggpht\.com/g, proxyPrefix + "https://yt3.ggpht.com");
  }

  if (runNonCssApiRules && text.indexOf("clients1.google.com") !== -1) {
    text = text.replace(/https:\/\/clients1\.google\.com/g, proxyPrefix + "https://clients1.google.com");
    text = text.replace(/http:\/\/clients1\.google\.com/g, proxyPrefix + "https://clients1.google.com");
    text = text.replace(/"\/\/clients1\.google\.com/g, '"' + proxyPrefix + "https://clients1.google.com");
  }

  if (runJsRules) {
    if (originHost && originHost !== "localhost" && text.indexOf("http://local") !== -1) {
      text = text.replace(/http:\/\/local(?![A-Za-z0-9_])/g, (isHttps ? "https://" : "http://") + originHost);
    }
    if (text.indexOf('Set(["www.youtube.com","accounts.google.com"]);') !== -1) {
      var extraHosts = '"localhost"';
      if (originHost && originHost !== "localhost") {
        extraHosts += ', "' + originHost.replace(/"/g, "") + '"';
      }
      text = text.replace(
        'Set(["www.youtube.com","accounts.google.com"]);',
        'Set(["www.youtube.com", "accounts.google.com", ' + extraHosts + "]);"
      );
    }
    if (text.indexOf("location.toString") !== -1) {
      text = text.replace(
        /:document\.location\.toString\(\)/g,
        ':document.location.toString().replace("' + origin + '", "https://www.youtube.com")'
      );
    }
    // Only rewrite a value that cannot span an argument list: no commas, parens or
    // braces, or a plain name() call.
    if (text.indexOf("euri:") !== -1) {
      text = text.replace(
        /euri:(?:[^,(){}]+|[\w$.]+\(\)),/g,
        'euri:document.location.toString().replace("' + origin + '", "https://www.youtube.com"),'
      );
    }
  }

  // Watch-history & playback stats endpoints on s.youtube.com (plain, escaped \/, and protocol-relative).
  if (runNonCssApiRules && text.indexOf("s.youtube.com") !== -1) {
    text = text.replace(/https:\/\/s\.youtube\.com/g, proxyPrefix + "https://s.youtube.com");
    text = text.replace(
      /https:\\\/\\\/s\.youtube\.com/g,
      escapedProxyPrefix + "https:\\/\\/s.youtube.com"
    );
    text = text.replace(/"\/\/s\.youtube\.com/g, '"' + proxyPrefix + "https://s.youtube.com");
  }

  // Bare hostname only: skip one already preceded by a URL character (no lookbehind for Node 4).
  if (runNonCssApiRules && text.indexOf("redirector.googlevideo.com") !== -1) {
    text = text.replace(/(^|[^\/.A-Za-z0-9])redirector\.googlevideo\.com/g, function (match, before) {
      return before + proxyPrefix + "https://redirector.googlevideo.com";
    });
  }

  if (runJsRules && !isHttps && text.indexOf("this.scheme") !== -1) {
    text = text.replace(
      /this\.scheme="https"/,
      'this.scheme=(typeof location!=="undefined"&&location.protocol==="https:"?"https":"http")'
    );
  }

  if (runNonCssApiRules && text.indexOf("googleapis.com") !== -1) {
    if (text.indexOf("jnn-pa.googleapis.com") !== -1) {
      text = text.replace(/https\:\/\/jnn-pa\.googleapis\.com/g, proxyPrefix + "https://jnn-pa.googleapis.com");
    }
    if (text.indexOf("youtubetoken-pa.googleapis.com") !== -1) {
      text = text.replace(
        /https:\/\/youtubetoken-pa\.googleapis\.com/g,
        proxyPrefix + "https://youtubetoken-pa.googleapis.com"
      );
      text = text.replace(
        /https:\\\/\\\/youtubetoken-pa\.googleapis\.com/g,
        escapedProxyPrefix + "https:\\/\\/youtubetoken-pa.googleapis.com"
      );
      text = text.replace(
        /"\/\/youtubetoken-pa\.googleapis\.com/g,
        '"' + proxyPrefix + "https://youtubetoken-pa.googleapis.com"
      );
    }
    if (text.indexOf("oauthdelegation-pa.googleapis.com") !== -1) {
      text = text.replace(
        /https:\/\/oauthdelegation-pa\.googleapis\.com/g,
        proxyPrefix + "https://oauthdelegation-pa.googleapis.com"
      );
      text = text.replace(
        /https:\\\/\\\/oauthdelegation-pa\.googleapis\.com/g,
        escapedProxyPrefix + "https:\\/\\/oauthdelegation-pa.googleapis.com"
      );
      text = text.replace(
        /"\/\/oauthdelegation-pa\.googleapis\.com/g,
        '"' + proxyPrefix + "https://oauthdelegation-pa.googleapis.com"
      );
    }
    if (text.indexOf("youtubei-att.googleapis.com") !== -1) {
      text = text.replace(
        /https:\/\/youtubei-att\.googleapis\.com/g,
        proxyPrefix + "https://youtubei-att.googleapis.com"
      );
      text = text.replace(
        /https:\\\/\\\/youtubei-att\.googleapis\.com/g,
        escapedProxyPrefix + "https:\\/\\/youtubei-att.googleapis.com"
      );
      text = text.replace(
        /"\/\/youtubei-att\.googleapis\.com/g,
        '"' + proxyPrefix + "https://youtubei-att.googleapis.com"
      );
    }
    if (text.indexOf("youtubei.googleapis.com") !== -1) {
      text = text.replace(
        /https:\/\/youtubei\.googleapis\.com/g,
        proxyPrefix + "https://youtubei.googleapis.com"
      );
      text = text.replace(
        /https:\\\/\\\/youtubei\.googleapis\.com/g,
        escapedProxyPrefix + "https:\\/\\/youtubei.googleapis.com"
      );
      text = text.replace(
        /"\/\/youtubei\.googleapis\.com/g,
        '"' + proxyPrefix + "https://youtubei.googleapis.com"
      );
    }
  }

  if (text.indexOf("yt3.googleusercontent.com") !== -1) {
    text = text.replace(/https:\/\/yt3\.googleusercontent\.com/g, proxyPrefix + "https://yt3.googleusercontent.com");
    text = text.replace(/"\/\/yt3\.googleusercontent\.com/g, '"' + proxyPrefix + "https://yt3.googleusercontent.com");
  }

  if (runJsRules && text.indexOf("location.href") !== -1) {
    text = text.replace(
      /=window\.location\.href;/g,
      '=window.location.href.replace("' + origin + '", "https://www.youtube.com");'
    );
    text = text.replace(
      /=document\.location\.href/g,
      '=document.location.href.replace("' + origin + '", "https://www.youtube.com")'
    );
  }

  // Collapse any stacked cors-bypass prefixes so rewriting is idempotent.
  var doubled = proxyPrefix + proxyPrefix;
  while (text.indexOf(doubled) !== -1) text = text.split(doubled).join(proxyPrefix);

  var escapedDoubled = escapedProxyPrefix + escapedProxyPrefix;
  while (text.indexOf(escapedDoubled) !== -1) text = text.split(escapedDoubled).join(escapedProxyPrefix);

  return text;
}

function injectPageBundles(text, options) {
  var opts = options || {};
  var selectedBundle = opts.selectedBundle || "userScript.js";
  var safeModeFlag = opts.safeMode ? "window.__AXOTUBE_SAFE_MODE__=true;" : "";
  var serviceUrlSnippet =
    typeof opts.serviceUrl === "string" && opts.serviceUrl
      ? 'window.__axotubeServiceUrl=' + JSON.stringify(opts.serviceUrl) + ";"
      : 'if(typeof location!=="undefined"&&(location.hostname==="localhost"||location.hostname==="127.0.0.1")){window.__axotubeServiceUrl="http://127.0.0.1:8090";}';
  var proxyOriginSnippet =
    'if(typeof location!=="undefined"&&location.origin){window.__axotubeProxyOrigin=location.origin;}';

  var nonce = extractScriptNonce(text);
  var nonceAttr = nonce ? ' nonce="' + nonce + '"' : "";

  var earlyTag =
    "<script" + nonceAttr + ">" +
    proxyOriginSnippet +
    serviceUrlSnippet +
    safeModeFlag +
    "</script>" +
    "<script" + nonceAttr + ' src="/axotube/early.js"></script>';

  var out = /<head(\s[^>]*)?>/i.test(text)
    ? text.replace(/<head(\s[^>]*)?>/i, function (m) { return m + earlyTag; })
    : earlyTag + text;

  var bundleTag = "<script" + nonceAttr + ' src="/axotube/' + selectedBundle + '"></script>';
  if (/<\/body>/i.test(out)) {
    out = out.replace(/<\/body>/i, function (m) { return bundleTag + m; });
  } else if (/<\/html>/i.test(out)) {
    out = out.replace(/<\/html>/i, function (m) { return bundleTag + m; });
  } else {
    out += bundleTag;
  }
  return out;
}

module.exports = {
  extractScriptNonce: extractScriptNonce,
  rewriteTrustedText: rewriteTrustedText,
  injectPageBundles: injectPageBundles
};
