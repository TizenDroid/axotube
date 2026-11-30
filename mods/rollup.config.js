import { string } from "rollup-plugin-string";
import terser from "@rollup/plugin-terser";
import getBabelOutputPlugin from "@rollup/plugin-babel";
import { nodeResolve } from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";
import json from "@rollup/plugin-json";
import replace from "@rollup/plugin-replace";
import { readFileSync, copyFileSync, mkdirSync } from "fs";
import path from "path";

// Read the version from the root package.json so it's baked into the bundle
// at build time (shown in the welcome toast). mods/package.json has its own
// version, so we explicitly read the project root one. The build runs from
// the mods/ directory, so the root package.json is one level up.
const rootPackage = JSON.parse(readFileSync(`${process.cwd()}/../package.json`, "utf8"));
const AXOTUBE_VERSION = String(rootPackage.version);

const VALID_PLATFORMS = ["all", "tizen", "android", "webos"];
const rawPlatform = String(process.env.AXOTUBE_PLATFORM || "all").toLowerCase().trim();
if (VALID_PLATFORMS.indexOf(rawPlatform) === -1) {
  throw new Error(
    `Invalid AXOTUBE_PLATFORM="${rawPlatform}". Expected one of: ${VALID_PLATFORMS.join(", ")}`,
  );
}
const AXOTUBE_PLATFORM = rawPlatform;
const OUT_DIR = process.env.AXOTUBE_OUT_DIR
  ? path.resolve(process.cwd(), process.env.AXOTUBE_OUT_DIR)
  : AXOTUBE_PLATFORM === "all"
    ? path.resolve(process.cwd(), "../dist")
    : path.resolve(process.cwd(), `../dist/platforms/${AXOTUBE_PLATFORM}`);

mkdirSync(OUT_DIR, { recursive: true });

// Compile-time platform tree-shaking plugin: when targeting a single platform
// ("tizen", "android", or "webos"), replace imports of the other two platform
// entrypoints with an empty virtual module so Rollup completely drops them
// (including all of their transitive dependencies like Luna, MagicRemote,
// Tizen powerAndTuning, AndroidBridge/MediaSession, etc.).
function platformTreeShakePlugin(targetPlatform) {
  const excluded = [];
  if (targetPlatform !== "all") {
    if (targetPlatform !== "tizen") excluded.push("tizen");
    if (targetPlatform !== "webos") excluded.push("webos");
    if (targetPlatform !== "android") excluded.push("android");
  }
  const VIRTUAL_EMPTY = "\0axotube-pruned-platform";
  return {
    name: "axotube-platform-tree-shake",
    resolveId(source, importer) {
      if (!excluded.length || !importer) return null;
      const normalizedImporter = importer.replace(/\\/g, "/");
      if (!normalizedImporter.endsWith("/platforms/index.js")) return null;
      for (let i = 0; i < excluded.length; i++) {
        const plat = excluded[i];
        if (source === `./${plat}/index.js` || source === `./${plat}`) {
          return VIRTUAL_EMPTY;
        }
      }
      return null;
    },
    load(id) {
      if (id === VIRTUAL_EMPTY) {
        return "export default null;\n";
      }
      return null;
    },
  };
}

const makePreReplacePlugin = () =>
  replace({
    preventAssignment: true,
    values: {
      __AXOTUBE_PLATFORM__: JSON.stringify(AXOTUBE_PLATFORM),
    },
  });

const makeBasePlugins = () => [
  platformTreeShakePlugin(AXOTUBE_PLATFORM),
  makePreReplacePlugin(),
  json(),
  string({
    include: "**/*.css",
  }),
  nodeResolve({
    browser: true,
    preferBuiltins: false,
  }),
  commonjs({
    // Include node_modules, browser mods, and the cross-runtime config policy.
    include: [/node_modules/, /mods/, /shared\/configPolicy\.js$/],
    transformMixedEsModules: true,
  }),
];

