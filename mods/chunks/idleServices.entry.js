// On-demand idle & background services chunk (chunks/idle-services.js).
import { registerChunk } from "../core/chunkLoader.js";
import { initWebConfig } from "../features/webConfig.js";
import { showDevAccess, setDevAccess } from "../features/devAccess.js";
import { initStandaloneDiagnostics, destroyStandaloneDiagnostics } from "../features/standaloneDiagnostics.js";
import { initPauseOnBlur, destroyPauseOnBlur, handleOverlayCommand, markOverlayTransition } from "../features/pauseOnBlur.js";
import { initPictureInPicture, enablePip, cleanupPipStyles, pipToFullscreen } from "../features/pictureInPicture.js";
import checkForUpdates, { initUpdater, applyUpdate, restartServiceAndExit } from "../features/updater.js";
import { initCastDiscovery, restartCastReceiver } from "../features/castDiscovery.js";

registerChunk("idle-services", {
  initWebConfig: initWebConfig,
  showDevAccess: showDevAccess,
  setDevAccess: setDevAccess,
  initStandaloneDiagnostics: initStandaloneDiagnostics,
  destroyStandaloneDiagnostics: destroyStandaloneDiagnostics,
  initPauseOnBlur: initPauseOnBlur,
  destroyPauseOnBlur: destroyPauseOnBlur,
  handleOverlayCommand: handleOverlayCommand,
  markOverlayTransition: markOverlayTransition,
  initPictureInPicture: initPictureInPicture,
  enablePip: enablePip,
  cleanupPipStyles: cleanupPipStyles,
  pipToFullscreen: pipToFullscreen,
  initUpdater: initUpdater,
  checkForUpdates: checkForUpdates,
  applyUpdate: applyUpdate,
  restartServiceAndExit: restartServiceAndExit,
  initCastDiscovery: initCastDiscovery,
  restartCastReceiver: restartCastReceiver,
});
