"use strict";

// Shared command queue & now-playing state store for AxoTube services.
// Strictly ES5 / Node 4-8 compatible, zero external dependencies.

var DEFAULT_MAX_QUEUE = 50;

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

function createCommandStore(options) {
  var opts = options || {};
  var maxQueue = typeof opts.maxQueue === "number" && opts.maxQueue > 0 ? opts.maxQueue : DEFAULT_MAX_QUEUE;
  var queue = [];
  var nextId = 1;
  var nowPlaying = null;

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
    getQueue: getQueue,
  };
}

module.exports = {
  normalizeCommand: normalizeCommand,
  createCommandStore: createCommandStore,
};
