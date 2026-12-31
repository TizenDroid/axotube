// Controls, views, navigation, save bar, event binding, and boot (strict ES5).

function buildSwitch(reg, ctrl) {
  var label = el("label", "switch");
  var input = el("input");
  input.type = "checkbox";
  input.setAttribute("role", "switch");
  input.setAttribute("aria-labelledby", "lbl-" + reg.key);
  input.checked = !!draft[reg.key];
  input.addEventListener("change", function () { setValue(reg.key, input.checked); });
  label.appendChild(input);
  ctrl.appendChild(label);
}

function buildSelect(reg, ctrl) {
  var select = el("select");
  select.setAttribute("aria-labelledby", "lbl-" + reg.key);
  var current = String(draft[reg.key]);
  var values = (ENUMS[reg.key] || []).slice();
  if (values.indexOf(current) === -1) values.unshift(current);
  values.forEach(function (value) {
    var label = values.indexOf(value) >= 0 && (ENUMS[reg.key] || []).indexOf(value) === -1
      ? value + " (not recognised)"
      : optionLabel(reg.key, value);
    var option = el("option", null, label);
    option.value = value;
    select.appendChild(option);
  });
  select.value = current;
  select.addEventListener("change", function () {
    var value = select.value;
    if (reg.key === "themePreset" && PRESETS[value]) {
      draft.routeColor = PRESETS[value];
    }
    if (reg.key === "settingsMode") {
      draft[reg.key] = value;
      refreshAll();
      return;
    }
    setValue(reg.key, value);
  });
  ctrl.appendChild(select);
}

function buildRange(reg, ctrl) {
  var key = reg.key;
  var s = reg.s;
  var bounds = RANGES[key] || [0, 100];
  var sc = scaleOf(s);
  var dec = decimalsOf(s.step);
  var lo = bounds[0] * sc;
  var hi = bounds[1] * sc;
  var wrap = el("div", "range-wrap");
  var range = el("input");
  range.type = "range";
  range.min = String(lo);
  range.max = String(hi);
  range.step = String(s.step || 1);
  range.setAttribute("aria-labelledby", "lbl-" + key);
  var num = el("input");
  num.type = "number";
  num.min = String(lo);
  num.max = String(hi);
  num.step = String(s.step || 1);
  num.setAttribute("aria-label", s.label + " value");
  var shown = roundTo(Number(draft[key]) * sc, dec);
  range.value = String(shown);
  num.value = String(shown);
  range.addEventListener("input", function () {
    num.value = range.value;
    commitNumber(reg, Number(range.value), false);
  });
  num.addEventListener("change", function () { commitNumber(reg, Number(num.value), true); });
  // A slider cannot hit one value out of 65535 (ports): type it instead.
  if (hi - lo <= 10000) wrap.appendChild(range);
  wrap.appendChild(num);
  wrap.appendChild(el("span", "unit", s.unit || ""));
  ctrl.appendChild(wrap);
}

function commitNumber(reg, display, typed) {
  var key = reg.key;
  var sc = scaleOf(reg.s);
  var bounds = RANGES[key] || [-Infinity, Infinity];
  var lo = bounds[0] * sc;
  var hi = bounds[1] * sc;
  var dec = decimalsOf(reg.s.step);
  if (!isFinite(display) || display < lo || display > hi) {
    if (typed) setError(key, "Enter a value from " + roundTo(lo, dec) + " to " + roundTo(hi, dec) + (reg.s.unit ? " " + reg.s.unit : ""));
    return;
  }
  clearError(key);
  setValue(key, roundTo(display / sc, 6));
}

function buildSegment(reg, ctrl) {
  var group = el("div", "segmented");
  group.setAttribute("role", "group");
  group.setAttribute("aria-labelledby", "lbl-" + reg.key);
  reg.modes = [];
  [["off", "Off"], ["skip", "Skip automatically"], ["show", "Show skip button"]].forEach(function (m) {
    var b = button(m[1], null, function () { applySegment(reg.key, reg.s.segmentType, m[0]); });
    b.setAttribute("data-mode", m[0]);
    group.appendChild(b);
    reg.modes.push(b);
  });
  ctrl.appendChild(group);
}

function buildThemeColor(reg, ctrl) {
  var wrap = el("div", "setting-control");
  wrap.style.justifyContent = "flex-end";
  var color = el("input");
  color.type = "color";
  color.setAttribute("aria-label", "Background colour");
  color.addEventListener("input", function () { draft.routeColor = color.value; afterChange(); });
  var swatches = el("div", "swatches");
  swatches.setAttribute("role", "group");
  swatches.setAttribute("aria-label", "Preset colours");
  reg.swatches = [];
  Object.keys(PRESETS).forEach(function (name) {
    var b = el("button", "swatch");
    b.type = "button";
    b.setAttribute("data-preset", name);
    b.setAttribute("aria-label", "Preset " + optionLabel("themePreset", name));
    b.title = optionLabel("themePreset", name);
    b.style.backgroundColor = PRESETS[name];
    b.addEventListener("click", function () {
      draft.routeColor = PRESETS[name];
      draft.themePreset = name;
      afterChange();
    });
    swatches.appendChild(b);
    reg.swatches.push(b);
  });
  reg.colorInput = color;
  reg.readout = el("span", "muted");
  swatches.appendChild(color);
  wrap.appendChild(swatches);
  wrap.appendChild(reg.readout);
  ctrl.appendChild(wrap);
}

function buildUrl(reg, ctrl) {
  var key = reg.key;
  var wrap = el("div", "url-wrap");
  var input = el("input");
  input.type = "url";
  input.placeholder = "https://";
  input.value = draft[key] || "";
  input.setAttribute("aria-labelledby", "lbl-" + key);
  var img = el("img", "preview");
  img.alt = "Background preview";
  img.hidden = true;
  img.addEventListener("error", function () {
    img.hidden = true;
    reg.extra = "The preview could not be loaded. Check the address.";
    syncRow(reg);
  });
  img.addEventListener("load", function () { reg.extra = ""; syncRow(reg); });
  function showPreview(value) {
    if (!value) { img.hidden = true; img.removeAttribute("src"); reg.extra = ""; return; }
    img.src = value;
    img.hidden = false;
  }
  input.addEventListener("change", function () {
    var value = input.value.trim();
    if (value && !isHttpUrl(value)) {
      setError(key, "Enter a web address starting with http:// or https://");
      return;
    }
    clearError(key);
    draft[key] = value;
    showPreview(value);
    afterChange();
  });
  wrap.appendChild(input);
  wrap.appendChild(img);
  ctrl.appendChild(wrap);
  showPreview(input.value.trim());
}

