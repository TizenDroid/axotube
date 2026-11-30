"use strict";

function rewriteTrustedText(text, port) {
  var targetPort = port || 8081;
  var proxyPrefix = "http://localhost:" + targetPort + "/cors-bypass/";

  text = text.replace(/https:\/\/([a-zA-Z0-9-.]+)\.googlevideo\.com/g, proxyPrefix + "https://$1.googlevideo.com");
  text = text.replace(
    /https:\\\/\\\/([a-zA-Z0-9-.]+)\.googlevideo\.com/g,
    "http:\\/\\/localhost:" + targetPort + "\\/cors-bypass\\/https:\\/\\/$1.googlevideo.com"
  );
  text = text.replace(/"\/\/([a-zA-Z0-9-.]+)\.googlevideo\.com/g, '"' + proxyPrefix + "https://$1.googlevideo.com");

  text = text.replace(/https:\/\/www\.gstatic\.com/g, proxyPrefix + "https://www.gstatic.com");
  text = text.replace(/http:\/\/www\.gstatic\.com/g, proxyPrefix + "https://www.gstatic.com");
  text = text.replace(/"\/\/www\.gstatic\.com/g, '"' + proxyPrefix + "https://www.gstatic.com");
  text = text.replace(/\(\/\/www\.gstatic\.com/g, "(" + proxyPrefix + "https://www.gstatic.com");

  // TV lounge pairing calls www.youtube.com/api/lounge from the page origin
  // (localhost), which YouTube does not allow. Route those through cors-bypass.
  text = text.replace(/(^|[^\/.:A-Za-z0-9])(?:https?:)?\/\/www\.youtube\.com\/api\/lounge/g, function (match, before) {
    return before + proxyPrefix + "https://www.youtube.com/api/lounge";
  });

  text = text.replace(/https:\/\/yt3\.ggpht\.com/g, proxyPrefix + "https://yt3.ggpht.com");
  text = text.replace(/https:\/\/clients1\.google\.com/g, proxyPrefix + "https://clients1.google.com");
  text = text.replace(/http:\/\/clients1\.google\.com/g, proxyPrefix + "https://clients1.google.com");
  text = text.replace(/"\/\/clients1\.google\.com/g, '"' + proxyPrefix + "https://clients1.google.com");

  text = text.replace(
    'Set(["www.youtube.com","accounts.google.com"]);',
    'Set(["www.youtube.com", "accounts.google.com", "localhost"]);'
  );
  text = text.replace(
    /:document\.location\.toString\(\)/g,
    ':document.location.toString().replace("http://localhost:' + targetPort + '", "https://www.youtube.com")'
  );
  // Only rewrite a value that cannot span an argument list: no commas, parens or
  // braces, or a plain name() call.
  text = text.replace(
    /euri:(?:[^,(){}]+|[\w$.]+\(\)),/g,
    'euri:document.location.toString().replace("http://localhost:' + targetPort + '", "https://www.youtube.com"),'
  );

  // Watch-history & playback stats endpoints on s.youtube.com (plain, escaped \/, and protocol-relative).
  text = text.replace(/https:\/\/s\.youtube\.com/g, proxyPrefix + "https://s.youtube.com");
  text = text.replace(
    /https:\\\/\\\/s\.youtube\.com/g,
    "http:\\/\\/localhost:" + targetPort + "\\/cors-bypass\\/https:\\/\\/s.youtube.com"
  );
  text = text.replace(/"\/\/s\.youtube\.com/g, '"' + proxyPrefix + "https://s.youtube.com");

  // Bare hostname only: skip one already preceded by a URL character (no lookbehind for Node 4).
  text = text.replace(/(^|[^\/.A-Za-z0-9])redirector\.googlevideo\.com/g, function (match, before) {
    return before + proxyPrefix + "https://redirector.googlevideo.com";
  });

  text = text.replace(/this\.scheme="https"/, 'this.scheme="http"');
  text = text.replace(/https\:\/\/jnn-pa\.googleapis\.com/g, proxyPrefix + "https://jnn-pa.googleapis.com");
  text = text.replace(/https:\/\/yt3\.googleusercontent\.com/g, proxyPrefix + "https://yt3.googleusercontent.com");
  text = text.replace(/"\/\/yt3\.googleusercontent\.com/g, '"' + proxyPrefix + "https://yt3.googleusercontent.com");
  text = text.replace(
    /=window\.location\.href;/,
    '=window.location.href.replace("http://localhost:' + targetPort + '", "https://www.youtube.com");'
  );
  text = text.replace(
    /=document\.location\.href/,
    '=document.location.href.replace("http://localhost:' + targetPort + '", "https://www.youtube.com")'
  );

  // Collapse any stacked cors-bypass prefixes so rewriting is idempotent.
  var doubled = "http://localhost:" + targetPort + "/cors-bypass/http://localhost:" + targetPort + "/cors-bypass/";
  var single = "http://localhost:" + targetPort + "/cors-bypass/";
  while (text.indexOf(doubled) !== -1) text = text.split(doubled).join(single);

  var escapedDoubled =
    "http:\\/\\/localhost:" + targetPort + "\\/cors-bypass\\/http:\\/\\/localhost:" + targetPort + "\\/cors-bypass\\/";
  var escapedSingle = "http:\\/\\/localhost:" + targetPort + "\\/cors-bypass\\/";
  while (text.indexOf(escapedDoubled) !== -1) text = text.split(escapedDoubled).join(escapedSingle);

  return text;
}

function injectPageBundles(text, options) {
  var opts = options || {};
  var port = opts.port || 8081;
  var selectedBundle = opts.selectedBundle || "userScript.js";
  var safeModeFlag = opts.safeMode ? "window.__AXOTUBE_SAFE_MODE__=true;" : "";
  var earlyTag =
    '<script>window.__axotubeServiceUrl="http://127.0.0.1:8090";' +
    safeModeFlag +
    "</script>" +
    '<script src="http://localhost:' + port + '/axotube/early.js"></script>';

  var out = /<head(\s[^>]*)?>/i.test(text)
    ? text.replace(/<head(\s[^>]*)?>/i, function (m) { return m + earlyTag; })
    : earlyTag + text;

  out += '<script src="http://localhost:' + port + "/axotube/" + selectedBundle + '"></script>';
  return out;
}

module.exports = {
  rewriteTrustedText: rewriteTrustedText,
  injectPageBundles: injectPageBundles
};
