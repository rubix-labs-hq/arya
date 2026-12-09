# Arya for Android

The Android app is a [Trusted Web Activity](https://developer.chrome.com/docs/android/trusted-web-activity): it opens the hosted browser editor at `https://editwitharya.app/editor/?app=android` full screen in the user's browser (Chrome by default). It has the hosted editor's features and nothing more. The assistant, transcription, Figma import and the other features that need the Mac app or a local editor are not available. `app=android` makes the editor hide its store, download and tip links (`androidApp` in `editor/web/ui/support-link.js`), because Google Play allows no website payment links.

Package: `app.editwitharya`. The site proves it owns the editor through `site/.well-known/assetlinks.json`. That file lists the SHA-256 fingerprint of the upload key and of the Play App Signing key. Without a matching fingerprint the app still works, but Chrome shows a URL bar.

## Build

```sh
cd android
./gradlew assembleDebug          # debug APK, no key needed
./release.sh <version-code>      # release-signed app-release.aab for Play
```

`release.sh` reads the upload key from `~/.android-keys/arya-upload.jks` and its password from the macOS Keychain item `arya-android-upload`. Neither is in this repository. Each Play upload needs a higher version code than the last one.

Play App Signing re-signs the bundle for installs from Play. After the first upload, add the app signing certificate's SHA-256 (Play Console > Test and release > App integrity) to `assetlinks.json`, then deploy the site.

## Test a release bundle on an emulator

```sh
bundletool build-apks --bundle=app/build/outputs/bundle/release/app-release.aab --output=/tmp/arya.apks \
  --ks="$HOME/.android-keys/arya-upload.jks" --ks-key-alias=upload --ks-pass=pass:"$(security find-generic-password -s arya-android-upload -w)"
bundletool install-apks --apks=/tmp/arya.apks
```
