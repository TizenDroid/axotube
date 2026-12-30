// Turns settings-manifest.json and the pages in service/web/ into generated schema,
// UI metadata, concatenated config.js, and ES5 modules that the service and TV UI load.
//
// settings-manifest.json is the single source of truth:
//   - config-schema.json                           is generated from settings-manifest.json
//   - service/web/config-ui.json                   is generated from settings-manifest.json
//   - service/web/config.js                        is concatenated from service/web/config/*.js
//   - mods/ui/settings/manifestSettings.generated.js is generated from settings-manifest.json
//   - service/webConfigPage.js                     embeds the generated schema and SRI hashes
//   - service/diagnosticsPage.js                   is generated from service/web/diagnostics.html
//
// Each page becomes an array of JSON string literals, joined with newlines, so the
// generated file uses no template literals and parses on old engines.
//
//   node scripts/build-web-pages.cjs           write all generated files
//   node scripts/build-web-pages.cjs --check   exit 1 if any generated file is out of date
//
// AXOTUBE_WEB_ASSET_BASE overrides the asset base URL (local testing only).
// Edit settings-manifest.json and the sources in service/web/, never the generated files.
"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const WEB = path.join(ROOT, "service", "web");
const CONFIG_DIR = path.join(WEB, "config");
const REPO = "TizenDroid/axotube";
const MANIFEST_PATH = path.join(ROOT, "settings-manifest.json");
if (!process.argv.includes("--check")) {
  const { assemble } = require("./assemble-settings.cjs");
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(assemble(), null, 2) + "\n", "utf8");
}
const TV_SETTINGS_OUT = "mods/ui/settings/manifestSettings.generated.js";

const CONFIG_MODULES = ["state.js", "api.js", "actions.js", "render.js"];

const PAGES = [
  { source: "service/web/config.html", out: "service/webConfigPage.js", name: "webConfigPage", schema: true, assets: true },
  { source: "service/web/diagnostics.html", out: "service/diagnosticsPage.js", name: "diagnosticsPage", schema: false, assets: false },
];

// Files the Web Config shell loads from the release. Each gets an integrity hash.
const ASSETS = [
  { file: "config.css", placeholder: "__SRI_CSS__" },
  { file: "config.js", placeholder: "__SRI_JS__" },
  { file: "config-ui.json", placeholder: "__SRI_UI__" },
];

function buildConfigJs() {
  const parts = CONFIG_MODULES.map(function (name) {
    const body = fs.readFileSync(path.join(CONFIG_DIR, name), "utf8").replace(/\r\n/g, "\n").trimEnd();
    return "  // === " + name + " ===\n" + body.split("\n").map(function (line) {
      return line ? "  " + line : "";
    }).join("\n");
  });
  return [
    "/* axotube Config application. Generated from service/web/config/ by scripts/build-web-pages.cjs.",
    " * ES5 on purpose: it runs in the phone and desktop browsers this page is opened in,",
    " * including older WebViews. Edit files in service/web/config/, not this file. */",
    "(function () {",
    '  "use strict";',
    "",
    parts.join("\n\n"),
    "})();",
    "",
  ].join("\n");
}

function loadManifest() {
  return JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
}

function generateConfigSchema(manifest) {
  const defaults = {};
  const ranges = {};
  const enums = {};
  for (const key of Object.keys(manifest.settings)) {
    const s = manifest.settings[key];
    defaults[key] = s.default;
    if (typeof s.min === "number" && typeof s.max === "number") {
      ranges[key] = [s.min, s.max];
    }
    if (Array.isArray(s.enum)) {
      enums[key] = s.enum.slice();
    }
  }
  return {
    defaults: defaults,
    ranges: ranges,
    enums: enums,
    themePresetColors: manifest.themePresetColors || {},
  };
}

function generateConfigUi(manifest) {
  const settings = {};
  for (const key of Object.keys(manifest.settings)) {
    const s = manifest.settings[key];
    const entry = {
      label: s.label,
      description: s.description,
      section: s.section,
      group: s.group,
      order: s.order,
      control: s.control,
    };
    if (s.segmentType !== undefined) entry.segmentType = s.segmentType;
    if (s.unit !== undefined) entry.unit = s.unit;
    if (s.scale !== undefined) entry.scale = s.scale;
    if (s.step !== undefined) entry.step = s.step;
    if (s.advanced !== undefined) entry.advanced = s.advanced;
    if (s.tier !== undefined) entry.tier = s.tier;
    if (s.options !== undefined) entry.options = s.options;
    if (s.optionAliases !== undefined) entry.optionAliases = s.optionAliases;
    if (s.optionsHiddenBy !== undefined) entry.optionsHiddenBy = s.optionsHiddenBy;
    if (s.optionsFromTv !== undefined) entry.optionsFromTv = s.optionsFromTv;
    if (s.placeholder !== undefined) entry.placeholder = s.placeholder;
    if (s.format !== undefined) entry.format = s.format;
    if (s.hiddenReason !== undefined) entry.hiddenReason = s.hiddenReason;
    if (s.dependencies !== undefined) entry.dependencies = s.dependencies;
    else if (s.dependsOn !== undefined) entry.dependencies = s.dependsOn;
    if (s.searchAliases !== undefined) entry.searchAliases = s.searchAliases;
    if (Array.isArray(s.platforms)) entry.platforms = s.platforms.slice();
    settings[key] = entry;
  }
  return {
    sections: manifest.sections,
    settings: settings,
  };
}

