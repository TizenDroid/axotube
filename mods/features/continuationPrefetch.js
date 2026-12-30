// Continuation prefetch (optional; off by default).
//
// A browse page loads its rows a page at a time. When the app requests page N, the response
// names page N+1. With this on, page N+1 is requested as soon as page N arrives, so it is
// already here when the viewer reaches the end of the rows. The early copy is used only when
// the app asks for exactly that token; any other request goes to the network as usual. Copies
// are kept for a short time, and only a couple at once.
//
// Only XMLHttpRequest is handled. The TV app sends its browse requests that way.
import { configRead } from "../config.js";
import { canPreloadExtraRows } from "../core/deviceBudget.js";
import { bump } from "./ads/stats.js";
import { debugLog } from "../shared/debugLog.js";
import { registerResponseVisitor, walkJsonTree } from "../shared/responsePipeline.js";
import { scheduleTimeout } from "../shared/scheduler.js";

export var PREFETCH_TTL_MS = 60000;
export var PREFETCH_KEEP = 2;
export var BROWSE_PATH = "/youtubei/v1/browse";
export var BOT_CHECK_COOLDOWN_MS = 900000; // 15 minutes
export var DEFAULT_AUTOLOAD_THRESHOLD = 1;
export var PRELOAD_AUTOLOAD_THRESHOLD = 4;

var botCheckBlockedUntil = 0;

function monotonicNowMs() {
  if (typeof performance !== "undefined" && performance && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

export function isBotCheckResponse(text) {
  if (typeof text !== "string" || !text) return false;
  return (
    text.indexOf("LOGIN_REQUIRED") !== -1 ||
    text.indexOf("Sign in to confirm you") !== -1 ||
    text.indexOf("bot") !== -1 && text.indexOf("confirm you're not a bot") !== -1
  );
}

export function tripBotCheckCircuitBreaker(nowMs) {
  var t = typeof nowMs === "number" && isFinite(nowMs) ? nowMs : monotonicNowMs();
  botCheckBlockedUntil = t + BOT_CHECK_COOLDOWN_MS;
  return botCheckBlockedUntil;
}

export function isBotCheckCircuitOpen(nowMs) {
  if (botCheckBlockedUntil <= 0) return false;
  var t = typeof nowMs === "number" && isFinite(nowMs) ? nowMs : monotonicNowMs();
  if (t >= botCheckBlockedUntil) {
    botCheckBlockedUntil = 0;
    return false;
  }
  return true;
}

export function resetBotCheckCircuitBreaker() {
  botCheckBlockedUntil = 0;
}

export function computeAutoloadThreshold(env) {
  if (!enabled() || isBotCheckCircuitOpen()) return DEFAULT_AUTOLOAD_THRESHOLD;
  try {
    if (typeof canPreloadExtraRows === "function" && canPreloadExtraRows(env)) {
      return PRELOAD_AUTOLOAD_THRESHOLD;
    }
  } catch (e) {}
  return DEFAULT_AUTOLOAD_THRESHOLD;
}

var NEXT_TOKEN_PATTERNS = [
  /"continuationCommand":\s*\{\s*"token":\s*"([^"]+)"/,
  /"nextContinuationData":\s*\{\s*"continuation":\s*"([^"]+)"/,
];

var lastExtractedToken = null;
var continuationVisitorRegistered = false;

export function extractContinuationTokenFromTree(root) {
  if (!root || typeof root !== "object") return null;
  var found = null;
  function visitor(node, ctx) {
    if (found) return;
    var key = ctx && ctx.key;
    if (key === "continuationCommand" && node && typeof node.token === "string" && node.token) {
      found = node.token;
    } else if (
      key === "nextContinuationData" &&
      node &&
      typeof node.continuation === "string" &&
      node.continuation
    ) {
      found = node.continuation;
    }
  }
  if (typeof walkJsonTree === "function") {
    walkJsonTree(root, [{ types: ["continuationCommand", "nextContinuationData"], fn: visitor }]);
  } else {
    var stack = [root];
    var seen = typeof WeakSet === "function" ? new WeakSet() : null;
    while (stack.length > 0 && !found) {
      var cur = stack.pop();
      if (!cur || typeof cur !== "object") continue;
      if (seen) {
        if (seen.has(cur)) continue;
        seen.add(cur);
      }
      if (Array.isArray(cur)) {
        for (var i = cur.length - 1; i >= 0; i--) {
          if (cur[i] && typeof cur[i] === "object") stack.push(cur[i]);
        }
        continue;
      }
      if (cur.continuationCommand && typeof cur.continuationCommand.token === "string" && cur.continuationCommand.token) {
        found = cur.continuationCommand.token;
        break;
      }
      if (cur.nextContinuationData && typeof cur.nextContinuationData.continuation === "string" && cur.nextContinuationData.continuation) {
        found = cur.nextContinuationData.continuation;
        break;
      }
      var keys = Object.keys(cur);
      for (var k = keys.length - 1; k >= 0; k--) {
        var val = cur[keys[k]];
        if (val && typeof val === "object") stack.push(val);
      }
    }
  }
  return found;
}

