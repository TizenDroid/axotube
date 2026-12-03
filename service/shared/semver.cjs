// Shared Node 4-safe semver comparison helper (major.minor.patch).
"use strict";

function compareSemver(a, b) {
  var pa = String(a || "0").split("-")[0].split(".");
  var pb = String(b || "0").split("-")[0].split(".");
  for (var i = 0; i < 3; i++) {
    var x = parseInt(pa[i] || "0", 10) || 0;
    var y = parseInt(pb[i] || "0", 10) || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

module.exports = {
  compareSemver: compareSemver,
};
