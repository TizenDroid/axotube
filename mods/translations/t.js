// UI string lookup over the English resource file. Replaces i18next: the app only ever
// used it for English lookups with {{name}} interpolation and optional defaultValue
// fallback. A missing key returns defaultValue (when provided) or the key itself, so
// a gap shows as readable text rather than an error.
import en from "./resources/en.json";

var PLACEHOLDER = /\{\{\s*([\w.]+)\s*\}\}/g;

function lookup(key) {
  if (typeof key !== "string" || !key) return undefined;
  var node = en;
  var parts = key.split(".");
  for (var i = 0; i < parts.length; i++) {
    if (node === null || typeof node !== "object" || !Object.prototype.hasOwnProperty.call(node, parts[i])) {
      return undefined;
    }
    node = node[parts[i]];
  }
  return typeof node === "string" ? node : undefined;
}

export function t(key, values) {
  var text = lookup(key);
  if (text === undefined) {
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
