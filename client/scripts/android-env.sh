#!/usr/bin/env bash
# Shared Android toolchain environment for the AniDeck Tauri client (spec 73).
# Sourced by android-setup.sh and android-build.sh; single owner of SDK/JDK/NDK paths, pinned
# package versions and the test AVD settings. No secrets/tokens live here.
#
# Overridable via environment:
#   ANDROID_HOME / ANDROID_SDK_ROOT     SDK root (default: $HOME/Android/Sdk)
#   ANIDECK_ANDROID_API                 platform/system image API (default: 35)
#   ANIDECK_ANDROID_BUILD_TOOLS         build-tools version (default: 35.0.1)
#   ANIDECK_ANDROID_NDK                 NDK version (default: 27.3.13750724)
#   ANIDECK_ANDROID_SYSTEM_IMAGE        AVD system image (default: android-35 default x86_64)
#   ANIDECK_ANDROID_TARGETS             Tauri CLI targets (default: "aarch64 x86_64")
#   ANIDECK_ANDROID_AVD / _DEVICE       AVD name / device profile
#   ANIDECK_ANDROID_EMULATOR_PORT       emulator port (default: 5554)
#   ANIDECK_ANDROID_BOOT_TIMEOUT        seconds to wait for boot (default: 900, no-KVM is slow)
#   ANIDECK_ANDROID_TOOLCHAIN           local JDK/tool dir (default: ~/.local/share/anideck-android)
#   ANIDECK_ANDROID_STATE               pid/log dir (default: ~/.cache/anideck-android)
#   JAVA_HOME                           preferred JDK (must be 17..21 with javac to be used)
#   ANIDECK_ANDROID_AVD                 override the AVD name (e.g. anideck_nodev_api35)

ANDROID_HOME="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
export ANDROID_HOME
export ANDROID_SDK_ROOT="$ANDROID_HOME"

ANIDECK_ANDROID_API="${ANIDECK_ANDROID_API:-35}"
ANIDECK_ANDROID_BUILD_TOOLS="${ANIDECK_ANDROID_BUILD_TOOLS:-35.0.1}"
ANIDECK_ANDROID_NDK="${ANIDECK_ANDROID_NDK:-27.3.13750724}"
ANIDECK_ANDROID_SYSTEM_IMAGE="${ANIDECK_ANDROID_SYSTEM_IMAGE:-system-images;android-${ANIDECK_ANDROID_API};default;x86_64}"
ANIDECK_ANDROID_TARGETS="${ANIDECK_ANDROID_TARGETS:-aarch64 x86_64}"
ANIDECK_ANDROID_RUST_TARGETS=(aarch64-linux-android x86_64-linux-android)
ANIDECK_ANDROID_AVD="${ANIDECK_ANDROID_AVD:-anideck${ANIDECK_ANDROID_API}}"
ANIDECK_ANDROID_DEVICE="${ANIDECK_ANDROID_DEVICE:-pixel_6}"
ANIDECK_ANDROID_EMULATOR_PORT="${ANIDECK_ANDROID_EMULATOR_PORT:-5554}"
ANIDECK_ANDROID_BOOT_TIMEOUT="${ANIDECK_ANDROID_BOOT_TIMEOUT:-900}"
ANIDECK_ANDROID_TOOLCHAIN="${ANIDECK_ANDROID_TOOLCHAIN:-$HOME/.local/share/anideck-android}"
ANIDECK_ANDROID_STATE="${ANIDECK_ANDROID_STATE:-$HOME/.cache/anideck-android}"
ANIDECK_ANDROID_CMDLINE_TOOLS_URL="${ANIDECK_ANDROID_CMDLINE_TOOLS_URL:-https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip}"
ANIDECK_ANDROID_PACKAGE="${ANIDECK_ANDROID_PACKAGE:-com.ravileal.anideck}"

NDK_HOME="$ANDROID_HOME/ndk/$ANIDECK_ANDROID_NDK"
export NDK_HOME
export ANDROID_NDK_HOME="$NDK_HOME"

android_sdkmanager_path() {
  echo "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
}

android_avdmanager_path() {
  echo "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager"
}

android_emulator_path() {
  echo "$ANDROID_HOME/emulator/emulator"
}

android_adb_path() {
  if [ -x "$ANDROID_HOME/platform-tools/adb" ]; then
    echo "$ANDROID_HOME/platform-tools/adb"
  else
    command -v adb 2>/dev/null || echo "$ANDROID_HOME/platform-tools/adb"
  fi
}

android_avd_dir() {
  echo "${ANDROID_AVD_HOME:-$HOME/.android/avd}"
}

# Prints the JDK major version of a java binary (27, 21, 17, ...), or nothing on failure.
android_java_major() {
  local java="$1" version major
  [ -x "$java" ] || return 1
  version="$("$java" -version 2>&1 | sed -n 's/.*version "\([^"]*\)".*/\1/p' | head -n 1)"
  [ -n "$version" ] || return 1
  case "$version" in
    1.*) major="${version#1.}"; major="${major%%.*}" ;;
    *) major="${version%%.*}" ;;
  esac
  case "$major" in
    ''|*[!0-9]*) return 1 ;;
  esac
  echo "$major"
}

# Echoes the first full JDK (javac present) 17..21 found; Tauri Gradle needs a JDK, not a JRE.
# Host default java is 27; /usr/lib/jvm/java-21-openjdk is JRE-only on this host, so the local
# Temurin 21 at ~/.local/share/jdk21 is checked too (see android-env.sh header).
android_find_jdk() {
  local candidate major
  for candidate in \
    "${JAVA_HOME:-}" \
    "$HOME/.local/share/jdk21" \
    "$ANIDECK_ANDROID_TOOLCHAIN/jdk-17" \
    "/usr/lib/jvm/java-21-openjdk" \
    "/usr/lib/jvm/java-17-openjdk" \
    "/usr/lib/jvm/java-21-openjdk-amd64" \
    "/usr/lib/jvm/java-17-openjdk-amd64"; do
    [ -n "$candidate" ] || continue
    [ -x "$candidate/bin/javac" ] || continue
    major="$(android_java_major "$candidate/bin/java" 2>/dev/null || true)"
    case "$major" in
      17|18|19|20|21) echo "$candidate"; return 0 ;;
    esac
  done
  if command -v javac >/dev/null 2>&1; then
    candidate="$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")"
    major="$(android_java_major "$candidate/bin/java" 2>/dev/null || true)"
    case "$major" in
      17|18|19|20|21) echo "$candidate"; return 0 ;;
    esac
  fi
  return 1
}

android_is_kvm_available() {
  [ -r /dev/kvm ] && [ -w /dev/kvm ]
}

# Exports PATH/JAVA_HOME/ANDROID_* for tools invoked by the scripts. Safe to call repeatedly.
android_apply_env() {
  local sdk_bin jdk
  sdk_bin="$ANDROID_HOME/cmdline-tools/latest/bin"
  export PATH="$HOME/.cargo/bin:$sdk_bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
  jdk="$(android_find_jdk 2>/dev/null || true)"
  if [ -n "$jdk" ]; then
    export JAVA_HOME="$jdk"
    export PATH="$JAVA_HOME/bin:$PATH"
  fi
}
