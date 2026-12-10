"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

function stripEsm(src) {
  return src
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/export\s+(var|let|const|function)\s+/g, "$1 ")
    .replace(/export\s*\{[\s\S]*?\};?/g, "");
}

function loadResponseAdsAndPipeline(configMap) {
  const adsSrc = stripEsm(
    fs.readFileSync(path.join(ROOT, "mods", "features", "ads", "responseAds.js"), "utf8"),
  );
  const pipeSrc = stripEsm(
    fs.readFileSync(path.join(ROOT, "mods", "shared", "responsePipeline.js"), "utf8"),
  );
  const sandbox = {
    module: { exports: {} },
    console,
    configRead: (k) => (k in configMap ? configMap[k] : undefined),
    Set,
    WeakSet,
  };
  vm.runInNewContext(
    adsSrc +
      "\n" +
      pipeSrc +
      "\nmodule.exports = { SHOPPING_RENDERER_KEYS, SHOPPING_RENDERER_KEY_SET, textMayHaveCommerceClutter, isSuperThanksItem, isShoppingItem, isAskAiItem, isAiDisclosedVideo, prunePlayerCommerceClutter, registerNodeVisitor, runSinglePassVisitors, REMOVE_NODE };",
    sandbox,
  );
  return sandbox.module.exports;
}

// ── Feature 1: QR Affiliate Overlays, Ask AI Button & AI-Slop Disclosures ────

test("Feature 1: strips QR affiliate/product overlays & timelyActions while preserving SponsorBlock and sign-in/device-link QR prompts", () => {
  const mod = loadResponseAdsAndPipeline({});
  const payload = {
    playerOverlays: {
      playerOverlayRenderer: {
        qrCodeOverlayRenderer: { qrCodeUrl: "https://shop.example/aff" },
        adInfoRenderer: { title: "Sponsored" },
        visitAdvertiserLink: { url: "https://adv.example" },
        brandInteractionRenderer: { title: "Brand" },
        shoppingTimelyAction: { title: "Shop" },
        productOverlayRenderer: { title: "Widget" },
        tvSurfaceQrCodeRenderer: { title: "Scan to buy" },
        timelyActions: [
          {
            timelyActionRenderer: {
              title: { simpleText: "Scan QR to buy featured product" },
              actionButtons: [
                {
                  buttonRenderer: {
                    text: { runs: [{ text: "Shop now" }] },
                    command: { visitAdvertiserLink: { url: "https://shop.example" } },
                  },
                },
              ],
            },
          },
          {
            timelyActionRenderer: {
              actionButtons: [
                {
                  buttonRenderer: {
                    text: { runs: [{ text: "Skip Sponsor" }] },
                    icon: { iconType: "SKIP_NEXT" },
                    command: { customAction: { action: "SB_SKIP" } },
                  },
                },
              ],
            },
          },
          {
            timelyActionRenderer: {
              title: { simpleText: "Sign in with TV code" },
              actionButtons: [
                {
                  buttonRenderer: {
                    text: { runs: [{ text: "Link with TV code" }] },
                  },
                },
              ],
            },
          },
        ],
      },
    },
  };

  assert.equal(mod.textMayHaveCommerceClutter(JSON.stringify(payload)), true);
  const removed = mod.prunePlayerCommerceClutter(payload, { hideShopping: true });
  assert.ok(removed >= 8);

  const por = payload.playerOverlays.playerOverlayRenderer;
  assert.equal(por.qrCodeOverlayRenderer, undefined);
  assert.equal(por.adInfoRenderer, undefined);
  assert.equal(por.visitAdvertiserLink, undefined);
  assert.equal(por.brandInteractionRenderer, undefined);
  assert.equal(por.shoppingTimelyAction, undefined);
  assert.equal(por.productOverlayRenderer, undefined);
  assert.equal(por.tvSurfaceQrCodeRenderer, undefined);
  assert.equal(por.timelyActions.length, 2);
  assert.equal(
    por.timelyActions[0].timelyActionRenderer.actionButtons[0].buttonRenderer.text.runs[0].text,
    "Skip Sponsor",
  );
  assert.equal(
    por.timelyActions[1].timelyActionRenderer.title.simpleText,
    "Sign in with TV code",
  );
});

