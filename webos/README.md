# AxoTube for LG webOS (Homebrew)

Package and install AxoTube on LG webOS TVs via the **webOS Homebrew Channel** or **webOS Dev Manager**.

## Building & Packaging

From the repository root:

```bash
# Build mods and stage webos/dist/ (syncs version and verifies ES5)
npm run build:webos

# Package webos/dist/ into a spec-compliant .ipk + Homebrew Channel manifest
npm run package:ipk
```

Outputs are written to `release/axotube.ipk` and `release/org.axotube.tv.manifest.json`.

## Installing on an LG webOS TV

### Option 1: webOS Dev Manager (Recommended)
1. Enable Developer Mode on your LG TV (or root via webOS Homebrew Channel).
2. Open [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop) and connect to your TV.
3. Click **Install** and select the `.ipk` file (`AxoTube-webOS-<version>.ipk` or `release/axotube.ipk`).

### Option 2: webOS Homebrew Channel
1. Host or attach `org.axotube.tv.manifest.json` alongside the `.ipk` file (GitHub Releases automatically include both).
2. Add the manifest URL in the Homebrew Channel or install the `.ipk` directly over SSH/Dev Manager.

## Optional: Replacing Stock YouTube

By default, AxoTube uses `"id": "org.axotube.tv"` so it installs side-by-side with the stock LG YouTube app.
If you want AxoTube to replace the stock YouTube app (so the dedicated YouTube remote button launches AxoTube):

1. Uninstall the stock YouTube app from your LG TV.
2. Change `"id"` in `webos/appinfo.json` from `"org.axotube.tv"` to `"youtube.leanback.v4"`.
3. Rebuild and repackage with `npm run build:webos && npm run package:ipk`, then install the resulting `.ipk`.
