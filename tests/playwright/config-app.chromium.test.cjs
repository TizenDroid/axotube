"use strict";
// The redesigned Web Config application, run in a real Chromium against a stateful stub
// of the TV API. Covers saving with the revision, conflict resolution on HTTP 409,
// discard, search, the CDN-outage state, phone layout and forgetting a browser.
// Skipped when Playwright's Chromium is missing, like the other browser suites.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");
const { webConfigPage } = require(path.join(ROOT, "service", "webConfigPage.js"));
const WEB_DIR = path.join(ROOT, "service", "web");

const { pw, chromePath, skip: SKIP } = require("../support/playwright-env.cjs").getPlaywrightEnv();

const CDN = /^https:\/\/cdn\.jsdelivr\.net\/gh\/TizenDroid\/axotube@v[^/]+\/service\/web\/([\w.-]+)$/;

// A TV with saved settings. `api` lets a test change the TV behind the page's back.
function makeTv(initial) {
  const tv = {
    revision: initial.revision,
    config: Object.assign({}, initial.config),
    posts: [],
    launchDebugger: false,
    channels: null, // the answer of /api/subscription-channels
    channelRequests: 0,
    sidebar: null, // the answer of /api/sidebar-entries
    sleepTimer: { mode: "off", remainingMs: null }, // the answer of /api/sleep-timer
    commands: [],
    postStatus: null, // when set, the next POST /api/config answers with this status
  };
  return tv;
}

function startServer(tv) {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const url = req.url.split("?")[0];
      const send = (status, data) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
      };
      if (req.method === "GET" && url === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        return res.end(webConfigPage);
      }
      if (req.method === "GET" && url === "/api/config") return send(200, { revision: tv.revision, config: tv.config });
      if (req.method === "POST" && url === "/api/config") {
        const parsed = JSON.parse(body);
        tv.posts.push(parsed);
        if (tv.postStatus) {
          const status = tv.postStatus;
          tv.postStatus = null;
          return send(status, { error: status === 409 ? "stale" : "nope" });
        }
        if (parsed.revision !== tv.revision) return send(409, { error: "stale" });
        tv.revision += 1;
        tv.config = parsed.config;
        return send(200, { revision: tv.revision });
      }
      if (req.method === "GET" && url === "/api/launch") return send(200, { debugger: tv.launchDebugger });
      if (req.method === "POST" && url === "/api/launch") {
        tv.launchDebugger = JSON.parse(body).debugger === true;
        return send(200, { ok: true, debugger: tv.launchDebugger });
      }
      if (req.method === "GET" && url === "/api/subscription-channels") {
        tv.channelRequests += 1;
        // The TV needs a moment, as the real one does.
        return send(200, { channels: tv.channelRequests > 1 ? tv.channels : null });
      }
      if (req.method === "GET" && url === "/api/sidebar-entries") return send(200, { entries: tv.sidebar });
      if (req.method === "GET" && url === "/api/diagnostics") {
        return send(200, {
          service: { version: "1.41.0" },
          bundle: { current: "1.41.0", available: false },
          launch: { debugger: false },
          events: [],
        });
      }
      if (req.method === "GET" && url === "/api/sleep-timer") return send(200, { sleepTimer: tv.sleepTimer });
      if (req.method === "POST" && url === "/api/command") {
        const command = JSON.parse(body);
        tv.commands.push(command);
        if (command.action === "sleepTimer") {
          const timed = typeof command.mode === "number";
          tv.sleepTimer = { mode: command.mode, remainingMs: timed ? command.mode * 60000 : null };
        }
        return send(200, { ok: true });
      }
      if (req.method === "POST" && url === "/api/pair") return send(200, { token: "test-token" });
      res.writeHead(404);
      res.end();
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    base: "http://127.0.0.1:" + server.address().port,
    close: () => new Promise((r) => server.close(() => r())),
  })));
}

async function serveAssets(context, opts) {
  await context.route(CDN, (route) => {
    if (opts && opts.down) return route.abort("internetdisconnected");
    const name = route.request().url().match(CDN)[1];
    const file = path.join(WEB_DIR, name);
    if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: "" });
    const type = name.endsWith(".css") ? "text/css" : name.endsWith(".json") ? "application/json" : "text/javascript";
    return route.fulfill({ status: 200, contentType: type, body: fs.readFileSync(file) });
  });
}