test("Feature 1: strips Ask AI buttons and prunes AI-disclosed videos when enabled", () => {
  const mod = loadResponseAdsAndPipeline({});
  const payload = {
    actions: [
      { type: "TRANSPORT_CONTROLS_BUTTON_TYPE_LIKE" },
      { type: "TRANSPORT_CONTROLS_BUTTON_TYPE_ASK" },
      {
        buttonRenderer: {
          icon: { iconType: "SPARKLES" },
          text: { simpleText: "Ask" },
        },
      },
      {
        buttonRenderer: {
          text: { runs: [{ text: "Ask about this video" }] },
          command: {
            showEngagementPanelEndpoint: { panelIdentifier: "engagement-panel-chat_ai" },
          },
        },
      },
    ],
    items: [
      { tileRenderer: { contentId: "clean123456", title: { simpleText: "Real Documentary" } } },
      { tileRenderer: { contentId: "aiFlag12345", hasAlteredContent: true } },
      { tileRenderer: { contentId: "synth123456", syntheticMedia: { disclosed: true } } },
      {
        tileRenderer: {
          contentId: "badge123456",
          metadata: {
            tileMetadataRenderer: {
              badges: [{ metadataBadgeRenderer: { label: "Altered or synthetic content" } }],
            },
          },
        },
      },
    ],
  };

  assert.equal(mod.textMayHaveCommerceClutter(JSON.stringify(payload)), true);
  mod.prunePlayerCommerceClutter(payload, { hideAskAi: true, hideAiDisclosed: true });
  assert.equal(payload.actions.length, 1);
  assert.equal(payload.actions[0].type, "TRANSPORT_CONTROLS_BUTTON_TYPE_LIKE");
  assert.equal(payload.items.length, 1);
  assert.equal(payload.items[0].tileRenderer.contentId, "clean123456");

  // Verify gated watch-overlay CSS rule exists in ui.css and body class toggle in domFallback.js
  const uiCss = fs.readFileSync(path.join(ROOT, "mods", "ui", "ui.css"), "utf8");
  const domFallback = fs.readFileSync(path.join(ROOT, "mods", "features", "ads", "domFallback.js"), "utf8");
  assert.ok(uiCss.includes("body.axo-adblock-enabled ytlr-watch-default ytlr-qr-code-overlay-renderer"));
  assert.ok(uiCss.includes("body.axo-adblock-enabled ytlr-watch-default ytlr-shopping-overlay-renderer"));
  assert.ok(domFallback.includes("axo-adblock-enabled"));
});

// ── Feature 2: Disable Forced Translations ───────────────────────────────────