// A list picked from a fixed set: one button per value, pressed when it is in the list.
function buildTags(reg, ctrl) {
  var key = reg.key;
  var row = el("div", "suggest-row");
  row.setAttribute("role", "group");
  row.setAttribute("aria-labelledby", "lbl-" + key);
  // A saved value this page does not know still gets a button, so it can be removed.
  // A list without options (channel names) starts with such values.
  var values = Object.keys(reg.s.options || {});
  (draft[key] || []).forEach(function (value) {
    if (values.indexOf(value) === -1) values.push(value);
  });
  var buttons = [];
  function addButton(value) {
    var b = button("", "suggest", function () {
      var current = draft[key] || [];
      draft[key] = current.indexOf(value) === -1
        ? current.concat([value])
        : current.filter(function (x) { return x !== value; });
      render();
      afterChange();
    });
    row.insertBefore(b, row.querySelector(".tag-entry"));
    buttons.push({ value: value, btn: b });
  }
  values.forEach(addButton);
  function render() {
    var current = draft[key] || [];
    buttons.forEach(function (item) {
      var on = current.indexOf(item.value) !== -1;
      item.btn.setAttribute("aria-pressed", String(on));
      item.btn.textContent = (on ? "\u2713 " : "") + optionLabel(key, item.value);
    });
  }
  render();
  ctrl.appendChild(row);
  if (reg.s.options) return;
  var entry = el("div", "tag-entry");
  var input = el("input");
  input.type = "text";
  input.placeholder = reg.s.placeholder || "Add a value";
  input.setAttribute("aria-label", "Add to " + reg.s.label);
  input.maxLength = 60;
  function addValue() {
    var value = input.value.trim();
    input.value = "";
    if (!value) return;
    if (!buttons.some(function (item) { return item.value === value; })) addButton(value);
    var current = draft[key] || [];
    if (current.indexOf(value) === -1) draft[key] = current.concat([value]);
    render();
    afterChange();
  }
  input.addEventListener("keydown", function (e) {
    if (e.key === "Enter") { e.preventDefault(); addValue(); }
  });
  entry.appendChild(input);
  entry.appendChild(button("Add", "btn", addValue));
  row.appendChild(entry);
  if (!reg.s.optionsFromTv) return;
  var status = el("p", "setting-desc", "Getting your channels from the TV\u2026");
  status.setAttribute("role", "status");
  ctrl.appendChild(status);
  loadTvChannels().then(function (names) {
    status.hidden = !!names;
    status.textContent = names ? "" : "No channels received. Open YouTube on the TV and then this section again, or type a name.";
    // The filter ignores upper and lower case, so a typed name is not offered twice.
    var known = {};
    buttons.forEach(function (item) { known["$" + item.value.toLowerCase()] = true; });
    (names || []).forEach(function (name) {
      if (!known["$" + name.toLowerCase()]) addButton(name);
    });
    render();
  });
}

// The sidebar entries the TV shows, to be dragged into another order. The setting also keeps the
// places of entries that are hidden now, so they come back where they were.
function buildOrder(reg, ctrl) {
  var key = reg.key;
  var entries = [];
  var list = el("ol", "order-list");
  list.setAttribute("aria-labelledby", "lbl-" + key);
  var status = el("p", "setting-desc", "Getting the sidebar from the TV\u2026");
  status.setAttribute("role", "status");
  var reset = button("Default order", "btn", function () { store([]); });

  function saved() { return draft[key] || []; }
  function sorted() {
    var order = saved();
    return entries.map(function (entry, index) {
      var rank = order.indexOf(entry.key);
      return { entry: entry, index: index, rank: rank === -1 ? order.length : rank };
    }).sort(function (a, b) { return a.rank - b.rank || a.index - b.index; })
      .map(function (row) { return row.entry; });
  }
  function store(order) {
    draft[key] = order;
    render();
    afterChange();
  }
  // Puts the shown entries in the order of the rows; the places of the others stay.
  function storeRows() {
    var keys = [].map.call(list.children, function (row) { return row.getAttribute("data-entry"); });
    var before = sorted().map(function (entry) { return entry.key; });
    if (keys.join("|") === before.join("|")) return;
    var order = saved().concat(before.filter(function (k) { return saved().indexOf(k) === -1; }));
    var next = 0;
    store(order.map(function (k) { return keys.indexOf(k) === -1 ? k : keys[next++]; }));
  }
  function move(row, step) {
    var other = step < 0 ? row.previousElementSibling : row.nextElementSibling;
    if (!other) return;
    list.insertBefore(row, step < 0 ? other : other.nextElementSibling);
    var entryKey = row.getAttribute("data-entry");
    storeRows();
    [].forEach.call(list.children, function (r) {
      if (r.getAttribute("data-entry") === entryKey) r.querySelector("button").focus();
    });
  }
  function addRow(entry, index, all) {
    var row = el("li", "order-row");
    row.setAttribute("data-entry", entry.key);
    var handle = button("\u2261", "order-handle");
    handle.setAttribute("aria-label", "Move " + entry.title + ", place " + (index + 1) + " of " + all.length + ". Drag, or use the arrow keys");
    handle.addEventListener("keydown", function (e) {
      var step = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
      if (!step) return;
      e.preventDefault();
      move(row, step);
    });
    handle.addEventListener("pointerdown", function (e) {
      if (e.button) return;
      e.preventDefault();
      handle.focus();
      row.classList.add("dragging");
      function drag(ev) {
        var next = null;
        [].some.call(list.children, function (other) {
          if (other === row) return false;
          var box = other.getBoundingClientRect();
          if (ev.clientY >= box.top + box.height / 2) return false;
          next = other;
          return true;
        });
        if (row.nextElementSibling !== next) list.insertBefore(row, next);
      }
      function stop(ev) {
        document.removeEventListener("pointermove", drag);
        document.removeEventListener("pointerup", stop);
        document.removeEventListener("pointercancel", stop);
        row.classList.remove("dragging");
        if (ev.type === "pointerup") storeRows();
        else render();
      }
      document.addEventListener("pointermove", drag);
      document.addEventListener("pointerup", stop);
      document.addEventListener("pointercancel", stop);
    });
    row.appendChild(handle);
    row.appendChild(el("span", null, entry.title));
    list.appendChild(row);
  }
  function render() {
    list.textContent = "";
    sorted().forEach(addRow);
    reset.hidden = !saved().length;
  }
  render();
  var wrap = el("div", "order-wrap");
  [list, status, reset].forEach(function (node) { wrap.appendChild(node); });
  ctrl.appendChild(wrap);
  loadTvSidebar().then(function (loaded) {
    status.hidden = !!loaded;
    if (!loaded) status.textContent = "The TV did not send its sidebar. Open YouTube on the TV and then this section again.";
    entries = loaded || [];
    render();
  });
}

