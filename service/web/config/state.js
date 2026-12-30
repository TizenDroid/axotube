// State, DOM references, and pure helpers for axotube Web Config (strict ES5).

var BOOT = window.AXOTUBE_WEB || {};
var SCHEMA = BOOT.schema || {};
var DEFAULTS = SCHEMA.defaults || {};
var RANGES = SCHEMA.ranges || {};
var ENUMS = SCHEMA.enums || {};
var PRESETS = SCHEMA.themePresetColors || {};
var TOKEN_KEY = "axotube-pair-token";
var HEX = /^#[0-9a-fA-F]{6}$/;

var UI = null;          // config-ui.json: sections and per-setting metadata
var activePlatform = ""; // reported by /api/config or /api/platform (e.g. "webos", "tizen", "android")
var token = readToken();
var base = null;        // the configuration as last saved on the TV
var draft = null;       // what the form holds; saved only when the user saves
var revision = 0;
var lastSaved = null;
var saving = false;
var conflicts = null;   // [{key, mine, theirs, choice}] while a save conflict is open
var fieldErrors = {};   // key -> message; any entry blocks saving
var section = "overview";
var query = "";
var rows = [];          // rendered setting rows, updated in place on each change
var launch = { saved: null, draft: "auto", autoFallback: null, note: "", error: "" };
var devAccess = { state: "", remainingMs: 0, note: "", code: "" }; // state stays "" when the TV has no developer access
var devAccessTimer = null;
var diag = { summary: "", log: "" };
var nowPlayingState = null;
var tvChannels = null; // Promise for the subscribed channels, null until asked for
var sbSubmit = { videoId: "", startTime: "", endTime: "", category: "sponsor", note: "", error: "", busy: false };
var toastTimer = null;

var $ = function (id) { return document.getElementById(id); };
var nav = $("nav");
var main = $("main");
var app = $("app");
var search = $("search");
var conn = $("conn");
var modeToggle = $("modeToggle");
var modeSimpleBtn = $("modeSimpleBtn");
var modeAdvancedBtn = $("modeAdvancedBtn");
var pairing = $("pairing");
var pairCode = $("pairCode");
var saveBar = $("savebar");
var saveCount = $("saveCount");
var saveHint = $("saveHint");
var saveBtn = $("saveBtn");
var discardBtn = $("discardBtn");
var toast = $("toast");
var restartBar = $("restartBar");
var restartText = $("restartText");

// ---- small helpers -------------------------------------------------------

function readToken() {
  try { return localStorage.getItem(TOKEN_KEY) || ""; } catch (e) { return ""; }
}
function writeToken(value) {
  try {
    if (value) localStorage.setItem(TOKEN_KEY, value);
    else localStorage.removeItem(TOKEN_KEY);
  } catch (e) { /* storage can be blocked; pairing then lasts only this page */ }
}
function clone(value) { return JSON.parse(JSON.stringify(value)); }
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
function el(tag, cls, text) {
  var node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}
