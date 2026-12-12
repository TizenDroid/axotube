import resolve from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";
import json from "@rollup/plugin-json";
import { transform as swcTransform } from "@swc/core";
import MagicString from "magic-string";
import path from "path";
import { fileURLToPath } from "url";

const SERVICE_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(SERVICE_DIR, "..");
const OUT_DIR = process.env.AXOTUBE_OUT_DIR ? path.resolve(process.env.AXOTUBE_OUT_DIR) : null;

// Three bundles come from one source tree:
//   ../dist/service.js                       Tizen module (control server, 8090)
//   ../standalone/service/dist/core.js       standalone app (content proxy, 8081,
//                                            plus the same control server)
//   ../webos/dist-service/index.js           webOS companion service
// All are built here, so they cannot drift apart.

const NO_MINIFY =
  process.env.AXOTUBE_NO_MINIFY === "1" || process.env.AXOTUBE_NO_MINIFY === "true";

function parseSourcemapEnv() {
  const raw = String(process.env.AXOTUBE_SOURCEMAP || "").toLowerCase().trim();
  if (raw === "false" || raw === "0" || raw === "none" || raw === "off") return false;
  if (raw === "inline") return "inline";
  if (raw === "true" || raw === "1" || raw === "external") return true;
  return false;
}

const SOURCEMAP_MODE = parseSourcemapEnv();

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
  return [resolve(), json(), commonjs()];
}

// Strict ES5 compiler + minifier for Node 4.4.3 (Tizen TV) powered by Rust SWC.
function swcNode4Es5({ minify, sourcemap }) {
  return {
    name: minify ? "axotube-swc-minify" : "axotube-swc-es5",
    async renderChunk(code, chunk) {
      const result = await swcTransform(code, {
        filename: chunk.fileName || "service.js",
        sourceMaps: Boolean(sourcemap),
        minify: Boolean(minify),
        isModule: false,
        jsc: {
          parser: {
            syntax: "ecmascript",
          },
          target: "es5",
          externalHelpers: false,
          loose: false,
          minify: minify
            ? {
                compress: {
                  ecma: 5,
                  passes: 1,
                },
                mangle: {
                  reserved: ["tizen"],
                },
                format: {
                  asciiOnly: false,
                  ecma: 5,
                },
              }
            : undefined,
        },
      });
      return {
        code: result.code,
        map: result.map ? JSON.parse(result.map) : null,
      };
    },
  };
}

// Guard any Reflect.construct(...) helper emitted for native superclasses (Error, Map, ...).
// Reflect is missing on Node 4 (the TV), so the call falls back safely.
function guardNativeSuperConstruct() {
  const pattern = /Reflect\.construct\(([\w$.]+),arguments,this\.constructor\)/g;
  return {
    name: "guard-native-super-construct",
    renderChunk(code) {
      return rewriteRendered(
        code,
        pattern,
        (match, target) =>
          '(typeof Reflect!=="undefined"&&Reflect.construct?Reflect.construct(' +
          target +
          ',arguments,this.constructor):function(){var r=' +
          target +
          '.apply(this,arguments);return r&&typeof r==="object"?(Object.setPrototypeOf(r,Object.getPrototypeOf(this)),r):this}.apply(this,arguments))',
      );
    },
  };
}

const onwarn = (warning) => {
  if (warning.code !== "CIRCULAR_DEPENDENCY") console.warn(warning.message);
};

function makePlugins() {
  return [
    ...sharedPlugins(),
    swcNode4Es5({ minify: !NO_MINIFY, sourcemap: SOURCEMAP_MODE }),
    guardNativeSuperConstruct(),
  ];
}

const bundles = {
  service: {
    _axotubeTarget: "service:service",
    input: path.join(SERVICE_DIR, "service.js"),
    output: {
      file: OUT_DIR ? path.join(OUT_DIR, "service.js") : path.join(ROOT_DIR, "dist", "service.js"),
      format: "cjs",
      sourcemap: SOURCEMAP_MODE,
    },
    onwarn,
    plugins: makePlugins(),
  },
  standalone: {
    _axotubeTarget: "service:standalone",
    input: path.join(SERVICE_DIR, "standalone.js"),
    output: {
      file: OUT_DIR ? path.join(OUT_DIR, "core.js") : path.join(ROOT_DIR, "standalone", "service", "dist", "core.js"),
      format: "cjs",
      sourcemap: SOURCEMAP_MODE,
    },
    onwarn,
    plugins: makePlugins(),
  },
  webos: {
    _axotubeTarget: "service:webos",
    input: path.join(ROOT_DIR, "webos", "service", "index.js"),
    external: ["webos-service"],
    output: {
      file: OUT_DIR ? path.join(OUT_DIR, "webos-service.js") : path.join(ROOT_DIR, "webos", "dist-service", "index.js"),
      format: "cjs",
      sourcemap: SOURCEMAP_MODE,
    },
    onwarn,
    plugins: makePlugins(),
  },
};

const rawTarget = String(process.env.AXOTUBE_SERVICE_TARGET || "").trim();
let selected;
if (rawTarget) {
  selected = rawTarget
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((k) => Boolean(bundles[k]))
    .map((k) => bundles[k]);
} else {
  selected = [bundles.service, bundles.standalone, bundles.webos];
}

export default selected;
