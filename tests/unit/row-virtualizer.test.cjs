"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function stripModuleSyntax(src) {
  return src
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+default\s+/gm, "")
    .replace(/^\s*export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, "")
    .replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, "");
}

function makeTarget() {
  const map = {};
  return {
    addEventListener(type, fn, cap) {
      const k = (cap ? "c:" : "b:") + type;
      if (!map[k]) map[k] = [];
      if (map[k].indexOf(fn) === -1) map[k].push(fn);
    },
    removeEventListener(type, fn, cap) {
      const k = (cap ? "c:" : "b:") + type;
      if (!map[k]) return;
      const idx = map[k].indexOf(fn);
      if (idx !== -1) map[k].splice(idx, 1);
    },
    listenerCount() {
      let n = 0;
      for (const k of Object.keys(map)) n += map[k].length;
      return n;
    },
    dispatch(type, ev, cap) {
      const k = (cap ? "c:" : "b:") + type;
      const list = (map[k] || []).slice();
      for (let i = 0; i < list.length; i++) list[i].call(this, ev);
    },
  };
}

function makeShelf(idx, height, root, opts) {
  const o = opts || {};
  const attrs = {};
  const classes = new Set(o.classes || []);
  let measureCount = 0;
  const child = {
    nodeType: 1,
    tagName: "DIV",
    style: { display: o.childDisplay || "" },
    parentNode: null,
  };
  const shelf = {
    _idx: idx,
    nodeType: 1,
    tagName: "YTLR-SHELF-RENDERER",
    parentNode: root,
    style: { height: "", minHeight: "", overflow: "", visibility: "" },
    children: [child],
    classList: { contains: (c) => classes.has(c) },
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null),
    removeAttribute: (k) => { delete attrs[k]; },
    get offsetHeight() { measureCount++; return height; },
    getMeasureCount: () => measureCount,
    _child: child,
  };
  child.parentNode = shelf;
  return shelf;
}

function createHarness(opts) {
  const o = opts || {};
  let navBusy = !!o.navBusy;
  let watchActive = !!o.watchActive;
  let overlayOpen = !!o.overlayOpen;
  let enableDeviceBudget = o.enableDeviceBudget !== undefined ? o.enableDeviceBudget : true;
  let routeCb = null;
  let domCb = null;
  const timers = [];
  let budget = o.budget || null;

  const win = makeTarget();
  win.location = { hash: o.hash || "#/" };
  const doc = makeTarget();
  doc.hidden = false;
  doc.defaultView = win;
  doc.activeElement = null;

  const browseRoot = {
    nodeType: 1,
    tagName: "YTLR-TV-BROWSE-RENDERER",
    style: {},
    classList: { contains: (c) => c === "zylon-focus" },
    getAttribute: () => null,
    _shelves: [],
    getElementsByTagName(tag) {
      return tag === "ytlr-shelf-renderer" ? this._shelves : [];
    },
    getElementsByClassName(cls) {
      return cls === "zylon-focus" ? this._shelves.filter((s) => s.classList.contains("zylon-focus")) : [];
    },
  };
  const shelfCount = typeof o.shelfCount === "number" ? o.shelfCount : 9;
  for (let i = 0; i < shelfCount; i++) {
    browseRoot._shelves.push(makeShelf(i, 320 + i * 10, browseRoot, { childDisplay: i === 0 ? "block" : "" }));
  }
  doc.getElementsByTagName = (tag) => (tag === "ytlr-tv-browse-renderer" ? [browseRoot] : []);

  const ctx = chrome47.createContext({
    window: win,
    document: doc,
    subscribeDom: (cb) => { domCb = cb; return () => { domCb = null; }; },
    subscribeRoute: (cb) => { routeCb = cb; return () => { routeCb = null; }; },
    isNavBusy: () => navBusy,
    getNavBusyRemainingMs: () => 180,
    scheduleTimeout: (fn, ms) => {
      const rec = { fn, ms, canceled: false };
      timers.push(rec);
      return () => { rec.canceled = true; };
    },
    isWatchPageActive: () => watchActive,
    hasOpenOverlayInDom: () => overlayOpen,
    getDeviceBudget: () => budget,
    configRead: (k) => (k === "enableDeviceBudget" ? enableDeviceBudget : undefined),
    console,
  });
  vm.runInContext(stripModuleSyntax(read("mods/features/rowVirtualizer.js")), ctx);
  ctx.initRowVirtualizer({ document: doc, window: win });

  return {
    ctx,
    win,
    doc,
    browseRoot,
    shelves: browseRoot._shelves,
    timers,
    setNavBusy: (v) => { navBusy = v; },
    setWatchActive: (v) => { watchActive = v; },
    setOverlayOpen: (v) => { overlayOpen = v; },
    setBudget: (b) => { budget = b; },
    setEnableDeviceBudget: (v) => { enableDeviceBudget = v; },
    fireRoute: () => { if (routeCb) routeCb(); },
    fireDom: (batch) => { if (domCb) domCb(batch === undefined ? [] : batch); },
  };
}

