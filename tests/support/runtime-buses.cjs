"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blankSyntax } = require("./module-source.cjs");

const ROOT = path.join(__dirname, "../..");
const SCHED_SRC = blankSyntax(fs.readFileSync(path.join(ROOT, "mods/shared/scheduler.js"), "utf8"));
const KEY_SRC = blankSyntax(fs.readFileSync(path.join(ROOT, "mods/shared/keyDispatcher.js"), "utf8"));
const BUS_SRC = blankSyntax(fs.readFileSync(path.join(ROOT, "mods/shared/eventBus.js"), "utf8"));

function injectRuntimeBuses(ctx) {
  if (typeof ctx.scheduleTimeout !== "function") {
    vm.runInContext(SCHED_SRC, ctx, { filename: "mods/shared/scheduler.js" });
  }
  if (typeof ctx.subscribeRoute !== "function") {
    vm.runInContext(BUS_SRC, ctx, { filename: "mods/shared/eventBus.js" });
  }
  return ctx;
}

module.exports = { injectRuntimeBuses, SCHED_SRC, KEY_SRC, BUS_SRC };
