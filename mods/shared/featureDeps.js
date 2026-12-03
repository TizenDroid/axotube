// ES5-safe dependency resolver factory for AxoTube features.
// Merges per-call overrides, active/init fallback deps, and default implementations
// while keeping isolated vm test stubs working cleanly.

export function createDepResolver(defaultsOrFactory, getFallback) {
  return function resolveDeps(deps) {
    var fallback = typeof getFallback === "function" ? getFallback() : null;
    var src = deps || fallback || {};
    var defs =
      typeof defaultsOrFactory === "function"
        ? defaultsOrFactory(src)
        : defaultsOrFactory || {};
    var out = {};
    var keys = Object.keys(defs);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var defVal = defs[k];
      if (typeof defVal === "function") {
        out[k] = typeof src[k] === "function" ? src[k] : defVal;
      } else {
        out[k] = src[k] !== undefined ? src[k] : defVal;
      }
    }
    return out;
  };
}
