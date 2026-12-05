#!/usr/bin/env python3
"""Two tiny services the disposable queue sandbox needs, in one process.

The real stack has an event hub that turns the download client's progress into the
``download.progress`` topic, and a public tracker that lets peers find each other. A
throwaway E2E cannot run the production hub (it needs a docker socket, an executor
image and the whole topology), so this file speaks the two contracts the api and the
torrent client actually use:

* ``--tracker-port`` — a minimal BitTorrent HTTP tracker (``GET /announce``). It
  remembers every peer that announced and answers the compact peer list. Only seen
  peers are returned, so two containers on the sandbox network find each other.
* ``--hub-port`` — the event-hub slice the queue screen reads:
  ``GET /stream?topic=download.progress`` (SSE, one ``data:`` line per sample) and
  ``GET /health``. The samples are read straight from the real Transmission RPC,
  which is the same source the production ``anime-download-progress`` command reads.

Nothing here is a stand-in for Transmission: the queue positions, status codes and
the move-the-torrent behaviour are the real client's.

Exit codes: 0 on SIGTERM, 1 on a bad argument. Every line it prints is prefixed
``sandbox:`` so the E2E log separates it from the api.
"""

from __future__ import annotations

import argparse
import json
import signal
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any


def log(message: str) -> None:
    print(f"sandbox: {message}", file=sys.stderr, flush=True)


# --- bencode (the tracker's answer wire format) ---------------------------------


def bdecode(data: bytes) -> Any:
    value, _ = _bdecode(data, 0)
    return value


def _bdecode(data: bytes, index: int) -> tuple[Any, int]:
    if data[index : index + 1] == b"i":
        end = data.index(b"e", index)
        return int(data[index + 1 : end]), end + 1
    if data[index : index + 1] == b"l":
        index += 1
        items = []
        while data[index : index + 1] != b"e":
            item, index = _bdecode(data, index)
            items.append(item)
        return items, index + 1
    if data[index : index + 1] == b"d":
        index += 1
        result = {}
        while data[index : index + 1] != b"e":
            key, index = _bdecode(data, index)
            value, index = _bdecode(data, index)
            result[key] = value
        return result, index + 1
    colon = data.index(b":", index)
    length = int(data[index:colon])
    start = colon + 1
    return data[start : start + length], start + length


def bencode(value: Any) -> bytes:
    if isinstance(value, bytes):
        return str(len(value)).encode() + b":" + value
    if isinstance(value, str):
        return bencode(value.encode())
    if isinstance(value, int):
        return b"i" + str(value).encode() + b"e"
    if isinstance(value, list):
        return b"l" + b"".join(bencode(item) for item in value) + b"e"
    if isinstance(value, dict):
        out = b"d"
        for key in sorted(value):
            out += bencode(key) + bencode(value[key])
        return out + b"e"
    raise TypeError(f"cannot bencode {type(value)!r}")


# --- tracker ---------------------------------------------------------------------

# info_hash bytes -> {peer_id bytes: (ip, port, left)}
PEERS: dict[bytes, dict[bytes, tuple[str, int, int]]] = {}
PEERS_LOCK = threading.Lock()


def parse_announce(query: str) -> dict[str, str | bytes]:
    fields: dict[str, str | bytes] = {}
    for pair in query.split("&"):
        if not pair:
            continue
        key, _, raw = pair.partition("=")
        value = urllib.parse.unquote_to_bytes(raw)
        fields[key] = value if key in ("info_hash", "peer_id") else value.decode("utf-8", "replace")
    return fields


class TrackerHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 — base name
        return

    def do_GET(self) -> None:  # noqa: N802 — BaseHTTPRequestHandler's name
        parsed = urllib.parse.urlsplit(self.path)
        if parsed.path == "/health":
            self._answer(200, b"ok", "text/plain")
            return
        if parsed.path != "/announce":
            self._answer(404, b"not found", "text/plain")
            return
        if parsed.query == "__peers__":
            with PEERS_LOCK:
                snapshot = {
                    key.hex(): [
                        {"peer": peer.hex(), "ip": ip, "port": port, "left": left}
                        for peer, (ip, port, left) in peers.items()
                    ]
                    for key, peers in PEERS.items()
                }
            self._answer(200, json.dumps(snapshot).encode(), "application/json")
            return

        fields = parse_announce(parsed.query)
        info_hash = fields.get("info_hash")
        peer_id = fields.get("peer_id")
        port = fields.get("port")
        if not isinstance(info_hash, bytes) or not isinstance(peer_id, bytes) or not isinstance(port, str):
            self._answer(400, b"bad announce", "text/plain")
            return
        try:
            port_number = int(port)
        except ValueError:
            self._answer(400, b"bad port", "text/plain")
            return
        try:
            left = int(str(fields.get("left", "0")))
        except ValueError:
            left = 0

        requester = self.client_address[0]
        with PEERS_LOCK:
            peers = PEERS.setdefault(info_hash, {})
            peers[peer_id] = (requester, port_number, left)
            # One address per `ip:port`: a daemon that restarted gets a new peer_id but the same
            # listening socket, and handing libtransmission the same peer twice only wastes a dial.
            addresses = {
                (ip, port)
                for peer, (ip, port, _left) in peers.items()
                if peer != peer_id and _left >= 0
            }
        # Compact peers are 4 raw address bytes + 2 port bytes. Encoding the dotted string would
        # send 10 ASCII bytes and libtransmission would read the whole list shifted (it did:
        # 172.22.0.3 became 49.55.50.46), so the four octets are parsed first.
        compact = b"".join(
            bytes(int(octet) for octet in ip.split(".")) + port.to_bytes(2, "big")
            for ip, port in sorted(addresses)
        )
        self._answer(200, bencode({"interval": 10, "min interval": 10, "peers": compact}), "text/plain")

    def _answer(self, status: int, body: bytes, content_type: str) -> None:
        self.send_response(status)
        self.send_header("content-type", content_type)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


# --- Transmission RPC ------------------------------------------------------------

TRANSMISSION_FIELDS = [
    "id",
    "hashString",
    "name",
    "percentDone",
    "rateDownload",
    "rateUpload",
    "eta",
    "status",
    "leftUntilDone",
    "totalSize",
    "downloadedEver",
    "downloadDir",
    "error",
    "errorString",
    "queuePosition",
]


class Transmission:
    """The one client the sandbox samples, over the same RPC the api talks to."""

    def __init__(self, url: str) -> None:
        self.url = url
        self.session = ""

    def rpc(self, method: str, arguments: dict[str, Any]) -> dict[str, Any]:
        body = json.dumps({"method": method, "arguments": arguments}).encode()
        headers = {"content-type": "application/json"}
        if self.session:
            headers["x-transmission-session-id"] = self.session
        request = urllib.request.Request(self.url, data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=5) as response:
                return json.load(response).get("arguments") or {}
        except urllib.error.HTTPError as error:
            if error.code != 409:
                raise
            self.session = error.headers.get("x-transmission-session-id", "")
            return self.rpc(method, arguments)

    def torrents(self) -> list[dict[str, Any]]:
        return list(self.rpc("torrent-get", {"fields": TRANSMISSION_FIELDS}).get("torrents") or [])


LATEST: dict[str, Any] = {}
LATEST_LOCK = threading.Lock()
SEQUENCE = 0


