# Installing AxoTube on Samsung TVs (Tizen)

AxoTube supports **Tizen 4 and later** (2018+ Samsung TVs, including low-memory models).

## 1. Apps2Samsung (Recommended)

[Apps2Samsung](https://apps2samsung.com/) is a free, open-source installer for Windows, macOS, Linux, Android, and iOS. It discovers your TV, handles the Samsung signing certificate, and installs the `.wgt` without needing Tizen Studio or the command line.

1. Download `AxoTube-<version>.wgt` from the [latest release](https://github.com/TizenDroid/axotube/releases/latest).
2. On your TV, open **Apps**, type `12345` on the remote to open Developer Mode, enable it, and set **Host PC IP** to the IP address of the computer or phone running Apps2Samsung. Restart the TV if prompted.
3. Install Apps2Samsung from [apps2samsung.com](https://apps2samsung.com/) or its [GitHub releases](https://github.com/Apps2Samsung/Apps2Samsung/releases) on the same Wi-Fi/LAN as your TV.
4. Open Apps2Samsung, let it scan, and select your TV.
5. Choose **Custom WGT**, select `AxoTube-<version>.wgt`, and install. The first install asks you to sign in to a Samsung account to generate a certificate; future updates reuse it.
6. Open **AxoTube** from the TV's Apps screen.

> [!TIP]
> The first launch starts the local service and opens YouTube TV. If the splash screen stays on "Starting axotube service" for more than a minute, close and reopen the app.

## 2. Tizen Studio CLI

If you already have Tizen Studio and a Samsung signing profile set up:

1. Download `AxoTube-<version>.wgt` from the [latest release](https://github.com/TizenDroid/axotube/releases/latest).
2. Enable Developer Mode on the TV (**Apps** → `12345` → set **Host PC IP** to your PC).
3. Release `.wgt` files are unsigned, so sign the package with your Tizen Studio certificate profile (or build & sign from source with `npm run package:wgt`).
4. Install over the network:

   ```sh
   tizen install -n AxoTube-<version>.wgt -t <tv-name>
   ```

5. Launch **AxoTube** from the TV's Apps screen.

## 3. TizenBrew

If you already use TizenBrew on your Samsung TV:

1. Open the TizenBrew module manager.
2. Add `axotube` as an npm module.

Note that the standalone `.wgt` is the recommended setup—it includes the local proxy, phone sync/pairing page (`http://<tv-ip>:8090`), DIAL casting, and automatic self-updates for both the page scripts and the background service.
