// Reads the badges of a video card (tileRenderer, lockupViewModel, ...), wherever
// YouTube put them. ES5-safe and stateless, so any chunk can import it.
//
//   readBadges(node)      -> [{ style, label }], every badge on the card
//   badgeCategories(node) -> ["members", "paid", "free"], the known kinds among them
//   removeBadges(node, unwanted) -> takes the badges off the card for which
//     unwanted({ style, label }) is true; returns true when any was removed
//
// Badges sit in different places per card type: a tile has them in its metadata
// lines, its header or a badges list, a lockup in its thumbnail overlays or its
// metadata rows. So this looks for keys that name a badge instead of fixed paths.
// Only text inside a badge counts: a video title can say "members only" too.

var MAX_FIND_DEPTH = 12; // card -> badge
var MAX_READ_DEPTH = 6; // badge -> its text
var MAX_BADGES = 12;

var BADGE_KEY = /badge/i;
// Menus and actions are large, and AxoTube's own long-press entries hold copies
// of other cards there.
var SKIP_KEY = /(command|endpoint|parameters|menu|menurenderer|renderercontext)$/i;

// style: not translated, so the best signal. label: the words on the badge, for
// badges without a telling style. Both are tested against one badge at a time.
var CATEGORIES = [
  {
    // Memberships were launched as "sponsorships"; the old name is still in use.
    id: "members",
    style: /MEMBERS_ONLY|SPONSORS_ONLY/i,
    label: /members[ -]only|nur für (kanal)?mitglieder|para miembros|membres uniquement|réservée? aux membres|para membros|solo per gli (iscritti|abbonati)|voor (kanaal)?leden/i,
  },
  // Paid and free have no telling style, so the words decide. Short words must be
  // the whole badge: "Includes paid promotion" is an ordinary video. "Purchased"
  // is left out, that video can be watched.
  {
    id: "paid",
    style: /_TYPE_PAID$/i,
    label: /kostenpflichtig|bezahlinhalt|(buy or rent|rent or buy|kaufen oder leihen|leihen oder kaufen)|^\s*(paid( content)?|buy|rent|kaufen|leihen|de pago|payant|a pagamento|betaald|pago)\s*$/i,
  },
  {
    id: "free",
    style: null,
    label: /(free|kostenlos|gratis) (with ads|mit werbung|con anuncios|con pubblicità|com anúncios|met advertenties)|gratuit avec (des )?(annonces|publicités?)|^\s*(free|free to watch|watch free|kostenlos|gratis|gratuit|gratuito)\s*$/i,
  },
];

function textOf(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value !== "object") return "";
  if (typeof value.simpleText === "string") return value.simpleText;
  if (typeof value.content === "string") return value.content;
  var out = "";
  if (Array.isArray(value.runs)) {
    for (var i = 0; i < value.runs.length; i++) {
      if (value.runs[i] && typeof value.runs[i].text === "string") out += value.runs[i].text;
    }
  }
  return out;
}

function addBadge(out, style, label) {
  if ((!style && !label) || out.length >= MAX_BADGES) return;
  for (var i = 0; i < out.length; i++) {
    if (out[i].style === style && out[i].label === label) return;
  }
  out.push({ style: style, label: label });
}

function badgeOf(node) {
  return {
    style: textOf(node.style) || textOf(node.badgeStyle),
    label: textOf(node.label) || textOf(node.text) || textOf(node.badgeText),
  };
}

// Everything below a badge key belongs to the badge.
function readInside(node, depth, out) {
  if (!node || typeof node !== "object" || depth > MAX_READ_DEPTH) return;
  if (!Array.isArray(node)) {
    var badge = badgeOf(node);
    addBadge(out, badge.style, badge.label);
  }
  var keys = Object.keys(node);
  for (var i = 0; i < keys.length && out.length < MAX_BADGES; i++) {
    if (!SKIP_KEY.test(keys[i])) readInside(node[keys[i]], depth + 1, out);
  }
}

function findBadges(node, depth, out) {
  if (!node || typeof node !== "object" || depth > MAX_FIND_DEPTH) return;
  var isArray = Array.isArray(node);
  var keys = Object.keys(node);
  for (var i = 0; i < keys.length && out.length < MAX_BADGES; i++) {
    var value = node[keys[i]];
    if (!value || typeof value !== "object") continue;
    if (isArray) findBadges(value, depth + 1, out);
    else if (SKIP_KEY.test(keys[i])) continue;
    else if (BADGE_KEY.test(keys[i])) readInside(value, 0, out);
    else findBadges(value, depth + 1, out);
  }
}

export function readBadges(node) {
  var out = [];
  findBadges(node, 0, out);
  return out;
}

export function badgeCategories(node) {
  var badges = readBadges(node);
  var found = [];
  for (var c = 0; c < CATEGORIES.length; c++) {
    for (var b = 0; b < badges.length; b++) {
      var style = CATEGORIES[c].style;
      if ((style && style.test(badges[b].style)) || CATEGORIES[c].label.test(badges[b].label)) {
        found.push(CATEGORIES[c].id);
        break;
      }
    }
  }
  return found;
}

// The "•" YouTube puts between the parts of a tile's metadata line.
function isDivider(item) {
  var part = item && item.lineItemRenderer;
  return !!part && /^[\s•·|,]+$/.test(textOf(part.text));
}

// Without the badge next to it, a divider can end up first, last or doubled.
function dropLooseDividers(items) {
  for (var i = items.length - 1; i >= 0; i--) {
    if (isDivider(items[i]) && (i === 0 || i === items.length - 1 || isDivider(items[i - 1]))) items.splice(i, 1);
  }
}

function holdsObject(node) {
  for (var key in node) {
    if (node[key] && typeof node[key] === "object") return true;
  }
  return false;
}

// Returns "" (nothing removed), "some", or "all" when node itself has to go: it
// is an unwanted badge, or a wrapper with nothing left in it. An empty wrapper
// would leave a blank line or an empty label on the tile.
function removeInside(node, inBadge, depth, unwanted) {
  if (!node || typeof node !== "object" || depth > MAX_FIND_DEPTH + MAX_READ_DEPTH) return "";
  var removed = false;
  if (Array.isArray(node)) {
    for (var i = node.length - 1; i >= 0; i--) {
      var item = removeInside(node[i], inBadge, depth + 1, unwanted);
      if (item) removed = true;
      if (item === "all") node.splice(i, 1);
    }
    if (!removed) return "";
    dropLooseDividers(node);
    return node.length ? "some" : "all";
  }
  if (inBadge) {
    var badge = badgeOf(node);
    if ((badge.style || badge.label) && unwanted(badge)) return "all";
  }
  var keys = Object.keys(node);
  for (var k = 0; k < keys.length; k++) {
    if (SKIP_KEY.test(keys[k])) continue;
    var child = removeInside(node[keys[k]], inBadge || BADGE_KEY.test(keys[k]), depth + 1, unwanted);
    if (child) removed = true;
    if (child === "all") delete node[keys[k]];
  }
  if (!removed) return "";
  return holdsObject(node) ? "some" : "all";
}

export function removeBadges(node, unwanted) {
  return removeInside(node, false, 0, unwanted) !== "";
}
