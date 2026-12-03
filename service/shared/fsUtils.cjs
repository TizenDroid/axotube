// Shared Node 4-safe filesystem helpers for AxoTube service & loader.
"use strict";

var fs = require("fs");
var path = require("path");

// Node 4 has no fs.mkdirSync(dir, { recursive: true }).
function mkdirp(dir) {
  if (!dir || fs.existsSync(dir)) return;
  var parent = path.dirname(dir);
  if (parent && parent !== dir) mkdirp(parent);
  fs.mkdirSync(dir);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    return null;
  }
}

module.exports = {
  mkdirp: mkdirp,
  readJson: readJson,
};
