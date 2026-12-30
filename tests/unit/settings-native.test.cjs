const { blank, BLANK_IMPORT, BLANK_EXPORT, BLANK_EXPORT_LIST } = require("../support/module-source.cjs");
// Drives the real mods/ui/settings.js native renderer with stubbed YouTube
// renderers. Checks lazy panel opening, in-place refresh after a write, schema
// clamping for the stepper, the SponsorBlock segment cycle, and that every
// string and config key the tree uses actually exists.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const chrome47 = require("../support/chrome47.cjs");

const ROOT = path.resolve(__dirname, "..", "..");
const SOURCE = [
  "mods/ui/settings/manifestSettings.generated.js",
  "mods/ui/settings/metadata.js",
  "mods/ui/settings/subscriptionChannels.js",
  "mods/ui/settings/sidebarOrder.js",
  "mods/ui/settings/sections.js",
  "mods/ui/settings/treeBuilder.js",
  "mods/ui/settings/renderers.js",
  "mods/ui/settings/actions.js",
  "mods/ui/settings.js",
].map((rel) => fs.readFileSync(path.join(ROOT, rel), "utf8"))
  // The channel list compares names with the filter's own function.
  .concat(/export function nameKey[\s\S]*?\n}/.exec(fs.readFileSync(path.join(ROOT, "mods/features/subscriptionFilter.js"), "utf8"))[0])
  .join("\n");
const SCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, "config-schema.json"), "utf8"));
const EN = JSON.parse(
  fs.readFileSync(path.join(ROOT, "mods/translations/resources/en.json"), "utf8"),
);

function harness(initial = {}, pairing = null, status = { checked: true, service: { version: "2.0", launchDebugger: false, bundle: null }, proxy: null }, extraCtx = {}) {
  const launchWrites = [];
  const toasts = [];
  const hostLocation = { href: "" };
  const config = {
    enableAdBlock: true,
    previewLengthSeconds: 40,
    sponsorBlockManualSkips: [],
    enableSponsorBlock: true,
    enableSponsorBlockSponsor: true,
    ...initial,
  };
  const shown = [];
  const writes = [];
  const hostWindow = { h5vcc: { tizentube: { GetVersion: () => "1.0", SetFrameRate() {} } } };
  const ctx = chrome47.createContext({
    t: (k) => k,
    AXOTUBE_VERSION: "test-version",
    configSchema: SCHEMA,
    configRead: (k) => config[k],
    writeClientSetting: (k, valName, value) => {
      writes.push({ k, valName, value });
      if (valName === "arrayValue") {
        const arr = (config[k] || []).slice();
        if (arr.indexOf(value) !== -1) arr.splice(arr.indexOf(value), 1);
        else arr.push(value);
        config[k] = arr;
      } else {
        config[k] = value;
      }
      return true;
    },
    generateQRCode: (link) => ({ link }),
    getPairingInfo: () => pairing,
    // Status stubs: refreshStatus answers at once with the status the test set up.
    getServiceStatus: () => status,
    refreshStatus: (done) => {
      if (done) done();
    },
    setLaunchMode: (modeOrDebugger, done) => {
      const mode = typeof modeOrDebugger === "string"
        ? modeOrDebugger
        : (modeOrDebugger ? "debugger" : "proxy");
      launchWrites.push(modeOrDebugger);
      status.service = Object.assign({}, status.service, {
        launchMode: mode,
        launchDebugger: mode === "debugger",
      });
      done(true);
    },
    debugLog() {},
    showToast: (title, text) => toasts.push(text),
    location: hostLocation,
    showModal: (header, content, id, update) =>
      shown.push({ header, rows: content.overlayPanelItemListRenderer.items, id, update }),
    buttonItem: (title, icon, commands) => ({
      title: title.title,
      subtitle: title.subtitle,
      secondaryIcon: icon && icon.secondaryIcon,
      commands,
    }),
    overlayPanelItemListRenderer: (items, selectedIndex) => ({
      overlayPanelItemListRenderer: { items, selectedIndex },
    }),
    overlayMessageRenderer: (text) => ({ text }),
    QrCodeRenderer: (qr) => ({ qr: qr.link }),
    window: hostWindow,
    nativeHost: () => hostWindow.h5vcc.tizentube,
    isWebOS: () => false,
    isSafeModeActive: () => false,
    getSleepTimerLabel: () => "Off",
    getSidebarEntries: () => [{ key: "SEARCH", title: "Search" }, { key: "FEsubscriptions", title: "Subs" }],
    getPinnedChannels: () => [],
    moveSidebarEntry: (key, target) => { config.sidebarContentsOrder = [key, target]; },
    console,
    ...extraCtx,
  });
  let src = SOURCE.replace(BLANK_IMPORT, blank)
    .replace(/^export default /m, blank)
    .replace(BLANK_EXPORT_LIST, blank).replace(BLANK_EXPORT, blank);
  src += "\n;globalThis.__api = { modernUI, handleSettingsAction, buildSettingsTree };";
  vm.runInContext(src, ctx, { filename: "settings.js" });
  return { api: ctx.__api, config, shown, writes, launchWrites, toasts, hostLocation, status };
}

