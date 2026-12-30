// Runs the real guide filter, pipeline hook and settings screen together: the order of the
// entries, the account row, its icons and the list for the phone page.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const chrome47 = require("../support/chrome47.cjs");
const vm = require("node:vm");
const { blankSyntax } = require("../support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (rel) => blankSyntax(fs.readFileSync(path.join(ROOT, rel), "utf8"));
const SCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, "config-schema.json"), "utf8"));
const SOURCE = [
  "mods/ui/customGuideAction.js",
  "mods/features/sidebarLayout.js",
  "mods/ui/settings/sidebarOrder.js",
].map(read).join("\n");

const CH_A = "UCaaaaaaaaaaaaaaaaaaaaaa";

function runtime(initial = {}) {
  const config = Object.assign(JSON.parse(JSON.stringify(SCHEMA.defaults)), initial);
  const reloads = [];
  const hooks = [];
  let listener = null;
  const configWrite = (key, value) => {
    // The real store rejects anything but strings in a list.
    if (Array.isArray(value)) assert.ok(value.every((v) => typeof v === "string"), key);
    config[key] = value;
    if (listener) listener({ detail: { key, value } });
    return true;
  };
  const ctx = chrome47.createContext({
    console,
    configRead: (key) => {
      assert.ok(key in SCHEMA.defaults, "unknown setting " + key);
      return config[key];
    },
    configWrite,
    writeClientSetting: (key, _type, value) => configWrite(key, value),
    configChangeEmitter: { addEventListener: (_n, fn) => { listener = fn; }, removeEventListener() { listener = null; } },
    getCommandExecutor: () => ({
      commandFunction: function (name) { this.name = name; },
      executeFunction: (fn) => reloads.push(fn.name),
    }),
    registerResponseHook: (fn) => { hooks.push(fn); return () => hooks.splice(hooks.indexOf(fn), 1); },
    debugLog() {},
    t: (key) => key,
  });
  vm.runInContext(SOURCE + `
    ;globalThis.api = { filterGuideItems, initCustomGuideAction, initSidebarLayout, destroySidebarLayout,
      getSidebarEntries, listSidebarEntries, sidebarOrderNode, pressSidebarOrderRow };`, ctx);
  ctx.api.initCustomGuideAction();
  ctx.api.initSidebarLayout();
  // Same order as the pipeline: filters, then hooks.
  const run = (r) => { ctx.api.filterGuideItems(r); hooks.forEach((fn) => fn(r)); return r; };
  return { api: ctx.api, config, reloads, hooks, run };
}

const entry = (title, browseId, iconType, extra) => ({
  guideEntryRenderer: Object.assign({
    navigationEndpoint: { browseEndpoint: { browseId } },
    formattedTitle: { simpleText: title },
  }, iconType ? { icon: { iconType } } : {}, extra),
});
const guide = () => ({
  topbar: { guideSectionRenderer: { items: [{ guideAccountEntryRenderer: { title: "K" } }, { other: 1 }] } },
  items: [{ guideSectionRenderer: { items: [
    { guideEntryRenderer: { navigationEndpoint: { searchEndpoint: {} }, icon: { iconType: "SEARCH" }, formattedTitle: { runs: [{ text: "Sea" }, { text: "rch" }] } } },
    entry("Home", "FEwhat_to_watch", "WHAT_TO_WATCH"),
    { guideEntryRenderer: { navigationEndpoint: { reelWatchEndpoint: {} }, formattedTitle: { simpleText: "Shorts" } } },
    entry("Subs", "FEsubscriptions", "SUBSCRIPTIONS"),
    entry("Alpha", CH_A, null, { thumbnail: { thumbnails: [] } }),
  ] } }],
});
const titles = (r) => Array.from(r.items[0].guideSectionRenderer.items, (i) => {
  const f = i.guideEntryRenderer.formattedTitle;
  return f.simpleText || f.runs.map((x) => x.text).join("");
});
test("with default settings the sidebar stays exactly as sent", () => {
  const h = runtime();
  assert.deepEqual(JSON.parse(JSON.stringify(h.run(guide()))), JSON.parse(JSON.stringify(guide())));
});

