// Draft mutations, reset actions, JSON backup/import, and setting rules (strict ES5).

function discardChanges() {
  if (!base || saving) return;
  if (!window.confirm("Discard your unsaved changes?")) return;
  draft = clone(base);
  conflicts = null;
  fieldErrors = {};
  flash("Changes discarded");
  refreshAll();
}

function resetSectionDefaults(sectionId) {
  if (!draft || !UI || !UI.settings || !sectionId) return 0;
  var resetCount = 0;
  var keys = Object.keys(UI.settings);
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    var s = UI.settings[key];
    if (!s || s.section !== sectionId) continue;
    if (!Object.prototype.hasOwnProperty.call(DEFAULTS, key)) continue;
    draft[key] = clone(DEFAULTS[key]);
    delete fieldErrors[key];
    resetCount++;
  }
  if (conflicts && conflicts.length) {
    conflicts = conflicts.filter(function (c) {
      var s = settingOf(c.key);
      return !(s && s.section === sectionId);
    });
    if (!conflicts.length) conflicts = null;
  }
  if (resetCount > 0) {
    var def = sectionDef(sectionId);
    var name = (def && def.label) || "Section";
    flash(name + " reset to defaults. Save to apply.");
    refreshAll();
  }
  return resetCount;
}

function restoreDefaults() {
  if (!window.confirm("Reset all settings to their defaults? This changes the form only. Save to apply it to the TV.")) return false;
  draft = clone(DEFAULTS);
  conflicts = null;
  fieldErrors = {};
  flash("All settings reset to defaults. Save to apply.");
  refreshAll();
  return true;
}

function undoSetting(key) {
  draft[key] = clone(base[key]);
  delete fieldErrors[key];
  refreshAll();
}

// ---- export / import JSON ------------------------------------------------

function validateImportedConfig(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "File must contain a JSON object" };
  }
  var src = (raw.config && typeof raw.config === "object" && !Array.isArray(raw.config))
    ? raw.config
    : raw;
  var keys = Object.keys(DEFAULTS);
  var matched = 0;
  var out = {};
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (!Object.prototype.hasOwnProperty.call(src, key)) continue;
    matched++;
    var val = src[key];
    var def = DEFAULTS[key];
    if (typeof def === "boolean") {
      if (typeof val !== "boolean") return { ok: false, error: key + " must be a boolean" };
    } else if (typeof def === "number") {
      if (typeof val !== "number" || !isFinite(val)) return { ok: false, error: key + " must be a number" };
      if (RANGES[key] && (val < RANGES[key][0] || val > RANGES[key][1])) {
        return { ok: false, error: key + " is out of range (" + RANGES[key][0] + " to " + RANGES[key][1] + ")" };
      }
    } else if (Array.isArray(def)) {
      if (!Array.isArray(val)) return { ok: false, error: key + " must be an array" };
      for (var j = 0; j < val.length; j++) {
        if (typeof val[j] !== "string") return { ok: false, error: key + " must contain only strings" };
      }
    } else if (ENUMS[key]) {
      if (ENUMS[key].indexOf(val) === -1) return { ok: false, error: key + " has invalid value: " + String(val) };
    } else if (def === null) {
      if (val !== null && typeof val !== "string") return { ok: false, error: key + " must be a string or null" };
    } else if (typeof def === "string") {
      if (typeof val !== "string") return { ok: false, error: key + " must be a string" };
      if (key === "routeColor" && !HEX.test(val)) return { ok: false, error: "routeColor must be a #rrggbb hex color" };
      if (key === "routeBackgroundUrl" && val && !isHttpUrl(val)) return { ok: false, error: "routeBackgroundUrl must start with http:// or https://" };
    }
    out[key] = clone(val);
  }
  if (!matched) {
    return { ok: false, error: "No recognized AxoTube settings found in JSON" };
  }
  return { ok: true, config: fullConfig(out), matched: matched };
}

