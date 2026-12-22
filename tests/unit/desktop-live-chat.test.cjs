const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");
const acorn = require("acorn");

function stripEsm(relPath) {
  const src = fs.readFileSync(path.join(ROOT, relPath), "utf8");
  return src
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+(?=(?:function|var|let|const|class)\b)/gm, "")
    .replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, "");
}

function createFakeElement(tagName, doc) {
  const listeners = {};
  const attrs = {};
  const style = {};
  const el = {
    nodeType: 1,
    tagName: String(tagName || "div").toUpperCase(),
    id: "",
    className: "",
    children: [],
    parentNode: null,
    style: style,
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 300,
    _text: "",
    get firstChild() {
      return el.children.length ? el.children[0] : null;
    },
    get textContent() {
      if (!el.children.length) return el._text;
      let out = el._text;
      for (let i = 0; i < el.children.length; i++) {
        out += el.children[i].textContent || "";
      }
      return out;
    },
    set textContent(val) {
      el.children = [];
      el._text = val === null || val === undefined ? "" : String(val);
    },
    set innerHTML(_v) {
      throw new Error("innerHTML is forbidden in liveChat.js!");
    },
    get innerHTML() {
      throw new Error("innerHTML is forbidden in liveChat.js!");
    },
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode && typeof child.parentNode.removeChild === "function") {
        child.parentNode.removeChild(child);
      }
      child.parentNode = el;
      el.children.push(child);
      if (child.id) doc._byId[child.id] = child;
      el.scrollHeight = el.children.length * 24;
      return child;
    },
    removeChild(child) {
      const idx = el.children.indexOf(child);
      if (idx !== -1) {
        el.children.splice(idx, 1);
        child.parentNode = null;
        if (child.id && doc._byId[child.id] === child) {
          delete doc._byId[child.id];
        }
      }
      el.scrollHeight = el.children.length * 24;
      return child;
    },
    setAttribute(k, v) {
      const key = String(k);
      const val = String(v);
      attrs[key] = val;
      if (key === "id") {
        el.id = val;
        if (el.parentNode) doc._byId[val] = el;
      } else if (key === "class") {
        el.className = val;
      }
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
    },
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners[type]) return;
      const idx = listeners[type].indexOf(fn);
      if (idx !== -1) listeners[type].splice(idx, 1);
    },
    dispatchEvent(ev) {
      const evt = ev || { type: "" };
      evt.stopPropagation = evt.stopPropagation || function () {};
      evt.preventDefault = evt.preventDefault || function () {};
      const list = (listeners[evt.type] || []).slice();
      for (let i = 0; i < list.length; i++) {
        list[i](evt);
      }
    },
    click() {
      el.dispatchEvent({ type: "click" });
    },
    classList: {
      contains(cls) {
        return (" " + el.className + " ").indexOf(" " + cls + " ") !== -1;
      },
      add(cls) {
        if (!el.classList.contains(cls)) {
          el.className = el.className ? el.className + " " + cls : cls;
        }
      },
      remove(cls) {
        const parts = el.className.split(/\s+/).filter((p) => p && p !== cls);
        el.className = parts.join(" ");
      },
    },
    querySelectorAll(tag) {
      const wanted = String(tag).toUpperCase();
      const out = [];
      function walk(node) {
        for (let i = 0; i < (node.children || []).length; i++) {
          const c = node.children[i];
          if (c.tagName === wanted) out.push(c);
          walk(c);
        }
      }
      walk(el);
      return out;
    },
  };
  return el;
}