def sample_loop(client: Transmission, stop: threading.Event) -> None:
    global SEQUENCE
    while not stop.is_set():
        try:
            torrents = client.torrents()
        except Exception as error:  # noqa: BLE001 — a dead client must not kill the service
            log(f"transmission sample failed: {error}")
            stop.wait(1.0)
            continue
        payload = {
            "event": "download.progress",
            "source": "transmission",
            "sampled_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "count": len(torrents),
            "torrents": [
                {
                    "info_hash": str(torrent.get("hashString") or "").lower(),
                    "name": torrent.get("name") or "",
                    "percent": round(float(torrent.get("percentDone") or 0) * 100, 2),
                    "rate_download": int(torrent.get("rateDownload") or 0),
                    "rate_upload": int(torrent.get("rateUpload") or 0),
                    "eta_seconds": torrent.get("eta") if int(torrent.get("eta") or -1) >= 0 else None,
                    "status": int(torrent.get("status") or 0),
                    "left_bytes": int(torrent.get("leftUntilDone") or 0),
                    "total_bytes": int(torrent.get("totalSize") or 0),
                    "downloaded_bytes": int(torrent.get("downloadedEver") or 0),
                    "download_dir": torrent.get("downloadDir") or "",
                    "error": int(torrent.get("error") or 0),
                    "error_string": torrent.get("errorString") or "",
                    "queue_position": torrent.get("queuePosition"),
                }
                for torrent in torrents
            ],
        }
        SEQUENCE += 1
        with LATEST_LOCK:
            LATEST.clear()
            LATEST.update({"topic": "download.progress", "seq": SEQUENCE, "payload": payload})
        stop.wait(1.0)


class HubHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 — base name
        return

    def do_GET(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlsplit(self.path)
        if parsed.path == "/health":
            self._plain(200, b"ok")
            return
        if parsed.path == "/stream":
            topic = urllib.parse.parse_qs(parsed.query).get("topic", [""])[0]
            if topic != "download.progress":
                self._plain(400, b"unknown topic")
                return
            self._stream()
            return
        self._plain(404, b"not found")

    def _plain(self, status: int, body: bytes) -> None:
        self.send_response(status)
        self.send_header("content-type", "text/plain")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _stream(self) -> None:
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.send_header("cache-control", "no-cache")
        self.send_header("connection", "keep-alive")
        self.end_headers()
        try:
            self.wfile.write(b": sandbox hub ready\n\n")
            self.wfile.flush()
            last_seq = -1
            while True:
                with LATEST_LOCK:
                    envelope = dict(LATEST) if LATEST else None
                if envelope is not None and envelope["seq"] != last_seq:
                    last_seq = envelope["seq"]
                    body = json.dumps(envelope, separators=(",", ":")).encode()
                    # The api only forwards frames whose event is literally `message` (an SSE
                    # default frame has no event name, which the relay ignores), so the hub's
                    # own greeting uses the same spelling the real one does.
                    self.wfile.write(b"event: message\ndata: " + body + b"\n\n")
                    self.wfile.flush()
                time.sleep(0.5)
        except (BrokenPipeError, ConnectionResetError):
            return


def serve(
    handler: type[BaseHTTPRequestHandler], bind: str, port: int, name: str
) -> ThreadingHTTPServer:
    server = ThreadingHTTPServer((bind, port), handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, name=name, daemon=True).start()
    log(f"{name} on {bind}:{port}")
    return server


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--tracker-bind", default="127.0.0.1")
    parser.add_argument("--tracker-port", type=int, required=True)
    parser.add_argument("--hub-bind", default="127.0.0.1")
    parser.add_argument("--hub-port", type=int, required=True)
    parser.add_argument("--transmission-url", required=True)
    arguments = parser.parse_args()

    client = Transmission(arguments.transmission_url)
    stop = threading.Event()
    threading.Thread(target=sample_loop, args=(client, stop), name="sampler", daemon=True).start()
    serve(TrackerHandler, arguments.tracker_bind, arguments.tracker_port, "tracker")
    serve(HubHandler, arguments.hub_bind, arguments.hub_port, "hub")

    def shutdown(_signum: int, _frame: Any) -> None:
        stop.set()
        sys.exit(0)

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    while True:
        time.sleep(1.0)


if __name__ == "__main__":
    raise SystemExit(main())
