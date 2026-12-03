import { configRead } from "../config.js";
import { setPipelineMetricsState } from "../core/runtimeState.js";
import { scheduleTimeout } from "./scheduler.js";

/**
 * Unified JSON.parse response pipeline + Iterative Single-Pass AST Visitor engine.
 *
 * - Provides walkJsonTree(root, visitors, meta) using an explicit stack
 *   (cycle/depth-guarded, zero recursion stack overflow risk).
 * - Supports registerResponseVisitor(...) and registerNodeVisitor(rendererTypes, fn, options)
 *   for single-pass JSON tree traversal with REMOVE_NODE pruning.
 * - Keeps registerResponseHook(fn, options) and installResponsePipeline(filters)
 *   backward-compatible for non-tree-walk transforms.
 * - Exposes visitor metrics via runtimeState (window.__AXOTUBE__.pipelineMetrics).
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

export function registerResponseVisitor(rendererTypesOrFn, fnOrOpts, options) {
  if (typeof rendererTypesOrFn === "function") {
    return registerNodeVisitor("*", rendererTypesOrFn, fnOrOpts);
  }
  return registerNodeVisitor(rendererTypesOrFn, fnOrOpts, options);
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
        seq: typeof v.seq === "number" ? v.seq : i,
        reportedError: !!v.reportedError,
        _orig: v,
      });
    }
  }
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
  var wildcardVisitors = [];
  var activeCount = 0;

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
        if (!byType[typeKey]) byType[typeKey] = [];
        byType[typeKey].push(vis);
      }
    }
  }

  if (activeCount === 0) return stats;

  stats.ran = true;
  var startTime = nowMs();
  var nodesVisited = 0;
  var removedCount = 0;
  // Track only active ancestors on the current traversal stack so true cycles
  // are guarded while non-cyclic shared object references (DAGs) are visited.
  var activeAncestorSet = typeof WeakSet === "function" ? new WeakSet() : null;
  var activeAncestorList = activeAncestorSet ? null : [];
  function isAncestor(obj) {
    if (activeAncestorSet) return activeAncestorSet.has(obj);
    for (var ai = activeAncestorList.length - 1; ai >= 0; ai--) {
      if (activeAncestorList[ai] === obj) return true;
    }
    return false;
  }
  function enterAncestor(obj) {
    if (activeAncestorSet) {
      activeAncestorSet.add(obj);
    } else {
      activeAncestorList.push(obj);
    }
  }
  function leaveAncestor(obj) {
    if (activeAncestorSet) {
      activeAncestorSet.delete(obj);
    } else {
      for (var ai = activeAncestorList.length - 1; ai >= 0; ai--) {
        if (activeAncestorList[ai] === obj) {
          activeAncestorList.splice(ai, 1);
          break;
        }
      }
    }
  }
  var maxDepth = typeof m.maxDepth === "number" && m.maxDepth > 0 ? m.maxDepth : MAX_TRAVERSAL_DEPTH;

  var stack = [];
  if (Array.isArray(root)) {
    enterAncestor(root);
    nodesVisited++;
    stack.push({
      kind: 1,
      node: root,
      idx: 0,
      path: "",
      depth: 0,
      parentArrayFrame: null,
    });
  } else {
    stack.push({
      kind: 0,
      node: root,
      key: "",
      parent: null,
      parentArrayFrame: null,
      parentObjFrame: null,
      inArray: false,
      path: "",
      depth: 0,
      entered: false,
      keys: null,
      kIdx: 0,
      initialKeyCount: 0,
      deletedAny: false,
    });
  }

  while (stack.length > 0) {
    var frame = stack[stack.length - 1];

    if (frame.kind === 1) {
      // Array frame
      var arr = frame.node;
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
      var elemPath = frame.path + "[" + frame.idx + "]";
      if (Array.isArray(elem)) {
        enterAncestor(elem);
        nodesVisited++;
        stack.push({
          kind: 1,
          node: elem,
          idx: 0,
          path: elemPath,
          depth: nextDepth,
          parentArrayFrame: frame,
        });
      } else {
        stack.push({
          kind: 0,
          node: elem,
          key: frame.idx,
          parent: arr,
          parentArrayFrame: frame,
          parentObjFrame: null,
          inArray: true,
          path: elemPath,
          depth: nextDepth,
          entered: false,
          keys: null,
          kIdx: 0,
          initialKeyCount: 0,
          deletedAny: false,
        });
      }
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

      if (wildcardVisitors.length) {
        var ctx = {
          key: frame.key,
          parent: frame.parent,
          path: frame.path,
          endpoint: endpoint,
          root: root,
          text: rawText,
        };
        if (invokeVisitorList(wildcardVisitors, node, ctx) === REMOVE_NODE) {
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
        // Handle in-place splice/replace/delete by wildcard visitor without skipping siblings
        if (
          frame.inArray &&
          frame.parentArrayFrame &&
          frame.parentArrayFrame.node[frame.parentArrayFrame.idx] !== node
        ) {
          stack.pop();
          leaveAncestor(node);
          continue;
        }
        if (
          frame.parentObjFrame &&
          (!Object.prototype.hasOwnProperty.call(frame.parentObjFrame.node, frame.key) ||
            frame.parentObjFrame.node[frame.key] !== node)
        ) {
          stack.pop();
          leaveAncestor(node);
          continue;
        }
      }

      frame.initialKeyCount = frame.inArray ? countOwnKeys(node) : 0;
      frame.keys = Object.keys(node);
      frame.kIdx = 0;
    }

    var pushedChild = false;
    while (frame.kIdx < frame.keys.length) {
      var prop = frame.keys[frame.kIdx++];
      if (!Object.prototype.hasOwnProperty.call(node, prop)) continue;
      var child = node[prop];
      if (!child || typeof child !== "object") continue;

      var childPath = frame.path ? frame.path + "." + prop : prop;

      if (!Array.isArray(child) && byType[prop]) {
        var childCtx = {
          key: prop,
          parent: node,
          path: childPath,
          endpoint: endpoint,
          root: root,
          text: rawText,
        };
        if (invokeVisitorList(byType[prop], child, childCtx) === REMOVE_NODE) {
          delete node[prop];
          frame.deletedAny = true;
          removedCount++;
          continue;
        }
        // Re-read property in case the visitor deleted or replaced node[prop] in place
        if (!Object.prototype.hasOwnProperty.call(node, prop)) {
          frame.deletedAny = true;
          continue;
        }
        child = node[prop];
        if (!child || typeof child !== "object") continue;
      }

      var childDepth = frame.depth + 1;
      if (childDepth > maxDepth || isAncestor(child)) {
        continue;
      }

      if (Array.isArray(child)) {
        enterAncestor(child);
        nodesVisited++;
        stack.push({
          kind: 1,
          node: child,
          idx: 0,
          path: childPath,
          depth: childDepth,
          parentArrayFrame: null,
        });
      } else {
        stack.push({
          kind: 0,
          node: child,
          key: prop,
          parent: node,
          parentArrayFrame: null,
          parentObjFrame: frame,
          inArray: false,
          path: childPath,
          depth: childDepth,
          entered: false,
          keys: null,
          kIdx: 0,
          initialKeyCount: 0,
          deletedAny: false,
        });
      }
      pushedChild = true;
      break;
    }

    if (pushedChild) continue;

    // Done with object frame
    stack.pop();
    leaveAncestor(node);
    if (frame.inArray && frame.parentArrayFrame) {
      // If this object was a single-key renderer wrapper inside an array (e.g. { tileRenderer: {...} })
      // and its renderer was pruned, prune the empty wrapper from its parent array too
      // (without double-counting removedCount).
      if (frame.parentArrayFrame.node[frame.parentArrayFrame.idx] === node) {
        if (frame.deletedAny && frame.initialKeyCount === 1 && !hasRemainingOwnKeys(node)) {
          frame.parentArrayFrame.node.splice(frame.parentArrayFrame.idx, 1);
        } else {
          frame.parentArrayFrame.idx++;
        }
      }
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
