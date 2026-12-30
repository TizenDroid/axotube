# `service/` — TV Background Service Guide

Code in `service/` powers the local HTTP/WebSocket proxy, phone web-config server, DIAL cast receiver, and OTA bundle updater. On Samsung Tizen TVs it executes on **Node 4.4.4**.

## Runtime Rules

- **Strict Node 4.4.4 / ES5 compatibility**: Write plain ES5 (`var`, `function`, no arrow functions, no `const`/`let`, no template literals, no `async`/`await`, no `Object.entries`/`Object.values`). `npm run test:lint` verifies every file in `service/` parses as ES5 (`acorn` `ecmaVersion: 5`).
- **Fixed local ports**: Port `8081` (proxy/bundles) and port `8090` (web config & API).
- **Pinned major versions**: Keep `express` (<5), `ws` (<4), and `node-fetch` (<3) pinned for Node 4 compatibility.
- **Chunk serving**: `service/proxy/bundleServe.js` serves `/axotube/chunks/<id>.js` with gzip + distinct ETags + path-traversal rejection. Keep its `CHUNK_NAMES` allowlist (and `service/bundleUpdates.cjs` + `android/.../BundleStore.java`) synced with `shared/chunks.json` (verified by `tests/output/chunk-parity-and-gzip.test.cjs`).
- **Proxy helper & cache contracts**:
  - `tests/unit/service-self-updater-fixes.test.cjs` imports real path/version helpers from `service/proxy/paths.js` and route helpers from `service/routes/updates.js`; keep those exported helper contracts stable and do not reintroduce brittle source-slicing `eval`.
  - `immutableCacheKey` in `service/proxy.js` must include `SERVICE_VERSION` so `rewrite.js` fixes do not serve stale L2 disk-cache entries.
- **`service/proxy/rewrite.js` surgery rules**:
  - Always lex/skip string literals and comments (`isInsideStringOrComment`) before regex transforms.
  - Guard regex-vs-division against preceding `.` (e.g., `obj.return / 2`).
  - Never treat `:not(:hover)` as hover-only.
  - Match `/s/_/kabuki/` alongside standard YouTube bundle paths.
  - Strip only `blur(...)` tokens rather than dropping whole `filter` declarations.

## Verification

Always test service changes against the real Node 4.4.4 runtime before pushing:

```bash
npm run build:standalone
npm run check:node4-smoke
npm run check:node4-routes
```
