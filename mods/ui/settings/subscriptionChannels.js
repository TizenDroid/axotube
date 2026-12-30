// The channel list behind "Subscription channels" in the TV settings.
//
// The Subscriptions page has a tab for every subscribed channel, read when the screen is opened.
// Without those tabs the list is put together from the uploaders of the newest videos (tiles can
// show an artist or "X and 2 more" instead) and channels seen earlier. Channels already left out
// are always listed.
// The filter itself is mods/features/subscriptionFilter.js.
// Strictly ES5 / Chromium 47+ safe.
import { configRead } from "../../config.js";
import { t } from "../../translations/t.js";
import { debugLog } from "../../shared/debugLog.js";
import { scheduleTimeout } from "../../shared/scheduler.js";
import { registerResponseHook, walkJsonTree } from "../../shared/responsePipeline.js";
import { cardVideoId, knownUploaders, resolveUploaders, uploaderOf } from "../../features/subscriptionFilter.js";

var SETTING = "subscriptionHiddenChannels";
var FEED_PAGES = 4;
var FEED_VIDEOS = 60;
var BROWSE_TIMEOUT_MS = 15000;
var RELOAD_AFTER_MS = 300000;
var CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{10,}$/;
var CHANNEL_ID_IN_PARAMS_RE = /UC[A-Za-z0-9_-]{22}/;

var channels = [];
// Shared with the settings tree and refilled in place, so an open panel sees new channels.
var rows = [];
var loading = null;
var loadedAt = 0;

function hiddenNames() {
  var stored = configRead(SETTING);
  return Array.isArray(stored) ? stored : [];
}

function addNames(list, names) {
  var seen = {};
  list.forEach(function (name) {
    seen["$" + name.toLowerCase()] = true;
  });
  names.forEach(function (raw) {
    var name = String(raw || "").trim();
    var key = "$" + name.toLowerCase();
    if (!name || seen[key]) return;
    seen[key] = true;
    list.push(name);
  });
}

function fillRows() {
  // Added at the end: rows must not move while the viewer checks them.
  addNames(channels, hiddenNames());
  rows.length = 0;
  channels.forEach(function (name) {
    rows.push({ name: name, icon: "ACCOUNT_CIRCLE", value: name });
  });
  if (!loadedAt) rows.push({ text: t("settings.browsing.subscriptionChannels.loading") });
  else if (!rows.length) rows.push({ text: t("settings.browsing.subscriptionChannels.empty") });
  return rows;
}

function browseClient() {
  try {
    var registry = window._yttv || {};
    var keys = Object.keys(registry);
    for (var i = 0; i < keys.length; i++) {
      var entry = registry[keys[i]];
      if (entry && entry.mappings && typeof entry.mappings.get === "function") {
        // Newer YouTube builds wrap the services: { type, value }.
        var service = entry.mappings.get("KabukiInnerTubeClient");
        if (service && !service.fetch && service.value) service = service.value;
        return service && typeof service.fetch === "function" ? service : null;
      }
    }
  } catch (e) {
    // Not ready, or renamed by YouTube.
  }
  return null;
}

function textOf(value) {
  if (typeof value === "string") return value;
  if (!value) return "";
  if (Array.isArray(value.runs)) {
    return value.runs.map(function (run) { return (run && run.text) || ""; }).join("");
  }
  return value.simpleText || value.content || "";
}

// The channel tabs open FEsubscriptions, with the channel id inside the base64 params.
function namesChannel(endpoint) {
  if (CHANNEL_ID_RE.test(String(endpoint.browseId))) return true;
  if (typeof endpoint.params !== "string") return false;
  try {
    var params = decodeURIComponent(endpoint.params).replace(/-/g, "+").replace(/_/g, "/");
    return CHANNEL_ID_IN_PARAMS_RE.test(atob(params));
  } catch (e) {
    return false; // Not base64.
  }
}

// The name of a tab that opens a channel, "" for the others.
function channelTabName(tab) {
  var opensChannel = false;
  Object.keys(tab).forEach(function (key) {
    if (key === "content" || !tab[key] || typeof tab[key] !== "object") return;
    var part = {};
    part[key] = tab[key];
    walkJsonTree(part, [{
      types: ["browseEndpoint"],
      fn: function (endpoint) {
        if (namesChannel(endpoint)) opensChannel = true;
      },
    }]);
  });
  return opensChannel ? textOf(tab.title) : "";
}

