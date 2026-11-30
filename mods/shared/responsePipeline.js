import { configRead } from "../config.js";

/**
 * Unified JSON.parse response pipeline + Single-Pass AST Visitor engine.
 *
 * - Supports registerNodeVisitor(rendererTypes, fn, options) for single-pass JSON tree
 *   traversal with REMOVE_NODE pruning and cycle/depth guards.
 * - Keeps registerResponseHook(fn, options) and installResponsePipeline(filters)
 *   backward-compatible for non-tree-walk transforms.
 * - Exposes visitor metrics on window.__AXOTUBE_PIPELINE_METRICS__.
 * - ES5 / Chromium 38-47 safe.
 */
var installedParse = null;
// Matches "trackingParams" only; "clickTrackingParams" keeps its value.
var TRACKING_PARAMS_RE = /"trackingParams":"[^"]*"/g;
// Total rescans of YouTube's module registry: 20 quick ones plus about a minute
// of slower ones.
var PARSER_RESCAN_LIMIT = 32;
var MAX_TRAVERSAL_DEPTH = 60;

export var REMOVE_NODE = { __axotubeRemoveNode: true };

var registeredHooks = [];
var registeredVisitors = [];
var visitorSeq = 0;

var pipelineMetrics = {
  passCount: 0,
  totalNodesVisited: 0,
  lastNodesVisited: 0,
  lastDurationMs: 0,
  totalDurationMs: 0,
  visitorCount: 0,
  removedCount: 0,
};

function syncGlobalMetrics() {
  pipelineMetrics.visitorCount = registeredVisitors.length;
  if (typeof window !== "undefined" && window) {
    window.__AXOTUBE_PIPELINE_METRICS__ = pipelineMetrics;
  }
}

export function getPipelineMetrics() {
  syncGlobalMetrics();
  return pipelineMetrics;
}

function nowMs() {
  if (typeof performance !== "undefined" && performance && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function sortByPriority(list) {
  list.sort(function (a, b) {
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.seq - b.seq;
  });
}

export function registerResponseHook(fn, options) {
  if (typeof fn !== "function") {
    throw new TypeError("registerResponseHook requires a function");
  }
  var opts = options || {};
  var entry = {
    fn: fn,
    priority: typeof opts.priority === "number" ? opts.priority : 0,
    name: opts.name || "",
    seq: ++visitorSeq,
    reportedError: false,
  };
  registeredHooks.push(entry);
  sortByPriority(registeredHooks);
  return function unregisterHook() {
    var idx = registeredHooks.indexOf(entry);
    if (idx !== -1) registeredHooks.splice(idx, 1);
  };
}

export function registerNodeVisitor(rendererTypes, fn, options) {
  if (typeof fn !== "function") {
    throw new TypeError("registerNodeVisitor requires a visitor function");
  }
  var types = Array.isArray(rendererTypes) ? rendererTypes.slice() : [rendererTypes];
  var normalized = [];
  for (var i = 0; i < types.length; i++) {
    if (typeof types[i] === "string" && types[i]) {
      normalized.push(types[i]);
    }
  }
  if (!normalized.length) {
    throw new TypeError("registerNodeVisitor requires at least one renderer type");
  }
  var opts = options || {};
  var entry = {
    types: normalized,
    fn: fn,
    priority: typeof opts.priority === "number" ? opts.priority : 0,
    name: opts.name || "",
    shouldRun: typeof opts.shouldRun === "function" ? opts.shouldRun : null,
    seq: ++visitorSeq,
    reportedError: false,
  };
  registeredVisitors.push(entry);
  sortByPriority(registeredVisitors);
  syncGlobalMetrics();

  return function unregisterVisitor() {
    var idx = registeredVisitors.indexOf(entry);
    if (idx !== -1) registeredVisitors.splice(idx, 1);
    syncGlobalMetrics();
  };
}

function hasRemainingOwnKeys(obj) {
  for (var k in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, k)) return true;
  }
  return false;
}

function countOwnKeys(obj) {
  var n = 0;
  for (var k in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, k)) n++;
  }
  return n;
}

function inferEndpoint(root, meta) {
  if (meta && meta.endpoint) return meta.endpoint;
  if (!root || typeof root !== "object") return "unknown";
  if (root.contents && root.contents.tvBrowseRenderer) return "browse";
  if (root.contents && root.contents.singleColumnWatchNextResults) return "next";
  if (root.continuationContents) return "continuation";
  if (root.streamingData || root.playabilityStatus) return "player";
  if (root.items && Array.isArray(root.items)) return "guide";
  return "unknown";
}

