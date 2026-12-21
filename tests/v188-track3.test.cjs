"use strict";

var test = require("node:test");
var assert = require("node:assert/strict");
var fs = require("node:fs");
var os = require("node:os");
var path = require("node:path");
var childProcess = require("node:child_process");

var ROOT = path.resolve(__dirname, "..");
var tlsGuard = require("../service/proxy/tlsGuard.js");
var dnsCache = require("../service/proxy/dnsCache.js");
var adStrip = require("../service/proxy/adStrip.js");
var umpProtection = require("../service/proxy/umpProtection.js");
var diagnostics = require("../service/diagnostics.js");
var auditWgt = require("../scripts/audit-wgt.cjs");

test("tlsGuard: clock skew, cert persistence, Y2038 clamp, positive serial", function () {
  assert.equal(tlsGuard.MIN_VALID_EPOCH, Date.UTC(2024, 0, 1));
  assert.equal(tlsGuard.MAX_VALID_EPOCH, Date.UTC(2037, 11, 31));

  assert.equal(tlsGuard.isClockSkewed(0), true);
  assert.equal(tlsGuard.isClockSkewed(Date.UTC(1970, 0, 1)), true);
  assert.equal(tlsGuard.isClockSkewed(Date.UTC(2023, 11, 31, 23, 59, 59)), true);
  assert.equal(tlsGuard.isClockSkewed(Date.UTC(2024, 0, 1)), false);
  assert.equal(tlsGuard.isClockSkewed(Date.UTC(2026, 6, 1)), false);

  assert.equal(tlsGuard.shouldPersistCert(Date.UTC(1970, 0, 2)), false);
  assert.equal(tlsGuard.shouldPersistCert(Date.UTC(2025, 0, 1)), true);

  assert.equal(tlsGuard.clampCertNotAfter(Date.UTC(2045, 0, 1)), tlsGuard.MAX_VALID_EPOCH);
  assert.equal(tlsGuard.clampCertNotAfter(Date.UTC(2030, 5, 1)), Date.UTC(2030, 5, 1));

  var highBit = new Buffer([0xff, 0x12, 0x34]);
  assert.equal(tlsGuard.positiveSerialHex(highBit), "7f1234");
  assert.equal(tlsGuard.positiveSerialHex(new Buffer([0x00, 0x00])), "0001");
  var randHex = tlsGuard.positiveSerialHex(16);
  assert.equal(randHex.length, 32);
  assert.equal((parseInt(randHex.slice(0, 2), 16) & 0x80), 0);
});

test("tlsGuard: acceptUpstreamTls only accepts clock errors on skewed clock with matching identity", function () {
  var cert = {
    subject: { CN: "www.youtube.com" },
    subjectaltname: "DNS:www.youtube.com, DNS:*.youtube.com"
  };
  var skewedNow = Date.UTC(1970, 0, 1);
  var validNow = Date.UTC(2026, 0, 1);

  assert.equal(
    tlsGuard.acceptUpstreamTls({ code: "CERT_NOT_YET_VALID" }, "www.youtube.com", cert, skewedNow),
    true
  );
  assert.equal(
    tlsGuard.acceptUpstreamTls({ code: "CERT_HAS_EXPIRED" }, "m.youtube.com", cert, skewedNow),
    true
  );
  // Wrong hostname must be rejected
  assert.equal(
    tlsGuard.acceptUpstreamTls({ code: "CERT_NOT_YET_VALID" }, "evil.example.com", cert, skewedNow),
    false
  );
  // Other TLS error codes must be rejected even under skewed clock
  assert.equal(
    tlsGuard.acceptUpstreamTls({ code: "DEPTH_ZERO_SELF_SIGNED_CERT" }, "www.youtube.com", cert, skewedNow),
    false
  );
  // Non-skewed clock must reject
  assert.equal(
    tlsGuard.acceptUpstreamTls({ code: "CERT_HAS_EXPIRED" }, "www.youtube.com", cert, validNow),
    false
  );
});

