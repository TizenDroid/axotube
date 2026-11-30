/**
 * entry.legacy.js – ES5 legacy entry point for Chromium 38–87 (Tizen 4–7, older webOS).
 * Loads browser/ES polyfills before booting the main AxoTube userScript.
 */
import "./polyfills.js";
import "./polyfillCorrections.js";
import "whatwg-fetch";
import "./domrect-polyfill";
import "./userScript.js";
