// Full-screen dialog of the sleep timer: a title, optional content and one row of buttons.
// Used by the time picker and by the end screen; only one is open at a time.
// It takes every key while open, except volume and the TV's Exit key. ES5 / Chromium 38-47 safe.
import { registerKeyHandler, KEY_PRIORITIES } from "../../shared/keyDispatcher.js";

// A press meant for whatever was on screen before must not choose a button here.
var OK_GRACE_MS = 700;
var KEY = { ENTER: 13, LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40 };
var PASS_CODES = [173, 174, 175, 447, 448, 449, 10182];
var PLAY_CODES = [179, 415, 10252];
var BACK_CODES = [8, 27, 461, 10009];
var CODE_BY_NAME = {
  Enter: 13, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
  Backspace: 8, Escape: 27, GoBack: 461, BrowserBack: 461, XF86Back: 10009,
};

var current = null;

export function addElement(doc, parent, tag, styles, text) {
  var el = doc.createElement(tag);
  for (var name in styles) {
    if (Object.prototype.hasOwnProperty.call(styles, name)) el.style[name] = styles[name];
  }
  if (text) el.textContent = text;
  parent.appendChild(el);
  return el;
}

function paintButtons(dialog) {
  for (var i = 0; i < dialog.buttons.length; i++) {
    var on = i === dialog.selected;
    dialog.buttons[i].el.style.backgroundColor = on ? dialog.colors.selected : dialog.colors.button;
    dialog.buttons[i].el.style.color = on ? "#0f0f0f" : dialog.colors.text;
  }
}

export function closeSleepDialog() {
  if (!current) return;
  var dialog = current;
  current = null;
  dialog.unregister();
  if (dialog.root.parentNode) dialog.root.parentNode.removeChild(dialog.root);
  if (dialog.onClose) dialog.onClose();
}

function handleKey(dialog, event) {
  if (current !== dialog) return false;
  var code = event.keyCode || event.which || CODE_BY_NAME[event.key] || 0;
  if (PASS_CODES.indexOf(code) !== -1) return false;
  if (code === KEY.LEFT || code === KEY.RIGHT) {
    var next = dialog.selected + (code === KEY.RIGHT ? 1 : -1);
    dialog.selected = Math.max(0, Math.min(dialog.buttons.length - 1, next));
    paintButtons(dialog);
  } else if (code === KEY.UP || code === KEY.DOWN) {
    if (dialog.onStep) dialog.onStep(code === KEY.UP ? 1 : -1);
  } else if (code === KEY.ENTER) {
    if (!event.repeat && dialog.now() - dialog.openedAt >= OK_GRACE_MS) {
      dialog.buttons[dialog.selected].run();
    }
  } else if (BACK_CODES.indexOf(code) !== -1) {
    if (!event.repeat) dialog.onBack();
  } else if (PLAY_CODES.indexOf(code) !== -1) {
    if (!event.repeat && dialog.onPlay) dialog.onPlay();
  }
  return { handled: true, swallowKeyUp: true };
}

// opts: id, title, dim (dark colors for a dark room), build(card), buttons [{label, run}],
// onStep(+1 | -1) for Up/Down, onBack(), onPlay() for the play key,
// onClose(). Returns false when there is no page to show it on.
export function openSleepDialog(deps, opts) {
  closeSleepDialog();
  var doc = deps.document;
  if (!doc || !doc.body || typeof doc.createElement !== "function") return false;

  var root = addElement(doc, doc.body, "div", {
    position: "fixed",
    top: "0",
    left: "0",
    width: "100%",
    height: "100%",
    zIndex: "999999",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: opts.dim ? "#000000" : "rgba(0, 0, 0, 0.82)",
    fontFamily: '"YouTube Sans", Roboto, Arial, sans-serif',
  });
  root.id = opts.id;
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");

  // Sizes below are in em, so this one follows the TV's resolution.
  var card = addElement(doc, root, "div", {
    fontSize: "2.3vh",
    lineHeight: "1.3",
    textAlign: "center",
    padding: "2em 2.6em",
    borderRadius: "1em",
    color: opts.dim ? "#8c8c8c" : "#f1f1f1",
    backgroundColor: opts.dim ? "#000000" : "#181818",
  });
  addElement(doc, card, "div", { fontSize: "1.6em", fontWeight: "600" }, opts.title);
  if (opts.build) opts.build(card);

  var dialog = {
    root: root,
    buttons: [],
    selected: 0,
    openedAt: deps.now(),
    now: deps.now,
    onStep: opts.onStep,
    onBack: opts.onBack,
    onPlay: opts.onPlay,
    onClose: opts.onClose,
    colors: opts.dim
      ? { selected: "#8c8c8c", button: "#1c1c1c", text: "#8c8c8c" }
      : { selected: "#f1f1f1", button: "#3a3a3a", text: "#f1f1f1" },
    unregister: function () {},
  };
  var row = addElement(doc, card, "div", { display: "flex", justifyContent: "center", marginTop: "1.6em" });
  for (var i = 0; i < opts.buttons.length; i++) {
    dialog.buttons.push({
      run: opts.buttons[i].run,
      el: addElement(doc, row, "div", {
        margin: "0 0.4em",
        padding: "0.6em 1.4em",
        borderRadius: "2em",
        fontWeight: "600",
        whiteSpace: "nowrap",
      }, opts.buttons[i].label),
    });
  }
  current = dialog;
  paintButtons(dialog);

  dialog.unregister = registerKeyHandler({
    id: "sleepTimerDialog",
    priority: KEY_PRIORITIES.MODAL,
    events: ["keydown"],
    allowInTextInput: true,
    window: deps.window,
    document: doc,
    handler: function (event) { return handleKey(dialog, event); },
  });
  return true;
}