test("dnsCache: caches results, enforces TTL, falls back to resolve4, evicts oldest", async function () {
  assert.equal(dnsCache.TIMEOUT_MS, 2500);
  assert.equal(dnsCache.TTL_MS, 60000);
  assert.equal(dnsCache.MAX_ENTRIES, 256);

  var now = 1000;
  var lookupCalls = 0;
  var resolve4Calls = 0;
  var lookup = dnsCache.createBoundedLookup({
    isolated: true,
    ttlMs: 1000,
    maxEntries: 2,
    timeoutMs: 40,
    now: function () { return now; },
    lookup: function (host, _opts, cb) {
      lookupCalls += 1;
      if (host === "slow.example") {
        setTimeout(function () { cb(null, "1.1.1.1", 4); }, 120);
        return;
      }
      if (host === "fail.example") {
        cb(new Error("lookup failed"));
        return;
      }
      cb(null, "93.184.216.34", 4);
    },
    resolve4: function (host, cb) {
      resolve4Calls += 1;
      if (host === "slow.example") return cb(null, ["8.8.8.8"]);
      if (host === "fail.example") return cb(null, ["8.8.4.4"]);
      cb(new Error("no fallback"));
    }
  });

  function callLookup(host) {
    return new Promise(function (resolve, reject) {
      lookup(host, { family: 4 }, function (err, addr, family) {
        if (err) reject(err);
        else resolve({ addr: addr, family: family });
      });
    });
  }

  var r1 = await callLookup("a.example");
  assert.deepEqual(r1, { addr: "93.184.216.34", family: 4 });
  assert.equal(lookupCalls, 1);

  var r2 = await callLookup("a.example");
  assert.deepEqual(r2, { addr: "93.184.216.34", family: 4 });
  assert.equal(lookupCalls, 1, "cache hit should skip lookup");

  // Expire TTL
  now += 1500;
  await callLookup("a.example");
  assert.equal(lookupCalls, 2);

  // Timeout fallback to resolve4
  var rSlow = await callLookup("slow.example");
  assert.equal(rSlow.addr, "8.8.8.8");
  assert.equal(resolve4Calls, 1);

  // Error fallback to resolve4 (evicts a.example since maxEntries=2)
  var rFail = await callLookup("fail.example");
  assert.equal(rFail.addr, "8.8.4.4");
  assert.equal(lookup.stats().entries, 2);
  assert.equal(lookup.stats().evictions >= 1, true);

  // Default cache helpers work
  dnsCache.clearDnsCache();
  assert.equal(dnsCache.getDnsCacheStats().entries, 0);
});

test("adStrip: strips InnerTube ad keys, preserves XSSI prefix, skips heavy subtrees and oversized payloads", function () {
  assert.equal(adStrip.MAX_BYTES, 4 * 1024 * 1024);
  assert.equal(adStrip.shouldStripPath("/youtubei/v1/player?key=abc"), true);
  assert.equal(adStrip.shouldStripPath("/youtubei/v1/next"), true);
  assert.equal(adStrip.shouldStripPath("/youtubei/v1/browse"), true);
  assert.equal(adStrip.shouldStripPath("/youtubei/v1/search"), true);
  assert.equal(adStrip.shouldStripPath("/youtubei/v1/reel/reel_watch_sequence"), true);
  assert.equal(adStrip.shouldStripPath("/youtubei/v1/get_watch"), true);
  assert.equal(adStrip.shouldStripPath("/api/timedtext"), false);

  var payload = {
    adPlacements: [{ fake: 1 }],
    adSlots: [{ fake: 2 }],
    playerAds: [{ fake: 3 }],
    adBreakHeartbeatParams: "hb",
    adBreakParams: "bp",
    enforcementMessageViewModel: { msg: "no" },
    contents: [
      { adSlotRenderer: { id: "ad1" } },
      { promotedSparklesWebRenderer: { id: "ad2" } },
      { displayAdRenderer: { id: "ad3" } },
      { inFeedAdLayoutRenderer: { id: "ad4" } },
      { promotedVideoRenderer: { id: "ad5" } },
      { videoRenderer: { videoId: "keepme" } }
    ],
    streamingData: {
      adSlots: ["should-be-skipped-inside-streamingData"]
    },
    thumbnails: {
      promotedVideoRenderer: { keep: true }
    }
  };

  var raw = ")]}'\n" + JSON.stringify(payload);
  var res = adStrip.stripInnertubeAds(raw, "/youtubei/v1/player");
  assert.equal(res.skipped, false);
  assert.equal(res.strippedCount, 11);
  assert.equal(res.text.startsWith(")]}'\n"), true);

  var parsed = JSON.parse(res.text.slice(5));
  assert.equal(parsed.adPlacements, undefined);
  assert.equal(parsed.adSlots, undefined);
  assert.equal(parsed.playerAds, undefined);
  assert.equal(parsed.adBreakHeartbeatParams, undefined);
  assert.equal(parsed.adBreakParams, undefined);
  assert.equal(parsed.enforcementMessageViewModel, undefined);
  assert.equal(parsed.contents.length, 1);
  assert.equal(parsed.contents[0].videoRenderer.videoId, "keepme");
  // Heavy subtrees untouched
  assert.deepEqual(parsed.streamingData.adSlots, ["should-be-skipped-inside-streamingData"]);
  assert.deepEqual(parsed.thumbnails.promotedVideoRenderer, { keep: true });

  // Non-matching path skipped
  var skippedPath = adStrip.stripInnertubeAds(raw, "/other/path");
  assert.equal(skippedPath.skipped, true);
  assert.equal(skippedPath.strippedCount, 0);

  // Oversized payload skipped (> 4 MiB)
  var huge = JSON.stringify({ pad: "x".repeat(adStrip.MAX_BYTES + 16) });
  var skippedBig = adStrip.stripInnertubeAds(huge, "/youtubei/v1/browse");
  assert.equal(skippedBig.skipped, true);
  assert.equal(skippedBig.strippedCount, 0);
});

