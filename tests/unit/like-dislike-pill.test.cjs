"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");

function readRel(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function stripEsm(src) {
  return src
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+default\s+/gm, "")
    .replace(/^\s*export\s+(?=(?:async\s+)?function|const|let|var|class)/gm, "")
    .replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, "");
}

function loadReturnDislike(overrides) {
  const raw = readRel("mods/features/returnDislike.js");
  assert.equal(raw.includes("appendChild"), false, "returnDislike.js must never contain appendChild");
  const src = stripEsm(raw);
  const sandbox = Object.assign(
    {
      console,
      Date,
      Math,
      Promise,
      setTimeout,
      clearTimeout,
      module: { exports: {} },
      configRead: (k) => k === "enableReturnDislike",
      configChangeEmitter: null,
      getJSON: () => ({ promise: Promise.resolve(null), abort() {} }),
      requestJsonWithRetry: () => ({ promise: Promise.resolve(null), abort() {} }),
      createBoundedCache: () => {
        const m = new Map();
        return {
          get: (k) => m.get(k),
          set: (k, v) => m.set(k, v),
          delete: (k) => m.delete(k),
          clear: () => m.clear(),
        };
      },
      watchVideoId: () => () => {},
      getCurrentVideoId: () => "vidLive1234",
      subscribeDom: () => () => {},
      scheduleTimeout: () => () => {},
      registerResponseHook: () => {},
      hasOpenOverlayInDom: () => false,
      isPlayerControlsVisible: () => true,
    },
    overrides || {},
  );
  vm.runInNewContext(
    src +
      "\nmodule.exports = { patchDislikeCountInResponse, applyDislikeCountToDom, clearDislikeDisplay, initReturnDislike };",
    sandbox,
  );
  return sandbox.module.exports;
}

function makeEl(tagName, attrs, children) {
  const el = {
    tagName,
    attributes: Object.assign({}, attrs || {}),
    children: children || [],
    textContent: "",
    parentElement: null,
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
    },
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    },
    removeAttribute(k) {
      delete this.attributes[k];
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
  };
  for (const ch of el.children) {
    if (ch && typeof ch === "object") ch.parentElement = el;
  }
  return el;
}

