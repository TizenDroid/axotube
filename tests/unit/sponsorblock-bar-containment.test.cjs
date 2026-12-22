const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");
const { blankSyntax } = require("../support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..", "..");

function loadModule(relPath, extra) {
  const src = blankSyntax(fs.readFileSync(path.join(ROOT, relPath), "utf8"));
  const ctx = chrome47.createContext({
    console,
    setTimeout,
    clearTimeout,
    ...extra,
  });
  vm.runInContext(src, ctx, { filename: relPath });
  return ctx;
}

test("sponsorBlockBar mounts inside the thin inner visual track of ytlr-progress-bar", () => {
  function makeEl(tag, rect, children) {
    const el = {
      tagName: tag,
      id: "",
      className: "",
      style: {},
      children: children || [],
      childNodes: children || [],
      firstChild: (children && children[0]) || null,
      parentNode: null,
      getBoundingClientRect: () => rect,
      querySelector: () => null,
      setAttribute: (k, v) => {
        el["__" + k] = v;
      },
      removeAttribute: (k) => {
        delete el["__" + k];
      },
      appendChild: (child) => {
        child.parentNode = el;
        el.children.push(child);
        el.firstChild = el.children[0] || null;
        return child;
      },
      removeChild: (child) => {
        const idx = el.children.indexOf(child);
        if (idx !== -1) el.children.splice(idx, 1);
        child.parentNode = null;
        el.firstChild = el.children[0] || null;
        return child;
      },
    };
    return el;
  }

  const timestampsRow = makeEl("DIV", { width: 1109, height: 19 }, []);
  timestampsRow.querySelector = (sel) => (sel === "span" ? makeEl("SPAN", { width: 30, height: 19 }) : null);
  const visualTrack = makeEl("DIV", { width: 1109, height: 6 }, []);
  const pb = makeEl("YTLR-PROGRESS-BAR", { width: 1109, height: 65 }, [visualTrack, timestampsRow]);
  visualTrack.parentNode = pb;
  timestampsRow.parentNode = pb;

  const byId = {};
  const doc = {
    querySelector: (sel) => (sel === "ytlr-progress-bar" ? pb : null),
    querySelectorAll: (sel) => (sel === "ytlr-progress-bar" ? [pb] : []),
    getElementById: (id) => byId[id] || null,
    createElement: (tag) => makeEl(tag.toUpperCase(), { width: 1109, height: 6 }, []),
  };
  const origAppend = visualTrack.appendChild;
  visualTrack.appendChild = (child) => {
    if (child.id) byId[child.id] = child;
    return origAppend(child);
  };

  const mod = loadModule("mods/features/sponsorBlockBar.js", {
    PlayerController: null,
    YT_SELECTORS: { progressBar: ["ytlr-progress-bar"] },
    queryOne: (key, d) => (key === "progressBar" ? d.querySelector("ytlr-progress-bar") : null),
  });

  assert.equal(mod.findProgressBarContainer(doc), visualTrack);

  const overlay = mod.renderSponsorBlockOverlay([{ start: 10, end: 30, category: "sponsor" }], 100, doc);
  assert.ok(overlay);
  assert.equal(overlay.parentNode, visualTrack);
  assert.equal(overlay.style.zIndex, "3");
  assert.equal(overlay.style.borderRadius, "inherit");
  assert.equal(overlay.style.overflow, "hidden");
});

test("remainingTime findLabel falls back to ytlr-progress-bar timestamp span when ytlr-time-counter is empty", () => {
  const emptyCounter = { textContent: "" };
  const elapsedSpan = { textContent: "1:24" };
  const totalSpan = { textContent: "17:51" };
  const doc = {
    querySelector: (sel) => (sel === "ytlr-time-counter" ? emptyCounter : null),
    querySelectorAll: (sel) => (sel === "ytlr-progress-bar span" ? [elapsedSpan, totalSpan] : []),
  };
  const mod = loadModule("mods/features/remainingTime.js", {
    configRead: () => false,
    configChangeEmitter: { on: () => () => {} },
    getCurrentPlayer: () => null,
    PlayerController: null,
    getCurrentTime: () => 0,
    getDuration: () => 0,
    getPlaybackRate: () => 1,
    isAdPlaying: () => false,
    isPlayerLive: () => false,
    isWatchPageActive: () => false,
    subscribeDom: () => () => {},
    subscribeElement: () => () => {},
  });
  assert.equal(mod.findLabel(doc), elapsedSpan);
});