function tvSettingType(s) {
  if (s.control === "select" || Array.isArray(s.enum)) return "enum";
  if (s.type === "number" || s.control === "range") return "number";
  if (s.type === "boolean") return "boolean";
  return "string";
}

function orderedOptions(s) {
  const out = {};
  const opts = s.options && typeof s.options === "object" ? s.options : {};
  if (Array.isArray(s.enum)) {
    for (const val of s.enum) {
      const k = String(val);
      out[k] = Object.prototype.hasOwnProperty.call(opts, k) ? opts[k] : k;
    }
  }
  for (const k of Object.keys(opts)) {
    if (!Object.prototype.hasOwnProperty.call(out, k)) {
      out[k] = opts[k];
    }
  }
  return out;
}

function generateTvSettingsData(manifest) {
  const sectionOrder = {};
  const sections = (manifest.sections || []).map((sec, idx) => {
    sectionOrder[sec.id] = idx;
    const out = { id: sec.id, label: sec.label };
    if (sec.description) out.description = sec.description;
    return out;
  });

  const keys = Object.keys(manifest.settings || {}).filter((key) => {
    const s = manifest.settings[key];
    return s && !s.hidden && s.control !== "hidden";
  });

  keys.sort((a, b) => {
    const sa = manifest.settings[a];
    const sb = manifest.settings[b];
    const secDiff = (sectionOrder[sa.section] ?? 999) - (sectionOrder[sb.section] ?? 999);
    if (secDiff !== 0) return secDiff;
    const ordA = typeof sa.order === "number" ? sa.order : 999;
    const ordB = typeof sb.order === "number" ? sb.order : 999;
    if (ordA !== ordB) return ordA - ordB;
    return a < b ? -1 : a > b ? 1 : 0;
  });

  const settings = keys.map((key) => {
    const s = manifest.settings[key];
    const type = tvSettingType(s);
    const entry = {
      key: key,
      section: s.section,
      type: type,
      label: s.label,
      labelKey: s.labelKey || ("settingsManifest." + key + ".label"),
    };
    if (s.description) {
      entry.description = s.description;
      entry.descriptionKey = s.descriptionKey || ("settingsManifest." + key + ".description");
    }
    if (s.icon) entry.icon = s.icon;
    if (s.type === "array" && s.options) entry.options = s.options;
    if (type === "enum") {
      entry.options = orderedOptions(s);
    }
    if (type === "number") {
      if (typeof s.min === "number") entry.min = s.min;
      if (typeof s.max === "number") entry.max = s.max;
      if (typeof s.step === "number") entry.step = s.step;
      if (s.unit !== undefined) entry.unit = s.unit;
      if (typeof s.scale === "number") entry.scale = s.scale;
    }
    if (s.tier === "simple") entry.tier = "simple";
    if (Array.isArray(s.platforms) && s.platforms.length) entry.platforms = s.platforms.slice();
    if (s.requiresCapability) entry.requiresCapability = s.requiresCapability;
    const deps = Array.isArray(s.dependsOn) && s.dependsOn.length
      ? s.dependsOn
      : Array.isArray(s.dependencies) && s.dependencies.length
        ? s.dependencies
        : null;
    if (deps) entry.dependsOn = deps;
    if (s.control && s.control !== "switch" && s.control !== "select" && s.control !== "range") {
      entry.control = s.control;
    }
    return entry;
  });

  return {
    sections: sections,
    settings: settings,
    themePresetColors: manifest.themePresetColors || {},
  };
}

function escapeEs5Json(obj) {
  return JSON.stringify(obj)
    .split(String.fromCharCode(0x2028)).join("\\u2028")
    .split(String.fromCharCode(0x2029)).join("\\u2029");
}

function generateTvSettingsModule(manifest) {
  const data = generateTvSettingsData(manifest);
  return [
    "// Generated from settings-manifest.json by scripts/build-web-pages.cjs. Edit settings-manifest.json, not this file.",
    "export var MANIFEST_SECTIONS = " + escapeEs5Json(data.sections) + ";",
    "export var MANIFEST_SETTINGS = " + escapeEs5Json(data.settings) + ";",
    "export var MANIFEST_THEME_COLORS = " + escapeEs5Json(data.themePresetColors) + ";",
    "",
  ].join("\n");
}

// A JS string literal that is valid ES5: U+2028 and U+2029 are escaped.
function literal(text) {
  return JSON.stringify(text).split(String.fromCharCode(0x2028)).join("\\u2028").split(String.fromCharCode(0x2029)).join("\\u2029");
}

