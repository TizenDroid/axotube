// Constants and CSS for GIF Comments Hydration (ES5-safe).

export var GIF_COMMENTS_STYLE_ID = "axotube-gif-comments-style";
export var GIF_CACHE_MAX = 100;
export var MAX_CONCURRENT_GIFS = 6;

export var DEFAULT_UNSUPPORTED_TEXT = "gifs are not supported on this device";
export var TOKEN_RING_MAX = 16;
export var VIEWPORT_MARGIN_PX = 120;
export var MAX_ENTRIES_PER_VIDEO = 120;

export var SLOT_CLASS = "axo-gif-comment-slot";
export var WRAP_CLASS = "axo-gif-comment-wrap";
export var DETAIL_WRAP_CLASS = "axo-gif-comment-detail";
export var IMG_CLASS = "axo-gif-comment-img";
export var BADGE_CLASS = "axo-gif-comment-badge";
export var ORIG_TEXT_ATTR = "data-axotube-gif-orig-text";
export var GIF_URL_ATTR = "data-axotube-gif-url";
export var GIF_SRC_ATTR = "data-axo-gif-src";
export var GIF_LOADED_ATTR = "data-axo-gif-loaded";
export var PANEL_SELECTOR = "ytlr-engagement-panel-section-list-renderer, ytlr-overlay-panel-renderer";
export var COMMENT_SELECTOR = "ytlr-comment-renderer, ytlr-comment-detail-renderer, ytlr-comment-thread-renderer, ytlr-comment-view-model";
export var LIST_MAX_W = 72;
export var LIST_MAX_H = 40;
export var DETAIL_MAX_W = 240;
export var DETAIL_MAX_H = 148;

export var GIF_COMMENTS_CSS = [
  "." + SLOT_CLASS + " {",
  "  display: inline-block;",
  "  font-size: 0 !important;",
  "  line-height: 0 !important;",
  "  color: transparent !important;",
  "  vertical-align: top;",
  "  margin-top: 2px;",
  "  margin-bottom: 0;",
  "  pointer-events: none;",
  "}",
  "." + WRAP_CLASS + " {",
  "  position: relative;",
  "  display: inline-block;",
  "  max-width: 72px;",
  "  max-height: 40px;",
  "  min-width: 32px;",
  "  min-height: 24px;",
  "  border-radius: 6px;",
  "  overflow: hidden;",
  "  background-color: rgba(255, 255, 255, 0.06);",
  "  vertical-align: top;",
  "  pointer-events: none;",
  "}",
  "." + WRAP_CLASS + "." + DETAIL_WRAP_CLASS + " {",
  "  max-width: 240px;",
  "  max-height: 148px;",
  "  min-width: 64px;",
  "  min-height: 44px;",
  "  margin-top: 4px;",
  "  margin-bottom: 4px;",
  "  border-radius: 8px;",
  "}",
  "." + IMG_CLASS + " {",
  "  display: block;",
  "  max-width: 72px;",
  "  max-height: 40px;",
  "  width: auto;",
  "  height: auto;",
  "  border-radius: 6px;",
  "  object-fit: contain;",
  "  pointer-events: none;",
  "}",
  "." + WRAP_CLASS + "." + DETAIL_WRAP_CLASS + " ." + IMG_CLASS + " {",
  "  max-width: 240px;",
  "  max-height: 148px;",
  "  border-radius: 8px;",
  "}",
  "." + BADGE_CLASS + " {",
  "  position: absolute;",
  "  right: 3px;",
  "  bottom: 2px;",
  "  padding: 1px 3px;",
  "  border-radius: 3px;",
  "  background-color: rgba(0, 0, 0, 0.72);",
  "  color: #ffffff;",
  "  font-size: 9px;",
  "  font-weight: 700;",
  "  line-height: 10px;",
  "  letter-spacing: 0.3px;",
  "  pointer-events: none;",
  "}",
  "." + WRAP_CLASS + "." + DETAIL_WRAP_CLASS + " ." + BADGE_CLASS + " {",
  "  right: 5px;",
  "  bottom: 5px;",
  "  padding: 2px 5px;",
  "  border-radius: 4px;",
  "  font-size: 11px;",
  "  line-height: 13px;",
  "}",
].join("\n");

export var TRUSTED_HTTP_HOST_SUFFIXES = [
  ".ytimg.com",
  ".googleusercontent.com",
  ".ggpht.com",
  ".giphy.com",
  ".tenor.com",
  ".googleapis.com",
];

export var TRUSTED_HTTP_HOSTS = {
  "i.ytimg.com": true,
  "yt3.ggpht.com": true,
  "lh3.googleusercontent.com": true,
  "media.giphy.com": true,
  "media.tenor.com": true,
};