test("umpProtection: parses STREAM_PROTECTION_STATUS (part 58) from UMP chunks", function () {
  // Part type 58 (0x3a), size 2 (0x02), field 1 varint (0x08), value 1/2/3
  assert.deepEqual(umpProtection.parseUmpProtectionStatus(new Buffer([58, 2, 0x08, 1])), {
    statusCode: 1,
    statusLabel: "ok"
  });
  assert.deepEqual(umpProtection.parseUmpProtectionStatus(new Buffer([58, 2, 0x08, 2])), {
    statusCode: 2,
    statusLabel: "pending"
  });
  assert.deepEqual(umpProtection.parseUmpProtectionStatus(new Buffer([58, 2, 0x08, 3])), {
    statusCode: 3,
    statusLabel: "required"
  });

  // Preceded by another UMP part (type 20, size 3)
  var withPrefix = new Buffer([20, 3, 0xaa, 0xbb, 0xcc, 58, 2, 0x08, 3]);
  assert.deepEqual(umpProtection.parseUmpProtectionStatus(withPrefix), {
    statusCode: 3,
    statusLabel: "required"
  });

  // Invalid / unknown / empty inputs return null
  assert.equal(umpProtection.parseUmpProtectionStatus(null), null);
  assert.equal(umpProtection.parseUmpProtectionStatus(new Buffer(0)), null);
  assert.equal(umpProtection.parseUmpProtectionStatus(new Buffer([58, 2, 0x08, 9])), null);
  assert.equal(umpProtection.parseUmpProtectionStatus(new Buffer([20, 2, 0x01, 0x02])), null);
});

test("diagnostics: records and exposes umpProtection status", function () {
  diagnostics.recordUmpProtectionStatus({ statusCode: 3, statusLabel: "required" });
  var snap = diagnostics.summary();
  assert.equal(snap.umpProtection.statusCode, 3);
  assert.equal(snap.umpProtection.statusLabel, "required");
  assert.equal(typeof snap.umpProtection.recordedAt, "number");
  var txt = diagnostics.exportText("192.168.1.5");
  assert.equal(txt.indexOf("umpProtection: required (code=3)") !== -1, true);
});

test("standalone/config.xml: does not contain use.game.mode or double-hyphen in comments", function () {
  var xml = fs.readFileSync(path.join(ROOT, "standalone", "config.xml"), "utf8");
  assert.equal(xml.indexOf("use.game.mode"), -1);
  assert.deepEqual(auditWgt.checkXmlCommentsForDoubleHyphen(xml), []);
});

test("audit-wgt.cjs: passes on standalone/ and fails on invalid fixtures", function () {
  var okRes = auditWgt.auditTarget(path.join(ROOT, "standalone"));
  assert.equal(okRes.ok, true, "Expected standalone/ to pass audit: " + okRes.errors.join("; "));

  var tmp = fs.mkdtempSync(path.join(os.tmpdir(), "axotube-audit-"));
  try {
    fs.writeFileSync(
      path.join(tmp, "config.xml"),
      '<?xml version="1.0"?><widget version="0.0.1"><!-- bad -- comment --><tizen:metadata key="http://samsung.com/tv/metadata/use.game.mode" value="true" /></widget>'
    );
    fs.writeFileSync(
      path.join(tmp, "app.js"),
      'var url = "http://localhost:3000/api";'
    );
    var badRes = auditWgt.auditTarget(tmp);
    assert.equal(badRes.ok, false);
    assert.equal(badRes.errors.some(function (e) { return e.indexOf("index.html") !== -1; }), true);
    assert.equal(badRes.errors.some(function (e) { return e.indexOf("--") !== -1; }), true);
    assert.equal(badRes.errors.some(function (e) { return e.indexOf("use.game.mode") !== -1; }), true);
    assert.equal(badRes.errors.some(function (e) { return e.indexOf("localhost:3000") !== -1; }), true);
    assert.equal(badRes.errors.some(function (e) { return e.indexOf("Version mismatch") !== -1; }), true);

    // CLI exits non-zero on invalid dir
    assert.throws(function () {
      childProcess.execFileSync(process.execPath, [path.join(ROOT, "scripts", "audit-wgt.cjs"), "--dir", tmp], {
        stdio: "pipe"
      });
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