const DEFAULT_CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, "config-schema.json"), "utf8")).defaults;

async function openPaired(browser, server, opts) {
  const options = opts || {};
  const context = await browser.newContext(options.viewport ? { viewport: options.viewport } : {});
  await context.addInitScript((token) => {
    if (!window.sessionStorage.getItem("seeded")) {
      window.localStorage.setItem("axotube-pair-token", token);
      window.sessionStorage.setItem("seeded", "1");
    }
  }, "test-token");
  await serveAssets(context, { down: !!options.cdnDown });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => d.accept());
  await page.goto(server.base + "/");
  return { page, errors, context };
}

// The page opens on Overview. Wait for it to be rendered from the loaded settings.
async function waitForSettings(page) {
  await page.waitForSelector("#nav", { state: "attached" });
  await page.waitForSelector(".cards");
}

async function withBrowser(fn) {
  const browser = await pw.chromium.launch({ executablePath: chromePath, args: ["--no-sandbox", "--disable-gpu"] });
  try {
    return await fn(browser);
  } finally {
    await browser.close();
  }
}

test("a changed switch is counted, then saved with the TV's revision", { skip: SKIP, timeout: 60000 }, async () => {
  const tv = makeTv({ revision: 3, config: DEFAULT_CONFIG });
  const server = await startServer(tv);
  try {
    await withBrowser(async (browser) => {
      const { page, errors, context } = await openPaired(browser, server);
      await waitForSettings(page);
      await page.click('[data-section="browse"]');
      await page.waitForSelector('[data-key="enableShorts"]');

      assert.equal(await page.isDisabled("#saveBtn"), true, "nothing to save at first");
      await page.click('[data-key="enableShorts"] input[role="switch"]');
      assert.match(await page.textContent("#saveCount"), /1 unsaved change/);
      assert.equal(await page.isDisabled("#saveBtn"), false);

      await page.click("#saveBtn");
      await page.waitForFunction(() => document.getElementById("conn").textContent.indexOf("revision 4") !== -1);
      assert.equal(tv.posts.length, 1, "one save request");
      assert.equal(tv.posts[0].revision, 3, "sent the revision it loaded");
      assert.equal(tv.posts[0].config.enableShorts, false, "sent the changed value");
      assert.equal(tv.config.enableShorts, false, "the TV stored it");
      assert.deepEqual(errors, [], "no page errors");
      await context.close();
    });
  } finally {
    await server.close();
  }
});

test("a stale save re-reads the TV and asks before overwriting a conflicting edit", { skip: SKIP, timeout: 60000 }, async () => {
  const tv = makeTv({ revision: 3, config: DEFAULT_CONFIG });
  const server = await startServer(tv);
  try {
    await withBrowser(async (browser) => {
      const { page, errors, context } = await openPaired(browser, server);
      await waitForSettings(page);

      // Edit quality here, while the TV changes quality and ad blocking elsewhere.
      await page.fill("#search", "quality");
      await page.waitForSelector('[data-key="preferredVideoQuality"] select');
      await page.selectOption('[data-key="preferredVideoQuality"] select', "1080p");

      tv.revision = 4;
      tv.config = Object.assign({}, DEFAULT_CONFIG, { preferredVideoQuality: "720p", enableAdBlock: false });

      await page.click("#saveBtn");
      await page.waitForSelector(".conflicts");
      assert.match(await page.textContent(".conflicts h2"), /changed on your TV/);
      assert.equal(await page.isDisabled("#saveBtn"), true, "cannot save until the conflict is decided");

      const row = page.locator(".conflict-row", { hasText: "Preferred video quality" });
      await row.getByRole("button", { name: "Keep mine" }).click();
      assert.equal(await page.isDisabled("#saveBtn"), false, "save is available once decided");

      await page.click("#saveBtn");
      await page.waitForFunction(() => document.getElementById("conn").textContent.indexOf("revision 5") !== -1);
      const sent = tv.posts[tv.posts.length - 1];
      assert.equal(sent.revision, 4, "resubmitted with the latest revision");
      assert.equal(sent.config.preferredVideoQuality, "1080p", "the user's choice was kept");
      assert.equal(sent.config.enableAdBlock, false, "the untouched TV change was accepted, not overwritten");
      assert.deepEqual(errors, [], "no page errors");
      await context.close();
    });
  } finally {
    await server.close();
  }
});

