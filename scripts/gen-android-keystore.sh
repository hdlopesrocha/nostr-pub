#!/usr/bin/env bash
# Creates a local self-signed release keystore for the Nostr Hall Android app.
# Files are git-ignored; keep android/keystore/ + android/keystore.properties safe
# to sign future APK updates with the same identity.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
KEYSTORE="$ROOT/android/keystore/nostrhall-release.jks"
PROPS="$ROOT/android/keystore.properties"
if [[ -f "$KEYSTORE" && -f "$PROPS" ]]; then
  echo "Keystore already exists: $KEYSTORE"
  exit 0
fi
mkdir -p "$ROOT/android/keystore"
PW="$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 24)"
keytool -genkeypair -v -keystore "$KEYSTORE" -alias nostrhall \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -storepass "$PW" -keypass "$PW" \
  -dname "CN=Nostr Hall, OU=Android, O=Nostr Hall, L=Local, ST=Local, C=US"
cat > "$PROPS" <<PROPS
storeFile=keystore/nostrhall-release.jks
storePassword=$PW
keyAlias=nostrhall
keyPassword=$PW
PROPS
echo "Created $KEYSTORE and $PROPS"
