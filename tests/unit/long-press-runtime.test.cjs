const { blank, blankSyntax, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST, loadLockupHelper } = require("../support/module-source.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");

// Evaluate the real long-press module with its imports removed and its
// dependencies stubbed. Output is compared as JSON because the module runs in
// its own VM realm.
function loadLongPress() {
  const source = fs
    .readFileSync(path.join(ROOT, "mods/features/longPressMenu.js"), "utf8")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT_LIST, blank).replace(BLANK_EXPORT, blank);
  const ctx = chrome47.createContext({
    configRead: (key) => key === "enableLongPress",
    cloneJSON: (value) => JSON.parse(JSON.stringify(value)),
    longPressData: (data) => ({ longPress: data }),
    queueMenuItem: (payload) => ({
      menuServiceItemRenderer: {
        text: { runs: [{ text: "Add to Queue" }] },
        serviceEndpoint: {
          playlistEditEndpoint: { customAction: { action: "ADD_TO_QUEUE", parameters: payload } },
        },
      },
    }),
  });
  loadLockupHelper(ctx);
  vm.runInContext(source + "\n;globalThis.addLongPress = addLongPress;", ctx);
  return ctx.addLongPress;
}

function tile(overrides = {}) {
  const base = {
    tileRenderer: {
      style: "TILE_STYLE_YTLR_DEFAULT",
      contentId: "vid1",
      contentType: "VIDEO",
      onSelectCommand: { watchEndpoint: { videoId: "vid1" } },
      header: { tileHeaderRenderer: { thumbnail: { thumbnails: [{ url: "a", width: 100 }] } } },
      metadata: {
        tileMetadataRenderer: {
          title: { simpleText: "Title" },
          lines: [
            {
              lineRenderer: {
                items: [{ lineItemRenderer: { text: { runs: [{ text: "Channel" }] } } }],
              },
            },
          ],
        },
      },
    },
  };
  return Object.assign(base, overrides);
}

test("tiles with title, thumbnail and subtitle get a long-press payload", () => {
  const addLongPress = loadLongPress();
  const items = [tile()];
  addLongPress(items);
  const payload = items[0].tileRenderer.onLongPressCommand.longPress;
  assert.equal(payload.videoId, "vid1");
  assert.equal(payload.title, "Title");
  assert.equal(payload.subtitle, "Channel");
  assert.deepEqual(payload.thumbnails, [{ url: "a", width: 100 }]);
});

test("payload is a copy, not a reference into the response tree", () => {
  const addLongPress = loadLongPress();
  const items = [tile()];
  addLongPress(items);
  const payload = items[0].tileRenderer.onLongPressCommand.longPress;
  assert.notEqual(payload.item.tileRenderer.metadata, items[0].tileRenderer.metadata);
});

test("tiles missing metadata, thumbnail, subtitle or watch endpoint are left unchanged", () => {
  const addLongPress = loadLongPress();
  const noSubtitle = tile();
  noSubtitle.tileRenderer.metadata.tileMetadataRenderer.lines = [];
  const noMetadata = tile();
  delete noMetadata.tileRenderer.metadata;
  const noThumbnail = tile();
  delete noThumbnail.tileRenderer.header;
  const noWatch = tile();
  delete noWatch.tileRenderer.onSelectCommand.watchEndpoint;
  const items = [noSubtitle, noMetadata, noThumbnail, noWatch];
  const before = JSON.stringify(items);
  addLongPress(items);
  assert.equal(JSON.stringify(items), before);
});

test("an existing long-press menu gets one Add to Queue entry, never a duplicate", () => {
  const addLongPress = loadLongPress();
  const withMenu = tile();
  withMenu.tileRenderer.onLongPressCommand = {
    showMenuCommand: { menu: { menuRenderer: { items: [] } } },
  };
  const items = [withMenu];
  addLongPress(items);
  addLongPress(items);
  const menu = items[0].tileRenderer.onLongPressCommand.showMenuCommand.menu.menuRenderer.items;
  assert.equal(menu.length, 1);
  assert.equal(menu[0].menuServiceItemRenderer.text.runs[0].text, "Add to Queue");
});

test("a tile with YouTube's own long-press command keeps every native menu item", () => {
  const addLongPress = loadLongPress();
  const home = tile();
  // Native command whose menu is not in a shape we can append to: it must not be replaced.
  const nativeCommand = {
    showMenuCommand: {
      menu: { menuRenderer: { sections: [{ items: [{ text: "Not interested" }] }] } },
    },
  };
  home.tileRenderer.onLongPressCommand = nativeCommand;
  const before = JSON.stringify(home);
  addLongPress([home]);
  assert.equal(JSON.stringify(home), before);
  assert.equal(home.tileRenderer.onLongPressCommand, nativeCommand);
});

test("a native menu that is readable gets Add to Queue appended, keeping Not interested", () => {
  const addLongPress = loadLongPress();
  const home = tile();
  home.tileRenderer.onLongPressCommand = {
    showMenuCommand: {
      menu: {
        menuRenderer: {
          items: [
            { menuServiceItemRenderer: { text: { runs: [{ text: "Not interested" }] } } },
            { menuNavigationItemRenderer: { text: { runs: [{ text: "Go to channel" }] } } },
          ],
        },
      },
    },
  };
  addLongPress([home]);
  const labels = home.tileRenderer.onLongPressCommand.showMenuCommand.menu.menuRenderer.items.map(
    (i) => (i.menuServiceItemRenderer || i.menuNavigationItemRenderer).text.runs[0].text,
  );
  assert.deepEqual(labels, ["Not interested", "Go to channel", "Add to Queue"]);
});

