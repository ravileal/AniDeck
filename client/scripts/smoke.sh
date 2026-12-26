#!/usr/bin/env bash
# Smoke test of the Tauri Linux shell: serves a local marker page, runs the release binary under
# xvfb-run, proves the WebView fetched the page (HTTP log with WebKit UA) and rendered it
# (screenshot pixel of the page background colour). Never touches AniDeck production.
set -euo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)

bin="${ANIDECK_BIN:-}"
if [ -z "$bin" ]; then
  for cand in \
    "$here/src-tauri/target/release/anideck-desktop" \
    "/var/tmp/cargo-target/release/anideck-desktop"; do
    if [ -x "$cand" ]; then
      bin="$cand"
      break
    fi
  done
fi
if [ -z "$bin" ] || [ ! -x "$bin" ]; then
  echo "smoke: binário release não encontrado; rode 'cd client && npm run build' ou defina ANIDECK_BIN" >&2
  exit 1
fi
for tool in xvfb-run python3 import magick; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "smoke: ferramenta ausente: $tool" >&2
    exit 1
  fi
done

tmp=$(mktemp -d "${TMPDIR:-/tmp}/anideck-smoke.XXXXXX")
server_pid=""
cleanup() {
  if [ -n "$server_pid" ]; then kill "$server_pid" 2>/dev/null || true; fi
  rm -rf "$tmp"
}
trap cleanup EXIT

cat > "$tmp/server.py" <<'PY'
import http.server
import socketserver
import sys

log_path, port_path = sys.argv[1], sys.argv[2]
PAGE = """<!doctype html>
<html lang="pt-BR">
  <head><meta charset="utf-8" /><title>AniDeck smoke</title></head>
  <body style="margin:0;height:100vh;background:#123456;color:#fff;font:48px sans-serif">
    <div style="padding:32px">ANIDECK SMOKE OK</div>
  </body>
</html>
"""

class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        with open(log_path, "a", encoding="utf-8") as fh:
            fh.write(f"GET {self.path} UA={self.headers.get('User-Agent', '')}\n")
        body = PAGE.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass

class QuietHTTPServer(http.server.ThreadingHTTPServer):
    # http.server.HTTPServer.server_bind calls socket.getfqdn(host), which can block for seconds
    # on this host's resolver. Bind the socket without reverse DNS and set a fixed server_name.
    def server_bind(self):
        socketserver.TCPServer.server_bind(self)
        self.server_name = "localhost"
        self.server_port = self.server_address[1]


with QuietHTTPServer(("127.0.0.1", 0), Handler) as srv:
    with open(port_path, "w", encoding="utf-8") as fh:
        fh.write(str(srv.server_address[1]))
    srv.serve_forever()
PY

python3 "$tmp/server.py" "$tmp/http.log" "$tmp/port" >"$tmp/server.out" 2>"$tmp/server.err" &
server_pid=$!
for _ in $(seq 1 150); do
  [ -s "$tmp/port" ] && break
  if ! kill -0 "$server_pid" 2>/dev/null; then break; fi
  sleep 0.1
done
if [ ! -s "$tmp/port" ]; then
  echo "smoke: servidor local não subiu" >&2
  echo "--- server.out ---" >&2
  cat "$tmp/server.out" >&2 || true
  echo "--- server.err ---" >&2
  cat "$tmp/server.err" >&2 || true
  exit 1
fi
port=$(cat "$tmp/port")
url="http://127.0.0.1:$port/smoke.html"

ANIDECK_URL="$url" xvfb-run -a -s "-screen 0 1400x900x24" bash -c '
  export GDK_BACKEND=x11
  export WEBKIT_DISABLE_COMPOSITING_MODE=1
  unset WAYLAND_DISPLAY
  "$1" > "$3/app.log" 2>&1 &
  app=$!
  for _ in $(seq 1 60); do
    [ -s "$2" ] && break
    sleep 0.5
  done
  sleep 2
  import -window root "$3/screenshot.png"
  kill "$app" 2>/dev/null || true
  wait "$app" 2>/dev/null || true
' _ "$bin" "$tmp/http.log" "$tmp"

if ! grep -q "GET /smoke.html" "$tmp/http.log"; then
  echo "smoke: WebView não requisitou $url" >&2
  echo "--- app.log ---" >&2
  cat "$tmp/app.log" >&2 || true
  exit 1
fi
if ! grep -qi "WebKit" "$tmp/http.log"; then
  echo "smoke: requisição sem UA WebKit" >&2
  cat "$tmp/http.log" >&2
  exit 1
fi
if [ ! -s "$tmp/screenshot.png" ]; then
  echo "smoke: screenshot não foi gerado" >&2
  exit 1
fi

pixel=$(magick "$tmp/screenshot.png" -format '%[hex:p{1200,750}]' info: | tr 'A-F' 'a-f')
if [ "${pixel:0:6}" != "123456" ]; then
  echo "smoke: pixel esperado 123456, medido $pixel" >&2
  exit 1
fi
size=$(magick identify -format '%wx%h' "$tmp/screenshot.png")

echo "smoke: PASS bin=$bin"
echo "smoke: http=$(head -n 1 "$tmp/http.log")"
echo "smoke: screenshot=${size} pixel=#${pixel:0:6}"
if [ -n "${SMOKE_OUT:-}" ]; then
  cp "$tmp/screenshot.png" "$SMOKE_OUT"
  echo "smoke: screenshot salvo em $SMOKE_OUT"
fi
