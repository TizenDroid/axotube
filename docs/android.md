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

- **Browsable Preview Channel** — Collects up to 12 ad-free video recommendations as you browse (throttled to every 5 minutes) and publishes them to an AxoTube row on your Android TV home screen (`enableAndroidHomeChannel`).
- **Watch Next row** — Updates the Android TV **Watch Next** row as you watch videos (throttled to 15-second ticks) so you can resume directly into a video from the launcher (`enableAndroidWatchNext`).
- **Settings toggles** — Both the Home channel and Watch Next integration can be toggled independently under **AxoTube Settings**.

## Android TV Extras & Notes

- **VP9 red-tint fix:** On Android TV boxes whose hardware VP9 decoder produces a red tint, enable **VP9 red-tint fix** (`enableAndroidVp9RedTintFix`) to steer YouTube away from VP9 whenever an alternative video codec is available.
- **Voice Search:** Trigger native Android TV voice search directly from AxoTube (`enableAndroidVoiceSearch`).
- **Ambilight capture mode:** Enable **Ambilight capture mode** (`enableAndroidAmbilight`) under **AxoTube Settings → System → TV Extras** to use a non-secure, capture-compatible video surface (`FLAG_SECURE` cleared) so Philips Hue Sync and Hyperion can sample real video colors.
- **Opt-in FCast v4 casting (port `46899`):** Enable `enableFcastReceiver` in **AxoTube Settings → Profiles & Casting** to receive open LAN casts from Grayjay, Linux/Windows/macOS, and GrapheneOS over TCP port `46899` without Google Play Services (with zero overhead when disabled).
- **Phone config & DIAL casting:** The local control server runs on port `8090` for phone pairing, live settings sync, and DIAL casting (SSDP discovery on `239.255.255.250:1900` with `/dial/ssdp/device-desc.xml` and `/dial/apps/YouTube`).
- **Native media & display integration:** Supports Android `MediaSession` transport controls, background audio (`enableAndroidBackgroundAudio`), system Picture-in-Picture, native Auto Frame Rate, and hardware codec/HDR detection via `window.AndroidBridge`.
- **Auto-updates & Crash-Loop Safe Mode:** The APK bundles compiled scripts for offline startup, checks jsDelivr for newer script updates automatically, and includes the client-side Crash-Loop Safe Mode boot watchdog so settings remain accessible if a script fails to initialize.
- **Debug vs. release signing:** If a CI prerelease was built without release signing secrets, it is debug-signed—upgrading between debug and release builds requires uninstalling the old APK first.
- **Building from source:** See [android/README.md](../android/README.md) for Gradle build and signing instructions.
