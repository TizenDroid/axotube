// Leaves the videos of chosen channels out of the Subscriptions page, and only there.
//
// A tile carries no channel id, so channels are matched by name. The name on the tile is not
// always the channel: music uploads show the artist, collaborations show "X and 2 more". So the
// uploader of a video whose tile does not match is looked up once through YouTube's oEmbed
// endpoint and kept. Such a video is hidden from the next load of the page on.
//
// While no channel is chosen nothing is walked, looked up or stored.
// Stays in the main bundle: a lazy chunk would miss the first response.
// Strictly ES5 / Chromium 47+ safe.
import { configRead, nativeJSONParse, nativeJSONStringify } from "../config.js";
import { debugLog } from "../shared/debugLog.js";
import { getJSON } from "../shared/getJSON.js";
import { getCardChannelName, getLockupVideoId, unwrapCard } from "../shared/lockupHelper.js";
import { registerNodeVisitor, REMOVE_NODE } from "../shared/responsePipeline.js";
import { scheduleTimeout } from "../shared/scheduler.js";

var CARD_KEYS = ["tileRenderer", "lockupViewModel"];
var SHELF_KEYS = ["shelfRenderer", "clusterShelfRenderer", "clusterShelfViewModel"];
var SUBSCRIPTIONS_ID = "FEsubscriptions";
var VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
var COLLAB_RE = /^(.+?)\s+(?:und|and)\s+\d+\s+(?:weitere|more)$/i;

var UPLOADERS_KEY = "axotube:video-uploaders:v1";
var MAX_UPLOADERS = 800;
var LOOKUPS_AT_ONCE = 3;
var LOOKUP_TIMEOUT_MS = 10000;
// Background lookups wait until the page is drawn, and a long feed asks for this many at most.
var BACKGROUND_DELAY_MS = 3000;
var BACKGROUND_LIMIT = 40;

var unregister = null;
// Lookup of the chosen names, rebuilt for each Subscriptions response.
var hiddenLookup = {};
var unknownIds = [];
var cancelBackground = null;
var lastBrowseId = "";
var sawSubPageOnHash = false;
var lastObservedHash = "";

var uploaders = null; // video id -> channel name, oldest first
var lookupQueue = [];
var activeLookups = 0;
var pendingLookups = {}; // video id -> promise
var failedLookups = {}; // video id -> true, for this session

// Spaces do not count: YouTube translates channel names, so the subscriptions tab can say
// "Cloud Kid" while the tiles and oEmbed keep the original "CloudKid".
// The prefix keeps a channel called "constructor" or "__proto__" a plain key.
export function nameKey(name) {
  var normalized = String(name || "").replace(/\s+/g, "").toLowerCase();
  return normalized ? "$" + normalized : "";
}

export function buildLookup(names) {
  var lookup = {};
  for (var i = 0; i < names.length; i++) {
    var key = nameKey(names[i]);
    if (key) lookup[key] = true;
  }
  return lookup;
}

function loadUploaders() {
  if (uploaders) return uploaders;
  uploaders = {};
  try {
    var stored = nativeJSONParse(localStorage.getItem(UPLOADERS_KEY) || "{}");
    if (stored && typeof stored === "object" && !Array.isArray(stored)) uploaders = stored;
  } catch (e) {
    // Unreadable: the names are looked up again.
  }
  return uploaders;
}

function saveUploaders() {
  var map = loadUploaders();
  var ids = Object.keys(map);
  for (var i = 0; i < ids.length - MAX_UPLOADERS; i++) delete map[ids[i]];
  try {
    localStorage.setItem(UPLOADERS_KEY, nativeJSONStringify(map));
  } catch (e) {
    // Storage full or blocked: the names last for this session.
  }
}

export function uploaderOf(videoId) {
  var name = VIDEO_ID_RE.test(videoId) ? loadUploaders()[videoId] : "";
  return typeof name === "string" ? name : "";
}

// The channel names of all videos looked up so far.
export function knownUploaders() {
  var map = loadUploaders();
  return Object.keys(map)
    .map(uploaderOf)
    .filter(function (name, i, all) {
      return !!name && all.indexOf(name) === i;
    });
}

function startLookups() {
  while (activeLookups < LOOKUPS_AT_ONCE && lookupQueue.length) runLookup(lookupQueue.shift());
}

function runLookup(job) {
  activeLookups++;
  var url =
    "https://www.youtube.com/oembed?format=json&url=" +
    encodeURIComponent("https://www.youtube.com/watch?v=" + job.id);
  function finish(name) {
    activeLookups--;
    delete pendingLookups[job.id];
    if (name) loadUploaders()[job.id] = name;
    if (!activeLookups && !lookupQueue.length) saveUploaders();
    job.done();
    startLookups();
  }
  getJSON(url, LOOKUP_TIMEOUT_MS).promise.then(
    function (data) {
      var name = String((data && data.author_name) || "").trim().slice(0, 100);
      if (!name) failedLookups[job.id] = true;
      finish(name);
    },
    function (err) {
      // Private videos answer with an error every time. A network error may be over next time.
      if (/^HTTP 4/.test(String(err && err.message))) failedLookups[job.id] = true;
      finish("");
    }
  );
}

function needsLookup(id) {
  return VIDEO_ID_RE.test(id) && !uploaderOf(id) && !failedLookups[id];
}

