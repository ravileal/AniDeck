#!/usr/bin/env bash
# Build/install helper for the AniDeck Tauri 2 Android client (spec 73).
#
# Runs `tauri android init` / `tauri android build --debug --apk` with the toolchain environment
# from android-env.sh, building a debug APK for arm64-v8a (phone) + x86_64 (no-KVM emulator).
# Records flags/versions in ~/.cache/anideck-android/build-env.log (no secrets).
#
# The Tauri client belongs to spec 72 (branch feat/tauri-linux-client); until it lands in this
# branch every client command fails with a clear message instead of inventing binaries.
#
# Usage: client/scripts/android-build.sh {status|init|build|apk|install|launch}
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=android-env.sh
source "$here/android-env.sh"
android_apply_env

CLIENT_DIR="$(cd "$here/.." && pwd)"
TAURI_BIN="$CLIENT_DIR/node_modules/.bin/tauri"
APK_DIR="$CLIENT_DIR/src-tauri/gen/android/app/build/outputs/apk"
ICONS_SCRIPT="$here/android-icons.sh"
PATCH_SCRIPT="$here/android-patch.sh"

apply_android_assets() {
  bash "$ICONS_SCRIPT" --android
  bash "$PATCH_SCRIPT" --android
}

fail() {
  echo "android-build: $*" >&2
  exit 1
}

require_client() {
  if [ ! -f "$CLIENT_DIR/package.json" ] || [ ! -f "$CLIENT_DIR/src-tauri/tauri.conf.json" ]; then
    fail "client Tauri ausente nesta branch (spec 72 / feat/tauri-linux-client ainda não integrou); nenhum APK gerado"
  fi
  if [ ! -x "$TAURI_BIN" ]; then
    fail "CLI Tauri ausente em $TAURI_BIN; rode 'cd client && npm ci' (ou npm install)"
  fi
}

tauri_target_to_rust() {
  case "$1" in
    aarch64) echo "aarch64-linux-android" ;;
    armv7) echo "armv7-linux-androideabi" ;;
    i686) echo "i686-linux-android" ;;
    x86_64) echo "x86_64-linux-android" ;;
    *) return 1 ;;
  esac
}

TARGETS=()
parse_targets() {
  local raw="${ANIDECK_ANDROID_TARGETS//,/ }"
  TARGETS=()
  read -r -a TARGETS <<< "$raw"
  if [ "${#TARGETS[@]}" -eq 0 ]; then
    fail "ANIDECK_ANDROID_TARGETS vazio (use aarch64 x86_64)"
  fi
  local t
  for t in "${TARGETS[@]}"; do
    tauri_target_to_rust "$t" >/dev/null || fail "target Tauri inválido: $t (use aarch64, armv7, i686 ou x86_64)"
  done
}

check_toolchain() {
  local sdkman jdk target rust_target installed
  sdkman="$(android_sdkmanager_path)"
  [ -x "$sdkman" ] || fail "cmdline-tools ausente em $ANDROID_HOME; rode client/scripts/android-setup.sh install"
  [ -d "$ANDROID_HOME/platforms/android-${ANIDECK_ANDROID_API}" ] || \
    fail "platform android-${ANIDECK_ANDROID_API} ausente; rode client/scripts/android-setup.sh install"
  [ -d "$ANDROID_HOME/build-tools/${ANIDECK_ANDROID_BUILD_TOOLS}" ] || \
    fail "build-tools ${ANIDECK_ANDROID_BUILD_TOOLS} ausente; rode client/scripts/android-setup.sh install"
  [ -d "$NDK_HOME" ] || fail "NDK ausente em $NDK_HOME; rode client/scripts/android-setup.sh install"
  jdk="$(android_find_jdk 2>/dev/null || true)"
  [ -n "$jdk" ] || fail "nenhum JDK 17-21 encontrado; rode client/scripts/android-setup.sh jdk (host default é JDK 27)"
  export JAVA_HOME="$jdk"
  export PATH="$JAVA_HOME/bin:$PATH"
  command -v rustup >/dev/null 2>&1 || fail "rustup ausente no PATH (esperado ~/.cargo/bin)"
  parse_targets
  installed="$(rustup target list --installed)"
  for target in "${TARGETS[@]}"; do
    rust_target="$(tauri_target_to_rust "$target")"
    if ! printf '%s\n' "$installed" | grep -qx "$rust_target"; then
      fail "alvo Rust $rust_target ausente; rode client/scripts/android-setup.sh rust (ou rustup target add $rust_target)"
    fi
  done
}

