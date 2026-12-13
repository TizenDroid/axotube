// Fullscreen local/LAN media overlay for FCast v4 non-YouTube URLs.
// Strictly ES5 / Chromium 47+ safe; zero DOM and zero listeners until opened.

var OVERLAY_ID = "axo-local-media-overlay";
var HUD_HINT_TEXT = "OK: Play/Pause  Left/Right: Seek  Back: Exit";

var overlayEl = null;
var videoEl = null;
var hudStateEl = null;
var hudTimeEl = null;
var keydownTarget = null;
var keydownHandler = null;

function isValidHttpUrl(rawUrl) {
  if (typeof rawUrl !== "string") return false;
  var trimmed = rawUrl.trim();
  if (!trimmed) return false;
  return /^https?:\/\//i.test(trimmed);
}

function clampNumber(val, min, max, fallback) {
  var n = Number(val);
  if (!isFinite(n)) return fallback;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

function padTwo(n) {
  var v = Math.floor(n);
  return v < 10 ? "0" + v : String(v);
}

function formatClock(sec) {
  var total = typeof sec === "number" && isFinite(sec) && sec > 0 ? Math.floor(sec) : 0;
  var hrs = Math.floor(total / 3600);
  var mins = Math.floor((total % 3600) / 60);
  var secs = total % 60;
  if (hrs > 0) {
    return hrs + ":" + padTwo(mins) + ":" + padTwo(secs);
  }
  return padTwo(mins) + ":" + padTwo(secs);
}

function extractTitle(opts, urlStr) {
  if (opts && opts.metadata && typeof opts.metadata.title === "string" && opts.metadata.title.trim()) {
    return opts.metadata.title.trim();
  }
  var clean = String(urlStr || "").split("?")[0].split("#")[0];
  var parts = clean.split("/");
  for (var i = parts.length - 1; i >= 0; i--) {
    if (parts[i]) {
      try {
        return decodeURIComponent(parts[i]);
      } catch (e) {
        return parts[i];
      }
    }
  }
  return "Local Media";
}

function pauseUnderlyingVideos() {
  if (typeof document === "undefined" || !document || typeof document.querySelectorAll !== "function") return;
  try {
    var list = document.querySelectorAll("video");
    for (var i = 0; i < list.length; i++) {
      var v = list[i];
      if (v && v !== videoEl && typeof v.pause === "function") {
        try {
          v.pause();
        } catch (err) {}
      }
    }
  } catch (e) {}
}

function updateHud() {
  if (!videoEl) return;
  if (hudStateEl) {
    var stateText = "Playing";
    if (videoEl.ended) stateText = "Ended";
    else if (videoEl.paused) stateText = "Paused";
    hudStateEl.textContent = stateText;
  }
  if (hudTimeEl) {
    var cur = typeof videoEl.currentTime === "number" && isFinite(videoEl.currentTime) ? videoEl.currentTime : 0;
    var dur = typeof videoEl.duration === "number" && isFinite(videoEl.duration) && videoEl.duration > 0 ? videoEl.duration : 0;
    hudTimeEl.textContent = dur > 0 ? formatClock(cur) + " / " + formatClock(dur) : formatClock(cur);
  }
}

function safePlay(video) {
  if (!video || typeof video.play !== "function") return;
  try {
    var result = video.play();
    if (result && typeof result.catch === "function") {
      result.catch(function () {});
    }
  } catch (e) {}
}

function seekBy(delta) {
  if (!videoEl) return;
  var cur = typeof videoEl.currentTime === "number" && isFinite(videoEl.currentTime) ? videoEl.currentTime : 0;
  var next = cur + delta;
  if (next < 0) next = 0;
  if (typeof videoEl.duration === "number" && isFinite(videoEl.duration) && videoEl.duration > 0 && next > videoEl.duration) {
    next = videoEl.duration;
  }
  try {
    videoEl.currentTime = next;
  } catch (e) {}
  updateHud();
}

function onOverlayKeyDown(e) {
  if (!overlayEl || !videoEl) return;
  var code = e && typeof e.keyCode === "number" ? e.keyCode : e && typeof e.which === "number" ? e.which : 0;
  var handled = false;

  if (code === 13 || code === 32 || code === 179) {
    handled = true;
    if (videoEl.paused) {
      safePlay(videoEl);
    } else if (typeof videoEl.pause === "function") {
      try {
        videoEl.pause();
      } catch (err) {}
    }
    updateHud();
  } else if (code === 37 || code === 412) {
    handled = true;
    seekBy(-10);
  } else if (code === 39 || code === 417) {
    handled = true;
    seekBy(10);
  } else if (code === 27 || code === 8 || code === 10009 || code === 461 || code === 413) {
    handled = true;
    closeLocalMediaOverlay();
  }

  if (handled && e) {
    if (typeof e.preventDefault === "function") e.preventDefault();
    if (typeof e.stopPropagation === "function") e.stopPropagation();
    if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
  }
}

export function isLocalMediaOverlayActive() {
  return !!(overlayEl && videoEl);
}

export function closeLocalMediaOverlay() {
  if (keydownTarget && keydownHandler && typeof keydownTarget.removeEventListener === "function") {
    try {
      keydownTarget.removeEventListener("keydown", keydownHandler, true);
    } catch (e) {}
  }
  keydownTarget = null;
  keydownHandler = null;

  if (videoEl) {
    try {
      if (typeof videoEl.pause === "function") videoEl.pause();
    } catch (e) {}
    try {
      if (typeof videoEl.removeAttribute === "function") videoEl.removeAttribute("src");
      videoEl.src = "";
    } catch (e) {}
    try {
      if (typeof videoEl.load === "function") videoEl.load();
    } catch (e) {}
  }

  if (overlayEl && overlayEl.parentNode && typeof overlayEl.parentNode.removeChild === "function") {
    try {
      overlayEl.parentNode.removeChild(overlayEl);
    } catch (e) {}
  }

  overlayEl = null;
  videoEl = null;
  hudStateEl = null;
  hudTimeEl = null;
}

export function playLocalMediaOverlay(opts) {
  if (!opts || typeof opts !== "object") return false;
  if (!isValidHttpUrl(opts.url)) return false;
  if (typeof document === "undefined" || !document || typeof document.createElement !== "function") return false;

  var urlStr = opts.url.trim();
  var initialTime = clampNumber(opts.time, 0, 86400 * 7, 0);
  var initialSpeed = clampNumber(opts.speed, 0.25, 4.0, 1);

  if (overlayEl) {
    closeLocalMediaOverlay();
  }

  pauseUnderlyingVideos();

  var root = document.createElement("div");
  root.id = OVERLAY_ID;
  root.style.position = "fixed";
  root.style.top = "0";
  root.style.right = "0";
  root.style.bottom = "0";
  root.style.left = "0";
  root.style.zIndex = "2147483000";
  root.style.background = "#000";

  var video = document.createElement("video");
  video.style.width = "100%";
  video.style.height = "100%";
  video.style.objectFit = "contain";
  video.style.background = "#000";
  video.autoplay = true;
  video.controls = false;

  var hud = document.createElement("div");
  hud.style.position = "absolute";
  hud.style.left = "0";
  hud.style.right = "0";
  hud.style.bottom = "0";
  hud.style.padding = "16px 28px";
  hud.style.background = "rgba(0, 0, 0, 0.72)";
  hud.style.color = "#fff";
  hud.style.fontFamily = "sans-serif";
  hud.style.fontSize = "16px";
  hud.style.lineHeight = "1.4";

  var titleEl = document.createElement("div");
  titleEl.style.fontWeight = "bold";
  titleEl.style.fontSize = "20px";
  titleEl.style.marginBottom = "4px";
  titleEl.textContent = extractTitle(opts, urlStr);

  var metaRow = document.createElement("div");
  metaRow.style.marginBottom = "6px";

  var stateEl = document.createElement("span");
  stateEl.style.marginRight = "14px";
  stateEl.textContent = "Loading";

  var timeEl = document.createElement("span");
  timeEl.textContent = formatClock(initialTime);

  metaRow.appendChild(stateEl);
  metaRow.appendChild(timeEl);

  var hintEl = document.createElement("div");
  hintEl.style.fontSize = "14px";
  hintEl.style.opacity = "0.8";
  hintEl.textContent = HUD_HINT_TEXT;

  hud.appendChild(titleEl);
  hud.appendChild(metaRow);
  hud.appendChild(hintEl);

  root.appendChild(video);
  root.appendChild(hud);

  overlayEl = root;
  videoEl = video;
  hudStateEl = stateEl;
  hudTimeEl = timeEl;

  if (typeof video.addEventListener === "function") {
    video.addEventListener("loadedmetadata", function () {
      if (videoEl !== video) return;
      if (initialTime > 0) {
        try {
          video.currentTime = initialTime;
        } catch (e) {}
      }
      try {
        video.playbackRate = initialSpeed;
      } catch (e) {}
      updateHud();
    });
    video.addEventListener("play", updateHud);
    video.addEventListener("pause", updateHud);
    video.addEventListener("timeupdate", updateHud);
    video.addEventListener("ended", updateHud);
    video.addEventListener("error", function () {
      if (hudStateEl) hudStateEl.textContent = "Error";
    });
  }

  var host = document.body || document.documentElement;
  if (!host || typeof host.appendChild !== "function") {
    closeLocalMediaOverlay();
    return false;
  }
  host.appendChild(root);

  video.src = urlStr;
  try {
    video.playbackRate = initialSpeed;
  } catch (e) {}

  keydownTarget = typeof window !== "undefined" && window && typeof window.addEventListener === "function" ? window : document;
  keydownHandler = onOverlayKeyDown;
  if (keydownTarget && typeof keydownTarget.addEventListener === "function") {
    keydownTarget.addEventListener("keydown", keydownHandler, true);
  }

  safePlay(video);
  updateHud();
  return true;
}

export function controlLocalMediaOverlay(action, payload) {
  if (!isLocalMediaOverlayActive()) return false;
  var data = payload && typeof payload === "object" ? payload : {};

  if (action === "fcastPause") {
    if (typeof videoEl.pause === "function") {
      try {
        videoEl.pause();
      } catch (e) {}
    }
    updateHud();
    return true;
  }

  if (action === "fcastResume") {
    safePlay(videoEl);
    updateHud();
    return true;
  }

  if (action === "fcastStop") {
    closeLocalMediaOverlay();
    return true;
  }

  if (action === "fcastSeek") {
    var target = Number(data.time);
    if (!isFinite(target) || target < 0) return false;
    if (typeof videoEl.duration === "number" && isFinite(videoEl.duration) && videoEl.duration > 0 && target > videoEl.duration) {
      target = videoEl.duration;
    }
    try {
      videoEl.currentTime = target;
    } catch (e) {}
    updateHud();
    return true;
  }

  if (action === "fcastSetVolume") {
    var vol = clampNumber(data.volume, 0, 1, NaN);
    if (!isFinite(vol)) return false;
    try {
      videoEl.volume = vol;
    } catch (e) {}
    return true;
  }

  if (action === "fcastSetSpeed") {
    var speed = clampNumber(data.speed, 0.25, 4.0, NaN);
    if (!isFinite(speed)) return false;
    try {
      videoEl.playbackRate = speed;
    } catch (e) {}
    return true;
  }

  return false;
}
