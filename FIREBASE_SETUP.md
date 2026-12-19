# Firebase setup for PnL Pro

Firebase project setup is intentionally separate from the Classic app. The configured Pro project is `pnl-journal-pro-86d49`; register only `com.gitnath.pnljournalpro` in it.

## 1. Create the project and services

1. In the [Firebase console](https://console.firebase.google.com/), create a Firebase project for PnL Pro.
2. Open **Build → Authentication → Get started → Sign-in method**, enable **Google**, and select a support email.
3. Open **Build → Firestore Database → Create database**. Choose **Production mode** and a nearby database location. The rules in this repository restrict every journal document to its signed-in owner.

## 2. Register the Android app

In **Project settings → Your apps → Add app → Android**, enter this package name exactly:

```text
com.gitnath.pnljournalpro
```

Add these debug signing fingerprints under the Android app's SHA certificate fingerprints:

```text
SHA-1:   F0:A4:1D:44:DC:B3:67:62:41:F6:9D:86:9B:5C:21:AD:68:B6:1B:CF
SHA-256: EB:7A:8F:E5:33:44:FE:B9:A8:F7:F6:3A:08:A2:F8:3D:A6:54:9D:3B:DF:3E:57:92:CF:E4:80:9C:2F:AD:3E:28
```

These are from this development machine's debug keystore. If you later distribute through Google Play or sign with a release key, add that certificate's fingerprints too. Download `google-services.json` and place it here:

```text
android/app/google-services.json
```

That file is ignored by Git. Do not put a service-account JSON file in the app.

## 3. Register the web app and fill the one config file

Under **Project settings → Your apps → Add app → Web**, register the PnL Pro browser app. Its web config is already in [`src/firebaseConfig.js`](./src/firebaseConfig.js). If you recreate the web app, copy these Firebase web config values into that file:

| File field | Firebase console field |
| --- | --- |
| `apiKey` | `apiKey` |
| `authDomain` | `authDomain` |
| `projectId` | `projectId` |
| `storageBucket` | `storageBucket` |
| `messagingSenderId` | `messagingSenderId` |
| `appId` | `appId` |

The app does not use `measurementId`. The web config is client-side configuration; access is controlled by Authentication and the Firestore rules, not by hiding these values.

After the first Hosting deploy, add the site's `PROJECT_ID.web.app` domain in **Authentication → Settings → Authorized domains** if it is not already listed. Add `localhost` only if you plan to test the local web build.

## 4. Build and deploy

Install Node.js 24+, Android Studio with the Android SDK, and JDK 21. In PowerShell from this directory:

```powershell
npm install
npm run build
npx cap sync android
cd android
.\gradlew.bat assembleDebug
cd ..
```

Install the debug APK at `android/app/build/outputs/apk/debug/app-debug.apk` on the phone. For Hosting, install the Firebase CLI, sign in with the Google account that owns the project, then deploy the rules and website from this directory:

```powershell
pnpm dlx firebase-tools login
pnpm dlx firebase-tools deploy --only firestore:rules,hosting --project pnl-journal-pro-86d49
```

Firebase Hosting will be available at `https://pnl-journal-pro-86d49.web.app`. Open that URL on the PC and sign in with the same Google account used on the phone.

## 5. Keep the versions separate

This setup belongs to the Pro repo only. The Classic app has a different package and repository. Do not copy the Pro `google-services.json`, Firebase web config, or Firestore rules into Classic.
