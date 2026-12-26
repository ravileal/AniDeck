#!/usr/bin/env bash
# AniDeck Android host setup (spec 73): SDK/NDK/JDK/Rust targets + headless test AVD.
#
# Idempotent, no sudo, no secrets. `status` is strictly local (never downloads, installs or
# starts an adb server). `install` talks to Google/Adoptium only for what is missing.
# `emulator-start`/`emulator-stop` touch only the local AVD; no device on the LAN is used.
#
# Usage: client/scripts/android-setup.sh {status|install|jdk|rust|avd-create|emulator-start|emulator-stop}
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=android-env.sh
source "$here/android-env.sh"
android_apply_env

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "android-setup: ferramenta ausente: $1" >&2
    exit 1
  fi
}

prop_value() {
  local file="$1" key="$2"
  [ -f "$file" ] || return 0
  sed -n "s/^${key}=//p" "$file" | head -n 1
}

system_image_dir() {
  local rel="${ANIDECK_ANDROID_SYSTEM_IMAGE//;/\/}"
  echo "$ANDROID_HOME/$rel"
}

ensure_cmdline_tools() {
  local sdkman tmp
  sdkman="$(android_sdkmanager_path)"
  if [ -x "$sdkman" ]; then
    return 0
  fi
  require_cmd curl
  require_cmd unzip
  echo "android-setup: baixando cmdline-tools (11076708) para $ANDROID_HOME"
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/anideck-cmdline.XXXXXX")"
  curl -fsSL -o "$tmp/cmdline-tools.zip" "$ANIDECK_ANDROID_CMDLINE_TOOLS_URL"
  unzip -q "$tmp/cmdline-tools.zip" -d "$tmp/unpack"
  if [ ! -d "$tmp/unpack/cmdline-tools" ]; then
    rm -rf "$tmp"
    echo "android-setup: zip de cmdline-tools inesperado (sem pasta cmdline-tools/)" >&2
    exit 1
  fi
  mkdir -p "$ANDROID_HOME/cmdline-tools"
  rm -rf "$ANDROID_HOME/cmdline-tools/latest"
  mv "$tmp/unpack/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"
  rm -rf "$tmp"
  [ -x "$sdkman" ] || {
    echo "android-setup: sdkmanager não ficou executável em $sdkman" >&2
    exit 1
  }
}

install_jdk() {
  local found dest tmp major
  found="$(android_find_jdk 2>/dev/null || true)"
  if [ -n "$found" ]; then
    echo "jdk: usando $found ($("$found/bin/java" -version 2>&1 | head -n 1))"
    return 0
  fi
  dest="$ANIDECK_ANDROID_TOOLCHAIN/jdk-17"
  if [ -x "$dest/bin/java" ]; then
    major="$(android_java_major "$dest/bin/java" 2>/dev/null || true)"
    if [ "$major" = "17" ]; then
      echo "jdk: usando $dest ($("$dest/bin/java" -version 2>&1 | head -n 1))"
      return 0
    fi
  fi
  require_cmd curl
  require_cmd tar
  echo "jdk: nenhum JDK 17-21 encontrado; baixando Temurin 17 para $dest"
  mkdir -p "$ANIDECK_ANDROID_TOOLCHAIN"
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/anideck-jdk.XXXXXX")"
  curl -fsSL -o "$tmp/jdk.tar.gz" \
    "https://api.adoptium.net/v3/binary/latest/17/ga/linux/x64/jdk/hotspot/normal/eclipse"
  rm -rf "$dest"
  mkdir -p "$dest"
  tar -xzf "$tmp/jdk.tar.gz" -C "$dest" --strip-components=1
  rm -rf "$tmp"
  major="$(android_java_major "$dest/bin/java" 2>/dev/null || true)"
  if [ "$major" != "17" ]; then
    echo "jdk: download do Temurin 17 inválido (major=$major)" >&2
    exit 1
  fi
  JAVA_HOME="$dest"
  export JAVA_HOME
  echo "jdk: instalado $dest ($("$dest/bin/java" -version 2>&1 | head -n 1))"
}

ensure_java_tools() {
  local found
  found="$(android_find_jdk 2>/dev/null || true)"
  if [ -n "$found" ]; then
    JAVA_HOME="$found"
    export JAVA_HOME
    export PATH="$JAVA_HOME/bin:$PATH"
    return 0
  fi
  if command -v java >/dev/null 2>&1; then
    return 0
  fi
  echo "android-setup: nenhum java no host; rode '$0 jdk' (ou '$0 install') primeiro" >&2
  exit 1
}

