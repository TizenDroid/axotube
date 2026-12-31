// Networking, pairing, saving, launch mode, and diagnostics API calls (strict ES5).

function request(url, method, body, useAuth) {
  var opts = { method: method || "GET", headers: {} };
  if (useAuth !== false && token) opts.headers.Authorization = "Bearer " + token;
  if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  return fetch(url, opts).then(function (res) {
    return res.text().then(function (text) {
      var data = {};
      try { data = text ? JSON.parse(text) : {}; } catch (e) { data = {}; }
      if (!res.ok) {
        var err = new Error(data.error || ("HTTP " + res.status));
        err.status = res.status;
        throw err;
      }
      return data;
    });
  });
}

function failure(err, prefix) {
  if (err && err.status === 401) {
    forgetToken();
    flash("Pairing expired. Enter the code from the TV again.");
    return;
  }
  flash(prefix + ": " + ((err && err.message) || "unknown error"));
}

// ---- pairing and loading -------------------------------------------------

function pairError(message) {
  var box = $("pairError");
  box.textContent = message || "";
  box.hidden = !message;
  pairCode.setAttribute("aria-invalid", message ? "true" : "false");
  pairCode.parentNode.className = "code-field" + (message ? " is-error" : "");
}

// The real input sits invisibly over six drawn cells. The cells show its digits.
function syncSlots() {
  var digits = pairCode.value.replace(/\D/g, "").slice(0, 6);
  var cells = pairCode.parentNode.querySelectorAll(".code-slots span");
  for (var i = 0; i < cells.length; i++) {
    cells[i].textContent = digits.charAt(i);
    cells[i].className = i === digits.length && digits.length < 6 ? "cur" : "";
  }
}

function pair() {
  var code = pairCode.value.trim();
  if (!/^\d{6}$/.test(code)) {
    pairError("That code has six digits. Check the code on your TV and try again.");
    pairCode.focus();
    return;
  }
  pairError("");
  request("/api/pair", "POST", { code: code }, false).then(function (data) {
    if (!data.token) throw new Error("No token returned");
    token = data.token;
    writeToken(token);
    pairCode.value = "";
    flash("Paired");
    load();
  }).catch(function (err) {
    pairError("That code did not match. Check the code on your TV and try again.");
    setConn("err", err.message || "Pairing failed");
  });
}

// A phone that scanned the TV's QR code arrives with ?code=123456. Pair with it
// directly, so nothing has to be typed, and take the code out of the address bar.
// This replaces the startup load() so a stale token cannot race the new pairing.
function autoPairFromLink() {
  var match = /[?&]code=(\d{6})(?:&|$)/.exec(location.search);
  if (!match) return false;
  if (window.history && history.replaceState) history.replaceState(null, "", location.pathname);
  pairCode.value = match[1];
  syncSlots();
  pair();
  return true;
}

function showPairing() {
  app.hidden = true;
  pairing.hidden = false;
  syncSlots();
  setConn("", "Pairing required");
  syncModeToggle();
  updateSaveBar();
}

function showApp() {
  pairing.hidden = true;
  app.hidden = false;
}

function forgetToken() {
  token = "";
  writeToken("");
  base = null;
  draft = null;
  conflicts = null;
  fieldErrors = {};
  launch = { saved: null, draft: false, note: "", error: "" };
  tvChannels = null;
  showDevAccess({ state: "" });
  main.textContent = "";
  showPairing();
}

function confirmForget() {
  var dialog = $("forgetDialog");
  if (dialog && dialog.open) dialog.close();
  forgetToken();
  flash("This browser has been forgotten");
}

function load() {
  if (!token) { showPairing(); return; }
  setConn("", "Loading...");
  request("/api/config").then(function (data) {
    activePlatform = normalizePlatform(data.platform);
    revision = data.revision || 0;
    base = fullConfig(data.config);
    draft = clone(base);
    conflicts = null;
    fieldErrors = {};
    showApp();
    setConn("ok", "Connected · revision " + revision);
    refreshAll();
    if (activePlatform !== "webos") loadLaunch();
    loadDevAccess();
    loadDiagnostics();
    loadNowPlaying();
  }).catch(function (err) { failure(err, "Could not load settings"); });
}

function reloadFromTv() {
  if (dirtyKeys().length && !window.confirm("Discard your unsaved changes and load the settings from the TV?")) return;
  load();
}

function loadUi() {
  var opts = { cache: "no-cache" };
  if (BOOT.uiIntegrity) opts.integrity = BOOT.uiIntegrity;
  return fetch(BOOT.uiUrl, opts).then(function (res) {
    if (!res.ok) throw new Error("HTTP " + res.status);
    return res.json();
  });
}

// ---- saving --------------------------------------------------------------

function hasOpenConflict() {
  return !!conflicts && conflicts.some(function (c) { return c.choice === null; });
}

