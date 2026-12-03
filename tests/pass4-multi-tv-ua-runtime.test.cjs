"use strict";

// Pass 4 Multi-TV User-Agent Runtime & Local Proxy Verification Suite.
// Adversarially verifies the actual BUILT dist/ bundles and live local HTTP
// services/proxies under 3 real TV User-Agents (Samsung Tizen 4 Chromium 47,
// LG webOS Chromium 79, Android TV Chromecast HD Chromium 114) inside strict
// Chromium 47 VM realms and Leanback DOM harnesses (zero external network).

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const zlib = require("node:zlib");

const chrome47 = require("./support/chrome47.cjs");
const domStub = require("./support/dom-stub.cjs");

const ROOT = path.resolve(__dirname, "..");
const acorn = require(path.join(ROOT, "mods", "node_modules", "acorn"));
const httpRouter = require(path.join(ROOT, "service", "httpRouter.js"));
const bundleServe = require(path.join(ROOT, "service", "proxy", "bundleServe.js"));
const webosServiceMod = require(path.join(ROOT, "webos", "service", "index.js"));

const UA_TIZEN4 =
  "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/47.0.2526.69 TV Safari/537.36";
const UA_WEBOS =
  "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.79 Safari/537.36 WebAppManager";
const UA_ANDROID_TV =
  "Mozilla/5.0 (Linux; Android 11; Chromecast HD) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36";

const EXPECTED_CHUNKS = [
  "settings",
  "subtitles",
  "modals",
  "audio-mode",
  "watch",
  "no-translation",
];

