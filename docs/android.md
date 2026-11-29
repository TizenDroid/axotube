# Installing AxoTube on Android TV / Google TV

The Android TV build is an experimental APK that wraps YouTube TV in a WebView with a local loopback proxy and the same AxoTube scripts as the Samsung WGT.

## 1. Downloader / Send Files to TV (Recommended)

No computer required—sideload straight onto your TV:

1. On your Android TV, enable **Install unknown apps** for your file manager or browser (**Settings → Apps → Security & restrictions → Unknown sources**).
2. Download `AxoTube-Android-<version>.apk` from the [latest release](https://github.com/TizenDroid/axotube/releases/latest) using **Downloader** (enter the release URL) or transfer it from your phone with **Send Files to TV**.
3. Open the downloaded `.apk` and confirm **Install**.
4. Launch **AxoTube** from your TV's Apps row.

## 2. ADB from a computer

If you have Android Platform Tools (`adb`) installed:

1. Enable **Developer options** and **USB / Network debugging** on your Android TV.
2. Download `AxoTube-Android-<version>.apk` from the [latest release](https://github.com/TizenDroid/axotube/releases/latest).
3. Connect and install:

   ```sh
   adb connect <tv-ip>:5555
   adb install -r AxoTube-Android-<version>.apk
   ```

## Notes & current limits

- **Auto-updates:** The APK bundles compiled scripts for offline startup and checks jsDelivr for newer script updates automatically.
- **Phone config & DIAL casting:** The local control server runs on port `8090` for phone pairing, settings sync, and DIAL casting (SSDP discovery on `239.255.255.250:1900` with `/dial/ssdp/device-desc.xml` and `/dial/apps/YouTube`).
- **Debug vs. release signing:** If a CI prerelease was built without release signing secrets, it is debug-signed—upgrading between debug and release builds requires uninstalling the old APK first.
- **Building from source:** See [android/README.md](../android/README.md) for Gradle build and signing instructions.
