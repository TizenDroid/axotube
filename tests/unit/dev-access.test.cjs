// Developer access: service/devAccess.js over real HTTP with a fake clock, and the TV
// side (mods/features/devAccess.js) against that same server.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..", "..");
const httpRouter = require("../../service/httpRouter.js");
const auth = require("../../service/routes/auth.js");
const { createDevAccess } = require("../../service/devAccess.js");
const { isTvPage } = auth;

const TOKEN = "a".repeat(64);
const PROXY_PAGE = "http://127.0.0.1:8081";
const HOURS_2 = 2 * 60 * 60 * 1000;

async function server(t, options) {
  const clock = { t: 0 };
  const access = createDevAccess({ now: () => clock.t, ...options });
  const app = httpRouter();
  app.use(httpRouter.json({ limit: "1mb" }));
  access.mount(app, () => TOKEN, "123456");
  const listener = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => {
    access.turnOff("test ended");
    listener.close();
    listener.closeAllConnections();
  });
  const base = `http://127.0.0.1:${listener.address().port}`;
  async function call(method, url, body, headers) {
    const res = await fetch(base + url, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  }
  return {
    access,
    clock,
    base,
    set: (body, origin) => call("POST", "/api/dev-access", body, origin ? { Origin: origin } : { "x-axotube-token": TOKEN }),
    status: async () => (await call("GET", "/api/dev-access")).json,
    run: (code, token = TOKEN) => call("POST", "/api/dev-access/run", { code }, token ? { "x-axotube-token": token } : {}),
    call,
  };
}

test("only the YouTube page on this TV counts as the TV page", () => {
  const from = (remoteAddress, origin) => isTvPage({ socket: { remoteAddress }, headers: origin ? { origin } : {}, get(name) { return this.headers[name]; } });
  assert.equal(from("127.0.0.1", "https://www.youtube.com"), true);
  assert.equal(from("::ffff:127.0.0.1", "http://localhost:8081"), true);
  assert.equal(from("127.0.0.1", PROXY_PAGE), true);
  assert.equal(from("192.168.1.9", "https://www.youtube.com"), false, "another device can fake an Origin");
  assert.equal(from("127.0.0.1", undefined), false);
  assert.equal(from("127.0.0.1", "null"), false);
  assert.equal(from("127.0.0.1", "https://evil.example"), false, "another site in the TV's browser");
  assert.equal(from("127.0.0.1", "http://evil.example:8081"), false);
  assert.equal(from("127.0.0.1", "http://127.0.0.1:9000"), false);
  assert.equal(from("127.0.0.1", "https://www.youtube.com.evil.example"), false);
});

test("off by default; a request alone never turns it on", async (t) => {
  const s = await server(t);
  assert.deepEqual(await s.status(), { state: "off", remainingMs: 0 });
  assert.equal((await s.run("1")).status, 403);
  assert.equal((await s.set({ action: "request" })).json.state, "pending");
  assert.equal((await s.run("1")).status, 403);
  assert.equal((await s.set({ action: "on" })).status, 403, "a phone cannot accept for the TV");
  assert.equal((await s.set({ action: "on" }, "https://evil.example")).status, 401);
  assert.equal((await s.status()).state, "pending");
});

test("without an answer the request ends after a minute, and a late yes is refused", async (t) => {
  const s = await server(t);
  const { id } = (await s.set({ action: "request" })).json;
  s.clock.t = 60 * 1000;
  assert.equal((await s.status()).state, "off");
  assert.equal((await s.set({ action: "on", id }, PROXY_PAGE)).status, 409);
  assert.equal((await s.set({ action: "request" })).status, 429, "asking again at once");
  s.clock.t += 30 * 1000;
  assert.equal((await s.set({ action: "request" })).status, 200);
  assert.equal((await s.set({ action: "on", id }, PROXY_PAGE)).status, 409, "the answer to an older question");
  assert.equal((await s.status()).state, "pending");
});

test("accepted on the TV it runs for two hours, then turns off", async (t) => {
  const s = await server(t);
  const { id } = (await s.set({ action: "request" })).json;
  assert.equal((await s.set({ action: "on", id }, PROXY_PAGE)).json.state, "on");
  s.clock.t = HOURS_2 - 1;
  assert.equal((await s.status()).state, "on");
  s.clock.t = HOURS_2;
  assert.equal((await s.status()).state, "off");
  assert.equal((await s.run("1")).status, 403);
});

test("running code needs the token, also over loopback", async (t) => {
  const s = await server(t);
  await s.set({ action: "on" }, PROXY_PAGE);
  assert.equal((await s.run("1", null)).status, 401);
  assert.equal((await s.run("1", "b".repeat(64))).status, 401);
  assert.equal((await s.run("  ")).status, 400);
});

