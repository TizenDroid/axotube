import { timelyAction, ButtonRenderer } from "../ui/ytUI.js";
import { t } from "../translations/t.js";
import { getSponsorBlock } from "../core/runtimeState.js";
import { configRead } from "../config.js";

// SponsorBlock skip actions are added as timely actions and marked by the
// engagement-panel SKIP command. Native timely actions are kept.
function isAxotubeSponsorTimelyAction(action) {
  var buttons = action && action.timelyActionRenderer && action.timelyActionRenderer.actionButtons;
  if (!Array.isArray(buttons)) return false;
  for (var i = 0; i < buttons.length; i++) {
    var button = buttons[i];
    if (
      button &&
      button.buttonRenderer &&
      button.buttonRenderer.command &&
      button.buttonRenderer.command.showEngagementPanelEndpoint &&
      button.buttonRenderer.command.showEngagementPanelEndpoint.customAction &&
      button.buttonRenderer.command.showEngagementPanelEndpoint.customAction.action === "SKIP"
    ) {
      return true;
    }
  }
  return false;
}

var BLOCKED_TIMELY_ACTION_TYPES = {
  TIMELY_ACTION_TYPE_SHOPPING: true,
  TIMELY_ACTION_TYPE_NFL_WATERMARK: true,
};

function isBlockedTimelyAction(action) {
  if (!action || typeof action !== "object") return false;
  var type = action.type || (action.timelyActionRenderer && action.timelyActionRenderer.type) || "";
  return !!BLOCKED_TIMELY_ACTION_TYPES[type];
}

function mergeSponsorTimelyActions(renderer, axotubeActions, stripAdActions) {
  var existing = Array.isArray(renderer.timelyActionRenderers) ? renderer.timelyActionRenderers : [];
  var nativeActions = [];
  for (var i = 0; i < existing.length; i++) {
    if (isAxotubeSponsorTimelyAction(existing[i])) continue;
    if (stripAdActions && isBlockedTimelyAction(existing[i])) continue;
    nativeActions.push(existing[i]);
  }
  renderer.timelyActionRenderers = nativeActions.concat(axotubeActions);
}

function resolveHandler(handlerOverride) {
  if (handlerOverride) return handlerOverride;
  if (typeof getSponsorBlock === "function") {
    var h = getSponsorBlock();
    if (h) return h;
  }
  return typeof window !== "undefined" ? window.sponsorblock || null : null;
}

function manualSkipActions(flags) {
  var timelyActions = [];
  var skips = flags && Array.isArray(flags.sponsorManualSkips) ? flags.sponsorManualSkips : [];
  var sb = resolveHandler(null);
  if (!sb || !Array.isArray(sb.segments) || sb.segments.length === 0) {
    return timelyActions;
  }
  for (var i = 0; i < sb.segments.length; i++) {
    var segment = sb.segments[i];
    if (!segment || !Array.isArray(segment.segment)) continue;
    var isManual =
      segment.mode === "manual" ||
      segment.mode === "show" ||
      (segment.mode !== "off" &&
        segment.mode !== "mute" &&
        segment.mode !== "overlay" &&
        skips.indexOf(segment.category) !== -1);
    if (isManual) {
      var segKey = "sponsorblock.segments." + segment.category;
      var translatedSeg = t(segKey);
      var segName = translatedSeg && translatedSeg !== segKey ? translatedSeg : segment.category;
      var label = t("sponsorblock.toasts.skip", { segment: segName });
      if (!label || label === "sponsorblock.toasts.skip") {
        label = "Skip " + segName;
      }
      timelyActions.push(
        timelyAction(
          label,
          "SKIP_NEXT",
          {
            clickTrackingParams: null,
            showEngagementPanelEndpoint: {
              customAction: { action: "SKIP", parameters: { time: segment.segment[1] } },
            },
          },
          segment.segment[0] * 1000,
          segment.segment[1] * 1000 - segment.segment[0] * 1000,
        ),
      );
    }
  }
  return timelyActions;
}

// Exposes one-press Reskip action for the most recently undone SponsorBlock segment.
export function reskipLastSegment(handlerOverride) {
  var sb = resolveHandler(handlerOverride);
  if (!sb || typeof sb.reskipLastSegment !== "function") return false;
  return !!sb.reskipLastSegment();
}

export function applySponsorBlockActions(r, flags) {
  var overlayRenderer = r && r.playerOverlays && r.playerOverlays.playerOverlayRenderer;
  var stripAdActions = !!(flags && flags.adBlock === true) || configRead("enableAdBlock") === true;
  if (overlayRenderer) mergeSponsorTimelyActions(overlayRenderer, manualSkipActions(flags), stripAdActions);

  var promoted =
    r &&
    r.transportControls &&
    r.transportControls.transportControlsRenderer &&
    r.transportControls.transportControlsRenderer.promotedActions;
  var sb = resolveHandler(null);
  if (promoted && flags && flags.sponsorHighlight && sb && Array.isArray(sb.segments)) {
    var category = null;
    for (var i = 0; i < sb.segments.length; i++) {
      if (sb.segments[i] && sb.segments[i].category === "poi_highlight") {
        category = sb.segments[i];
        break;
      }
    }
    if (category) {
      promoted.push({
        type: "TRANSPORT_CONTROLS_BUTTON_TYPE_SPONSORBLOCK_HIGHLIGHT",
        button: {
          buttonRenderer: ButtonRenderer(false, t("sponsorblock.toasts.skipToHighlight"), "SKIP_NEXT", {
            clickTrackingParams: null,
            customAction: { action: "SKIP", parameters: { time: category.segment[0] } },
          }),
        },
      });
    }
  }
}