const action = (row) => row.commands[0].customAction;
const last = (h) => h.shown[h.shown.length - 1];

// Opens the submenu whose title is `title` from the newest panel.
function open(h, title) {
  const row = last(h).rows.find((r) => r.title === title);
  assert.ok(row, `row "${title}" present in the current panel`);
  h.api.handleSettingsAction("SETTINGS_OPEN", action(row).parameters);
  return last(h).rows;
}

// Phone Sync & QR is pinned directly at the top of the root panel.
function openWebConfig(h) {
  return open(h, "settings.webConfig.title");
}

test("the root pins Settings Mode and Phone Sync & QR at the top, followed by 8 sections and About last", () => {
  const h = harness();
  h.api.modernUI();
  assert.equal(h.shown.length, 1);
  assert.equal(h.shown[0].update, false, "root is pushed, not updated");
  // Copied into this realm: arrays built inside the vm context fail strict equality.
  const titles = Array.from(h.shown[0].rows, (r) => r.title).filter((t) => t !== undefined);
  assert.deepEqual(titles, [
    "settings.mode.title",
    "settings.webConfig.title",
    "settings.sections.playback.title",
    "settings.sections.ads.title",
    "settings.sections.browse.title",
    "settings.sections.subtitles.title",
    "settings.sections.remote.title",
    "settings.sections.appearance.title",
    "settings.sections.account.title",
    "settings.sections.system.title",
    "settings.about.title",
  ]);
  open(h, "settings.sections.browse.title");
  assert.equal(h.shown.length, 2);
  assert.equal(h.shown[1].update, false, "submenu is pushed so Back works");
  assert.notEqual(h.shown[1].id, h.shown[0].id, "submenu has its own unique id");
});

test("a toggle inside a submenu writes once and refreshes that panel in place", () => {
  const h = harness();
  h.api.modernUI();
  const rows = open(h, "settings.sections.ads.title");
  const adblock = rows.find((r) => action(r)?.parameters?.key === "enableAdBlock");
  assert.ok(adblock, "ad block toggle present under Ads & SponsorBlock");
  h.api.handleSettingsAction(action(adblock).action, action(adblock).parameters);
  assert.deepEqual(h.writes, [{ k: "enableAdBlock", valName: "boolValue", value: false }]);
  assert.equal(last(h).update, true, "refresh updates the modal in place");
  const adsIndex = h.shown[0].rows.findIndex((r) => r.title === "settings.sections.ads.title");
  assert.equal(last(h).id, `axo-settings:root.${adsIndex}`, "same unique id as the panel it refreshes");
});

test("stepper steps the value and clamps to the schema range", () => {
  const h = harness({ enablePreviews: true });
  h.api.modernUI();
  open(h, "settings.sections.browse.title");
  open(h, "settings.submenus.hoverPreviews.title");
  const length = last(h).rows.find((r) => r.title === "Preview length");
  assert.ok(length, "preview length row present");
  h.api.handleSettingsAction("SETTINGS_OPEN", action(length).parameters);
  const stepPanel = last(h).rows;
  const up = stepPanel[2];
  h.api.handleSettingsAction(action(up).action, action(up).parameters);
  assert.equal(h.config.previewLengthSeconds, 45);
  h.config.previewLengthSeconds = 118;
  h.api.handleSettingsAction("SETTINGS_STEP", {
    key: "previewLengthSeconds",
    step: 5,
    panel: action(up).parameters.panel,
  });
  assert.equal(h.config.previewLengthSeconds, 120, "clamped to the schema maximum");
});