function exportConfigJson() {
  var current = draft || base;
  if (!current) { flash("No settings loaded to export"); return; }
  var text = JSON.stringify(fullConfig(current), null, 2) + "\n";
  var blob = new Blob([text], { type: "application/json" });
  var url = URL.createObjectURL(blob);
  var a = document.createElement("a");
  a.href = url;
  a.download = "axotube-settings.json";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  flash("Exported axotube-settings.json");
}

function applyImportedJsonText(text) {
  var parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    flash("Import failed: invalid JSON");
    return;
  }
  var checked = validateImportedConfig(parsed);
  if (!checked.ok) {
    flash("Import failed: " + checked.error);
    return;
  }
  if (!base || saving) return;
  draft = checked.config;
  conflicts = null;
  fieldErrors = {};
  refreshAll();
  if (!dirtyKeys().length) {
    flash("Imported settings already match the TV");
    return;
  }
  save();
}

function triggerImportConfig() {
  var input = $("importConfigFile");
  if (!input) return;
  input.value = "";
  input.click();
}

// ---- settings: rules -----------------------------------------------------

// A dependency is either a key that must be on (a string), or an object that
// requires a key to be something other than a given value.
function disabledReason(s) {
  var deps = s.dependencies || s.dependsOn || [];
  for (var i = 0; i < deps.length; i++) {
    var dep = deps[i];
    if (typeof dep === "string") {
      if (!draft[dep]) return "Needs " + labelOf(dep) + " turned on";
    } else if (dep && dep.key) {
      if (dep.notValue !== undefined && draft[dep.key] === dep.notValue) {
        return "Needs " + labelOf(dep.key) + " turned on";
      }
      if (dep.value !== undefined && draft[dep.key] !== dep.value) {
        return "Needs " + labelOf(dep.key) + " set to " + optionLabel(dep.key, dep.value);
      }
    }
  }
  return "";
}

function segmentOf(key, type) {
  if (!draft[key]) return "off";
  var manual = draft.sponsorBlockManualSkips || [];
  return manual.indexOf(type) !== -1 ? "show" : "skip";
}

function applySegment(key, type, mode) {
  draft[key] = mode !== "off";
  var manual = (draft.sponsorBlockManualSkips || []).filter(function (t) { return t !== type; });
  if (mode === "show") manual.push(type);
  draft.sponsorBlockManualSkips = manual;
  afterChange();
}

function setValue(key, value) {
  draft[key] = value;
  afterChange();
}

function setError(key, message) {
  fieldErrors[key] = message;
  afterChange();
}

function clearError(key) {
  delete fieldErrors[key];
}

function formatValue(key, v) {
  var s = settingOf(key);
  if (s && s.control === "choice") return optionLabel(key, choiceOf(s, v));
  if (v === null || v === undefined || v === "") return "empty";
  if (typeof v === "boolean") return v ? "on" : "off";
  if (Array.isArray(v)) return v.length ? v.map(function (x) { return optionLabel(key, x); }).join(", ") : "none";
  if (typeof v === "number") return String(roundTo(v * scaleOf(s), 3)) + (s && s.unit ? s.unit : "");
  return optionLabel(key, v);
}

function optionLabel(key, v) {
  var s = settingOf(key);
  if (s && s.options && Object.prototype.hasOwnProperty.call(s.options, String(v))) return s.options[String(v)];
  return String(v);
}

function presetName(color) {
  var found = "";
  Object.keys(PRESETS).forEach(function (name) {
    if (String(PRESETS[name]).toLowerCase() === String(color || "").toLowerCase()) found = name;
  });
  return found;
}

// ---- SponsorBlock segment submission (companion) -------------------------

var SB_SUBMIT_CATEGORIES = [
  ["sponsor", "Sponsor"],
  ["intro", "Intro"],
  ["outro", "Outro"],
  ["selfpromo", "Self Promo"],
  ["interaction", "Interaction"],
  ["preview", "Preview / Recap"],
  ["filler", "Filler / Tangent"],
  ["music_offtopic", "Non-Music"]
];