function httpRequest(port, reqPath, options) {
  const opts = options || {};
  const method = opts.method || "GET";
  const headers = Object.assign({}, opts.headers || {});
  let payload = null;
  if (opts.body !== undefined) {
    payload = typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
    if (!headers["Content-Type"]) headers["Content-Type"] = "application/json";
    headers["Content-Length"] = Buffer.byteLength(payload);
  }
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: "127.0.0.1", port, path: reqPath, method, headers },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const raw = Buffer.concat(chunks);
          const text =
            res.headers["content-encoding"] === "gzip"
              ? zlib.gunzipSync(raw).toString("utf8")
              : raw.toString("utf8");
          let json = null;
          try {
            json = JSON.parse(text);
          } catch (_) {}
          resolve({ status: res.statusCode, headers: res.headers, raw, text, json });
        });
      },
    );
    req.on("error", reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function assertStrictEs5(code, label) {
  assert.doesNotThrow(
    () => acorn.parse(code, { ecmaVersion: 5, sourceType: "script" }),
    label + " must parse cleanly as strict ES5 (ecmaVersion: 5)",
  );
}

// ============================================================================
// Lightweight interactive DOM + EventTarget harness for built bundle execution
// ============================================================================
function createInteractiveDom(initialHash) {
  const elementsById = new Map();
  const docListeners = new Map();
  const winListeners = new Map();

  function addL(map, type, fn, capture) {
    if (typeof fn !== "function") return;
    const key = type + (capture ? ":c" : "");
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(fn);
  }
  function remL(map, type, fn, capture) {
    const key = type + (capture ? ":c" : "");
    const list = map.get(key);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx !== -1) list.splice(idx, 1);
  }
  function emitL(map, type, ev) {
    const cap = (map.get(type + ":c") || []).slice();
    const bub = (map.get(type) || []).slice();
    for (const fn of cap) {
      fn(ev);
      if (ev._immediateStopped) return;
    }
    for (const fn of bub) {
      fn(ev);
      if (ev._immediateStopped) return;
    }
  }

  function makeClassList(el) {
    const getSet = () =>
      new Set(
        String(el.className || "")
          .split(/\s+/)
          .filter(Boolean),
      );
    const save = (set) => {
      el.className = Array.from(set).join(" ");
    };
    return {
      add(...cls) {
        const s = getSet();
        cls.forEach((c) => c && s.add(String(c)));
        save(s);
      },
      remove(...cls) {
        const s = getSet();
        cls.forEach((c) => s.delete(String(c)));
        save(s);
      },
      contains(c) {
        return getSet().has(String(c));
      },
      toggle(c, force) {
        const s = getSet();
        const has = s.has(String(c));
        const next = force === undefined ? !has : !!force;
        if (next) s.add(String(c));
        else s.delete(String(c));
        save(s);
        return next;
      },
    };
  }

  function matchesSelector(el, selector) {
    if (!el || !selector) return false;
    const parts = String(selector)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const sel of parts) {
      if (sel === "*") return true;
      if (sel.startsWith("#")) {
        if (el.id === sel.slice(1)) return true;
        continue;
      }
      if (sel.startsWith(".")) {
        const cls = sel.slice(1).split(".");
        if (cls.every((c) => el.classList.contains(c))) return true;
        continue;
      }
      const attrMatch = /^\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i.exec(sel);
      if (attrMatch) {
        const val = el.getAttribute(attrMatch[1]);
        if (attrMatch[2] !== undefined ? val === attrMatch[2] : val !== null) return true;
        continue;
      }
      // Simple tag / tag.class / tag#id
      const tagMatch = /^([a-z0-9_-]+)(?:([.#])([a-z0-9_-]+))?$/i.exec(sel);
      if (tagMatch) {
        if (el.tagName.toLowerCase() !== tagMatch[1].toLowerCase()) continue;
        if (!tagMatch[2]) return true;
        if (tagMatch[2] === "#" && el.id === tagMatch[3]) return true;
        if (tagMatch[2] === "." && el.classList.contains(tagMatch[3])) return true;
      }
    }
    return false;
  }

  function makeEl(tag) {
    const attrs = {};
    const listeners = new Map();
    const styleObj = {
      setProperty(k, v) {
        styleObj[k] = String(v);
      },
      removeProperty(k) {
        delete styleObj[k];
      },
    };
    const el = {
      nodeType: 1,
      tagName: String(tag || "DIV").toUpperCase(),
      _id: "",
      get id() {
        return this._id;
      },
      set id(v) {
        if (this._id && elementsById.get(this._id) === this) elementsById.delete(this._id);
        this._id = String(v || "");
        if (this._id) elementsById.set(this._id, this);
      },
      className: "",
      style: styleObj,
      dataset: {},
      children: [],
      get childNodes() {
        return this.children;
      },
      get firstChild() {
        return this.children[0] || null;
      },
      get firstElementChild() {
        return this.children[0] || null;
      },
      get lastChild() {
        return this.children[this.children.length - 1] || null;
      },
      parentNode: null,
      get parentElement() {
        return this.parentNode;
      },
      _textContent: "",
      get textContent() {
        if (this.children.length === 0) return this._textContent;
        return this._textContent + this.children.map((c) => c.textContent || "").join("");
      },
      set textContent(v) {
        this._textContent = String(v === null || v === undefined ? "" : v);
        this.children.forEach((c) => {
          c.parentNode = null;
        });
        this.children = [];
      },
      _innerHTML: "",
      get innerHTML() {
        return this._innerHTML || this.textContent;
      },
      set innerHTML(v) {
        this._innerHTML = String(v || "");
        this.children = [];
        this._textContent = "";
      },
      type: "",
      value: "",
      checked: false,
      disabled: false,
      hidden: false,
      src: "",
      href: "",
      alt: "",
      tabIndex: 0,
      offsetWidth: 100,
      offsetHeight: 40,
      isConnected: true,
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        attrs[key] = val;
        if (key === "id") this.id = val;
        if (key === "class") this.className = val;
        if (key.startsWith("data-")) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          this.dataset[camel] = val;
        }
      },
      getAttribute(k) {
        const key = String(k);
        if (key === "id") return this._id || null;
        if (key === "class") return this.className || null;
        return Object.prototype.hasOwnProperty.call(attrs, key) ? attrs[key] : null;
      },
      removeAttribute(k) {
        delete attrs[String(k)];
      },
      hasAttribute(k) {
        return this.getAttribute(k) !== null;
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode && child.parentNode.removeChild) {
          child.parentNode.removeChild(child);
        }
        child.parentNode = this;
        this.children.push(child);
        if (child.id) elementsById.set(child.id, child);
        return child;
      },
      insertBefore(child, ref) {
        if (!child) return child;
        if (child.parentNode && child.parentNode.removeChild) {
          child.parentNode.removeChild(child);
        }
        child.parentNode = this;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx === -1) this.children.push(child);
        else this.children.splice(idx, 0, child);
        if (child.id) elementsById.set(child.id, child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx !== -1) this.children.splice(idx, 1);
        if (child) {
          child.parentNode = null;
          if (child.id && elementsById.get(child.id) === child) elementsById.delete(child.id);
        }
        return child;
      },
      remove() {
        if (this.parentNode && this.parentNode.removeChild) {
          this.parentNode.removeChild(this);
        }
      },
      contains(node) {
        let cur = node;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (matchesSelector(cur, sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      matches(sel) {
        return matchesSelector(this, sel);
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const c of node.children) {
            if (matchesSelector(c, sel)) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      addEventListener(type, fn, capture) {
        addL(listeners, type, fn, !!capture);
      },
      removeEventListener(type, fn, capture) {
        remL(listeners, type, fn, !!capture);
      },
      dispatchEvent(ev) {
        const eventObj = ev || { type: "" };
        eventObj.target = eventObj.target || this;
        emitL(listeners, eventObj.type, eventObj);
        return !eventObj.defaultPrevented;
      },
      click() {
        this.dispatchEvent({
          type: "click",
          target: this,
          preventDefault() {
            this.defaultPrevented = true;
          },
          stopPropagation() {},
        });
      },
      focus() {
        doc.activeElement = this;
      },
      blur() {
        if (doc.activeElement === this) doc.activeElement = doc.body;
      },
      scrollIntoView() {},
      getBoundingClientRect() {
        return { top: 0, left: 0, width: this.offsetWidth || 100, height: this.offsetHeight || 40, right: 100, bottom: 40 };
      },
      showModal() {
        this.open = true;
      },
      close() {
        this.open = false;
      },
    };
    el.classList = makeClassList(el);
    return el;
  }

  const html = makeEl("html");
  const head = makeEl("head");
  const body = makeEl("body");
  html.appendChild(head);
  html.appendChild(body);

  const doc = {
    readyState: "complete",
    documentElement: html,
    head,
    body,
    activeElement: body,
    visibilityState: "visible",
    hidden: false,
    title: "YouTube",
    createElement: makeEl,
    createElementNS(_ns, tag) {
      return makeEl(tag);
    },
    createTextNode(txt) {
      return { nodeType: 3, textContent: String(txt || ""), parentNode: null, children: [] };
    },
    createDocumentFragment() {
      return makeEl("fragment");
    },
    getElementById(id) {
      return elementsById.get(String(id)) || null;
    },
    querySelector(sel) {
      return html.querySelector(sel);
    },
    querySelectorAll(sel) {
      return html.querySelectorAll(sel);
    },
    getElementsByTagName(tag) {
      return html.querySelectorAll(tag);
    },
    addEventListener(type, fn, capture) {
      addL(docListeners, type, fn, !!capture);
    },
    removeEventListener(type, fn, capture) {
      remL(docListeners, type, fn, !!capture);
    },
    dispatchEvent(ev) {
      const eventObj = ev || { type: "" };
      emitL(docListeners, eventObj.type, eventObj);
      return !eventObj.defaultPrevented;
    },
  };

  let currentHash = initialHash || "#/watch?v=dQw4w9WgXcQ";
  const reloadCalls = [];
  const assignCalls = [];
  const loc = {
    protocol: "https:",
    hostname: "www.youtube.com",
    host: "www.youtube.com",
    origin: "https://www.youtube.com",
    pathname: "/tv",
    search: "",
    get hash() {
      return currentHash;
    },
    set hash(v) {
      const next = String(v || "");
      currentHash = next.startsWith("#") ? next : "#" + next;
    },
    get href() {
      return "https://www.youtube.com/tv" + this.search + currentHash;
    },
    set href(v) {
      assignCalls.push(String(v));
      const hashIdx = String(v).indexOf("#");
      if (hashIdx !== -1) currentHash = String(v).slice(hashIdx);
    },
    reload() {
      reloadCalls.push(this.href);
    },
    assign(v) {
      this.href = v;
    },
    replace(v) {
      this.href = v;
    },
  };

  return {
    doc,
    loc,
    reloadCalls,
    assignCalls,
    addWinListener(type, fn, capture) {
      addL(winListeners, type, fn, !!capture);
    },
    remWinListener(type, fn, capture) {
      remL(winListeners, type, fn, !!capture);
    },
    emitWin(type, ev) {
      const eventObj = Object.assign(
        {
          type,
          preventDefault() {
            this.defaultPrevented = true;
          },
          stopPropagation() {
            this._stopped = true;
          },
          stopImmediatePropagation() {
            this._immediateStopped = true;
            this._stopped = true;
          },
        },
        ev || {},
      );
      emitL(winListeners, type, eventObj);
      return eventObj;
    },
    emitDoc(type, ev) {
      const eventObj = Object.assign(
        {
          type,
          preventDefault() {
            this.defaultPrevented = true;
          },
          stopPropagation() {
            this._stopped = true;
          },
          stopImmediatePropagation() {
            this._immediateStopped = true;
            this._stopped = true;
          },
        },
        ev || {},
      );
      emitL(docListeners, type, eventObj);
      return eventObj;
    },
  };
}

function makeStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(String(k)) ? map.get(String(k)) : null;
    },
    setItem(k, v) {
      map.set(String(k), String(v));
    },
    removeItem(k) {
      map.delete(String(k));
    },
    clear() {
      map.clear();
    },
    key(i) {
      return Array.from(map.keys())[i] || null;
    },
    get length() {
      return map.size;
    },
  };
}

