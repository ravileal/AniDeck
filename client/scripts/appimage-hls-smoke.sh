#!/usr/bin/env bash
# HLS/MSE smoke for the AniDeck AppImage (spec 75): proves the AppImage is self-contained for
# HLS fMP4 playback (H.264/AAC) without host GStreamer plugins.
#
# It generates a local HLS fMP4 stream with ffmpeg, serves a probe page, runs the AppImage under
# xvfb-run with the host GStreamer plugins neutralized, and asserts the page's POSTed report:
# MediaSource.isTypeSupported for avc1.42E01E / avc1.64001f / mp4a.40.2, Hls.isSupported (same
# predicate as hls.js 1.7.4) and real MSE playback (currentTime advances, readyState >= 2).
#
# Host plugin neutralization:
#   - env vars point every GStreamer plugin/scanner variable at /nonexistent (the AppImage's
#     AppRun hook overwrites them with the embedded AppDir paths);
#   - when unprivileged user namespaces are available (`unshare -rm true`), `unshare -rm` mounts an
#     empty tmpfs over each existing host plugin directory inside the child mount namespace, so
#     host plugins are invisible. The report logs `hide_host=1 (unshare -rm ativo)` or
#     `hide_host=0 (unshare -rm indisponível; somente env)`.
#   Set ANIDECK_HLS_NEUTRALIZE=0 to run against host plugins (raw binary / .deb comparison).
#
# Usage:
#   ANIDECK_APPIMAGE=client/dist/AniDeck_0.1.1_amd64.AppImage bash client/scripts/appimage-hls-smoke.sh
#   ANIDECK_BIN=client/dist/anideck-desktop ANIDECK_HLS_NEUTRALIZE=0 bash client/scripts/appimage-hls-smoke.sh
#   HLS_SMOKE_OUT=/tmp/opencode/hls-smoke bash client/scripts/appimage-hls-smoke.sh
set -euo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)
neutralize="${ANIDECK_HLS_NEUTRALIZE:-1}"
target_kind="appimage"
target="${ANIDECK_APPIMAGE:-}"
if [ -z "$target" ] && [ -n "${ANIDECK_BIN:-}" ]; then
  target="$ANIDECK_BIN"
  target_kind="bin"
fi
if [ -z "$target" ]; then
  for cand in \
    "$here/dist/AniDeck_0.1.1_amd64.AppImage" \
    /var/tmp/cargo-target/release/bundle/appimage/AniDeck_0.1.1_amd64.AppImage \
    "$here/src-tauri/target/release/bundle/appimage/AniDeck_0.1.1_amd64.AppImage" \
    "$here/dist/AniDeck_0.1.0_amd64.AppImage" \
    /var/tmp/cargo-target/release/bundle/appimage/AniDeck_0.1.0_amd64.AppImage \
    "$here/src-tauri/target/release/bundle/appimage/AniDeck_0.1.0_amd64.AppImage"; do
    if [ -x "$cand" ]; then
      target="$cand"
      break
    fi
  done
fi
if [ -z "$target" ] || [ ! -x "$target" ]; then
  echo "appimage-hls-smoke: AppImage não encontrado; rode 'cd client && npm run build' ou defina ANIDECK_APPIMAGE" >&2
  exit 1
fi
for tool in xvfb-run python3 ffmpeg import magick; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "appimage-hls-smoke: ferramenta ausente: $tool" >&2
    exit 1
  fi
done

tmp=$(mktemp -d "${TMPDIR:-/tmp}/anideck-hls-smoke.XXXXXX")
server_pid=""
cleanup() {
  if [ -n "$server_pid" ]; then kill "$server_pid" 2>/dev/null || true; fi
  if [ "${KEEP_TMP:-0}" = "1" ]; then
    echo "appimage-hls-smoke: tmp preservado em $tmp"
  else
    rm -rf "$tmp"
  fi
}
trap cleanup EXIT