test("rowVirtualizer keeps active row +/- 2 visible, preserves exact height, and never removes DOM nodes", () => {
  const h = createHarness({ shelfCount: 9 });
  const res = h.ctx.reconcileBrowseRows(h.doc, h.win, { activeIdx: 4 });
  assert.equal(res.activeIdx, 4);
  assert.equal(res.total, 9);
  assert.equal(res.virtualized, 4); // rows 0, 1, 7, 8
  assert.equal(h.ctx.getVirtualizedRowCount(), 4);

  for (let i = 0; i < 9; i++) {
    const s = h.shelves[i];
    assert.equal(s.children.length, 1, "Incremental DOM child must never be removed");
    if (i >= 2 && i <= 6) {
      assert.equal(s.getAttribute("data-axo-virt"), null, "row " + i + " inside window must stay visible");
      assert.notEqual(s._child.style.display, "none");
    } else {
      assert.equal(s.getAttribute("data-axo-virt"), "1", "row " + i + " outside window must be virtualized");
      assert.equal(s.style.height, (320 + i * 10) + "px");
      assert.equal(s.style.minHeight, (320 + i * 10) + "px");
      assert.equal(s.style.overflow, "hidden");
      assert.equal(s.style.visibility, "hidden");
      assert.equal(s.style.pointerEvents, "none");
      assert.equal(s._child.style.display, i === 0 ? "block" : "", "must not overwrite child inline display");
    }
  }
  h.ctx.destroyRowVirtualizer();
});

test("rowVirtualizer restores synchronously on focusin and Down/Up keydown with original inline styles intact", () => {
  const h = createHarness({ shelfCount: 9 });
  h.ctx.reconcileBrowseRows(h.doc, h.win, { activeIdx: 4 });
  assert.equal(h.shelves[0].style.visibility, "hidden");
  assert.equal(h.shelves[7].style.visibility, "hidden");

  // Predictive Down keydown restores row 7 before YouTube processes the key
  h.doc.activeElement = h.shelves[4]._child;
  h.doc.dispatch("keydown", { keyCode: 40 }, true);
  assert.equal(h.shelves[7].getAttribute("data-axo-virt"), null, "Down key must pre-restore row +3");
  assert.equal(h.shelves[7].style.visibility, "");
  assert.equal(h.shelves[7].style.pointerEvents, "");

  // Moving focus to row 2 restores rows 0 and 1 synchronously, preserving row 0's original 'block' display
  h.doc.dispatch("focusin", { target: h.shelves[2]._child }, true);
  assert.equal(h.shelves[0].getAttribute("data-axo-virt"), null);
  assert.equal(h.shelves[0]._child.style.display, "block", "must preserve exact original inline display");
  assert.equal(h.shelves[0].style.height, "");
  assert.equal(h.shelves[1].getAttribute("data-axo-virt"), null);
  // Row 6/7/8 now outside [0..4] (Wait: 6,7,8 have cached/measured heights!)
  assert.equal(h.shelves[7].getAttribute("data-axo-virt"), "1");
  assert.equal(h.shelves[8].getAttribute("data-axo-virt"), "1");

  h.ctx.destroyRowVirtualizer();
});