function durationText(minutes) {
  var hours = Math.floor(minutes / 60);
  var rest = minutes % 60;
  return (hours ? hours + " h" : "") + (hours && rest ? " " : "") + (rest || !hours ? rest + " min" : "");
}

function clockText(time) {
  return new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

// The TV's sleep timer picker. Its buttons act on the TV at once; nothing goes into the draft.
function buildSleepTimer(reg, ctrl) {
  var bounds = RANGES[reg.key];
  var step = reg.s.step;
  var minutes = draft[reg.key];
  var endsAt = null; // of the running timer, on this phone's clock
  var asked = 0;     // only the newest question may change the page

  var wrap = el("div", "sleep-timer");
  var status = el("p", "sleep-status");
  status.setAttribute("role", "status");
  var dial = el("div", "sleep-dial");
  var value = el("div", "sleep-value");
  var ends = el("div", "muted");
  var range = el("input");
  range.type = "range";
  range.min = String(bounds[0]);
  range.max = String(bounds[1]);
  range.step = String(step);
  range.setAttribute("aria-label", "Time until playback stops");
  range.addEventListener("input", function () { pick(Number(range.value)); });
  var less = button("\u2212", "btn", function () { pick(minutes - step); });
  less.setAttribute("aria-label", step + " minutes less");
  var more = button("+", "btn", function () { pick(minutes + step); });
  more.setAttribute("aria-label", step + " minutes more");
  var off = button("Turn off", "btn", function () { send("off"); });
  off.hidden = true;

  function pick(next) {
    minutes = Math.max(bounds[0], Math.min(bounds[1], next));
    range.value = String(minutes);
    range.setAttribute("aria-valuetext", durationText(minutes));
    paint();
  }
  function paint() {
    value.textContent = durationText(minutes);
    ends.textContent = "Ends at " + clockText(Date.now() + minutes * 60000);
    if (endsAt) {
      status.textContent = "On: " + durationText(Math.max(0, Math.ceil((endsAt - Date.now()) / 60000))) +
        " left, ends at " + clockText(endsAt);
    }
  }
  function show(timer) {
    endsAt = null;
    off.hidden = !timer || timer.mode === "off";
    if (!timer) status.textContent = "The TV did not answer. Open YouTube on the TV and try again.";
    else if (timer.mode === "off") status.textContent = "Off";
    else if (timer.mode === "endOfVideo") status.textContent = "On: stops at the end of the current video";
    else endsAt = Date.now() + timer.remainingMs;
    paint();
  }
  function ask() {
    var mine = ++asked;
    return loadSleepTimer().then(function (timer) { if (mine === asked) show(timer); });
  }
  function send(mode) {
    asked++;
    endsAt = null;
    status.textContent = "Sending to the TV\u2026 This can take up to 15 seconds.";
    request("/api/command", "POST", { action: "sleepTimer", mode: mode }).then(ask).catch(function (err) {
      status.textContent = "Not sent to the TV.";
      failure(err, "Sleep timer");
    });
  }
  // Keeps the clock times right while the row is on the page.
  function tick() {
    if (!document.body.contains(wrap)) return;
    if (endsAt && endsAt <= Date.now()) {
      endsAt = null;
      status.textContent = "The time is up.";
      off.hidden = true;
    }
    paint();
    setTimeout(tick, 10000);
  }

  dial.appendChild(less);
  var middle = el("div", "sleep-middle");
  middle.appendChild(value);
  middle.appendChild(ends);
  dial.appendChild(middle);
  dial.appendChild(more);
  var actions = el("div", "card-actions");
  actions.appendChild(button("Start", "btn primary", function () { send(minutes); }));
  actions.appendChild(button("End of current video", "btn", function () { send("endOfVideo"); }));
  actions.appendChild(off);
  [status, dial, range, actions].forEach(function (node) { wrap.appendChild(node); });
  ctrl.appendChild(wrap);
  pick(minutes);
  status.textContent = "Getting the timer from the TV\u2026";
  ask();
  setTimeout(tick, 10000);
}

// The option a saved command stands for: "" when nothing is saved, and the same
// command written with other spacing or as an older alias is still recognised.
function choiceOf(s, value) {
  if (value === null || value === undefined || value === "") return "";
  var text = String(value);
  try { text = JSON.stringify(JSON.parse(text)); } catch (e) {}
  var aliases = s.optionAliases || {};
  if (Object.prototype.hasOwnProperty.call(aliases, text)) return aliases[text];
  return Object.prototype.hasOwnProperty.call(s.options, text) ? text : String(value);
}

// A drop-down for a nullable text setting. Options another setting hides are left
// out, except the current one.
function buildChoice(reg, ctrl) {
  var key = reg.key;
  var s = reg.s;
  var select = el("select");
  select.setAttribute("aria-labelledby", "lbl-" + key);
  reg.syncChoice = function () {
    var current = choiceOf(s, draft[key]);
    var rule = s.optionsHiddenBy;
    var hidden = (rule && draft[rule.key]) || [];
    var values = Object.keys(s.options).filter(function (value) {
      return value === current || !rule || hidden.indexOf(rule.values[value]) === -1;
    });
    if (values.indexOf(current) === -1) values.push(current);
    select.textContent = "";
    values.forEach(function (value) {
      var known = Object.prototype.hasOwnProperty.call(s.options, value);
      var option = el("option", null, known ? s.options[value] : "Custom: " + value);
      option.value = value;
      select.appendChild(option);
    });
    select.value = current;
  };
  select.addEventListener("change", function () { setValue(key, select.value || null); });
  ctrl.appendChild(select);
}

function buildJson(reg, ctrl) {
  var key = reg.key;
  var wrap = el("div", "json-wrap");
  var area = el("textarea", "json");
  area.spellcheck = false;
  area.setAttribute("aria-label", reg.s.label);
  area.value = draft[key] || "";
  area.addEventListener("input", function () {
    var value = area.value.trim();
    if (!value) { clearError(key); setValue(key, null); return; }
    try {
      JSON.parse(value);
    } catch (e) {
      setError(key, "Not valid JSON: " + e.message);
      return;
    }
    clearError(key);
    setValue(key, value);
  });
  var actions = el("div", "json-actions");
  actions.appendChild(button("Format", "btn quiet", function () {
    try {
      area.value = JSON.stringify(JSON.parse(area.value), null, 2);
      clearError(key);
      setValue(key, area.value);
    } catch (e) {
      setError(key, "Not valid JSON: " + e.message);
    }
  }));
  actions.appendChild(button("Clear", "btn quiet", function () {
    area.value = "";
    clearError(key);
    setValue(key, null);
  }));
  wrap.appendChild(area);
  wrap.appendChild(actions);
  ctrl.appendChild(wrap);
}

// Digits and dots only must be a full IPv4 address; anything else a plain host name.
function isHost(value) {
  if (/^[0-9.]+$/.test(value)) {
    var parts = value.split(".");
    return parts.length === 4 && parts.every(function (p) { return /^\d{1,3}$/.test(p) && Number(p) <= 255; });
  }
  return /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(value);
}

function buildText(reg, ctrl) {
  var key = reg.key;
  var s = reg.s;
  var wrap = el("div", "url-control");
  var input = el("input");
  input.type = "text";
  input.placeholder = s.placeholder || "";
  input.setAttribute("aria-label", s.label);
  input.maxLength = 256;
  input.value = draft[key] || "";
  if (s.format === "host") {
    input.setAttribute("autocapitalize", "none");
    input.setAttribute("autocorrect", "off");
    input.spellcheck = false;
  }
  input.addEventListener("input", function () {
    var value = input.value.trim();
    if (s.format === "host" && value && !isHost(value)) {
      setError(key, "Enter only an IP address or host name, for example " + s.placeholder);
      return;
    }
    clearError(key);
    setValue(key, value);
  });
  reg.sync = function () {
    if (document.activeElement !== input) input.value = draft[key] || "";
  };
  wrap.appendChild(input);
  ctrl.appendChild(wrap);
}

function buildControl(reg, ctrl) {
  switch (reg.s.control) {
    case "switch": buildSwitch(reg, ctrl); break;
    case "select": buildSelect(reg, ctrl); break;
    case "range": buildRange(reg, ctrl); break;
    case "segmentMode": buildSegment(reg, ctrl); break;
    case "themeColor": buildThemeColor(reg, ctrl); break;
    case "url": buildUrl(reg, ctrl); break;
    case "text": buildText(reg, ctrl); break;
    case "tags": buildTags(reg, ctrl); break;
    case "order": buildOrder(reg, ctrl); break;
    case "sleepTimer": buildSleepTimer(reg, ctrl); break;
    case "choice": buildChoice(reg, ctrl); break;
    case "json": buildJson(reg, ctrl); break;
    default: ctrl.appendChild(el("span", "muted", "Edit this in the TV settings"));
  }
}

// ---- settings: rendering -------------------------------------------------

function renderable(s) { return s.control !== "hidden" && s.control !== "derived" && supportsPlatform(s) && matchesTier(s); }
function visibleSections() {
  if (!UI || !Array.isArray(UI.sections)) return [];
  return UI.sections.filter(function (sec) { return settingsIn(sec.id).length > 0; });
}

function settingsIn(sectionId) {
  var out = [];
  Object.keys(UI.settings).forEach(function (key) {
    var s = UI.settings[key];
    if (s.section === sectionId && renderable(s)) out.push({ key: key, s: s });
  });
  out.sort(function (a, b) { return a.s.order - b.s.order; });
  return out;
}

function groupItems(items) {
  var groups = [];
  var index = {};
  items.forEach(function (it) {
    var name = it.s.group || "General";
    if (!Object.prototype.hasOwnProperty.call(index, name)) {
      index[name] = groups.length;
      groups.push({ name: name, items: [] });
    }
    groups[index[name]].items.push(it);
  });
  return groups;
}

function appendGroups(parent, items) {
  groupItems(items).forEach(function (g) {
    var wrap = el("section", "group");
    wrap.appendChild(el("h2", "group-title", g.name));
    var body = el("div", "group-body");
    g.items.forEach(function (it) { body.appendChild(settingRow(it.key, it.s)); });
    wrap.appendChild(body);
    parent.appendChild(wrap);
  });
}

function settingRow(key, s) {
  var row = el("div", "setting");
  row.setAttribute("data-key", key);
  var info = el("div", "setting-info");
  var label = el("div", "setting-label", s.label);
  label.id = "lbl-" + key;
  info.appendChild(label);
  if (s.description) info.appendChild(el("p", "setting-desc", s.description));
  var undo = button("Undo change", "btn quiet", function () { undoSetting(key); });
  undo.style.marginTop = "6px";
  info.appendChild(undo);
  row.appendChild(info);
  var control = el("div", "setting-control");
  row.appendChild(control);
  var note = el("div", "setting-note");
  note.hidden = true;
  row.appendChild(note);
  var reg = { key: key, s: s, row: row, control: control, note: note, undo: undo, extra: "" };
  buildControl(reg, control);
  rows.push(reg);
  syncRow(reg);
  return row;
}

function syncRow(reg) {
  var key = reg.key;
  var s = reg.s;
  var dirty = !!(base && draft && !same(draft[key], base[key]));
  var reason = disabledReason(s);
  reg.row.className = "setting" + (dirty ? " is-dirty" : "") + (reason ? " is-disabled" : "");
  var ctrls = reg.control.querySelectorAll("input, select, textarea, button");
  for (var i = 0; i < ctrls.length; i++) ctrls[i].disabled = !!reason;
  reg.undo.hidden = !dirty;
  if (reg.colorInput) {
    reg.colorInput.value = validHex(draft.routeColor);
    var matched = presetName(draft.routeColor);
    reg.readout.textContent = matched ? "Preset: " + optionLabel("themePreset", matched) : "Custom colour";
    reg.swatches.forEach(function (b) {
      b.setAttribute("aria-pressed", String(b.getAttribute("data-preset") === matched));
    });
  }
  if (reg.syncChoice) reg.syncChoice();
  if (reg.modes) {
    reg.modes.forEach(function (b) {
      b.setAttribute("aria-pressed", String(segmentOf(key, s.segmentType) === b.getAttribute("data-mode")));
    });
  }
  var error = fieldErrors[key] || "";
  var msg = error || reg.extra || reason;
  reg.note.textContent = msg;
  reg.note.hidden = !msg;
  reg.note.className = "setting-note" + (error ? " err" : "");
}

function syncRows() { rows.forEach(syncRow); }

function matchesQuery(key, s, q) {
  var hay = [key, s.label, s.description || "", s.group || ""].concat(s.searchAliases || []).join(" ").toLowerCase();
  return hay.indexOf(q) !== -1;
}

// ---- views ---------------------------------------------------------------

function sectionDef(id) {
  for (var i = 0; i < UI.sections.length; i++) {
    if (UI.sections[i].id === id) return UI.sections[i];
  }
  return null;
}

function conflictsPanel() {
  var box = el("section", "conflicts");
  var total = conflicts.length;
  var resolved = conflicts.filter(function (c) { return c.choice !== null; }).length;
  box.appendChild(el("h2", null, "Settings changed on your TV"));
  box.appendChild(el("p", "conflict-summary", total + (total === 1 ? " setting needs" : " settings need") +
    " your attention · " + resolved + " of " + total + " resolved"));
  conflicts.forEach(function (item) {
    var row = el("div", "conflict-row");
    var info = el("div");
    info.appendChild(el("div", "setting-label", labelOf(item.key)));
    var values = el("div", "values");
    var mine = el("div");
    mine.appendChild(el("span", null, "Your change"));
    mine.appendChild(el("strong", null, formatValue(item.key, item.mine)));
    var theirs = el("div");
    theirs.appendChild(el("span", null, "On the TV"));
    theirs.appendChild(el("strong", null, formatValue(item.key, item.theirs)));
    values.appendChild(mine);
    values.appendChild(theirs);
    info.appendChild(values);
    var choices = el("div", "choices");
    [["mine", "Keep mine"], ["theirs", "Use the TV's"]].forEach(function (pair) {
      var b = button(pair[1], "btn", function () { chooseConflict(item, pair[0]); });
      b.setAttribute("aria-pressed", String(item.choice === pair[0]));
      choices.appendChild(b);
    });
    row.appendChild(info);
    row.appendChild(choices);
    if (item.choice === null) row.appendChild(el("p", "hint", "Choose one to continue"));
    box.appendChild(row);
  });
  return box;
}

function renderSection(id) {
  var def = sectionDef(id) || { label: "Settings", description: "" };
  var head = el("div", "section-head");
  head.appendChild(el("h1", null, def.label));
  if (def.description) head.appendChild(el("p", null, def.description));
  var items = settingsIn(id);
  if (items.length) {
    var headActions = el("div", "card-actions");
    headActions.style.marginTop = "10px";
    var resetSecBtn = button("Reset section", "btn quiet", function () { resetSectionDefaults(id); });
    resetSecBtn.id = "resetSectionBtn";
    resetSecBtn.setAttribute("data-reset-section", id);
    headActions.appendChild(resetSecBtn);
    head.appendChild(headActions);
  }
  main.appendChild(head);
  appendGroups(main, items.filter(function (it) { return !it.s.advanced; }));
  var advanced = items.filter(function (it) { return it.s.advanced; });
  if (advanced.length) {
    var details = el("details", "advanced");
    details.appendChild(el("summary", null, "Advanced"));
    appendGroups(details, advanced);
    // Open when an advanced setting holds an unsaved change, so it is never hidden.
    details.open = advanced.some(function (it) { return !same(draft[it.key], base[it.key]); });
    main.appendChild(details);
  }
  if (!items.length) main.appendChild(el("div", "empty", "Nothing to set here yet."));
}

function renderSearch() {
  var head = el("div", "section-head");
  head.appendChild(el("h1", null, "Results for \"" + search.value.trim() + "\""));
  main.appendChild(head);
  var found = 0;
  visibleSections().forEach(function (sec) {
    var hits = settingsIn(sec.id).filter(function (it) { return matchesQuery(it.key, it.s, query); });
    if (!hits.length) return;
    found += hits.length;
    var wrap = el("section", "group");
    wrap.appendChild(el("h2", "group-title", sec.label));
    var body = el("div", "group-body");
    hits.forEach(function (it) { body.appendChild(settingRow(it.key, it.s)); });
    wrap.appendChild(body);
    main.appendChild(wrap);
  });
  if (renderToolHits()) found += 1;
  if (!found) main.appendChild(el("div", "empty", "No settings match \"" + search.value.trim() + "\". Try another word."));
}

// The cards under Tools are not settings, so the search looks at their title and text.
function renderToolHits() {
  var tools = toolsSection();
  var cards = tools.querySelectorAll(".card");
  var hits = 0;
  for (var i = 0; i < cards.length; i++) {
    var text = "";
    var parts = cards[i].querySelectorAll("h2, p");
    for (var j = 0; j < parts.length; j++) text += parts[j].textContent + " ";
    var available = cards[i].id !== "devAccessCard" || devAccess.state;
    if (available && text.toLowerCase().indexOf(query) !== -1) hits += 1;
    else cards[i].parentNode.removeChild(cards[i]);
  }
  if (hits) main.appendChild(tools);
  return hits > 0;
}

function renderOverview() {
  var head = el("div", "section-head");
  head.appendChild(el("h1", null, "Overview"));
  head.appendChild(el("p", null, "Connection, unsaved changes and quick access."));
  main.appendChild(head);
  var grid = el("div", "cards overview-cards");

  var connCard = el("section", "card");
  connCard.appendChild(el("h2", null, "TV connection"));
  connCard.appendChild(el("div", "big", base ? "Connected" : "Not connected"));
  connCard.appendChild(el("p", null, base
    ? "Revision " + revision + (lastSaved ? " · last saved " + lastSaved.toLocaleTimeString() : "")
    : "Pair this browser to read and change settings."));
  if (base) {
    var reload = button("Reload from TV", "btn", reloadFromTv);
    reload.id = "reloadBtn";
    var actions = el("div", "card-actions");
    actions.appendChild(reload);
    connCard.appendChild(actions);
  }
  grid.appendChild(connCard);

  var changed = dirtyKeys();
  var changesCard = el("section", "card");
  changesCard.appendChild(el("h2", null, "Unsaved changes"));
  changesCard.appendChild(el("div", "big", String(changed.length)));
  if (changed.length) {
    var list = el("ul", "change-list");
    changed.forEach(function (key) {
      var li = el("li");
      li.appendChild(el("span", null, labelOf(key)));
      li.appendChild(el("span", "change-values", formatValue(key, base[key]) + " -> " + formatValue(key, draft[key])));
      list.appendChild(li);
    });
    changesCard.appendChild(list);
  } else {
    changesCard.appendChild(el("p", null, "Everything matches the TV."));
  }
  grid.appendChild(changesCard);

  var jump = el("section", "card");
  jump.appendChild(el("h2", null, "Jump to"));
  var jumpWrap = el("div", "jump");
  visibleSections().forEach(function (sec) {
    jumpWrap.appendChild(button(sec.label, "btn", function () { selectSection(sec.id); }));
  });
  jump.appendChild(jumpWrap);
  grid.appendChild(jump);

  var browser = el("section", "card");
  browser.appendChild(el("h2", null, "This browser"));
  browser.appendChild(el("p", null, "Forgetting removes the pairing from this browser only. Other browsers stay paired, and this one will need the TV code again."));
  var forget = button("Forget this browser", "btn danger", function () {
    var dialog = $("forgetDialog");
    if (dialog && dialog.showModal) dialog.showModal();
    else if (window.confirm("Forget this browser? You will need the code from the TV to pair again.")) confirmForget();
  });
  forget.id = "forgetBtn";
  var fa = el("div", "card-actions");
  fa.appendChild(forget);
  browser.appendChild(fa);
  grid.appendChild(browser);

  main.appendChild(grid);
  main.appendChild(toolsSection());
}

function toolsSection() {
  var wrap = el("section", "group");
  wrap.appendChild(el("h2", "group-title", "Tools"));
  var cards = el("div", "cards");

  if (activePlatform !== "webos") {
    var launchCard = el("section", "card");
    launchCard.appendChild(el("h2", null, "Launch mode"));
    launchCard.appendChild(el("p", null, "Choose how YouTube starts. Auto (Recommended) tries SDB/CDP when Developer Mode with IP 127.0.0.1 is available and falls back instantly to Proxy otherwise."));
    var sel = el("select");
    sel.id = "launchMode";
    sel.setAttribute("aria-label", "Launch mode");
    var opts = [
      { value: "auto", label: "Auto (Recommended)" },
      { value: "proxy", label: "Proxy" },
      { value: "debugger", label: "Debugger (SDB / CDP)" }
    ];
    for (var li = 0; li < opts.length; li++) {
      var opt = el("option", null, opts[li].label);
      opt.value = opts[li].value;
      sel.appendChild(opt);
    }
    sel.addEventListener("change", function () { launch.draft = sel.value; renderLaunchUi(); });
    launchCard.appendChild(sel);
    var launchNote = el("p", "muted");
    launchNote.id = "launchNote";
    launchCard.appendChild(launchNote);
    var launchSave = button("Save launch mode", "btn primary", saveLaunch);
    launchSave.id = "launchSave";
    launchSave.disabled = true;
    var la = el("div", "card-actions");
    la.appendChild(launchSave);
    launchCard.appendChild(la);
    cards.appendChild(launchCard);
  }

  var devCard = el("section", "card");
  devCard.id = "devAccessCard";
  devCard.hidden = true;
  devCard.appendChild(el("h2", null, "Developer access"));
  devCard.appendChild(el("p", null, "Lets a paired computer run code in YouTube on the TV, with your signed-in account. You have to accept it on the TV; the question can take up to 15 seconds to appear there. Turns off after 2 hours or when AxoTube restarts."));
  var devCode = el("p", null, "Pairing code for the computer: ");
  var devCodeValue = el("strong", null, "-");
  devCodeValue.id = "devAccessCode";
  devCode.appendChild(devCodeValue);
  devCard.appendChild(devCode);
  var devNote = el("p", "muted");
  devNote.id = "devAccessNote";
  devCard.appendChild(devNote);
  var devActions = el("div", "card-actions");
  var devBtn = button("Turn on", "btn", toggleDevAccess);
  devBtn.id = "devAccessBtn";
  devActions.appendChild(devBtn);
  devCard.appendChild(devActions);
  cards.appendChild(devCard);

  var diagCard = el("section", "card");
  diagCard.appendChild(el("h2", null, "Diagnostics"));
  var summary = el("p", null, "Loading...");
  summary.id = "diagSummary";
  diagCard.appendChild(summary);
  var logBox = el("pre", "log");
  logBox.id = "diagLog";
  diagCard.appendChild(logBox);
  var da = el("div", "card-actions");
  var refresh = button("Refresh", "btn", loadDiagnostics);
  refresh.id = "diagRefresh";
  var copy = button("Copy", "btn", copyDiagnostics);
  copy.id = "diagCopy";
  da.appendChild(refresh);
  da.appendChild(copy);
  diagCard.appendChild(da);
  cards.appendChild(diagCard);

  var defCard = el("section", "card");
  defCard.appendChild(el("h2", null, "Defaults"));
  defCard.appendChild(el("p", null, "Reset every setting to its default. This changes the form only. Save to apply it."));
  var defActions = el("div", "card-actions");
  var defBtn = button("Reset all to defaults", "btn danger", restoreDefaults);
  defBtn.id = "defaultsBtn";
  defBtn.setAttribute("data-action", "reset-all");
  defActions.appendChild(defBtn);
  defCard.appendChild(defActions);
  cards.appendChild(defCard);

  var backupCard = el("section", "card");
  backupCard.appendChild(el("h2", null, "Backup & restore"));
  backupCard.appendChild(el("p", null, "Download your current settings as axotube-settings.json, or import a saved JSON file to apply it to the TV."));
  var backupActions = el("div", "card-actions");
  var exportBtn = button("Export JSON", "btn", exportConfigJson);
  exportBtn.id = "exportConfigBtn";
  var importBtn = button("Import JSON", "btn", triggerImportConfig);
  importBtn.id = "importConfigBtn";
  backupActions.appendChild(exportBtn);
  backupActions.appendChild(importBtn);
  backupCard.appendChild(backupActions);
  cards.appendChild(backupCard);

  var sbCard = el("section", "card");
  sbCard.id = "sbSubmitCard";
  sbCard.appendChild(el("h2", null, "Submit SponsorBlock Segment"));
  sbCard.appendChild(el("p", null, "Pre-fills the current video from TV Now Playing. Mark Start and End, pick a category, and submit to SponsorBlock."));

  var sbVidRow = el("div", "setting-control");
  sbVidRow.style.marginBottom = "8px";
  var sbVidInput = el("input");
  sbVidInput.type = "text";
  sbVidInput.id = "sbSubmitVideoId";
  sbVidInput.placeholder = "Video ID (e.g. dQw4w9WgXcQ)";
  sbVidInput.setAttribute("aria-label", "YouTube video ID");
  sbVidInput.addEventListener("input", function () { sbSubmit.videoId = sbVidInput.value; });
  sbVidRow.appendChild(sbVidInput);
  sbCard.appendChild(sbVidRow);

  var sbTimeRow = el("div", "card-actions");
  sbTimeRow.style.marginBottom = "8px";
  var sbStartInput = el("input");
  sbStartInput.type = "number";
  sbStartInput.min = "0";
  sbStartInput.step = "0.1";
  sbStartInput.id = "sbSubmitStart";
  sbStartInput.placeholder = "Start (s)";
  sbStartInput.setAttribute("aria-label", "Segment start seconds");
  sbStartInput.addEventListener("input", function () { sbSubmit.startTime = sbStartInput.value; });
  var sbEndInput = el("input");
  sbEndInput.type = "number";
  sbEndInput.min = "0";
  sbEndInput.step = "0.1";
  sbEndInput.id = "sbSubmitEnd";
  sbEndInput.placeholder = "End (s)";
  sbEndInput.setAttribute("aria-label", "Segment end seconds");
  sbEndInput.addEventListener("input", function () { sbSubmit.endTime = sbEndInput.value; });
  sbTimeRow.appendChild(sbStartInput);
  sbTimeRow.appendChild(sbEndInput);
  sbCard.appendChild(sbTimeRow);

  var sbMarkRow = el("div", "card-actions");
  sbMarkRow.style.marginBottom = "8px";
  var sbMarkStartBtn = button("Mark Start", "btn", function () { markSbTimestamp("start"); });
  sbMarkStartBtn.id = "sbMarkStartBtn";
  var sbMarkEndBtn = button("Mark End", "btn", function () { markSbTimestamp("end"); });
  sbMarkEndBtn.id = "sbMarkEndBtn";
  var sbRefreshBtn = button("Refresh Now Playing", "btn quiet", function () { loadNowPlaying(false); });
  sbRefreshBtn.id = "sbRefreshNowPlaying";
  sbMarkRow.appendChild(sbMarkStartBtn);
  sbMarkRow.appendChild(sbMarkEndBtn);
  sbMarkRow.appendChild(sbRefreshBtn);
  sbCard.appendChild(sbMarkRow);

  var sbCatRow = el("div", "card-actions");
  sbCatRow.style.marginBottom = "8px";
  var sbCatSelect = el("select");
  sbCatSelect.id = "sbSubmitCategory";
  sbCatSelect.setAttribute("aria-label", "SponsorBlock category");
  SB_SUBMIT_CATEGORIES.forEach(function (pair) {
    var opt = el("option", null, pair[1]);
    opt.value = pair[0];
    sbCatSelect.appendChild(opt);
  });
  sbCatSelect.addEventListener("change", function () { sbSubmit.category = sbCatSelect.value; });
  var sbSendBtn = button("Submit Segment", "btn primary", submitWebSponsorSegment);
  sbSendBtn.id = "sbSubmitBtn";
  sbCatRow.appendChild(sbCatSelect);
  sbCatRow.appendChild(sbSendBtn);
  sbCard.appendChild(sbCatRow);

  var sbNote = el("p", "muted");
  sbNote.id = "sbSubmitNote";
  sbCard.appendChild(sbNote);
  cards.appendChild(sbCard);

  wrap.appendChild(cards);
  return wrap;
}

function renderSbSubmitUi() {
  var vid = $("sbSubmitVideoId");
  if (!vid) return;
  vid.value = sbSubmit.videoId || "";
  var startEl = $("sbSubmitStart");
  if (startEl) startEl.value = sbSubmit.startTime;
  var endEl = $("sbSubmitEnd");
  if (endEl) endEl.value = sbSubmit.endTime;
  var catEl = $("sbSubmitCategory");
  if (catEl) catEl.value = sbSubmit.category || "sponsor";
  var btn = $("sbSubmitBtn");
  if (btn) btn.disabled = !!sbSubmit.busy;
  var note = $("sbSubmitNote");
  if (note) {
    note.textContent = sbSubmit.error || sbSubmit.note || (nowPlayingState && nowPlayingState.title ? "Now playing: " + nowPlayingState.title : "");
  }
}

function renderMain() {
  rows = [];
  main.textContent = "";
  if (!base || !draft || !UI) return;
  if (conflicts && conflicts.length) main.appendChild(conflictsPanel());
  if (section !== "overview" && !settingsIn(section).length) section = "overview";
  if (query) renderSearch();
  else if (section === "overview") renderOverview();
  else renderSection(section);
  // Tools panels are in the DOM now, so fill them from the last known state.
  renderLaunchUi();
  renderDevAccessUi();
  renderDiagnosticsUi();
  renderSbSubmitUi();
}

function renderNav() {
  nav.textContent = "";
  if (!UI) return;
  var items = [{ id: "overview", label: "Overview" }];
  visibleSections().forEach(function (sec) { items.push({ id: sec.id, label: sec.label }); });
  // Wide screens: a sidebar of buttons. Narrow screens: one select, as on the phone design.
  var picker = el("select", "section-select");
  picker.id = "sectionSelect";
  picker.setAttribute("aria-label", "Settings section");
  items.forEach(function (item) {
    var count = item.id === "overview" ? 0 : dirtyIn(item.id);
    var b = el("button", "nav-item");
    b.type = "button";
    b.setAttribute("data-section", item.id);
    b.appendChild(el("span", null, item.label));
    if (count) b.appendChild(el("span", "nav-count", count + " changed"));
    if (item.id === section && !query) b.setAttribute("aria-current", "page");
    b.addEventListener("click", function () { selectSection(item.id); });
    nav.appendChild(b);

    var option = el("option", null, count ? item.label + " (" + count + " changed)" : item.label);
    option.value = item.id;
    option.selected = item.id === section;
    picker.appendChild(option);
  });
  picker.addEventListener("change", function () { selectSection(picker.value); });
  nav.appendChild(picker);
}

function selectSection(id) {
  section = id;
  query = "";
  search.value = "";
  refreshAll();
  main.focus();
  window.scrollTo(0, 0);
}

function updateSaveBar() {
  var visible = !app.hidden && !!base && !!draft;
  if (!visible) { saveBar.hidden = true; return; }
  var n = dirtyKeys().length;
  var open = hasOpenConflict();
  var errors = Object.keys(fieldErrors).length;
  saveBar.hidden = !(n || conflicts);
  saveCount.textContent = conflicts
    ? "Settings changed on the TV"
    : (n === 1 ? "1 unsaved change" : n + " unsaved changes");
  saveHint.textContent = open
    ? "Choose a value for each conflicting setting."
    : errors
      ? "Fix the highlighted settings to save."
      : "Your changes stay here until you save them.";
  saveBtn.disabled = saving || open || errors > 0 || !n;
  saveBtn.textContent = saving ? "Saving..." : "Save changes";
  discardBtn.disabled = saving || !(n || conflicts);
}

// Full rebuild: nav, content and save bar. Used after anything that changes the
// draft behind the controls' backs (load, save, discard, defaults, undo).
function refreshAll() {
  syncModeToggle();
  renderNav();
  renderMain();
  updateSaveBar();
}

// Light update after a single control changed: keeps focus where it is.
function afterChange() {
  syncRows();
  renderNav();
  updateSaveBar();
  if (section === "overview" && !query) renderMain();
}

// ---- startup -------------------------------------------------------------

function bindEvents() {
  pairing.addEventListener("submit", function (e) { e.preventDefault(); pair(); });
  pairCode.addEventListener("input", function () { pairError(""); syncSlots(); });
  $("forgetCancel").addEventListener("click", function () { $("forgetDialog").close(); });
  $("forgetConfirm").addEventListener("click", confirmForget);
  saveBtn.addEventListener("click", save);
  if (modeSimpleBtn) modeSimpleBtn.addEventListener("click", function () { setSettingsMode("simple"); });
  if (modeAdvancedBtn) modeAdvancedBtn.addEventListener("click", function () { setSettingsMode("advanced"); });
  discardBtn.addEventListener("click", discardChanges);
  $("restartBtn").addEventListener("click", restartYouTube);
  $("restartDismiss").addEventListener("click", function () { restartBar.hidden = true; });
  var importInput = $("importConfigFile");
  if (importInput) {
    importInput.addEventListener("change", function () {
      var file = importInput.files && importInput.files[0];
      importInput.value = "";
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        applyImportedJsonText(String(reader.result || ""));
      };
      reader.onerror = function () {
        flash("Could not read the selected file");
      };
      reader.readAsText(file);
    });
  }
  search.addEventListener("input", function () {
    query = search.value.trim().toLowerCase();
    refreshAll();
  });
  document.addEventListener("keydown", function (e) {
    var typing = /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || "");
    if ((e.ctrlKey || e.metaKey) && (e.key === "s" || e.key === "S")) {
      e.preventDefault();
      save();
      return;
    }
    if (e.key === "/" && !typing && !app.hidden) {
      e.preventDefault();
      search.focus();
    }
  });
  window.addEventListener("beforeunload", function (e) {
    if (token && base && dirtyKeys().length) {
      var message = "You have unsaved changes.";
      e.returnValue = message;
      return message;
    }
    return undefined;
  });
}

function boot() {
  if (!SCHEMA.defaults) { window.axotubeAssetError(); return; }
  bindEvents();
  loadUi().then(function (ui) {
    UI = ui;
    if (!autoPairFromLink()) load();
  }).catch(function () {
    window.axotubeAssetError();
  });
}

// Test hook: the merge rule, config normalisation, and reset actions are checked directly.
window.axotubeConfigInternals = {
  mergeConfigs: mergeConfigs,
  fullConfig: fullConfig,
  validateImportedConfig: validateImportedConfig,
  exportConfigJson: exportConfigJson,
  supportsPlatform: supportsPlatform,
  filterSettingsForPlatform: filterSettingsForPlatform,
  matchesTier: matchesTier,
  filterSettingsForMode: filterSettingsForMode,
  currentSettingsMode: currentSettingsMode,
  resetSectionDefaults: resetSectionDefaults,
  restoreDefaults: restoreDefaults
};

boot();