export function runSinglePassVisitors(root, meta) {
  if (!root || typeof root !== "object") return root;
  if (!registeredVisitors.length) {
    syncGlobalMetrics();
    return root;
  }

  var m = meta || {};
  var endpoint = inferEndpoint(root, m);
  var rawText = typeof m.text === "string" ? m.text : null;

  // Partition active visitors by renderer type key for O(1) lookup per node.
  var byType = {};
  var wildcardVisitors = [];
  var activeCount = 0;

  for (var v = 0; v < registeredVisitors.length; v++) {
    var vis = registeredVisitors[v];
    if (vis.shouldRun) {
      var allow = false;
      try {
        allow = !!vis.shouldRun(root, { endpoint: endpoint, text: rawText, root: root });
      } catch (e) {
        allow = false;
      }
      if (!allow) continue;
    }
    activeCount++;
    for (var t = 0; t < vis.types.length; t++) {
      var typeKey = vis.types[t];
      if (typeKey === "*") {
        wildcardVisitors.push(vis);
      } else {
        if (!byType[typeKey]) byType[typeKey] = [];
        byType[typeKey].push(vis);
      }
    }
  }

  if (activeCount === 0) {
    syncGlobalMetrics();
    return root;
  }

  var startTime = nowMs();
  var nodesVisited = 0;
  var removedCount = 0;
  var visited = typeof WeakSet === "function" ? new WeakSet() : null;
  var REMOVE_WRAPPER = { __axotubeRemoveWrapper: true };

  function invokeList(list, node, ctx) {
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      try {
        var outcome = entry.fn(node, ctx);
        if (outcome === REMOVE_NODE) {
          return REMOVE_NODE;
        }
      } catch (err) {
        if (!entry.reportedError) {
          entry.reportedError = true;
          if (typeof console !== "undefined" && console && console.error) {
            console.error(
              "[AxoTube:responsePipeline] Node visitor failed (" + (entry.name || "anonymous") + "):",
              err,
            );
          }
        }
      }
    }
    return null;
  }

  function walk(node, key, parent, pathStr, depth, inArray) {
    if (!node || typeof node !== "object" || depth > MAX_TRAVERSAL_DEPTH) return null;
    if (visited) {
      if (visited.has(node)) return null;
      visited.add(node);
    }

    nodesVisited++;

    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) {
        var elem = node[i];
        if (!elem || typeof elem !== "object") continue;
        var res = walk(elem, i, node, pathStr + "[" + i + "]", depth + 1, true);
        if (res === REMOVE_NODE || res === REMOVE_WRAPPER) {
          node.splice(i, 1);
          i--;
          if (res === REMOVE_NODE) removedCount++;
        }
      }
      return null;
    }

    var ctx = {
      key: key,
      parent: parent,
      path: pathStr,
      endpoint: endpoint,
      root: root,
      text: rawText,
    };

    if (wildcardVisitors.length) {
      if (invokeList(wildcardVisitors, node, ctx) === REMOVE_NODE) {
        return REMOVE_NODE;
      }
    }

    var initialKeyCount = inArray ? countOwnKeys(node) : 0;
    var deletedAny = false;
    var keys = Object.keys(node);

    for (var k = 0; k < keys.length; k++) {
      var prop = keys[k];
      if (!Object.prototype.hasOwnProperty.call(node, prop)) continue;
      var child = node[prop];
      if (!child || typeof child !== "object") continue;

      var childPath = pathStr ? pathStr + "." + prop : prop;

      if (!Array.isArray(child) && byType[prop]) {
        var childCtx = {
          key: prop,
          parent: node,
          path: childPath,
          endpoint: endpoint,
          root: root,
          text: rawText,
        };
        if (invokeList(byType[prop], child, childCtx) === REMOVE_NODE) {
          delete node[prop];
          deletedAny = true;
          removedCount++;
          continue;
        }
      }

      var childRes = walk(child, prop, node, childPath, depth + 1, false);
      if (childRes === REMOVE_NODE) {
        delete node[prop];
        deletedAny = true;
        removedCount++;
      }
    }

    // If this object was a single-key renderer wrapper inside an array (e.g. { tileRenderer: {...} })
    // and its renderer was pruned, prune the empty wrapper from its parent array too
    // (without double-counting removedCount).
    if (inArray && deletedAny && initialKeyCount === 1 && !hasRemainingOwnKeys(node)) {
      return REMOVE_WRAPPER;
    }

    return null;
  }

  walk(root, "", null, "", 0, false);

  var elapsed = nowMs() - startTime;
  pipelineMetrics.passCount++;
  pipelineMetrics.totalNodesVisited += nodesVisited;
  pipelineMetrics.lastNodesVisited = nodesVisited;
  pipelineMetrics.lastDurationMs = elapsed;
  pipelineMetrics.totalDurationMs += elapsed;
  pipelineMetrics.removedCount += removedCount;
  syncGlobalMetrics();

  return root;
}

