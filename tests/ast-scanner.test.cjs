"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const acorn = require(path.join(ROOT, "mods", "node_modules", "acorn"));

function loadExtractAssignedFunctions() {
  const src = fs.readFileSync(path.join(ROOT, "mods", "utils", "ASTParser.js"), "utf8");
  const cjsSrc = src.replace(/\bexport\s+function\s+extractAssignedFunctions\b/, "function extractAssignedFunctions") +
    "\nmodule.exports = { extractAssignedFunctions: extractAssignedFunctions };\n";
  const sandbox = { module: { exports: {} }, exports: {} };
  vm.runInNewContext(cjsSrc, sandbox, { filename: "mods/utils/ASTParser.js" });
  return { extractAssignedFunctions: sandbox.module.exports.extractAssignedFunctions, rawSrc: src, cjsSrc };
}

const { extractAssignedFunctions, rawSrc, cjsSrc } = loadExtractAssignedFunctions();

test("ASTParser.js is strict ES5, zero-dependency, and contains no em-dashes", () => {
  assert.equal(rawSrc.includes("esprima"), false, "no esprima import");
  assert.equal(rawSrc.includes("estraverse"), false, "no estraverse import");
  assert.equal(rawSrc.includes("\u2014"), false, "no em-dashes");
  assert.doesNotThrow(() => {
    acorn.parse(cjsSrc, { ecmaVersion: 5 });
  }, "ASTParser.js body must parse as strict ES5");
});

test("extracts basic function expression assignment on this", () => {
  const code = 'function Y() { this.foo = function() { return "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS"; }; }';
  const res = extractAssignedFunctions(code);
  assert.equal(res.length, 1);
  assert.equal(res[0].left, "this.foo");
  assert.equal(res[0].rhs, 'function() { return "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS"; }');
  assert.equal(res[0].returned, res[0].rhs);
});

test("extracts ES6 class constructor assignments and arrow functions (block and concise)", () => {
  const code = `
class YtlrPlayerActionsContainer {
  constructor(a, b = 1) {
    this.blockArrow = (x, y = 2) => {
      return "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS";
    };
    this.conciseArrow = x => x + 1;
    this.asyncArrow = async (z) => z * 2
    this.noSemiFn = function() { return 42 }
  }
}
`;
  const res = extractAssignedFunctions(code);
  const byLeft = Object.fromEntries(res.map((r) => [r.left, r]));

  assert.equal(Object.keys(byLeft).length, 4, "default params must not be treated as assignments");
  assert.ok(byLeft["this.blockArrow"].rhs.includes("TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS"));
  assert.equal(byLeft["this.blockArrow"].returned, byLeft["this.blockArrow"].rhs);

  assert.equal(byLeft["this.conciseArrow"].rhs, "x => x + 1");
  assert.equal(byLeft["this.conciseArrow"].returned, "x => x + 1");

  assert.equal(byLeft["this.asyncArrow"].rhs, "async (z) => z * 2");
  assert.equal(byLeft["this.asyncArrow"].returned, "async (z) => z * 2");

  assert.equal(byLeft["this.noSemiFn"].rhs, "function() { return 42 }");
  assert.equal(byLeft["this.noSemiFn"].returned, "function() { return 42 }");
});

test("extracts IIFEs and populates returned field with inner returned expression", () => {
  const code = `
function Y() {
  this.a = (function(cfg) {
    function helper() { return "inner-ignored"; }
    var x = 1;
    return function() { return cfg + "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS"; };
  })("ok:");

  this.b = (function() {
    return (v) => v + 1;
  })();

  this.c = function() {
    return function unparen() { return 99; };
  }();

  this.d = (() => {
    return () => "arrow-iife";
  })();
}
`;
  const res = extractAssignedFunctions(code);
  const byLeft = Object.fromEntries(res.map((r) => [r.left, r]));

  assert.equal(
    byLeft["this.a"].returned,
    'function() { return cfg + "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS"; }'
  );
  assert.equal(byLeft["this.b"].returned, "(v) => v + 1");
  assert.equal(byLeft["this.c"].returned, "function unparen() { return 99; }");
  assert.equal(byLeft["this.d"].returned, '() => "arrow-iife"');
});