function button(text, cls, onClick) {
  var b = el("button", cls || "btn", text);
  b.type = "button";
  if (onClick) b.addEventListener("click", onClick);
  return b;
}
function setConn(kind, text) {
  conn.textContent = text;
  conn.className = "conn" + (kind ? " " + kind : "");
}
function flash(text) {
  toast.textContent = text;
  toast.className = "toast show";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { toast.className = "toast"; }, 2600);
}
function settingOf(key) { return (UI && UI.settings[key]) || null; }
function normalizePlatform(value) { return typeof value === "string" ? value.trim().toLowerCase() : ""; }
function supportsPlatform(s, plat) {
  var target = plat !== undefined ? normalizePlatform(plat) : activePlatform;
  if (!target || !s || !Array.isArray(s.platforms) || !s.platforms.length) return true;
  return s.platforms.indexOf(target) !== -1;
}
function filterSettingsForPlatform(uiObj, plat) {
  var target = normalizePlatform(plat);
  var out = {};
  var src = (uiObj && uiObj.settings) || {};
  Object.keys(src).forEach(function (key) {
    var s = src[key];
    if (s && s.control !== "hidden" && s.control !== "derived" && supportsPlatform(s, target)) out[key] = s;
  });
  return out;
}
function currentSettingsMode() {
  var mode = (draft && draft.settingsMode) || DEFAULTS.settingsMode || "advanced";
  return mode === "simple" ? "simple" : "advanced";
}
function matchesTier(s, mode) {
  if (!s) return false;
  var active = mode !== undefined ? mode : currentSettingsMode();
  if (active === "simple") return s.tier === "simple";
  return true;
}
function filterSettingsForMode(uiObj, mode, plat) {
  var active = mode === "simple" ? "simple" : "advanced";
  var target = plat !== undefined ? normalizePlatform(plat) : activePlatform;
  var out = {};
  var src = (uiObj && uiObj.settings) || {};
  Object.keys(src).forEach(function (key) {
    var s = src[key];
    if (s && s.control !== "hidden" && s.control !== "derived" && supportsPlatform(s, target) && matchesTier(s, active)) {
      out[key] = s;
    }
  });
  return out;
}
function syncModeToggle() {
  if (!modeToggle) return;
  var visible = !app.hidden && !!base && !!draft;
  modeToggle.hidden = !visible;
  if (!visible) return;
  var mode = currentSettingsMode();
  if (modeSimpleBtn) modeSimpleBtn.setAttribute("aria-pressed", String(mode === "simple"));
  if (modeAdvancedBtn) modeAdvancedBtn.setAttribute("aria-pressed", String(mode !== "simple"));
}
function setSettingsMode(mode) {
  if (!draft) return;
  var next = mode === "simple" ? "simple" : "advanced";
  if (draft.settingsMode === next) return;
  draft.settingsMode = next;
  refreshAll();
}
function labelOf(key) { var s = settingOf(key); return s ? s.label : key; }
function scaleOf(s) { return s && s.scale ? s.scale : 1; }
function decimalsOf(step) {
  var text = String(step || 1);
  var dot = text.indexOf(".");
  return dot === -1 ? 0 : text.length - dot - 1;
}
function roundTo(value, decimals) {
  var f = Math.pow(10, decimals);
  return Math.round(value * f) / f;
}
function validHex(value) {
  return HEX.test(value || "") ? value.toLowerCase() : DEFAULTS.routeColor;
}
function isHttpUrl(value) { return /^https?:\/\/\S+$/i.test(value); }

// Fills every schema key, so a config saved by an older service still loads.
function fullConfig(cfg) {
  var out = clone(DEFAULTS);
  if (cfg && typeof cfg === "object") {
    Object.keys(DEFAULTS).forEach(function (key) {
      if (Object.prototype.hasOwnProperty.call(cfg, key)) out[key] = clone(cfg[key]);
    });
  }
  return out;
}

function dirtyKeys() {
  if (!base || !draft) return [];
  return Object.keys(DEFAULTS).filter(function (key) { return !same(draft[key], base[key]); });
}
function dirtyIn(sectionId) {
  return dirtyKeys().filter(function (key) {
    var s = settingOf(key);
    return s && s.section === sectionId;
  }).length;
}

// Three-way merge used after a 409. For each key: a change on one side only is kept;
// the same change on both sides is no conflict; different changes on both sides are
// reported, and the local value is kept until the user picks one.
function mergeConfigs(baseCfg, local, remote) {
  var out = {};
  var conflictKeys = [];
  Object.keys(DEFAULTS).forEach(function (key) {
    var b = baseCfg[key];
    var l = local[key];
    var r = remote[key];
    if (same(l, b)) out[key] = clone(r);
    else if (same(r, b) || same(l, r)) out[key] = clone(l);
    else { out[key] = clone(l); conflictKeys.push(key); }
  });
  return { draft: out, conflicts: conflictKeys };
}
