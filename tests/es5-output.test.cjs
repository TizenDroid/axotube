// The shipped bundles must be strict ES5 syntax, since the Tizen 4 engine
// rejects anything newer. Parsed with acorn at ecmaVersion 5, so any arrow
// function, let/const, class, template literal or generator left in the
// output fails here. Run `npm run build` first.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const acorn = require(path.join(ROOT, "mods", "node_modules", "acorn"));

const ES5_BUNDLES = [
  "dist/userScript.js",
  "dist/userScript.legacy.js",
  "dist/early.js",
  "dist/service.js",
  "standalone/service/dist/core.js",
  "webos/dist-service/index.js",
];

const CHUNKS_DIR = path.join(ROOT, "dist", "chunks");
if (fs.existsSync(CHUNKS_DIR)) {
  for (const name of fs.readdirSync(CHUNKS_DIR).sort()) {
    if (name.endsWith(".js")) {
      ES5_BUNDLES.push(path.join("dist", "chunks", name));
    }
  }
}

for (const file of ES5_BUNDLES) {
  test(`${file} parses as ES5`, () => {
    const src = fs.readFileSync(path.join(ROOT, file), "utf8");
    assert.doesNotThrow(() => acorn.parse(src, { ecmaVersion: 5 }));
  });
}

test("dist/userScript.modern.js parses as ES2020", () => {
  const src = fs.readFileSync(path.join(ROOT, "dist/userScript.modern.js"), "utf8");
  assert.doesNotThrow(() => acorn.parse(src, { ecmaVersion: 2020 }));
});
