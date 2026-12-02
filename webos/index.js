// LG webOS bootstrap script (strict ES5 for webOS 3/4/5/6/22+ without a transpiler).
// Parses window.launchParams and redirects to https://www.youtube.com/tv#/... where
// webOS injects webOSUserScripts/userScript.js.
(function (win) {
  "use strict";

  var YOUTUBE_ORIGIN_RE = /^https:\/\/www\.youtube\.com(?::443)?(\/|\?|#|$)/i;
  var CONTENT_INTENT_RE = /^.+(?=Content)/;
  var BASE_PATH = "https://www.youtube.com/tv";
  var BASE_HASH = "#/";
  var QUICK_ACCESS_DESTINATIONS = {
    subscriptions: "#/subscriptions",
    music: "#/music",
    watchlater: "#/watch_later",
    watch_later: "#/watch_later",
    search: "#/search",
    home: "#/"
  };

  function resolveQuickAccessHash(params) {
    if (!params || typeof params !== "object") return "";
    var raw =
      params.destination !== undefined
        ? params.destination
        : params.quickAccess !== undefined
          ? params.quickAccess
          : "";
    if (typeof raw !== "string") return "";
    var key = raw.trim().toLowerCase();
    if (!key) return "";
    return Object.prototype.hasOwnProperty.call(QUICK_ACCESS_DESTINATIONS, key)
      ? QUICK_ACCESS_DESTINATIONS[key]
      : "";
  }

  function decodePart(str) {
    try {
      return decodeURIComponent(String(str).replace(/\+/g, " "));
    } catch (e) {
      return String(str);
    }
  }

  function encodePart(str) {
    return encodeURIComponent(String(str)).replace(/%20/g, "+");
  }

  function parseQuery(query) {
    var pairs = [];
    if (!query) return pairs;
    var clean = query.charAt(0) === "?" ? query.substring(1) : query;
    if (!clean) return pairs;
    var parts = clean.split("&");
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      if (!part) continue;
      var eq = part.indexOf("=");
      if (eq === -1) {
        pairs.push([decodePart(part), ""]);
      } else {
        pairs.push([decodePart(part.substring(0, eq)), decodePart(part.substring(eq + 1))]);
      }
    }
    return pairs;
  }

  function setParam(pairs, key, value) {
    var val = String(value);
    var found = false;
    var next = [];
    for (var i = 0; i < pairs.length; i++) {
      if (pairs[i][0] === key) {
        if (!found) {
          next.push([key, val]);
          found = true;
        }
      } else {
        next.push(pairs[i]);
      }
    }
    if (!found) next.push([key, val]);
    return next;
  }

  function appendParam(pairs, key, value) {
    pairs.push([key, String(value)]);
    return pairs;
  }

  function getParam(pairs, key) {
    for (var i = 0; i < pairs.length; i++) {
      if (pairs[i][0] === key) return pairs[i][1];
    }
    return null;
  }

  function deleteParam(pairs, key) {
    var next = [];
    for (var i = 0; i < pairs.length; i++) {
      if (pairs[i][0] !== key) next.push(pairs[i]);
    }
    return next;
  }

  function serializeQuery(pairs) {
    var out = [];
    for (var i = 0; i < pairs.length; i++) {
      out.push(encodePart(pairs[i][0]) + "=" + encodePart(pairs[i][1]));
    }
    return out.join("&");
  }

  function splitUrl(urlStr) {
    var hashIdx = urlStr.indexOf("#");
    var beforeHash = hashIdx === -1 ? urlStr : urlStr.substring(0, hashIdx);
    var hash = hashIdx === -1 ? "" : urlStr.substring(hashIdx);
    var qIdx = beforeHash.indexOf("?");
    var base = qIdx === -1 ? beforeHash : beforeHash.substring(0, qIdx);
    var query = qIdx === -1 ? "" : beforeHash.substring(qIdx + 1);
    return { base: base, params: parseQuery(query), hash: hash };
  }

  function extractLaunchParams() {
    if (!win || !win.launchParams) return {};
    if (typeof win.launchParams === "object") return win.launchParams;
    if (typeof win.launchParams === "string") {
      try {
        var parsed = JSON.parse(win.launchParams);
        return parsed && typeof parsed === "object" ? parsed : {};
      } catch (e) {
        return {};
      }
    }
    return {};
  }

  function buildLaunchUrl(params) {
    var base = BASE_PATH;
    var hash = BASE_HASH;
    var pairs = [
      ["env_forceFullAnimation", "1"],
      ["env_enableWebSpeech", "1"],
      ["env_enableVoice", "1"]
    ];

    var safeParams = params && typeof params === "object" ? params : {};
    var contentTarget =
      safeParams.contentTarget !== undefined ? safeParams.contentTarget : safeParams.target;

    if (typeof contentTarget === "string") {
      if (YOUTUBE_ORIGIN_RE.test(contentTarget)) {
        var parsed = splitUrl(contentTarget);
        base = parsed.base;
        pairs = parsed.params;
        hash = parsed.hash;
      } else {
        if (contentTarget.indexOf("v=v=") === 0) {
          contentTarget = contentTarget.substring(2);
        }
        var extra = parseQuery(contentTarget);
        for (var i = 0; i < extra.length; i++) {
          pairs = appendParam(pairs, extra[i][0], extra[i][1]);
        }
      }
    } else if (contentTarget && typeof contentTarget === "object") {
      var intent = contentTarget.intent;
      var intentParam = contentTarget.intentParam;
      var match = typeof intent === "string" ? intent.match(CONTENT_INTENT_RE) : null;
      var voiceContentIntent = match && match[0] ? match[0].toLowerCase() : null;

      pairs = setParam(pairs, "inApp", "true");
      pairs = setParam(pairs, "vs", "9");
      if (voiceContentIntent) {
        pairs = setParam(pairs, "va", voiceContentIntent);
      }
      pairs = appendParam(pairs, "launch", "voice");
      if (voiceContentIntent === "search") {
        pairs = appendParam(pairs, "launch", "search");
      }
      if (intentParam !== null && intentParam !== undefined) {
        pairs = setParam(pairs, "vq", String(intentParam));
      }
    } else {
      var quickHash = resolveQuickAccessHash(safeParams);
      if (quickHash) {
        hash = quickHash;
      }
    }

    if (getParam(pairs, "theme") === "k") {
      pairs = deleteParam(pairs, "env_forceFullAnimation");
      pairs = deleteParam(pairs, "env_enableWebSpeech");
      pairs = deleteParam(pairs, "env_enableVoice");
    }

    var queryString = serializeQuery(pairs);
    return base + (queryString ? "?" + queryString : "") + hash;
  }

  function selectUserScriptBundle(userAgent) {
    var ua = String(userAgent || "");
    var match = /(?:Chrom(?:e|ium))\/(\d+)/i.exec(ua);
    var major = match ? parseInt(match[1], 10) : 0;
    return major >= 88 ? "userScript.modern.js" : "userScript.legacy.js";
  }

  if (win) {
    win.__AXOTUBE_SELECT_BUNDLE__ = selectUserScriptBundle;
    win.__AXOTUBE_PREFERRED_BUNDLE__ = selectUserScriptBundle(
      win.navigator && win.navigator.userAgent ? win.navigator.userAgent : ""
    );
  }

  function wakeCompanionService() {
    try {
      if (win && win.webOS && win.webOS.service && typeof win.webOS.service.request === "function") {
        win.webOS.service.request("luna://org.axotube.tv.service", {
          method: "start",
          parameters: {},
          onSuccess: function () {},
          onFailure: function () {}
        });
        return true;
      }
      if (win && typeof win.PalmServiceBridge === "function") {
        var bridge = new win.PalmServiceBridge();
        bridge.onservicecallback = function () {};
        bridge.call("luna://org.axotube.tv.service/start", "{}");
        return true;
      }
    } catch (e) {}
    return false;
  }

  function main() {
    wakeCompanionService();
    var url = buildLaunchUrl(extractLaunchParams());
    if (win && win.location) {
      win.location.href = url;
    }
  }

  main();
})(window);