function loadNoTranslation(overrides) {
  const cacheSrc = stripEsm(
    fs.readFileSync(path.join(ROOT, "mods", "shared", "boundedCache.js"), "utf8"),
  );
  const ntSrc = stripEsm(
    fs.readFileSync(path.join(ROOT, "mods", "features", "noTranslation", "cache.js"), "utf8") + "\n" +
    fs.readFileSync(path.join(ROOT, "mods", "features", "noTranslation", "audioTrack.js"), "utf8") + "\n" +
    fs.readFileSync(path.join(ROOT, "mods", "features", "noTranslation", "domTitles.js"), "utf8") + "\n" +
    fs.readFileSync(path.join(ROOT, "mods", "features", "noTranslation.js"), "utf8"),
  );
  const cfg = Object.assign(
    {
      enableNoTranslationAudio: true,
      enableNoTranslationTitles: true,
      youtubeDataApiKey: "",
      enableDeArrowTitles: false,
    },
    overrides && overrides.config,
  );
  const sandbox = {
    module: { exports: {} },
    console,
    Promise,
    setTimeout,
    clearTimeout,
    encodeURIComponent,
    configRead: (k) => cfg[k],
    configChangeEmitter: null,
    fetchWithTimeout: (overrides && overrides.fetchWithTimeout) || (() => Promise.resolve(null)),
    PlayerController: null,
    getCurrentPlayer: (overrides && overrides.getCurrentPlayer) || (() => null),
    getPlayerVideoId: (p) => (p && p._vid) || null,
    isWatchPageActive: () => true,
    getDeArrowData: (overrides && overrides.getDeArrowData) || (() => null),
    deArrowTitleFor: (d) => (d && d.title) || null,
  };
  vm.runInNewContext(
    cacheSrc +
      "\n" +
      ntSrc +
      "\nmodule.exports = { isOriginalAudioTrack, isAutoDubbedAudioTrack, selectOriginalAudioTrack, applyOriginalAudioTrack, fetchOriginalMetadata, getCachedOriginalMetadata, clearNoTranslationCache, applyOriginalTitleToDom, restoreOriginalTitleInDom, MAX_NO_TRANSLATION_CACHE_ENTRIES };",
    sandbox,
  );
  return sandbox.module.exports;
}

test("Feature 2: No-Translation selects original audio track once per video ID and skips if already original", () => {
  const nt = loadNoTranslation();
  const dubTrack = { id: "en-dub", audioTrackId: "en.10", displayName: "English (auto-dubbed)" };
  const origTrack = { id: "ja-orig", audioTrackId: "ja.4", displayName: "Japanese (original)", isOriginal: true };

  assert.equal(nt.isOriginalAudioTrack(origTrack), true);
  assert.equal(nt.isAutoDubbedAudioTrack(dubTrack), true);
  assert.equal(nt.selectOriginalAudioTrack([dubTrack, origTrack]), origTrack);

  // Also handles captionTrack wrapper shape
  const wrappedOrig = { captionTrack: { audioTrackId: "es.4", name: "Spanish original" } };
  assert.equal(nt.isOriginalAudioTrack(wrappedOrig), true);

  let setCalls = [];
  const player = {
    _vid: "vid00000001",
    getAvailableAudioTracks: () => [dubTrack, origTrack],
    getAudioTrack: () => dubTrack,
    setAudioTrack: (tr) => setCalls.push(tr),
  };

  assert.equal(nt.applyOriginalAudioTrack(player, "vid00000001", { skipWatchCheck: true }), true);
  assert.equal(setCalls.length, 1);
  assert.equal(setCalls[0], origTrack);

  // Second call for same video ID must not re-switch
  assert.equal(nt.applyOriginalAudioTrack(player, "vid00000001", { skipWatchCheck: true }), false);
  assert.equal(setCalls.length, 1);

  // If active track is already original, must not call setAudioTrack
  const playerAlreadyOrig = {
    _vid: "vid00000002",
    getAvailableAudioTracks: () => [dubTrack, origTrack],
    getAudioTrack: () => origTrack,
    setAudioTrack: (tr) => setCalls.push(tr),
  };
  assert.equal(nt.applyOriginalAudioTrack(playerAlreadyOrig, "vid00000002", { skipWatchCheck: true }), false);
  assert.equal(setCalls.length, 1);
});