mkdir -p "$tmp/www/hls" "$tmp/config" "$tmp/cache" "$tmp/home"
ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i "testsrc2=size=640x360:rate=25" \
  -f lavfi -i "sine=frequency=440:sample_rate=48000" \
  -t 4 \
  -c:v libx264 -profile:v high -pix_fmt yuv420p -g 25 \
  -c:a aac -b:a 128k -ar 48000 -ac 2 \
  -f hls -hls_time 2 -hls_playlist_type vod -hls_segment_type fmp4 \
  -hls_fmp4_init_filename init.mp4 \
  -hls_segment_filename "$tmp/www/hls/seg%d.m4s" \
  "$tmp/www/hls/index.m3u8" >"$tmp/ffmpeg.log" 2>&1

cat > "$tmp/www/index.html" <<'HTML'
<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><title>AniDeck HLS smoke</title></head>
<body style="margin:0;background:#0b1422;color:#e6edf7;font:16px sans-serif">
<pre id="out" style="padding:16px">running…</pre>
<script>
(async function () {
  const res = { ua: navigator.userAgent, steps: [] };
  const log = (m) => res.steps.push(m);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    const MS = window.MediaSource || window.ManagedMediaSource;
    res.mediaSource = typeof window.MediaSource;
    res.isTypeSupported = {
      avc1_42E01E: MS ? !!MS.isTypeSupported('video/mp4;codecs="avc1.42E01E"') : null,
      avc1_64001f: MS ? !!MS.isTypeSupported('video/mp4;codecs="avc1.64001f"') : null,
      mp4a_40_2: MS ? !!MS.isTypeSupported('audio/mp4;codecs="mp4a.40.2"') : null,
      combo: MS ? !!MS.isTypeSupported('video/mp4;codecs="avc1.42E01E,mp4a.40.2"') : null,
      comboHigh: MS ? !!MS.isTypeSupported('video/mp4;codecs="avc1.64001f,mp4a.40.2"') : null,
    };
    // Same predicate as hls.js 1.7.4 Hls.isSupported() (vendor/liveplay-player-0.6.20).
    res.hls_isSupported = !!(MS && typeof MS.isTypeSupported === 'function' &&
      (['avc1.42E01E,mp4a.40.2', 'av01.0.01M.08', 'vp09.00.50.08'].some(
        (c) => MS.isTypeSupported('video/mp4;codecs=' + c)) ||
       ['mp4a.40.2', 'fLaC'].some((c) => MS.isTypeSupported('audio/mp4;codecs=' + c))));
    log('hls_isSupported=' + res.hls_isSupported);
    if (!MS) throw new Error('MediaSource ausente');

    const playlist = await (await fetch('/hls/index.m3u8')).text();
    let initUri = null;
    const segUris = [];
    for (const rawLine of playlist.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith('#EXT-X-MAP:URI="')) {
        initUri = line.slice('#EXT-X-MAP:URI="'.length, -1);
      } else if (!line.startsWith('#')) {
        segUris.push(line);
      }
    }
    log('playlist segments=' + segUris.length + ' init=' + initUri);

    const video = document.createElement('video');
    video.muted = true;
    document.body.appendChild(video);
    const m = new MS();
    video.src = URL.createObjectURL(m);
    await new Promise((resolve, reject) => {
      m.addEventListener('sourceopen', resolve, { once: true });
      setTimeout(() => reject(new Error('sourceopen timeout')), 4000);
    });
    log('sourceopen');
    const mime = 'video/mp4;codecs="avc1.64001f,mp4a.40.2"';
    const sb = m.addSourceBuffer(mime);
    log('addSourceBuffer ok: ' + mime);
    async function append(path) {
      const buf = await (await fetch(path)).arrayBuffer();
      await new Promise((resolve, reject) => {
        const onEnd = () => { cleanup(); resolve(); };
        const onErr = () => { cleanup(); reject(new Error('updateerror ' + path)); };
        const cleanup = () => {
          sb.removeEventListener('updateend', onEnd);
          sb.removeEventListener('error', onErr);
        };
        sb.addEventListener('updateend', onEnd);
        sb.addEventListener('error', onErr);
        try { sb.appendBuffer(buf); } catch (e) { cleanup(); reject(e); }
      });
      log('appended ' + path + ' bytes=' + buf.byteLength);
    }
    await append('/hls/' + initUri);
    for (const seg of segUris) await append('/hls/' + seg);
    if (m.readyState === 'open') { m.endOfStream(); log('endOfStream'); }
    try { await video.play(); log('play() resolved'); } catch (e) { log('play() rejected ' + e.name + ':' + e.message); }
    await sleep(500);
    const first = video.currentTime;
    await sleep(800);
    res.result = {
      currentTimeFirst: first,
      currentTime: video.currentTime,
      readyState: video.readyState,
      paused: video.paused,
      duration: video.duration,
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
      error: video.error ? (video.error.code + ':' + video.error.message) : null,
      msState: m.readyState,
    };
  } catch (e) {
    res.error = (e && e.name ? e.name + ': ' : '') + (e && e.message || String(e));
  }
  document.getElementById('out').textContent = JSON.stringify(res, null, 2);
  try {
    await fetch('/collect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(res),
    });
  } catch (e) {}
})();
</script>
</body>
</html>
HTML

