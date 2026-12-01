// Thin lazy proxy for TV Settings UI (loads chunks/settings.js on first open).
// Keeps the full settings tree, manifest metadata, and QR generator out of the boot bundle.
import { loadChunk, getLoadedChunk } from "../core/chunkLoader.js";
import { reportNonFatal } from "../shared/diagTelemetry.js";

function onChunkError(err) {
  if (typeof reportNonFatal === "function") {
    reportNonFatal("chunks:settings", err);
  }
  try {
    console.warn("[AxoTube:settings] Failed to load settings chunk:", err);
  } catch (e) {}
}

export default function modernUI() {
  var loaded = getLoadedChunk("settings");
  if (loaded && typeof loaded.modernUI === "function") {
    return loaded.modernUI();
  }
  return loadChunk("settings").then(function (mod) {
    if (mod && typeof mod.modernUI === "function") {
      return mod.modernUI();
    }
  }, onChunkError);
}

export function handleSettingsAction(action, parameters) {
  var loaded = getLoadedChunk("settings");
  if (loaded && typeof loaded.handleSettingsAction === "function") {
    return loaded.handleSettingsAction(action, parameters);
  }
  return loadChunk("settings").then(function (mod) {
    if (mod && typeof mod.handleSettingsAction === "function") {
      return mod.handleSettingsAction(action, parameters);
    }
  }, onChunkError);
}
