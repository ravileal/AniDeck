#!/usr/bin/env python3
"""Reads (and stops) torrents of the disposable queue sandbox's real Transmission.

The queue E2E must prove the jump against the *client*, not against the database the api
wrote: `queue-move-top` is only real if Transmission reports the new order. This is the
smallest RPC client that answers that question, speaking the same 409/session handshake
``apps/api/src/queue/transmission.client.ts`` implements.

Usage:
  transmission_rpc.py list                 one JSON object per torrent, stdout
  transmission_rpc.py stop <infohash>      `torrent-stop` on one torrent
  transmission_rpc.py get <infohash>       one JSON object

TX_URL (default http://127.0.0.1:8574/transmission/rpc) names the RPC endpoint.
A client that cannot answer exits 1 with the reason on stderr, so the caller's `set -e`
stops the run instead of asserting on an invented number.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from typing import Any

FIELDS = [
    "id",
    "name",
    "hashString",
    "status",
    "queuePosition",
    "percentDone",
    "rateDownload",
    "leftUntilDone",
    "peersConnected",
    "error",
    "errorString",
]


class Rpc:
    def __init__(self, url: str) -> None:
        self.url = url
        self.session = ""

    def call(self, method: str, arguments: dict[str, object]) -> dict[str, Any]:
        body = json.dumps({"method": method, "arguments": arguments}).encode()
        headers = {"content-type": "application/json"}
        if self.session:
            headers["x-transmission-session-id"] = self.session
        request = urllib.request.Request(self.url, data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                answer = json.load(response)
        except urllib.error.HTTPError as error:
            if error.code != 409:
                raise
            self.session = error.headers.get("x-transmission-session-id", "")
            return self.call(method, arguments)
        if answer.get("result") != "success":
            raise RuntimeError(f"{method} answered {answer.get('result')!r}")
        return answer.get("arguments") or {}


def main(argv: list[str]) -> int:
    url = os.environ.get("TX_URL", "http://127.0.0.1:8574/transmission/rpc")
    rpc = Rpc(url)
    command = argv[1] if len(argv) > 1 else "list"

    if command == "list":
        torrents = rpc.call("torrent-get", {"fields": FIELDS}).get("torrents") or []
        for torrent in torrents:
            print(json.dumps(_row(torrent), sort_keys=True))
        return 0

    if command in ("get", "stop"):
        if len(argv) < 3:
            print(f"usage: {argv[0]} {command} <infohash>", file=sys.stderr)
            return 2
        info_hash = argv[2]
        if command == "stop":
            rpc.call("torrent-stop", {"ids": [info_hash]})
            print(json.dumps({"stopped": info_hash}))
            return 0
        torrents = rpc.call("torrent-get", {"ids": [info_hash], "fields": FIELDS}).get("torrents") or []
        if not torrents:
            print(f"torrent {info_hash} is not in the client", file=sys.stderr)
            return 1
        print(json.dumps(_row(torrents[0]), sort_keys=True))
        return 0

    print(f"unknown command {command}", file=sys.stderr)
    return 2


def _row(torrent: dict[str, object]) -> dict[str, object]:
    return {
        "id": torrent.get("id"),
        "name": torrent.get("name"),
        "hash": str(torrent.get("hashString") or "").lower(),
        "status": torrent.get("status"),
        "queuePosition": torrent.get("queuePosition"),
        "percent": torrent.get("percentDone"),
        "rate": torrent.get("rateDownload"),
        "left": torrent.get("leftUntilDone"),
        "peers": torrent.get("peersConnected"),
        "error": torrent.get("error"),
        "errorString": torrent.get("errorString"),
    }


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv))
    except (urllib.error.URLError, RuntimeError) as error:
        print(f"transmission unavailable: {error}", file=sys.stderr)
        raise SystemExit(1)
