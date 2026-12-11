import json, os, sys
from http.server import BaseHTTPRequestHandler
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from autorun import build_snapshot

class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        user = os.environ.get("VOIPMS_API_USERNAME", "").strip()
        pwd = os.environ.get("VOIPMS_API_PASSWORD", "").strip()
        sip = os.environ.get("VOIPMS_SIP_ACCOUNT", "").strip()
        if not user or not pwd:
            payload, code = {"status": "not_configured", "message": "Variables VOIPMS_* manquantes dans Vercel"}, 503
        else:
            try:
                payload, code = build_snapshot(user, pwd, sip), 200
            except Exception as e:
                payload, code = {"status": "error", "message": str(e)}, 502
        body = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