test("Feature 2: No-Translation oEmbed LRU cache, in-flight dedupe, Data API v3 support, DeArrow guard, and DOM restore", async () => {
  let fetchCount = 0;
  let lastUrl = "";
  const nt = loadNoTranslation({
    fetchWithTimeout: (url) => {
      fetchCount++;
      lastUrl = url;
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ title: "Original Japanese Title" }),
      });
    },
  });

  // Concurrent in-flight dedupe
  const [r1, r2] = await Promise.all([
    nt.fetchOriginalMetadata("dQw4w9WgXcQ"),
    nt.fetchOriginalMetadata("dQw4w9WgXcQ"),
  ]);
  assert.equal(fetchCount, 1);
  assert.equal(r1.title, "Original Japanese Title");
  assert.equal(r2.title, "Original Japanese Title");
  assert.ok(lastUrl.includes("https://www.youtube.com/oembed?url="));

  // Cached hit
  const r3 = await nt.fetchOriginalMetadata("dQw4w9WgXcQ");
  assert.equal(fetchCount, 1);
  assert.equal(r3.title, "Original Japanese Title");

  // YouTube Data API v3 when youtubeDataApiKey is provided
  const ntApi = loadNoTranslation({
    config: { youtubeDataApiKey: "AIzaFakeKey123" },
    fetchWithTimeout: (url) => {
      lastUrl = url;
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            items: [{ snippet: { title: "API Original Title", description: "Original desc" } }],
          }),
      });
    },
  });
  const apiRes = await ntApi.fetchOriginalMetadata("abcDEF12345");
  assert.ok(lastUrl.includes("googleapis.com/youtube/v3/videos?part=snippet"));
  assert.equal(apiRes.title, "API Original Title");
  assert.equal(apiRes.description, "Original desc");

  // DOM apply + restore
  const attrs = {};
  const titleNode = {
    textContent: "Translated Title",
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => { attrs[k] = String(v); },
    removeAttribute: (k) => { delete attrs[k]; },
  };
  const mockDoc = {
    querySelector: () => titleNode,
    querySelectorAll: () => (attrs["data-axotube-notranslate-applied"] === "1" ? [titleNode] : []),
  };
  assert.equal(nt.applyOriginalTitleToDom("dQw4w9WgXcQ", "Original Japanese Title", mockDoc), true);
  assert.equal(titleNode.textContent, "Original Japanese Title");
  assert.equal(nt.restoreOriginalTitleInDom(mockDoc), 1);
  assert.equal(titleNode.textContent, "Translated Title");

  // DeArrow guard: does not overwrite when DeArrow title is active
  const ntDeArrow = loadNoTranslation({
    config: { enableDeArrowTitles: true },
    getDeArrowData: () => ({ title: "DeArrow Clean Title" }),
  });
  assert.equal(ntDeArrow.applyOriginalTitleToDom("dQw4w9WgXcQ", "Original Japanese Title", mockDoc), false);
  assert.equal(titleNode.textContent, "Translated Title");
});

// ── Feature 3: Exact Upload Date Below Title ─────────────────────────────────

function loadExactUploadDate(enabled) {
  const cacheSrc = stripEsm(
    fs.readFileSync(path.join(ROOT, "mods", "shared", "boundedCache.js"), "utf8"),
  );
  const dateSrc = stripEsm(
    fs.readFileSync(path.join(ROOT, "mods", "features", "exactUploadDate.js"), "utf8") + "\n;initExactUploadDate();",
  );
  const hooks = [];
  const sandbox = {
    module: { exports: {} },
    console,
    configRead: (k) => (k === "enableExactUploadDate" ? !!enabled : undefined),
    configChangeEmitter: null,
    registerResponseHook: (fn, opts) => hooks.push({ fn, opts }),
    PlayerController: null,
    getCurrentPlayer: () => null,
    getPlayerVideoId: () => null,
    isWatchPageActive: () => true,
  };
  vm.runInNewContext(
    cacheSrc +
      "\n" +
      dateSrc +
      "\nmodule.exports = { formatExactUploadDate, captureUploadDateFromResponse, getExactUploadDate, clearExactUploadDateCache, renderExactUploadDate, removeExactUploadDateFromDom, MAX_EXACT_UPLOAD_DATE_CACHE };",
    sandbox,
  );
  return { mod: sandbox.module.exports, hooks };
}

