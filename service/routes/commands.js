"use strict";

// Shared command queue & now-playing state store for AxoTube services.
// Strictly ES5 / Node 4-8 compatible, zero external dependencies.

var DEFAULT_MAX_QUEUE = 50;
// How long the YouTube page is asked for a list after the phone page wanted it.
var LIST_WANTED_MS = 60000;
var MAX_LIST = 2000;
// The sidebar changes with the settings, so an older list is asked for again.
var SIDEBAR_FRESH_MS = 60000;

function normalizeCommand(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  var action = body.action;
  var videoId = body.videoId;
  var playlistId = body.playlistId;
  var query = body.query;
  var browseId = body.browseId;
  if (action === "play" && typeof videoId === "string" && videoId.trim()) {
    var cmd = { action: "play", videoId: videoId.trim() };
    if (typeof playlistId === "string" && playlistId.trim()) {
      cmd.playlistId = playlistId.trim();
    }
    return cmd;
  }
  if (action === "search" && typeof query === "string" && query.trim()) {
    return { action: "search", query: query.trim() };
  }
  if (action === "browse" && typeof browseId === "string" && browseId.trim()) {
    return { action: "browse", browseId: browseId.trim() };
  }
  if (action === "reload") {
    return { action: "reload" };
  }
  return null;
}

// A list of texts only the YouTube page knows. The phone page asks for it repeatedly until it is
// there; only the first question counts.
function createTvList(freshMs) {
  var items = null;
  var setAt = 0;
  var wantedAt = 0;
  function wanted() {
    return wantedAt > 0 && Date.now() - wantedAt < LIST_WANTED_MS;
  }
  return {
    wanted: wanted,
    request: function () {
      if (freshMs && Date.now() - setAt >= freshMs) items = null;
      // The channel list is renewed on every question, the sidebar only when it is gone.
      if (!wanted() && !(freshMs && items)) wantedAt = Date.now();
      return items;
    },
    set: function (list) {
      if (!Array.isArray(list)) return false;
      items = list.filter(function (text) {
        return typeof text === "string" && text.trim() && text.length <= 100;
      }).slice(0, MAX_LIST);
      setAt = Date.now();
      wantedAt = 0;
      return true;
    }
  };
}

function createCommandStore(options) {
  var opts = options || {};
  var maxQueue = typeof opts.maxQueue === "number" && opts.maxQueue > 0 ? opts.maxQueue : DEFAULT_MAX_QUEUE;
  var queue = [];
  var nextId = 1;
  var nowPlaying = null;
  var channels = createTvList();
  var sidebar = createTvList(SIDEBAR_FRESH_MS);

  function enqueue(command) {
    if (queue.length >= maxQueue) return null;
    var item = { id: nextId++, command: command };
    queue.push(item);
    return item;
  }

  function enqueueToast(text) {
    return enqueue({ action: "toast", text: String(text).slice(0, 200) });
  }

  function peek() {
    return queue[0] || null;
  }

  function ack(rawId) {
    var hasId = rawId !== null && rawId !== undefined && rawId !== "" && typeof rawId !== "boolean";
    var id = hasId ? Number(rawId) : NaN;
    if (typeof id !== "number" || !isFinite(id)) {
      return { ok: false, status: 400, error: "Invalid command id" };
    }
    if (queue.length && queue[0].id === id) {
      queue.shift();
      return { ok: true, status: 200 };
    }
    return { ok: false, status: 409, error: "Command is no longer pending" };
  }

  function setNowPlaying(body) {
    var hasFields =
      body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length > 0;
    nowPlaying = hasFields ? body : null;
    return nowPlaying;
  }

  function getNowPlaying() {
    return nowPlaying;
  }

  function getQueue() {
    return queue.slice();
  }

  return {
    enqueue: enqueue,
    enqueueToast: enqueueToast,
    peek: peek,
    ack: ack,
    setNowPlaying: setNowPlaying,
    getNowPlaying: getNowPlaying,
    channelsWanted: channels.wanted,
    requestChannels: function () { return { channels: channels.request() }; },
    setChannels: channels.set,
    sidebarWanted: sidebar.wanted,
    requestSidebar: function () { return { entries: sidebar.request() }; },
    setSidebar: sidebar.set,
    getQueue: getQueue,
  };
}

module.exports = {
  normalizeCommand: normalizeCommand,
  createCommandStore: createCommandStore,
};