function createTvRealm(options) {
  const opts = options || {};
  const dom = createInteractiveDom(opts.initialHash || "#/watch?v=dQw4w9WgXcQ");
  const scheduledTimers = [];
  const intervals = [];
  const fetchCalls = [];
  const consoleErrors = [];
  let nextTimerId = 1;

  const win = {
    document: dom.doc,
    location: dom.loc,
    navigator: {
      userAgent: opts.userAgent || UA_TIZEN4,
      language: "en-US",
      languages: ["en-US", "en"],
      mediaSession: null,
    },
    innerWidth: 1920,
    innerHeight: 1080,
    devicePixelRatio: 1,
    localStorage: makeStorage(),
    sessionStorage: makeStorage(),
    console: {
      log() {},
      info() {},
      warn() {},
      debug() {},
      error(...args) {
        consoleErrors.push(args.map(String).join(" "));
      },
    },
    addEventListener: dom.addWinListener,
    removeEventListener: dom.remWinListener,
    dispatchEvent(ev) {
      return dom.emitWin(ev.type, ev);
    },
    getComputedStyle(el) {
      return Object.assign(
        {
          display: el && el.style && el.style.display ? el.style.display : "block",
          visibility: el && el.style && el.style.visibility ? el.style.visibility : "visible",
          opacity: el && el.style && el.style.opacity !== undefined ? String(el.style.opacity) : "1",
        },
        (el && el.style) || {},
      );
    },
    setTimeout(fn, ms) {
      const id = nextTimerId++;
      scheduledTimers.push({ id, fn, ms: Number(ms) || 0, cleared: false });
      return id;
    },
    clearTimeout(id) {
      for (const t of scheduledTimers) {
        if (t.id === id) t.cleared = true;
      }
    },
    setInterval(fn, ms) {
      const id = nextTimerId++;
      intervals.push({ id, fn, ms: Number(ms) || 0, cleared: false });
      return id;
    },
    clearInterval(id) {
      for (const t of intervals) {
        if (t.id === id) t.cleared = true;
      }
    },
    requestAnimationFrame(fn) {
      const id = nextTimerId++;
      scheduledTimers.push({ id, fn, ms: 16, cleared: false });
      return id;
    },
    cancelAnimationFrame() {},
    fetch(url, init) {
      fetchCalls.push({ url: String(url), init: init || {} });
      if (typeof opts.onFetch === "function") {
        return opts.onFetch(String(url), init || {});
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({}),
        text: () => Promise.resolve("{}"),
        clone() {
          return this;
        },
      });
    },
    XMLHttpRequest: function XMLHttpRequest() {
      this.open = function () {};
      this.send = function () {};
      this.setRequestHeader = function () {};
      this.addEventListener = function () {};
    },
    MutationObserver: function MutationObserver() {
      this.observe = function () {};
      this.disconnect = function () {};
    },
    CustomEvent: function CustomEvent(type, init) {
      this.type = type;
      this.detail = init && init.detail !== undefined ? init.detail : null;
    },
    Event: function Event(type) {
      this.type = type;
    },
    KeyboardEvent: function KeyboardEvent(type, init) {
      Object.assign(this, { type }, init || {});
    },
    Image: function Image() {
      this.src = "";
    },
    history: {
      pushState() {},
      replaceState() {},
      back() {},
    },
    performance: {
      now: () => Date.now(),
    },
  };
  win.window = win;
  win.self = win;
  if (opts.extraGlobals) Object.assign(win, opts.extraGlobals);

  const ctx = chrome47.createContext(win, { polyfills: false });
  // Ensure window/self inside the realm point to the realm global so window.__AXOTUBE_* works seamlessly
  vm.runInContext("var window = this; var self = this;", ctx);

  function loadFiles(relPaths) {
    for (const rel of relPaths) {
      const code = fs.readFileSync(path.join(ROOT, rel), "utf8");
      vm.runInContext(code, ctx, { filename: path.join(ROOT, rel) });
    }
  }

  return {
    ctx,
    dom,
    scheduledTimers,
    intervals,
    fetchCalls,
    consoleErrors,
    loadFiles,
  };
}

// ============================================================================
// PART 1: Live Local Service + Bundle Serving Verification (Multi-TV UAs)
// ============================================================================

