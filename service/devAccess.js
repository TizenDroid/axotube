"use strict";

// Developer access: runs JavaScript in the YouTube page for a paired computer and
// sends the answer back. Off by default and kept in memory only.
//
//   off     -> pending  a paired phone or computer asks (POST /api/dev-access)
//   pending -> on       the viewer accepts on the TV within a minute
//   on      -> off      after two hours, at every start of the standalone app, when the
//                       TV wakes from standby, or when turned off
//
// Only the page on the TV can turn it on. Running code always needs the pairing token,
// even from the TV itself. Two limits of this: other apps on the TV are trusted, since
// they can fake the page's Origin, and code that ran can stay active in the page (and
// turn this on again) until YouTube is closed. The code runs through the debugger when the launcher holds a
// session, and otherwise in the page, which fetches it from here.
//
// Strictly Node 4 ES5.

var crypto = require("crypto");
var auth = require("./routes/auth.js");

var PENDING_MS = 60 * 1000;
// After a question ended without a yes, so a client cannot ask over and over.
var ASK_AGAIN_MS = 30 * 1000;
var ON_MS = 2 * 60 * 60 * 1000;
var RUN_TIMEOUT_MS = 30 * 1000;
var MAX_ANSWER_CHARS = 256 * 1024;
// The page listens for this event (mods/features/webConfig.js).
var POLL_NOW = "window.dispatchEvent(new Event('axotube-poll-now'))";
var RESULT_PATH = "/api/dev-access/result";

// Not Date.now(): a TV sets its clock after boot, which would move the two hours.
function uptimeMs() {
  return process.uptime() * 1000;
}

function log(message) {
  console.log("[AxoTube:dev-access] " + message);
}