accept_licenses() {
  local sdkman
  sdkman="$(android_sdkmanager_path)"
  mkdir -p "$ANDROID_HOME/licenses"
  (yes || true) | "$sdkman" --sdk_root="$ANDROID_HOME" --licenses >/dev/null
}

install_sdk_packages() {
  local sdkman packages=(
    "platform-tools"
    "platforms;android-${ANIDECK_ANDROID_API}"
    "build-tools;${ANIDECK_ANDROID_BUILD_TOOLS}"
    "ndk;${ANIDECK_ANDROID_NDK}"
    "emulator"
    "$ANIDECK_ANDROID_SYSTEM_IMAGE"
  )
  sdkman="$(android_sdkmanager_path)"
  echo "android-setup: instalando pacotes SDK: ${packages[*]}"
  "$sdkman" --sdk_root="$ANDROID_HOME" --install "${packages[@]}"
}

ensure_rust_targets() {
  local installed target
  if ! command -v rustup >/dev/null 2>&1; then
    echo "android-setup: rustup ausente no PATH (esperado ~/.cargo/bin); instale rustup e rode de novo" >&2
    exit 1
  fi
  installed="$(rustup target list --installed)"
  for target in "${ANIDECK_ANDROID_RUST_TARGETS[@]}"; do
    if printf '%s\n' "$installed" | grep -qx "$target"; then
      echo "rust target: $target já instalado"
    else
      echo "rust target: instalando $target"
      rustup target add "$target"
    fi
  done
}

cmd_status() {
  local sdkman avd_dir image_dir jdk java_major pid pidfile
  sdkman="$(android_sdkmanager_path)"
  avd_dir="$(android_avd_dir)"
  image_dir="$(system_image_dir)"
  echo "arch:        $(uname -m)"
  if android_is_kvm_available; then
    echo "kvm:         available (/dev/kvm)"
  else
    echo "kvm:         unavailable (emulator will use TCG, -accel off)"
  fi
  echo "ANDROID_HOME: $ANDROID_HOME"
  if [ -x "$sdkman" ]; then
    echo "cmdline-tools: $(prop_value "$ANDROID_HOME/cmdline-tools/latest/source.properties" Pkg.Revision) ($ANDROID_HOME/cmdline-tools/latest)"
  else
    echo "cmdline-tools: not installed (run: $0 install)"
  fi
  echo "platform-tools: $(prop_value "$ANDROID_HOME/platform-tools/source.properties" Pkg.Revision) $( [ -x "$ANDROID_HOME/platform-tools/adb" ] && echo "$ANDROID_HOME/platform-tools/adb" || echo "(adb: $(command -v adb 2>/dev/null || echo missing))")"
  echo "platforms:   $(ls "$ANDROID_HOME/platforms" 2>/dev/null | tr '\n' ' ' | sed 's/ $//' || true; [ -d "$ANDROID_HOME/platforms" ] || echo none)"
  echo "build-tools: $(ls "$ANDROID_HOME/build-tools" 2>/dev/null | tr '\n' ' ' | sed 's/ $//' || true; [ -d "$ANDROID_HOME/build-tools" ] || echo none)"
  echo "ndk:         $(ls "$ANDROID_HOME/ndk" 2>/dev/null | tr '\n' ' ' | sed 's/ $//' || true; [ -d "$ANDROID_HOME/ndk" ] || echo none)"
  echo "emulator:    $(prop_value "$ANDROID_HOME/emulator/source.properties" Pkg.Revision) $( [ -x "$(android_emulator_path)" ] || echo '(missing)')"
  if [ -d "$image_dir" ]; then
    echo "system-image: $ANIDECK_ANDROID_SYSTEM_IMAGE (installed)"
  else
    echo "system-image: $ANIDECK_ANDROID_SYSTEM_IMAGE (missing)"
  fi
  jdk="$(android_find_jdk 2>/dev/null || true)"
  if [ -n "$jdk" ]; then
    echo "jdk:         $jdk ($("$jdk/bin/java" -version 2>&1 | head -n 1))"
  else
    echo "jdk:         no JDK 17-21 found (run: $0 jdk)"
    if command -v java >/dev/null 2>&1; then
      echo "             system java: $(command -v java) ($(java -version 2>&1 | head -n 1))"
    fi
  fi
  if command -v rustup >/dev/null 2>&1; then
    echo "rustup:      $(command -v rustup)"
    echo "rust android targets: $(rustup target list --installed 2>/dev/null | grep -E 'linux-android' | tr '\n' ' ' | sed 's/ $//' || true)"
  else
    echo "rustup:      not found (expected ~/.cargo/bin)"
  fi
  echo "avd:         $ANIDECK_ANDROID_AVD $( [ -d "$avd_dir/$ANIDECK_ANDROID_AVD.avd" ] && echo '(exists)' || echo '(missing; run: '"$0"' avd-create)')"
  echo "avd dir:     $avd_dir"
  pidfile="$ANIDECK_ANDROID_STATE/emulator-${ANIDECK_ANDROID_EMULATOR_PORT}.pid"
  if [ -f "$pidfile" ]; then
    pid="$(cat "$pidfile" 2>/dev/null || true)"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      echo "emulator pid: $pid running (port ${ANIDECK_ANDROID_EMULATOR_PORT})"
    else
      echo "emulator pid: stale pidfile $pidfile"
    fi
  else
    echo "emulator pid: none"
  fi
  echo "targets:     ANIDECK_ANDROID_TARGETS=$ANIDECK_ANDROID_TARGETS"
}