test("rowVirtualizer defers measuring uncached heights while navBusy, then virtualizes on settle", () => {
  const h = createHarness({ shelfCount: 9, navBusy: true });
  const res = h.ctx.reconcileBrowseRows(h.doc, h.win, { activeIdx: 0 });
  assert.equal(res.virtualized, 0, "must not measure uncached heights during navBusy");
  for (let i = 0; i < 9; i++) {
    assert.equal(h.shelves[i].getMeasureCount(), 0, "row " + i + " must not read offsetHeight mid-burst");
  }
  assert.ok(h.timers.length >= 1, "must schedule deferred reconcile timer");

  // Once nav settles, deferred timer measures and virtualizes rows 3..8
  h.setNavBusy(false);
  h.timers[h.timers.length - 1].fn();
  assert.equal(h.ctx.getVirtualizedRowCount(), 6); // rows 3..8
  for (let i = 0; i <= 2; i++) assert.equal(h.shelves[i].getAttribute("data-axo-virt"), null);
  for (let i = 3; i < 9; i++) assert.equal(h.shelves[i].getAttribute("data-axo-virt"), "1");

  h.ctx.destroyRowVirtualizer();
});

test("rowVirtualizer restores all rows on #/watch, open overlay, route change, resize, <=5 shelves, and destroy()", () => {
  const h = createHarness({ shelfCount: 9 });
  h.ctx.reconcileBrowseRows(h.doc, h.win, { activeIdx: 4 });
  assert.equal(h.ctx.getVirtualizedRowCount(), 4);

  // Entering #/watch restores everything
  h.setWatchActive(true);
  h.ctx.reconcileBrowseRows(h.doc, h.win);
  assert.equal(h.ctx.getVirtualizedRowCount(), 0);
  h.setWatchActive(false);

  // Re-virtualize, then open overlay -> restores everything
  h.ctx.reconcileBrowseRows(h.doc, h.win, { activeIdx: 4 });
  assert.equal(h.ctx.getVirtualizedRowCount(), 4);
  h.setOverlayOpen(true);
  h.ctx.reconcileBrowseRows(h.doc, h.win);
  assert.equal(h.ctx.getVirtualizedRowCount(), 0);
  h.setOverlayOpen(false);

  // Re-virtualize, then route change -> restores everything
  h.ctx.reconcileBrowseRows(h.doc, h.win, { activeIdx: 4 });
  assert.equal(h.ctx.getVirtualizedRowCount(), 4);
  h.fireRoute();
  assert.equal(h.ctx.getVirtualizedRowCount(), 0);

  // Re-virtualize, then resize -> restores everything
  h.ctx.reconcileBrowseRows(h.doc, h.win, { activeIdx: 4 });
  assert.equal(h.ctx.getVirtualizedRowCount(), 4);
  h.win.dispatch("resize", {}, false);
  assert.equal(h.ctx.getVirtualizedRowCount(), 0);

  // deviceBudget.rowVirtualizer === false disables virtualization
  h.setBudget({ rowVirtualizer: false });
  h.ctx.reconcileBrowseRows(h.doc, h.win, { activeIdx: 4 });
  assert.equal(h.ctx.getVirtualizedRowCount(), 0);
  h.setBudget(null);

  // Destroy cleans up all listeners and leaves zero virtualized rows
  h.ctx.reconcileBrowseRows(h.doc, h.win, { activeIdx: 4 });
  h.ctx.destroyRowVirtualizer();
  assert.equal(h.ctx.getVirtualizedRowCount(), 0);
  assert.equal(h.doc.listenerCount(), 0);
  assert.equal(h.win.listenerCount(), 0);

  // <= 5 shelves never virtualizes
  const small = createHarness({ shelfCount: 5 });
  const sr = small.ctx.reconcileBrowseRows(small.doc, small.win, { activeIdx: 2 });
  assert.equal(sr.virtualized, 0);
  assert.equal(small.ctx.getVirtualizedRowCount(), 0);
  small.ctx.destroyRowVirtualizer();
});

