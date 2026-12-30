// Thin lazy proxy for TV Settings UI (loads chunks/settings.js on first open).
// Keeps the full settings tree, manifest metadata, and QR generator out of the boot bundle.
import { loadChunk, getLoadedChunk, handleChunkError } from "../core/chunkLoader.js";

export default function modernUI() {
  var loaded = getLoadedChunk("settings");
  if (loaded && typeof loaded.modernUI === "function") {
    return loaded.modernUI();
  }
  return loadChunk("settings").then(function (mod) {
    if (mod && typeof mod.modernUI === "function") {
      return mod.modernUI();
    }
  }, function (err) {
    handleChunkError("settings", err, { notifyUser: true });
  });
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
  }, function (err) {
    handleChunkError("settings", err, { notifyUser: true });
  });
}

// Asked for by the phone page, so a chunk that does not load is not announced on the TV.
export function listSubscriptionChannels() {
  return loadChunk("settings").then(function (mod) {
    return mod.listSubscriptionChannels();
  });
}
