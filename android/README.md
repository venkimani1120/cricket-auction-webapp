# Android app (Trusted Web Activity)

The Android app opens the guest page, **https://cricket-auction-iw7g.onrender.com/watch**, full screen in the phone's Chrome engine, with no browser address bar. It has no screens of its own, so every web deploy updates the app straight away. You only build a new app when the icon, name or version changes.

- Package: `com.venkimani.cricketauction`
- Opens: `/watch`. Shared `/watch` links also open in the app.
- Full screen only works when the site serves `/.well-known/assetlinks.json` with this app's signing-key fingerprint. `server.js` already does this. Without it, the app still works but shows a small browser bar at the top.

## Build

You need JDK 17 or newer and the Android SDK (platform 36). Android Studio installs both.

```
cd android
./gradlew bundleRelease     # app/build/outputs/bundle/release/app-release.aab  (upload to Play)
./gradlew assembleRelease   # app/build/outputs/apk/release/app-release.apk     (install on a phone for testing)
```

If the SDK isn't found, create `android/local.properties` with `sdk.dir=/Users/<you>/Library/Android/sdk`.

## Signing key: back it up

`android/keystore/upload.jks` and `android/keystore.properties` (which holds its password) are **not committed**. Copy both somewhere safe, such as a password manager or a private drive. Every app update must be signed with this key. If you use Play App Signing (the default), Google can reset a lost upload key, but only after a support request.

## Publish on Google Play

1. Deploy the web app (with this `server.js`) and check https://cricket-auction-iw7g.onrender.com/.well-known/assetlinks.json.
2. In Play Console, create the app and upload `app-release.aab`. Use `store/play-icon-512.png` and `store/feature-graphic-1024x500.png` for the listing. Also add at least 2 phone screenshots.
3. In **Setup → App signing**, copy the **SHA-256 certificate fingerprint** of the *app signing key*. In Render, add it to the environment variable `ANDROID_SHA256` (comma separated if you have several) and redeploy. Apps installed from Play are signed with that key, so without it the app shows a browser bar.
4. Check it in Chrome on your computer: `https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://cricket-auction-iw7g.onrender.com&relation=delegate_permission/common.handle_all_urls`

## Releasing an update

Change `versionCode` (it must go up by at least 1) and `versionName` in `app/build.gradle.kts`, then build and upload a new `.aab`. Web changes never need this.
