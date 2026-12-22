// Lightweight, multi-locale-ready UI string lookup.
// Ships only English (en.json) by default; additional locales (e.g. de.json)
// can be registered via registerLocale("de", dict) and activated via setLocale("de").
// Lookup falls back active locale -> en -> explicit fallback/defaultValue -> key.
import en from "./resources/en.json";

var PLACEHOLDER = /\{\{\s*([\w.]+)\s*\}\}/g;
var LOCALES = { en: en };
var activeLocale = "en";

function normalizeLocale(code) {
  if (typeof code !== "string" || !code) return "en";
  return code.toLowerCase().replace(/[_-].*$/, "");
}

export function registerLocale(code, dict) {
  var norm = normalizeLocale(code);
  if (norm && dict && typeof dict === "object") {
    LOCALES[norm] = dict;
  }
}

export function setLocale(code) {
  var norm = normalizeLocale(code);
  activeLocale = Object.prototype.hasOwnProperty.call(LOCALES, norm) ? norm : "en";
  return activeLocale;
}

export function getLocale() {
  return activeLocale;
}

export function getAvailableLocales() {
  return Object.keys(LOCALES);
}

function lookupIn(root, key) {
  if (!root || typeof key !== "string" || !key) return undefined;
  var node = root;
  var parts = key.split(".");
  for (var i = 0; i < parts.length; i++) {
    if (node === null || typeof node !== "object" || !Object.prototype.hasOwnProperty.call(node, parts[i])) {
      return undefined;
    }
    node = node[parts[i]];
  }
  return typeof node === "string" ? node : undefined;
}

function lookup(key) {
  if (activeLocale !== "en" && LOCALES[activeLocale]) {
    var localized = lookupIn(LOCALES[activeLocale], key);
    if (localized !== undefined) return localized;
  }
  return lookupIn(LOCALES.en, key);
}

export function t(key, valuesOrFallback) {
  var text = lookup(key);
  var values = valuesOrFallback && typeof valuesOrFallback === "object" ? valuesOrFallback : null;
  if (text === undefined) {
    if (typeof valuesOrFallback === "string") {
      return valuesOrFallback;
    }
    if (values && typeof values.defaultValue === "string") {
      text = values.defaultValue;
    } else {
      return key;
    }
  }
  if (!values) return text;
  return text.replace(PLACEHOLDER, function (match, name) {
    return Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : match;
  });
}