function createFakeEnv(opts = {}) {
  const cfg = Object.assign(
    {
      enableDesktopLiveChat: true,
      enableCompactLiveChat: false,
      hideLiveSuperChats: false,
    },
    opts.config || {}
  );

  const doc = {
    hidden: !!opts.hidden,
    _byId: {},
    createElement(tag) {
      return createFakeElement(tag, doc);
    },
    createTextNode(text) {
      return {
        nodeType: 3,
        tagName: "#TEXT",
        parentNode: null,
        textContent: String(text),
      };
    },
    getElementById(id) {
      return doc._byId[id] || null;
    },
    querySelector() {
      return null;
    },
  };
  doc.head = createFakeElement("head", doc);
  doc.body = createFakeElement("body", doc);

  const videoListeners = {};
  const video = Object.assign(
    {
      duration: Infinity,
      paused: false,
      seekable: { length: 1, end: () => 100 },
      addEventListener(type, fn) {
        if (!videoListeners[type]) videoListeners[type] = [];
        videoListeners[type].push(fn);
      },
      removeEventListener(type, fn) {
        if (!videoListeners[type]) return;
        const idx = videoListeners[type].indexOf(fn);
        if (idx !== -1) videoListeners[type].splice(idx, 1);
      },
      emit(type) {
        const list = (videoListeners[type] || []).slice();
        for (let i = 0; i < list.length; i++) list[i]();
      },
    },
    opts.video || {}
  );

  const configListeners = [];
  const configChangeEmitter = {
    addEventListener(type, fn) {
      if (type === "configChange") configListeners.push(fn);
    },
    removeEventListener(type, fn) {
      const idx = configListeners.indexOf(fn);
      if (idx !== -1) configListeners.splice(idx, 1);
    },
    emit(key, value) {
      cfg[key] = value;
      const list = configListeners.slice();
      for (let i = 0; i < list.length; i++) {
        list[i]({ detail: { key, value } });
      }
    },
    listenerCount() {
      return configListeners.length;
    },
  };

  const styles = {};
  const xhrs = [];
  const timeouts = [];
  const intervals = [];
  const unsubCounts = { route: 0, visibility: 0, watchLeave: 0, videoChange: 0, key: 0 };
  const handlers = { route: null, visibility: null, watchLeave: null, videoChange: null, key: null };

  let watchActive = opts.watchActive !== undefined ? opts.watchActive : true;
  let controlsVisible = opts.controlsVisible !== undefined ? opts.controlsVisible : true;
  let currentVideoId = opts.videoId !== undefined ? opts.videoId : "LIVE_VID_123";

  const win = {
    location: {
      hostname: opts.hostname || "localhost",
      protocol: opts.protocol || "http:",
      hash: watchActive ? "#/watch?v=" + currentVideoId : "#/browse",
    },
  };

  const deps = {
    window: win,
    document: doc,
    configRead: (k) => cfg[k],
    configChangeEmitter,
    getCurrentVideo: () => video,
    getCurrentVideoId: () => currentVideoId,
    setStyle: (id, css) => {
      styles[id] = css;
      return true;
    },
    removeStyle: (id) => {
      delete styles[id];
      return true;
    },
    scheduleInterval: (ms, fn) => {
      const rec = { ms, fn, cleared: false };
      intervals.push(rec);
      return () => {
        rec.cleared = true;
      };
    },
    scheduleTimeout: (fn, ms) => {
      const rec = { ms, fn, cleared: false };
      timeouts.push(rec);
      return () => {
        rec.cleared = true;
      };
    },
    subscribeRoute: (fn) => {
      handlers.route = fn;
      return () => {
        unsubCounts.route += 1;
      };
    },
    subscribeVisibility: (fn) => {
      handlers.visibility = fn;
      return () => {
        unsubCounts.visibility += 1;
      };
    },
    onWatchLeave: (fn) => {
      handlers.watchLeave = fn;
      return () => {
        unsubCounts.watchLeave += 1;
      };
    },
    onVideoChange: (fn) => {
      handlers.videoChange = fn;
      return () => {
        unsubCounts.videoChange += 1;
      };
    },
    registerKeyHandler: (cfgObj) => {
      handlers.key = cfgObj.handler;
      return () => {
        unsubCounts.key += 1;
      };
    },
    isWatchPageActive: () => watchActive,
    isPlayerControlsVisible: () => controlsVisible,
    queryOne: () => null,
    isElementClosingOrHidden: () => false,
    createXHR: () => {
      const x = {
        method: "",
        url: "",
        body: "",
        headers: {},
        readyState: 0,
        status: 0,
        responseText: "",
        timeout: 0,
        aborted: false,
        open(method, url) {
          x.method = method;
          x.url = url;
        },
        setRequestHeader(k, v) {
          x.headers[k] = v;
        },
        send(body) {
          x.body = body;
        },
        abort() {
          x.aborted = true;
        },
        respond(status, jsonObj) {
          x.status = status;
          x.responseText = typeof jsonObj === "string" ? jsonObj : JSON.stringify(jsonObj);
          x.readyState = 4;
          if (typeof x.onreadystatechange === "function") x.onreadystatechange();
        },
      };
      xhrs.push(x);
      return x;
    },
  };

  const ctx = vm.createContext({
    console,
    Date,
    Math,
    Number,
    String,
    Object,
    Array,
    JSON,
    Error,
    RegExp,
    isFinite,
    window: win,
    document: doc,
    KEY_PRIORITIES: { MODAL: 10, AUDIO_MODE: 20, OVERLAY_UI: 30, RECOVERY: 40, SHORTCUTS: 50, PLAYER_WATCH: 60 },
    configRead: deps.configRead,
    configChangeEmitter: deps.configChangeEmitter,
    getCurrentVideo: deps.getCurrentVideo,
    getCurrentVideoId: deps.getCurrentVideoId,
    setStyle: deps.setStyle,
    removeStyle: deps.removeStyle,
    scheduleInterval: deps.scheduleInterval,
    scheduleTimeout: deps.scheduleTimeout,
    subscribeRoute: deps.subscribeRoute,
    subscribeVisibility: deps.subscribeVisibility,
    onWatchLeave: deps.onWatchLeave,
    onVideoChange: deps.onVideoChange,
    registerKeyHandler: deps.registerKeyHandler,
    isWatchPageActive: deps.isWatchPageActive,
    isPlayerControlsVisible: deps.isPlayerControlsVisible,
    queryOne: deps.queryOne,
    isElementClosingOrHidden: deps.isElementClosingOrHidden,
  });

  vm.runInContext(
    stripEsm("mods/shared/featureDeps.js") + "\n" + stripEsm("mods/shared/innertubeClient.js").replace("function buildWebContext(", "function buildSharedWebContext(") + "\n" + stripEsm("mods/features/liveChat/styles.js") + "\n" + stripEsm("mods/features/liveChat/parser.js") + "\n" + stripEsm("mods/features/liveChat.js"),
    ctx,
    { filename: "mods/features/liveChat.js" }
  );

  return {
    ctx,
    doc,
    win,
    video,
    cfg,
    configChangeEmitter,
    styles,
    xhrs,
    timeouts,
    intervals,
    handlers,
    unsubCounts,
    deps,
    setWatchActive(v) {
      watchActive = v;
      win.location.hash = v ? "#/watch?v=" + currentVideoId : "#/browse";
    },
    setControlsVisible(v) {
      controlsVisible = v;
    },
    setVideoId(id) {
      currentVideoId = id;
    },
  };
}

