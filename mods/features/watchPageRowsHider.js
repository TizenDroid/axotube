// Removes every row on the watch page, the panel under the video (suggestions and all
// others), so an accidental D-pad press does not cover the video.
//
// adblock.js calls hideWatchPageRows() on the watch-next response before it adds
// the AxoTube queue row, so queued videos stay reachable, and fitWatchControls()
// after it, so the controls only move down when the panel is really empty.
import { configRead, configChangeEmitter } from "../config.js";
import { setStyle, removeStyle } from "../shared/styleManager.js";

var SETTING = "hideWatchPageRows";
var STYLE_ID = "axo-hide-watch-page-rows-style";
// YouTube draws a row of blank tiles (its loading placeholder) while the panel
// has no rows. With a queue the panel is not empty and no placeholder is drawn.
var CSS = "ytlr-pivot ytlr-ghost-surface { display: none !important; }";
// Timeline and buttons sit in one box that starts at a fixed height, with room
// for the rows below. 8.5rem (204 of 1080 px) leaves about half the space at the bottom
// that there is above the title. A margin, because YouTube moves this box with a transform.
var CONTROLS_CSS = "ytlr-watch-default > div > yt-focus-container { margin-top: 8.5rem !important; }";

var configListener = null;
var panelEmpty = false;

// The continuations go too: with only the rows removed, the panel would load
// new ones from the token that is left.
export function hideWatchPageRows(sectionList) {
  if (!sectionList || configRead(SETTING) !== true) return;
  sectionList.contents = [];
  sectionList.continuations = [];
}

function syncStyle() {
  if (configRead(SETTING) !== true) {
    removeStyle(STYLE_ID);
    return;
  }
  setStyle(STYLE_ID, panelEmpty ? CSS + "\n" + CONTROLS_CSS : CSS, { preferNonceStyle: true });
}

export function fitWatchControls(sectionList) {
  var empty = configRead(SETTING) === true && !!sectionList && !(sectionList.contents && sectionList.contents.length);
  if (empty === panelEmpty) return;
  panelEmpty = empty;
  if (configListener) syncStyle();
}

export function initWatchPageRowsHider() {
  if (configListener) return;
  configListener = function (event) {
    if (event && event.detail && event.detail.key === SETTING) syncStyle();
  };
  configChangeEmitter.addEventListener("configChange", configListener);
  if (configRead(SETTING) === true) syncStyle();
}

export function destroyWatchPageRowsHider() {
  if (!configListener) return;
  configChangeEmitter.removeEventListener("configChange", configListener);
  configListener = null;
  panelEmpty = false;
  removeStyle(STYLE_ID);
}