cat > "$tmp/server.py" <<'PY'
import http.server
import socketserver
import sys

root, collect_path, log_path, port_path = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]

class QuietHTTPServer(http.server.ThreadingHTTPServer):
    # Avoid socket.getfqdn() reverse DNS blocking on this host (same fix as smoke.sh).
    def server_bind(self):
        socketserver.TCPServer.server_bind(self)
        self.server_name = "localhost"
        self.server_port = self.server_address[1]

class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=root, **kw)

    def log_message(self, fmt, *args):
        with open(log_path, "a", encoding="utf-8") as fh:
            fh.write((fmt % args) + "\n")

    def do_GET(self):
        if self.path.split("?")[0] == "/health":
            body = b"ok"
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n)
        if self.path.split("?")[0] == "/collect":
            with open(collect_path, "wb") as fh:
                fh.write(body)
            self.send_response(200)
            self.send_header("Content-Length", "2")
            self.end_headers()
            self.wfile.write(b"ok")
            return
        self.send_response(404)
        self.end_headers()

with QuietHTTPServer(("127.0.0.1", 0), Handler) as srv:
    with open(port_path, "w", encoding="utf-8") as fh:
        fh.write(str(srv.server_address[1]))
    srv.serve_forever()
PY

python3 "$tmp/server.py" "$tmp/www" "$tmp/collect.json" "$tmp/access.log" "$tmp/port" \
  >"$tmp/server.out" 2>"$tmp/server.err" &
server_pid=$!
for _ in $(seq 1 150); do
  [ -s "$tmp/port" ] && break
  if ! kill -0 "$server_pid" 2>/dev/null; then break; fi
  sleep 0.1
done
if [ ! -s "$tmp/port" ]; then
  echo "appimage-hls-smoke: servidor local não subiu" >&2
  cat "$tmp/server.out" >&2 || true
  cat "$tmp/server.err" >&2 || true
  exit 1
fi
port=$(cat "$tmp/port")
url="http://127.0.0.1:$port/index.html"

# Optional extra isolation: hide existing host GStreamer plugin directories inside the child mount
# ns. Detection tests real unshare capability, not a distro-specific path (Debian/Ubuntu multiarch
# has no /usr/lib/gstreamer-1.0); isolate.sh only mounts directories that exist.
hide_host=0
if [ "$neutralize" = "1" ]; then
  isolation_detail="unshare -rm indisponível; somente env GST=/nonexistent"
  if unshare -rm true >/dev/null 2>&1; then
    hide_host=1
    isolation_detail="unshare -rm ativo; tmpfs nos diretórios de plugins existentes"
    cat > "$tmp/isolate.sh" <<'SH'
#!/bin/sh
set -eu
for d in /usr/lib/gstreamer-1.0 /usr/lib/gstreamer1.0 \
         /usr/lib/*-linux-gnu*/gstreamer-1.0 /usr/lib/*-linux-gnu*/gstreamer1.0; do
  [ -d "$d" ] && mount -t tmpfs none "$d"