test("the debugger path: answers, errors, one run at a time, size and time limits", async (t) => {
  const s = await server(t, { runTimeoutMs: 150 });
  let reply = null;
  const seen = [];
  s.access.setLauncher({
    isAttached: () => true,
    evaluate(code, timeoutMs, cb) {
      seen.push(code);
      if (reply) cb(reply);
    },
  });
  await s.set({ action: "on" }, PROXY_PAGE);
  assert.equal((await s.status()).viaPage, false);

  reply = { ok: true, type: "object", json: '{"a":1}' };
  assert.deepEqual((await s.run("x")).json, { ok: true, type: "object", value: { a: 1 } });
  reply = { ok: false, error: "ReferenceError: x" };
  assert.deepEqual((await s.run("x")).json, { ok: false, error: "ReferenceError: x" });
  reply = { ok: true, type: "string", json: JSON.stringify("y".repeat(256 * 1024)) };
  assert.match((await s.run("x")).json.error, /larger than 256 KB/);

  reply = null;
  const slow = s.run("slow");
  while (!seen.includes("slow")) await new Promise((r) => setTimeout(r, 5));
  assert.equal((await s.run("second")).status, 409);
  assert.equal((await slow).status, 504);
  assert.equal(seen.includes("second"), false);
  const job = await s.call("GET", "/api/dev-access/job", undefined, { Origin: PROXY_PAGE });
  assert.deepEqual(job.json, { active: true }, "the page never gets a debugger run");
});

test("turning it off ends a waiting run", async (t) => {
  const s = await server(t);
  await s.set({ action: "on" }, PROXY_PAGE);
  const waiting = s.run("1");
  await new Promise((r) => setTimeout(r, 50));
  await s.set({ action: "off" });
  assert.equal((await waiting).status, 403);
});

test("the log names neither the code nor the answer", async (t) => {
  const s = await server(t);
  s.access.setLauncher({ isAttached: () => true, evaluate: (c, ms, cb) => cb({ ok: true, type: "string", json: '"secret-answer"' }) });
  await s.set({ action: "on" }, PROXY_PAGE);
  const lines = [];
  t.mock.method(console, "log", (...args) => lines.push(args.join(" ")));
  await s.run("secretCode()");
  assert.equal(lines.length, 1);
  assert.match(lines[0], /run of 12 characters: ok/);
  assert.doesNotMatch(lines[0], /secret/);
});

test("a question left open over a service restart does not fit a new request", async (t) => {
  const before = await server(t);
  const after = await server(t);
  const { id } = (await before.set({ action: "request" })).json;
  await after.set({ action: "request" });
  assert.equal((await after.set({ action: "on", id }, PROXY_PAGE)).status, 409);
  assert.equal((await after.status()).state, "pending");
});

test("another website on the TV can neither ask nor read the pairing code", async (t) => {
  const s = await server(t);
  assert.equal((await s.set({ action: "request" }, "https://evil.example")).status, 401);
  assert.equal((await s.call("POST", "/api/dev-access", { action: "request" })).status, 401);
  const app = httpRouter();
  auth.mountAuthRoutes(app, { getAuthToken: () => TOKEN });
  const listener = await new Promise((resolve) => {
    const l = app.listen(0, "127.0.0.1", () => resolve(l));
  });
  t.after(() => {
    listener.close();
    listener.closeAllConnections();
  });
  const code = async (headers) => (await fetch(`http://127.0.0.1:${listener.address().port}/api/pairing-code`, { headers })).status;
  assert.equal(await code({ Origin: "https://evil.example" }), 403);
  assert.equal(await code({ Origin: PROXY_PAGE }), 200);
  assert.equal(await code({ Origin: "https://www.youtube.com" }), 200);
  assert.equal(await code({}), 200, "local tools");
});