test("handles strings, escaped quotes, template literals with interpolations, comments, and regex vs division", () => {
  const code = [
    "function Tricky() {",
    "  // comment with fake.a = function() { return 1; };",
    "  /* block comment with fake.b = () => { return 2; }; */",
    '  this.str = "a = 1; { } \\"fake.c = 3;\\" \\\\ still string";',
    "  this.sgl = 'x = 2; \\'fake.d = 4;\\' { }';",
    "  this.tpl = `hello ${this.nested = () => 'ok'} world = { } \\`not end\\``;",
    "  this.rx = function(s) {",
    "    var ratio = 10 / 2 / 5;",
    "    var re1 = /foo\\/[=};]+bar/gi;",
    "    if (ratio > 0) /test=1/.test(s);",
    '    return re1.test(s) ? "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS" : "";',
    "  };",
    "  var v1 = 1, v2 = function() {};",
    "  let l1 = () => 1;",
    "  const c1 = 3;",
    "}",
  ].join("\n");

  const res = extractAssignedFunctions(code);
  const lefts = res.map((r) => r.left);

  assert.equal(lefts.includes("fake.a"), false);
  assert.equal(lefts.includes("fake.b"), false);
  assert.equal(lefts.includes("fake.c"), false);
  assert.equal(lefts.includes("fake.d"), false);
  assert.equal(lefts.includes("v1"), false);
  assert.equal(lefts.includes("v2"), false);
  assert.equal(lefts.includes("l1"), false);
  assert.equal(lefts.includes("c1"), false);
  assert.equal(lefts.includes("ratio"), false);
  assert.equal(lefts.includes("re1"), false);

  const byLeft = Object.fromEntries(res.map((r) => [r.left, r]));
  assert.ok(byLeft["this.str"], "this.str extracted");
  assert.equal(byLeft["this.str"].returned, null);
  assert.ok(byLeft["this.sgl"], "this.sgl extracted");
  assert.ok(byLeft["this.tpl"], "this.tpl extracted");
  assert.ok(byLeft["this.nested"], "assignment inside template interpolation extracted");
  assert.equal(byLeft["this.nested"].rhs, "() => 'ok'");
  assert.equal(byLeft["this.nested"].returned, "() => 'ok'");
  assert.ok(byLeft["this.rx"], "this.rx extracted cleanly past division and regex");
  assert.ok(byLeft["this.rx"].rhs.includes("TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS"));
  assert.equal(byLeft["this.rx"].returned, byLeft["this.rx"].rhs);
});

test("matches all customUI.js patterns on realistic minified YouTube TV YtlrPlayerActionsContainer", () => {
  const minifiedCtor =
    'function YtlrPlayerActionsContainer(a){' +
    'this.props=a;' +
    'this.hA=function(){var b=[];b.push({type:"TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS"});return b};' +
    'this.pB=function(){return this.props.skipNextButton?this.props.skipPreviousButton:null};' +
    'this.nB=function(){return this.props.skipPreviousButton?this.props.skipNextButton:null};' +
    'this.eA=(function(k){return function(){return this.props.data.engagementActions||k}})([]);' +
    '}';

  const functions = extractAssignedFunctions(minifiedCtor);

  const settingActionGroup = functions
    .find((func) => func.rhs.includes("TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS"))
    ?.left?.split(".")[1];

  const previousButtonName = functions
    .find((func) => {
      if (!func.rhs.includes("skipNextButton")) return false;
      return func.rhs.indexOf("skipPreviousButton") > func.rhs.indexOf("skipNextButton");
    })
    ?.left?.split(".")[1];

  const nextButtonName = functions
    .find((func) => {
      if (!func.rhs.includes("skipPreviousButton")) return false;
      return func.rhs.indexOf("skipNextButton") > func.rhs.indexOf("skipPreviousButton");
    })
    ?.left?.split(".")[1];

  const engagementActionButton = functions
    .find((func) => func.rhs.includes("props.data.engagementActions"))
    ?.left?.split(".")[1];

  assert.equal(settingActionGroup, "hA");
  assert.equal(previousButtonName, "pB");
  assert.equal(nextButtonName, "nB");
  assert.equal(engagementActionButton, "eA");

  const eAEntry = functions.find((f) => f.left === "this.eA");
  assert.equal(eAEntry.returned, "function(){return this.props.data.engagementActions||k}");
});