test("R3 rowVirtualizer: honors enableDeviceBudget/window kill switches, invalidates heightCache on shelf mutation, and preserves lastActiveIdx when total <= windowSize", () => {
  // 1) Kill switches: configRead("enableDeviceBudget") === false and __AXOTUBE_DISABLE_ROW_VIRTUALIZER__
  const h = createHarness({ shelfCount: 9 });
  h.ctx.reconcileBrowseRows(h.doc, h.win, { activeIdx: 4 });
  assert.equal(h.ctx.getVirtualizedRowCount(), 4);

  h.setEnableDeviceBudget(false);
  h.ctx.reconcileBrowseRows(h.doc, h.win, { activeIdx: 4 });
  assert.equal(h.ctx.getVirtualizedRowCount(), 0, "enableDeviceBudget === false must disable virtualization and restore");
  h.setEnableDeviceBudget(true);

  h.ctx.reconcileBrowseRows(h.doc, h.win, { activeIdx: 4 });
  assert.equal(h.ctx.getVirtualizedRowCount(), 4);
  h.win.__AXOTUBE_DISABLE_ROW_VIRTUALIZER__ = true;
  h.ctx.reconcileBrowseRows(h.doc, h.win, { activeIdx: 4 });
  assert.equal(h.ctx.getVirtualizedRowCount(), 0, "__AXOTUBE_DISABLE_ROW_VIRTUALIZER__ must disable virtualization and restore");
  delete h.win.__AXOTUBE_DISABLE_ROW_VIRTUALIZER__;

  // 2) Dynamic heightCache invalidation via subscribeDom
  // Measure rows 7 and 8 once, then restore via focus move or watch toggle without clearing heightCache
  h.ctx.reconcileBrowseRows(h.doc, h.win, { activeIdx: 0 });
  const m7Before = h.shelves[7].getMeasureCount();
  const m8Before = h.shelves[8].getMeasureCount();
  assert.ok(m7Before >= 1 && m8Before >= 1);

  // Pure style mutation on YTLR-SHELF-RENDERER itself (our virtualizer's own writes) must NOT invalidate heightCache
  h.fireDom([{ type: "attributes", attributeName: "style", target: h.shelves[7] }]);
  assert.equal(h.shelves[7].getMeasureCount(), m7Before, "own style write must not trigger re-measure");
  assert.equal(h.shelves[8].getMeasureCount(), m8Before);

  // Child mutation inside shelf 7 invalidates ONLY shelf 7's cached height
  h.ctx.restoreAllVirtualizedRows();
  h.fireDom([{ type: "childList", target: h.shelves[7]._child, addedNodes: [{}] }]);
  assert.ok(h.shelves[7].getMeasureCount() > m7Before, "shelf 7 must re-measure after inner childList mutation");
  assert.equal(h.shelves[8].getMeasureCount(), m8Before, "untouched shelf 8 must keep cached height");

  // Container-level mutation clears all cached heights
  const m7Mid = h.shelves[7].getMeasureCount();
  h.ctx.restoreAllVirtualizedRows();
  h.fireDom([{ type: "childList", target: h.browseRoot, addedNodes: [{}] }]);
  assert.ok(h.shelves[7].getMeasureCount() > m7Mid);
  assert.ok(h.shelves[8].getMeasureCount() > m8Before, "container mutation must invalidate all cached shelf heights");
  h.ctx.destroyRowVirtualizer();

  // 3) Preserve real activeIdx when total <= windowSize
  const small = createHarness({ shelfCount: 4 });
  small.doc.activeElement = small.shelves[2]._child;
  const sr = small.ctx.reconcileBrowseRows(small.doc, small.win);
  assert.equal(sr.total, 4);
  assert.equal(sr.virtualized, 0);
  assert.equal(sr.activeIdx, 2, "must preserve real active shelf index 2 when total <= windowSize");
  small.ctx.destroyRowVirtualizer();
});