test("discard restores the saved value without sending anything", { skip: SKIP, timeout: 60000 }, async () => {
  const tv = makeTv({ revision: 3, config: DEFAULT_CONFIG });
  const server = await startServer(tv);
  try {
    await withBrowser(async (browser) => {
      const { page, context } = await openPaired(browser, server);
      await waitForSettings(page);
      await page.fill("#search", "shorts");
      await page.waitForSelector('[data-key="enableShorts"]');
      await page.click('[data-key="enableShorts"] input[role="switch"]');
      await page.click("#discardBtn");
      assert.equal(await page.isChecked('[data-key="enableShorts"] input[role="switch"]'), true, "back to the saved value");
      assert.equal(tv.posts.length, 0, "discard sends no request");
      await context.close();
    });
  } finally {
    await server.close();
  }
});

test("search finds a setting by an alias, not only its internal key", { skip: SKIP, timeout: 60000 }, async () => {
  const tv = makeTv({ revision: 3, config: DEFAULT_CONFIG });
  const server = await startServer(tv);
  try {
    await withBrowser(async (browser) => {
      const { page, context } = await openPaired(browser, server);
      await waitForSettings(page);
      await page.fill("#search", "4K");
      await page.waitForSelector('[data-key="preferredVideoQuality"]');
      assert.equal(await page.isVisible('[data-key="preferredVideoQuality"]'), true);
      await context.close();
    });
  } finally {
    await server.close();
  }
});

test("when the CDN cannot be reached the page says so, rather than staying blank", { skip: SKIP, timeout: 60000 }, async () => {
  const tv = makeTv({ revision: 3, config: DEFAULT_CONFIG });
  const server = await startServer(tv);
  try {
    await withBrowser(async (browser) => {
      const { page, errors, context } = await openPaired(browser, server, { cdnDown: true });
      await page.waitForSelector("#bootError:not([hidden])", { timeout: 15000 });
      assert.match(await page.textContent("#bootError"), /could not load its interface assets/i);
      assert.deepEqual(errors, [], "a failed asset is not an uncaught error");
      await context.close();
    });
  } finally {
    await server.close();
  }
});

test("a phone-width screen has no horizontal scroll and keeps the save bar in view", { skip: SKIP, timeout: 60000 }, async () => {
  const tv = makeTv({ revision: 3, config: DEFAULT_CONFIG });
  const server = await startServer(tv);
  try {
    await withBrowser(async (browser) => {
      const { page, context } = await openPaired(browser, server, { viewport: { width: 320, height: 640 } });
      await waitForSettings(page);
      await page.selectOption("#sectionSelect", "playback");
      await page.click('[data-key="enableRemainingTime"] input[role="switch"]');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 0, "no horizontal overflow at 320px (got " + overflow + ")");
      assert.equal(await page.isVisible("#savebar"), true, "save bar is visible");
      await context.close();
    });
  } finally {
    await server.close();
  }
});

test("forgetting this browser clears its pairing and returns to the code screen", { skip: SKIP, timeout: 60000 }, async () => {
  const tv = makeTv({ revision: 3, config: DEFAULT_CONFIG });
  const server = await startServer(tv);
  try {
    await withBrowser(async (browser) => {
      const { page, context } = await openPaired(browser, server);
      await waitForSettings(page);
      await page.click('[data-section="overview"]');
      await page.click("#forgetBtn");
      await page.waitForSelector("#forgetDialog[open]");
      await page.click("#forgetConfirm");
      await page.waitForSelector("#pairing:not([hidden])");
      const token = await page.evaluate(() => window.localStorage.getItem("axotube-pair-token"));
      assert.equal(token, null, "this browser's token is removed");
      await context.close();
    });
  } finally {
    await server.close();
  }
});