test("a segment type cycles skip automatically, show a skip button, then off", () => {
  const h = harness({ enableSponsorBlockIntro: true, sponsorBlockManualSkips: [] });
  h.api.modernUI();
  open(h, "settings.sections.ads.title");
  open(h, "settings.submenus.sponsorBlock.title");
  open(h, "settings.ads.segmentTypes.title");
  const press = (rowTitle) => {
    const row = last(h).rows.find((r) => r.title === rowTitle);
    assert.ok(row, `segment row ${rowTitle}`);
    h.api.handleSettingsAction(action(row).action, action(row).parameters);
  };
  const modeOf = (rowTitle) => last(h).rows.find((r) => r.title === rowTitle).subtitle;

  assert.equal(modeOf("settings.ads.segments.sponsor"), "settings.segmentModes.skip");

  press("settings.ads.segments.sponsor"); // skip -> show
  assert.equal(h.config.sponsorBlockManualSkips.indexOf("sponsor") !== -1, true);
  assert.equal(h.config.enableSponsorBlockSponsor, true);
  assert.equal(modeOf("settings.ads.segments.sponsor"), "settings.segmentModes.show");

  press("settings.ads.segments.sponsor"); // show -> off
  assert.equal(h.config.enableSponsorBlockSponsor, false);
  assert.equal(h.config.sponsorBlockManualSkips.indexOf("sponsor"), -1, "manual flag cleared");
  assert.equal(modeOf("settings.ads.segments.sponsor"), "settings.segmentModes.off");

  press("settings.ads.segments.sponsor"); // off -> skip
  assert.equal(h.config.enableSponsorBlockSponsor, true);
  assert.equal(h.config.sponsorBlockManualSkips.indexOf("sponsor"), -1);
  assert.equal(modeOf("settings.ads.segments.sponsor"), "settings.segmentModes.skip");

  // Only the keys that need to change are written, so an array write never toggles the wrong way.
  const arrayWrites = h.writes.filter((w) => w.valName === "arrayValue");
  assert.deepEqual(
    arrayWrites.map((w) => w.value),
    ["sponsor", "sponsor"],
  );
});

test("every string key the settings tree uses exists in en.json", () => {
  const flat = new Set();
  const walk = (obj, prefix) => {
    for (const [k, v] of Object.entries(obj)) {
      const p = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === "object") walk(v, p);
      else flat.add(p);
    }
  };
  walk(EN, "");

  const literal = Array.from(SOURCE.matchAll(/\bt\(\s*"(settings\.[^"]+)"/g), (m) => m[1]);
  const missing = literal.filter((k) => !flat.has(k));
  assert.deepEqual(missing, [], "literal keys missing from en.json");

  // Keys built from a template: check every value the template can take.
  const dynamic = [
    ...["skip", "show", "off"].map((m) => `settings.segmentModes.${m}`),
    ...[
      "sponsor",
      "intro",
      "outro",
      "interaction",
      "selfpromo",
      "preview",
      "filler",
      "music_offtopic",
    ].map((c) => `settings.ads.segments.${c}`),
    ...[
      "default",
      "black",
      "darkGray",
      "charcoal",
      "navy",
      "darkRed",
      "darkGreen",
      "darkPurple",
    ].map((c) => `settings.appearance.colors.${c}`),
    ...["default", "white", "gray", "red", "blue", "green", "purple", "yellow"].map(
      (c) => `settings.appearance.textColors.${c}`,
    ),
  ];
  assert.deepEqual(
    dynamic.filter((k) => !flat.has(k)),
    [],
    "template keys missing from en.json",
  );
});

