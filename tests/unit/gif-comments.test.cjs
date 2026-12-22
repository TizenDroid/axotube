"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");

function stripEsm(src) {
  return src
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+default\s+/gm, "")
    .replace(/^\s*export\s+(?=(?:async\s+)?function|const|let|var|class)/gm, "")
    .replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, "");
}

function readGifCommentsCombined() {
  return [
    "mods/shared/innertubeClient.js",
    "mods/features/gifComments/styles.js",
    "mods/features/gifComments/parser.js",
    "mods/features/gifComments.js",
  ]
    .map((rel) => fs.readFileSync(path.join(ROOT, rel), "utf8"))
    .join("\n");
}

function loadGifCommentsModule(overrides) {
  const src = readGifCommentsCombined();
  const stripped = stripEsm(src);
  const exportsList = [
    "GIF_COMMENTS_STYLE_ID",
    "GIF_CACHE_MAX",
    "MAX_CONCURRENT_GIFS",
    "normalizeCommentText",
    "extractTvCommentGifStubs",
    "extractWebGifAttachments",
    "findDirectUnsupportedSlot",
    "matchCommentGifEntry",
    "initGifComments",
    "destroyGifComments",
    "clearGifCommentsCache",
  ];
  const sandbox = Object.assign(
    {
      console,
      Promise,
      JSON,
      Object,
      Array,
      String,
      Number,
      RegExp,
      Math,
      Date,
      Error,
      isFinite,
      decodeURIComponent,
      setTimeout,
      clearTimeout,
      configRead: () => true,
      configChangeEmitter: null,
      registerResponseHook: () => () => {},
      subscribeDom: () => () => {},
      subscribeElement: () => () => {},
      subscribeRoute: () => () => {},
      setStyle: () => true,
      removeStyle: () => true,
      isElementClosingOrHidden: () => false,
      isWatchPageActive: () => true,
      getCurrentVideoId: () => "",
    },
    overrides || {}
  );
  const code = `${stripped}\n({ ${exportsList.join(", ")} });`;
  return vm.runInNewContext(code, sandbox, { filename: "gifComments.js" });
}

// Minimal DOM implementation sufficient for slot matching, injection, cap, and unload tests.
function createFakeElement(tagName, attrs, textContent) {
  const attrMap = Object.create(null);
  if (attrs) {
    for (const k of Object.keys(attrs)) {
      attrMap[k] = String(attrs[k]);
    }
  }
  const el = {
    nodeType: 1,
    tagName: String(tagName || "div").toUpperCase(),
    parentNode: null,
    children: [],
    childNodes: [],
    style: {},
    className: attrMap.class || "",
    src: "",
    alt: "",
    _text: textContent || "",
    _rect: null,
    get textContent() {
      if (this.children.length === 0) return this._text;
      let out = this._text;
      for (const c of this.children) out += c.textContent;
      return out;
    },
    set textContent(v) {
      this._text = String(v == null ? "" : v);
      this.children = [];
      this.childNodes = [];
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrMap, name) ? attrMap[name] : null;
    },
    setAttribute(name, val) {
      attrMap[name] = String(val);
      if (name === "class") this.className = String(val);
      if (name === "src") this.src = String(val);
    },
    removeAttribute(name) {
      delete attrMap[name];
      if (name === "class") this.className = "";
    },
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      this.childNodes.push(child);
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) this.children.splice(idx, 1);
      const nIdx = this.childNodes.indexOf(child);
      if (nIdx !== -1) this.childNodes.splice(nIdx, 1);
      child.parentNode = null;
      return child;
    },
    getBoundingClientRect() {
      return this._rect || { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
    },
    querySelector(sel) {
      return el.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const selectors = sel.split(",").map((s) => s.trim()).filter(Boolean);
      const matches = [];
      const seen = new Set();
      function matchSimple(node, simple) {
        const tagMatch = /^([a-z0-9-]+)/i.exec(simple);
        if (tagMatch && node.tagName.toLowerCase() !== tagMatch[1].toLowerCase()) return false;
        const classRe = /\.([a-z0-9_-]+)/gi;
        let cm;
        while ((cm = classRe.exec(simple))) {
          const classes = String(node.className || "").split(/\s+/).filter(Boolean);
          if (!classes.includes(cm[1])) return false;
        }
        const idMatch = /#([a-z0-9_-]+)/i.exec(simple);
        if (idMatch && node.getAttribute("id") !== idMatch[1]) return false;
        const attrRe = /\[([a-z0-9_-]+)(?:="([^"]*)")?\]/gi;
        let am;
        while ((am = attrRe.exec(simple))) {
          const val = node.getAttribute(am[1]);
          if (val === null) return false;
          if (am[2] !== undefined && val !== am[2]) return false;
        }
        return true;
      }
      function walk(node) {
        for (const child of node.children) {
          for (const simple of selectors) {
            if (matchSimple(child, simple) && !seen.has(child)) {
              seen.add(child);
              matches.push(child);
              break;
            }
          }
          walk(child);
        }
      }
      walk(this);
      return matches;
    },
  };
  el.classList = {
    contains: (c) => String(el.className || "").split(/\s+/).filter(Boolean).includes(c),
    add: (c) => {
      const parts = String(el.className || "").split(/\s+/).filter(Boolean);
      if (!parts.includes(c)) parts.push(c);
      el.className = parts.join(" ");
    },
    remove: (c) => {
      const parts = String(el.className || "").split(/\s+/).filter(Boolean).filter((x) => x !== c);
      el.className = parts.join(" ");
    },
  };
  return el;
}

