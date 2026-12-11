"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blankSyntax, loadPlayerController } = require("./module-source.cjs");

const ROOT = path.join(__dirname, "../..");
const SCHED_SRC = blankSyntax(fs.readFileSync(path.join(ROOT, "mods/shared/scheduler.js"), "utf8"));
const KEY_SRC = blankSyntax(fs.readFileSync(path.join(ROOT, "mods/shared/keyDispatcher.js"), "utf8"));
const BUS_SRC = blankSyntax(fs.readFileSync(path.join(ROOT, "mods/shared/eventBus.js"), "utf8"));
const YT_SELECTORS_SRC = blankSyntax(fs.readFileSync(path.join(ROOT, "mods/shared/ytSelectors.js"), "utf8"));

function injectRuntimeBuses(ctx) {
  if (typeof ctx.scheduleTimeout !== "function") {
    vm.runInContext(SCHED_SRC, ctx, { filename: "mods/shared/scheduler.js" });
  }
  if (typeof ctx.subscribeRoute !== "function") {
    vm.runInContext(BUS_SRC, ctx, { filename: "mods/shared/eventBus.js" });
  }
  if (typeof ctx.getCurrentTime !== "function" && typeof ctx.seekTo !== "function") {
    loadPlayerController(ctx);
  }
  if (typeof ctx.findTileTitleElement !== "function") {
    try {
      const selCtx = vm.createContext({
        window: ctx.window,
        document: ctx.document,
        location: ctx.location || (ctx.window && ctx.window.location),
      });
      vm.runInContext(YT_SELECTORS_SRC, selCtx, { filename: "mods/shared/ytSelectors.js" });
      if (typeof ctx.findTileTitleElement !== "function") ctx.findTileTitleElement = selCtx.findTileTitleElement;
      if (typeof ctx.isInlinePreviewVideo !== "function") ctx.isInlinePreviewVideo = selCtx.isInlinePreviewVideo;
      if (typeof ctx.getPageType !== "function") ctx.getPageType = selCtx.getPageType;
      if (typeof ctx.isVirtualListWrapper !== "function") ctx.isVirtualListWrapper = selCtx.isVirtualListWrapper;
    } catch (_e) {}
  }
  return ctx;
}

module.exports = { injectRuntimeBuses, SCHED_SRC, KEY_SRC, BUS_SRC };