test("Feature 3: Exact Upload Date extracts from /player and /next, formats YYYY-MM-DD in pure ES5, and avoids duplicate DOM appends", () => {
  const { mod, hooks } = loadExactUploadDate(true);
  assert.equal(hooks.length, 1);
  assert.equal(hooks[0].opts.name, "exactUploadDate");

  // Pure ES5 formatting (no Intl)
  assert.equal(mod.formatExactUploadDate("2026-03-14"), "Mar 14, 2026");
  assert.equal(mod.formatExactUploadDate("2025-12-01T15:30:00Z"), "Dec 1, 2025");
  assert.equal(mod.formatExactUploadDate("Published on Jan 5, 2024"), "Jan 5, 2024");
  assert.equal(mod.formatExactUploadDate("invalid"), null);

  // Extract from /player response
  const playerResp = {
    videoDetails: { videoId: "dQw4w9WgXcQ" },
    microformat: { playerMicroformatRenderer: { publishDate: "2026-03-14" } },
  };
  assert.equal(mod.captureUploadDateFromResponse(playerResp), "Mar 14, 2026");
  assert.equal(mod.getExactUploadDate("dQw4w9WgXcQ"), "Mar 14, 2026");

  // Extract from /next response
  const nextResp = {
    currentVideoEndpoint: { watchEndpoint: { videoId: "nextVid1234" } },
    contents: {
      singleColumnWatchNextResults: {
        results: {
          videoPrimaryInfoRenderer: { dateText: { simpleText: "Feb 20, 2025" } },
        },
      },
    },
  };
  assert.equal(mod.captureUploadDateFromResponse(nextResp), "Feb 20, 2025");
  assert.equal(mod.getExactUploadDate("nextVid1234"), "Feb 20, 2025");

  // Inject into metadata bar without duplicating on re-render
  const children = [];
  const subtitleEl = {
    textContent: "1.2M views · 2 days ago",
    querySelector: (sel) => (sel.includes("data-axotube-exact-date") ? children[0] || null : null),
    appendChild: (node) => {
      node.parentNode = subtitleEl;
      children.push(node);
    },
    removeChild: (node) => {
      const idx = children.indexOf(node);
      if (idx !== -1) children.splice(idx, 1);
    },
  };
  const mockDoc = {
    querySelector: () => subtitleEl,
    querySelectorAll: () => children.slice(),
    createElement: () => ({
      className: "",
      textContent: "",
      attrs: {},
      setAttribute(k, v) { this.attrs[k] = String(v); },
    }),
  };

  assert.equal(mod.renderExactUploadDate("dQw4w9WgXcQ", mockDoc, { skipWatchCheck: true }), true);
  assert.equal(children.length, 1);
  assert.equal(children[0].textContent, " \u00b7 Mar 14, 2026");

  // Re-render must NOT duplicate
  assert.equal(mod.renderExactUploadDate("dQw4w9WgXcQ", mockDoc, { skipWatchCheck: true }), true);
  assert.equal(children.length, 1);

  // Cleanup removes injected span
  assert.equal(mod.removeExactUploadDateFromDom(mockDoc), 1);
  assert.equal(children.length, 0);
});

// ── Feature 4: Share Video via Clean QR Code Modal & /api/qr Route ───────────