function createFakeDocument() {
  const body = createFakeElement("body");
  return {
    body,
    createElement: (tag) => createFakeElement(tag),
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    getElementById: (id) => body.querySelector(`#${id}`),
  };
}

function buildCommentNode({ author, time, body, includeDirectUnsupported, unsupportedText, top, bottom }) {
  const comment = createFakeElement("ytlr-comment-renderer");
  if (typeof top === "number" && typeof bottom === "number") {
    comment._rect = { top, bottom, left: 0, right: 400, width: 400, height: bottom - top };
  }

  const headerDiv = createFakeElement("div");
  const authorEl = createFakeElement("yt-formatted-string", { idomkey: "author-text" }, author || "");
  const timeEl = createFakeElement("yt-formatted-string", { idomkey: "published-time-text" }, time || "");
  headerDiv.appendChild(authorEl);
  headerDiv.appendChild(timeEl);
  comment.appendChild(headerDiv);

  const bodyDiv = createFakeElement("div");
  const bodyFmt = createFakeElement("yt-formatted-string");
  const bodySpan = createFakeElement("span", null, body || "");
  bodyFmt.appendChild(bodySpan);
  bodyDiv.appendChild(bodyFmt);
  comment.appendChild(bodyDiv);

  let directSlot = null;
  if (includeDirectUnsupported) {
    directSlot = createFakeElement(
      "yt-formatted-string",
      null,
      unsupportedText || "GIFs are not supported on this device"
    );
    comment.appendChild(directSlot);
  }

  const footer = createFakeElement("div", { idomkey: "comment-footer" });
  comment.appendChild(footer);

  return { comment, bodyFmt, directSlot };
}

async function flushAsync() {
  await new Promise((r) => setTimeout(r, 25));
}

test("exports match gifComments.entry.js contract and constants", () => {
  const mod = loadGifCommentsModule();
  assert.equal(mod.GIF_COMMENTS_STYLE_ID, "axotube-gif-comments-style");
  assert.equal(mod.GIF_CACHE_MAX, 100);
  assert.equal(mod.MAX_CONCURRENT_GIFS, 6);
  for (const name of [
    "normalizeCommentText",
    "extractTvCommentGifStubs",
    "extractWebGifAttachments",
    "findDirectUnsupportedSlot",
    "matchCommentGifEntry",
    "initGifComments",
    "destroyGifComments",
    "clearGifCommentsCache",
  ]) {
    assert.equal(typeof mod[name], "function", `missing export ${name}`);
  }
});

