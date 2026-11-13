#!/usr/bin/env bash
# anime-tracker webOS package: build the .ipk and (for the user, later) install it.
#
# #############################################################################
# #  WARNING — `device` and `deploy` talk to the TV.                          #
# #  Only the human operator runs them, from a machine where the TV is on and #
# #  Dev Mode is enabled. `toolchain`, `package` and `status` are local-only  #
# #  and never open a socket to the TV.                                       #
# #############################################################################
#
# Two ares quirks this script works around, both measured on the TV (webOS 2026):
#   1. ares-cli 2.4 crashes on Node >= 22 ("isDate is not a function"), so the
#      toolchain pins its own Node 20 under webos/.toolchain/node.
#   2. ares-install wipes /media/developer/temp before pushing the ipk, but on
#      Dev Mode the `prisoner` user cannot recreate that directory (its parent is
#      root-owned). The patch below makes the wipe conditional.
#
# Usage: ./webos/install.sh {toolchain|device <tv-ip> [passphrase]|package|deploy|status}
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(dirname "$APP_DIR")"
TOOLCHAIN="$APP_DIR/.toolchain"
DIST="$APP_DIR/dist"
ARES="$TOOLCHAIN/node_modules/@webosose/ares-cli"
NODE_VERSION="v20.19.5"
ARES_VERSION="2.4.0"
DEVICE="${DEVICE:-tv}"
APP_ID="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["id"])' "$APP_DIR/appinfo.json")"

ensure_toolchain() {
  if [ ! -x "$TOOLCHAIN/node/bin/node" ]; then
    echo "fetching node $NODE_VERSION"
    mkdir -p "$TOOLCHAIN/node"
    curl -fsSL -o "$TOOLCHAIN/node.tar.xz" \
      "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-linux-x64.tar.xz"
    tar -xJf "$TOOLCHAIN/node.tar.xz" -C "$TOOLCHAIN/node" --strip-components=1
    rm -f "$TOOLCHAIN/node.tar.xz"
  fi
  export PATH="$TOOLCHAIN/node/bin:$PATH"

  if [ ! -d "$ARES" ]; then
    echo "installing ares-cli $ARES_VERSION"
    npm install --prefix "$TOOLCHAIN" --no-audit --no-fund "@webosose/ares-cli@$ARES_VERSION"
  fi

  # quirk 2: never wipe the Dev Mode temp dir the CLI cannot recreate.
  sed -i 's/"changeTempDir": true/"changeTempDir": false/' "$ARES/files/conf/config.json"
  sed -i 's/"changeTempDir" : true/"changeTempDir" : false/' "$ARES/files/conf-base/profile/config-ose.json"
  if ! grep -q 'config.changeTempDir' "$ARES/lib/install.js"; then
    python3 - "$ARES/lib/install.js" <<'PY'
import sys
path = sys.argv[1]
old = ("                    let cmd = '/bin/rm -rf ' + config.tempDirForIpk"
       " + ' && /bin/mkdir -p ' + config.tempDirForIpk;")
new = ("                    let cmd = config.changeTempDir\n"
       "                        ? '/bin/rm -rf ' + config.tempDirForIpk"
       " + ' && /bin/mkdir -p ' + config.tempDirForIpk\n"
       "                        : '/bin/mkdir -p ' + config.tempDirForIpk;")
src = open(path).read()
if old not in src:
    sys.exit("ares-cli install.js shape changed: patch the temp-dir wipe by hand")
open(path, "w").write(src.replace(old, new))
PY
  fi
}

ares() {
  ensure_toolchain
  local tool="ares-$1"; shift
  if command -v "$tool" >/dev/null 2>&1; then
    "$tool" "$@"
  else
    "$TOOLCHAIN/node_modules/.bin/$tool" "$@"
  fi
}

# Files that belong in the package: everything in webos/ except the toolchain,
# the build output and this script's own furniture. Copying into a staging dir
# instead of relying on ares-package excludes keeps a 300 MB toolchain from
# ending up inside the .ipk.
stage_app() {
  local stage="$1"
  python3 - "$APP_DIR" "$stage" <<'PY'
import os, shutil, sys
src, dst = sys.argv[1], sys.argv[2]
skip_dirs = {".toolchain", "dist", "node_modules", ".git"}
skip_files = {"install.sh", "README.md", ".gitignore"}
for name in sorted(os.listdir(src)):
    path = os.path.join(src, name)
    if name in skip_dirs:
        continue
    if os.path.isfile(path) and (name in skip_files or name.startswith(".")):
        continue
    if os.path.isdir(path):
        shutil.copytree(path, os.path.join(dst, name))
    else:
        shutil.copy2(path, os.path.join(dst, name))
PY
}