test("Feature 4: /api/qr enforces strict https://youtu.be/<11-char-id> allowlist and returns valid GIF", () => {
  const qrRoute = require(path.join(ROOT, "service", "routes", "qr.js"));

  assert.equal(qrRoute.isValidCleanShareUrl("https://youtu.be/dQw4w9WgXcQ"), true);
  assert.equal(qrRoute.isValidCleanShareUrl("https://youtu.be/dQw4w9WgXcQ?si=tracking123"), false);
  assert.equal(qrRoute.isValidCleanShareUrl("https://youtu.be/dQw4w9WgXcQ?pp=abc"), false);
  assert.equal(qrRoute.isValidCleanShareUrl("http://youtu.be/dQw4w9WgXcQ"), false);
  assert.equal(qrRoute.isValidCleanShareUrl("https://evil.example/dQw4w9WgXcQ"), false);
  assert.equal(qrRoute.isValidCleanShareUrl("https://youtu.be/short"), false);
  assert.equal(qrRoute.isValidCleanShareUrl(""), false);

  // Test valid HTTP handler response
  let statusCode = 200;
  let contentType = "";
  let body = null;
  const mockResOk = {
    setHeader() {},
    status(c) { statusCode = c; return this; },
    type(t) { contentType = t; return this; },
    send(b) { body = b; return this; },
    json(b) { body = b; return this; },
  };
  qrRoute.handleQrRequest({ query: { url: "https://youtu.be/dQw4w9WgXcQ" } }, mockResOk);
  assert.equal(statusCode, 200);
  assert.equal(contentType, "image/gif");
  assert.ok(Buffer.isBuffer(body));
  assert.ok(body.slice(0, 3).toString("ascii") === "GIF");

  // Test rejected tracking URL returns 400
  statusCode = 200;
  body = null;
  qrRoute.handleQrRequest({ query: { url: "https://youtu.be/dQw4w9WgXcQ?si=123" } }, mockResOk);
  assert.equal(statusCode, 400);
  assert.equal(body.ok, false);
});

test("Feature 4: Share QR Modal builds clean URL, dismisses on Back at MODAL priority (10) with stopImmediatePropagation, and is wired into Three-Dots + remoteShortcuts", () => {
  const shareSrc = stripEsm(
    fs.readFileSync(path.join(ROOT, "mods", "features", "shareQrModal.js"), "utf8"),
  );
  let registeredKeyOpts = null;
  const appended = [];
  const makeEl = (tag) => ({
    tagName: tag.toUpperCase(),
    id: "",
    className: "",
    textContent: "",
    style: {},
    children: [],
    attrs: {},
    parentNode: null,
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k] || null; },
    appendChild(c) { c.parentNode = this; this.children.push(c); },
    removeChild(c) {
      const i = this.children.indexOf(c);
      if (i !== -1) this.children.splice(i, 1);
      c.parentNode = null;
    },
  });
  const bodyEl = makeEl("body");
  const mockDoc = {
    body: bodyEl,
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => bodyEl.children.find((c) => c.id === id) || null,
  };
  const mockWin = {
    document: mockDoc,
    location: { hash: "#/watch?v=dQw4w9WgXcQ&si=tracking" },
    addEventListener() {},
    removeEventListener() {},
  };

  const sandbox = {
    module: { exports: {} },
    console,
    encodeURIComponent,
    t: (k) => k,
    generateQRCode: (u) => "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
    showToast() {},
    KEY_PRIORITIES: { MODAL: 10 },
    registerKeyHandler: (opts) => {
      registeredKeyOpts = opts;
      return () => { registeredKeyOpts = null; };
    },
    getCurrentPlayer: () => null,
    getPlayerVideoId: () => null,
    isTextInputActive: () => false,
  };
  vm.runInNewContext(
    shareSrc +
      "\nmodule.exports = { SHARE_QR_MODAL_ID, buildCleanShareUrl, openShareQrModal, dismissShareQrModal, isShareQrModalOpen };",
    sandbox,
  );
  const shareMod = sandbox.module.exports;

  assert.equal(shareMod.buildCleanShareUrl("dQw4w9WgXcQ"), "https://youtu.be/dQw4w9WgXcQ");
  assert.equal(shareMod.buildCleanShareUrl("bad"), null);

  const opened = shareMod.openShareQrModal("dQw4w9WgXcQ", { window: mockWin, document: mockDoc, useLocalService: false });
  assert.equal(opened, true);
  assert.equal(shareMod.isShareQrModalOpen(), true);
  assert.equal(bodyEl.children.length, 1);
  assert.equal(bodyEl.children[0].attrs["data-share-url"], "https://youtu.be/dQw4w9WgXcQ");
  assert.equal(registeredKeyOpts.priority, 10);

  // Back key dismisses with preventDefault + stopImmediatePropagation
  let prevented = false;
  let stoppedImm = false;
  const result = registeredKeyOpts.handler({
    keyCode: 27,
    key: "Escape",
    isTrusted: true,
    preventDefault() { prevented = true; },
    stopImmediatePropagation() { stoppedImm = true; },
    stopPropagation() {},
  });
  assert.equal(result && result.handled, true);
  assert.equal(prevented, true);
  assert.equal(stoppedImm, true);
  assert.equal(shareMod.isShareQrModalOpen(), false);
  assert.equal(bodyEl.children.length, 0);

  // Check Three-Dots menu, AXO_SHARE_QR action, and openShareQr remote shortcut wiring
  const rcSrc = fs.readFileSync(path.join(ROOT, "mods", "resolveCommand.js"), "utf8");
  const scSrc = fs.readFileSync(path.join(ROOT, "mods", "platforms", "shared", "remoteShortcuts.js"), "utf8");
  assert.ok(rcSrc.includes("AXO_SHARE_QR"));
  assert.ok(rcSrc.includes("Share Video (QR)"));
  assert.ok(scSrc.includes('"openShareQr"'));
});