test("every config key the built tree reads or writes is in the schema", () => {
  const h = harness();
  const known = new Set(Object.keys(SCHEMA.defaults));
  const used = new Set();
  const walk = (list) => {
    for (const node of list) {
      if (!node) continue;
      // Radio rows bind a config key; toggles and steppers bind their value.
      if (node.key !== undefined) used.add(node.key);
      else if (node.arrayToEdit !== undefined) used.add(node.arrayToEdit);
      else if (typeof node.value === "string" && !node.options && !node.action && !node.segment)
        used.add(node.value);
      // Multi-select children are list values, not keys, so they are not walked.
      if (node.arrayToEdit === undefined && Array.isArray(node.options)) walk(node.options);
    }
  };
  walk(h.api.buildSettingsTree());
  // Segment enable keys are reached through a table, not a node value.
  for (const k of [
    "enableSponsorBlockSponsor",
    "enableSponsorBlockIntro",
    "enableSponsorBlockOutro",
    "enableSponsorBlockInteraction",
    "enableSponsorBlockSelfPromo",
    "enableSponsorBlockPreview",
    "enableSponsorBlockFiller",
    "enableSponsorBlockMusicOfftopic",
  ]) {
    used.add(k);
  }
  const unknown = Array.from(used).filter((k) => !known.has(k));
  assert.deepEqual(unknown, [], "keys missing from config-schema.json defaults");
});

test("phone sync shows the QR code, the address and the code from the live pairing store", () => {
  const h = harness({}, { code: "123456", urls: ["http://192.168.1.5:8090"] });
  h.api.modernUI();
  const rows = openWebConfig(h);
  const shown = rows.map((r) => r.text || r.qr || r.title);
  assert.ok(shown.includes("settings.phoneSync.intro"));
  assert.ok(shown.includes("settings.phoneSync.address"));
  assert.ok(shown.includes("settings.phoneSync.code"));
  assert.ok(!rows.some((r) => r.qr), "the QR is in its own panel, not in the text panel");
  const qr = open(h, "settings.webConfig.qrTitle");
  assert.ok(qr.some((r) => r.qr === "http://192.168.1.5:8090/?code=123456"), "the QR carries the pairing code");
  assert.equal(qr.filter((r) => r.qr).length, 1, "the QR panel shows only the code");
});

test("web config without pairing info says so, and shows no QR code", () => {
  const h = harness({}, null);
  h.api.modernUI();
  const rows = openWebConfig(h);
  assert.ok(rows.some((r) => r.text === "settings.phoneSync.waiting"));
  assert.ok(!rows.some((r) => r.qr !== undefined), "no QR without a pairing code");
});

test("phone sync with a code but no address still shows the code, without a QR", () => {
  const h = harness({}, { code: "654321", urls: [] });
  h.api.modernUI();
  const rows = openWebConfig(h);
  assert.ok(rows.some((r) => r.text === "settings.phoneSync.code"));
  assert.ok(!rows.some((r) => r.qr !== undefined));
});


// Redesign: Web config, About and Advanced.

function texts(rows) {
  return rows.map((r) => r.text).filter((x) => x !== undefined);
}

test("About lists the userscript, service, proxy, bundle and launch mode, with Socials below", () => {
  const h = harness({}, null, {
    checked: true,
    service: { version: "1.31.3", launchDebugger: false, bundle: { current: "1.31.3", latest: "1.31.4", available: true } },
    proxy: { version: "1.31.3" },
  });
  h.api.modernUI();
  const rows = open(h, "settings.about.title");
  const lines = texts(rows);
  assert.ok(lines.includes("settings.about.userscript"));
  assert.ok(lines.includes("settings.about.serviceOnline"));
  assert.ok(lines.includes("settings.about.proxyOnline"));
  assert.ok(lines.includes("settings.about.bundleUpdate"), "an available update is named");
  assert.ok(lines.includes("settings.about.launchMode"));
  assert.ok(!rows.some((r) => r.qr), "About shows no QR codes itself");
  assert.ok(rows.some((r) => r.title === "settings.about.socials.title"), "Socials is a button below the text");
  const socials = open(h, "settings.about.socials.title");
  assert.ok(socials.some((r) => r.title === "GitHub"), "Socials lists GitHub");
  assert.ok(socials.some((r) => r.title === "Discord"), "Socials lists Discord");
  const github = open(h, "GitHub");
  assert.ok(github.some((r) => r.qr === "https://github.com/TizenDroid/axotube"), "GitHub opens its QR code");
});

test("About says what is not running when the service and proxy do not answer", () => {
  const h = harness({}, null, { checked: true, service: null, proxy: null });
  h.api.modernUI();
  const lines = texts(open(h, "settings.about.title"));
  assert.ok(lines.includes("settings.about.serviceOffline"));
  assert.ok(lines.includes("settings.about.proxyOffline"));
  assert.ok(lines.includes("settings.about.launchUnknown"));
});

