# Contributing to AxoTube

Thanks for contributing to AxoTube! Here is everything you need to get set up, test locally, and open a clean pull request.

## Setup

AxoTube uses a single root npm workspace (`mods/` and `service/` are hoisted together):

```bash
git clone https://github.com/TizenDroid/axotube.git
cd axotube
npm ci
```

## Development Workflow

- **Fast local iteration**: `npm run build:dev` compiles with the exact same SWC ES5 pipeline as production (so what works locally won't break on Tizen), but skips minification and emits inline sourcemaps.
- **Full production build**: `npm run build`
- **Tizen standalone build**: `npm run build:standalone`
- **Do not commit `dist/`**: `dist/` is gitignored and built fresh by CI on every run for tests, Release installers, and npm publishing. Keep PR diffs focused on source files (`mods/`, `service/`, `shared/`, `scripts/`, `tests/`, `docs/`).

## 4-Tier Testing

1. **Tier 1 — Fast lint (CI)**:
   ```bash
   npm run test:lint
   ```
   Checks version sync across manifests, i18n keys (`mods/translations/resources/en.json` + any additional locales), and TV ES5/Node 4 runtime invariants.

2. **Tier 2 — Unit, output & Node 4 tests (CI)**:
   ```bash
   npm run test:unit
   npm run test:output
   npm run check:node4-smoke
   npm run check:node4-routes
   ```

3. **Tier 3 — Playwright TV-UA browser tests (local)**:
   ```bash
   npm run test:playwright
   ```

4. **Tier 4 — Physical TV LAN smoke test (local)**:
   ```bash
   npm run test:tv -- --tv 192.168.1.50
   ```
   Verifies a real Samsung TV running AxoTube over Wi-Fi (health endpoint, proxy bundle serving, and chunk delivery).

## Platform Policy (Tizen-First)

Samsung Tizen is the primary, gating target in CI and releases. You do not need Android SDK or webOS tooling installed to contribute Tizen features or fixes. Android and webOS jobs run non-blocking in CI, and releases automatically carry forward the previous Android `.apk` or webOS `.ipk` if either fails to build.

If you are editing Android code specifically, you can run the optional Java parity check:

```bash
npm run lint:android
```

## Adding Settings or Translations

- **Settings**: Edit the relevant per-section file in `settings/*.json` (for example `settings/playback.json`) and run `npm run build` to reassemble `settings-manifest.json` and regenerate the derived schema and UI tables.
- **Translations**: English strings live in `mods/translations/resources/en.json`. To add a new language (for example `de.json`), place it alongside `en.json` and run `npm run check:i18n` to verify key and `{{placeholder}}` parity.
