# Samsung Tizen SDB + CDP Direct `userScript.js` Injection

This document records the root causes behind intermittent direct `userScript.js` injection on Samsung Tizen TVs (Tizen 3–9) observed upstream (TizenBrew, TizenTube, Apps2Samsung) and the hardened Node 4 ES5 pipeline implemented in `service/cdp/`.

---

## 1. Root Causes of Intermittent Upstream Injection

1. **SDB Wire Protocol Mismatch (Binary `sdbd` vs. ASCII Host-Server)**
   - Retail Samsung TVs run `sdbd` on port `26101`, which speaks the **24-byte little-endian binary ADB-derived protocol** (`A_CNXN`, `A_AUTH`, `A_OPEN`, `A_OKAY`, `A_WRTE`, `A_CLSE`), not the PC-side SDB host-server ASCII `hex4` protocol ([Apps2Samsung#844](https://github.com/Apps2Samsung/Apps2Samsung/issues/844), [cleanyourtv#441](https://github.com/Gathin23/cleanyourtv/issues/441), [samsung-tv-tizen-root](https://github.com/DemonKingSwarn/samsung-tv-tizen-root/blob/main/ROOTING-RESEARCH.md)).
   - Sending ASCII `hex4 + "shell:0 debug ..."` directly to `sdbd` causes `sdbd` to interpret the ASCII bytes as an invalid binary header and drop the socket immediately.
2. **Unnegotiated `maxdata` & Missing `A_OKAY` Flow-Control Pacing**
   - Older Tizen 3/4/5 TVs negotiate `maxdata = 4096` bytes in `A_CNXN`. Blasting larger `A_WRTE` frames or sending consecutive `A_WRTE` frames without waiting for `A_OKAY` stalls or resets `sdbd`.
   - Likewise, failing to reply with `A_OKAY` for every incoming `A_WRTE` causes `sdbd` to stop streaming stdout before the debug port line arrives.
3. **Tizen 7+ RSA `A_AUTH` Challenge Hanging**
   - Newer Samsung TVs with `secure_protocol:enabled` can reply to `A_CNXN` with an `A_AUTH` RSA challenge token. Clients that only wait for `A_CNXN` hang until the 20 s timeout instead of failing fast with an actionable diagnostic.
4. **Fragile `0 debug` Port Parsing & Already-Running Apps**
   - `sdbd` emits multiple formats across Tizen 3–9, including `successfully launched pid = 15900 with debug 1 port: 37846` ([StackOverflow#45275774](https://stackoverflow.com/questions/45275774/open-tizen-remote-web-inspector-from-command-line)), ANSI escape sequences (`\x1b[38;5;48m`), CRLF line endings, and multiline PID + port output. Naive regexes after `"debug"` can mistakenly capture the PID instead of the port.
   - If the app is still running, `0 debug <appId>` may fail until `0 was_kill <appId>` is issued.
5. **Node 4.4 Buffer Incompatibilities & Large (>64 KB) WebSocket Payloads**
   - Tizen 3/4/5 ship Node 4.4.x where `Buffer.alloc` does not exist and `Buffer.from(string)` throws (`Uint8Array.from` inheritance).
   - AxoTube's `userScript.legacy.js` is ~520 KB, exceeding the 16-bit WebSocket payload length threshold (`65535`). Minimal WebSocket clients often double/triple-allocate large masked frames, omit handshake timeouts, or lack safe write error handling and keep-alive pings.
6. **CDP Discovery & Injection Race Conditions**
   - Older Tizen Chromium builds (Chromium 47–56) expose `/json` instead of `/json/list` and do **not** implement `Page.addScriptToEvaluateOnNewDocument` (returning `-32601`; they require deprecated `Page.addScriptToEvaluateOnLoad` with `{ scriptSource }` — [CDP Page docs](https://vanilla.aslushnikov.com/?Page.addScriptToEvaluateOnNewDocument)).
   - Picking the first target blindly can attach to `background_page`, `worker`, `service_worker`, or an `about:blank` splash page instead of `youtube.com/tv`.
   - **Late-attach race**: If YouTube TV finishes loading before CDP attaches, registering `addScriptToEvaluateOnNewDocument` alone never executes the userscript on the active document.
   - **SPA reload / context swap**: When YouTube TV reloads or swaps execution contexts, missing event watchers leave the page unpatched unless guarded re-injection runs.

---

## 2. Hardened Architecture (`service/cdp/`)

All four modules remain strictly **Node 4 ES5** (verified by `acorn` `ecmaVersion: 5`) and preserve all exported signatures used by `service/proxy.js` and existing tests.

### `service/cdp/sdb.js`
- **Dual-protocol support (`protocol: "auto" | "binary" | "ascii"`)**:
  - Real TVs on port `26101` default to the binary `sdbd` wire protocol (`A_CNXN` → `A_OPEN` → `A_WRTE`/`A_OKAY` → `A_CLSE`) with automatic fallback if a host relay speaks ASCII.
  - Ephemeral non-26101 test mocks remain 100% compatible.
- **Strict `maxdata` & `A_OKAY` pacing**: Honors remote `A_CNXN` `arg1` `maxdata` (clamped `>= 256`, default `4096`), chunks outgoing `A_WRTE` frames, waits for `A_OKAY` before sending the next chunk, and ACKs every incoming `A_WRTE` with `A_OKAY`.
- **Fast `A_AUTH` detection**: Fails immediately with `err.code = "SDB_AUTH_REQUIRED"` and `err.stage = "auth"` instead of timing out.
- **Tizen 3–9 `parseDebugPort`**: Strips ANSI escapes, normalizes CRLF, prefers explicit `port[:=]\s*(\d{4,5})`, and strips `pid = <n>` before matching fallback `debug` ports.
- **Resilience**: Clean socket `destroy()` teardown on timeout/error, transient retry support (`retries`), optional `0 was_kill <appId>` + relaunch (`killIfRunning`), and TV LAN IP support in `checkDeveloperMode` for Tizen 9/10 loopback restrictions.

### `service/cdp/websocket.js`
- **Node 4.4-safe Buffer helpers**: Feature-tested `zeroBuffer`, `allocUnsafe`, and `utf8` helpers.
- **Single-allocation >64 KB masked framing**: Encodes 64-bit extended payload lengths (`len >= 65536`, tested at 600 KB) and XOR-masks in a single allocation with 4-byte unrolled loop to minimize TV RAM spikes.
- **Full RFC 6455 stream handling**: Reassembles fragmented continuation frames (`opcode === 0`), handles interleaved `PING`→`PONG` / `PONG` / `CLOSE` control frames, buffers arbitrary TCP packet splits across headers/mask keys, enforces a handshake timeout, wraps socket writes in `try/catch`, and exposes `ping(payload)` for keep-alive.

### `service/cdp/cdp.js`
- **Dual-endpoint target discovery**: `discoverTargets` queries `/json/list` and automatically falls back to `/json` on 404/non-array responses.
- **Smart target selection**: `pickPage` filters out `background_page`, `worker`, `service_worker`, and `iframe`, preferring `youtube.com/tv` over non-blank pages over `about:blank`.
- **Chromium version detection**: `getVersion` probes `/json/version` (best-effort) and parses `chromiumMajor` via `parseChromiumMajor`.
- **Dual-stage zero-race injection (`injectIntoSession` + `registerPersistentScript`)**:
  1. Enables `Page`, `Runtime`, `Network`, and `Page.setBypassCSP`.
  2. Registers `Page.addScriptToEvaluateOnNewDocument` (`{ source }`), falling back to `Page.addScriptToEvaluateOnLoad` (`{ scriptSource }`) on `-32601` / method-not-found.
  3. Probes `document.readyState` and `window.__AXOTUBE_INJECTED__` via `Runtime.evaluate`; if already loaded and not yet injected, immediately evaluates the bundle and verifies `window.__AXOTUBE_INJECTED__` and `window.__AXOTUBE_BOOT_METRICS__`.
  4. Listens for `Page.frameNavigated` (main frame), `Runtime.executionContextCreated` (default world), and `Target.attachedToTarget` to re-inject automatically on reloads while honoring the idempotency guard.
- **Leak-free keep-alive**: Unref'd periodic `Runtime.evaluate` call, cleared on close/error. Never a WebSocket ping: old Chromium DevTools servers close the connection on one, and a page reload then loads YouTube without AxoTube.

### `service/cdp/launcher.js`
- **UA-appropriate bundle selection**: `readUserScriptBundle` selects `userScript.modern.js` for Chromium `>= 88`, `userScript.legacy.js` for Chromium `< 88`, and falls back to `userScript.js`.
- **Dual idempotency guard**: `buildInjectedSource` checks and sets both `window.__axotubeCdp` and `window.__AXOTUBE_INJECTED__`.
- **Structured diagnostics telemetry**: Tracks `sdbLatencyMs`, `sdbProtocol`, `debugPort`, `chromiumVersion`, `chromiumMajor`, `bundle`, `method`, `immediateInjected`, `verified`, `reinjectionCount`, `retries`, `failureClass`, and `failureReason` via `status().telemetry` / `getTelemetry()` and `diagnostics.record()`.
