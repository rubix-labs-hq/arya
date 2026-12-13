#!/bin/sh
# Builds the release-signed Play bundle: android/release.sh <version-code> [version-name]
set -eu
if [ $# -lt 1 ] || [ $# -gt 2 ]; then
  echo "usage: android/release.sh <version-code> [version-name]" >&2
  exit 2
fi
cd "$(dirname "$0")"
ARYA_UPLOAD_STORE_FILE="${ARYA_UPLOAD_STORE_FILE:-$HOME/.android-keys/arya-upload.jks}"
if [ ! -f "$ARYA_UPLOAD_STORE_FILE" ]; then
  echo "error: no upload key at $ARYA_UPLOAD_STORE_FILE" >&2
  exit 1
fi
if [ -z "${ARYA_UPLOAD_STORE_PASSWORD:-}" ]; then
  ARYA_UPLOAD_STORE_PASSWORD="$(security find-generic-password -s arya-android-upload -w)"
fi
export ARYA_UPLOAD_STORE_FILE ARYA_UPLOAD_STORE_PASSWORD
export ARYA_ANDROID_VERSION_CODE="$1"
if [ $# -eq 2 ]; then
  export ARYA_ANDROID_VERSION_NAME="$2"
elif [ -z "${ARYA_ANDROID_VERSION_NAME:-}" ]; then
  ARYA_ANDROID_VERSION_NAME="$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' ../editor/package.json | head -n 1)"
  export ARYA_ANDROID_VERSION_NAME="${ARYA_ANDROID_VERSION_NAME:-1.0.$1}"
fi
./gradlew --quiet clean lintRelease bundleRelease
echo "Built android/app/build/outputs/bundle/release/app-release.aab (version $ARYA_ANDROID_VERSION_NAME, code $ARYA_ANDROID_VERSION_CODE)"