test("a client that disconnects frees the slot", async (t) => {
  const s = await server(t);
  await s.set({ action: "on" }, PROXY_PAGE);
  const gone = new AbortController();
  const first = fetch(`${s.base}/api/dev-access/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-axotube-token": TOKEN },
    body: '{"code":"1"}',
    signal: gone.signal,
  }).catch(() => {});
  await new Promise((r) => setTimeout(r, 50));
  gone.abort();
  await first;
  await new Promise((r) => setTimeout(r, 50));
  const second = s.run("2");
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await s.call("GET", "/api/dev-access/job", undefined, { Origin: PROXY_PAGE })).json.code, "2");
  await s.set({ action: "off" });
  await second;
});

// The page module in a sandbox; its fetch carries the Origin a browser would send.
function page(base) {
  const src = fs
    .readFileSync(path.join(ROOT, "mods", "features", "devAccess.js"), "utf8")
    .replace(/^import .*$/gm, "")
    .replace(/^export function /gm, "function ");
  const modals = [];
  const toasts = [];
  const sandbox = vm.createContext({
    getServiceUrl: () => base,
    nativeJSONStringify: JSON.stringify,
    fetchWithTimeout: (url, opts) => fetch(url, { ...opts, headers: { ...(opts && opts.headers), Origin: PROXY_PAGE } }),
    hasNativeResolver: () => true,
    scheduleTimeout: (fn, ms) => {
      const timer = setTimeout(fn, Math.min(ms, 10));
      return () => clearTimeout(timer);
    },
    t: (key) => key,
    buttonItem: (title, icon, commands) => ({ title: title.title, commands }),
    overlayPanelItemListRenderer: (items, selected) => ({ items, selected }),
    showModal: (header, content, id) => modals.push({ header, id, ...content }),
    showToast: (title, text) => toasts.push(text),
  });
  vm.runInContext(src + "\nthis.api = { handleDevAccessStatus, setDevAccess, showDevAccess };", sandbox);
  return { api: sandbox.api, modals, toasts };
}

test("the TV asks once per request, with the safe answer selected, and accepting turns it on", async (t) => {
  const s = await server(t);
  const p = page(s.base);
  t.after(() => p.api.handleDevAccessStatus(null, null));
  const pending = (await s.set({ action: "request" })).json;
  p.api.handleDevAccessStatus(s.base, pending);
  p.api.handleDevAccessStatus(s.base, pending);
  assert.equal(p.modals.length, 1);
  assert.equal(p.modals[0].items[p.modals[0].selected].title, "devAccess.deny");
  const allow = p.modals[0].items.find((item) => item.title === "devAccess.allow");
  await p.api.setDevAccess(allow.commands[0].customAction.parameters);
  assert.equal((await s.status()).state, "on");
  assert.deepEqual(p.toasts, ["devAccess.on"]);
});

test("a second question gets its own window, not the id of one left open", async (t) => {
  const s = await server(t);
  const p = page(s.base);
  p.api.handleDevAccessStatus(s.base, (await s.set({ action: "request" })).json);
  s.clock.t = 2 * 60 * 1000;
  await s.status();
  s.clock.t += 30 * 1000;
  p.api.handleDevAccessStatus(s.base, (await s.set({ action: "request" })).json);
  assert.equal(p.modals.length, 2);
  assert.notEqual(p.modals[0].id, p.modals[1].id);
});

test("with the debugger the page is told about a request at once", async (t) => {
  const s = await server(t);
  const seen = [];
  s.access.setLauncher({ isAttached: () => true, evaluate: (code) => seen.push(code) });
  await s.set({ action: "request" });
  await s.set({ action: "request" });
  assert.equal(seen.length, 1);
  const name = /new Event\('([^']+)'\)/.exec(seen[0])[1];
  const webConfig = fs.readFileSync(path.join(ROOT, "mods", "features", "webConfig.js"), "utf8");
  assert.ok(webConfig.includes(`window.addEventListener("${name}"`), "the page listens for the same event");
});

test("the pairing code is only in the answer for a paired client", async (t) => {
  const s = await server(t);
  assert.equal((await s.status()).pairingCode, undefined);
  assert.equal((await s.call("GET", "/api/dev-access", undefined, { "x-axotube-token": TOKEN })).json.pairingCode, "123456");
});

test("declining keeps it off, and an expired question says so", async (t) => {
  const s = await server(t);
  const p = page(s.base);
  p.api.handleDevAccessStatus(s.base, (await s.set({ action: "request" })).json);
  const [deny, allow] = p.modals[0].items.map((item) => item.commands[0].customAction.parameters);
  await p.api.setDevAccess(deny);
  assert.equal((await s.status()).state, "off");
  await p.api.setDevAccess(allow);
  assert.equal((await s.status()).state, "off");
  assert.deepEqual(p.toasts, ["devAccess.off", "devAccess.ended"]);
});

test("the proxy path: the page runs the code and posts values, promises and errors back", async (t) => {
  const s = await server(t);
  const p = page(s.base);
  t.after(() => p.api.handleDevAccessStatus(null, null));
  await p.api.setDevAccess({ action: "on" });
  assert.deepEqual((await s.run("var a = 20; a + 1")).json, { ok: true, type: "number", value: 21 });
  assert.deepEqual((await s.run("Promise.resolve({ b: [1] })")).json, { ok: true, type: "object", value: { b: [1] } });
  assert.deepEqual((await s.run("undefined")).json, { ok: true, type: "undefined", value: null });
  assert.match((await s.run("missing.value")).json.error, /ReferenceError/);
  assert.match((await s.run("'z'.repeat(300000)")).json.error, /larger than 256 KB/);
  assert.match((await s.run("var c = {}; c.c = c; c")).json.error, /circular/i);
});
