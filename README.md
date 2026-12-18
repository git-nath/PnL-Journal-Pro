# PnL Pro

Offline Android trading journal built with Capacitor. The release app bundles its HTML, styles, scripts, and native plugins locally; it has no network permission or remote assets.

The Pro app installs separately from Classic with the package ID `com.gitnath.pnljournalpro` and launcher name **PnL Pro**.

## Install the debug APK on an Android phone

1. Download or copy [`PnL-Pro.apk`](./PnL-Pro.apk) to your phone (USB, Drive, or another file transfer method).
2. Open the APK in the **Files** app. If Android asks, choose **Settings** and turn on **Allow from this source** for Files (or the browser used to download it). On most phones this is under **Settings → Apps → Special app access → Install unknown apps**.
3. Return to the APK and tap **Install**, then **Open**.

This is a debug-signed build. You can install later builds over it with the same signing key; uninstalling the app removes its on-device journal data.

## Build another debug APK

Install Node.js 24 or newer, Android Studio with Android SDK Build Tools, and JDK 21. From this folder run:

```powershell
npm install
npm run android:debug
```

The APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`; copy it to the repository root as `PnL-Pro.apk` for easy identification before sharing it.
