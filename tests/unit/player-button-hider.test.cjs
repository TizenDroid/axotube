"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const read = (rel) =>
  fs
    .readFileSync(path.join(ROOT, rel), "utf8")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank)
    .replace(BLANK_EXPORT, blank);

const OPTIONS = Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, "settings/playback.json"), "utf8")).hiddenPlayerButtons.options);
const T = "TRANSPORT_CONTROLS_BUTTON_TYPE_";
const plain = (value) => JSON.parse(JSON.stringify(value));

function load(hidden, extra = {}) {
  const config = Object.assign({ hiddenPlayerButtons: hidden, enablePatchingVideoPlayer: true }, extra.config);
  const logs = [];
  const ctx = vm.createContext({
    console,
    window: extra.window || {},
    configRead: (key) => config[key],
    configChangeEmitter: null,
    debugLogsOn: () => !!extra.debug,
    debugLog: (...args) => logs.push(args),
    t: (key) => key,
    ButtonRenderer: (disabled, text, iconType, command) => ({ text, icon: { iconType }, command }),
    getLoopButtonLabel: () => "loop",
    hasChaptersForVideo: () => true,
    isSpeedControlAllowed: () => true,
  });
  const files = ["mods/shared/responsePipeline.js", "mods/features/playerButtonHider.js"].concat(extra.files || []);
  vm.runInContext(
    files.map((f) => `(function () {\n${read(f)}\n${f.includes("customUI") ? "globalThis.applyPatches = applyPatches;" : ""}
      ${f.includes("Pipeline") ? "Object.assign(globalThis, { registerNodeVisitor, runSinglePassVisitors, getPipelineMetrics });" : ""}
      ${f.includes("ButtonHider") ? "Object.assign(globalThis, { initPlayerButtonHider, destroyPlayerButtonHider, filterPlayerButtons, isPlayerButtonHidden, BUTTON_PATTERNS });" : ""}
      ${f.includes("ASTParser") ? "globalThis.extractAssignedFunctions = extractAssignedFunctions;" : ""}
    })();`).join("\n"),
    ctx,
  );
  return { ctx, config, logs };
}

const button = (type, renderer, key = "buttonRenderer") => ({ type: type && T + type, button: { [key]: renderer || {} } });

function watchResponse() {
  return {
    transportControls: {
      transportControlsRenderer: {
        skipPreviousButton: { buttonRenderer: { icon: { iconType: "SKIP_PREVIOUS" } } },
        skipNextButton: { buttonRenderer: { icon: { iconType: "SKIP_NEXT" } } },
        promotedActions: [
          button("FEATURED_ACTION", { command: { ypcGetMembershipOfferEndpoint: {} } }),
          button("SPONSORBLOCK_HIGHLIGHT", { icon: { iconType: "SKIP_NEXT" }, command: { customAction: {} } }),
          button("COMMENTS", { command: { showEngagementPanelEndpoint: { panelIdentifier: "comment-item-section" } } }),
        ],
        engagementActions: [
          button("ABOUT_BUTTON", { command: { showEngagementPanelEndpoint: { identifier: { tag: "video-description-ep-identifier" } } } }),
          button("LIKE_BUTTON", { likeCount: 5 }, "likeButtonRenderer"),
          button("SUBSCRIBE_BUTTON", {}, "subscribeButtonRenderer"),
          button("ADD_TO_PLAYLIST", { icon: { iconType: "PLAYLIST_ADD" } }),
        ],
        settingActions: [button("CAPTIONS"), button("PLAYBACK_SETTINGS")],
      },
    },
  };
}

function run(ctx, response) {
  ctx.runSinglePassVisitors(response, { text: JSON.stringify(response) });
  const row = response.transportControls.transportControlsRenderer;
  const names = [];
  for (const key of ["promotedActions", "engagementActions", "settingActions"]) {
    for (const item of row[key]) names.push(item.type.slice(T.length));
  }
  if (row.skipPreviousButton) names.push("<previous>");
  if (row.skipNextButton) names.push("<next>");
  return names;
}

test("nothing is hidden and no response is walked by default", () => {
  const { ctx } = load([]);
  ctx.initPlayerButtonHider();
  const response = watchResponse();
  run(ctx, response);
  assert.deepEqual(plain(response), plain(watchResponse()));
  assert.equal(ctx.getPipelineMetrics().passCount, 0);
  const items = [button("LIKE_BUTTON")];
  assert.equal(ctx.filterPlayerButtons(items), items);
});

// Without Custom buttons, where the response decides on Previous and Next as well.
const STOCK = { config: { enablePatchingVideoPlayer: false } };

