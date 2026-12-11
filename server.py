#!/usr/bin/env python3
"""Serveur local simple (stdlib) : dashboard + data.json, sans cache sur data.json."""
from __future__ import annotations

import argparse
import json
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent


class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/health":
            body = json.dumps({"ok": True, "service": "voipms-dashboard"}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if path.startswith("/.") or path.endswith((".py", ".sh", ".md")):
            self.send_error(404)
            return
        super().do_GET()

    def end_headers(self):
        if self.path.split("?")[0].endswith("data.json"):
            self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
            self.send_header("Pragma", "no-cache")
        super().end_headers()


def main() -> int:
    parser = argparse.ArgumentParser(description="Serveur local du dashboard VoIP.ms")
    parser.add_argument("--host", default=os.environ.get("HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8080")))
    args = parser.parse_args()
    handler = partial(Handler, directory=str(HERE))
    server = ThreadingHTTPServer((args.host, args.port), handler)
    print(f"Dashboard: http://{args.host}:{args.port}/  (Ctrl+C pour arrêter)")
    if args.host not in {"127.0.0.1", "localhost"}:
        print("ATTENTION: exposé hors de cette machine. data.json contient tes numéros/logs.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
