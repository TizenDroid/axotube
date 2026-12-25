// Cast receiver. When a phone casts to the TV (cold launch via URL query params
// or warm resume via Tizen `appcontrol`), this module maps the cast payload to a
// live YouTube resolveCommand payload and dispatches it through the SPA router
// without triggering a cold reload or "Who's watching?" prompt.
import { dispatchNativeCommandWhenReady } from "../shared/nativeCommand.js";

var appControlBound = false;
var lastAppControlKey = "";
var lastAppControlAt = 0;

export function parseQuery(queryString) {
  if (!queryString || queryString.length === 0) return {};
  const raw = queryString.charAt(0) === "?" || queryString.charAt(0) === "#" ? queryString.substring(1) : queryString;
  if (!raw) return {};
  const params = {};
  const pairs = raw.split("&");
  for (let i = 0; i < pairs.length; i += 1) {
    const pair = pairs[i];
    if (!pair) continue;
    const eq = pair.indexOf("=");
    if (eq === -1) {
      try {
        params[decodeURIComponent(pair.replace(/\+/g, " "))] = "";
      } catch (e) {}
      continue;
    }
    try {
      const key = decodeURIComponent(pair.substring(0, eq).replace(/\+/g, " "));
      const value = decodeURIComponent(pair.substring(eq + 1).replace(/\+/g, " "));
      params[key] = value;
    } catch (e) {}
  }
  return params;
}

export function parseStartTimeSeconds(raw) {
  if (raw == null || raw === "") return 0;
  if (typeof raw === "number") return isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
  const s = String(raw).trim();
  if (/^\d+(?:\.\d+)?s?$/i.test(s)) return Math.max(0, Math.floor(parseFloat(s)) || 0);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(s);
  return m && (m[1] || m[2] || m[3]) ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
}

export function buildCommand(params) {
  if (!params || typeof params !== "object") return null;
  const videoId = params.v || params.videoId;
  const playlistId = params.list || params.playlistId;
  if (videoId) {
    const watch = { videoId: String(videoId).trim() };
    if (playlistId) watch.playlistId = String(playlistId).trim();
    const startSec = parseStartTimeSeconds(
      params.startTimeSeconds !== undefined
        ? params.startTimeSeconds
        : (params.start_time !== undefined
            ? params.start_time
            : (params.t !== undefined ? params.t : params.time))
    );
    if (startSec > 0) watch.startTimeSeconds = startSec;
    return { watchEndpoint: watch };
  }
  if (playlistId) return { playlistEndpoint: { playlistId: String(playlistId).trim() } };
  const query = params.search_query || params.q;
  if (query) return { searchEndpoint: { query: String(query) } };
  if (params.browseId) return { browseEndpoint: { browseId: String(params.browseId) } };
  return null;
}

function extractCommandFromAppControl(win) {
  if (
    !win ||
    !win.tizen ||
    !win.tizen.application ||
    typeof win.tizen.application.getCurrentApplication !== "function"
  ) {
    return null;
  }
  try {
    const app = win.tizen.application.getCurrentApplication();
    if (!app || typeof app.getRequestedAppControl !== "function") return null;
    const req = app.getRequestedAppControl();
    const ac = req && req.appControl;
    const data = ac && Array.isArray(ac.data) ? ac.data : [];
    for (let i = 0; i < data.length; i += 1) {
      const entry = data[i];
      if (!entry) continue;
      // Smart Hub Preview PAYLOAD is handled by smartHubBridge; only consume cast/DIAL args or non-PAYLOAD deep links here.
      if (entry.key && String(entry.key).toUpperCase() === "PAYLOAD") continue;
      const vals = Array.isArray(entry.value) ? entry.value : [entry.value];
      for (let j = 0; j < vals.length; j += 1) {
        const raw = vals[j];
        if (!raw || typeof raw !== "string") continue;
        // Try JSON wrapper { args: "v=...&t=..." } or { videoId, playlistId, startTimeSeconds }
        if (raw.charAt(0) === "{") {
          try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === "object") {
              if (typeof parsed.args === "string" && parsed.args) {
                const cmdFromArgs = buildCommand(parseQuery(parsed.args));
                if (cmdFromArgs) return cmdFromArgs;
              }
              const cmdFromObj = buildCommand(parsed);
              if (cmdFromObj) return cmdFromObj;
            }
          } catch (e) {}
        }
        // Try query-string or URL fragment containing v= / list= / q= / browseId=
        const qIdx = raw.indexOf("?");
        const candidate = qIdx !== -1 ? raw.substring(qIdx + 1) : raw;
        if (candidate.indexOf("=") !== -1) {
          const cmd = buildCommand(parseQuery(candidate));
          if (cmd) return cmd;
        }
      }
    }
  } catch (e) {}
  return null;
}

export function handleWarmCastAppControl(deps) {
  const d = deps || {};
  const win = d.window !== undefined ? d.window : (typeof window !== "undefined" ? window : null);
  const dispatch = typeof d.dispatchWhenReady === "function" ? d.dispatchWhenReady : dispatchNativeCommandWhenReady;
  const nowFn = typeof d.now === "function" ? d.now : function () { return Date.now(); };

  const cmd = extractCommandFromAppControl(win);
  if (!cmd) return null;

  const key = JSON.stringify(cmd);
  const now = nowFn();
  if (key === lastAppControlKey && now - lastAppControlAt < 1500) {
    return null;
  }
  lastAppControlKey = key;
  lastAppControlAt = now;
  dispatch(cmd);
  return cmd;
}

export function initCastReceiver() {
  try {
    const params = parseQuery(location.search);
    dispatchNativeCommandWhenReady(buildCommand(params));
  } catch (err) {}

  if (!appControlBound && typeof window !== "undefined" && typeof window.addEventListener === "function") {
    appControlBound = true;
    try {
      window.addEventListener("appcontrol", function () {
        handleWarmCastAppControl();
      });
    } catch (err) {}
  }
}
