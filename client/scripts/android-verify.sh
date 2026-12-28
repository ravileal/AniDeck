#!/usr/bin/env bash
# Reproducible verification gate for the AniDeck Android launcher icons and local-network patch
# (spec 78). Regression proof: fails on the 0.1.1 APK (white adaptive background, no runtime
# request) and passes on 0.1.3+.
#
# Usage:
#   client/scripts/android-verify.sh                 # verify gen/android generated resources
#   client/scripts/android-verify.sh /path/to.apk    # verify an APK artifact
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=android-env.sh
source "$here/android-env.sh"
android_apply_env

CLIENT_DIR="$(cd "$here/.." && pwd)"
REPO_ROOT="$(cd "$CLIENT_DIR/.." && pwd)"
SOURCE="${ANIDECK_ICON_SOURCE:-$REPO_ROOT/apps/web/public/brand/app-icon-512.png}"
GEN_RES="$CLIENT_DIR/src-tauri/gen/android/app/src/main/res"
GEN_MANIFEST="$CLIENT_DIR/src-tauri/gen/android/app/src/main/AndroidManifest.xml"
EXPECTED_URL="http://anideck.ravipc-cachy.local/"
EXPECTED_BG="0B1422"

fail() {
  echo "android-verify: FAIL: $*" >&2
  exit 1
}

ok() {
  echo "android-verify: $*"
}

aapt2_bin() {
  local candidate
  for candidate in \
    "$ANDROID_HOME/build-tools/${ANIDECK_ANDROID_BUILD_TOOLS}/aapt2" \
    "$ANDROID_HOME/build-tools/37.0.0/aapt2" \
    "$ANDROID_HOME/build-tools/36.1.0/aapt2"; do
    if [ -x "$candidate" ]; then
      echo "$candidate"
      return 0
    fi
  done
  command -v aapt2 2>/dev/null || return 1
}

verify_generated() {
  [ -d "$GEN_RES" ] || fail "gen/android ausente em $GEN_RES; rode 'client/scripts/android-build.sh init' primeiro"
  [ -f "$GEN_MANIFEST" ] || fail "manifest ausente em $GEN_MANIFEST"
  [ -f "$SOURCE" ] || fail "arte oficial ausente em $SOURCE"
  command -v magick >/dev/null 2>&1 || fail "magick ausente"

  local source_bg
  source_bg="$(magick "$SOURCE" -format '%[hex:p{0,0}]' info: | cut -c1-6 | tr 'a-f' 'A-F')"
  [ "$source_bg" = "$EXPECTED_BG" ] || fail "cor do canto da arte $source_bg != $EXPECTED_BG"
  grep -q ">#$EXPECTED_BG<" "$GEN_RES/values/ic_launcher_background.xml" ||
    fail "values/ic_launcher_background.xml não contém #$EXPECTED_BG"
  local xml
  for xml in "$GEN_RES/mipmap-anydpi-v26/ic_launcher.xml" \
    "$GEN_RES/mipmap-anydpi-v26/ic_launcher_round.xml"; do
    [ -f "$xml" ] || fail "XML adaptativo ausente: $xml"
    grep -q '@color/ic_launcher_background' "$xml" || fail "$xml sem background adaptativo"
    grep -q '@mipmap/ic_launcher_foreground' "$xml" || fail "$xml sem foreground adaptativo"
    grep -q 'adaptive-icon' "$xml" || fail "$xml não é adaptive-icon"
  done
  local density
  for density in mdpi hdpi xhdpi xxhdpi xxxhdpi; do
    local name
    for name in ic_launcher.png ic_launcher_round.png ic_launcher_foreground.png; do
      [ -s "$GEN_RES/mipmap-$density/$name" ] ||
        fail "PNG ausente: mipmap-$density/$name"
    done
  done
  grep -q 'android.permission.ACCESS_LOCAL_NETWORK' "$GEN_MANIFEST" ||
    fail "manifest sem ACCESS_LOCAL_NETWORK"
  grep -q 'android:roundIcon="@mipmap/ic_launcher_round"' "$GEN_MANIFEST" ||
    fail "manifest sem roundIcon"

  local template
  template="$CLIENT_DIR/android/MainActivity.kt.template"
  [ -f "$template" ] || fail "template MainActivity ausente"
  local marker
  for marker in \
    'ACCESS_LOCAL_NETWORK' \
    'requestPermissions(' \
    'onWebViewCreate' \
    'retryWebViewLoad' \
    'loadUrl(' \
    'getPermissionInfo' \
    'Build.VERSION.SDK_INT' \
    'showLocalNetworkPermissionDialog' \
    'requestLocalNetworkPermissionIfNeeded' \
    'installFullscreenChromeClient' \
    'FullscreenChromeClient' \
    'onShowCustomView' \
    'requestedOrientation' \
    'onHideCustomView' \
    'enterFullscreen' \
    'exitFullscreen' \
    'installFullscreenBackNavigation' \
    'WindowInsetsControllerCompat' \
    'BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE' \
    'onPermissionRequest' \
    'onShowFileChooser' \
    'onConsoleMessage' \
    'onReceivedTitle' \
    'webView.post'; do
    grep -qF "$marker" "$template" || fail "template sem $marker"
  done
  bash "$here/android-patch.sh" --check >/dev/null ||
    fail "gen/android diverge do template/manifest patcheado (rode android-patch.sh --android)"
  ok "gen/android PASS (fundo #$EXPECTED_BG, adaptive/round, manifest, template e MainActivity instalada)"
}

