// Thin coordinator for the TV settings tree.
// Re-exports metadata helpers from ./metadata.js and tree builders from ./sections.js.
// Strictly ES5 / Chromium 38-47 safe.
import {
  GITHUB_URL,
  DISCORD_URL,
  DIAGNOSTICS_URL,
  SEGMENT_NEXT_MODE,
  manifestRef,
  manifestSetting,
  manifestSectionKeys,
  manifestEnum,
  manifestRange,
  manifestThemeColors,
  getSegmentTypes,
  segmentEntry,
  segmentMode,
  writeSegmentMode,
  secondsLabel,
  dimLabel,
  platformCaps,
  isSettingAllowed,
  isDependencyMet,
  areDependenciesMet,
} from "./metadata.js";
import {
  renderManifestSetting,
  buildSettingsTree,
} from "./sections.js";

export {
  GITHUB_URL,
  DISCORD_URL,
  DIAGNOSTICS_URL,
  SEGMENT_NEXT_MODE,
  manifestRef,
  manifestSetting,
  manifestSectionKeys,
  manifestEnum,
  manifestRange,
  manifestThemeColors,
  getSegmentTypes,
  segmentEntry,
  segmentMode,
  writeSegmentMode,
  secondsLabel,
  dimLabel,
  platformCaps,
  isSettingAllowed,
  isDependencyMet,
  areDependenciesMet,
  renderManifestSetting,
  buildSettingsTree,
};