test("patchDislikeCountInResponse patches live TVHTML5 likeButtonRenderer and skips hideDislikeButton", () => {
  let capturedHook = null;
  const mod = loadReturnDislike({
    registerResponseHook: (fn) => {
      capturedHook = fn;
    },
  });

  const nextResp = {
    currentVideoEndpoint: { watchEndpoint: { videoId: "vidLive1234" } },
    transportControls: {
      transportControlsRenderer: {
        engagementActions: [
          {
            button: {
              likeButtonRenderer: {
                target: { videoId: "vidLive1234" },
                likeCount: 19000000,
                likeCountText: { simpleText: "19m" },
                likeCountWithLikeText: { simpleText: "19m" },
                likeCountWithUnlikeText: { simpleText: "19m" },
                dislikeCountText: { simpleText: "Dislike" },
                dislikeCountWithDislikeText: { simpleText: "Dislike" },
                dislikeCountWithUndislikeText: { simpleText: "Dislike" },
                accessibilityData: { accessibilityData: { label: "Dislike this video" } },
                hideDislikeButton: false,
              },
            },
          },
        ],
      },
    },
  };

  const patched = mod.patchDislikeCountInResponse(nextResp, 524300, "vidLive1234");
  assert.equal(patched, 1);
  const lbr = nextResp.transportControls.transportControlsRenderer.engagementActions[0].button.likeButtonRenderer;
  assert.equal(lbr.dislikeCountText.simpleText, "524.3K");
  assert.equal(lbr.dislikeCountWithDislikeText.simpleText, "524.3K");
  assert.equal(lbr.dislikeCountWithUndislikeText.simpleText, "524.3K");
  assert.equal(lbr.accessibilityData.accessibilityData.label, "Dislike (524.3K)");

  // Hidden dislike button must be skipped
  const hiddenResp = {
    currentVideoEndpoint: { watchEndpoint: { videoId: "vidHide1234" } },
    transportControls: {
      transportControlsRenderer: {
        engagementActions: [
          {
            button: {
              likeButtonRenderer: {
                target: { videoId: "vidHide1234" },
                likeCountText: { simpleText: "1.2k" },
                dislikeCountText: { simpleText: "Dislike" },
                hideDislikeButton: true,
              },
            },
          },
        ],
      },
    },
  };
  assert.equal(mod.patchDislikeCountInResponse(hiddenResp, 99, "vidHide1234"), 0);
  assert.equal(
    hiddenResp.transportControls.transportControlsRenderer.engagementActions[0].button.likeButtonRenderer.dislikeCountText.simpleText,
    "Dislike",
  );

  // Uncached /next response still captures likeCountText via response hook
  mod.initReturnDislike();
  assert.equal(typeof capturedHook, "function");
  capturedHook({
    currentVideoEndpoint: { watchEndpoint: { videoId: "vidHook1234" } },
    transportControls: {
      transportControlsRenderer: {
        engagementActions: [
          {
            button: {
              likeButtonRenderer: {
                target: { videoId: "vidHook1234" },
                likeCountText: { simpleText: "4.5m" },
                dislikeCountText: { simpleText: "Dislike" },
              },
            },
          },
        ],
      },
    },
  });

  const likeBtn = makeEl("YT-ICON-BUTTON", { idomkey: "like-button" });
  const dislikeBtn = makeEl("YT-ICON-BUTTON", { idomkey: "dislike-button", "aria-label": "Dislike this video" });
  makeEl("YT-FOCUS-CONTAINER", { idomkey: "like-dislike-container" }, [likeBtn, dislikeBtn]);
  const doc = {
    querySelector: (sel) => (sel.includes("nth-child(2)") ? dislikeBtn : null),
    querySelectorAll: () => [],
  };
  mod.applyDislikeCountToDom(8200, "vidHook1234", doc);
  assert.equal(likeBtn.attributes["data-axotube-like-label"], "4.5M");
  assert.equal(dislikeBtn.attributes["data-axotube-ryd-label"], "8.2K");
});

test("applyDislikeCountToDom sets permanent data-* labels without appendChild and clearDislikeDisplay removes both", () => {
  const mod = loadReturnDislike();
  const likeInner = makeEl("YT-BUTTON-CONTAINER", {
    "aria-label": "like this video along with 19 million other people",
    role: "button",
  });
  const likeBtn = makeEl("YT-ICON-BUTTON", { idomkey: "like-button" }, [likeInner]);
  likeBtn.querySelector = (sel) => (sel.includes("aria-label") ? likeInner : null);

  const dislikeInner = makeEl("YT-BUTTON-CONTAINER", {
    "aria-label": "Dislike this video",
    role: "button",
  });
  const dislikeBtn = makeEl("YT-ICON-BUTTON", { idomkey: "dislike-button", "aria-label": "Dislike" }, [dislikeInner]);
  makeEl("YT-FOCUS-CONTAINER", { idomkey: "like-dislike-container" }, [likeBtn, dislikeBtn]);

  const allNodes = [likeBtn, dislikeBtn];
  const doc = {
    querySelector: (sel) => (sel.includes("nth-child(2)") ? dislikeBtn : null),
    querySelectorAll: (sel) => {
      const m = sel.match(/^\[([^\]]+)\]$/);
      if (!m) return [];
      return allNodes.filter((n) => Object.prototype.hasOwnProperty.call(n.attributes, m[1]));
    },
  };

  // Icon-only button still returns false (contract from v1620), while setting data-* attrs
  assert.equal(mod.applyDislikeCountToDom(524300, "vidAria1234", doc), false);
  assert.equal(likeBtn.attributes["data-axotube-like-label"], "19M");
  assert.equal(dislikeBtn.attributes["data-axotube-ryd-label"], "524.3K");
  assert.equal(likeBtn.children.length, 1);
  assert.equal(dislikeBtn.children.length, 1);

  mod.clearDislikeDisplay(doc);
  assert.equal("data-axotube-like-label" in likeBtn.attributes, false);
  assert.equal("data-axotube-ryd-label" in dislikeBtn.attributes, false);
  assert.equal(dislikeBtn.attributes["aria-label"], "Dislike");
});