test("extractTvCommentGifStubs extracts real-shaped TVHTML5 stubs and ignores non-GIF comments", () => {
  const mod = loadGifCommentsModule();
  const tvResponse = {
    continuationContents: {
      itemSectionContinuation: {
        contents: [
          {
            commentThreadRenderer: {
              comment: {
                commentRenderer: {
                  commentId: "UgxPlainComment123",
                  authorText: { simpleText: "@PlainUser" },
                  contentText: { runs: [{ text: "No gif here" }] },
                  publishedTimeText: { runs: [{ text: "1 day ago" }] },
                },
              },
            },
          },
          {
            commentThreadRenderer: {
              comment: {
                commentRenderer: {
                  commentId: "UgxGifComment456",
                  authorText: { simpleText: "@GifLover" },
                  contentText: { runs: [{ text: "Wait for it..." }] },
                  publishedTimeText: { runs: [{ text: "2 hours ago" }] },
                  imageAttachmentViewModel: {
                    commentImageAttachmentViewModel: {
                      externalImageId: "ext_img_abc123",
                      unsupportedText: { content: "GIFs are not supported on this device" },
                      rendererContext: { loggingContext: {} },
                    },
                  },
                },
              },
            },
          },
        ],
      },
    },
  };

  const stubs = mod.extractTvCommentGifStubs(tvResponse);
  assert.equal(stubs.length, 1);
  assert.deepEqual({ ...stubs[0] }, {
    commentId: "UgxGifComment456",
    externalImageId: "ext_img_abc123",
    authorText: "@GifLover",
    bodyText: "Wait for it...",
    timeText: "2 hours ago",
    unsupportedText: "GIFs are not supported on this device",
  });
});