record_env() {
  local log="$ANIDECK_ANDROID_STATE/build-env.log"
  mkdir -p "$ANIDECK_ANDROID_STATE"
  {
    echo "date=$(date -Iseconds)"
    echo "command=${1:-unknown}"
    echo "targets=$ANIDECK_ANDROID_TARGETS"
    echo "tauri=$("$TAURI_BIN" --version 2>/dev/null || echo unknown)"
    echo "rustc=$(rustc --version 2>/dev/null || echo missing)"
    echo "cargo=$(cargo --version 2>/dev/null || echo missing)"
    echo "java=$("${JAVA_HOME:-/usr}/bin/java" -version 2>&1 | head -n 1 || echo missing)"
    echo "android_home=$ANDROID_HOME"
    echo "ndk_home=$NDK_HOME"
    echo "java_home=${JAVA_HOME:-unset}"
    echo "api=$ANIDECK_ANDROID_API build_tools=$ANIDECK_ANDROID_BUILD_TOOLS ndk=$ANIDECK_ANDROID_NDK"
    echo "kvm=$(android_is_kvm_available && echo available || echo unavailable)"
  } >> "$log"
  echo "android-build: env registrado em $log"
}

list_apks() {
  [ -d "$APK_DIR" ] || return 0
  find "$APK_DIR" -type f -name '*.apk' -printf '%T@ %s %p\n' 2>/dev/null | sort -rn |
    while read -r _ size path; do
      echo "apk: $path ($size bytes)"
    done
}

latest_apk() {
  [ -d "$APK_DIR" ] || return 0
  find "$APK_DIR" -type f -name '*.apk' -printf '%T@ %p\n' 2>/dev/null |
    sort -rn | head -n 1 | cut -d' ' -f2-
}

ADB_SERIAL=""
ADB_BIN=""
pick_adb_serial() {
  local serial
  ADB_BIN="$(android_adb_path)"
  [ -x "$ADB_BIN" ] || fail "adb ausente em $ADB_BIN; rode client/scripts/android-setup.sh install"
  serial="${ANDROID_SERIAL:-}"
  if [ -z "$serial" ]; then
    serial="$("$ADB_BIN" devices 2>/dev/null | awk 'NR > 1 && $2 == "device" { print $1; exit }')"
  fi
  [ -n "$serial" ] || fail "nenhum dispositivo/emulador online (rode 'adb devices')"
  ADB_SERIAL="$serial"
}

cmd_status() {
  echo "client dir:   $CLIENT_DIR"
  if [ -f "$CLIENT_DIR/package.json" ] && [ -f "$CLIENT_DIR/src-tauri/tauri.conf.json" ]; then
    echo "client Tauri: present"
  else
    echo "client Tauri: absent (spec 72 / branch feat/tauri-linux-client)"
  fi
  if [ -x "$TAURI_BIN" ]; then
    echo "tauri cli:    $("$TAURI_BIN" --version 2>/dev/null || echo unknown) ($TAURI_BIN)"
  else
    echo "tauri cli:    not installed (cd client && npm ci)"
  fi
  echo "ANDROID_HOME: $ANDROID_HOME"
  echo "NDK_HOME:     $NDK_HOME"
  echo "JDK:          $(android_find_jdk 2>/dev/null || echo 'no JDK 17-21; run android-setup.sh jdk')"
  if command -v rustup >/dev/null 2>&1; then
    echo "rust targets: $(rustup target list --installed 2>/dev/null | grep -E 'linux-android' | tr '\n' ' ' | sed 's/ $//' || true)"
  else
    echo "rust targets: rustup not found"
  fi
  echo "targets:      $ANIDECK_ANDROID_TARGETS"
  if [ -d "$CLIENT_DIR/src-tauri/gen/android" ]; then
    echo "gen/android:  present"
  else
    echo "gen/android:  absent (run: android-build.sh init)"
  fi
  if [ -d "$APK_DIR" ] && find "$APK_DIR" -type f -name '*.apk' -print -quit | grep -q .; then
    list_apks
  else
    echo "apk:          none"
  fi
}