cmd_install() {
  install_jdk
  android_apply_env
  ensure_java_tools
  ensure_cmdline_tools
  accept_licenses
  install_sdk_packages
  ensure_rust_targets
  echo "android-setup: install concluído; rode '$0 status' para conferir"
}

cmd_avd_create() {
  local avdmanager avd_dir device_args=()
  ensure_java_tools
  android_apply_env
  ensure_cmdline_tools
  avdmanager="$(android_avdmanager_path)"
  avd_dir="$(android_avd_dir)"
  if [ ! -d "$(system_image_dir)" ]; then
    echo "android-setup: system image ausente ($ANIDECK_ANDROID_SYSTEM_IMAGE); rode '$0 install'" >&2
    exit 1
  fi
  if [ -d "$avd_dir/$ANIDECK_ANDROID_AVD.avd" ] && [ "${ANIDECK_AVD_RECREATE:-0}" != "1" ]; then
    echo "avd: $ANIDECK_ANDROID_AVD já existe em $avd_dir (use ANIDECK_AVD_RECREATE=1 para recriar)"
    return 0
  fi
  if "$avdmanager" list device -c 2>/dev/null | grep -qx "$ANIDECK_ANDROID_DEVICE"; then
    device_args=(-d "$ANIDECK_ANDROID_DEVICE")
  fi
  echo "avd: criando $ANIDECK_ANDROID_AVD (image=$ANIDECK_ANDROID_SYSTEM_IMAGE device=${ANIDECK_ANDROID_DEVICE})"
  echo "no" | "$avdmanager" create avd -n "$ANIDECK_ANDROID_AVD" \
    -k "$ANIDECK_ANDROID_SYSTEM_IMAGE" "${device_args[@]}" --force
  [ -d "$avd_dir/$ANIDECK_ANDROID_AVD.avd" ] || {
    echo "android-setup: AVD não foi criado em $avd_dir/$ANIDECK_ANDROID_AVD.avd" >&2
    exit 1
  }
  echo "avd: criado $ANIDECK_ANDROID_AVD em $avd_dir"
}

emulator_serial() {
  echo "emulator-${ANIDECK_ANDROID_EMULATOR_PORT}"
}