function getWebSbUserId() {
  var key = "axotube:sb:uid";
  try {
    var existing = localStorage.getItem(key);
    if (typeof existing === "string" && /^[0-9a-f]{32}$/i.test(existing)) {
      return existing.toLowerCase();
    }
  } catch (e) {}
  var chars = "0123456789abcdef";
  var uid = "";
  for (var i = 0; i < 32; i++) {
    uid += chars.charAt(Math.floor(Math.random() * 16));
  }
  try { localStorage.setItem(key, uid); } catch (e) {}
  return uid;
}

function markSbTimestamp(which) {
  sbSubmit.error = "";
  sbSubmit.note = "Reading TV playback time...";
  if (typeof renderSbSubmitUi === "function") renderSbSubmitUi();
  loadNowPlaying(true).then(function (np) {
    if (!np || !np.videoId) {
      sbSubmit.note = "";
      sbSubmit.error = "No active video reported by the TV.";
      if (typeof renderSbSubmitUi === "function") renderSbSubmitUi();
      return;
    }
    var sec = typeof np.progress === "number" && isFinite(np.progress) ? Math.max(0, Math.floor(np.progress)) : 0;
    sbSubmit.videoId = String(np.videoId);
    if (which === "start") sbSubmit.startTime = String(sec);
    else sbSubmit.endTime = String(sec);
    sbSubmit.error = "";
    sbSubmit.note = (which === "start" ? "Marked Start at " : "Marked End at ") + sec + "s.";
    if (typeof renderSbSubmitUi === "function") renderSbSubmitUi();
  });
}

function submitWebSponsorSegment() {
  if (sbSubmit.busy) return;
  var vid = String(sbSubmit.videoId || "").trim();
  var start = Number(sbSubmit.startTime);
  var end = Number(sbSubmit.endTime);
  var cat = String(sbSubmit.category || "sponsor");
  if (!vid) {
    sbSubmit.error = "Enter a YouTube video ID or refresh Now Playing.";
    sbSubmit.note = "";
    if (typeof renderSbSubmitUi === "function") renderSbSubmitUi();
    return;
  }
  if (!isFinite(start) || !isFinite(end) || start < 0 || end <= start) {
    sbSubmit.error = "End time must be greater than Start time.";
    sbSubmit.note = "";
    if (typeof renderSbSubmitUi === "function") renderSbSubmitUi();
    return;
  }
  sbSubmit.busy = true;
  sbSubmit.error = "";
  sbSubmit.note = "Submitting to SponsorBlock...";
  if (typeof renderSbSubmitUi === "function") renderSbSubmitUi();

  var payload = {
    videoID: vid,
    userID: getWebSbUserId(),
    segments: [{ segment: [start, end], category: cat, actionType: "skip" }],
    service: "YouTube",
    userAgent: "AxoTube-WebConfig"
  };

  fetch("https://sponsor.ajay.app/api/skipSegments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  }).then(function (res) {
    if (res && res.ok) return true;
    return res.text().then(function (txt) {
      throw new Error(txt || ("HTTP " + (res ? res.status : 0)));
    });
  }).then(function () {
    sbSubmit.busy = false;
    sbSubmit.error = "";
    sbSubmit.note = "Submitted " + cat + " (" + start + "s to " + end + "s).";
    sbSubmit.startTime = "";
    sbSubmit.endTime = "";
    flash("SponsorBlock segment submitted");
    if (typeof renderSbSubmitUi === "function") renderSbSubmitUi();
  }).catch(function (err) {
    sbSubmit.busy = false;
    sbSubmit.note = "";
    sbSubmit.error = "Submit failed: " + ((err && err.message) || "unknown error");
    if (typeof renderSbSubmitUi === "function") renderSbSubmitUi();
  });
}