export function getLastExtractedContinuationToken() {
  return lastExtractedToken;
}

// The token of the next page a response names, or null.
export function nextContinuationToken(text) {
  if (typeof text !== "string") return null;
  for (var i = 0; i < NEXT_TOKEN_PATTERNS.length; i++) {
    var match = NEXT_TOKEN_PATTERNS[i].exec(text);
    if (match) return match[1];
  }
  return null;
}

// The continuation token a request asks for, or null.
export function requestedContinuationToken(body) {
  var match = /"continuation":\s*"([^"]+)"/.exec(body);
  return match ? match[1] : null;
}

// The request body with its continuation token replaced. Only whole quoted values match, so a
// token that is a prefix of another is left alone.
export function swapContinuationToken(body, fromToken, toToken) {
  return body.split('"' + fromToken + '"').join('"' + toToken + '"');
}

// Holds early pages: at most PREFETCH_KEEP, each for PREFETCH_TTL_MS, oldest dropped first.
export function createPrefetchStore(now) {
  var entries = [];
  function prune() {
    var t = now();
    entries = entries.filter(function (e) {
      return t - e.at <= PREFETCH_TTL_MS;
    });
    while (entries.length > PREFETCH_KEEP) entries.shift();
  }
  return {
    has: function (token) {
      prune();
      return entries.some(function (e) {
        return e.token === token;
      });
    },
    put: function (token, page) {
      prune();
      if (entries.some(function (e) { return e.token === token; })) return;
      entries.push({ token: token, page: page, at: now() });
      prune();
    },
    take: function (token) {
      prune();
      for (var i = 0; i < entries.length; i++) {
        if (entries[i].token === token) {
          var page = entries[i].page;
          entries.splice(i, 1);
          return page;
        }
      }
      return null;
    },
    size: function () {
      prune();
      return entries.length;
    },
  };
}

function enabled() {
  return configRead("prefetchContinuations") === true;
}

function defineValue(obj, name, value) {
  Object.defineProperty(obj, name, { value: value, configurable: true });
}

// One header's value out of a raw header block, as getResponseHeader returns it.
function findHeader(rawHeaders, name) {
  var wanted = String(name).toLowerCase();
  var values = [];
  rawHeaders.split(/\r?\n/).forEach(function (line) {
    var colon = line.indexOf(":");
    if (colon > 0 && line.slice(0, colon).trim().toLowerCase() === wanted) {
      values.push(line.slice(colon + 1).trim());
    }
  });
  return values.length ? values.join(", ") : null;
}

// Completes a request from an early copy: the state the app reads, then its callbacks.
// The headers matter: without a content type the app drops the page and stops loading rows.
function deliver(xhr, page) {
  var run = function () {
    try {
      defineValue(xhr, "readyState", 4);
      defineValue(xhr, "status", 200);
      defineValue(xhr, "statusText", "OK");
      defineValue(xhr, "responseURL", page.url || (xhr.__axoRequest && xhr.__axoRequest.url) || "");
      defineValue(xhr, "responseText", page.text);
      defineValue(xhr, "response", page.text);
      defineValue(xhr, "getAllResponseHeaders", function () {
        return page.headers;
      });
      defineValue(xhr, "getResponseHeader", function (name) {
        return findHeader(page.headers, name);
      });
      if (typeof xhr.onreadystatechange === "function") xhr.onreadystatechange();
      xhr.dispatchEvent(new Event("load"));
      xhr.dispatchEvent(new Event("loadend"));
    } catch (err) {
      debugLog("shelves", "continuation prefetch: delivery failed", err);
    }
  };
  if (typeof scheduleTimeout === "function") {
    scheduleTimeout(run, 0);
  } else {
    setTimeout(run, 0);
  }
}

