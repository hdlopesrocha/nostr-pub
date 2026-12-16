#!/usr/bin/env bash
# Runs the Android Gradle wrapper with a JDK that includes javac.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [[ -z "${JAVA_HOME:-}" || ! -x "$JAVA_HOME/bin/javac" ]]; then
  for candidate in \
    "$HOME/.jdks/jdk-21.0.13.1+2" \
    "$HOME/.jdks/openjdk-21.0.2" \
    "/usr/lib/jvm/java-21-openjdk-amd64" \
    "/usr/lib/jvm/java-17-openjdk-amd64"; do
    if [[ -x "$candidate/bin/javac" ]]; then
      export JAVA_HOME="$candidate"
      break
    fi
  done
fi
if [[ -z "${JAVA_HOME:-}" || ! -x "$JAVA_HOME/bin/javac" ]]; then
  echo "No JDK with javac found. Set JAVA_HOME to a JDK 17+ installation." >&2
  exit 1
fi
export ANDROID_HOME="${ANDROID_HOME:-/home/hdlrocha/android-sdk}"
export ANDROID_SDK_ROOT="${ANDROID_SDK_ROOT:-$ANDROID_HOME}"
exec "$ROOT/android/gradlew" -p "$ROOT/android" "$@"