verify_apk() {
  local apk="$1" aapt2 dexstrings
  [ -f "$apk" ] || fail "APK não encontrado: $apk"
  aapt2="$(aapt2_bin)" || fail "aapt2 ausente"
  verify_tmp="$(mktemp -d "${TMPDIR:-/tmp}/anideck-android-verify.XXXXXX")"
  tmp="$verify_tmp"
  trap 'rm -rf "$verify_tmp"' EXIT

  local errors=()
  check_fail() {
    errors+=("$1")
    echo "android-verify: FAIL: $1" >&2
  }
  check_grep() {
    local pattern="$1" file="$2" message="$3"
    grep -q -- "$pattern" "$file" || check_fail "$message"
  }

  local badging resources manifest_xml
  badging="$tmp/badging.txt"
  resources="$tmp/resources.txt"
  manifest_xml="$tmp/manifest.xml"
  "$aapt2" dump badging "$apk" >"$badging"
  "$aapt2" dump resources "$apk" >"$resources"
  "$aapt2" dump xmltree "$apk" --file AndroidManifest.xml >"$manifest_xml"

  check_grep "uses-permission: name='android.permission.ACCESS_LOCAL_NETWORK'" "$badging" \
    "APK sem uses-permission ACCESS_LOCAL_NETWORK"
  check_grep "versionName='0.1.6'" "$badging" "APK não é versão 0.1.6"
  check_grep "targetSdkVersion:'37'" "$badging" "APK sem targetSdk 37"
  check_grep 'usesCleartextTraffic(0x010104ec)=true' "$manifest_xml" \
    "APK debug sem usesCleartextTraffic=true"
  check_grep 'roundIcon(0x0101052c)=@0x7f' "$manifest_xml" \
    "manifest do APK sem android:roundIcon"
  check_grep 'application-icon-[0-9]*:.res/mipmap-anydpi-v26/ic_launcher.xml' "$badging" \
    "APK não usa ic_launcher.xml adaptativo como application-icon"
  check_grep 'native-code: .arm64-v8a. .x86_64.' "$badging" \
    "APK sem as duas ABIs arm64-v8a e x86_64"

  if ! grep -A2 'resource 0x[0-9a-f]* color/ic_launcher_background' "$resources" |
    grep -q "#ff${EXPECTED_BG,,}"; then
    check_fail "color/ic_launcher_background do APK não é #ff${EXPECTED_BG,,}"
  fi
  local bg_id fg_id
  bg_id="$(awk '$1 == "resource" && $3 == "color/ic_launcher_background" { print $2; exit }' "$resources")"
  fg_id="$(awk '$1 == "resource" && $3 == "mipmap/ic_launcher_foreground" { print $2; exit }' "$resources")"
  [ -n "$bg_id" ] || check_fail "APK sem color/ic_launcher_background"
  [ -n "$fg_id" ] || check_fail "APK sem mipmap/ic_launcher_foreground"

  local xml
  for xml in ic_launcher.xml ic_launcher_round.xml; do
    if "$aapt2" dump xmltree "$apk" --file "res/mipmap-anydpi-v26/$xml" >"$tmp/$xml"; then
      check_grep 'E: adaptive-icon' "$tmp/$xml" "$xml não é adaptive-icon"
      if [ -n "$bg_id" ]; then
        check_grep "@$bg_id" "$tmp/$xml" "$xml sem background adaptativo"
      fi
      if [ -n "$fg_id" ]; then
        check_grep "@$fg_id" "$tmp/$xml" "$xml sem foreground adaptativo"
      fi
    else
      check_fail "APK sem res/mipmap-anydpi-v26/$xml"
    fi
  done

  dexstrings="$tmp/dexstrings.txt"
  if ! unzip -Z1 "$apk" | grep -E '^classes[0-9]*\.dex$' >"$tmp/dexlist.txt"; then
    check_fail "APK sem classes.dex"
  else
    : >"$dexstrings"
    while IFS= read -r dex; do
      unzip -p "$apk" "$dex" | strings >>"$dexstrings"
    done <"$tmp/dexlist.txt"
    local marker
    for marker in \
      'android.permission.ACCESS_LOCAL_NETWORK' \
      'requestPermissions' \
      'onWebViewCreate' \
      'retryWebViewLoad' \
      'showLocalNetworkPermissionDialog' \
      'requestLocalNetworkPermissionIfNeeded' \
      'loadUrl' \
      'AniDeck precisa acessar a rede local' \
      'installFullscreenChromeClient' \
      'FullscreenChromeClient' \
      'onShowCustomView' \
      'onHideCustomView' \
      'enterFullscreen' \
      'exitFullscreen' \
      'requestedOrientation' \
      'BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE'; do
      grep -qF -- "$marker" "$dexstrings" ||
        check_fail "dex do APK sem o marcador runtime '$marker'"
    done
  fi

  local abi lib out
  for abi in arm64-v8a x86_64; do
    lib="lib/$abi/libanideck_lib.so"
    out="$tmp/lib-$abi.so"
    if unzip -p "$apk" "$lib" >"$out"; then
      grep -qF -- "ANIDECK_URL$EXPECTED_URL" "$out" ||
        check_fail "$lib sem URL embutida $EXPECTED_URL"
    else
      check_fail "APK sem $lib"
    fi
  done

  if [ "${#errors[@]}" -ne 0 ]; then
    echo "android-verify: FAIL: ${#errors[@]} falha(s) no APK $apk" >&2
    exit 1
  fi
  ok "APK PASS (0.1.6, ACCESS_LOCAL_NETWORK+fluxo runtime no dex, icon #$EXPECTED_BG + round, URL embutida)"
}

if [ "$#" -ge 1 ] && [ -n "$1" ]; then
  verify_apk "$1"
else
  verify_generated
fi
