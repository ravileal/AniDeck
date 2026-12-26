#!/usr/bin/env bash
# Build the Linux client (deb + AppImage) with a minimal, self-contained GStreamer plugin set
# in the AppImage (spec 75). Tauri's official AppImage GStreamer plugin
# (bundle.linux.appimage.bundleMediaFramework) copies every plugin from the host by default;
# this wrapper stages only client/scripts/gstreamer-plugins.list + gst-plugin-scanner in a cache
# directory outside the repo and points GSTREAMER_PLUGINS_DIR/GSTREAMER_HELPERS_DIR at it.
#
# Usage: bash scripts/build-linux.sh [extra tauri build args, e.g. --bundles appimage]
# Env:   ANIDECK_GST_STAGE   staging dir (default: ${XDG_CACHE_HOME:-$HOME/.cache}/anideck-gstreamer-bundle)
#        ANIDECK_GST_PLUGINS_DIR   host plugin dir override (default: /usr/lib/gstreamer-1.0 or multiarch)
#        ANIDECK_GST_HELPERS_DIR   host helper dir override (default: scanner/helper location)
set -euo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)
manifest="$here/scripts/gstreamer-plugins.list"
stage="${ANIDECK_GST_STAGE:-${XDG_CACHE_HOME:-$HOME/.cache}/anideck-gstreamer-bundle}"

if [ ! -f "$manifest" ]; then
  echo "build-linux: lista de plugins ausente: $manifest" >&2
  exit 1
fi
if [ ! -x "$here/node_modules/.bin/tauri" ]; then
  echo "build-linux: rode 'cd client && npm ci' antes (falta node_modules/.bin/tauri)" >&2
  exit 1
fi
if ! command -v cargo >/dev/null 2>&1 && [ -x "$HOME/.cargo/bin/cargo" ]; then
  export PATH="$HOME/.cargo/bin:$PATH"
fi
if ! command -v cargo >/dev/null 2>&1; then
  echo "build-linux: cargo não encontrado no PATH nem em ~/.cargo/bin" >&2
  exit 1
fi
if ! command -v patchelf >/dev/null 2>&1; then
  echo "build-linux: patchelf ausente (exigido pelo plugin GStreamer do Tauri)" >&2
  echo "  Arch/CachyOS: sudo pacman -S patchelf | Debian/Ubuntu: sudo apt install patchelf" >&2
  exit 1
fi

arch=$(uname -m)
host_plugins="${ANIDECK_GST_PLUGINS_DIR:-}"
if [ -z "$host_plugins" ]; then
  for d in "/usr/lib/${arch}-linux-gnu/gstreamer-1.0" "/usr/lib/gstreamer-1.0"; do
    if [ -d "$d" ]; then host_plugins="$d"; break; fi
  done
fi

host_helpers="${ANIDECK_GST_HELPERS_DIR:-}"
if [ -z "$host_helpers" ]; then
  for d in "/usr/lib/${arch}-linux-gnu/gstreamer1.0/gstreamer-1.0" "/usr/lib/gstreamer1.0/gstreamer-1.0" "/usr/lib/gstreamer-1.0"; do
    if [ -f "$d/gst-plugin-scanner" ]; then host_helpers="$d"; break; fi
  done
fi

if [ -z "$host_plugins" ] || [ ! -d "$host_plugins" ]; then
  echo "build-linux: diretório de plugins GStreamer do host não encontrado (${host_plugins:-nenhum})" >&2
  echo "  Arch/CachyOS: sudo pacman -S gstreamer gst-plugins-base gst-plugins-good gst-plugins-bad gst-plugins-ugly gst-libav" >&2
  echo "  Debian/Ubuntu: sudo apt install gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-plugins-ugly gstreamer1.0-libav" >&2
  exit 1
fi
if [ -z "$host_helpers" ] || [ ! -f "$host_helpers/gst-plugin-scanner" ]; then
  echo "build-linux: gst-plugin-scanner do host não encontrado (${host_helpers:-nenhum})" >&2
  exit 1
fi

rm -rf "$stage"
mkdir -p "$stage/plugins" "$stage/helpers"

missing=()
count=0
while IFS= read -r line || [ -n "$line" ]; do
  line="${line%%#*}"
  line="$(printf '%s' "$line" | tr -d '[:space:]')"
  [ -n "$line" ] || continue
  count=$((count + 1))
  if [ -f "$host_plugins/$line" ]; then
    cp "$host_plugins/$line" "$stage/plugins/$line"
  else
    missing+=("$line")
  fi
done < "$manifest"

if [ "${#missing[@]}" -gt 0 ]; then
  echo "build-linux: plugins GStreamer ausentes no host ($host_plugins): ${missing[*]}" >&2
  echo "  Arch/CachyOS: sudo pacman -S gstreamer gst-plugins-base gst-plugins-good gst-plugins-bad gst-plugins-ugly gst-libav" >&2
  echo "  Debian/Ubuntu: sudo apt install gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-plugins-ugly gstreamer1.0-libav" >&2
  exit 1
fi

for helper in gst-plugin-scanner gst-ptp-helper; do
  if [ -f "$host_helpers/$helper" ]; then
    cp "$host_helpers/$helper" "$stage/helpers/$helper"
  fi
done

plugins_bytes=$(find "$stage/plugins" -type f -printf '%s\n' | awk '{s+=$1} END {print s+0}')
helpers_bytes=$(find "$stage/helpers" -type f -printf '%s\n' | awk '{s+=$1} END {print s+0}')
echo "build-linux: staging $count plugins (${plugins_bytes} bytes) + helpers (${helpers_bytes} bytes) em $stage"
echo "build-linux: plugins_host=$host_plugins helpers_host=$host_helpers"

export GSTREAMER_PLUGINS_DIR="$stage/plugins"
export GSTREAMER_HELPERS_DIR="$stage/helpers"
unset GSTREAMER_VERSION || true

cd "$here"
exec ./node_modules/.bin/tauri build "$@"