test("handles ES6 class YtlrPlayerActionsContainer with customUI.js patterns", () => {
  const es6Class = `
class YtlrPlayerActionsContainer extends BaseContainer {
  constructor(props) {
    super(props);
    this.gS = () => [{ type: "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS" }];
    this.gP = () => (this.props.skipNextButton && this.props.skipPreviousButton);
    this.gN = () => (this.props.skipPreviousButton && this.props.skipNextButton);
    this.gE = () => this.props.data.engagementActions;
  }
}
`;
  const functions = extractAssignedFunctions(es6Class);

  const settingActionGroup = functions
    .find((func) => func.rhs.includes("TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS"))
    ?.left?.split(".")[1];
  const previousButtonName = functions
    .find((func) => func.rhs.includes("skipNextButton") && func.rhs.indexOf("skipPreviousButton") > func.rhs.indexOf("skipNextButton"))
    ?.left?.split(".")[1];
  const nextButtonName = functions
    .find((func) => func.rhs.includes("skipPreviousButton") && func.rhs.indexOf("skipNextButton") > func.rhs.indexOf("skipPreviousButton"))
    ?.left?.split(".")[1];
  const engagementActionButton = functions
    .find((func) => func.rhs.includes("props.data.engagementActions"))
    ?.left?.split(".")[1];

  assert.equal(settingActionGroup, "gS");
  assert.equal(previousButtonName, "gP");
  assert.equal(nextButtonName, "gN");
  assert.equal(engagementActionButton, "gE");
});

test("returns empty array for empty or non-string input", () => {
  assert.deepEqual(Array.from(extractAssignedFunctions("")), []);
  assert.deepEqual(Array.from(extractAssignedFunctions(null)), []);
  assert.deepEqual(Array.from(extractAssignedFunctions(undefined)), []);
});

test("ASTParser handles adversarial regex vs division, ASI after var, chained assignments, and malformed inputs", () => {
  const code = [
    "function Edge(obj, arr) {",
    "  var d1 = obj.return / 2;",
    "  var d2 = obj.if(1) / 2;",
    "  var d3 = arr[0] / 2;",
    "  var d4 = (1 + 2) / 3;",
    "  var a = 1",
    "  this.afterAsiVar = function() { return /re\\/esc\\\\/g; };",
    "  var x = this.chainedInVar = function() { return 7; };",
    "  this.chain1 = this.chain2 = function() { return 8; };",
    "}",
  ].join("\n");

  const res = extractAssignedFunctions(code);
  const byLeft = Object.fromEntries(res.map((r) => [r.left, r]));

  assert.equal(byLeft["this.afterAsiVar"].returned, "function() { return /re\\/esc\\\\/g; }");
  assert.equal(byLeft["this.chainedInVar"].returned, "function() { return 7; }");
  assert.equal(byLeft["this.chain1"].returned, null);
  assert.equal(byLeft["this.chain2"].returned, "function() { return 8; }");

  // Malformed / unterminated inputs must terminate cleanly without infinite loops or throwing
  const malformed = [
    'this.a = "unterminated\\',
    "this.b = /* unterminated comment",
    "this.c = `unterminated ${ 1 + ",
    "this.d = /unterminated\\",
    "this.e = ((([[[{{{",
    "=",
    "this.f =",
  ];
  for (const bad of malformed) {
    assert.doesNotThrow(() => {
      const out = extractAssignedFunctions(bad);
      assert.ok(Array.isArray(out));
    });
  }
});