cmd_emulator_start() {
  local emulator adb serial pidfile log pid existing port serial_boot
  emulator="$(android_emulator_path)"
  adb="$(android_adb_path)"
  if [ ! -x "$emulator" ]; then
    echo "android-setup: emulator ausente em $emulator; rode '$0 install'" >&2
    exit 1
  fi
  if [ ! -x "$adb" ]; then
    echo "android-setup: adb ausente em $adb; rode '$0 install'" >&2
    exit 1
  fi
  if [ ! -d "$(android_avd_dir)/$ANIDECK_ANDROID_AVD.avd" ]; then
    echo "android-setup: AVD $ANIDECK_ANDROID_AVD ausente; rode '$0 avd-create'" >&2
    exit 1
  fi
  mkdir -p "$ANIDECK_ANDROID_STATE"
  serial="$(emulator_serial)"
  pidfile="$ANIDECK_ANDROID_STATE/emulator-${ANIDECK_ANDROID_EMULATOR_PORT}.pid"
  log="$ANIDECK_ANDROID_STATE/emulator-${ANIDECK_ANDROID_EMULATOR_PORT}.log"
  if [ -f "$pidfile" ]; then
    pid="$(cat "$pidfile" 2>/dev/null || true)"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      echo "emulator: já rodando serial=$serial pid=$pid log=$log"
      return 0
    fi
    rm -f "$pidfile"
  fi
  existing="$("$adb" devices 2>/dev/null | awk -v s="$serial" 'NR > 1 && $1 == s && $2 == "device" { print $1; exit }')"
  if [ -n "$existing" ]; then
    echo "emulator: serial $serial já está ativo (iniciado fora deste script)"
    return 0
  fi
  local args=(-avd "$ANIDECK_ANDROID_AVD" -port "$ANIDECK_ANDROID_EMULATOR_PORT"
    -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect -no-metrics)
  if android_is_kvm_available; then
    echo "emulator: KVM disponível; usando aceleração"
  else
    args+=(-accel off)
    # Emulator 37+ refuses software TCG unless this opt-in is set (no KVM on this host).
    export ANDROID_I_WANT_MY_TCG=yes
    echo "emulator: KVM ausente; usando TCG (-accel off, ANDROID_I_WANT_MY_TCG=yes; boot lento)"
  fi
  echo "emulator: iniciando $ANIDECK_ANDROID_AVD headless (log=$log)"
  nohup "$emulator" "${args[@]}" >"$log" 2>&1 &
  pid=$!
  echo "$pid" >"$pidfile"
  local started=$SECONDS
  while :; do
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "android-setup: emulator encerrou antes do boot; últimas linhas de $log:" >&2
      tail -n 30 "$log" >&2 || true
      rm -f "$pidfile"
      exit 1
    fi
    serial_boot="$("$adb" -s "$serial" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true)"
    if [ "$serial_boot" = "1" ]; then
      break
    fi
    if [ $((SECONDS - started)) -ge "$ANIDECK_ANDROID_BOOT_TIMEOUT" ]; then
      echo "android-setup: timeout de ${ANIDECK_ANDROID_BOOT_TIMEOUT}s esperando boot; últimas linhas de $log:" >&2
      tail -n 30 "$log" >&2 || true
      "$adb" -s "$serial" emu kill >/dev/null 2>&1 || true
      kill "$pid" 2>/dev/null || true
      rm -f "$pidfile"
      exit 1
    fi
    sleep 5
  done
  echo "emulator: rodando serial=$serial pid=$pid boot=$((SECONDS - started))s log=$log"
}

cmd_emulator_stop() {
  local adb serial pidfile pid i
  adb="$(android_adb_path)"
  serial="$(emulator_serial)"
  pidfile="$ANIDECK_ANDROID_STATE/emulator-${ANIDECK_ANDROID_EMULATOR_PORT}.pid"
  if [ -x "$adb" ]; then
    "$adb" -s "$serial" emu kill >/dev/null 2>&1 || true
  fi
  if [ -f "$pidfile" ]; then
    pid="$(cat "$pidfile" 2>/dev/null || true)"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      for i in $(seq 1 20); do
        kill -0 "$pid" 2>/dev/null || break
        sleep 1
      done
      if kill -0 "$pid" 2>/dev/null; then
        kill "$pid" 2>/dev/null || true
      fi
    fi
    rm -f "$pidfile"
  fi
  echo "emulator: stop enviado para $serial; confira com '$0 status'"
}

cmd="${1:-status}"
case "$cmd" in
  status) cmd_status ;;
  install) cmd_install ;;
  jdk) install_jdk ;;
  rust) ensure_rust_targets ;;
  avd-create) cmd_avd_create ;;
  emulator-start) cmd_emulator_start ;;
  emulator-stop) cmd_emulator_stop ;;
  help|-h|--help)
    cat <<EOF
usage: $0 {status|install|jdk|rust|avd-create|emulator-start|emulator-stop}

  status           local only: SDK/JDK/Rust/KVM/AVD state (default)
  install          idempotent: cmdline-tools, licenses, packages, JDK 17-21, Rust targets
  jdk              ensure a JDK 17-21 (system or local Temurin 17, no sudo)
  rust             install the Rust Android targets (rustup target add)
  avd-create       create the headless test AVD ($ANIDECK_ANDROID_AVD)
  emulator-start   start the AVD headless (-no-accel when no KVM, swiftshader GPU) and wait boot
  emulator-stop    stop the AVD started by emulator-start
EOF
    ;;
  *)
    echo "android-setup: subcomando desconhecido: $cmd" >&2
    echo "usage: $0 {status|install|jdk|rust|avd-create|emulator-start|emulator-stop}" >&2
    exit 1
    ;;
esac
