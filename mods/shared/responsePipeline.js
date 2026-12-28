import { configRead } from "../config.js";
import { setPipelineMetricsState } from "../core/runtimeState.js";
import { scheduleTimeout } from "./scheduler.js";
import { scanYttv } from "./yttvScanner.js";

// Unified JSON.parse response pipeline + iterative single-pass AST visitor (ES5-safe).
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
  if (typeof setPipelineMetricsState === "function") {
    setPipelineMetricsState(pipelineMetrics);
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

function mergeSortedVisitors(a, b) {
  if (!a || !a.length) return b || [];
  if (!b || !b.length) return a;
  var out = a.slice();
  for (var i = 0; i < b.length; i++) {
    if (out.indexOf(b[i]) === -1) out.push(b[i]);
  }
  sortByPriority(out);
  return out;
}

function mkArrFrame(node, key, parent, pObj, pArr, path, depth, entered) {
  return { kind: 1, node: node, key: key, parent: parent, parentObjFrame: pObj, parentArrayFrame: pArr, idx: 0, path: path, depth: depth, entered: !!entered };
}

function mkObjFrame(node, key, parent, pObj, pArr, inArr, path, depth) {
  return { kind: 0, node: node, key: key, parent: parent, parentArrayFrame: pArr, parentObjFrame: pObj, inArray: !!inArr, path: path, depth: depth, entered: false, keys: null, kIdx: 0, initialKeyCount: 0, deletedAny: false };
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
    needsPath: !!opts.needsPath,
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

export function registerResponseVisitor(rendererTypesOrFn, fnOrOpts, options) {
  if (typeof rendererTypesOrFn === "function") {
    return registerNodeVisitor("*", rendererTypesOrFn, fnOrOpts);
  }
  return registerNodeVisitor(rendererTypesOrFn, fnOrOpts, options);
}

function isMetadataOnlyObject(obj) {
  for (var k in obj) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
    if (k !== "trackingParams" && k !== "clickTrackingParams") return false;
  }
  return true;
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

function normalizeVisitorList(visitors) {
  var out = [];
  if (!Array.isArray(visitors)) return out;
  for (var i = 0; i < visitors.length; i++) {
    var v = visitors[i];
    if (typeof v === "function") {
      out.push({
        types: ["*"],
        fn: v,
        priority: 0,
        name: v.name || "",
        shouldRun: null,
        needsPath: false,
        seq: i,
        reportedError: false,
      });
    } else if (v && typeof v === "object" && typeof v.fn === "function") {
      var types = Array.isArray(v.types) && v.types.length ? v.types : ["*"];
      out.push({
        types: types,
        fn: v.fn,
        priority: typeof v.priority === "number" ? v.priority : 0,
        name: v.name || "",
        shouldRun: typeof v.shouldRun === "function" ? v.shouldRun : null,
        needsPath: !!v.needsPath,
        seq: typeof v.seq === "number" ? v.seq : i,
        reportedError: !!v.reportedError,
        _orig: v,
      });
    }
  }
  sortByPriority(out);
  return out;
}

function invokeVisitorList(list, node, ctx) {
  for (var i = 0; i < list.length; i++) {
    var entry = list[i];
    try {
      var outcome = entry.fn(node, ctx);
      if (outcome === REMOVE_NODE) {
        return REMOVE_NODE;
      }
    } catch (err) {
      var targetEntry = entry._orig || entry;
      if (!targetEntry.reportedError) {
        targetEntry.reportedError = true;
        entry.reportedError = true;
        if (typeof console !== "undefined" && console && console.error) {
          console.error(
            "[AxoTube:responsePipeline] Node visitor failed (" + (entry.name || "anonymous") + "):",
            err
          );
        }
      }
    }
  }
  return null;
}

function runIterativeWalk(root, visitorList, meta) {
  var stats = { nodesVisited: 0, removedCount: 0, elapsedMs: 0, ran: false };
  if (!root || typeof root !== "object") return stats;
  if (!visitorList || !visitorList.length) return stats;

  var m = meta || {};
  var endpoint = inferEndpoint(root, m);
  var rawText = typeof m.text === "string" ? m.text : null;

  var byType = {};
  var rootVisitors = [];
  var wildcardVisitors = [];
  var activeCount = 0;
  var needsPath = !!m.needsPath;

  for (var v = 0; v < visitorList.length; v++) {
    var vis = visitorList[v];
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
    if (vis.needsPath) needsPath = true;
    var hasWildcard = false;
    for (var t = 0; t < vis.types.length; t++) {
      if (vis.types[t] === "*") {
        hasWildcard = true;
        break;
      }
    }
    if (hasWildcard) {
      wildcardVisitors.push(vis);
    } else {
      var seenTypes = {};
      for (var t2 = 0; t2 < vis.types.length; t2++) {
        var typeKey = vis.types[t2];
        if (seenTypes[typeKey]) continue;
        seenTypes[typeKey] = true;
        if (typeKey === "$root") {
          rootVisitors.push(vis);
        } else {
          if (!byType[typeKey]) byType[typeKey] = [];
          byType[typeKey].push(vis);
        }
      }
    }
  }

  if (activeCount === 0) return stats;

  var hasWildcards = wildcardVisitors.length > 0;
  var mergedRoot = hasWildcards ? mergeSortedVisitors(rootVisitors, wildcardVisitors) : rootVisitors;
  var mergedByType = {};

  stats.ran = true;
  var startTime = nowMs();
  var nodesVisited = 0;
  var removedCount = 0;
  var ancSet = typeof WeakSet === "function" ? new WeakSet() : null;
  var ancList = ancSet ? null : [];
  function isAncestor(o) { return ancSet ? ancSet.has(o) : ancList.indexOf(o) !== -1; }
  function enterAncestor(o) { if (ancSet) ancSet.add(o); else ancList.push(o); }
  function leaveAncestor(o) {
    if (ancSet) ancSet.delete(o);
    else { var ai = ancList.lastIndexOf(o); if (ai !== -1) ancList.splice(ai, 1); }
  }
  var maxDepth = typeof m.maxDepth === "number" && m.maxDepth > 0 ? m.maxDepth : MAX_TRAVERSAL_DEPTH;

  var stack = [];
  stack.push(
    Array.isArray(root)
      ? mkArrFrame(root, "", null, null, null, "", 0, false)
      : mkObjFrame(root, "", null, null, null, false, "", 0)
  );

  while (stack.length > 0) {
    var frame = stack[stack.length - 1];

    if (frame.kind === 1) {
      // Array frame
      var arr = frame.node;
      if (!frame.entered) {
        frame.entered = true;
        if (isAncestor(arr)) {
          stack.pop();
          if (
            frame.parentArrayFrame &&
            frame.parentArrayFrame.node[frame.parentArrayFrame.idx] === arr
          ) {
            frame.parentArrayFrame.idx++;
          }
          continue;
        }
        enterAncestor(arr);
        nodesVisited++;

        // Support typed visitors registered on array-valued properties (e.g. adPlacements, items)
        if (typeof frame.key === "string" && byType[frame.key]) {
          var arrCtx = {
            key: frame.key,
            parent: frame.parent,
            path: needsPath ? frame.path : "",
            endpoint: endpoint,
            root: root,
            text: rawText,
          };
          if (invokeVisitorList(byType[frame.key], arr, arrCtx) === REMOVE_NODE) {
            stack.pop();
            leaveAncestor(arr);
            if (frame.parentObjFrame) {
              if (Object.prototype.hasOwnProperty.call(frame.parentObjFrame.node, frame.key)) {
                delete frame.parentObjFrame.node[frame.key];
                frame.parentObjFrame.deletedAny = true;
              }
              removedCount++;
            }
            continue;
          }
          if (frame.parentObjFrame) {
            if (!Object.prototype.hasOwnProperty.call(frame.parentObjFrame.node, frame.key)) {
              frame.parentObjFrame.deletedAny = true;
              stack.pop();
              leaveAncestor(arr);
              continue;
            }
            if (frame.parentObjFrame.node[frame.key] !== arr) {
              stack.pop();
              leaveAncestor(arr);
              continue;
            }
          }
        }
      }

      if (frame.idx >= arr.length) {
        stack.pop();
        leaveAncestor(arr);
        if (
          frame.parentArrayFrame &&
          frame.parentArrayFrame.node[frame.parentArrayFrame.idx] === arr
        ) {
          frame.parentArrayFrame.idx++;
        }
        continue;
      }
      var elem = arr[frame.idx];
      if (!elem || typeof elem !== "object") {
        frame.idx++;
        continue;
      }
      var nextDepth = frame.depth + 1;
      if (nextDepth > maxDepth || isAncestor(elem)) {
        frame.idx++;
        continue;
      }
      var elemPath = needsPath ? frame.path + "[" + frame.idx + "]" : "";
      stack.push(
        Array.isArray(elem)
          ? mkArrFrame(elem, frame.idx, arr, null, frame, elemPath, nextDepth, false)
          : mkObjFrame(elem, frame.idx, arr, null, frame, true, elemPath, nextDepth)
      );
      continue;
    }

    // Object frame
    var node = frame.node;
    if (!frame.entered) {
      frame.entered = true;
      if (isAncestor(node)) {
        stack.pop();
        if (
          frame.inArray &&
          frame.parentArrayFrame &&
          frame.parentArrayFrame.node[frame.parentArrayFrame.idx] === node
        ) {
          frame.parentArrayFrame.idx++;
        }
        continue;
      }
      enterAncestor(node);
      nodesVisited++;

      // Unified priority-ordered execution of typed, root, and wildcard visitors.
      // Skips wildcard dispatch altogether when no active "*" visitors exist.
      var matchingVisitors = null;
      if (frame.parent === null) {
        if (mergedRoot.length) matchingVisitors = mergedRoot;
      } else if (typeof frame.key === "string" && byType[frame.key]) {
        if (!hasWildcards) {
          matchingVisitors = byType[frame.key];
        } else {
          if (!mergedByType[frame.key]) {
            mergedByType[frame.key] = mergeSortedVisitors(byType[frame.key], wildcardVisitors);
          }
          matchingVisitors = mergedByType[frame.key];
        }
      } else if (hasWildcards) {
        matchingVisitors = wildcardVisitors;
      }

      if (matchingVisitors && matchingVisitors.length) {
        var ctx = {
          key: frame.key,
          parent: frame.parent,
          path: needsPath ? frame.path : "",
          endpoint: endpoint,
          root: root,
          text: rawText,
        };
        if (invokeVisitorList(matchingVisitors, node, ctx) === REMOVE_NODE) {
          stack.pop();
          leaveAncestor(node);
          if (frame.inArray && frame.parentArrayFrame) {
            if (frame.parentArrayFrame.node[frame.parentArrayFrame.idx] === node) {
              frame.parentArrayFrame.node.splice(frame.parentArrayFrame.idx, 1);
            }
            removedCount++;
          } else if (frame.parentObjFrame) {
            if (Object.prototype.hasOwnProperty.call(frame.parentObjFrame.node, frame.key)) {
              delete frame.parentObjFrame.node[frame.key];
              frame.parentObjFrame.deletedAny = true;
            }
            removedCount++;
          }
          continue;
        }
        // Handle in-place splice/replace/delete by visitor without skipping siblings
        if (
          frame.inArray &&
          frame.parentArrayFrame &&
          frame.parentArrayFrame.node[frame.parentArrayFrame.idx] !== node
        ) {
          stack.pop();
          leaveAncestor(node);
          continue;
        }
        if (frame.parentObjFrame) {
          if (!Object.prototype.hasOwnProperty.call(frame.parentObjFrame.node, frame.key)) {
            frame.parentObjFrame.deletedAny = true;
            stack.pop();
            leaveAncestor(node);
            continue;
          }
          if (frame.parentObjFrame.node[frame.key] !== node) {
            var nextObj = frame.parentObjFrame.node[frame.key];
            leaveAncestor(node);
            if (nextObj && typeof nextObj === "object" && !isAncestor(nextObj)) {
              if (Array.isArray(nextObj)) {
                stack.pop();
                enterAncestor(nextObj);
                stack.push(mkArrFrame(nextObj, frame.key, frame.parent, frame.parentObjFrame, null, needsPath ? frame.path : "", frame.depth, true));
                continue;
              }
              node = nextObj;
              frame.node = nextObj;
              enterAncestor(nextObj);
            } else {
              stack.pop();
              continue;
            }
          }
        }
      }

      var nodeKeys = Object.keys(node);
      frame.keys = nodeKeys;
      frame.initialKeyCount = frame.inArray ? nodeKeys.length : 0;
      frame.kIdx = 0;
    }

    var pushedChild = false;
    while (frame.kIdx < frame.keys.length) {
      var prop = frame.keys[frame.kIdx++];
      if (!Object.prototype.hasOwnProperty.call(node, prop)) continue;
      var child = node[prop];
      if (!child || typeof child !== "object") continue;

      var childDepth = frame.depth + 1;
      if (childDepth > maxDepth || isAncestor(child)) {
        continue;
      }

      var childPath = needsPath ? (frame.path ? frame.path + "." + prop : prop) : "";

      stack.push(
        Array.isArray(child)
          ? mkArrFrame(child, prop, node, frame, null, childPath, childDepth, false)
          : mkObjFrame(child, prop, node, frame, null, false, childPath, childDepth)
      );
      pushedChild = true;
      break;
    }

    if (pushedChild) continue;

    // Done with object frame
    stack.pop();
    leaveAncestor(node);
    if (frame.inArray && frame.parentArrayFrame && frame.parentArrayFrame.node[frame.parentArrayFrame.idx] === node) {
      if (frame.deletedAny && isMetadataOnlyObject(node)) frame.parentArrayFrame.node.splice(frame.parentArrayFrame.idx, 1);
      else frame.parentArrayFrame.idx++;
    }
  }

  stats.nodesVisited = nodesVisited;
  stats.removedCount = removedCount;
  stats.elapsedMs = nowMs() - startTime;
  return stats;
}

export function walkJsonTree(root, visitors, meta) {
  if (!root || typeof root !== "object") return root;
  var normalized = normalizeVisitorList(visitors);
  if (!normalized.length) return root;
  var stats = runIterativeWalk(root, normalized, meta);
  if (meta && typeof meta.onStats === "function") {
    try {
      meta.onStats(stats);
    } catch (e) {}
  }
  return root;
}

export function runSinglePassVisitors(root, meta) {
  if (!root || typeof root !== "object") return root;
  if (!registeredVisitors.length) {
    syncGlobalMetrics();
    return root;
  }

  var stats = runIterativeWalk(root, registeredVisitors, meta);
  if (stats.ran) {
    pipelineMetrics.passCount++;
    pipelineMetrics.totalNodesVisited += stats.nodesVisited;
    pipelineMetrics.lastNodesVisited = stats.nodesVisited;
    pipelineMetrics.lastDurationMs = stats.elapsedMs;
    pipelineMetrics.totalDurationMs += stats.elapsedMs;
    pipelineMetrics.removedCount += stats.removedCount;
  }
  syncGlobalMetrics();

  return root;
}

export function resetPipelineForTests() {
  registeredHooks.length = registeredVisitors.length = visitorSeq = 0;
  pipelineMetrics.passCount = pipelineMetrics.totalNodesVisited = pipelineMetrics.lastNodesVisited = 0;
  pipelineMetrics.lastDurationMs = pipelineMetrics.totalDurationMs = pipelineMetrics.visitorCount = pipelineMetrics.removedCount = 0;
  syncGlobalMetrics();
}

function schedulePipelineTimer(fn, delayMs) {
  if (typeof scheduleTimeout === "function") {
    return scheduleTimeout(fn, delayMs);
  }
  if (typeof setTimeout === "function") {
    var id = setTimeout(fn, delayMs);
    return function () {
      if (typeof clearTimeout === "function") clearTimeout(id);
    };
  }
  return function () {};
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
    return runPipelineOnObject(result, text);
  }

  function runPipelineOnObject(result, text) {
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      return result;
    }
    if (typeof text === "string" && text.length < 8) {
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

    if (registeredHooks.length > 0) {
      var hooksSnapshot = registeredHooks.slice();
      for (var h = 0; h < hooksSnapshot.length; h++) {
        var hook = hooksSnapshot[h];
        try {
          hook.fn(result, text);
        } catch (err) {
          if (!hook.reportedError) {
            hook.reportedError = true;
            console.error("[AxoTube:responsePipeline] AxoTube response hook failed:", err);
          }
        }
      }
    }

    if (registeredVisitors.length > 0) {
      runSinglePassVisitors(result, { text: text });
    }

    return result;
  }

  function hookResponsePrototypeJson() {
    try {
      if (
        typeof Response === "function" &&
        Response.prototype &&
        typeof Response.prototype.json === "function" &&
        !Response.prototype.json.__axotubePipelineWrapped
      ) {
        var origJson = Response.prototype.json;
        var wrappedJson = function responseJsonPipeline() {
          var promise = origJson.apply(this, arguments);
          if (!promise || typeof promise.then !== "function") {
            return promise;
          }
          return promise.then(function (parsed) {
            return runPipelineOnObject(parsed, undefined);
          });
        };
        try {
          Object.defineProperty(wrappedJson, "__axotubePipelineWrapped", {
            value: true,
            configurable: true,
            enumerable: false,
            writable: true,
          });
        } catch (e0) {
          wrappedJson.__axotubePipelineWrapped = true;
        }
        Response.prototype.json = wrappedJson;
      }
    } catch (e) {
      // Ignore environments where Response.prototype.json cannot be overwritten.
    }
  }

  // YouTube may snapshot JSON.parse into its _yttv module namespace after
  // our userscript starts. Rebind those late snapshots as modules appear.
  function bindNativeParsers() {
    var foundParser = false;
    try {
      if (typeof window === "undefined" || !window._yttv) return false;
      if (typeof scanYttv === "function") {
        var scanned = scanYttv(false);
        if (scanned && scanned.jsonModules) {
          for (var i = 0; i < scanned.jsonModules.length; i++) {
            var jsonMod = scanned.jsonModules[i];
            try {
              if (jsonMod && typeof jsonMod.parse === "function") {
                foundParser = true;
                if (jsonMod.parse !== parse) jsonMod.parse = parse;
              }
            } catch (err) {
              // A frozen/host-owned module must not prevent other bindings.
            }
          }
          return foundParser;
        }
      }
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
  hookResponsePrototypeJson();
  syncGlobalMetrics();
  var nativeParserFound = bindNativeParsers();
  // Catch the initial creation of _yttv promptly, then back off. The rescan is
  // bounded: a native parser that appears later than about a minute is not
  // worth a timer that runs for the whole session.
  if (typeof window !== "undefined") {
    var checks = 0;
    function pollNativeParsers() {
      nativeParserFound = bindNativeParsers() || nativeParserFound;
      checks++;
      if (checks >= PARSER_RESCAN_LIMIT) return;
      schedulePipelineTimer(pollNativeParsers, !nativeParserFound && checks < 20 ? 250 : 5000);
    }
    schedulePipelineTimer(pollNativeParsers, nativeParserFound ? 5000 : 250);
  }
  return parse;
}
