// Time picker of the sleep timer: Up/Down sets 10 minutes to 24 hours in 10-minute steps,
// the buttons start it, use "end of video" or turn a running timer off.
// ES5 / Chromium 38-47 safe.
import { configWrite } from "../../config.js";
import { formatClock } from "../../shared/clockFormat.js";
import { scheduleInterval } from "../../shared/scheduler.js";
import {
  SLEEP_TIMER_MIN_MINUTES,
  SLEEP_TIMER_MAX_MINUTES,
  formatSleepDuration,
  getSleepTimerDeps,
  getSleepTimerLabel,
  getSleepTimerState,
  setSleepTimer,
} from "../sleepTimer.js";
import { addElement, closeSleepDialog, openSleepDialog } from "./dialog.js";

export var SLEEP_TIMER_PICKER_ID = "axo-sleep-timer-picker";
var STEP_MINUTES = 10;

export function stepMinutes(minutes, direction) {
  var next = minutes + direction * STEP_MINUTES;
  return Math.max(SLEEP_TIMER_MIN_MINUTES, Math.min(SLEEP_TIMER_MAX_MINUTES, next));
}

function startMinutes(saved) {
  var minutes = Math.round(Number(saved) / STEP_MINUTES) * STEP_MINUTES;
  return minutes ? stepMinutes(minutes, 0) : 30;
}

// onChange runs after the timer was started or turned off, not when the picker is just closed.
export function showSleepTimerPicker(onChange, deps) {
  var d = getSleepTimerDeps(deps);
  var write = deps && deps.configWrite ? deps.configWrite : configWrite;
  var minutes = startMinutes(d.configRead("sleepTimerMinutes"));
  var state = getSleepTimerState();
  var nowEl, valueEl, endEl, stopClock;

  function clock(offsetMs) {
    return formatClock(new Date(d.now() + offsetMs), d.configRead("clockFormat") || "24h", false);
  }

  function paint() {
    nowEl.textContent = clock(0);
    valueEl.textContent = formatSleepDuration(minutes, d.t);
    endEl.textContent = clock(minutes * 60000);
  }

  function choose(mode) {
    return function () {
      closeSleepDialog();
      if (typeof mode === "number") write("sleepTimerMinutes", minutes);
      setSleepTimer(typeof mode === "number" ? minutes : mode, deps);
      if (typeof onChange === "function") onChange();
    };
  }

  function build(card) {
    var doc = d.document;
    if (state.active) {
      addElement(doc, card, "div", { opacity: "0.7", marginTop: "0.3em" }, getSleepTimerLabel(d.t));
    }
    var row = addElement(doc, card, "div", {
      display: "flex", alignItems: "center", justifyContent: "center", marginTop: "1.2em",
    });
    function column(label) {
      var col = addElement(doc, row, "div", { width: "8em" });
      addElement(doc, col, "div", { opacity: "0.7" }, label);
      return addElement(doc, col, "div", { fontSize: "1.4em" });
    }
    // Drawn with borders: old TV fonts have no arrow glyphs.
    function arrow(up) {
      var side = "0.5em solid transparent";
      var styles = { width: "0", height: "0", margin: "0 auto", borderLeft: side, borderRight: side };
      styles[up ? "borderBottom" : "borderTop"] = "0.6em solid #aaaaaa";
      return styles;
    }
    nowEl = column(d.t("sleepTimer.now", "Now"));
    var dial = addElement(doc, row, "div", { width: "14em" });
    addElement(doc, dial, "div", arrow(true));
    valueEl = addElement(doc, dial, "div", {
      fontSize: "2.2em", fontWeight: "600", margin: "0.15em 0", whiteSpace: "nowrap",
    });
    addElement(doc, dial, "div", arrow(false));
    endEl = column(d.t("sleepTimer.endsAt", "Ends at"));
    addElement(doc, card, "div", { opacity: "0.7", marginTop: "1.2em" },
      d.t("sleepTimer.pickerHint", "Up and down change the time"));
    paint();
  }

  var buttons = [
    { label: d.t("sleepTimer.start", "Start"), run: choose(0) },
    { label: d.t("sleepTimer.endOfVideo", "End of current video"), run: choose("endOfVideo") },
  ];
  if (state.active) buttons.push({ label: d.t("sleepTimer.turnOff", "Turn off"), run: choose("off") });

  var opened = openSleepDialog(d, {
    id: SLEEP_TIMER_PICKER_ID,
    title: d.t("sleepTimer.title", "Sleep Timer"),
    build: build,
    buttons: buttons,
    onStep: function (direction) {
      minutes = stepMinutes(minutes, direction);
      paint();
    },
    onBack: closeSleepDialog,
    onClose: function () { if (stopClock) stopClock(); },
  });
  if (opened) stopClock = scheduleInterval(1000, paint);
  return opened;
}
