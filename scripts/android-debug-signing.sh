#!/usr/bin/env bash
set -euo pipefail

key=${ASTRAL_ANDROID_KEYSTORE:?Set the explicit debug keystore path}
storepass=${ANDROID_STORE_PASSWORD:-android}
keyalias=${ANDROID_KEY_ALIAS:-androiddebugkey}
case "${1:-}" in
  load)
    : "${ANDROID_KEYSTORE_BASE64:?Protected Android signing material is required}"
    : "${ANDROID_KEY_ALIAS:?Android signing alias is required}"
    : "${ANDROID_STORE_PASSWORD:?Android keystore password is required}"
    : "${ANDROID_KEY_PASSWORD:?Android key password is required}"
    : "${EXPECTED_ANDROID_CERT_SHA256:?Published signer fingerprint is required}"
    [[ "$EXPECTED_ANDROID_CERT_SHA256" =~ ^[a-f0-9]{64}$ ]]
    umask 077
    mkdir -p "$(dirname "$key")"
    if [ -e "$key" ] || [ -L "$key" ]; then
      echo '::error::Signing destination unexpectedly exists; refusing to overwrite.'
      exit 1
    fi
    tmp=$(mktemp "${key}.XXXXXX")
    trap 'rm -f -- "$tmp"' EXIT
    printf '%s' "$ANDROID_KEYSTORE_BASE64" | base64 -d > "$tmp"
    actual=$(keytool -exportcert -keystore "$tmp" -storepass:env ANDROID_STORE_PASSWORD -alias "$ANDROID_KEY_ALIAS" | sha256sum | cut -d ' ' -f 1)
    if [ "$actual" != "$EXPECTED_ANDROID_CERT_SHA256" ]; then
      echo '::error::Protected signing material does not match the published Android signer.'
      exit 1
    fi
    mv -- "$tmp" "$key"
    echo 'The protected Android signing certificate matches the published signer.'
    ;;
  verify)
    apk=${2:?APK path is required}
    signer="${ANDROID_HOME:?ANDROID_HOME is required}/build-tools/35.0.0/apksigner"
    expected=$(keytool -exportcert -keystore "$key" -storepass "$storepass" -alias "$keyalias" | sha256sum | cut -d ' ' -f 1)
    actual=$("$signer" verify --print-certs "$apk" | sed -n 's/^Signer #1 certificate SHA-256 digest: //p')
    if [ "$expected" != "$actual" ]; then
      echo '::error::APK signer does not match the retained Android signing key.'
      exit 1
    fi
    printf 'Verified Android signer SHA-256: %s\n' "$actual"
    ;;
  *) echo 'Usage: android-debug-signing.sh load|verify APK' >&2; exit 2 ;;
esac