test("About shows checking until the first check has answered", () => {
  const h = harness({}, null, { checked: false, service: null, proxy: null });
  h.api.modernUI();
  const lines = texts(open(h, "settings.about.title"));
  assert.ok(lines.includes("settings.status.checking"));
  assert.ok(!lines.includes("settings.about.serviceOffline"), "no offline claim before the check");
});

test("Web config says the service is not running and shows no QR code", () => {
  const h = harness({}, { code: "123456", urls: ["http://192.168.1.5:8090"] }, { checked: true, service: null, proxy: null });
  h.api.modernUI();
  const rows = openWebConfig(h);
  assert.ok(texts(rows).includes("settings.webConfig.offline"));
  assert.ok(!rows.some((r) => r.qr !== undefined), "no QR while the service is off");
});

test("opening a panel with a refresh draws it again once the check answers", () => {
  const h = harness();
  h.api.modernUI();
  open(h, "settings.about.title");
  assert.ok(h.shown.some((s) => s.update === true), "the same modal is updated in place");
});

test("launch mode shows the stored choice and a click writes it through the service", () => {
  const h = harness({}, null, { checked: true, service: { version: "2", launchMode: "proxy", launchDebugger: false, bundle: null }, proxy: null });
  h.api.modernUI();
  open(h, "settings.sections.system.title");
  open(h, "settings.submenus.tvExtras.title");
  const rows = open(h, "settings.advanced.launch.title");
  const autoRow = rows.find((r) => r.title === "settings.advanced.launch.auto");
  const proxy = rows.find((r) => r.title === "settings.advanced.launch.proxy");
  const debuggerRow = rows.find((r) => r.title === "settings.advanced.launch.debugger");
  assert.equal(autoRow.secondaryIcon, "RADIO_BUTTON_UNCHECKED");
  assert.equal(proxy.secondaryIcon, "RADIO_BUTTON_CHECKED");
  assert.equal(debuggerRow.secondaryIcon, "RADIO_BUTTON_UNCHECKED");

  const cmd = debuggerRow.commands[0].customAction;
  assert.equal(cmd.action, "SETTINGS_LAUNCH");
  h.api.handleSettingsAction(cmd.action, cmd.parameters);
  assert.deepEqual(h.launchWrites, ["debugger"]);
  assert.deepEqual(h.toasts, ["settings.advanced.launch.saved"]);
  const after = last(h).rows.find((r) => r.title === "settings.advanced.launch.debugger");
  assert.equal(after.secondaryIcon, "RADIO_BUTTON_CHECKED", "the panel redraws with the new choice");
});

test("the user agent radio shows auto as the Samsung agent and writes android when picked", () => {
  const h = harness({ userAgentProfile: "auto" });
  h.api.modernUI();
  open(h, "settings.sections.system.title");
  open(h, "settings.submenus.tvExtras.title");
  const rows = open(h, "settings.advanced.userAgent.title");
  const samsung = rows.find((r) => r.title === "settings.advanced.userAgent.samsung");
  const phone = rows.find((r) => r.title === "settings.advanced.userAgent.android");
  assert.equal(samsung.secondaryIcon, "RADIO_BUTTON_CHECKED", "auto shows as the Samsung agent");
  assert.equal(phone.secondaryIcon, "RADIO_BUTTON_UNCHECKED");

  const cmd = phone.commands[0].customAction;
  h.api.handleSettingsAction(cmd.action, cmd.parameters);
  assert.deepEqual(h.writes.at(-1), { k: "userAgentProfile", valName: "stringValue", value: "android" });
  assert.equal(h.config.userAgentProfile, "android");
});

test("the diagnostics shortcut opens the proxy's diagnostics page", () => {
  const h = harness();
  h.api.modernUI();
  const rows = open(h, "settings.sections.system.title");
  const row = rows.find((r) => r.title === "settings.advanced.diagnostics.title");
  const cmd = row.commands[0].customAction;
  assert.equal(cmd.action, "SETTINGS_OPEN_DIAGNOSTICS");
  h.api.handleSettingsAction(cmd.action, cmd.parameters);
  assert.equal(h.hostLocation.href, "http://127.0.0.1:8081/axotube/diagnostics");
});