const makePostReplacePlugin = () =>
  replace({
    preventAssignment: true,
    "\uFFFF": "\\ufffd",
    __AXOTUBE_VERSION__: AXOTUBE_VERSION,
  });

const makeLegacyPlugins = (extraPlugins = []) => [
  ...makeBasePlugins(),
  getBabelOutputPlugin({
    babelHelpers: "bundled",
    presets: [
      [
        "@babel/preset-env",
        {
          // Target Tizen 4 (N5470) / Chromium 47. forceAllTransforms
          // is required: Chrome 47 already supports arrow functions, so
          // without it Babel left them (and other ES2015 syntax) in the
          // bundle. The ES5 check in tests/es5-output.test.cjs enforces this.
          forceAllTransforms: true,
          targets: {
            browsers: ["Chrome 47"],
          },
          modules: false,
          include: [
            "@babel/plugin-transform-async-to-generator",
            "@babel/plugin-transform-class-properties",
            "@babel/plugin-transform-for-of",
            "@babel/plugin-transform-object-rest-spread",
          ],
        },
      ],
    ],
    plugins: [
      "@babel/plugin-transform-optional-chaining",
      "@babel/plugin-transform-nullish-coalescing-operator",
      "@babel/plugin-transform-logical-assignment-operators",
      "@babel/plugin-transform-numeric-separator",
    ],
  }),
  terser({
    ecma: 5, // Output ES5 for maximum Tizen 4 compatibility
    mangle: {
      reserved: ["h5vcc", "_yttv", "localStorage"],
    },
    compress: {
      passes: 2,
    },
  }),
  makePostReplacePlugin(),
  ...extraPlugins,
];

const makeModernPlugins = () => [
  ...makeBasePlugins(),
  getBabelOutputPlugin({
    babelHelpers: "bundled",
    presets: [
      [
        "@babel/preset-env",
        {
          // Target ES2020 (Chromium 88+): keep ES2015-ES2020 syntax native,
          // only downlevel ES2022+ features like #private fields so acorn ecmaVersion: 2020 passes.
          targets: {
            browsers: ["Chrome 80"],
          },
          modules: false,
        },
      ],
    ],
    plugins: [
      "@babel/plugin-transform-class-properties",
    ],
  }),
  terser({
    ecma: 2020, // Modern ES2020 output for Chromium 88+
    mangle: {
      reserved: ["h5vcc", "_yttv", "localStorage"],
    },
    compress: {
      passes: 2,
    },
  }),
  makePostReplacePlugin(),
];

function copyLegacyToCompat() {
  return {
    name: "copy-legacy-to-compat",
    writeBundle() {
      copyFileSync(path.join(OUT_DIR, "userScript.legacy.js"), path.join(OUT_DIR, "userScript.js"));
    },
  };
}

// Dual-target bundles:
//   - userScript.legacy.js (ES5 + polyfills, Chromium 38-87)
//   - userScript.js        (byte-identical copy of legacy for backward compatibility)
//   - userScript.modern.js (ES2020, zero legacy polyfills, Chromium 88+)
//   - early.js             (ES5, injected at the start of <head>)
export default [
  {
    input: "entry.legacy.js",
    output: { file: path.join(OUT_DIR, "userScript.legacy.js"), format: "iife" },
    plugins: makeLegacyPlugins([copyLegacyToCompat()]),
  },
  {
    input: "entry.modern.js",
    output: { file: path.join(OUT_DIR, "userScript.modern.js"), format: "iife" },
    plugins: makeModernPlugins(),
  },
  {
    input: "early.js",
    output: {
      file:
        AXOTUBE_PLATFORM === "all" && !process.env.AXOTUBE_OUT_DIR
          ? "../dist/early.js"
          : path.join(OUT_DIR, "early.js"),
      format: "iife",
    },
    plugins: makeLegacyPlugins(),
  },
];