function assetBase() {
  if (process.env.AXOTUBE_WEB_ASSET_BASE) return process.env.AXOTUBE_WEB_ASSET_BASE.replace(/\/+$/, "");
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
  return "https://cdn.jsdelivr.net/gh/" + REPO + "@v" + version + "/service/web";
}

function integrityFromText(text) {
  const normalized = text.replace(/\r\n/g, "\n");
  const digest = crypto.createHash("sha384").update(normalized, "utf8").digest("base64");
  return "sha384-" + digest;
}

// The hash covers the bytes jsDelivr serves from the release tag, which are the git
// blob (LF, because the repo sets text=auto). A Windows checkout holds CRLF copies,
// and hashing those gave pins that no served file matches: the Config page refused
// its own stylesheet and script in v1.42.1.
function integrity(file, overrides) {
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, file)) {
    return integrityFromText(overrides[file]);
  }
  const text = fs.readFileSync(path.join(WEB, file), "utf8");
  return integrityFromText(text);
}

function render(page, opts) {
  const options = opts || {};
  // Line endings are normalised here, as for the other sources, so the output is the same on
  // every OS. Without this a Windows checkout embeds literal carriage returns in the pages.
  let html = fs.readFileSync(path.join(ROOT, page.source), "utf8").replace(/\r\n/g, "\n");
  if (page.schema) {
    const schemaObj = options.schemaObj || generateConfigSchema(loadManifest());
    const schema = JSON.stringify(schemaObj).replace(/</g, "\\u003c");
    html = html.split("__SCHEMA__").join(schema);
  }
  if (page.assets) {
    html = html.split("__ASSET_BASE__").join(assetBase());
    for (const asset of ASSETS) {
      html = html.split(asset.placeholder).join(integrity(asset.file, options.assetOverrides));
    }
  }
  for (const token of ["__SCHEMA__", "__ASSET_BASE__", "__SRI_"]) {
    if (html.indexOf(token) !== -1) throw new Error(page.source + ": unreplaced " + token);
  }
  const lines = html.split("\n").map((line) => "  " + literal(line));
  return [
    '"use strict";',
    "// Generated from " + page.source + " by scripts/build-web-pages.cjs. Edit the source, not this file.",
    "module.exports." + page.name + " = [",
    lines.join(",\n"),
    '].join("\\n");',
    "",
  ].join("\n");
}

function main() {
  const check = process.argv.indexOf("--check") !== -1;
  let stale = false;

  const manifest = loadManifest();
  const schemaObj = generateConfigSchema(manifest);
  const uiObj = generateConfigUi(manifest);
  const schemaText = JSON.stringify(schemaObj, null, 2) + "\n";
  const uiText = JSON.stringify(uiObj, null, 2) + "\n";
  const configJsText = buildConfigJs();
  const tvSettingsText = generateTvSettingsModule(manifest);

  const generatedFiles = [
    { rel: "config-schema.json", text: schemaText },
    { rel: "service/web/config-ui.json", text: uiText },
    { rel: "service/web/config.js", text: configJsText },
    { rel: TV_SETTINGS_OUT, text: tvSettingsText },
  ];

  for (const gen of generatedFiles) {
    const target = path.join(ROOT, gen.rel);
    const current = fs.existsSync(target) ? fs.readFileSync(target, "utf8").replace(/\r\n/g, "\n") : "";
    if (check) {
      if (current !== gen.text) {
        console.error("stale: " + gen.rel + " (run node scripts/build-web-pages.cjs)");
        stale = true;
      }
    } else {
      fs.writeFileSync(target, gen.text, "utf8");
      console.log("wrote " + gen.rel);
    }
  }

  const assetOverrides = { "config-ui.json": uiText, "config.js": configJsText };

  for (const page of PAGES) {
    const text = render(page, { schemaObj: schemaObj, assetOverrides: assetOverrides });
    const target = path.join(ROOT, page.out);
    const current = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : "";
    if (check) {
      if (current !== text) {
        console.error("stale: " + page.out + " (run node scripts/build-web-pages.cjs)");
        stale = true;
      }
    } else {
      fs.writeFileSync(target, text, "utf8");
      console.log("wrote " + page.out);
    }
  }
  if (stale) process.exit(1);
}

module.exports = {
  render: render,
  PAGES: PAGES,
  ASSETS: ASSETS,
  CONFIG_MODULES: CONFIG_MODULES,
  TV_SETTINGS_OUT: TV_SETTINGS_OUT,
  buildConfigJs: buildConfigJs,
  assetBase: assetBase,
  integrity: integrity,
  loadManifest: loadManifest,
  generateConfigSchema: generateConfigSchema,
  generateConfigUi: generateConfigUi,
  generateTvSettingsData: generateTvSettingsData,
  generateTvSettingsModule: generateTvSettingsModule,
};

if (require.main === module) main();