test("dependent child rows hide when parent is Off and appear immediately in place when toggled On", () => {
  const h = harness({ enableSponsorBlock: false, enablePatchingVideoPlayer: false });
  h.api.modernUI();
  open(h, "settings.sections.ads.title");
  const sbRowsOff = open(h, "settings.submenus.sponsorBlock.title");
  const sbTitlesOff = Array.from(sbRowsOff, (r) => r.title);
  assert.deepEqual(sbTitlesOff, ["Use SponsorBlock"], "all SponsorBlock child rows hidden while off");

  // Toggle Use SponsorBlock ON in place
  const sbToggle = sbRowsOff[0];
  h.api.handleSettingsAction(action(sbToggle).action, action(sbToggle).parameters);
  assert.equal(h.config.enableSponsorBlock, true);
  assert.equal(last(h).update, true, "panel updated in place");
  const sbTitlesOn = Array.from(last(h).rows, (r) => r.title);
  assert.ok(sbTitlesOn.includes("settings.ads.segmentTypes.title"), "Segment Categories appears immediately");
  assert.ok(sbTitlesOn.includes("Timeline markers"), "Timeline markers appears immediately");
  assert.ok(sbTitlesOn.includes("5s Undo Skip"), "5s Undo Skip appears immediately");

  // Toggle back OFF and verify children hide again
  const sbToggleOn = last(h).rows[0];
  h.api.handleSettingsAction(action(sbToggleOn).action, action(sbToggleOn).parameters);
  assert.deepEqual(Array.from(last(h).rows, (r) => r.title), ["Use SponsorBlock"], "children hide again when toggled off");
});

test("concise <= 24 char titles across all visible manifest sections and settings", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "settings-manifest.json"), "utf8"));

  for (const sec of manifest.sections) {
    assert.ok(sec.label.length <= 24, `section ${sec.id} label <= 24 chars`);
  }
  for (const [key, s] of Object.entries(manifest.settings)) {
    if (s.control !== "hidden") {
      assert.ok(s.label.length <= 24, `${key} label "${s.label}" exceeds 24 chars (${s.label.length})`);
    }
  }
});

test("Sleep Timer row in Simple Mode and Playback submenu cycles and refreshes in place", async () => {
  const modes = ["Off", "15m left", "30m left", "60m left", "90m left", "End of current video"];
  let idx = 0;
  const h = harness(
    { settingsMode: "simple" },
    null,
    { checked: true, service: { version: "2.0", launchDebugger: false, bundle: null }, proxy: null },
    {
      getSleepTimerLabel: () => modes[idx],
      cycleSleepTimer: () => Promise.resolve().then(() => {
        idx = (idx + 1) % modes.length;
        return modes[idx];
      }),
    },
  );
  h.api.modernUI();
  const simpleSleep = last(h).rows.find((r) => r.title && r.title.startsWith("settings.playback.sleepTimer.cycle"));
  assert.ok(simpleSleep, "Sleep Timer row present in Simple Mode");
  assert.equal(simpleSleep.title, "settings.playback.sleepTimer.cycle (Off)");
  const cmd = action(simpleSleep);
  assert.equal(cmd.action, "AXO_CYCLE_SLEEP_TIMER");
  assert.equal(cmd.parameters.panel, "root");
  h.api.handleSettingsAction(cmd.action, cmd.parameters);
  await new Promise((r) => setTimeout(r, 10));
  const refreshedSimple = last(h).rows.find((r) => r.title && r.title.startsWith("settings.playback.sleepTimer.cycle"));
  assert.equal(last(h).update, true, "Simple Mode panel refreshed in place");
  assert.equal(refreshedSimple.title, "settings.playback.sleepTimer.cycle (15m left)");

  // Switch to Advanced -> Playback -> Sleep Timer and click again
  h.config.settingsMode = "advanced";
  h.api.modernUI();
  open(h, "settings.sections.playback.title");
  const sleepRows = open(h, "settings.submenus.sleepTimer.title");
  const advSleep = sleepRows[0];
  assert.equal(advSleep.title, "settings.playback.sleepTimer.cycle (15m left)");
  const advCmd = action(advSleep);
  h.api.handleSettingsAction(advCmd.action, advCmd.parameters);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(last(h).update, true, "Sleep Timer submenu refreshed in place");
  assert.equal(last(h).rows[0].title, "settings.playback.sleepTimer.cycle (30m left)");
});