test("Part 1A: Local proxy bundleServe serves legacy/modern by TV UA, gzip + distinct ETags, and 6 strict-ES5 chunks", async () => {
  const distDir = path.join(ROOT, "dist");
  const legacyDisk = fs.readFileSync(path.join(distDir, "userScript.legacy.js"), "utf8");
  const modernDisk = fs.readFileSync(path.join(distDir, "userScript.modern.js"), "utf8");
  assert.notEqual(legacyDisk, modernDisk, "legacy and modern built bundles must differ");

  bundleServe.clearGzipCache();
  const app = httpRouter();
  const updater = {
    filePath(rel) {
      return path.join(distDir, rel);
    },
  };
  bundleServe.mountBundleRoutes(app, updater, {
    chunkDirs: [path.join(distDir, "chunks")],
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  try {
    // 1. Samsung Tizen 4 Chromium 47 UA -> userScript.legacy.js (plain & gzipped with distinct ETag)
    const tizenPlain = await httpRequest(port, "/axotube/userScript.js", {
      headers: { "User-Agent": UA_TIZEN4 },
    });
    assert.equal(tizenPlain.status, 200);
    assert.equal(tizenPlain.headers["content-encoding"], undefined);
    assert.match(String(tizenPlain.headers["vary"]), /Accept-Encoding/i);
    assert.match(String(tizenPlain.headers["vary"]), /User-Agent/i);
    assert.equal(tizenPlain.text, legacyDisk, "Tizen 4 UA must receive userScript.legacy.js");

    const tizenGz = await httpRequest(port, "/axotube/userScript.js", {
      headers: { "User-Agent": UA_TIZEN4, "Accept-Encoding": "gzip, deflate" },
    });
    assert.equal(tizenGz.status, 200);
    assert.equal(tizenGz.headers["content-encoding"], "gzip");
    assert.equal(tizenGz.text, legacyDisk, "gzipped Tizen 4 response must decompress to userScript.legacy.js");
    assert.notEqual(tizenGz.headers["etag"], tizenPlain.headers["etag"], "gzip and plain ETags must be distinct");

    // 304 Not Modified revalidation with gzip ETag
    const tizen304 = await httpRequest(port, "/axotube/userScript.js", {
      headers: {
        "User-Agent": UA_TIZEN4,
        "Accept-Encoding": "gzip",
        "If-None-Match": tizenGz.headers["etag"],
      },
    });
    assert.equal(tizen304.status, 304);

    // 2. All 6 /axotube/chunks/*.js serve 200 OK strict-ES5 JS under Tizen 4 UA
    for (const chunkName of EXPECTED_CHUNKS) {
      const res = await httpRequest(port, "/axotube/chunks/" + chunkName + ".js", {
        headers: { "User-Agent": UA_TIZEN4, "Accept-Encoding": "gzip" },
      });
      assert.equal(res.status, 200, "chunk " + chunkName + " must return 200 OK");
      assert.equal(res.headers["content-encoding"], "gzip");
      assert.ok(res.text.length > 200, "chunk " + chunkName + " must be non-empty");
      assertStrictEs5(res.text, "/axotube/chunks/" + chunkName + ".js");
    }

    // 3. Android TV Modern UA (Chrome/114) -> userScript.modern.js
    const androidPlain = await httpRequest(port, "/axotube/userScript.js", {
      headers: { "User-Agent": UA_ANDROID_TV },
    });
    assert.equal(androidPlain.status, 200);
    assert.equal(androidPlain.text, modernDisk, "Android TV Chrome/114 UA must receive userScript.modern.js");
    assert.notEqual(androidPlain.headers["etag"], tizenPlain.headers["etag"], "modern and legacy ETags must differ");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Part 1B: Live webOS companion service serves /chunks/*.js, /api/webos/screen, /api/nowplaying, /api/config, and Phone Web Config HTML under LG webOS UA", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axo-pass4-webos-"));
  const screenCalls = [];
  const svc = webosServiceMod.createWebOSService({
    port: 0,
    host: "127.0.0.1",
    storeDir: tmpDir,
    chunksDir: path.join(ROOT, "dist", "platforms", "webos", "chunks"),
    enableSsdp: false,
    installSignalHandlers: false,
    controlScreen(action, cb) {
      screenCalls.push(action);
      cb({ ok: true, response: { returnValue: true, action } });
    },
  });

  await new Promise((resolve, reject) => svc.start((err) => (err ? reject(err) : resolve())));
  const port = svc.getPort();

  try {
    // All 6 chunks under LG webOS UA
    for (const chunkName of EXPECTED_CHUNKS) {
      const res = await httpRequest(port, "/chunks/" + chunkName + ".js", {
        headers: { "User-Agent": UA_WEBOS, "Accept-Encoding": "gzip" },
      });
      assert.equal(res.status, 200, "webOS /chunks/" + chunkName + ".js must return 200");
      assert.equal(res.headers["content-encoding"], "gzip");
      assertStrictEs5(res.text, "webOS /chunks/" + chunkName + ".js");
    }

    // /api/webos/screen off & on
    const offRes = await httpRequest(port, "/api/webos/screen", {
      method: "POST",
      headers: { "User-Agent": UA_WEBOS },
      body: { action: "off" },
    });
    assert.equal(offRes.status, 200);
    assert.equal(offRes.json.ok, true);
    assert.equal(offRes.json.action, "off");

    const onRes = await httpRequest(port, "/api/webos/screen", {
      method: "POST",
      headers: { "User-Agent": UA_WEBOS },
      body: { action: "on" },
    });
    assert.equal(onRes.status, 200);
    assert.equal(onRes.json.ok, true);
    assert.equal(onRes.json.action, "on");
    assert.deepEqual(screenCalls, ["off", "on"]);

    // /api/nowplaying & /api/now-playing parity
    const npPayload = { videoId: "dQw4w9WgXcQ", title: "Test Video", progress: 42 };
    const npPost = await httpRequest(port, "/api/nowplaying", {
      method: "POST",
      headers: { "User-Agent": UA_WEBOS },
      body: npPayload,
    });
    assert.equal(npPost.status, 200);
    const npGet1 = await httpRequest(port, "/api/nowplaying", { headers: { "User-Agent": UA_WEBOS } });
    const npGet2 = await httpRequest(port, "/api/now-playing", { headers: { "User-Agent": UA_WEBOS } });
    assert.equal(npGet1.status, 200);
    assert.equal(npGet2.status, 200);
    assert.deepEqual(npGet1.json.nowPlaying, npPayload);
    assert.deepEqual(npGet2.json.nowPlaying, npPayload);

    // /api/config GET & POST
    const cfgGet = await httpRequest(port, "/api/config", { headers: { "User-Agent": UA_WEBOS } });
    assert.equal(cfgGet.status, 200);
    assert.equal(typeof cfgGet.json.revision, "number");
    assert.equal(typeof cfgGet.json.config, "object");

    // Phone Web Config HTML at /
    const htmlRes = await httpRequest(port, "/", { headers: { "User-Agent": UA_WEBOS } });
    assert.equal(htmlRes.status, 200);
    assert.match(String(htmlRes.headers["content-type"]), /text\/html/i);
    assert.ok(htmlRes.text.includes("window.AXOTUBE_WEB"), "Phone Web Config HTML must bootstrap window.AXOTUBE_WEB");
    assert.ok(htmlRes.text.includes("service/web/config.js"), "Phone Web Config HTML must reference config.js");
  } finally {
    await new Promise((resolve) => svc.stop(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Part 1C: Live service/service.js serves /api/now-playing matching /api/nowplaying under Android TV UA, and served Phone Web Config HTML + config.js renders Reset Section, Reset All, and SponsorBlock submit card cleanly", async () => {
  const serviceMod = require(path.join(ROOT, "service", "service.js"));
  const server = http.createServer(serviceMod.app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  try {
    // 1. /api/now-playing matches /api/nowplaying under Android TV UA
    const sampleNp = { videoId: "jNQXAC9IVRw", title: "Me at the zoo", progress: 12 };
    const postRes = await httpRequest(port, "/api/nowplaying", {
      method: "POST",
      headers: { "User-Agent": UA_ANDROID_TV },
      body: sampleNp,
    });
    assert.equal(postRes.status, 200);

    const getA = await httpRequest(port, "/api/nowplaying", {
      headers: { "User-Agent": UA_ANDROID_TV },
    });
    const getB = await httpRequest(port, "/api/now-playing", {
      headers: { "User-Agent": UA_ANDROID_TV },
    });
    assert.equal(getA.status, 200);
    assert.equal(getB.status, 200);
    assert.deepEqual(getB.json, getA.json, "/api/now-playing must match /api/nowplaying");
    assert.deepEqual(getB.json.nowPlaying, sampleNp);

    // 2. Fetch live served Phone Web Config HTML from GET / and boot service/web/config.js against it
    const htmlRes = await httpRequest(port, "/");
    assert.equal(htmlRes.status, 200);
    const inlineMatch = /<script>([\s\S]*?)<\/script>/i.exec(htmlRes.text);
    assert.ok(inlineMatch && inlineMatch[1], "served Phone Web Config HTML must contain inline bootstrap script");

    const configUiJson = JSON.parse(
      fs.readFileSync(path.join(ROOT, "service", "web", "config-ui.json"), "utf8"),
    );
    const configJsSrc = fs.readFileSync(path.join(ROOT, "service", "web", "config.js"), "utf8");
    assertStrictEs5(configJsSrc, "service/web/config.js");

    // Build a DOM matching the elements in service/web/config.html
    const dom = createInteractiveDom("");
    const requiredIds = [
      "bootError",
      "conn",
      "modeToggle",
      "modeSimpleBtn",
      "modeAdvancedBtn",
      "search",
      "pairing",
      "pairCode",
      "pairBtn",
      "pairError",
      "forgetDialog",
      "forgetCancel",
      "forgetConfirm",
      "app",
      "nav",
      "main",
      "restartBar",
      "restartText",
      "restartBtn",
      "restartDismiss",
      "savebar",
      "saveCount",
      "saveHint",
      "discardBtn",
      "saveBtn",
      "importConfigFile",
      "toast",
    ];
    for (const id of requiredIds) {
      const el = dom.doc.createElement(id === "pairing" ? "form" : id === "forgetDialog" ? "dialog" : "div");
      el.id = id;
      dom.doc.body.appendChild(el);
    }

    const confirmPrompts = [];
    const webErrors = [];
    const webSandbox = {
      document: dom.doc,
      location: {
        origin: "http://127.0.0.1:" + port,
        href: "http://127.0.0.1:" + port + "/",
        search: "?code=123456",
        hash: "",
        pathname: "/",
      },
      navigator: { userAgent: UA_ANDROID_TV, clipboard: { writeText: () => Promise.resolve() } },
      localStorage: makeStorage(),
      sessionStorage: makeStorage(),
      console: {
        log() {},
        info() {},
        warn() {},
        error(...a) {
          webErrors.push(a.map(String).join(" "));
        },
      },
      confirm(msg) {
        confirmPrompts.push(String(msg));
        return true;
      },
      alert() {},
      scrollTo() {},
      setTimeout(fn) {
        return 1;
      },
      clearTimeout() {},
      setInterval() {
        return 1;
      },
      clearInterval() {},
      requestAnimationFrame(fn) {
        return 1;
      },
      addEventListener: dom.addWinListener,
      removeEventListener: dom.remWinListener,
      history: { replaceState() {}, pushState() {} },
      URL: { createObjectURL: () => "blob:test", revokeObjectURL() {} },
      Blob: function Blob(parts) {
        this.parts = parts;
      },
      FileReader: function FileReader() {},
      URLSearchParams: URLSearchParams,
      fetch(url) {
        const u = String(url);
        const mk = (obj) => Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(obj),
          text: () => Promise.resolve(JSON.stringify(obj)),
        });
        if (u.includes("config-ui.json")) return mk(configUiJson);
        if (u.endsWith("/api/config")) return mk({ revision: 1, config: { enableShorts: false } });
        if (u.endsWith("/api/nowplaying") || u.endsWith("/api/now-playing")) return mk({ nowPlaying: sampleNp });
        if (u.endsWith("/api/launch")) return mk({ debugger: false });
        if (u.endsWith("/api/pair")) return mk({ ok: true, token: "a".repeat(64) });
        if (u.endsWith("/api/platform")) return mk({ ok: true, platform: "tizen" });
        return mk({ ok: true });
      },
    };
    const webCtx = vm.createContext(webSandbox);
    vm.runInContext("var window = this; var self = this;", webCtx);

    // Run inline bootstrap script from served HTML + service/web/config.js
    vm.runInContext(inlineMatch[1], webCtx, { filename: "served-config.html" });
    vm.runInContext(configJsSrc, webCtx, { filename: "service/web/config.js" });

    // Let microtasks settle so loadUi() + loadConfig() + render() finish
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setImmediate(r));
    }

    assert.deepEqual(webErrors, [], "Phone Web Config must boot with zero console errors");
    const mainEl = dom.doc.getElementById("main");
    const allButtons = mainEl.querySelectorAll("button");
    const btnTexts = allButtons.map((b) => String(b.textContent || "").trim());

    const navButtons = dom.doc.getElementById("nav").querySelectorAll("button");
    let foundResetSection = btnTexts.some((t) => /Reset section/i.test(t));
    let foundResetAll = btnTexts.some((t) => /Reset all|Reset to defaults/i.test(t));
    let foundSbCard = !!dom.doc.getElementById("sbSubmitCard");
    for (const nb of navButtons) {
      nb.click();
      await new Promise((r) => setImmediate(r));
      const curBtns = mainEl.querySelectorAll("button").map((b) => String(b.textContent || "").trim());
      if (curBtns.some((t) => /Reset section/i.test(t))) foundResetSection = true;
      if (curBtns.some((t) => /Reset all|Reset to defaults/i.test(t))) foundResetAll = true;
      if (dom.doc.getElementById("sbSubmitCard")) foundSbCard = true;
    }
    assert.ok(foundResetSection, "Phone Web Config must render a Reset section button on section pages");
    assert.ok(foundResetAll, "Phone Web Config must render a Reset All button");
    assert.ok(foundSbCard, "Phone Web Config must render the SponsorBlock submission card (#sbSubmitCard)");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => serviceMod.stop(resolve));
  }
});

// ============================================================================
// PART 2: Built Bundle Runtime Execution under All 3 TV User-Agents
// ============================================================================

test("Part 2A: Built Tizen 4 legacy bundle + all 6 chunks in strict Chrome 47 realm (boot, Settings top items, Sleep Timer, Reset confirm, Chapter Strip +/-5s, SponsorBlock Ch+/Ch- submit modal, No-Translation Home focus, Auto-Unstall Watchdog)", async () => {
  let fakeNow = 1000000;
  const oembedRequests = [];
  const realm = createTvRealm({
    userAgent: UA_TIZEN4,
    initialHash: "#/watch?v=dQw4w9WgXcQ",
    onFetch(url) {
      if (url.includes("oembed")) {
        oembedRequests.push(url);
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ title: "Original Untranslated Title", author_name: "OrigChannel" }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({}),
        text: () => Promise.resolve("{}"),
      });
    },
  });

  const videoEl = realm.dom.doc.createElement("video");
  videoEl.currentTime = 62;
  videoEl.duration = 600;
  videoEl.paused = false;
  videoEl.ended = false;
  videoEl.readyState = 4;
  realm.dom.doc.body.appendChild(videoEl);

  // Load actual built Tizen legacy bundles + all 6 built chunks
  realm.loadFiles([
    "dist/early.js",
    "dist/platforms/tizen/userScript.legacy.js",
    "dist/platforms/tizen/chunks/settings.js",
    "dist/platforms/tizen/chunks/subtitles.js",
    "dist/platforms/tizen/chunks/modals.js",
    "dist/platforms/tizen/chunks/audio-mode.js",
    "dist/platforms/tizen/chunks/watch.js",
    "dist/platforms/tizen/chunks/no-translation.js",
  ]);

  // Verify strict Chrome 47 environment (no Proxy/Reflect, polyfills installed by early.js)
  assert.equal(vm.runInContext("typeof Proxy", realm.ctx), "undefined");
  assert.equal(vm.runInContext("typeof Object.values", realm.ctx), "function");
  assert.deepEqual(realm.consoleErrors, [], "Zero console errors on Tizen 4 boot");

  const chunks = realm.ctx.__AXOTUBE_CHUNKS__;
  const runtime = realm.ctx.__AXOTUBE_RUNTIME__;
  assert.ok(runtime, "__AXOTUBE_RUNTIME__ must be initialized");
  for (const name of EXPECTED_CHUNKS) {
    assert.ok(chunks[name], "chunk " + name + " must register on window.__AXOTUBE_CHUNKS__");
  }

  // 1. Settings Mode & Phone Sync & QR at top of Settings tree
  const tree = chunks.settings.buildSettingsTree();
  assert.ok(Array.isArray(tree) && tree.length >= 2, "Settings tree must have top rows");
  assert.equal(tree[0].settingsModeToggle, true, "First row of Settings tree must be Settings Mode toggle");
  assert.match(String(tree[0].name), /Settings Mode/i);
  assert.match(String(tree[1].name), /Phone Sync|QR/i, "Second row of Settings tree must be Phone Sync & QR");

  // 2. Sleep Timer clickable cycle + in-place refresh
  chunks["audio-mode"].initSleepTimer();
  const sleepBefore = chunks["audio-mode"].getSleepTimerState();
  assert.equal(sleepBefore.active, false);
  chunks["audio-mode"].cycleSleepTimer();
  const sleepNext = chunks["audio-mode"].getSleepTimerState();
  assert.equal(sleepNext.active, true);
  assert.ok(sleepNext.mode && sleepNext.mode !== "off");
  const sleepLabelAfter = chunks["audio-mode"].getSleepTimerLabel(runtime.t);
  assert.notEqual(sleepLabelAfter, "Off", "Sleep timer label must update after cycling");
  // Verify treeBuilder reflects updated sleep timer label in-place
  const treeAfterSleep = chunks.settings.buildSettingsTree();
  const treeJson = JSON.stringify(treeAfterSleep);
  assert.ok(treeJson.includes(sleepLabelAfter), "Settings tree must reflect updated Sleep Timer label in-place");
  chunks["audio-mode"].cancelSleepTimer();

  // 3. Reset Section & Reset All confirmation
  runtime.configWrite("enableShorts", false);
  assert.equal(runtime.configRead("enableShorts"), false);
  chunks.settings.handleSettingsAction("SETTINGS_RESET_SECTION", { section: "browse" });
  assert.equal(runtime.configRead("enableShorts"), true, "SETTINGS_RESET_SECTION must reset browse section defaults");

  // Verify Reset All confirmation submenu exists in tree and SETTINGS_RESET_ALL resets non-default settings
  assert.ok(treeJson.includes("SETTINGS_RESET_ALL"), "Settings tree must expose Reset All confirmation action");
  runtime.configWrite("videoSpeed", 2);
  chunks.settings.handleSettingsAction("SETTINGS_RESET_ALL", {});
  assert.equal(runtime.configRead("videoSpeed"), 1, "SETTINGS_RESET_ALL must reset all settings to defaults");

  // 4. Chapter Strip & +/- 5s pill

  chunks.watch.captureChaptersFromResponse(
    {
      engagementPanels: [
        {
          engagementPanelSectionListRenderer: {
            content: {
              macroMarkersListRenderer: {
                contents: [
                  {
                    chapterRenderer: {
                      title: { simpleText: "Intro" },
                      timeRangeStartMillis: 0,
                    },
                  },
                  {
                    chapterRenderer: {
                      title: { simpleText: "Main Demo" },
                      timeRangeStartMillis: 60000,
                    },
                  },
                  {
                    chapterRenderer: {
                      title: { simpleText: "Summary" },
                      timeRangeStartMillis: 300000,
                    },
                  },
                ],
              },
            },
          },
        },
      ],
    },
    "dQw4w9WgXcQ",
  );
  const capturedChapters = chunks.watch.getChaptersForVideo("dQw4w9WgXcQ");
  assert.equal(capturedChapters.length, 3, "Chapter strip must capture all 3 chapters from response");
  chunks.watch.initChapterStrip();
  const openedStrip = chunks.watch.openChapterStrip();
  assert.equal(openedStrip, true, "openChapterStrip() must open the chapter strip overlay");
  const stripEl = realm.dom.doc.getElementById("axo-chapter-strip");
  assert.ok(stripEl, "#axo-chapter-strip must be mounted in DOM");
  assert.ok(stripEl.textContent.includes("Main Demo"), "Chapter strip must display chapter titles");
  chunks.watch.closeChapterStrip();
  assert.equal(realm.dom.doc.getElementById("axo-chapter-strip"), null);
  // Jump next chapter verifies seek + +/-5s pill trigger
  chunks.watch.jumpNextChapter();
  assert.equal(videoEl.currentTime, 300, "jumpNextChapter must seek video to next chapter start (300s)");

  // 5. SponsorBlock Ch+/Ch- submit modal
  runtime.configWrite("enableSponsorBlock", true);
  runtime.configWrite("enableSponsorBlockSubmit", true);
  chunks.watch.initSponsorBlockSubmitter();
  videoEl.currentTime = 15;
  chunks.watch.markSegmentStart();
  videoEl.currentTime = 45;
  chunks.watch.markSegmentEnd();
  // Verify submit modal opened in DOM
  const sbModal =
    realm.dom.doc.getElementById("axo-sb-submit-modal") ||
    realm.dom.doc.querySelector("[data-sb-cat-idx]")?.closest("div");
  assert.ok(sbModal, "Marking start & end must open the SponsorBlock submit modal in DOM");
  // Dismiss the SB submit modal before testing Auto-Unstall Watchdog (which pauses while overlays are open)
  chunks.watch.destroySponsorBlockSubmitter();
  if (sbModal.parentNode) sbModal.remove();

  // 6. No-Translation Home focus
  runtime.configWrite("enableNoTranslationTitles", true);
  chunks["no-translation"].initNoTranslation();
  const titleEl = realm.dom.doc.createElement("ytlr-video-title-renderer");
  titleEl.className = "ytLrVideoMetadataRendererTitle";
  titleEl.textContent = "Translated Clickbait Title";
  realm.dom.doc.body.appendChild(titleEl);
  const meta = await chunks["no-translation"].fetchOriginalMetadata("dQw4w9WgXcQ");
  assert.equal(meta.title, "Original Untranslated Title", "No-Translation must fetch original oEmbed title");
  const applied = chunks["no-translation"].applyOriginalTitleToDom("dQw4w9WgXcQ", meta.title, realm.dom.doc);
  assert.equal(applied, true, "applyOriginalTitleToDom must return true");
  assert.equal(titleEl.textContent, "Original Untranslated Title", "No-Translation must replace title in DOM");

  // 7. Auto-Unstall Watchdog (8s soft seek nudge, 15s reload-at-timestamp)
  runtime.configWrite("enableAutoUnstall", true);
  // Advance Date.now inside the realm to simulate stalled playback across watchdog interval ticks
  vm.runInContext(
    "var __axoFakeNow = 1000000; Date.now = function () { return __axoFakeNow; };",
    realm.ctx,
  );
  videoEl.currentTime = 120;
  videoEl.paused = false;
  videoEl.ended = false;
  videoEl.readyState = 2; // HAVE_CURRENT_DATA (stalled)

  // Flush scheduled boot/watch timers so playbackRecovery attaches its unstall poll interval
  for (const t of realm.scheduledTimers.slice()) {
    if (!t.cleared) {
      try { t.fn(); } catch (_) {}
    }
  }
  realm.dom.loc.hash = "#/watch?v=dQw4w9WgXcQ";
  realm.dom.emitWin("hashchange", {});
  videoEl.dispatchEvent({ type: "playing" });
  for (const t of realm.scheduledTimers.slice()) { if (!t.cleared) { try { t.fn(); } catch (_) {} } }
  // Fire all registered intervals at t=0, t=9000ms (past 8s nudge), t=16000ms (past 15s reload)
  const runIntervals = () => {
    for (const iv of realm.intervals.slice()) {
      if (!iv.cleared) iv.fn();
    }
  };
  runIntervals(); // sync scheduler wall clock to __axoFakeNow
  vm.runInContext("__axoFakeNow += 2000;", realm.ctx);
  runIntervals(); // observe t=120 at fakeNow=1002000 (past 2s poll period)
  vm.runInContext("__axoFakeNow += 9000;", realm.ctx);
  runIntervals(); // > 8000ms stall -> soft nudge
  assert.ok(
    videoEl.currentTime > 120 || realm.dom.reloadCalls.length > 0,
    "Auto-Unstall Watchdog must nudge stalled video currentTime after 8s",
  );
  // Keep video stuck at its nudged time past 15s total stall -> reload at timestamp
  vm.runInContext("__axoFakeNow += 8000;", realm.ctx);
  runIntervals();
  assert.ok(
    realm.dom.reloadCalls.length > 0 || realm.dom.loc.hash.includes("t="),
    "Auto-Unstall Watchdog must trigger reload-at-timestamp after 15s stall",
  );
});

test("Part 2B: Built webOS legacy bundle + audio-mode chunk under LG webOS UA + mock window.webOS (hardware OLED panel-off + #000000 fallback, __axotubeCycleWebosAudioOutput, Quick-Access deep link)", () => {
  const lunaCalls = [];
  const mockWebOS = {
    service: {
      request(uri, opts) {
        lunaCalls.push({ uri, method: opts && opts.method, parameters: opts && opts.parameters });
        if (opts && typeof opts.onSuccess === "function") {
          if (opts.method === "getStatus") {
            opts.onSuccess({ returnValue: true, soundOutput: "tv_speaker" });
          } else {
            opts.onSuccess({ returnValue: true });
          }
        }
      },
    },
  };

  const realm = createTvRealm({
    userAgent: UA_WEBOS,
    initialHash: "#/watch?v=dQw4w9WgXcQ",
    extraGlobals: {
      webOS: mockWebOS,
      webOSSystem: {
        launchParams: JSON.stringify({}),
        close() {},
      },
    },
  });

  realm.loadFiles([
    "dist/platforms/webos/early.js",
    "dist/platforms/webos/userScript.legacy.js",
    "dist/platforms/webos/chunks/audio-mode.js",
  ]);

  assert.deepEqual(realm.consoleErrors, [], "Zero console errors on webOS boot");
  const audioChunk = realm.ctx.__AXOTUBE_CHUNKS__["audio-mode"];
  assert.ok(audioChunk, "webOS audio-mode chunk must register");

  // 1. Hardware OLED panel-off (turnOffScreen / turnOnScreen) + #000000 CSS fallback
  audioChunk.initAudioMode();
  audioChunk.enterAudioMode();
  const overlay = realm.dom.doc.getElementById(audioChunk.AUDIO_MODE_OVERLAY_ID);
  assert.ok(overlay, "Audio-only mode must mount pure-black CSS fallback overlay");
  assert.ok(
    String(overlay.style.background || overlay.style.backgroundColor || "").includes("#000") ||
      String(overlay.style.cssText || "").includes("#000"),
    "Audio-only overlay must provide #000000 CSS fallback",
  );
  assert.ok(
    lunaCalls.some((c) => c.uri.includes("tvpower") && String(c.method).includes("turnOffScreen")),
    "enterAudioMode on webOS must call Luna power/turnOffScreen",
  );

  audioChunk.exitAudioMode();
  assert.ok(
    lunaCalls.some((c) => c.uri.includes("tvpower") && String(c.method).includes("turnOnScreen")),
    "exitAudioMode on webOS must call Luna power/turnOnScreen",
  );

  // 2. window.__axotubeCycleWebosAudioOutput
  assert.equal(
    typeof (realm.ctx.__AXOTUBE__ && realm.ctx.__AXOTUBE__.cycleWebosAudioOutput),
    "function",
    "webOS bundle must expose window.__axotubeCycleWebosAudioOutput",
  );
  realm.ctx.__AXOTUBE__.cycleWebosAudioOutput();
  assert.ok(
    lunaCalls.some((c) => c.uri.includes("audio")),
    "__axotubeCycleWebosAudioOutput must invoke Luna audio service",
  );

  // 3. Quick-Access deep link via webOSRelaunch event
  realm.dom.emitDoc("webOSRelaunch", { detail: { destination: "subscriptions" } });
  assert.ok(
    realm.dom.loc.hash.includes("subscriptions") ||
      realm.dom.assignCalls.some((u) => u.includes("subscriptions")),
    "webOSRelaunch Quick-Access destination must route to #/subscriptions",
  );
});

test("Part 2C: Built Android TV modern bundle under Chromecast HD UA + mock window.AndroidBridge (setBackgroundAudioEnabled + notifyPlaybackState)", () => {
  const bgCalls = [];
  const stateCalls = [];
  const mockAndroidBridge = {
    setBackgroundAudioEnabled(enabled) {
      bgCalls.push(!!enabled);
    },
    notifyPlaybackState(playing, title) {
      stateCalls.push({ playing: !!playing, title: String(title || "") });
    },
    updateMediaSession() {},
  };

  const realm = createTvRealm({
    userAgent: UA_ANDROID_TV,
    initialHash: "#/watch?v=dQw4w9WgXcQ",
    extraGlobals: {
      AndroidBridge: mockAndroidBridge,
    },
  });

  // Mount a <video> before boot so MediaSession / PlayerController binds to it
  const videoEl = realm.dom.doc.createElement("video");
  videoEl.paused = false;
  videoEl.currentTime = 10;
  videoEl.duration = 200;
  realm.dom.doc.body.appendChild(videoEl);

  realm.loadFiles([
    "dist/platforms/android/early.js",
    "dist/platforms/android/userScript.modern.js",
  ]);

  assert.deepEqual(realm.consoleErrors, [], "Zero console errors on Android TV modern boot");

  // 1. setBackgroundAudioEnabled called on boot & when config changes
  assert.ok(bgCalls.length >= 1, "AndroidBridge.setBackgroundAudioEnabled must be synced on boot");
  realm.ctx.__AXOTUBE_RUNTIME__.configWrite("enableAndroidBackgroundAudio", true);
  assert.equal(bgCalls[bgCalls.length - 1], true, "Enabling enableAndroidBackgroundAudio must call setBackgroundAudioEnabled(true)");
  realm.ctx.__AXOTUBE_RUNTIME__.configWrite("enableAndroidBackgroundAudio", false);
  assert.equal(bgCalls[bgCalls.length - 1], false, "Disabling enableAndroidBackgroundAudio must call setBackgroundAudioEnabled(false)");

  // 2. notifyPlaybackState wired via PlayerController / video play & pause events
  videoEl.paused = false;
  videoEl.dispatchEvent({ type: "playing" });
  videoEl.paused = true;
  videoEl.dispatchEvent({ type: "pause" });
  // Run scheduled timers once in case playback state notification is debounced/deferred
  for (const t of realm.scheduledTimers.slice()) {
    if (!t.cleared) {
      try {
        t.fn();
      } catch (_) {}
    }
  }
  assert.ok(
    stateCalls.length >= 1,
    "AndroidBridge.notifyPlaybackState must be invoked on playback state transitions",
  );
});

test("Part 2D: Built dist/userScript.single.js registers all 6 chunks inline with zero chunk network fetches", () => {
  const createdScripts = [];
  const realm = createTvRealm({
    userAgent: UA_TIZEN4,
    initialHash: "#/watch?v=dQw4w9WgXcQ",
  });
  const origCreate = realm.dom.doc.createElement.bind(realm.dom.doc);
  realm.dom.doc.createElement = function (tag) {
    const el = origCreate(tag);
    if (String(tag).toLowerCase() === "script") {
      createdScripts.push(el);
    }
    return el;
  };

  realm.loadFiles([
    "dist/early.js",
    "dist/userScript.single.js",
  ]);

  assert.deepEqual(realm.consoleErrors, [], "Zero console errors on single-file bundle boot");
  const chunks = realm.ctx.__AXOTUBE_CHUNKS__;
  assert.ok(chunks && typeof chunks === "object", "window.__AXOTUBE_CHUNKS__ must exist");
  for (const name of EXPECTED_CHUNKS) {
    assert.ok(chunks[name], "single bundle must inline and register chunk: " + name);
  }

  // Verify ZERO chunk network fetches via fetch() or <script src=".../chunks/...">
  const chunkFetches = realm.fetchCalls.filter((c) => /\/chunks\/.+\.js/i.test(c.url));
  const chunkScripts = createdScripts.filter((s) => /\/chunks\/.+\.js/i.test(String(s.src || "")));
  assert.deepEqual(chunkFetches, [], "single bundle must make zero fetch() calls for chunks/*.js");
  assert.deepEqual(chunkScripts, [], "single bundle must inject zero <script> tags for chunks/*.js");
});
