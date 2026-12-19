# Changelog

All notable changes to AxoTube are documented in this file.

Each release tag (`vX.Y.Z`) automatically pulls its matching `## vX.Y.Z` section from this file into the GitHub Release body (below `TBI_METADATA` and above GitHub's auto-generated changelog).

## v1.86.4

### Proxy Mode & YouTube Attestation Fixes
- **Preserve real browser UA by default in Proxy Mode:** Disabled synthetic `userAgentSpoofing` (Cobalt UA spoofing) when running through the local proxy so BotGuard `GenerateIT` / PoToken attestation matches the TV's actual Chromium engine and avoids the ~1-minute QR / `ATTESTATION_REQUIRED` cutoff on Samsung Tizen 5.5 and 6.5.
- **Keep Google BotGuard interpreter URLs on HTTPS:** Updated proxy HTML/JS URL rewriting to leave `google.com/js/th/*`, `google.com/js/bg/*`, and `gstatic.com` BotGuard interpreter URLs on HTTPS instead of downgrading them to `http://` (which triggered 307 redirects and failed attestation).
- **Restore `__Secure-` / `__Host-` cookie visibility in `document.cookie`:** Updated `corsShim.js` and `service/proxy/authHeaders.js` so cookies stored as `__LocalSecure-` / `__LocalHost-` over plain HTTP on the LAN proxy are unprefixed back to `__Secure-` / `__Host-` when read by page scripts (`SAPISIDHASH` / `PAPISIDHASH` and BotGuard).
- **Strip mismatched `Sec-CH-UA*` Client Hints:** Stripped `sec-ch-ua*` headers whenever the proxy overrides `User-Agent`, preventing Client Hints vs. UA engine mismatches.
- **Hardened proxy HTTP client & DNS resilience:** Added IPv4-first DNS resolution (`family: 4` fallback), explicit request timeouts on BotGuard / InnerTube upstream calls, and a `/axotube/health` DNS status indicator.
- **Regression test coverage:** Added `tests/proxy-attestation-fixes.test.cjs` covering UA spoofing gating, HTTPS BotGuard URL preservation, cookie prefix round-tripping, Client Hints stripping, and proxy timeouts.