build_ipk() {
  rm -rf "$DIST"
  mkdir -p "$DIST/.stage"
  stage_app "$DIST/.stage"
  ares package "$DIST/.stage" -o "$DIST" >/dev/null
  rm -rf "$DIST/.stage"
  local ipk
  ipk="$(find "$DIST" -maxdepth 1 -name '*.ipk' -print -quit)"
  [ -n "$ipk" ] || { echo "no .ipk produced" >&2; exit 1; }
  echo "$ipk"
}

cmd="${1:-status}"
case "$cmd" in
  toolchain)
    ensure_toolchain
    echo "node: $("$TOOLCHAIN/node/bin/node" -v) ($NODE_VERSION pinned)"
    echo "ares-cli: $(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$ARES/package.json")"
    ;;

  package)
    ipk="$(build_ipk)"
    echo "ipk: $ipk"
    echo "size: $(wc -c <"$ipk") bytes"
    ;;

  device)
    # Touches the TV: registers the Dev Mode host under the alias $DEVICE.
    ip="${2:-}"
    pass="${3:-}"
    [ -n "$ip" ] || { echo "usage: $0 device <tv-ip> [devmode-passphrase]" >&2; exit 1; }
    echo "WARNING: registering a device talks to the TV at $ip:9922."
    ensure_toolchain
    ares setup-device -m "$DEVICE" \
      -i "{'host':'$ip','port':'9922','username':'prisoner','passphrase':'$pass'}" 2>/dev/null ||
      ares setup-device -a "$DEVICE" \
        -i "{'name':'$DEVICE','host':'$ip','port':'9922','username':'prisoner','passphrase':'$pass'}"
    ares setup-device -l
    ;;

  deploy)
    # Touches the TV: installs the ipk and launches the app.
    echo "WARNING: deploy installs $APP_ID on the TV ($DEVICE) and launches it."
    ipk="$(build_ipk)"
    ares install -d "$DEVICE" "$ipk"
    ares launch -d "$DEVICE" "$APP_ID"
    ;;

  status)
    # Local only: never contacts the TV.
    echo "app id:   $APP_ID"
    echo "server:   $(python3 -c 'import re,sys; print(re.search(r"ANIME_TRACKER_SERVER\s*=\s*[\"\x27]([^\"\x27]+)[\"\x27]", open(sys.argv[1]).read()).group(1))' "$APP_DIR/config.js")"
    echo "route:    $(python3 -c 'import re,sys; print(re.search(r"ANIME_TRACKER_TV_ROUTE\s*=\s*[\"\x27]([^\"\x27]+)[\"\x27]", open(sys.argv[1]).read()).group(1))' "$APP_DIR/config.js")"
    if [ -x "$TOOLCHAIN/node/bin/node" ]; then
      echo "node:     $("$TOOLCHAIN/node/bin/node" -v) ($TOOLCHAIN/node)"
    else
      echo "node:     not installed (run: $0 toolchain)"
    fi
    if [ -d "$ARES" ]; then
      echo "ares-cli: $(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$ARES/package.json")"
    else
      echo "ares-cli: not installed (run: $0 toolchain)"
    fi
    ipk="$(find "$DIST" -maxdepth 1 -name '*.ipk' -print -quit 2>/dev/null || true)"
    if [ -n "$ipk" ]; then
      echo "package:  $ipk ($(wc -c <"$ipk") bytes)"
      # An .ipk is a Debian ar archive (debian-binary + control.tar.gz +
      # data.tar.gz), not a zip, so `unzip -l` does not apply.
      ar p "$ipk" data.tar.gz | tar -tzf -
    else
      echo "package:  none (run: $0 package)"
    fi
    ;;

  *)
    echo "usage: $0 {toolchain|device <tv-ip> [passphrase]|package|deploy|status}" >&2
    exit 1
    ;;
esac