test("deeper sub-sub menus keep Playback, Home & Browsing, and Look & Comfort compact and clarify OLED Screen-Off", () => {
  const h = harness({ settingsMode: "advanced", enableAudioOnlyMode: true, enablePanelShrink: true });
  h.api.modernUI();

  // Playback submenus
  const playbackRows = open(h, "settings.sections.playback.title");
  assert.deepEqual(Array.from(playbackRows, (r) => r.title), [
    "settings.submenus.qualityFormat.title",
    "settings.submenus.speed.title",
    "settings.submenus.videoBehavior.title",
    "settings.submenus.playerButtons.title",
    "settings.submenus.liveStreams.title",
    "settings.submenus.oledScreenOff.title",
    "settings.submenus.sleepTimer.title",
    "settings.reset.sectionTitle",
  ]);
  const videoBehaviorRows = open(h, "settings.submenus.videoBehavior.title");
  assert.ok(videoBehaviorRows.some((r) => r.title === "Auto-fix frozen video"), "enableAutoUnstall rendered in Video Behavior");

  // OLED Screen-Off clarity
  h.api.modernUI();
  open(h, "settings.sections.playback.title");
  const oledRows = open(h, "settings.submenus.oledScreenOff.title");
  assert.equal(oledRows[0].title, "Audio-only screen off");

  // Home & Browsing submenus
  h.api.modernUI();
  const browseRows = open(h, "settings.sections.browse.title");
  assert.deepEqual(Array.from(browseRows, (r) => r.title), [
    "Show Shorts",
    "settings.browsing.hideWatched.title",
    "settings.submenus.hideElements.title",
    "settings.submenus.deArrow.title",
    "settings.submenus.hoverPreviews.title",
    "settings.submenus.thumbnails.title",
    "settings.submenus.homeFeed.title",
    "settings.submenus.sidebar.title",
    "settings.reset.sectionTitle",
  ]);

  // Look & Comfort submenus
  h.api.modernUI();
  const appearanceRows = open(h, "settings.sections.appearance.title");
  assert.deepEqual(Array.from(appearanceRows, (r) => r.title), [
    "settings.submenus.themeColors.title",
    "settings.submenus.onScreenClock.title",
    "settings.submenus.idleDimming.title",
    "settings.submenus.sidePanel.title",
    "Dark-Room Mode",
    "Skip idle popups",
    "settings.reset.sectionTitle",
  ]);
});

test("SETTINGS_RESET_SECTION resets only that section to manifest defaults and refreshes in place", () => {
  const h = harness({
    settingsMode: "advanced",
    enableAdBlock: false,
    enableSponsorBlock: false,
    enableShorts: false,
  });
  h.api.modernUI();
  const adsRows = open(h, "settings.sections.ads.title");
  const resetRow = adsRows.find((r) => r.title === "settings.reset.sectionTitle");
  assert.ok(resetRow, "Reset section row exists at bottom of Ads section");
  const cmd = action(resetRow);
  assert.equal(cmd.action, "SETTINGS_RESET_SECTION");
  assert.equal(cmd.parameters.section, "ads");

  h.api.handleSettingsAction(cmd.action, cmd.parameters);
  assert.equal(h.config.enableAdBlock, SCHEMA.defaults.enableAdBlock);
  assert.equal(h.config.enableSponsorBlock, SCHEMA.defaults.enableSponsorBlock);
  assert.equal(h.config.enableShorts, false, "other sections remain untouched");
  assert.ok(h.toasts.includes("settings.reset.sectionDone"), "reset section toast shown");
  assert.equal(last(h).update, true, "section panel refreshed in place");
});

