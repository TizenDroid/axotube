import resolve from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";
import babel from "@rollup/plugin-babel";
import json from "@rollup/plugin-json";
import terser from "@rollup/plugin-terser";
import MagicString from "magic-string";

// Three bundles come from one source tree:
//   ../dist/service.js                       Tizen module (control server, 8090)
//   ../standalone/service/dist/core.js       standalone app (content proxy, 8081,
//                                            plus the same control server)
//   ../webos/dist-service/index.js           webOS companion service
// All are built here, so they cannot drift apart.

function rewriteRendered(code, pattern, replacement) {
  const edits = new MagicString(code);
  const re = new RegExp(pattern.source, pattern.global ? "g" : "");
  let match;
  while ((match = re.exec(code)) !== null) {
    if (match[0].length === 0) throw new Error("empty match in rewrite of " + pattern);
    const start = match.index;
    const end = start + match[0].length;
    const text =
      typeof replacement === "function"
        ? replacement(...match)
        : replacement.replace(/\$(\d)/g, (_, n) => (match[Number(n)] === undefined ? "" : match[Number(n)]));
    if (text === "") edits.remove(start, end);
    else edits.overwrite(start, end, text);
    if (!pattern.global) break;
  }
  return { code: edits.toString(), map: edits.generateMap({ hires: true }) };
}

function sharedPlugins() {
  return [
    resolve(),
    json(),
    commonjs(),
    babel({
      babelHelpers: "bundled",
      presets: ["@babel/preset-env"],
    }),
  ];
}

// Babel wraps native superclasses (Error, Map, ...) with a helper that calls Reflect.construct
// unconditionally. Reflect is missing on Node 4 (the TV), so the call is guarded: with no
// Reflect, the native constructor is applied and the instance is re-parented onto the
// subclass prototype, which keeps instanceof and the subclass methods working.
function guardNativeSuperConstruct() {
  const pattern = /Reflect\.construct\(([\w$.]+),arguments,this\.constructor\)/g;
  return {
    name: "guard-native-super-construct",
    renderChunk(code) {
      return rewriteRendered(code, pattern, (match, target) =>
          '(typeof Reflect!=="undefined"&&Reflect.construct?Reflect.construct(' + target + ',arguments,this.constructor):function(){var r=' + target + '.apply(this,arguments);return r&&typeof r==="object"?(Object.setPrototypeOf(r,Object.getPrototypeOf(this)),r):this}.apply(this,arguments))'
      );
    },
  };
}

function minify() {
  return terser({
    ecma: 5,
    mangle: { reserved: ["tizen"] },
    compress: { passes: 1 },
  });
}

const onwarn = (warning) => {
  if (warning.code !== "CIRCULAR_DEPENDENCY") console.warn(warning.message);
};

const bundles = {
  service: {
    input: "service.js",
    output: { file: "../dist/service.js", format: "cjs" },
    onwarn,
    plugins: [...sharedPlugins(), minify(), guardNativeSuperConstruct()],
  },
  standalone: {
    // The core: the whole standalone service. index.js is the loader that starts it.
    input: "standalone.js",
    output: { file: "../standalone/service/dist/core.js", format: "cjs" },
    onwarn,
    plugins: [...sharedPlugins(), minify(), guardNativeSuperConstruct()],
  },
  webos: {
    input: "../webos/service/index.js",
    external: ["webos-service"],
    output: { file: "../webos/dist-service/index.js", format: "cjs" },
    onwarn,
    plugins: [...sharedPlugins(), minify(), guardNativeSuperConstruct()],
  },
};

const target = process.env.AXOTUBE_SERVICE_TARGET;
export default target && bundles[target]
  ? [bundles[target]]
  : [bundles.service, bundles.standalone, bundles.webos];