// Requests the page that follows, with the same headers, as an internal request (not hooked).
function requestEarly(win, info, body, fromToken, toToken, store) {
  if (isBotCheckCircuitOpen()) return;
  var early = new win.XMLHttpRequest();
  early.__axoInternal = true;
  early.open("POST", info.url, true);
  Object.keys(info.headers).forEach(function (name) {
    early.setRequestHeader(name, info.headers[name]);
  });
  early.addEventListener("load", function () {
    if (isBotCheckResponse(early.responseText)) {
      tripBotCheckCircuitBreaker();
      return;
    }
    if (early.status === 200) {
      store.put(toToken, {
        text: early.responseText,
        headers: early.getAllResponseHeaders() || "",
        url: early.responseURL || info.url,
      });
      bump("continuationPrefetched");
    }
  });
  early.send(swapContinuationToken(body, fromToken, toToken));
}

export function installContinuationPrefetch(win, store) {
  if (!win || win.__axotubeContinuationPrefetch) return false;
  var XHR = win.XMLHttpRequest;
  if (!XHR || !XHR.prototype || typeof XHR.prototype.send !== "function") return false;
  win.__axotubeContinuationPrefetch = true;

  var origOpen = XHR.prototype.open;
  var origSetRequestHeader = XHR.prototype.setRequestHeader;
  var origSend = XHR.prototype.send;

  XHR.prototype.open = function (method, url) {
    var urlStr = typeof url === "string" ? url : (url && typeof url.href === "string" ? url.href : "");
    if (!enabled() || this.__axoInternal === true || !urlStr || urlStr.indexOf(BROWSE_PATH) === -1) {
      this.__axoRequest = null;
      return origOpen.apply(this, arguments);
    }
    this.__axoRequest = {
      method: String(method).toUpperCase(),
      url: urlStr,
      headers: {},
      internal: false,
    };
    return origOpen.apply(this, arguments);
  };

  XHR.prototype.setRequestHeader = function (name, value) {
    if (this.__axoRequest) this.__axoRequest.headers[name] = value;
    return origSetRequestHeader.apply(this, arguments);
  };

  XHR.prototype.send = function (body) {
    var info = this.__axoRequest;
    var browsePost =
      info &&
      !info.internal &&
      info.method === "POST" &&
      info.url.indexOf(BROWSE_PATH) !== -1 &&
      typeof body === "string";
    if (!browsePost || !enabled()) return origSend.apply(this, arguments);

    var asked = requestedContinuationToken(body);
    if (asked) {
      var early = store.take(asked);
      if (early !== null) {
        bump("continuationPrefetchServed");
        deliver(this, early);
        return undefined;
      }
    }

    // The response to this request names the page after it: request that one early.
    var xhr = this;
    this.addEventListener("load", function () {
      if (!enabled() || !asked || xhr.status !== 200) return;
      if (isBotCheckResponse(xhr.responseText)) {
        tripBotCheckCircuitBreaker();
        return;
      }
      if (isBotCheckCircuitOpen()) return;
      var next = nextContinuationToken(xhr.responseText);
      if (!next || next === asked || store.has(next)) return;
      requestEarly(win, info, body, asked, next, store);
    });
    return origSend.apply(this, arguments);
  };
  return true;
}

var sharedStore = createPrefetchStore(function () {
  return Date.now();
});

export function initContinuationPrefetch() {
  if (!continuationVisitorRegistered && typeof registerResponseVisitor === "function") {
    continuationVisitorRegistered = true;
    registerResponseVisitor(
      ["continuationCommand", "nextContinuationData"],
      function continuationTokenVisitor(node, ctx) {
        var key = ctx && ctx.key;
        if (key === "continuationCommand" && node && typeof node.token === "string" && node.token) {
          lastExtractedToken = node.token;
        } else if (
          key === "nextContinuationData" &&
          node &&
          typeof node.continuation === "string" &&
          node.continuation
        ) {
          lastExtractedToken = node.continuation;
          if (typeof node.autoloadThresholdItemsFromEnd === "number") {
            node.autoloadThresholdItemsFromEnd = computeAutoloadThreshold();
          }
        }
      },
      {
        name: "continuationPrefetch",
        priority: 55,
        shouldRun: function (_root, meta) {
          if (!enabled()) return false;
          if (meta && typeof meta.text === "string") {
            return (
              meta.text.indexOf("continuationCommand") !== -1 ||
              meta.text.indexOf("nextContinuationData") !== -1
            );
          }
          return true;
        },
      }
    );
  }
  installContinuationPrefetch(typeof window !== "undefined" ? window : null, sharedStore);
}