test("Reset all settings opens a 2-option confirmation submenu and SETTINGS_RESET_ALL resets all defaults back to root", () => {
  const h = harness({
    settingsMode: "advanced",
    enableAdBlock: false,
    enableShorts: false,
    preferredVideoQuality: "480p",
  });
  h.api.modernUI();
  open(h, "settings.sections.system.title");
  const confirmRows = open(h, "settings.reset.allTitle");
  assert.deepEqual(Array.from(confirmRows, (r) => r.title), [
    "settings.reset.confirmAll",
    "settings.reset.cancel",
  ]);
  assert.equal(confirmRows[1].commands[0].signalAction.signal, "POPUP_BACK", "Cancel pops the confirmation submenu");

  const confirmCmd = action(confirmRows[0]);
  assert.equal(confirmCmd.action, "SETTINGS_RESET_ALL");
  h.api.handleSettingsAction(confirmCmd.action, confirmCmd.parameters);

  assert.equal(h.config.enableAdBlock, SCHEMA.defaults.enableAdBlock);
  assert.equal(h.config.enableShorts, SCHEMA.defaults.enableShorts);
  assert.equal(h.config.preferredVideoQuality, SCHEMA.defaults.preferredVideoQuality);
  assert.ok(h.toasts.includes("settings.reset.allDone"), "reset all toast shown");
  assert.equal(last(h).id, "axo-settings", "refreshed back to root panel");
  assert.equal(last(h).update, true, "root updated in place");
});

test("checking a channel in the Subscriptions list stores it and keeps the row in place", () => {
  const h = harness({ subscriptionHiddenChannels: ["One", "Two"] });
  h.api.modernUI();
  open(h, "settings.sections.browse.title");
  open(h, "settings.submenus.hideElements.title");
  open(h, "settings.submenus.hideSubscriptions.title");
  const rows = open(h, "settings.browsing.subscriptionChannels.title");
  assert.deepEqual(Array.from(rows.slice(0, 2), (r) => [r.title, r.secondaryIcon]), [["One", "CHECK_BOX"], ["Two", "CHECK_BOX"]]);
  h.api.handleSettingsAction(action(rows[0]).action, action(rows[0]).parameters);
  assert.deepEqual(Array.from(h.config.subscriptionHiddenChannels), ["Two"]);
  assert.deepEqual(Array.from(last(h).rows.slice(0, 2), (r) => [r.title, r.secondaryIcon]), [["One", "CHECK_BOX_OUTLINE_BLANK"], ["Two", "CHECK_BOX"]]);
});

for (const settingsMode of ["advanced", "simple"]) {
  test(`hidden channels: selecting one shows it again (${settingsMode} mode)`, () => {
    const h = harness({ settingsMode, hiddenChannels: ["One", "Two"] });
    h.api.modernUI();
    if (settingsMode === "advanced") {
      open(h, "settings.sections.browse.title");
      open(h, "settings.submenus.hideElements.title");
    }
    open(h, "settings.browsing.hiddenChannels.title");
    const panelId = last(h).id;
    assert.deepEqual([...last(h).rows.map((r) => r.title)], ["One", "Two"]);

    const press = (row) => {
      const a = action(row);
      h.api.handleSettingsAction(a.action, a.parameters);
      return a.parameters.index;
    };
    assert.equal(press(last(h).rows[1]), 0, "the focus moves to the row that is left");
    assert.deepEqual([...h.config.hiddenChannels], ["One"]);
    assert.deepEqual([...last(h).rows.map((r) => r.title)], ["One"]);

    press(last(h).rows[0]);
    assert.deepEqual([...h.config.hiddenChannels], []);
    assert.equal(last(h).id, panelId);
    assert.deepEqual([...last(h).rows.map((r) => r.title)], ["settings.browsing.hiddenChannels.empty"]);
  });
}

test("Sort sidebar picks an entry and places it without leaving the screen", () => {
  const h = harness({ sidebarContentsOrder: [] });
  h.api.modernUI();
  open(h, "settings.sections.browse.title");
  open(h, "settings.submenus.sidebar.title");
  let rows = open(h, "settings.home.sidebarOrder.title");
  const id = last(h).id;
  const press = (row) => {
    h.api.handleSettingsAction(action(row).action, action(row).parameters);
    assert.equal(last(h).id, id);
    assert.equal(last(h).update, true);
    return last(h).rows;
  };
  rows = press(rows[1]);
  assert.equal(rows[1].subtitle, "settings.home.sidebarOrder.picked");
  rows = press(rows[0]);
  assert.deepEqual(h.config.sidebarContentsOrder, ["FEsubscriptions", "SEARCH"]);
  assert.equal(rows[1].subtitle, undefined);
  assert.equal(rows[2].title, "settings.home.sidebarOrder.reset");
});