test("sorting on the settings screen moves the entry, reloads the guide and survives a reload", () => {
  const h = runtime();
  h.run(guide());
  const node = h.api.sidebarOrderNode();
  const names = () => Array.from(node.options, (o) => o.name);
  const press = (name) => h.api.pressSidebarOrderRow(node.options.find((o) => o.name === name).actionParams);
  assert.deepEqual(names(), ["Search", "Home", "Shorts", "Subs", "Alpha"]);

  press("Subs");
  assert.equal(node.options[3].hint, "settings.home.sidebarOrder.picked");
  assert.deepEqual(h.config.sidebarContentsOrder, [], "picking alone stores nothing");
  press("Home");
  const sorted = ["Search", "Subs", "Home", "Shorts", "Alpha"];
  assert.deepEqual(names().slice(0, 5), sorted);
  assert.deepEqual(h.reloads, ["reloadGuideAction"]);
  assert.deepEqual(titles(h.run(guide())), sorted);

  press("Search");
  press("Home"); // moving down lands on the target's place
  assert.deepEqual(names().slice(0, 5), ["Subs", "Home", "Search", "Shorts", "Alpha"]);

  press("settings.home.sidebarOrder.reset");
  assert.deepEqual(Array.from(h.config.sidebarContentsOrder), []);
  assert.deepEqual(names(), ["Search", "Home", "Shorts", "Subs", "Alpha"]);
});

test("the settings screen shows the sidebar's own icons", () => {
  const h = runtime();
  h.run(guide());
  assert.deepEqual(
    Array.from(h.api.sidebarOrderNode().options, (o) => o.icon),
    ["SEARCH", "WHAT_TO_WATCH", "ACCOUNT_CIRCLE", "SUBSCRIPTIONS", "ACCOUNT_CIRCLE"]
  );
});

test("the phone page gets the shown entries in YouTube's order, whatever order is saved", () => {
  const h = runtime();
  assert.equal(h.api.listSidebarEntries().length, 0);
  h.run(guide());
  const before = Array.from(h.api.listSidebarEntries());
  assert.deepEqual(before.map((e) => e.split("|")[1]), ["Search", "Home", "Shorts", "Subs", "Alpha"]);
  h.config.sidebarContentsOrder = [before[3].split("|")[0]];
  assert.deepEqual(titles(h.run(guide()))[0], "Subs");
  assert.deepEqual(Array.from(h.api.listSidebarEntries()), before);
});

test("pressing the same entry twice cancels, and reopening the screen forgets the pick", () => {
  const h = runtime();
  h.run(guide());
  const node = h.api.sidebarOrderNode();
  h.api.pressSidebarOrderRow(node.options[1].actionParams);
  h.api.pressSidebarOrderRow(node.options[1].actionParams);
  assert.deepEqual(h.config.sidebarContentsOrder, []);
  assert.ok(Array.from(node.options).every((o) => !o.hint));
  h.api.pressSidebarOrderRow(node.options[1].actionParams);
  let shown = 0;
  node.refresh(() => shown++);
  assert.equal(shown, 1);
  assert.ok(Array.from(node.options).every((o) => !o.hint));
});

test("a hidden entry keeps its place in the order and comes back there", () => {
  const h = runtime({ sidebarContentsOrder: ["FEsubscriptions", "FEwhat_to_watch", "SEARCH"], disabledSidebarContents: ["WHAT_TO_WATCH"] });
  assert.deepEqual(titles(h.run(guide())), ["Subs", "Search", "Shorts", "Alpha"], "unnamed entries stay, at the end");
  h.config.disabledSidebarContents = [];
  assert.deepEqual(titles(h.run(guide())), ["Subs", "Home", "Search", "Shorts", "Alpha"]);
});

test("only the account row is taken out of the top bar", () => {
  const h = runtime({ hideAccountOnSidebar: true });
  assert.deepEqual(JSON.parse(JSON.stringify(h.run(guide()).topbar.guideSectionRenderer.items)), [{ other: 1 }]);
});

test("destroy removes the hook; other responses are ignored", () => {
  const h = runtime({ sidebarContentsOrder: ["SEARCH"] });
  for (const r of [{}, { items: [] }, { items: [null] }, { items: [{ guideSectionRenderer: {} }] }, { contents: {} }]) h.run(r);
  h.api.initSidebarLayout();
  assert.equal(h.hooks.length, 1);
  h.api.destroySidebarLayout();
  assert.equal(h.hooks.length, 0);
});