function save() {
  if (saving || !base || !draft) return;
  if (hasOpenConflict()) { flash("Choose a value for each conflicting setting first"); return; }
  if (Object.keys(fieldErrors).length) { flash("Fix the highlighted settings first"); return; }
  if (!dirtyKeys().length) return;
  saving = true;
  updateSaveBar();
  request("/api/config", "POST", { revision: revision, config: draft }).then(function (data) {
    revision = data.revision;
    base = clone(draft);
    conflicts = null;
    lastSaved = new Date();
    setConn("ok", "Connected · revision " + revision);
    flash("Settings saved");
    restartText.textContent = "Settings saved. You can restart YouTube now.";
    restartBar.hidden = false;
    refreshAll();
  }).catch(function (err) {
    if (err && err.status === 409) return resolveConflict();
    failure(err, "Save failed");
  }).then(function () {
    saving = false;
    updateSaveBar();
  });
}

// The TV changed while this page had edits. Re-read it, merge, and ask the user to
// decide where the two sides disagree. Nothing is overwritten silently.
function resolveConflict() {
  return request("/api/config").then(function (latest) {
    var remote = fullConfig(latest.config);
    var merged = mergeConfigs(base, draft, remote);
    base = remote;
    revision = latest.revision || 0;
    draft = merged.draft;
    conflicts = merged.conflicts.map(function (key) {
      return { key: key, mine: clone(draft[key]), theirs: clone(remote[key]), choice: null };
    });
    if (!conflicts.length) {
      conflicts = null;
      flash("The TV changed. Your edits were kept. Save again to apply them.");
    } else {
      setConn("err", "Settings changed on the TV");
    }
    refreshAll();
  });
}

function chooseConflict(item, choice) {
  item.choice = choice;
  draft[item.key] = clone(choice === "mine" ? item.mine : item.theirs);
  if (!hasOpenConflict() && !dirtyKeys().length) {
    conflicts = null;
    flash("Now matches the TV");
  }
  refreshAll();
}

// ---- launch mode and diagnostics (their own endpoints and save state) -----

function normalizeLaunchMode(data) {
  if (data && (data.mode === "auto" || data.mode === "proxy" || data.mode === "debugger")) {
    return data.mode;
  }
  return data && data.debugger === true ? "debugger" : "proxy";
}

function loadLaunch() {
  request("/api/launch").then(function (data) {
    launch.saved = normalizeLaunchMode(data);
    launch.draft = launch.saved;
    launch.autoFallback = (data && data.autoFallback) || null;
    launch.note = "";
    launch.error = "";
    renderLaunchUi();
  }).catch(function (err) {
    if (err && err.status === 401) { failure(err, "Launch"); return; }
    launch.error = "Could not read the launch mode: " + ((err && err.message) || "error");
    renderLaunchUi();
  });
}

function saveLaunch() {
  var wanted = launch.draft;
  request("/api/launch", "POST", { mode: wanted, debugger: wanted === "debugger" }).then(function (data) {
    launch.saved = wanted;
    launch.autoFallback = (data && data.autoFallback) || null;
    launch.error = "";
    if (wanted === "auto") {
      launch.note = "Saved. Auto uses SDB/CDP when Developer Mode (127.0.0.1) is ready and falls back to Proxy otherwise.";
    } else if (wanted === "debugger") {
      launch.note = "Saved. The next time YouTube opens, the TV app restarts under the debugger.";
    } else {
      launch.note = "Saved. YouTube opens through the proxy, with no restart.";
    }
    flash("Launch mode saved");
    renderLaunchUi();
  }).catch(function (err) {
    launch.note = "";
    launch.error = "Not saved: " + ((err && err.message) || "error");
    renderLaunchUi();
  });
}

function renderLaunchUi() {
  var sel = $("launchMode");
  if (!sel) return;
  sel.value = launch.draft || "auto";
  var note = $("launchNote");
  if (launch.error) {
    note.textContent = launch.error;
  } else if (launch.note) {
    note.textContent = launch.note;
  } else if (launch.saved === "auto" && launch.autoFallback && launch.autoFallback.reason) {
    note.textContent = "Auto is currently using Proxy fallback (" + launch.autoFallback.reason + ").";
  } else {
    note.textContent = "";
  }
  $("launchSave").disabled = launch.saved === null || launch.draft === launch.saved;
}

// ---- developer access ----------------------------------------------------

// Draws the state and reads it again later: the TV can change it at any time.
function showDevAccess(data) {
  var before = devAccess.state;
  devAccess.state = data.state || "";
  devAccess.remainingMs = data.remainingMs || 0;
  if (data.pairingCode) devAccess.code = data.pairingCode;
  if (before !== devAccess.state) {
    devAccess.note = before === "pending" && devAccess.state === "off" ? "Not accepted on the TV." : "";
  }
  if (devAccessTimer) clearTimeout(devAccessTimer);
  devAccessTimer = null;
  if (devAccess.state) devAccessTimer = setTimeout(loadDevAccess, devAccess.state === "pending" ? 2000 : 30000);
  renderDevAccessUi();
}

function loadDevAccess() {
  if (!token) return;
  request("/api/dev-access").then(showDevAccess).catch(function (err) {
    if (err && err.status === 401) { failure(err, "Developer access"); return; }
    showDevAccess({ state: "" });
  });
}

