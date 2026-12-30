// Hides chosen buttons in the row under the player ("Hide player buttons", hiddenPlayerButtons).
//
// YouTube sends the row as transportControlsRenderer: lists of buttons, plus Previous and Next
// in fields of their own. The buttons are removed there, before the player sees them, and
// customUI.js filters again when it builds the row. With "Custom buttons" on it also decides on
// Previous and Next, because YouTube's player drops both when one of the two fields is missing.
//
// Labels are translated, so a button is recognised by its type, icon, renderer or the command it
// runs. The two thumbs are one button on the TV and can only be hidden together.
import { configRead } from "../config.js";
import { registerNodeVisitor } from "../shared/responsePipeline.js";
import { debugLog, debugLogsOn } from "../shared/debugLog.js";

var TYPE_PREFIX = "TRANSPORT_CONTROLS_BUTTON_TYPE_";
// The keys are the options of hiddenPlayerButtons in settings/playback.json.
var BUTTON_PATTERNS = {
  join: /^(SPONSORSHIPS?$|SPONSOR_|JOIN|ypcGetMembershipOffer|sponsorships?Endpoint$)|MEMBERSHIP/,
  subscribe: /^(UN)?SUBSCRIBE|^(un)?subscribe(Command|Endpoint|ButtonRenderer)$/,
  thumbs: /^(DIS)?LIKE(_|$)|^like(Endpoint|ButtonRenderer)$/,
  save: /^(ADD_TO_PLAYLIST|SAVE|PLAYLIST_ADD|addToPlaylist(Service)?Endpoint$)/,
  comments: /^COMMENTS?(_|$)|^commentsEndpoint$|^panel:.*comment/,
  description: /^(ABOUT|DESCRIPTION|descriptionEndpoint$|panel:video-description)/,
  previous: /^(SKIP_)?PREVIOUS(_|$)/,
  next: /^(SKIP_)?NEXT(_|$)/,
};
var SLOT_FIELDS = { previous: "skipPreviousButton", next: "skipNextButton" };
var ICON_FIELDS = ["icon", "defaultIcon", "toggledIcon"];
var COMMAND_FIELDS = [
  "serviceEndpoint",
  "navigationEndpoint",
  "command",
  "onTap",
  "endpoint",
  "defaultServiceEndpoint",
  "toggledServiceEndpoint",
  "defaultNavigationEndpoint",
];

var unregisterVisitor = null;

function isObject(value) {
  return !!value && typeof value === "object";
}

function hiddenButtons() {
  var picked = configRead("hiddenPlayerButtons");
  return Array.isArray(picked) ? picked : [];
}

export function isPlayerButtonHidden(name) {
  return hiddenButtons().indexOf(name) !== -1;
}

// Fixed places only: a deep search would reach the videos that some commands carry.
function signalsOf(item) {
  var signals = [];
  if (!isObject(item)) return signals;
  if (typeof item.type === "string" && item.type.indexOf(TYPE_PREFIX) === 0) {
    signals.push(item.type.slice(TYPE_PREFIX.length));
  }
  var holder = isObject(item.button) ? item.button : item;
  Object.keys(holder).forEach(function (rendererKey) {
    var renderer = holder[rendererKey];
    if (!/(Renderer|ViewModel)$/.test(rendererKey) || !isObject(renderer)) return;
    signals.push(rendererKey);
    ICON_FIELDS.forEach(function (field) {
      var icon = renderer[field];
      if (isObject(icon) && typeof icon.iconType === "string") signals.push(icon.iconType);
    });
    COMMAND_FIELDS.forEach(function (field) {
      var command = renderer[field];
      if (!isObject(command)) return;
      Object.keys(command).forEach(function (key) {
        signals.push(key);
        var target = command[key];
        if (!isObject(target)) return;
        var panel = target.panelIdentifier || (isObject(target.identifier) && target.identifier.tag);
        if (typeof panel === "string") signals.push("panel:" + panel);
      });
    });
  });
  return signals;
}

function isHiddenItem(item, hidden) {
  var signals = signalsOf(item);
  // AxoTube's own "Skip to highlight" button uses YouTube's Next icon.
  if (signals[0] && signals[0].indexOf("SPONSORBLOCK") === 0) return false;
  return hidden.some(function (name) {
    var pattern = Object.prototype.hasOwnProperty.call(BUTTON_PATTERNS, name) ? BUTTON_PATTERNS[name] : null;
    return !!pattern && signals.some(function (signal) { return pattern.test(signal); });
  });
}

// Returns the same array when nothing is hidden.
export function filterPlayerButtons(items) {
  var hidden = hiddenButtons();
  if (!hidden.length || !Array.isArray(items)) return items;
  var kept = items.filter(function (item) { return !isHiddenItem(item, hidden); });
  return kept.length === items.length ? items : kept;
}

function describe(items) {
  return items.map(function (item) { return signalsOf(item).join("+") || "?"; }).join(" | ");
}

function hideInTransportControls(node) {
  Object.keys(node).forEach(function (key) {
    var before = node[key];
    if (!Array.isArray(before)) return;
    var after = filterPlayerButtons(before);
    if (after !== before) node[key] = after;
    // The names of all buttons, so that one that was missed can be read from the log.
    if (debugLogsOn("playback")) {
      debugLog("playback", "player buttons", key, before.length, "->", after.length, describe(before));
    }
  });
  if (configRead("enablePatchingVideoPlayer")) return;
  Object.keys(SLOT_FIELDS).forEach(function (name) {
    if (isPlayerButtonHidden(name)) delete node[SLOT_FIELDS[name]];
  });
}

export function initPlayerButtonHider() {
  if (unregisterVisitor) return;
  unregisterVisitor = registerNodeVisitor("transportControlsRenderer", hideInTransportControls, {
    name: "playerButtonHider",
    priority: 13,
    shouldRun: function (_root, meta) {
      if (!hiddenButtons().length) return false;
      return !meta || typeof meta.text !== "string" || meta.text.indexOf('"transportControlsRenderer"') !== -1;
    },
  });
}

export function destroyPlayerButtonHider() {
  if (unregisterVisitor) unregisterVisitor();
  unregisterVisitor = null;
}