test("the syslog server is checked while typing and the port is typed, not slid", { skip: SKIP, timeout: 60000 }, async () => {
  const tv = makeTv({ revision: 1, config: Object.assign({}, DEFAULT_CONFIG, { syslogEnabled: true, syslogName: "AxoTube-Tizen-6.5" }) });
  const server = await startServer(tv);
  try {
    await withBrowser(async (browser) => {
      const { page, errors, context } = await openPaired(browser, server);
      await waitForSettings(page);
      await page.click('[data-section="system"]');
      const host = page.locator('[data-key="syslogHost"]');
      await host.waitFor();
      assert.equal(await host.locator("input").getAttribute("placeholder"), "192.168.1.10");
      await host.locator("input").fill("192.168.1");
      assert.match(await host.textContent(), /Enter only an IP address or host name/);
      await host.locator("input").fill("192.168.1.20");
      assert.doesNotMatch(await host.textContent(), /Enter only an IP address or host name/);
      assert.equal(await page.locator('[data-key="syslogPort"] input[type="range"]').count(), 0);
      assert.equal(await page.locator('[data-key="syslogPort"] input[type="number"]').inputValue(), "514");
      assert.equal(await page.locator('[data-key="syslogName"] input').inputValue(), "AxoTube-Tizen-6.5");
      if (process.env.SHOT) await host.screenshot({ path: process.env.SHOT });
      assert.deepEqual(errors, []);
      await context.close();
    });
  } finally {
    await server.close();
  }
});

test("log categories are buttons with labels, and nothing else can be typed", { skip: SKIP, timeout: 60000 }, async () => {
  const tv = makeTv({ revision: 1, config: Object.assign({}, DEFAULT_CONFIG, { enableDebugLogs: true }) });
  const server = await startServer(tv);
  try {
    await withBrowser(async (browser) => {
      const { page, errors, context } = await openPaired(browser, server);
      await waitForSettings(page);
      await page.click('[data-section="system"]');
      const row = page.locator('[data-key="logCategories"]');
      await row.waitFor();
      assert.equal(await row.locator('button[aria-pressed="true"]').count(), 3);
      assert.equal(await row.locator("input").count(), 0);
      await row.getByRole("button", { name: "Shorts & filters" }).click();
      assert.ok((await row.locator(".setting-info").boundingBox()).width > 300, "the text keeps its room next to the buttons");
      if (process.env.SHOT) await row.screenshot({ path: process.env.SHOT });
      await page.click("#saveBtn");
      await page.waitForFunction(() => document.getElementById("conn").textContent.indexOf("revision 2") !== -1);
      assert.deepEqual(tv.config.logCategories, ["navigation", "playback", "service", "filters"]);
      assert.deepEqual(errors, []);
      await context.close();
    });
  } finally {
    await server.close();
  }
});

test("sidebar items and pages are single buttons, and the startup page is a filtered list", { skip: SKIP, timeout: 60000 }, async () => {
  const tv = makeTv({
    revision: 3,
    config: Object.assign({}, DEFAULT_CONFIG, {
      watchedVideosMode: "hide",
      hideWatchedVideosPages: ["home", "old-page"],
      launchToOnStartup: '{"browseEndpoint":{"browseId":"FEtopics"}}',
    }),
  });
  const server = await startServer(tv);
  try {
    await withBrowser(async (browser) => {
      const { page, errors, context } = await openPaired(browser, server, { viewport: { width: 390, height: 800 } });
      await waitForSettings(page);
      await page.evaluate(() => document.querySelector('[data-section="browse"]').click());
      const startup = '[data-key="launchToOnStartup"] select';
      const labels = () => page.$$eval(startup + " option", (all) => all.map((o) => o.textContent));
      // Startup page sits under Advanced, which is folded again after each save.
      const openAdvanced = () => page.click("details.advanced:not([open]) > summary");
      await openAdvanced();
      await page.waitForSelector(startup);

      assert.equal(await page.$eval(startup, (x) => x.selectedOptions[0].textContent), "Home");
      assert.ok((await labels()).includes("Sports"));

      const pages = '[data-key="hideWatchedVideosPages"]';
      assert.equal(await page.locator(pages + " input").count(), 0);
      assert.equal(await page.locator(pages + " button.suggest", { hasText: "Home" }).count(), 1);
      await page.click(pages + ' button.suggest:has-text("old-page")');
      await page.click('[data-key="disabledSidebarContents"] button.suggest:has-text("Sports")');
      assert.ok(!(await labels()).includes("Sports"), "a hidden item leaves the startup list at once");

      await page.selectOption(startup, { label: "Music" });
      await page.click("#saveBtn");
      await page.waitForFunction(() => document.getElementById("conn").textContent.indexOf("revision 4") !== -1);
      assert.deepEqual(tv.config.hideWatchedVideosPages, ["home"]);
      assert.deepEqual(tv.config.disabledSidebarContents, ["TROPHY"]);
      assert.equal(tv.config.launchToOnStartup, '{"browseEndpoint":{"browseId":"FEtopics_music"}}');

      await openAdvanced();
      await page.selectOption(startup, { label: "Home" });
      await page.click("#saveBtn");
      await page.waitForFunction(() => document.getElementById("conn").textContent.indexOf("revision 5") !== -1);
      assert.equal(tv.config.launchToOnStartup, null);
      assert.deepEqual(errors, []);
      await context.close();
    });
  } finally {
    await server.close();
  }
});

