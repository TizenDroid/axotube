# Installing AxoTube on LG TVs (webOS Homebrew)

AxoTube runs on LG webOS TVs (webOS 3/4/5/6/22+) as a native Homebrew web app using `webOSUserScripts` injection and the LG TV user agent—no local proxy required.

By default, AxoTube uses the app ID `org.axotube.tv`, so it installs **side-by-side** with the stock LG YouTube app.

## 1. webOS Dev Manager (Recommended)

[webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop) is a free desktop app for Windows, macOS, and Linux that connects to your LG TV (via Developer Mode or root/Homebrew Channel) and installs `.ipk` files in one click.

1. Download `AxoTube-webOS-<version>.ipk` from the [latest release](https://github.com/TizenDroid/axotube/releases/latest).
2. Enable **Developer Mode** on your LG TV (install the "Developer Mode" app from the LG Content Store, sign in, enable Dev Mode and Key Server) — or use an already-rooted TV with Homebrew Channel.
3. Open [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop) and add/connect to your TV.
4. Click **Install** (top right), select `AxoTube-webOS-<version>.ipk`, and wait for installation to finish.
5. Launch **AxoTube** from the LG webOS home bar.

## 2. webOS Homebrew Channel

Every GitHub Release ships both `AxoTube-webOS-<version>.ipk` and `org.axotube.tv.manifest.json` (with the matching SHA-256 hash).

1. Add the AxoTube Homebrew repository feed (`https://tizendroid.github.io/axotube/packages.json`) in **webOS Homebrew Channel** to install and update directly from your TV, or
2. Download `AxoTube-webOS-<version>.ipk` from [GitHub Releases](https://github.com/TizenDroid/axotube/releases/latest) (or point Homebrew Channel at `org.axotube.tv.manifest.json`) and install it via Homebrew Channel or SSH (`ares-install` / `luna-send`).

## 3. webOS CLI (`ares-install`)

If you already have `@webos-tools/cli` configured with your TV:

```sh
ares-install --device <tv-name> AxoTube-webOS-<version>.ipk
ares-launch --device <tv-name> org.axotube.tv
```

## LG webOS Features & Extras

- **No-Reload Playback Speed:** Changes playback speed smoothly on LG webOS TVs (including LG C1 / webOS 6.5) without reloading the video, using MSE timestamp retiming with a brief countdown and tight A/V sync (`enableWebosNoReloadSpeed`).
- **LG Hardware Screen-Off via Luna:** When OLED Audio-Only Mode is activated, AxoTube can shut off the actual LG OLED panel through webOS's Luna service (`enableWebosHardwareScreenOff`) while audio keeps playing, waking cleanly on remote input.
- **LG Re:New detection:** Automatically detects TVs upgraded through LG's Re:New program by comparing hardware model year against the running Chromium/webOS version, picking the right bundle tier (`modern` vs. `legacy`) and feature capabilities for the actual runtime.
- **Magic Remote wheel & pointer controls:** Map the Magic Remote scroll wheel to seek (`±10s`) or adjust volume (`webosWheelAction`), auto-hide the pointer during playback (`enableWebosPointerAutoHide`), and middle-click to open Video Details.
- **Phone Web Config (`http://<tv-ip>:8090`):** The bundled webOS companion service hosts the live phone/browser settings page on port `8090`—scan the pairing QR in **AxoTube Settings** to edit all 214 settings, search without typing on the remote, or send video URLs straight to your TV.

## Optional: Replacing the stock YouTube app

If you want the dedicated YouTube button on your LG remote to launch AxoTube instead of stock YouTube:

1. Uninstall the stock YouTube app from your TV.
2. Change `"id"` in `webos/appinfo.json` from `"org.axotube.tv"` to `"youtube.leanback.v4"`.
3. Rebuild and repackage from source:

   ```sh
   npm run build:webos
   npm run package:ipk
   ```

4. Install the generated `.ipk` using any method above.