test("legacyPolyfills.js fetch fallback is strict ES5 and handles Request, headers, clone, arrayBuffer, AbortSignal, and errors", async () => {
  const polySrc = fs.readFileSync(path.join(ROOT, "mods", "shared", "legacyPolyfills.js"), "utf8");
  assert.doesNotThrow(() => acorn.parse(polySrc, { ecmaVersion: 5, sourceType: "script" }));

  const polySandbox = { module: { exports: {} }, exports: {}, setTimeout, clearTimeout, JSON, TextEncoder, Uint8Array, ArrayBuffer, Promise, TypeError, Error, Object, Array, Number, String, Math, Date, RegExp, Map, Set, Symbol };
  vm.runInNewContext(polySrc, polySandbox, { filename: "mods/shared/legacyPolyfills.js" });
  const { installLegacyPolyfills } = polySandbox.module.exports;

  // 1. No-op when window.fetch is already present
  const existingFetch = () => {};
  const nativeWin = { fetch: existingFetch };
  const nativeReg = installLegacyPolyfills(nativeWin);
  assert.equal(nativeReg.fetch, "native");
  assert.equal(nativeWin.fetch, existingFetch);

  // 2. Full XHR mock tests
  const calls = [];
  class MockXHR {
    constructor() {
      this.headers = {};
      this.aborted = false;
      this.withCredentials = false;
      this.status = 200;
      this.statusText = "OK";
      this.responseURL = "";
      this.responseText = "";
      this._respHeaders = "Content-Type: application/json\r\nX-Custom-Header: hello\r\n";
      calls.push(this);
    }
    open(method, url) {
      this.method = method;
      this.url = url;
      this.responseURL = url;
    }
    setRequestHeader(k, v) {
      this.headers[k] = v;
    }
    getAllResponseHeaders() {
      return this._respHeaders;
    }
    getResponseHeader(name) {
      return name.toLowerCase() === "x-custom-header" ? "hello" : null;
    }
    abort() {
      this.aborted = true;
    }
    send(body) {
      this.sentBody = body;
      if (this.url.includes("/net-error")) {
        setTimeout(() => this.onerror && this.onerror(), 0);
      } else if (this.url.includes("/timeout")) {
        setTimeout(() => this.ontimeout && this.ontimeout(), 0);
      } else if (this.url.includes("/hang")) {
        // intentionally never completes unless aborted
      } else {
        this.responseText = '{"ok":true,"msg":"hi"}';
        setTimeout(() => this.onload && this.onload(), 0);
      }
    }
  }

  const win = { XMLHttpRequest: MockXHR };
  const reg = installLegacyPolyfills(win);
  assert.equal(reg.fetch, "installed");
  assert.equal(typeof win.fetch, "function");

  // String URL + plain object headers + response methods + clone + arrayBuffer + case-insensitive headers
  const res1 = await win.fetch("https://example.test/api", {
    method: "post",
    credentials: "include",
    headers: { "X-Test": "1" },
    body: "payload",
  });
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].withCredentials, true);
  assert.equal(calls[0].headers["X-Test"], "1");
  assert.equal(calls[0].sentBody, "payload");
  assert.equal(res1.ok, true);
  assert.equal(res1.status, 200);
  assert.equal(res1.statusText, "OK");
  assert.equal(res1.url, "https://example.test/api");
  assert.equal(res1.headers.get("content-type"), "application/json");
  assert.equal(res1.headers.get("CONTENT-TYPE"), "application/json");
  assert.equal(res1.headers.get("x-custom-header"), "hello");
  assert.equal(await res1.text(), '{"ok":true,"msg":"hi"}');
  assert.deepEqual(await res1.json(), { ok: true, msg: "hi" });
  const ab = await res1.arrayBuffer();
  assert.ok(ab instanceof ArrayBuffer);
  assert.equal(Buffer.from(ab).toString("utf8"), '{"ok":true,"msg":"hi"}');
  const cloned = res1.clone();
  assert.equal(cloned.status, 200);
  assert.deepEqual(await cloned.json(), { ok: true, msg: "hi" });

  // Request-like object + Headers-like forEach
  const hdrsLike = {
    forEach(fn) {
      fn("Bearer tok", "Authorization");
    },
  };
  await win.fetch({
    url: "https://example.test/req-obj",
    method: "PUT",
    headers: hdrsLike,
    body: "req-body",
  });
  assert.equal(calls[1].method, "PUT");
  assert.equal(calls[1].headers.Authorization, "Bearer tok");
  assert.equal(calls[1].sentBody, "req-body");

  // Pre-aborted AbortSignal rejects immediately without sending XHR
  const prevCallCount = calls.length;
  const ac1 = new win.AbortController();
  ac1.abort();
  await assert.rejects(() => win.fetch("https://example.test/ok", { signal: ac1.signal }), (err) => err.name === "AbortError");
  assert.equal(calls.length, prevCallCount, "pre-aborted signal must not open XHR");

  // In-flight AbortSignal aborts XHR and rejects cleanly
  const ac2 = new win.AbortController();
  const pending = win.fetch("https://example.test/hang", { signal: ac2.signal });
  ac2.abort();
  await assert.rejects(() => pending, (err) => err.name === "AbortError");
  assert.equal(calls[calls.length - 1].aborted, true, "xhr.abort() must be called on signal abort");

  // Network error and timeout reject cleanly
  await assert.rejects(() => win.fetch("https://example.test/net-error"), TypeError);
  await assert.rejects(() => win.fetch("https://example.test/timeout"), TypeError);
});