export function resetPipelineForTests() {
  registeredHooks.length = 0;
  registeredVisitors.length = 0;
  visitorSeq = 0;
  pipelineMetrics.passCount = 0;
  pipelineMetrics.totalNodesVisited = 0;
  pipelineMetrics.lastNodesVisited = 0;
  pipelineMetrics.lastDurationMs = 0;
  pipelineMetrics.totalDurationMs = 0;
  pipelineMetrics.visitorCount = 0;
  pipelineMetrics.removedCount = 0;
  syncGlobalMetrics();
}

export function installResponsePipeline(filters) {
  if (installedParse) return installedParse;

  var nativeParse = JSON.parse;
  filters = Array.isArray(filters) ? filters : [];
  var reportedErrors = [];

  function parse(text, reviver) {
    // Leave native errors, reviver behavior, receiver and argument forwarding
    // alone. In particular, do not catch syntax errors from nativeParse.
    // trackingParams are click-tracking tokens the TV never reads. Blanking them in the text
    // (one regex) is cheaper than parsing them and walking the object to remove them.
    var inputText = text;
    // A player response carries playbackTracking, the URLs of the watch-history reports. Its
    // tokens are left alone.
    if (
      typeof inputText === "string" &&
      inputText.indexOf('"trackingParams"') !== -1 &&
      inputText.indexOf('"playbackTracking"') === -1 &&
      configRead("stripTrackingParams") !== false
    ) {
      inputText = inputText.replace(TRACKING_PARAMS_RE, '"trackingParams":""');
    }
    var result;
    if (arguments.length <= 1) {
      result = nativeParse.call(this, inputText);
    } else if (arguments.length === 2) {
      result = nativeParse.call(this, inputText, reviver);
    } else {
      var args = Array.prototype.slice.call(arguments);
      args[0] = inputText;
      result = nativeParse.apply(this, args);
    }
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      return result;
    }

    for (var i = 0; i < filters.length; i++) {
      try {
        // The raw text lets filters skip work when it has no ad structures.
        filters[i](result, text);
      } catch (err) {
        if (!reportedErrors[i]) {
          reportedErrors[i] = true;
          console.error("[AxoTube:responsePipeline] AxoTube JSON response filter failed:", err);
        }
      }
    }

    for (var h = 0; h < registeredHooks.length; h++) {
      var hook = registeredHooks[h];
      try {
        hook.fn(result, text);
      } catch (err) {
        if (!hook.reportedError) {
          hook.reportedError = true;
          console.error("[AxoTube:responsePipeline] AxoTube response hook failed:", err);
        }
      }
    }

    if (registeredVisitors.length > 0) {
      runSinglePassVisitors(result, { text: text });
    }

    return result;
  }

  // YouTube may snapshot JSON.parse into its _yttv module namespace after
  // our userscript starts. Rebind those late snapshots as modules appear.
  function bindNativeParsers() {
    var foundParser = false;
    try {
      if (typeof window === "undefined" || !window._yttv) return false;
      var modules = window._yttv;
      for (var key in modules) {
        try {
          var nativeJSON = modules[key] && modules[key].JSON;
          if (nativeJSON && typeof nativeJSON.parse === "function") {
            foundParser = true;
            if (nativeJSON.parse !== parse) nativeJSON.parse = parse;
          }
        } catch (err) {
          // A frozen/host-owned module must not prevent other bindings.
        }
      }
    } catch (err) {
      // _yttv may not be initialized or accessible yet.
    }
    return foundParser;
  }

  JSON.parse = parse;
  installedParse = parse;
  syncGlobalMetrics();
  var nativeParserFound = bindNativeParsers();
  // Catch the initial creation of _yttv promptly, then back off. The rescan is
  // bounded: a native parser that appears later than about a minute is not
  // worth a timer that runs for the whole session.
  if (typeof window !== "undefined" && typeof setTimeout === "function") {
    var checks = 0;
    function pollNativeParsers() {
      nativeParserFound = bindNativeParsers() || nativeParserFound;
      checks++;
      if (checks >= PARSER_RESCAN_LIMIT) return;
      setTimeout(pollNativeParsers, !nativeParserFound && checks < 20 ? 250 : 5000);
    }
    setTimeout(pollNativeParsers, nativeParserFound ? 5000 : 250);
  }
  return parse;
}