for (const key of ["subscriptionHiddenChannels", "hiddenChannels"]) test(`a list without fixed options takes typed values (${key})`, { skip: SKIP, timeout: 60000 }, async () => {
  const tv = makeTv({ revision: 3, config: Object.assign({}, DEFAULT_CONFIG, { [key]: ["One"] }) });
  const server = await startServer(tv);
  try {
    await withBrowser(async (browser) => {
      const { page, errors, context } = await openPaired(browser, server, { viewport: { width: 390, height: 800 } });
      await waitForSettings(page);
      await page.evaluate(() => document.querySelector('[data-section="browse"]').click());
      const list = `[data-key="${key}"]`;
      await page.fill(list + " input", "  Two ");
      await page.press(list + " input", "Enter");
      await page.fill(list + " input", "Three");
      await page.click(list + ' button:text-is("Add")');
      await page.click(list + ' button.suggest:has-text("One")');
      await page.click("#saveBtn");
      await page.waitForFunction(() => document.getElementById("conn").textContent.indexOf("revision 4") !== -1);
      assert.deepEqual(tv.config[key], ["Two", "Three"]);
      assert.deepEqual(errors, []);
      await context.close();
    });
  } finally {
    await server.close();
  }
});

test("the subscribed channels of the TV are offered as buttons", { skip: SKIP, timeout: 60000 }, async () => {
  const tv = makeTv({ revision: 3, config: Object.assign({}, DEFAULT_CONFIG, { subscriptionHiddenChannels: ["gnu", "Gone"] }) });
  tv.channels = ["Alpha", "Gnu", "Zed <b>"];
  const server = await startServer(tv);
  try {
    await withBrowser(async (browser) => {
      const { page, errors, context } = await openPaired(browser, server, { viewport: { width: 390, height: 800 } });
      await waitForSettings(page);
      assert.equal(tv.channelRequests, 0, "not asked for before the section is open");
      await page.evaluate(() => document.querySelector('[data-section="browse"]').click());
      const list = '[data-key="subscriptionHiddenChannels"]';
      assert.match(await page.textContent(list), /Getting your channels from the TV/);
      await page.waitForSelector(list + ' button.suggest:has-text("Alpha")');
      assert.deepEqual(await page.$$eval(list + " button.suggest", (all) => all.map((b) => b.textContent)),
        ["\u2713 gnu", "\u2713 Gone", "Alpha", "Zed <b>"], "chosen ones first, none twice");
      assert.equal(await page.isVisible(list + ' [role="status"]'), false);
      await page.click(list + ' button.suggest:has-text("Alpha")');
      await page.click("#saveBtn");
      await page.waitForFunction(() => document.getElementById("conn").textContent.indexOf("revision 4") !== -1);
      assert.deepEqual(tv.config.subscriptionHiddenChannels, ["gnu", "Gone", "Alpha"]);
      assert.equal(tv.channelRequests, 2, "asked once per visit");
      assert.deepEqual(errors, []);
      await context.close();
    });
  } finally {
    await server.close();
  }
});