function createDevAccess(options) {
  var opts = options || {};
  var now = opts.now || uptimeMs;
  var runTimeoutMs = opts.runTimeoutMs || RUN_TIMEOUT_MS;
  var state = "off";
  var until = 0;
  var requestId = "";
  var askAgainAt = 0;
  var launcher = null;
  var run = null;
  var nextRunId = 1;

  function viaPage() {
    return !launcher || !launcher.isAttached();
  }

  function finishRun(status, body) {
    if (!run) return;
    var ended = run;
    run = null;
    clearTimeout(ended.timer);
    // Never the code or the answer: both can hold account data.
    log("run of " + ended.code.length + " characters: " + (body.ok ? "ok" : "failed") +
      " after " + Math.round(now() - ended.startedAt) + " ms");
    ended.respond(status, body);
  }

  function turnOff(why) {
    if (state === "off") return;
    log((state === "pending" ? "request ended: " : "off: ") + why);
    if (state === "pending") askAgainAt = now() + ASK_AGAIN_MS;
    state = "off";
    until = 0;
    finishRun(403, { ok: false, error: "Developer access was turned off" });
  }

  function expire() {
    if (state !== "off" && now() >= until) turnOff(state === "pending" ? "not accepted on the TV" : "time is up");
  }

  function status() {
    expire();
    var out = { state: state, remainingMs: state === "off" ? 0 : Math.ceil(until - now()) };
    if (state === "pending") out.id = requestId;
    if (state === "on") out.viaPage = viaPage();
    return out;
  }

  function request() {
    expire();
    if (state !== "off") return true;
    if (now() < askAgainAt) return false;
    state = "pending";
    // Random, not counted: a question left open over a service restart must not fit a new request.
    requestId = crypto.randomBytes(8).toString("hex");
    until = now() + PENDING_MS;
    log("requested; waiting for the TV");
    // The page asks for news every 5 to 15 seconds. With the debugger, tell it now.
    if (!viaPage()) launcher.evaluate(POLL_NOW, runTimeoutMs, function () {});
    return true;
  }

  // id is the request the viewer answered. The TV menu turns it on without one.
  function turnOn(id) {
    expire();
    if (id !== undefined && (state !== "pending" || id !== requestId)) return false;
    if (state !== "on") {
      state = "on";
      until = now() + ON_MS;
      log("on for two hours");
    }
    return true;
  }

  function finishWithAnswer(answer) {
    if (!answer.ok) return finishRun(200, { ok: false, error: String(answer.error || "error").slice(0, 4000) });
    var json = typeof answer.json === "string" ? answer.json : "null";
    if (json.length > MAX_ANSWER_CHARS) {
      return finishRun(200, { ok: false, error: "The answer is larger than 256 KB" });
    }
    var value;
    try {
      value = JSON.parse(json);
    } catch (err) {
      return finishRun(200, { ok: false, error: "The answer is not JSON" });
    }
    finishRun(200, { ok: true, type: String(answer.type || ""), value: value });
  }

  function start(code, respond) {
    expire();
    var refused = null;
    if (state !== "on") refused = [403, "Developer access is off"];
    else if (typeof code !== "string" || !code.trim()) refused = [400, "code is missing"];
    else if (run) refused = [409, "Another run is still active"];
    if (refused) {
      respond(refused[0], { ok: false, error: refused[1] });
      return null;
    }
    var id = nextRunId++;
    var started = { id: id, code: code, respond: respond, startedAt: now(), taken: false, timer: null };
    run = started;
    started.timer = setTimeout(function () {
      finishRun(504, { ok: false, error: "No answer after " + runTimeoutMs / 1000 + " seconds" });
    }, runTimeoutMs);
    // Without a debugger session the page takes the code from takeJob().
    if (viaPage()) return started;
    started.taken = true;
    launcher.evaluate(code, runTimeoutMs, function (answer) {
      if (run === started) finishWithAnswer(answer);
    });
    return started;
  }

  // Each job is handed out once, so a page reload never runs it again.
  function takeJob() {
    expire();
    if (state !== "on") return { active: false };
    if (!run || run.taken) return { active: true };
    run.taken = true;
    return { active: true, id: run.id, code: run.code };
  }

  function mount(app, getAuthToken, pairingCode) {
    function hasToken(req) {
      var expected = getAuthToken();
      return !!expected && auth.safeTokenEqual(auth.suppliedToken(req), expected);
    }

    app.get("/api/dev-access", function (req, res) {
      var answer = status();
      // For the phone page, so another computer can be paired without going to the TV.
      if (hasToken(req)) answer.pairingCode = pairingCode;
      res.json(answer);
    });

    app.post("/api/dev-access", function (req, res) {
      // Loopback alone is not enough: any website open on the TV has that.
      if (!hasToken(req) && !auth.isTvPage(req)) return res.status(401).json({ ok: false, error: "Pairing required" });
      var body = req.body || {};
      if (body.action === "request") {
        if (!request()) return res.status(429).json({ ok: false, error: "Wait 30 seconds before you ask the TV again" });
      } else if (body.action === "off") {
        turnOff("turned off by hand");
      } else if (body.action === "on") {
        if (!auth.isTvPage(req)) return res.status(403).json({ ok: false, error: "Accept it on the TV" });
        if (!turnOn(body.id)) return res.status(409).json({ ok: false, error: "The request has ended" });
      } else {
        return res.status(400).json({ ok: false, error: "Unknown action" });
      }
      res.json(status());
    });

    app.post("/api/dev-access/run", function (req, res) {
      if (!hasToken(req)) return res.status(401).json({ ok: false, error: "Pairing required" });
      var started = start(req.body && req.body.code, function (code, body) {
        res.status(code).json(body);
      });
      // The client went away: let the next run start.
      res.on("close", function () {
        if (started && run === started) finishRun(499, { ok: false, error: "The client disconnected" });
      });
    });

    app.get("/api/dev-access/job", function (req, res) {
      if (!auth.isTvPage(req)) return res.status(403).json({ ok: false, error: "TV page only" });
      res.json(takeJob());
    });

    app.post(RESULT_PATH, function (req, res) {
      if (!auth.isTvPage(req)) return res.status(403).json({ ok: false, error: "TV page only" });
      var body = req.body || {};
      if (!run || run.id !== body.id) return res.status(409).json({ ok: false, error: "This run has ended" });
      finishWithAnswer(body);
      res.json({ ok: true });
    });
  }

  return {
    status: status,
    request: request,
    turnOn: turnOn,
    turnOff: turnOff,
    start: start,
    takeJob: takeJob,
    mount: mount,
    setLauncher: function (value) { launcher = value; }
  };
}

module.exports = {
  createDevAccess: createDevAccess,
  // An answer is larger than the 64 KB other requests may have.
  isResultRequest: function (req) { return req.path === RESULT_PATH && auth.isTvPage(req); },
  // The launcher (port 8081) and the control server (port 8090) share this one.
  shared: createDevAccess()
};