test("rowVirtualizer evicts off-screen img & ytlr-thumbnail-details bitmaps and restores safely without clobbering newer URLs", () => {
  const h = createHarness({ shelfCount: 9 });
  function makeImg(src, srcset) {
    const attrs = { src };
    if (srcset) attrs.srcset = srcset;
    const node = {
      tagName: "IMG",
      get src() { return attrs.src || ""; },
      set src(v) { attrs.src = String(v); },
      getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null),
      setAttribute: (k, v) => { attrs[k] = String(v); },
      removeAttribute: (k) => { delete attrs[k]; },
    };
    return node;
  }
  function makeThumb(bg) {
    const attrs = {};
    return {
      tagName: "YTLR-THUMBNAIL-DETAILS",
      style: { backgroundImage: bg },
      getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null),
      setAttribute: (k, v) => { attrs[k] = String(v); },
      removeAttribute: (k) => { delete attrs[k]; },
    };
  }

  const img0 = makeImg("https://i.ytimg.com/vi/abc/hqdefault.jpg", "https://i.ytimg.com/vi/abc/hq720.jpg 2x");
  const imgData = makeImg("data:image/png;base64,AAAA");
  const thumb0 = makeThumb('url("https://i.ytimg.com/vi/xyz/hq720.jpg")');
  const img7 = makeImg("https://i.ytimg.com/vi/def/hqdefault.jpg");
  h.shelves[0].getElementsByTagName = (tag) => (tag === "img" ? [img0, imgData] : tag === "ytlr-thumbnail-details" ? [thumb0] : []);
  h.shelves[7].getElementsByTagName = (tag) => (tag === "img" ? [img7] : []);

  h.ctx.reconcileBrowseRows(h.doc, h.win, { activeIdx: 4 });
  assert.equal(img0.src, h.ctx.BLANK_IMG_DATA_URI);
  assert.equal(img0.getAttribute("data-axo-src"), "https://i.ytimg.com/vi/abc/hqdefault.jpg");
  assert.equal(img0.getAttribute("srcset"), null);
  assert.equal(img0.getAttribute("data-axo-srcset"), "https://i.ytimg.com/vi/abc/hq720.jpg 2x");
  assert.equal(imgData.src, "data:image/png;base64,AAAA", "data: URI must not be evicted");
  assert.equal(thumb0.style.backgroundImage, "none");
  assert.equal(thumb0.getAttribute("data-axo-bg"), 'url("https://i.ytimg.com/vi/xyz/hq720.jpg")');

  // External mod updates img7 while row 7 is virtualized -> restore must NOT overwrite newer URL
  img7.src = "https://i.ytimg.com/vi/def/maxresdefault.jpg";

  h.ctx.restoreAllVirtualizedRows();
  assert.equal(img0.src, "https://i.ytimg.com/vi/abc/hqdefault.jpg");
  assert.equal(img0.getAttribute("srcset"), "https://i.ytimg.com/vi/abc/hq720.jpg 2x");
  assert.equal(img0.getAttribute("data-axo-src"), null);
  assert.equal(img0.getAttribute("data-axo-srcset"), null);
  assert.equal(thumb0.style.backgroundImage, 'url("https://i.ytimg.com/vi/xyz/hq720.jpg")');
  assert.equal(thumb0.getAttribute("data-axo-bg"), null);
  assert.equal(img7.src, "https://i.ytimg.com/vi/def/maxresdefault.jpg", "newer external src must win on restore");
  assert.equal(img7.getAttribute("data-axo-src"), null);

  h.ctx.destroyRowVirtualizer();
});