done
exec "$@"
SH
    chmod +x "$tmp/isolate.sh"
  fi
else
  isolation_detail="host plugins visíveis (neutralize=0)"
fi
if [ "$hide_host" = "1" ]; then
  hide_host_label="hide_host=1 (unshare -rm ativo)"
elif [ "$neutralize" = "1" ]; then
  hide_host_label="hide_host=0 (unshare -rm indisponível; somente env)"
else
  hide_host_label="hide_host=0 (neutralize=0; host plugins visíveis)"
fi
printf 'appimage-hls-smoke: isolation neutralize=%s %s (%s)\n' \
  "$neutralize" "$hide_host_label" "$isolation_detail" | tee "$tmp/isolation.log"

export tmp url neutralize hide_host kind="$target_kind"
xvfb-run -a -s "-screen 0 1400x900x24" bash -c '
  export GDK_BACKEND=x11
  export WEBKIT_DISABLE_COMPOSITING_MODE=1
  unset WAYLAND_DISPLAY
  export HOME="$2/home" XDG_CONFIG_HOME="$2/config" XDG_CACHE_HOME="$2/cache"
  export GST_REGISTRY="$2/gst-registry.bin"
  export GST_REGISTRY_REUSE_PLUGIN_SCANNER=no
  if [ "$neutralize" = "1" ]; then
    for var in GST_PLUGIN_SYSTEM_PATH_1_0 GST_PLUGIN_SYSTEM_PATH GST_PLUGIN_PATH_1_0 \
               GST_PLUGIN_PATH GST_PLUGIN_SCANNER_1_0 GST_PLUGIN_SCANNER; do
      export "$var=/nonexistent"
    done
  fi
  if [ "$kind" = "appimage" ]; then
    export APPIMAGE_EXTRACT_AND_RUN="${APPIMAGE_EXTRACT_AND_RUN:-1}"
  fi
  export ANIDECK_URL="$3"
  if [ "$hide_host" = "1" ]; then
    unshare -rm "$2/isolate.sh" "$1" > "$2/app.log" 2>&1 &
  else
    "$1" > "$2/app.log" 2>&1 &
  fi
  app=$!
  for _ in $(seq 1 300); do
    [ -s "$2/collect.json" ] && break
    kill -0 "$app" 2>/dev/null || break
    sleep 0.1
  done
  sleep 0.5
  import -window root "$2/screenshot.png" 2>/dev/null || true
  if [ -s "$2/collect.json" ]; then result=ok; else result=timeout; fi
  kill "$app" 2>/dev/null || true
  wait "$app" 2>/dev/null || true
  echo "$result" > "$2/result.status"
' _ "$target" "$tmp" "$url"

status=$(cat "$tmp/result.status" 2>/dev/null || echo missing)
if [ ! -s "$tmp/collect.json" ]; then
  echo "appimage-hls-smoke: probe não coletou resultado ($status) target=$target" >&2
  echo "--- app.log ---" >&2
  cat "$tmp/app.log" >&2 || true
  echo "--- access.log ---" >&2
  cat "$tmp/access.log" >&2 || true
  if [ -n "${HLS_SMOKE_OUT:-}" ]; then
    mkdir -p "$HLS_SMOKE_OUT"
    cp "$tmp/isolation.log" "$HLS_SMOKE_OUT/" 2>/dev/null || true
    cp "$tmp/app.log" "$HLS_SMOKE_OUT/" 2>/dev/null || true
    cp "$tmp/access.log" "$HLS_SMOKE_OUT/" 2>/dev/null || true
    cp "$tmp/screenshot.png" "$HLS_SMOKE_OUT/" 2>/dev/null || true
  fi
  exit 1
fi

set +e
python3 - "$tmp/collect.json" "$tmp/app.log" "$tmp/access.log" <<'PY'
import json
import re
import sys

collect, app_log, access_log = sys.argv[1], sys.argv[2], sys.argv[3]
data = json.load(open(collect, encoding="utf-8"))
errors = []