// The menu YouTube loads on long press (get_panel, "PAcontext_menu"), as sent to a Tizen 5.5 TV.
function loadPanel(settings = {}) {
  const config = { enableLongPress: true, enableAudioOnlyMode: false, ...settings };
  const read = (rel) => blankSyntax(fs.readFileSync(path.join(ROOT, rel), "utf8"));
  const ctx = chrome47.createContext({
    configRead: (key) => config[key],
    configWrite() {},
    t: (key) => key,
    dispatchNativeCommand() {},
    hasNativeResolver: () => true,
    getHostBridge: () => null,
  });
  loadLockupHelper(ctx);
  const load = (rel, names) => vm.runInContext(`(function () {\n${read(rel)}\nObject.assign(globalThis, { ${names} });\n})();`, ctx, { filename: rel });
  load("mods/shared/responsePipeline.js", "registerNodeVisitor, run: runSinglePassVisitors");
  load("mods/ui/ytUI.js", "longPressData, queueMenuItem, videoDetailsMenuItem, hideChannelMenuItem, audioModeMenuItem, sbJumpHighlightMenuItem, sbUpvoteMenuItem, sbDownvoteMenuItem");
  load("mods/features/longPressMenu.js", "init: initLongPressPanel, destroy: destroyLongPressPanel");
  ctx.init();
  return { ctx, config };
}

const close = { signalServiceEndpoint: { signal: "CLIENT_SIGNAL", actions: [{ signalAction: { signal: "CLOSE_POPUP" } }] } };
const panelEntry = (content, command) => ({
  listItemViewModel: { title: { content }, rendererContext: { commandContext: { onTap: { innertubeCommand: { commandExecutorCommand: { commands: [close, command] } } } } } },
});
const panelResponse = (...entries) => ({
  content: {
    engagementPanelSectionListRenderer: {
      header: {
        overlayPanelHeaderRenderer: {
          image: { thumbnails: [{ url: "t", width: 320, height: 180 }] },
          title: { simpleText: "Title" },
          subtitle: { simpleText: "Cypress Ch. • @VtuberCypress" },
        },
      },
      content: { listViewModel: { listItems: entries } },
    },
  },
});
const play = panelEntry("Wiedergeben", { watchEndpoint: { videoId: "NBeZ_Gsf39A" } });
const added = (root) =>
  JSON.parse(JSON.stringify(root.content.engagementPanelSectionListRenderer.content.listViewModel.listItems))
    .map((e) => e.listItemViewModel)
    .map((e) => ({ title: e.title.content, commands: e.rendererContext.commandContext.onTap.innertubeCommand.commandExecutorCommand.commands }));

test("the menu loaded on long press gets AxoTube's entries once, built from its header", () => {
  const { ctx } = loadPanel();
  const root = panelResponse(play);
  ctx.run(root);
  ctx.run(root);
  const entries = added(root);
  assert.deepEqual(entries.map((e) => e.title), ["Wiedergeben", "menu.addToQueue", "menu.videoDetails", "menu.hideChannel"]);
  for (const entry of entries) assert.deepEqual(entry.commands[0], close, "every entry closes the menu first");
  const queued = entries[1].commands[1].playlistEditEndpoint.customAction.parameters.tileRenderer;
  assert.equal(queued.contentId, "NBeZ_Gsf39A");
  assert.equal(queued.onSelectCommand.watchEndpoint.videoId, "NBeZ_Gsf39A");
  assert.equal(entries[2].commands[1].signalAction.customAction.parameters.title, "Title");
  assert.deepEqual(entries[3].commands[1].signalAction.customAction, { action: "AXO_HIDE_CHANNEL", parameters: "Cypress Ch." });
});

test("the loaded menu keeps YouTube's own Not interested and follows the settings", () => {
  const settings = { enableLongPressFeedbackFallback: true, enableLongPressPlayFromStart: true };
  const { ctx, config } = loadPanel(settings);
  const without = panelResponse(play);
  ctx.run(without);
  assert.ok(added(without).some((e) => e.title === "Not interested"));
  assert.ok(added(without).some((e) => e.title === "Play from start" && e.commands[1].watchEndpoint.startTimeSeconds === 0));
  const native = panelResponse(play, panelEntry("Kein Interesse", { feedbackEndpoint: { feedbackToken: "x" } }));
  ctx.run(native);
  assert.equal(added(native).some((e) => e.title === "Not interested"), false);
  config.enableLongPress = false;
  const off = panelResponse(play);
  ctx.run(off);
  assert.equal(added(off).length, 1);
});

test("panels that are not a video's menu stay as they are", () => {
  const { ctx } = loadPanel();
  const channel = panelResponse(panelEntry("Zum Kanal", { browseEndpoint: { browseId: "UC1" } }));
  const noHeader = panelResponse(play);
  delete noHeader.content.engagementPanelSectionListRenderer.header;
  const before = JSON.stringify([channel, noHeader]);
  ctx.run(channel);
  ctx.run(noHeader);
  assert.equal(JSON.stringify([channel, noHeader]), before);
});
