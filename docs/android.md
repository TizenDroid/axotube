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

## Android TV Home Screen Channels & Watch Next

AxoTube integrates natively with the Android TV / Google TV home screen using standard Android `TvContract` APIs (`SmartChannelPublisher.java` + `mods/platforms/android/homeChannel.js`, with zero AndroidX/TvProvider dependencies):

- **Browsable Preview Channel** — Collects up to 12 ad-free video recommendations as you browse (throttled to every 5 minutes) and publishes them to an AxoTube row on your Android TV home screen.
- **Watch Next row** — Updates the Android TV **Watch Next** row as you watch videos (throttled to 15-second ticks) so you can resume directly into a video from the launcher.
- **Settings toggle** — Can be turned on or off anytime under **AxoTube Settings** (`enableAndroidHomeChannel`).

## Notes & current limits

- **Auto-updates & Crash-Loop Safe Mode:** The APK bundles compiled scripts for offline startup, checks jsDelivr for newer script updates automatically, and includes the client-side Crash-Loop Safe Mode boot watchdog so settings remain accessible if a script fails to initialize.
- **Phone config & DIAL casting:** The local control server runs on port `8090` for phone pairing, settings sync, and DIAL casting (SSDP discovery on `239.255.255.250:1900` with `/dial/ssdp/device-desc.xml` and `/dial/apps/YouTube`).
- **Native media & display integration:** Supports Android `MediaSession` transport controls, system Picture-in-Picture, native Auto Frame Rate, and hardware codec/HDR detection via `window.AndroidBridge`.
- **Debug vs. release signing:** If a CI prerelease was built without release signing secrets, it is debug-signed—upgrading between debug and release builds requires uninstalling the old APK first.
- **Building from source:** See [android/README.md](../android/README.md) for Gradle build and signing instructions.