test("aria-label double-wrap regression fix never appends count twice", () => {
  const mod = loadReturnDislike();
  const dislikeBtn = makeEl("YT-ICON-BUTTON", {
    idomkey: "dislike-button",
    "aria-label": "Dislike (524.3K)",
  });
  const doc = {
    querySelector: (sel) => (sel.includes("nth-child(2)") ? dislikeBtn : null),
    querySelectorAll: () => [],
  };

  mod.applyDislikeCountToDom(524300, "vidWrap1234", doc);
  assert.equal(dislikeBtn.attributes["aria-label"], "Dislike (524.3K)");
  assert.equal(dislikeBtn.attributes["data-axotube-ryd-orig-aria"], "Dislike");

  // Applying an updated count replaces instead of double-wrapping
  mod.applyDislikeCountToDom(1200, "vidWrap1234", doc);
  assert.equal(dislikeBtn.attributes["aria-label"], "Dislike (1.2K)");
  assert.equal(dislikeBtn.attributes["aria-label"].includes("(524.3K)"), false);
});

function normalizeCssWs(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*([{}:;,])\s*/g, "$1")
    .trim();
}

test("mods/ui/ui.css implements unified segmented pill and overlay perf rules safely", () => {
  const rawCss = readRel("mods/ui/ui.css");
  const css = normalizeCssWs(rawCss);
  assert.ok(css.includes("data-axotube-like-label"), "styles permanent like label via attr");
  assert.ok(css.includes("data-axotube-ryd-label"), "styles permanent dislike label via attr");
  assert.equal(/yt-focus-container\s*::?before\b/i.test(rawCss), false, "no yt-focus-container::before");
  assert.equal(/contain\s*:\s*[^;}]*\bpaint\b/i.test(rawCss), false, "no contain: paint");
  assert.ok(css.includes("contain:layout style"), "overlay panel uses contain:layout style");
  assert.ok(
    /body\.axotube-perf-medium ytlr-overlay-panel-renderer > div\{box-shadow:0 8px 24px rgba\(0,0,0,0\.45\)!important\}/.test(css),
    "perf-medium softens overlay shadow",
  );
  assert.ok(
    /body\.axotube-perf-balanced ytlr-overlay-panel-renderer > div,body\.axotube-perf-ultra ytlr-overlay-panel-renderer > div\{box-shadow:none!important\}/.test(css),
    "perf-balanced and perf-ultra disable overlay shadow",
  );
  assert.ok(css.includes(".TamOWc"), "fixes flat TamOWc focus tooltip pill");
});

test("ui.css styles aria-pressed active state, clears focus box-shadow, and allows parent group pill to expand", () => {
  const css = normalizeCssWs(fs.readFileSync(path.join(ROOT, "mods", "ui", "ui.css"), "utf8"));
  assert.ok(css.includes('aria-pressed="true"'), "ui.css must style aria-pressed active states");
  assert.ok(css.includes("ytlr-like-button-renderer > yt-focus-container{width:auto!important"), "like/dislike focus container must expand without collapsing outer player bar");
  assert.ok(css.includes("box-shadow:none!important"), "focus state must clear native box-shadow");
});

test("ui.css blends Like/Dislike transparently inside TVHTML5 outer group pill without nested pill overlap", () => {
  const css = normalizeCssWs(fs.readFileSync(path.join(ROOT, "mods", "ui", "ui.css"), "utf8"));
  assert.ok(
    css.includes("ytlr-like-button-renderer{background-color:transparent!important;border-radius:9999px 0 0 9999px!important"),
    "ytlr-like-button-renderer must use transparent background to avoid double-pill artifact",
  );
  assert.ok(
    css.includes("ytlr-like-button-renderer::after{"),
    "ytlr-like-button-renderer must render a subtle right separator before sibling buttons",
  );
});