function toggleDevAccess() {
  var action = devAccess.state === "off" ? "request" : "off";
  request("/api/dev-access", "POST", { action: action }).then(function (data) {
    showDevAccess(data);
    if (action === "off") { devAccess.note = ""; renderDevAccessUi(); }
  }).catch(function (err) { failure(err, "Developer access"); });
}

function renderDevAccessUi() {
  var card = $("devAccessCard");
  if (!card) return;
  card.hidden = !devAccess.state;
  var text = devAccess.note || "Off.";
  if (devAccess.state === "pending") text = "Waiting for the TV. Accept the question there; it can take up to 15 seconds to appear.";
  if (devAccess.state === "on") text = "On. " + Math.ceil(devAccess.remainingMs / 60000) + " minutes left.";
  $("devAccessNote").textContent = text;
  $("devAccessCode").textContent = devAccess.code || "-";
  $("devAccessBtn").textContent = devAccess.state === "pending" ? "Cancel" : (devAccess.state === "on" ? "Turn off" : "Turn on");
}

function loadDiagnostics() {
  diag = { summary: "Loading...", log: "" };
  renderDiagnosticsUi();
  request("/api/diagnostics").then(function (d) {
    var b = d.bundle || {};
    var l = d.launch || {};
    var s = d.service || {};
    var line = "Service " + (s.version || "?") + " · bundle " + (b.current || "?");
    if (b.available) line += " (update " + b.latest + " ready)";
    line += " · launch " + (l.debugger ? "debugger" : "proxy");
    if (l.reason) line += " · " + l.reason;
    var events = (d.events || []).slice().reverse();
    diag = {
      summary: line,
      log: events.length
        ? events.map(function (e) { return new Date(e.t).toLocaleTimeString() + "  " + e.level + "  " + e.message; }).join("\n")
        : "No events yet."
    };
    renderDiagnosticsUi();
  }).catch(function (err) {
    diag = { summary: "Could not load diagnostics: " + ((err && err.message) || "error"), log: "" };
    renderDiagnosticsUi();
  });
}

function renderDiagnosticsUi() {
  var summary = $("diagSummary");
  if (!summary) return;
  summary.textContent = diag.summary;
  $("diagLog").textContent = diag.log;
}

function copyDiagnostics() {
  // Never includes the pairing token: it only holds the summary and the event log.
  var area = el("textarea");
  area.value = diag.summary + "\n\n" + diag.log;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  var ok = false;
  try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
  document.body.removeChild(area);
  flash(ok ? "Diagnostics copied" : "Copy failed. Select the text and copy it instead.");
}

function restartYouTube() {
  if (!window.confirm("Restart YouTube now? Anything playing will stop.")) return;
  request("/api/command", "POST", { action: "reload" }).then(function () {
    restartBar.hidden = true;
    flash("Restart request sent to YouTube");
  }).catch(function (err) { failure(err, "Restart failed"); });
}

// An answer from the YouTube page, or null when the TV sends none. YouTube looks for the question
// every 5 to 15 seconds, so the answer is polled for a while.
var CHANNELS_POLL_MS = 1500;
var CHANNELS_WAIT_MS = 45000;

function askTv(path, field) {
  var started = Date.now();
  function ask() {
    return request(path).then(function (data) {
      if (data[field]) return data[field];
      if (Date.now() - started >= CHANNELS_WAIT_MS) return null;
      return new Promise(function (resolve) { setTimeout(resolve, CHANNELS_POLL_MS); }).then(ask);
    });
  }
  return ask().catch(function () { return null; });
}

function loadTvChannels() {
  if (tvChannels) return tvChannels;
  tvChannels = askTv("/api/subscription-channels", "channels").then(function (names) {
    // Asked again the next time the section is opened.
    if (!names) tvChannels = null;
    return names;
  });
  return tvChannels;
}

// The sidebar as [{ key, title }], in YouTube's own order. Not kept: it changes with the settings.
function loadTvSidebar() {
  return askTv("/api/sidebar-entries", "entries").then(function (entries) {
    return entries && entries.map(function (entry) {
      var cut = entry.indexOf("|");
      return { key: entry.slice(0, cut), title: entry.slice(cut + 1) };
    });
  });
}

// { mode, remainingMs } of the timer on the TV, or null without an answer.
function loadSleepTimer() {
  return askTv("/api/sleep-timer", "sleepTimer");
}

function loadNowPlaying(silent) {
  return request("/api/now-playing").catch(function () {
    return request("/api/nowplaying");
  }).then(function (data) {
    var np = data && data.nowPlaying ? data.nowPlaying : null;
    nowPlayingState = np;
    if (np && np.videoId) {
      sbSubmit.videoId = String(np.videoId);
      if (sbSubmit.startTime === "" && typeof np.progress === "number" && isFinite(np.progress)) {
        sbSubmit.startTime = String(Math.max(0, Math.floor(np.progress)));
      }
    }
    if (typeof renderSbSubmitUi === "function") renderSbSubmitUi();
    return np;
  }).catch(function () {
    if (!silent && typeof renderSbSubmitUi === "function") renderSbSubmitUi();
    return null;
  });
}