cmd_init() {
  require_client
  check_toolchain
  record_env init
  if [ -d "$CLIENT_DIR/src-tauri/gen/android" ] && [ "${ANIDECK_ANDROID_REINIT:-0}" != "1" ]; then
    echo "android init: $CLIENT_DIR/src-tauri/gen/android já existe; pulando (use ANIDECK_ANDROID_REINIT=1 para recriar)"
    apply_android_assets
    return 0
  fi
  (cd "$CLIENT_DIR" && CI=1 "$TAURI_BIN" android init --ci --skip-targets-install)
  apply_android_assets
  echo "android init: gerado $CLIENT_DIR/src-tauri/gen/android"
}

cmd_build() {
  require_client
  check_toolchain
  [ -d "$CLIENT_DIR/src-tauri/gen/android" ] || fail "gen/android ausente; rode 'android-build.sh init' primeiro"
  # gen/android is regenerated by init with the default Tauri logo/activity; re-apply assets.
  apply_android_assets
  record_env build
  local started=$SECONDS
  echo "android build: tauri android build --debug --apk --target ${TARGETS[*]}"
  (cd "$CLIENT_DIR" && "$TAURI_BIN" android build --debug --apk --target "${TARGETS[@]}")
  echo "android build: concluído em $((SECONDS - started))s"
  if [ -d "$APK_DIR" ] && find "$APK_DIR" -type f -name '*.apk' -print -quit | grep -q .; then
    list_apks
  else
    echo "android build: nenhum APK encontrado em $APK_DIR" >&2
    exit 1
  fi
}

cmd_apk() {
  require_client
  if [ -d "$APK_DIR" ] && find "$APK_DIR" -type f -name '*.apk' -print -quit | grep -q .; then
    list_apks
  else
    echo "apk: nenhum APK em $APK_DIR (rode 'android-build.sh build')"
  fi
}

cmd_install() {
  require_client
  local apk_arg="${1:-}" apk
  pick_adb_serial
  apk="${apk_arg:-$(latest_apk)}"
  if [ -z "$apk" ] || [ ! -f "$apk" ]; then
    fail "APK não encontrado em $APK_DIR (rode 'android-build.sh build' ou passe o caminho)"
  fi
  echo "android install: $apk -> $ADB_SERIAL"
  "$ADB_BIN" -s "$ADB_SERIAL" install -r "$apk"
}

cmd_launch() {
  require_client
  local activity
  pick_adb_serial
  activity="$("$ADB_BIN" -s "$ADB_SERIAL" shell cmd package resolve-activity --brief "$ANIDECK_ANDROID_PACKAGE" 2>/dev/null | tail -n 1 | tr -d '\r')"
  case "$activity" in
    */*)
      echo "android launch: $activity on $ADB_SERIAL"
      "$ADB_BIN" -s "$ADB_SERIAL" shell am start -n "$activity"
      ;;
    *)
      echo "android launch: $ANIDECK_ANDROID_PACKAGE on $ADB_SERIAL (monkey fallback)"
      "$ADB_BIN" -s "$ADB_SERIAL" shell monkey -p "$ANIDECK_ANDROID_PACKAGE" -c android.intent.category.LAUNCHER 1
      ;;
  esac
}

cmd="${1:-status}"
case "$cmd" in
  status) cmd_status ;;
  init) cmd_init ;;
  build) cmd_build ;;
  apk) cmd_apk ;;
  install) cmd_install "${2:-}" ;;
  launch) cmd_launch ;;
  help|-h|--help)
    cat <<EOF
usage: $0 {status|init|build|apk|install [apk]|launch}

  status           client/CLI/toolchain/APK state (local only, never fails without client)
  init             tauri android init --ci --skip-targets-install (idempotent)
  build            tauri android build --debug --apk --target <ANIDECK_ANDROID_TARGETS>
  apk              list built debug APKs with sizes
  install [apk]    adb -s <serial> install -r <apk> (newest APK if omitted)
  launch           start com.ravileal.anideck on the online device/emulator
EOF
    ;;
  *)
    echo "android-build: subcomando desconhecido: $cmd" >&2
    echo "usage: $0 {status|init|build|apk|install [apk]|launch}" >&2
    exit 1
    ;;
esac
