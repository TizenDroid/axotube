#!/usr/bin/env node
"use strict";

var childProcess = require("child_process");
var fs = require("fs");
var path = require("path");

var ROOT = path.resolve(__dirname, "..");

var DEV_ENDPOINT_PATTERNS = [
  { label: "localhost:3000", re: /localhost:3000\b/i },
  { label: "127.0.0.1:3000", re: /127\.0\.0\.1:3000\b/i },
  { label: "localhost:5173", re: /localhost:5173\b/i },
  { label: "127.0.0.1:5173", re: /127\.0\.0\.1:5173\b/i },
  { label: "ngrok", re: /ngrok(?:-free)?\.(?:io|app|dev)/i },
  { label: "trycloudflare", re: /trycloudflare\.com/i }
];

function walkDir(dir, baseDir, out) {
  var entries = fs.readdirSync(dir, { withFileTypes: true });
  for (var i = 0; i < entries.length; i++) {
    var entry = entries[i];
    var full = path.join(dir, entry.name);
    var rel = path.relative(baseDir, full).split(path.sep).join("/");
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      walkDir(full, baseDir, out);
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

function readZipEntries(wgtPath) {
  var pyScript = [
    "import json, sys, zipfile",
    "p = sys.argv[1]",
    "with zipfile.ZipFile(p, 'r') as zf:",
    "    names = zf.namelist()",
    "    contents = {}",
    "    for n in names:",
    "        lower = n.lower()",
    "        if lower == 'config.xml' or lower.endswith('.html') or lower.endswith('.js') or lower.endswith('.json'):",
    "            try:",
    "                contents[n] = zf.read(n).decode('utf-8', errors='replace')",
    "            except Exception:",
    "                pass",
    "    print(json.dumps({'names': names, 'contents': contents}))"
  ].join("\n");

  var stdout = childProcess.execFileSync("python3", ["-c", pyScript, wgtPath], {
    maxBuffer: 64 * 1024 * 1024,
    encoding: "utf8"
  });
  return JSON.parse(stdout);
}

function readDirEntries(dirPath) {
  var names = walkDir(dirPath, dirPath, []);
  var contents = {};
  for (var i = 0; i < names.length; i++) {
    var name = names[i];
    var lower = name.toLowerCase();
    if (
      lower === "config.xml" ||
      lower.endsWith(".html") ||
      lower.endsWith(".js") ||
      lower.endsWith(".json")
    ) {
      try {
        contents[name] = fs.readFileSync(path.join(dirPath, name), "utf8");
      } catch (e) {}
    }
  }
  return { names: names, contents: contents };
}

function checkXmlCommentsForDoubleHyphen(xml) {
  var issues = [];
  var re = /<!--([\s\S]*?)-->/g;
  var match;
  while ((match = re.exec(xml)) !== null) {
    if (match[1].indexOf("--") !== -1 || /-$/.test(match[1])) {
      var line = xml.slice(0, match.index).split(/\r?\n/).length;
      issues.push("config.xml:" + line + " contains '--' inside XML comment (causes Samsung Load archive info fail)");
    }
  }
  var stripped = xml.replace(/<!--[\s\S]*?-->/g, "");
  if (stripped.indexOf("<!--") !== -1) {
    issues.push("config.xml contains an unclosed XML comment");
  }
  return issues;
}

function auditTarget(targetPath, opts) {
  var o = opts || {};
  var errors = [];
  var warnings = [];
  var isDir = false;

  if (!fs.existsSync(targetPath)) {
    return {
      ok: false,
      target: targetPath,
      errors: ["Target does not exist: " + targetPath],
      warnings: []
    };
  }

  var stat = fs.statSync(targetPath);
  isDir = stat.isDirectory();
  var pkgData;
  try {
    pkgData = isDir ? readDirEntries(targetPath) : readZipEntries(targetPath);
  } catch (err) {
    return {
      ok: false,
      target: targetPath,
      errors: ["Failed to read target " + targetPath + ": " + err.message],
      warnings: []
    };
  }

  var nameSet = {};
  for (var i = 0; i < pkgData.names.length; i++) {
    nameSet[pkgData.names[i].replace(/^\.\//, "")] = true;
  }

  // (d) Required entries
  var required = ["config.xml", "index.html"];
  for (var r = 0; r < required.length; r++) {
    if (!nameSet[required[r]]) {
      errors.push("Missing required entry: " + required[r]);
    }
  }

  var configXml = pkgData.contents["config.xml"] || pkgData.contents["./config.xml"] || "";
  if (configXml) {
    // (a) No '--' inside XML comments
    var commentIssues = checkXmlCommentsForDoubleHyphen(configXml);
    for (var c = 0; c < commentIssues.length; c++) {
      errors.push(commentIssues[c]);
    }

    // (b) No use.game.mode="true"
    if (
      /use\.game\.mode["']?\s*=\s*["']?true/i.test(configXml) ||
      /key\s*=\s*["'][^"']*use\.game\.mode["'][^>]*value\s*=\s*["']true["']/i.test(configXml) ||
      /value\s*=\s*["']true["'][^>]*key\s*=\s*["'][^"']*use\.game\.mode["']/i.test(configXml)
    ) {
      errors.push("config.xml enables use.game.mode=\"true\" (causes Tizen 5.0 <video> networkState=0 hang)");
    }

    // (e) Version parity with package.json
    var pkgJsonPath = o.packageJsonPath || path.join(ROOT, "package.json");
    if (fs.existsSync(pkgJsonPath)) {
      try {
        var pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
        var widgetVerMatch = configXml.match(/<widget\b[^>]*\bversion\s*=\s*["']([^"']+)["']/i);
        if (!widgetVerMatch) {
          errors.push("config.xml <widget> element is missing version attribute");
        } else if (pkgJson.version && widgetVerMatch[1] !== pkgJson.version) {
          errors.push(
            "Version mismatch: config.xml has " + widgetVerMatch[1] +
            ", package.json has " + pkgJson.version
          );
        }
      } catch (err) {
        errors.push("Failed to parse package.json: " + err.message);
      }
    }
  }

  // (c) No dev endpoints & (f) Port consistency (8080/8081)
  var contentKeys = Object.keys(pkgData.contents);
  var foundPort8080 = [];
  var foundPort8081 = false;
  for (var k = 0; k < contentKeys.length; k++) {
    var relName = contentKeys[k];
    var lowerName = relName.toLowerCase();
    if (!lowerName.endsWith(".html") && !lowerName.endsWith(".js")) continue;
    if (/(?:^|\/)node_modules\//.test(lowerName)) continue;
    var text = pkgData.contents[relName] || "";

    for (var d = 0; d < DEV_ENDPOINT_PATTERNS.length; d++) {
      var pat = DEV_ENDPOINT_PATTERNS[d];
      if (pat.re.test(text)) {
        errors.push(relName + " contains forbidden dev endpoint matching " + pat.label);
      }
    }

    if (/(?:127\.0\.0\.1|localhost):8081\b/.test(text)) {
      foundPort8081 = true;
    }
    if (/(?:127\.0\.0\.1|localhost):8080\b/.test(text)) {
      foundPort8080.push(relName);
    }
  }

  if (foundPort8080.length > 0 && foundPort8081) {
    errors.push(
      "Port inconsistency: found both 8080 and 8081 proxy URLs (8080 in: " +
      foundPort8080.join(", ") + ")"
    );
  } else if (foundPort8080.length > 0) {
    warnings.push(
      "Found localhost/127.0.0.1:8080 in: " + foundPort8080.join(", ") +
      " (expected AxoTube proxy port 8081)"
    );
  }

  return {
    ok: errors.length === 0,
    target: targetPath,
    entryCount: pkgData.names.length,
    errors: errors,
    warnings: warnings
  };
}

function main() {
  var args = process.argv.slice(2);
  var target = null;
  for (var i = 0; i < args.length; i++) {
    if (args[i] === "--dir") {
      target = args[i + 1] ? path.resolve(args[i + 1]) : path.join(ROOT, "standalone");
      i += 1;
    } else if (!args[i].startsWith("-")) {
      target = path.resolve(args[i]);
    }
  }
  if (!target) {
    target = path.join(ROOT, "standalone");
  }

  var result = auditTarget(target);
  for (var w = 0; w < result.warnings.length; w++) {
    console.warn("[audit-wgt] WARN " + result.warnings[w]);
  }
  if (!result.ok) {
    for (var e = 0; e < result.errors.length; e++) {
      console.error("[audit-wgt] FAIL " + result.errors[e]);
    }
    console.error("[audit-wgt] FAILED (" + result.errors.length + " error(s)) for " + result.target);
    process.exit(1);
  }
  console.log("[audit-wgt] PASS (" + result.entryCount + " entries audited) for " + result.target);
  process.exit(0);
}

if (require.main === module) {
  main();
}

module.exports = {
  auditTarget: auditTarget,
  checkXmlCommentsForDoubleHyphen: checkXmlCommentsForDoubleHyphen
};