test("captures reloadContinuationData fallback and XHR continuation tokens, ignores pure zylon-focus mutations", async () => {
  const doc = createFakeDocument();
  const panel = createFakeElement("ytlr-engagement-panel-section-list-renderer");
  const vlist = createFakeElement("yt-dynamic-virtual-list");
  panel.appendChild(vlist);
  doc.body.appendChild(panel);

  const node = buildCommentNode({
    author: "@ReloadUser",
    time: "3m ago",
    body: "Initial reload gif",
    includeDirectUnsupported: true,
    top: 0,
    bottom: 80,
  });
  vlist.appendChild(node.comment);

  let responseHook = null;
  let domCb = null;
  let queryCalls = 0;
  const origQsa = doc.querySelectorAll.bind(doc);
  doc.querySelectorAll = (sel) => {
    queryCalls++;
    return origQsa(sel);
  };

  let sentBodies = [];
  const win = {
    location: { hostname: "localhost", hash: "#/watch?v=vidReload1" },
    innerHeight: 1080,
    fetch: async (url, init) => {
      sentBodies.push({ url, body: init && init.body ? JSON.parse(init.body) : null });
      return {
        ok: true,
        json: async () => ({
          frameworkUpdates: {
            entityBatchUpdate: {
              mutations: [
                {
                  entityKey: "sk1",
                  payload: {
                    commentSurfaceEntityPayload: {
                      key: "sk1",
                      imageAttachmentViewModel: {
                        commentImageAttachmentViewModel: {
                          externalImageId: "ext_reload_1",
                          width: 240,
                          height: 180,
                          image: {
                            sources: [
                              {
                                url: "https://i.ytimg.com/c_exp/UgxReload1/ext_reload_1_webp_animated_original_aspect_ratio.webp",
                              },
                            ],
                          },
                        },
                      },
                    },
                  },
                },
              ],
            },
          },
        }),
      };
    },
    XMLHttpRequest: function () {},
  };
  win.XMLHttpRequest.prototype = {
    open() {},
    send() {},
  };

  const mod = loadGifCommentsModule({
    window: win,
    document: doc,
    registerResponseHook: (fn) => {
      responseHook = fn;
      return () => {};
    },
    subscribeDom: (fn) => {
      domCb = fn;
      return () => {};
    },
    subscribeElement: () => () => {},
    subscribeRoute: () => () => {},
    isElementClosingOrHidden: () => false,
    isWatchPageActive: () => true,
    getCurrentVideoId: () => "vidReload1",
    setStyle: () => true,
    removeStyle: () => true,
  });

  mod.initGifComments();
  await flushAsync();

  // Pure zylon-focus class mutation on a tile must be ignored (zero extra querySelectorAll).
  const beforeFocusQueries = queryCalls;
  const tile = createFakeElement("ytlr-tile-renderer");
  domCb([{ type: "attributes", attributeName: "class", target: tile }]);
  await flushAsync();
  assert.equal(queryCalls, beforeFocusQueries, "must ignore pure .zylon-focus class mutations");

  // Initial /next response supplies reloadContinuationData fallback token.
  const initialNext = {
    engagementPanels: [
      {
        engagementPanelSectionListRenderer: {
          panelIdentifier: "engagement-panel-comments-section",
          content: {
            sectionListRenderer: {
              contents: [
                {
                  itemSectionRenderer: {
                    continuations: [
                      {
                        reloadContinuationData: { continuation: "RELOAD_TOK_99" },
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    ],
  };
  responseHook(initialNext, JSON.stringify(initialNext));

  // Subsequent TV comments batch with GIF stub replays RELOAD_TOK_99 on relative proxy URL.
  const tvBatch = {
    continuationContents: {
      itemSectionContinuation: {
        contents: [
          {
            commentThreadRenderer: {
              comment: {
                commentRenderer: {
                  commentId: "UgxReload1",
                  authorText: { simpleText: "@ReloadUser" },
                  contentText: { runs: [{ text: "Initial reload gif" }] },
                  publishedTimeText: { runs: [{ text: "3m ago" }] },
                  imageAttachmentViewModel: {
                    commentImageAttachmentViewModel: {
                      externalImageId: "ext_reload_1",
                      unsupportedText: { content: "GIFs are not supported on this device" },
                    },
                  },
                },
              },
            },
          },
        ],
      },
    },
  };
  responseHook(tvBatch, JSON.stringify(tvBatch));
  await flushAsync();

  assert.equal(sentBodies.length, 1);
  assert.equal(sentBodies[0].url, "/youtubei/v1/next?prettyPrint=false");
  assert.equal(sentBodies[0].body.continuation, "RELOAD_TOK_99");
  assert.equal(sentBodies[0].body.context.client.clientName, "WEB");
  assert.equal(doc.querySelectorAll(".axo-gif-comment-img").filter((im) => !!im.src).length, 1);

  mod.destroyGifComments();
  assert.equal(win.XMLHttpRequest.prototype.open.__axoGifCommentsWrapped, undefined);
  assert.equal(win.XMLHttpRequest.prototype.send.__axoGifCommentsWrapped, undefined);
});

test("extractWebGifAttachments extracts animated WebP URLs and rejects unsafe schemes", () => {
  const mod = loadGifCommentsModule();
  const gifUrl =
    "https://i.ytimg.com/c_exp/UgxGifComment456/ext_img_abc123_webp_animated_original_aspect_ratio.webp?sqp=abc&rs=def";
  const webResponse = {
    frameworkUpdates: {
      entityBatchUpdate: {
        mutations: [
          {
            entityKey: "surface_key_1",
            payload: {
              commentSurfaceEntityPayload: {
                key: "surface_key_1",
                imageAttachmentViewModel: {
                  commentImageAttachmentViewModel: {
                    externalImageId: "ext_img_abc123",
                    width: 480,
                    height: 270,
                    aspectRatio: 1.777,
                    image: {
                      sources: [{ url: gifUrl }],
                    },
                  },
                },
              },
            },
          },
          {
            entityKey: "surface_key_bad",
            payload: {
              commentSurfaceEntityPayload: {
                key: "surface_key_bad",
                imageAttachmentViewModel: {
                  commentImageAttachmentViewModel: {
                    externalImageId: "ext_bad",
                    image: {
                      sources: [{ url: "javascript:alert(1)" }],
                    },
                  },
                },
              },
            },
          },
          {
            entityKey: "vm_1",
            payload: {
              commentViewModel: {
                commentId: "UgxGifComment456",
                commentSurfaceKey: "surface_key_1",
              },
            },
          },
          {
            entityKey: "entity_1",
            payload: {
              commentEntityPayload: {
                key: "entity_1",
                properties: {
                  commentId: "UgxGifComment456",
                  content: { content: "Wait for it..." },
                  publishedTime: "2 hours ago",
                },
                author: {
                  displayName: "@GifLover",
                },
              },
            },
          },
        ],
      },
    },
  };

  const attachments = mod.extractWebGifAttachments(webResponse);
  assert.equal(attachments.length, 1);
  assert.equal(attachments[0].url, gifUrl);
  assert.equal(attachments[0].externalImageId, "ext_img_abc123");
  assert.equal(attachments[0].commentId, "UgxGifComment456");
  assert.equal(attachments[0].width, 480);
  assert.equal(attachments[0].height, 270);
  assert.equal(attachments[0].authorText, "@GifLover");
  assert.equal(attachments[0].bodyText, "Wait for it...");
  assert.equal(attachments[0].timeText, "2 hours ago");
});

test("findDirectUnsupportedSlot matches direct child and ignores quoted text inside body div", () => {
  const mod = loadGifCommentsModule();

  // Comment literally quoting "GIFs are not supported on this device" (verified on LyHdZe5GFd8).
  const quoted = buildCommentNode({
    author: "@Quoter",
    time: "5 hours ago",
    body: "GIFs are not supported on this device",
    includeDirectUnsupported: false,
  });
  assert.equal(mod.findDirectUnsupportedSlot(quoted.comment), null);

  // Real GIF attachment comment with direct-child <yt-formatted-string> slot.
  const real = buildCommentNode({
    author: "@GifPoster",
    time: "1 hour ago",
    body: "Look at this",
    includeDirectUnsupported: true,
    unsupportedText: "GIFs are not supported on this device",
  });
  const slot = mod.findDirectUnsupportedSlot(real.comment);
  assert.equal(slot, real.directSlot);
});

test("matchCommentGifEntry matches by author, body snippet, and time tie-breaker", () => {
  const mod = loadGifCommentsModule();
  const entries = [
    {
      url: "https://i.ytimg.com/c_exp/1/a.webp",
      authorText: "@Alice",
      bodyText: "This is a really great reaction gif for everyone watching",
      timeText: "2 hours ago",
    },
    {
      url: "https://i.ytimg.com/c_exp/2/b.webp",
      authorText: "@Bob",
      bodyText: "Same text",
      timeText: "3 hours ago",
    },
    {
      url: "https://i.ytimg.com/c_exp/3/c.webp",
      authorText: "@Bob",
      bodyText: "Same text",
      timeText: "10 minutes ago",
    },
  ];

  // Snippet match
  const m1 = mod.matchCommentGifEntry(
    "@Alice",
    "This is a really great reaction...",
    "",
    entries
  );
  assert.equal(m1 && m1.url, "https://i.ytimg.com/c_exp/1/a.webp");

  // Time tie-breaker when same author + body
  const m2 = mod.matchCommentGifEntry("@Bob", "Same text", "10 minutes ago", entries);
  assert.equal(m2 && m2.url, "https://i.ytimg.com/c_exp/3/c.webp");

  // Conflicting author must not match even if single entry
  const single = [entries[0]];
  assert.equal(mod.matchCommentGifEntry("@Charlie", "Different", "1 day ago", single), null);
});

test("end-to-end replay dedupe, MAX_CONCURRENT_GIFS=6 cap, and img.src unload on panel close, video change, and destroy", async () => {
  const doc = createFakeDocument();
  const panel = createFakeElement("ytlr-engagement-panel-section-list-renderer");
  panel._rect = { top: 0, bottom: 1000, left: 0, right: 500, width: 500, height: 1000 };
  const vlist = createFakeElement("yt-dynamic-virtual-list");
  panel.appendChild(vlist);
  doc.body.appendChild(panel);

  const count = 8;
  const tvContents = [];
  const webMutations = [];
  const slotRefs = [];

  for (let i = 0; i < count; i++) {
    const cid = `UgxC${i}`;
    const eid = `ext_${i}`;
    const author = `@User${i}`;
    const body = `Comment body ${i}`;
    const time = `${i + 1}h ago`;
    const url = `https://i.ytimg.com/c_exp/${cid}/${eid}_webp_animated_original_aspect_ratio.webp`;

    const node = buildCommentNode({
      author,
      time,
      body,
      includeDirectUnsupported: true,
      top: i * 100,
      bottom: i * 100 + 80,
    });
    vlist.appendChild(node.comment);
    slotRefs.push(node.directSlot);

    tvContents.push({
      commentThreadRenderer: {
        comment: {
          commentRenderer: {
            commentId: cid,
            authorText: { simpleText: author },
            contentText: { runs: [{ text: body }] },
            publishedTimeText: { runs: [{ text: time }] },
            imageAttachmentViewModel: {
              commentImageAttachmentViewModel: {
                externalImageId: eid,
                unsupportedText: { content: "GIFs are not supported on this device" },
              },
            },
          },
        },
      },
    });

    webMutations.push({
      entityKey: `surf_${i}`,
      payload: {
        commentSurfaceEntityPayload: {
          key: `surf_${i}`,
          imageAttachmentViewModel: {
            commentImageAttachmentViewModel: {
              externalImageId: eid,
              width: 320,
              height: 180,
              image: { sources: [{ url }] },
            },
          },
        },
      },
    });
    webMutations.push({
      entityKey: `cvm_${i}`,
      payload: {
        commentViewModel: {
          commentId: cid,
          commentSurfaceKey: `surf_${i}`,
        },
      },
    });
  }

  let responseHook = null;
  let routeCb = null;
  let domCb = null;
  let panelHidden = false;
  let currentVid = "LyHdZe5GFd8";
  let fetchCalls = 0;

  const win = {
    location: { hostname: "www.youtube.com", hash: "#/watch?v=LyHdZe5GFd8" },
    innerHeight: 1080,
    fetch: async () => {
      fetchCalls++;
      return {
        ok: true,
        json: async () => ({
          frameworkUpdates: { entityBatchUpdate: { mutations: webMutations } },
        }),
      };
    },
    XMLHttpRequest: function () {},
  };
  win.XMLHttpRequest.prototype = {
    open() {},
    send() {},
  };

  const styles = new Map();
  const mod = loadGifCommentsModule({
    window: win,
    document: doc,
    registerResponseHook: (fn) => {
      responseHook = fn;
      return () => {
        responseHook = null;
      };
    },
    subscribeDom: (fn) => {
      domCb = fn;
      return () => {
        domCb = null;
      };
    },
    subscribeRoute: (fn) => {
      routeCb = fn;
      return () => {
        routeCb = null;
      };
    },
    subscribeElement: () => () => {},
    isElementClosingOrHidden: () => panelHidden,
    isWatchPageActive: () => win.location.hash.indexOf("#/watch") === 0,
    getCurrentVideoId: () => currentVid,
    setStyle: (id, css) => {
      styles.set(id, css);
      return true;
    },
    removeStyle: (id) => {
      styles.delete(id);
      return true;
    },
  });

  mod.initGifComments();
  assert.ok(styles.has(mod.GIF_COMMENTS_STYLE_ID));

  // Simulate outgoing TVHTML5 /next POST carrying continuation token.
  await win.fetch("/youtubei/v1/next?prettyPrint=false", {
    method: "POST",
    body: JSON.stringify({
      context: { client: { clientName: "TVHTML5" } },
      continuation: "TOK_BATCH_1",
    }),
  });
  assert.equal(fetchCalls, 1);

  const tvPayload = {
    continuationContents: {
      itemSectionContinuation: {
        contents: tvContents,
      },
    },
  };
  const tvRaw = JSON.stringify(tvPayload);

  // First response triggers exactly 1 WEB replay.
  responseHook(tvPayload, tvRaw);
  await flushAsync();
  assert.equal(fetchCalls, 2, "must trigger exactly one WEB replay");

  // Duplicate TV response for same token must not fire another replay.
  responseHook(tvPayload, tvRaw);
  await flushAsync();
  assert.equal(fetchCalls, 2, "must dedupe replay per continuation token");

  // Verify MAX_CONCURRENT_GIFS = 6 cap.
  const imgs = doc.querySelectorAll(".axo-gif-comment-img");
  assert.equal(imgs.length, 8);
  const loaded = imgs.filter((im) => im.getAttribute("data-axo-gif-loaded") === "1" && im.src);
  const unloaded = imgs.filter((im) => !im.src && !im.getAttribute("data-axo-gif-loaded"));
  assert.equal(loaded.length, 6, "at most 6 GIFs may have img.src assigned concurrently");
  assert.equal(unloaded.length, 2, "excess GIFs must stay unloaded placeholders");

  // Panel close must immediately clear img.src and restore original slots.
  panelHidden = true;
  domCb([{ type: "attributes", attributeName: "class", target: panel }]);
  await flushAsync();
  assert.equal(doc.querySelectorAll(".axo-gif-comment-wrap").length, 0);
  for (const im of imgs) {
    assert.equal(im.src, "");
    assert.equal(im.getAttribute("data-axo-gif-loaded"), null);
  }
  assert.equal(slotRefs[0].classList.contains("axo-gif-comment-slot"), false);

  // Reopen panel and re-hydrate from cache (no extra network call).
  panelHidden = false;
  domCb([{ type: "attributes", attributeName: "class", target: panel }]);
  await flushAsync();
  assert.equal(fetchCalls, 2);
  assert.equal(doc.querySelectorAll(".axo-gif-comment-img").filter((im) => !!im.src).length, 6);

  // Video change clears active GIFs and unloads images.
  currentVid = "OtherVideo9";
  win.location.hash = "#/watch?v=OtherVideo9";
  routeCb();
  await flushAsync();
  assert.equal(doc.querySelectorAll(".axo-gif-comment-wrap").length, 0);

  // Re-hydrate on same video to verify destroyGifComments() cleans up style, interceptors, and DOM.
  responseHook(tvPayload, tvRaw);
  await flushAsync();
  assert.equal(doc.querySelectorAll(".axo-gif-comment-img").filter((im) => !!im.src).length, 6);

  mod.destroyGifComments();
  assert.equal(doc.querySelectorAll(".axo-gif-comment-wrap").length, 0);
  assert.equal(styles.has(mod.GIF_COMMENTS_STYLE_ID), false);
  assert.equal(win.fetch.__axoGifCommentsWrapped, undefined, "fetch wrapper must be restored");
});

test("gifComments supports sortFilterSubMenuRenderer fallback, aspect-ratio pre-sizing, and D-pad cap re-hydration", () => {
  const src = readGifCommentsCombined();
  assert.ok(src.includes("sortFilterSubMenuRenderer"), "must check sortFilterSubMenuRenderer fallback");
  assert.ok(src.includes("wrap.style.width"), "must pre-size wrapper from aspectRatio");
  assert.ok(src.includes("currentVideoEntries.length > MAX_CONCURRENT_GIFS"), "must re-hydrate evicted GIFs on D-pad focus");
});

test("gifComments uses compact virtual-list sizing and scans secondary Comment Details panels at detail size", () => {
  const src = readGifCommentsCombined();
  assert.ok(src.includes("LIST_MAX_H = 40"), "list-view GIFs must be capped at 40px height to prevent virtual-list overlap");
  assert.ok(src.includes("DETAIL_MAX_H = 148"), "detail-view GIFs must allow larger 148px height");
  assert.ok(src.includes("ytlr-overlay-panel-renderer"), "PANEL_SELECTOR must include overlay panels for Comment Details");
  assert.ok(src.includes("ytlr-comment-detail-renderer"), "COMMENT_SELECTOR must include detail comment renderers");
  assert.ok(src.includes("findOpenCommentsPanels"), "must scan all open comment/detail panels");
});