function readFeed(response) {
  var feed = { videoIds: [], tabs: [], tokens: [] };
  walkJsonTree(response, [{
    types: ["tileRenderer", "lockupViewModel", "tabRenderer", "nextContinuationData", "continuationItemRenderer"],
    fn: function (node, ctx) {
      if (ctx.key === "tabRenderer") {
        var name = channelTabName(node);
        if (name) feed.tabs.push(name);
      } else if (ctx.key === "nextContinuationData") {
        feed.tokens.push(node.continuation);
      } else if (ctx.key === "continuationItemRenderer") {
        var command = node.continuationEndpoint && node.continuationEndpoint.continuationCommand;
        if (command) feed.tokens.push(command.token);
      } else {
        var card = {};
        card[ctx.key] = node;
        var id = cardVideoId(card);
        if (id) feed.videoIds.push(id);
      }
    },
  }]);
  return feed;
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

// One page of the feed, or null. It is read before the filters run: with watched videos hidden,
// the finished response names almost no channels.
function fetchFeed(client, payload) {
  return new Promise(function (resolve) {
    var capturedByObj = typeof WeakMap === "function" ? new WeakMap() : null;
    var capturedFallback = [];
    var lastCandidate = null;
    function storeCandidate(response, feed) {
      lastCandidate = feed;
      if (!response || (typeof response !== "object" && typeof response !== "function")) return;
      if (capturedByObj) {
        capturedByObj.set(response, feed);
        return;
      }
      for (var i = 0; i < capturedFallback.length; i++) {
        if (capturedFallback[i].response === response) {
          capturedFallback[i].feed = feed;
          return;
        }
      }
      if (capturedFallback.length >= 8) capturedFallback.shift();
      capturedFallback.push({ response: response, feed: feed });
    }
    function lookupCandidate(response) {
      if (!response || (typeof response !== "object" && typeof response !== "function")) return null;
      if (capturedByObj) return capturedByObj.get(response) || null;
      for (var i = 0; i < capturedFallback.length; i++) {
        if (capturedFallback[i].response === response) return capturedFallback[i].feed;
      }
      return null;
    }
    var unhook = registerResponseHook(function (response) {
      if (!response || typeof response !== "object") return;
      // Watch/player/unrelated responses can load concurrently.
      if (
        (response.contents && response.contents.singleColumnWatchNextResults) ||
        response.streamingData ||
        response.playabilityStatus
      ) {
        return;
      }
      var browseId = responseBrowseId(response);
      if (payload && payload.browseId) {
        if (response.continuationContents && !response.contents) return;
        if (browseId && browseId !== payload.browseId) return;
      } else if (payload && payload.continuation) {
        if (response.contents && !response.continuationContents) return;
        if (browseId && browseId !== "FEsubscriptions") return;
      }
      if (response.contents || response.continuationContents || response.onResponseReceivedActions) {
        storeCandidate(response, readFeed(response));
      }
    }, { name: "subscriptionChannels" });
    var cancelTimeout = null;
    function finish(feed) {
      unhook();
      if (cancelTimeout) cancelTimeout();
      resolve(feed);
    }
    function fail(err) {
      debugLog("filters", "subscription channel list: the feed failed:", String((err && err.message) || err));
      finish(null);
    }
    cancelTimeout = scheduleTimeout(function () { finish(lastCandidate); }, BROWSE_TIMEOUT_MS);
    try {
      client.fetch({ path: "/youtubei/v1/browse", payload: payload }).subscribe(
        function (response) {
          var matched = lookupCandidate(response);
          finish(matched || lastCandidate || (response ? readFeed(response) : null));
        },
        fail
      );
    } catch (e) {
      fail(e);
    }
  });
}

function fetchFeedPages(client) {
  var all = { videoIds: [], tabs: [], pages: 0 };
  var usedTokens = {};
  function next(payload) {
    return fetchFeed(client, payload).then(function (feed) {
      if (!feed) return all;
      all.pages++;
      all.tabs = all.tabs.concat(feed.tabs);
      // The tabs name every channel, so the videos are not needed.
      if (all.tabs.length) return { videoIds: [], tabs: all.tabs, pages: all.pages };
      feed.videoIds.forEach(function (id) {
        if (all.videoIds.length < FEED_VIDEOS && all.videoIds.indexOf(id) === -1) all.videoIds.push(id);
      });
      var token = feed.tokens.filter(function (value) { return value && !usedTokens[value]; })[0];
      if (!token || all.pages >= FEED_PAGES || all.videoIds.length >= FEED_VIDEOS) return all;
      usedTokens[token] = true;
      return next({ continuation: token });
    });
  }
  return next({ browseId: "FEsubscriptions" });
}

function loadChannels() {
  var client = browseClient();
  if (!client) debugLog("filters", "subscription channel list: YouTube's request client was not found");
  var pages = client ? fetchFeedPages(client) : Promise.resolve({ videoIds: [], tabs: [], pages: 0 });
  return pages.then(function (feed) {
    return resolveUploaders(feed.videoIds).then(function () {
      var hidden = hiddenNames();
      var found = [];
      // The stored spelling first: the check mark compares it exactly.
      addNames(found, hidden);
      addNames(found, feed.tabs);
      addNames(found, feed.videoIds.map(uploaderOf));
      // Looked-up uploaders can be channels without a subscription, as in shared videos.
      if (!feed.tabs.length) addNames(found, knownUploaders());
      // Left-out channels first, so they are found without scrolling.
      channels = found.sort(function (a, b) {
        var byHidden = (hidden.indexOf(b) !== -1) - (hidden.indexOf(a) !== -1);
        return byHidden || a.toLowerCase().localeCompare(b.toLowerCase());
      });
      debugLog("filters", "subscription channel list:", channels.length, "channels from", feed.tabs.length, "tabs,", feed.pages, "pages and", feed.videoIds.length, "videos");
      // A list without the feed is shown, but fetched again the next time.
      loadedAt = feed.pages ? Date.now() : 1;
    });
  });
}

function isFresh() {
  return !!loadedAt && Date.now() - loadedAt < RELOAD_AFTER_MS;
}

function ensureLoaded() {
  if (isFresh()) return Promise.resolve();
  if (!loading) {
    loading = loadChannels().then(null, function (err) {
      loadedAt = 1;
      console.warn("[AxoTube] Subscription channel list failed:", err);
    }).then(function () {
      loading = null;
      fillRows();
    });
  }
  return loading;
}

function refresh(show) {
  if (!isFresh()) ensureLoaded().then(show);
}

// For the phone page. Resolves to null when there is nothing to send.
export function listSubscriptionChannels() {
  return ensureLoaded().then(function () {
    return isFresh() && channels.length ? channels.slice() : null;
  });
}

export function subscriptionChannelsNode() {
  var title = t("settings.browsing.subscriptionChannels.title");
  return {
    name: title,
    icon: "SUBSCRIPTIONS",
    value: null,
    arrayToEdit: SETTING,
    menuHeader: { title: title, subtitle: t("settings.browsing.subscriptionChannels.subtitle") },
    options: fillRows(),
    refresh: refresh,
  };
}