function makeWebNextResponse(token) {
  return {
    contents: {
      twoColumnWatchNextResults: {
        conversationBar: {
          liveChatRenderer: {
            continuations: [{ reloadContinuationData: { continuation: token } }],
          },
        },
      },
    },
  };
}

function makeChatResponse(actions, nextToken, timeoutMs, switchItems) {
  return {
    continuationContents: {
      liveChatContinuation: {
        actions: actions || [],
        continuations: nextToken
          ? [{ invalidationContinuationData: { continuation: nextToken, timeoutMs: timeoutMs || 4000 } }]
          : [],
        header: switchItems
          ? {
              liveChatHeaderRenderer: {
                viewSelector: {
                  sortFilterSubMenuRenderer: {
                    subMenuItems: switchItems,
                  },
                },
              },
            }
          : undefined,
      },
    },
  };
}

test("liveChat static checks: ES5 syntax, no innerHTML, no Chromium 47 forbidden CSS/JS", () => {
  const src = fs
    .readFileSync(path.join(ROOT, "mods", "features", "liveChat.js"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'\\])\/\/.*$/gm, "$1");
  const stripped = stripEsm("mods/features/liveChat.js");
  assert.doesNotThrow(() => acorn.parse(stripped, { ecmaVersion: 5, sourceType: "script" }));
  assert.equal(/innerHTML/.test(src), false, "must not reference innerHTML");
  assert.equal(/\.includes\s*\(|\.padStart\s*\(|\.padEnd\s*\(|Object\.(entries|values)\s*\(|Number\.isFinite\s*\(|Array\.from\s*\(|new URLSearchParams\s*\(/.test(src), false);
  const env = createFakeEnv();
  env.ctx.initDesktopLiveChat(env.deps);
  const css = env.styles[env.ctx.LIVE_CHAT_STYLE_ID];
  assert.ok(css && css.length > 0);
  assert.equal(/\b(gap|row-gap|column-gap|inset|backdrop-filter)\s*:/i.test(css), false, "forbidden Chromium 47 CSS prop");
  assert.equal(/clamp\s*\(|:has\s*\(|contain\s*:\s*paint/i.test(css), false, "forbidden Chromium 47 CSS feature");
  env.ctx.destroyDesktopLiveChat();
});

test("argbIntToCssRgba converts uint32 and signed ARGB integers accurately", () => {
  const { ctx } = createFakeEnv();
  assert.equal(ctx.argbIntToCssRgba(0xffff0000), "rgba(255,0,0,1)");
  assert.equal(ctx.argbIntToCssRgba(0x801565c0), "rgba(21,101,192,0.502)");
  assert.equal(ctx.argbIntToCssRgba(-16777216), "rgba(0,0,0,1)");
  assert.equal(ctx.argbIntToCssRgba(0x00ffffff), "rgba(255,255,255,0)");
  assert.equal(ctx.argbIntToCssRgba(NaN), "");
  assert.equal(ctx.argbIntToCssRgba(null), "");
});

test("extractLiveChatContinuation handles WEB response, ignores subMenuItems, and handles missing TVHTML5 data", () => {
  const { ctx } = createFakeEnv();
  assert.equal(ctx.extractLiveChatContinuation(makeWebNextResponse("WEB_BOOTSTRAP_TOKEN_123")), "WEB_BOOTSTRAP_TOKEN_123");
  assert.equal(ctx.extractLiveChatContinuation({ contents: { singleColumnWatchNextResults: {} } }), null);
  assert.equal(ctx.extractLiveChatContinuation({
    contents: {
      twoColumnWatchNextResults: {
        conversationBar: {
          liveChatRenderer: {
            header: {
              liveChatHeaderRenderer: {
                viewSelector: {
                  sortFilterSubMenuRenderer: {
                    subMenuItems: [{ continuation: { reloadContinuationData: { continuation: "SHORT_BAD_TOKEN" } } }],
                  },
                },
              },
            },
          },
        },
      },
    },
  }), null);
  assert.equal(ctx.extractLiveChatContinuation(null), null);
});

test("extractLiveChatSwitchTokens extracts Top chat and Live chat full tokens", () => {
  const { ctx } = createFakeEnv();
  const topToken = "T".repeat(330);
  const liveToken = "L".repeat(330);
  const res = makeChatResponse([], "NEXT", 5000, [
    { title: "Top chat", selected: true, continuation: { reloadContinuationData: { continuation: topToken } } },
    { title: "Live chat", selected: false, continuation: { reloadContinuationData: { continuation: liveToken } } },
  ]);
  const tokens = ctx.extractLiveChatSwitchTokens(res);
  assert.equal(tokens.length, 2);
  assert.equal(tokens[0].title, "Top chat");
  assert.equal(tokens[0].selected, true);
  assert.equal(tokens[0].continuation, topToken);
  assert.equal(tokens[1].title, "Live chat");
  assert.equal(tokens[1].selected, false);
  assert.equal(tokens[1].continuation, liveToken);
});

test("parseLiveChatAction parses all live-verified renderer types and normalizes URLs", () => {
  const { ctx } = createFakeEnv();

  // Text message with emoji, custom emoji, badges, and Top Fan rank chip
  const textMsg = ctx.parseLiveChatAction({
    addChatItemAction: {
      item: {
        liveChatTextMessageRenderer: {
          id: "msg-1",
          authorName: { simpleText: "Alice" },
          authorPhoto: { thumbnails: [{ url: "//yt3.ggpht.com/avatar.jpg", width: 32 }] },
          message: {
            runs: [
              { text: "Hello " },
              { emoji: { emojiId: "🔥", image: { thumbnails: [{ url: "https://fonts.gstatic.com/fire.png", width: 24 }], accessibility: { accessibilityData: { label: "fire" } } } } },
              { emoji: { isCustomEmoji: true, shortcuts: [":pog:"], image: { thumbnails: [{ url: "https://yt3.ggpht.com/pog.png", width: 24 }] } } },
            ],
          },
          authorBadges: [
            { liveChatAuthorBadgeRenderer: { icon: { iconType: "MODERATOR" }, tooltip: "Moderator" } },
            { liveChatAuthorBadgeRenderer: { customThumbnail: { thumbnails: [{ url: "https://yt3.ggpht.com/member.png", width: 16 }] }, tooltip: "Member" } },
          ],
          beforeContentButtons: [
            { buttonViewModel: { title: "#1", customBackgroundColor: 0xffd70000, customFontColor: 0xffffffff } },
          ],
        },
      },
    },
  });
  assert.equal(textMsg.type, "message");
  assert.equal(textMsg.id, "msg-1");
  assert.equal(textMsg.authorName, "Alice");
  assert.equal(textMsg.authorPhoto, "https://yt3.ggpht.com/avatar.jpg");
  assert.equal(textMsg.runs.length, 3);
  assert.equal(textMsg.runs[1].kind, "emoji");
  assert.equal(textMsg.runs[1].alt, "fire");
  assert.equal(textMsg.runs[2].isCustom, true);
  assert.equal(textMsg.badges.length, 2);
  assert.equal(textMsg.rankChip.text, "#1");
  assert.equal(textMsg.rankChip.backgroundColor, "rgba(215,0,0,1)");

  // SuperChat
  const sc = ctx.parseLiveChatAction({
    addChatItemAction: {
      item: {
        liveChatPaidMessageRenderer: {
          id: "sc-1",
          authorName: { simpleText: "Bob" },
          purchaseAmountText: { simpleText: "$5.00" },
          headerBackgroundColor: 0xff1565c0,
          headerTextColor: 0xffffffff,
          bodyBackgroundColor: 0xff1e88e5,
          bodyTextColor: 0xffffffff,
          authorNameTextColor: 0xccffffff,
          message: { runs: [{ text: "Great stream!" }] },
        },
      },
    },
  });
  assert.equal(sc.type, "superchat");
  assert.equal(sc.amount, "$5.00");
  assert.equal(sc.headerBg, "rgba(21,101,192,1)");
  assert.equal(sc.bodyBg, "rgba(30,136,229,1)");

  // Membership
  const mem = ctx.parseLiveChatAction({
    addChatItemAction: {
      item: {
        liveChatMembershipItemRenderer: {
          id: "mem-1",
          authorName: { simpleText: "Carol" },
          headerPrimaryText: { runs: [{ text: "Member for 6 months" }] },
          headerSubtext: { simpleText: "Gold tier" },
          message: { runs: [{ text: "Glad to be here" }] },
        },
      },
    },
  });
  assert.equal(mem.type, "membership");
  assert.equal(mem.headerPrimary, "Member for 6 months");
  assert.equal(mem.headerSubtext, "Gold tier");

  // giftMessageViewModel with trimmed authorName and // giftImage URL
  const gift = ctx.parseLiveChatAction({
    addChatItemAction: {
      item: {
        giftMessageViewModel: {
          id: "gift-1",
          authorName: { content: "  Dave  " },
          text: { content: "sent a gift" },
          authorAvatar: { avatarViewModel: { image: { sources: [{ url: "//yt3.ggpht.com/dave.png", width: 32 }] } } },
          giftImage: { sources: [{ url: "//lh3.googleusercontent.com/gift.png", width: 48 }] },
        },
      },
    },
  });
  assert.equal(gift.type, "gift");
  assert.equal(gift.authorName, "Dave");
  assert.equal(gift.authorPhoto, "https://yt3.ggpht.com/dave.png");
  assert.equal(gift.giftImageUrl, "https://lh3.googleusercontent.com/gift.png");

  // Engagement notice
  const eng = ctx.parseLiveChatAction({
    addChatItemAction: {
      item: {
        liveChatViewerEngagementMessageRenderer: {
          id: "eng-1",
          message: { runs: [{ text: "Welcome to live chat!" }] },
        },
      },
    },
  });
  assert.equal(eng.type, "engagement");
  assert.equal(eng.text, "Welcome to live chat!");

  // Placeholder skipped
  assert.equal(ctx.parseLiveChatAction({
    addChatItemAction: { item: { liveChatPlaceholderItemRenderer: { id: "ph-1" } } },
  }), null);

  // Pinned banner
  const banner = ctx.parseLiveChatAction({
    addBannerToLiveChatCommand: {
      bannerRenderer: {
        liveChatBannerRenderer: {
          actionId: "ban-1",
          header: { liveChatBannerHeaderRenderer: { text: { runs: [{ text: "Pinned by Mod" }] } } },
          contents: {
            liveChatTextMessageRenderer: {
              id: "ban-msg-1",
              authorName: { simpleText: "ModUser" },
              message: { runs: [{ text: "Be nice!" }] },
            },
          },
        },
      },
    },
  });
  assert.equal(banner.type, "banner");
  assert.equal(banner.headerText, "Pinned by Mod");
  assert.equal(banner.authorName, "ModUser");

  // removeChatItemAction
  assert.deepEqual(
    JSON.parse(JSON.stringify(ctx.parseLiveChatAction({ removeChatItemAction: { targetItemId: "msg-1" } }))),
    { type: "remove", targetItemId: "msg-1" }
  );

  // Unsafe javascript: / data: URLs blocked
  const unsafe = ctx.parseLiveChatAction({
    addChatItemAction: {
      item: {
        liveChatTextMessageRenderer: {
          id: "xss-url",
          authorName: { simpleText: "Evil" },
          authorPhoto: { thumbnails: [{ url: "javascript:alert(1)", width: 32 }] },
          message: { runs: [{ emoji: { emojiId: "x", image: { thumbnails: [{ url: "data:text/html,<script>", width: 24 }] } } }] },
        },
      },
    },
  });
  assert.equal(unsafe.authorPhoto, "");
  assert.equal(unsafe.runs[0].url, "");
});

test("ring buffer caps DOM at 50 messages, removes target via removeChatItemAction, and stays XSS-safe", () => {
  const env = createFakeEnv();
  env.ctx.initDesktopLiveChat(env.deps);
  assert.equal(env.ctx.openLiveChat(), true);
  assert.equal(env.ctx.isLiveChatOpen(), true);
  assert.equal(env.xhrs.length, 1);
  assert.equal(env.xhrs[0].url, "/youtubei/v1/next?prettyPrint=false");

  env.xhrs[0].respond(200, makeWebNextResponse("BOOT_TOK"));
  assert.equal(env.xhrs.length, 2);
  assert.equal(env.xhrs[1].url, "/youtubei/v1/live_chat/get_live_chat?prettyPrint=false");

  const actions = [];
  for (let i = 1; i <= 80; i++) {
    actions.push({
      addChatItemAction: {
        item: {
          liveChatTextMessageRenderer: {
            id: "m-" + i,
            authorName: { simpleText: i === 80 ? "<script>alert(1)</script>" : "User" + i },
            message: { runs: [{ text: i === 80 ? "<img src=x onerror=alert(1)>" : "Msg " + i }] },
          },
        },
      },
    });
  }
  env.xhrs[1].respond(200, makeChatResponse(actions, "NEXT_TOK", 3000));

  const messagesEl = env.doc.getElementById("axotube-live-chat-messages");
  assert.equal(messagesEl.children.length, 50);
  assert.equal(messagesEl.children[0].getAttribute("data-lc-id"), "m-31");
  assert.equal(messagesEl.children[49].getAttribute("data-lc-id"), "m-80");

  // XSS check: script/img tag strings rendered strictly as plain textContent
  assert.ok(messagesEl.children[49].textContent.indexOf("<script>alert(1)</script>") !== -1);
  assert.ok(messagesEl.children[49].textContent.indexOf("<img src=x onerror=alert(1)>") !== -1);
  assert.equal(messagesEl.children[49].querySelectorAll("script").length, 0);
  assert.equal(messagesEl.children[49].querySelectorAll("img").length, 0);

  // Run next poll with removeChatItemAction
  const pending = env.timeouts.filter((t) => !t.cleared);
  assert.equal(pending.length, 1);
  pending[0].fn();
  assert.equal(env.xhrs.length, 3);
  env.xhrs[2].respond(200, makeChatResponse([{ removeChatItemAction: { targetItemId: "m-50" } }], "NEXT_TOK_2", 3000));
  assert.equal(messagesEl.children.length, 49);
  assert.equal(messagesEl.children.some((n) => n.getAttribute("data-lc-id") === "m-50"), false);

  env.ctx.destroyDesktopLiveChat();
});

test("hideLiveSuperChats, enableCompactLiveChat, Top/Live switch, pause/resume, keys, and destroy cleanup", () => {
  const env = createFakeEnv({
    config: { enableDesktopLiveChat: true, enableCompactLiveChat: true, hideLiveSuperChats: true },
  });
  env.ctx.initDesktopLiveChat(env.deps);
  env.ctx.openLiveChat();

  const panel = env.doc.getElementById(env.ctx.LIVE_CHAT_OVERLAY_ID);
  assert.equal(panel.classList.contains("axo-lc-compact"), true);
  assert.equal(panel.classList.contains("axo-lc-hide-sc"), true);

  env.xhrs[0].respond(200, makeWebNextResponse("BOOT"));
  env.xhrs[1].respond(
    200,
    makeChatResponse(
      [
        {
          addChatItemAction: {
            item: {
              liveChatPaidMessageRenderer: {
                id: "sc-hidden",
                authorName: { simpleText: "Rich" },
                purchaseAmountText: { simpleText: "$50" },
                message: { runs: [{ text: "Hidden!" }] },
              },
            },
          },
        },
        {
          addChatItemAction: {
            item: {
              liveChatTextMessageRenderer: {
                id: "msg-ok",
                authorName: { simpleText: "Fan" },
                message: { runs: [{ text: "Hi!" }] },
              },
            },
          },
        },
      ],
      "NEXT",
      4000,
      [
        { title: "Top chat", selected: true, continuation: { reloadContinuationData: { continuation: "TOP_TOK_FULL" } } },
        { title: "Live chat", selected: false, continuation: { reloadContinuationData: { continuation: "LIVE_TOK_FULL" } } },
      ]
    )
  );

  const messagesEl = env.doc.getElementById("axotube-live-chat-messages");
  assert.equal(messagesEl.children.length, 1);
  assert.equal(messagesEl.children[0].getAttribute("data-lc-id"), "msg-ok");

  // Toggle compact class live via configChangeEmitter
  env.configChangeEmitter.emit("enableCompactLiveChat", false);
  assert.equal(panel.classList.contains("axo-lc-compact"), false);

  // Switch Top chat -> Live chat
  const switchBtn = env.doc.getElementById("axotube-live-chat-switch");
  assert.equal(switchBtn.textContent, "Live chat");
  switchBtn.click();
  assert.equal(env.xhrs.length, 3);
  assert.equal(JSON.parse(env.xhrs[2].body).continuation, "LIVE_TOK_FULL");
  assert.equal(messagesEl.children.length, 0);

  // Pause when hidden stops active xhr & clears timer
  env.doc.hidden = true;
  env.handlers.visibility();
  assert.equal(env.xhrs[2].aborted, true);

  // Resume when unhidden schedules poll
  env.doc.hidden = false;
  env.handlers.visibility();
  assert.ok(env.timeouts.some((t) => !t.cleared));

  // Escape closes live chat
  const escRes = env.handlers.key({ keyCode: 27 });
  assert.equal(escRes.handled, true);
  assert.equal(env.ctx.isLiveChatOpen(), false);

  // C opens live chat on live stream, triggering scheduled poll
  const cRes = env.handlers.key({ keyCode: 67 });
  assert.equal(cRes.handled, true);
  assert.equal(env.ctx.isLiveChatOpen(), true);

  const nextPending = env.timeouts.filter((t) => !t.cleared);
  assert.ok(nextPending.length > 0);
  nextPending[nextPending.length - 1].fn();

  // 403 disables polling and shows status
  env.xhrs[env.xhrs.length - 1].respond(403, {});
  const statusEl = env.doc.getElementById("axotube-live-chat-status");
  assert.ok(statusEl.textContent.indexOf("unavailable") !== -1);

  // Full cleanup on destroy
  env.ctx.destroyDesktopLiveChat();
  assert.equal(env.doc.getElementById(env.ctx.LIVE_CHAT_OVERLAY_ID), null);
  assert.equal(env.doc.getElementById(env.ctx.LIVE_CHAT_TOGGLE_ID), null);
  assert.equal(env.styles[env.ctx.LIVE_CHAT_STYLE_ID], undefined);
  assert.equal(env.configChangeEmitter.listenerCount(), 0);
  assert.equal(env.unsubCounts.route, 1);
  assert.equal(env.unsubCounts.visibility, 1);
  assert.equal(env.unsubCounts.watchLeave, 1);
  assert.equal(env.unsubCounts.videoChange, 1);
  assert.equal(env.unsubCounts.key, 1);
});

test("liveChat supports replay continuation, wires hasOpenOverlayInDom in default deps, and honors hideLivePolls", () => {
  const src = ["mods/features/liveChat/styles.js", "mods/features/liveChat/parser.js", "mods/features/liveChat.js"].map((f) => fs.readFileSync(path.join(ROOT, f), "utf8")).join("\n");
  assert.ok(src.includes("get_live_chat_replay"), "must support get_live_chat_replay endpoint");
  assert.ok(src.includes("liveChatReplayContinuationData"), "must extract liveChatReplayContinuationData");
  assert.ok(src.includes("hasOpenOverlayInDom: typeof hasOpenOverlayInDom"), "must wire hasOpenOverlayInDom in getDefaultDeps");
  assert.ok(src.includes("axo-lc-hide-polls"), "must support hideLivePolls class");
});

test("liveChat detects DVR live streams via /player response hook and TVHTML5 progress-bar Live / watching text", () => {
  const src = ["mods/features/liveChat/styles.js", "mods/features/liveChat/parser.js", "mods/features/liveChat.js"].map((f) => fs.readFileSync(path.join(ROOT, f), "utf8")).join("\n");
  assert.ok(src.includes("markLiveVideoFromResponse"), "must hook /player and /next responses for isLive/isLiveContent");
  assert.ok(src.includes("ytlr-live-badge-renderer"), "must check ytlr-live-badge-renderer");
  assert.ok(src.includes("::-webkit-scrollbar{display:none"), "messages list must hide native OS scrollbar");
  assert.ok(src.includes("yt4.ggpht.com"), "must rewrite yt4.ggpht.com avatars to yt3.ggpht.com for TV CSP");
  assert.ok(src.includes("www.youtube.com"), "must allow youtube.com static gaming/custom emoji URLs");
  assert.ok(src.includes("axo-lc-live-dot"), "toggle pill must show live indicator dot");
});