test("the sleep timer is picked on the phone and set on the TV at once", { skip: SKIP, timeout: 60000 }, async () => {
  const tv = makeTv({ revision: 3, config: Object.assign({}, DEFAULT_CONFIG, { settingsMode: "simple" }) });
  const server = await startServer(tv);
  try {
    await withBrowser(async (browser) => {
      const { page, errors, context } = await openPaired(browser, server, { viewport: { width: 390, height: 800 } });
      await waitForSettings(page);
      await page.evaluate(() => document.querySelector('[data-section="playback"]').click());
      const row = page.locator('[data-key="sleepTimerMinutes"]');
      const press = (name) => row.getByRole("button", { name, exact: true }).click();
      const status = (text) => row.locator(".sleep-status", { hasText: text }).waitFor({ timeout: 5000 });
      await status(/^Off$/);
      assert.equal(await row.getByRole("button", { name: "Turn off" }).count(), 0, "nothing to turn off");
      assert.equal(await row.locator(".sleep-value").textContent(), "30 min");
      for (let i = 0; i < 3; i++) await press("10 minutes less");
      assert.equal(await row.locator(".sleep-value").textContent(), "10 min", "stops at the limit");
      await row.locator('input[type="range"]').fill("1440");
      assert.equal(await row.locator(".sleep-value").textContent(), "24 h");
      await row.locator('input[type="range"]').fill("80");
      await press("10 minutes more");
      await press("Start");
      await status(/^On: 1 h 30 min left, ends at /);
      if (process.env.SLEEP_SHOT) await row.screenshot({ path: process.env.SLEEP_SHOT });
      await press("End of current video");
      await status("stops at the end of the current video");
      await press("Turn off");
      await status(/^Off$/);
      assert.deepEqual(tv.commands.map((c) => c.mode), [90, "endOfVideo", "off"]);
      assert.equal(await page.isVisible("#savebar"), false, "there is nothing to save");
      assert.equal(tv.posts.length, 0);
      assert.deepEqual(errors, []);
      await context.close();
    });
  } finally {
    await server.close();
  }
});

test("the sidebar is sorted by dragging, and hidden items keep their place", { skip: SKIP, timeout: 60000 }, async () => {
  const tv = makeTv({ revision: 3, config: Object.assign({}, DEFAULT_CONFIG, { sidebarContentsOrder: ["FElibrary", "TROPHY", "SEARCH"] }) });
  tv.sidebar = ["SEARCH|Suche", "FEtopics|Startseite", "FEsubscriptions|Abos", "FElibrary|Mediathek"];
  const server = await startServer(tv);
  try {
    await withBrowser(async (browser) => {
      const { page, errors, context } = await openPaired(browser, server, { viewport: { width: 390, height: 800 } });
      await waitForSettings(page);
      await page.evaluate(() => document.querySelector('[data-section="browse"]').click());
      const list = '[data-key="sidebarContentsOrder"]';
      const names = () => page.locator(list + " .order-row span").allTextContents();
      const handle = (name) => page.locator(list + " .order-row", { hasText: name }).locator("button");
      await page.waitForSelector(list + " .order-row");
      assert.deepEqual(await names(), ["Mediathek", "Suche", "Startseite", "Abos"]);
      await handle("Abos").scrollIntoViewIfNeeded();
      const from = await handle("Abos").boundingBox();
      const to = await handle("Mediathek").boundingBox();
      await page.mouse.move(from.x + 20, from.y + 20);
      await page.mouse.down();
      await page.mouse.move(to.x + 20, to.y + 4, { steps: 8 });
      await page.mouse.up();
      assert.deepEqual(await names(), ["Abos", "Mediathek", "Suche", "Startseite"]);
      await handle("Startseite").press("ArrowUp");
      assert.deepEqual(await names(), ["Abos", "Mediathek", "Startseite", "Suche"]);
      if (process.env.SIDEBAR_SHOT) await page.locator(list).screenshot({ path: process.env.SIDEBAR_SHOT });
      await page.click("#saveBtn");
      await page.waitForFunction(() => document.getElementById("conn").textContent.indexOf("revision 4") !== -1);
      assert.deepEqual(tv.config.sidebarContentsOrder, ["FEsubscriptions", "TROPHY", "FElibrary", "FEtopics", "SEARCH"]);
      await page.click(list + ' button:has-text("Default order")');
      assert.deepEqual(await names(), ["Suche", "Startseite", "Abos", "Mediathek"]);
      assert.deepEqual(errors, []);
      await context.close();
    });
  } finally {
    await server.close();
  }
});