test("each choice hides exactly its own button", () => {
  const expected = {
    join: "FEATURED_ACTION",
    subscribe: "SUBSCRIBE_BUTTON",
    thumbs: "LIKE_BUTTON",
    save: "ADD_TO_PLAYLIST",
    comments: "COMMENTS",
    description: "ABOUT_BUTTON",
    previous: "<previous>",
    next: "<next>",
  };
  const all = run(load([]).ctx, watchResponse());
  assert.deepEqual(OPTIONS, Object.keys(expected));
  assert.deepEqual(Object.keys(load([]).ctx.BUTTON_PATTERNS), OPTIONS);
  for (const name of OPTIONS) {
    const { ctx } = load([name], STOCK);
    ctx.initPlayerButtonHider();
    assert.deepEqual(run(ctx, watchResponse()), all.filter((n) => n !== expected[name]), name);
  }
});

test("everything hidden keeps the settings, captions and AxoTube's own buttons", () => {
  const { ctx } = load(OPTIONS, STOCK);
  ctx.initPlayerButtonHider();
  assert.deepEqual(run(ctx, watchResponse()), ["SPONSORBLOCK_HIGHLIGHT", "CAPTIONS", "PLAYBACK_SETTINGS"]);
  const own = ["SPEED", "LOOP", "CHAPTERS", "CINEMA_ZOOM", "PIP", "SUPER_THANKS", "ASK"].map((n) => button(n));
  assert.equal(ctx.filterPlayerButtons(own), own);
});

test("unknown choices and odd items are ignored", () => {
  const { ctx } = load(["constructor", "gone", "thumbs"]);
  const items = [null, 5, {}, { button: null }, button("LIKE_BUTTON")];
  assert.equal(ctx.filterPlayerButtons(items).length, 4);
  assert.equal(ctx.filterPlayerButtons(undefined), undefined);
});

test("detailed logs name the buttons, and destroy stops the filter", () => {
  const { ctx, logs } = load(["save"], { debug: true });
  ctx.initPlayerButtonHider();
  run(ctx, watchResponse());
  assert.ok(logs.some((l) => l[0] === "playback" && l[2] === "engagementActions" && l[3] === 4 && l[5] === 3 && /LIKE_BUTTON/.test(l[6])));
  ctx.destroyPlayerButtonHider();
  assert.ok(run(ctx, watchResponse()).includes("ADD_TO_PLAYLIST"));
});

function playerRow(hidden, slots) {
  function Row() {
    this.settings = function () { return [{ type: "TRANSPORT_CONTROLS_BUTTON_TYPE_PLAYBACK_SETTINGS" }]; };
    this.previous = function () { return this.props.skipNextButton ? this.props.skipPreviousButton : null; };
    this.next = function () { return this.props.skipPreviousButton ? this.props.skipNextButton : null; };
    this.engagement = function () { return this.props.data.engagementActions; };
  }
  const window = { _yttv: { row: Row } };
  const { ctx } = load(hidden, {
    window,
    files: ["mods/utils/ASTParser.js", "mods/ui/customUI.js"],
    config: { enableSpeedControlsButton: true, enableLoopButton: true },
  });
  assert.equal(ctx.applyPatches(), true);
  const row = new window._yttv.row();
  row.props = { ...slots, data: { engagementActions: [button("LIKE_BUTTON"), button("SUBSCRIBE_BUTTON")] } };
  return row;
}

test("the player row keeps chosen buttons hidden and adds AxoTube's own", () => {
  assert.equal(playerRow([]).engagement().length, 3);
  const row = playerRow(["thumbs"]);
  assert.deepEqual(plain(row.engagement().map((i) => i.type.slice(T.length))), ["SUBSCRIBE_BUTTON", "SPEED"]);
  assert.equal(row.engagement(), row.engagement(), "same array on every render");
  assert.deepEqual(plain(row.settings().map((i) => i.type.slice(T.length))), ["LOOP", "PLAYBACK_SETTINGS"]);
});

test("Previous and Next are shown by default and hidden one by one, also YouTube's own", () => {
  const native = (iconType) => ({ native: true, buttonRenderer: { icon: { iconType } } });
  const youtube = { skipPreviousButton: native("SKIP_PREVIOUS"), skipNextButton: native("SKIP_NEXT") };
  for (const slots of [undefined, youtube]) {
    const shows = (hidden) => {
      const row = playerRow(hidden, slots);
      return [row.previous(), row.next()].map((b) => (b ? (b.native ? "youtube" : "axotube") : "hidden"));
    };
    const own = slots ? "youtube" : "axotube";
    assert.deepEqual(shows([]), [own, own]);
    assert.deepEqual(shows(["previous"]), ["hidden", own]);
    assert.deepEqual(shows(["next"]), [own, "hidden"]);
    assert.deepEqual(shows(["previous", "next"]), ["hidden", "hidden"]);
  }
});

test("with Custom buttons on, YouTube's fields for Previous and Next stay in the response", () => {
  const { ctx } = load(["previous"]);
  ctx.initPlayerButtonHider();
  const names = run(ctx, watchResponse());
  assert.ok(names.includes("<previous>") && names.includes("<next>"));
});