test("strips nested qrCodeRenderer / shopping engagement panel / productCardRenderer and styles full tile metadata bg", () => {
  const mod = loadResponseAdsAndPipeline();
  const payload = {
    playerOverlays: {
      playerOverlayRenderer: {
        productsOverlay: { productOverlayRenderer: { title: "Shop" } },
        timelyActionsOverlay: {
          timelyActionsOverlayRenderer: {
            timelyActions: [
              { timelyActionRenderer: { title: { simpleText: "Tagged products" }, qrCodeRenderer: { qrCodeImage: { url: "https://example.com/qr" } } } },
              { timelyActionRenderer: { title: { simpleText: "Skip sponsor" }, actionButtons: [{ buttonRenderer: { text: { simpleText: "Skip sponsor" }, command: { customAction: "SB_SKIP" } } }] } },
            ],
          },
        },
      },
    },
    engagementPanels: [
      { engagementPanelSectionListRenderer: { panelIdentifier: "engagement-panel-shopping" } },
      { engagementPanelSectionListRenderer: { panelIdentifier: "engagement-panel-comments-section" } },
    ],
    cards: {
      cardCollectionRenderer: {
        cards: [
          { cardRenderer: { content: { productCardRenderer: { title: "Buy" } } } },
        ],
      },
    },
  };
  const removed = mod.prunePlayerCommerceClutter(payload, { hideShopping: true });
  assert.ok(removed >= 4, "should remove productsOverlay, nested QR timelyAction, shopping panel, and productCard");
  assert.equal(payload.playerOverlays.playerOverlayRenderer.productsOverlay, undefined);
  assert.equal(payload.playerOverlays.playerOverlayRenderer.timelyActionsOverlay.timelyActionsOverlayRenderer.timelyActions.length, 1);
  assert.equal(payload.engagementPanels.length, 1);
  assert.equal(payload.cards.cardCollectionRenderer.cards.length, 0);

  const uiCss = fs.readFileSync(path.join(ROOT, "mods", "ui", "ui.css"), "utf8");
  assert.ok(uiCss.includes("ytlr-watch-next-shelf ytlr-tile-metadata-renderer"), "styles full tile metadata container");
  assert.ok(uiCss.includes("background: transparent !important") && uiCss.includes("overflow: visible !important") && !uiCss.includes("linear-gradient(to bottom, rgba(15, 15, 15, 0.78)"), "keeps watch-next section transparent and unclipped");
  assert.ok(uiCss.includes("body.axo-adblock-enabled ytlr-watch-default ytlr-qr-code-renderer"), "hides watch-player qr-code-renderer");
});
