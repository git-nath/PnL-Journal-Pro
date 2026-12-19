# PnL Pro

Version 1.0.4 adds screenshot zoom, non-destructive annotations, local annotated previews, and image export. The included APK is a debug-signed preview. See the [annotation test report](./tests/annotations-report.md) for results and remaining device checks.

Offline-first Android and browser trading journal built with Capacitor. The interface and Firebase SDK are bundled locally; online sync is optional and local journal data remains available offline.

The Pro app installs separately from Classic with the package ID `com.gitnath.pnljournalpro` and launcher name **PnL Pro**.

Google sign-in, Firestore sync, and Firebase Hosting setup are documented in [`FIREBASE_SETUP.md`](./FIREBASE_SETUP.md). Keep all Firebase work in this Pro repository.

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
