// "Hide rows below player": all watch-next rows and the token that
// would load more go away, the AxoTube queue row stays, and the placeholder
// style follows the setting.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadBundle } = require("../helpers/adblockBundle.cjs");
const { blank, BLANK_IMPORT, BLANK_EXPORT } = require("../support/module-source.cjs");

const tile = (id) => ({ tileRenderer: { contentId: id } });
const row = (id) => ({ shelfRenderer: { content: { horizontalListRenderer: { items: [tile(id)] } } } });
const watchNext = () => ({
  contents: {
    singleColumnWatchNextResults: {
      autoplay: { next: "v2" },
      pivot: {
        sectionListRenderer: {
          contents: [row("a"), row("b")],
          continuations: [{ nextContinuationData: { continuation: "token" } }],
        },
      },
    },
  },
});

function run(settings, json, queued) {
  const { filters, ctx } = loadBundle(Object.assign({ enableShorts: true }, settings), {
    queuedVideos: { videos: queued || [], lastVideoId: null },
  });
  ctx.ShelfRenderer = (title, items) => ({ queueRow: title, items });
  filters[0](json, "");
  return json.contents.singleColumnWatchNextResults;
}

test("off: rows and continuation stay", () => {
  const list = run({ hideWatchPageRows: false }, watchNext()).pivot.sectionListRenderer;
  assert.equal(list.contents.length, 2);
  assert.equal(list.continuations.length, 1);
});

test("on: all rows and the continuation are removed, autoplay stays", () => {
  const next = run({ hideWatchPageRows: true }, watchNext());
  assert.equal(next.pivot.sectionListRenderer.contents.length, 0);
  assert.equal(next.pivot.sectionListRenderer.continuations.length, 0);
  assert.deepEqual(next.autoplay, { next: "v2" });
});

test("on with queued videos: only the queue row is left", () => {
  const list = run({ hideWatchPageRows: true }, watchNext(), [tile("q1")]).pivot.sectionListRenderer;
  assert.equal(list.contents.length, 1);
  assert.equal(list.contents[0].queueRow, "Queued Videos");
  assert.equal(list.contents[0].items[1].tileRenderer.contentId, "q1");
  assert.equal(list.continuations.length, 0);
});

test("on: browse pages are not touched", () => {
  const json = {
    contents: {
      tvBrowseRenderer: {
        content: { tvSurfaceContentRenderer: { content: { sectionListRenderer: { contents: [row("a")] } } } },
      },
    },
  };
  const { filters } = loadBundle({ enableShorts: true, hideWatchPageRows: true });
  filters[0](json, "");
  assert.equal(
    json.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content.sectionListRenderer.contents.length,
    1,
  );
});

test("placeholder and controls styles follow the setting and the rows; destroy cleans up", () => {
  const cfg = { hideWatchPageRows: false };
  const styles = {};
  const listeners = [];
  const src = fs
    .readFileSync(path.join(__dirname, "../../mods/features/watchPageRowsHider.js"), "utf8")
    .replace(BLANK_IMPORT, blank)
    .replace(BLANK_EXPORT, blank);
  const api = new Function(
    "configRead", "configChangeEmitter", "setStyle", "removeStyle",
    src + "\n;return { init: initWatchPageRowsHider, destroy: destroyWatchPageRowsHider, fit: fitWatchControls };",
  )(
    (k) => cfg[k],
    {
      addEventListener: (_t, fn) => listeners.push(fn),
      removeEventListener: (_t, fn) => listeners.splice(listeners.indexOf(fn), 1),
    },
    (id, css) => { styles[id] = css; },
    (id) => { delete styles[id]; },
  );
  const set = (value) => {
    cfg.hideWatchPageRows = value;
    listeners.forEach((fn) => fn({ detail: { key: "hideWatchPageRows" } }));
  };

  api.init();
  api.init();
  assert.equal(listeners.length, 1);
  assert.deepEqual(Object.keys(styles), []);
  set(true);
  assert.match(Object.values(styles)[0], /ytlr-pivot ytlr-ghost-surface/);
  set(false);
  assert.deepEqual(Object.keys(styles), []);
  set(true);

  const moved = () => /yt-focus-container \{ margin-top/.test(Object.values(styles).join());
  assert.equal(moved(), false);
  api.fit({ contents: [] });
  assert.equal(moved(), true);
  set(false);
  assert.equal(moved(), false);
  set(true);
  assert.equal(moved(), true);
  api.fit({ contents: [{ queueRow: true }] });
  assert.equal(moved(), false, "a queue row needs the space");
  api.fit({ contents: [] });

  api.destroy();
  assert.deepEqual(Object.keys(styles), []);
  assert.equal(listeners.length, 0);
});