// Looks up the uploaders not known yet. Resolves when all have been answered; never rejects.
export function resolveUploaders(videoIds) {
  var waits = videoIds.filter(needsLookup).map(function (id) {
    if (!pendingLookups[id]) {
      pendingLookups[id] = new Promise(function (resolve) {
        lookupQueue.push({ id: id, done: resolve });
      });
    }
    return pendingLookups[id];
  });
  startLookups();
  return Promise.all(waits);
}

function lookUpLater(id) {
  if (!needsLookup(id) || pendingLookups[id]) return;
  if (unknownIds.length >= BACKGROUND_LIMIT || unknownIds.indexOf(id) !== -1) return;
  unknownIds.push(id);
  if (cancelBackground) return;
  cancelBackground = scheduleTimeout(function () {
    var ids = unknownIds;
    unknownIds = [];
    cancelBackground = null;
    resolveUploaders(ids).then(function () {
      debugLog("filters", "looked up the channels of", ids.length, "subscription videos,", ids.filter(uploaderOf).length, "found");
    });
  }, BACKGROUND_DELAY_MS);
}

export function cardVideoId(item) {
  var card = unwrapCard(item);
  if (!card) return "";
  var id = getLockupVideoId(card.node);
  if (!id) {
    var watch = card.node.onSelectCommand && card.node.onSelectCommand.watchEndpoint;
    id = (watch && watch.videoId) || "";
  }
  return VIDEO_ID_RE.test(id) ? id : "";
}

// "X and 2 more" is X.
export function firstChannelName(shown) {
  var collab = COLLAB_RE.exec(shown);
  return collab ? collab[1] : shown;
}

// By the shown name, the first name of a shared video, or an uploader looked up earlier.
export function isCardOfChannels(item, lookup) {
  if (!unwrapCard(item)) return false;
  var shown = getCardChannelName(item);
  if (lookup[nameKey(shown)] || lookup[nameKey(firstChannelName(shown))]) return true;
  return !!lookup[nameKey(uploaderOf(cardVideoId(item)))];
}

function isHiddenCard(item) {
  return isCardOfChannels(item, hiddenLookup);
}

function shelfItems(shelf) {
  var content = shelf.content;
  if (content && typeof content === "object") {
    var keys = Object.keys(content);
    for (var i = 0; i < keys.length; i++) {
      if (content[keys[i]] && Array.isArray(content[keys[i]].items)) return content[keys[i]].items;
    }
  }
  if (Array.isArray(shelf.items)) return shelf.items;
  return Array.isArray(shelf.contents) ? shelf.contents : [];
}

function subscriptionVisitor(node, ctx) {
  if (SHELF_KEYS.indexOf(ctx.key) !== -1) {
    // A row where every video goes would leave its title behind.
    var items = shelfItems(node);
    if (!items.length || !items.every(isHiddenCard)) return;
    debugLog("filters", "removed a subscriptions row with only left-out channels");
    return REMOVE_NODE;
  }
  var card = {};
  card[ctx.key] = node;
  if (isHiddenCard(card)) {
    debugLog("filters", "removed a subscriptions video of a left-out channel", cardVideoId(card));
    return REMOVE_NODE;
  }
  lookUpLater(cardVideoId(card));
}

function responseBrowseId(root) {
  var tracking = root && root.responseContext && root.responseContext.serviceTrackingParams;
  if (!Array.isArray(tracking)) return "";
  for (var i = 0; i < tracking.length; i++) {
    var params = tracking[i] && tracking[i].params;
    if (!Array.isArray(params)) continue;
    for (var j = 0; j < params.length; j++) {
      if (params[j] && params[j].key === "browse_id" && params[j].value) return String(params[j].value);
    }
  }
  return "";
}

function isSubHash(hash) {
  return /[?&]c=FEsubscriptions(?:&|$)/.test(hash);
}

// The page a response names counts. "Load more" responses may name none: then the open page does,
// guarded against a slow continuation left over from a prior non-Subscriptions page.
function isSubscriptionsResponse(root, endpoint) {
  if (endpoint === "player" || endpoint === "next" || endpoint === "guide") return false;
  var hash = typeof location !== "undefined" && location ? String(location.hash || "") : "";
  if (hash !== lastObservedHash) {
    lastObservedHash = hash;
    if (!isSubHash(hash)) sawSubPageOnHash = false;
  }
  var browseId = responseBrowseId(root);
  if (browseId) {
    lastBrowseId = browseId;
    if (browseId === SUBSCRIPTIONS_ID) {
      sawSubPageOnHash = true;
      return true;
    }
    sawSubPageOnHash = false;
    return false;
  }
  if (!isSubHash(hash)) return false;
  if (lastBrowseId && lastBrowseId !== SUBSCRIPTIONS_ID && !sawSubPageOnHash) return false;
  return true;
}

function shouldRun(root, meta) {
  var names = configRead("subscriptionHiddenChannels");
  if (!Array.isArray(names) || !names.length) return false;
  if (!isSubscriptionsResponse(root, meta && meta.endpoint)) return false;
  hiddenLookup = buildLookup(names);
  return true;
}

export function initSubscriptionFilter() {
  if (unregister) return;
  unregister = registerNodeVisitor(CARD_KEYS.concat(SHELF_KEYS), subscriptionVisitor, {
    name: "subscriptionFilter",
    priority: 14,
    shouldRun: shouldRun,
  });
}

export function destroySubscriptionFilter() {
  if (unregister) unregister();
  unregister = null;
  if (cancelBackground) cancelBackground();
  cancelBackground = null;
  unknownIds = [];
  lastBrowseId = "";
  sawSubPageOnHash = false;
  lastObservedHash = "";
}