its = data.get("isTypeSupported") or {}
for key in ("avc1_42E01E", "avc1_64001f", "mp4a_40_2", "combo", "comboHigh"):
    if its.get(key) is not True:
        errors.append(f"isTypeSupported.{key}={its.get(key)!r}")
if data.get("hls_isSupported") is not True:
    errors.append(f"hls_isSupported={data.get('hls_isSupported')!r}")
if data.get("mediaSource") != "function":
    errors.append(f"mediaSource={data.get('mediaSource')!r}")

res = data.get("result") or {}
if data.get("error"):
    errors.append(f"page error: {data['error']}")
if not res:
    errors.append("result ausente (playback não concluiu)")
else:
    if res.get("error"):
        errors.append(f"video.error={res['error']}")
    if (res.get("readyState") or 0) < 2:
        errors.append(f"readyState={res.get('readyState')!r}")
    first = res.get("currentTimeFirst") or 0
    cur = res.get("currentTime") or 0
    if first <= 0.05:
        errors.append(f"currentTimeFirst={first!r}")
    if cur <= first + 0.1:
        errors.append(f"currentTime não avançou: first={first!r} current={cur!r}")
    if (res.get("videoWidth") or 0) < 160:
        errors.append(f"videoWidth={res.get('videoWidth')!r}")

log = open(app_log, encoding="utf-8", errors="replace").read()
for pat in (
    r"GStreamer element .* not found",
    r"Please install it",
    r"GStreamer-CRITICAL",
    r"WebKit wasn't able to find",
):
    m = re.search(pat, log)
    if m:
        errors.append(f"stderr contém {m.group(0)!r}")
if "Segmentation fault" in log or "Assertion .* failed" in log:
    errors.append("stderr contém crash/assertion")

if not open(access_log, encoding="utf-8", errors="replace").read().strip():
    errors.append("access.log vazio")

if errors:
    print("appimage-hls-smoke: FAIL", file=sys.stderr)
    for err in errors:
        print(f"  - {err}", file=sys.stderr)
    print(json.dumps(data, ensure_ascii=False, indent=2), file=sys.stderr)
    sys.exit(1)
print(json.dumps({
    "isTypeSupported": its,
    "hls_isSupported": data["hls_isSupported"],
    "currentTimeFirst": res["currentTimeFirst"],
    "currentTime": res["currentTime"],
    "readyState": res["readyState"],
    "duration": res["duration"],
    "videoWidth": res["videoWidth"],
    "videoHeight": res["videoHeight"],
    "steps": data.get("steps"),
}, ensure_ascii=False))
PY
rc=$?
set -e

if [ -n "${HLS_SMOKE_OUT:-}" ]; then
  mkdir -p "$HLS_SMOKE_OUT"
  cp "$tmp/collect.json" "$HLS_SMOKE_OUT/result.json"
  cp "$tmp/app.log" "$HLS_SMOKE_OUT/app.log"
  cp "$tmp/access.log" "$HLS_SMOKE_OUT/access.log"
  cp "$tmp/screenshot.png" "$HLS_SMOKE_OUT/screenshot.png" 2>/dev/null || true
  cp "$tmp/isolation.log" "$HLS_SMOKE_OUT/isolation.log" 2>/dev/null || true
  echo "appimage-hls-smoke: artefatos em $HLS_SMOKE_OUT"
fi
if [ "$rc" -ne 0 ]; then
  echo "appimage-hls-smoke: FAIL target=$target neutralized=$neutralize $hide_host_label" >&2
  echo "--- app.log ---" >&2
  tail -40 "$tmp/app.log" >&2 || true
  exit 1
fi
if [ ! -s "$tmp/screenshot.png" ]; then
  echo "appimage-hls-smoke: screenshot não foi gerado" >&2
  exit 1
fi
size=$(magick identify -format '%wx%h' "$tmp/screenshot.png")
echo "appimage-hls-smoke: PASS target=$target neutralized=$neutralize $hide_host_label screenshot=$size"
