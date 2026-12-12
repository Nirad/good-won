#!/usr/bin/env python3
"""Canary de rendu Good won (Phase 5, item CANARY).

Rejoue le harnais de diagnostic « page blanche » contre le code
LIVE : récupère le HTML réellement servi par
https://good-one-live.vercel.app/, le snapshot et le data.json du
même moment, puis exécute la page dans jsdom (tools/canary.mjs)
avec trois graines d'état local et vérifie que le rendu initial
se produit. Verdict clair en sortie :

  CANARY: PASS            (code de sortie 0)
  CANARY: FAIL — <cause>  (code de sortie 1)
  CANARY: ERROR — <cause> (code de sortie 2, le canary lui-même
                           n'a pas pu courir : jsdom absent, etc.)

Lecture seule, coût quota nul. Lancer à la main :

  python3 tools/canary.py [--url https://good-one-live.vercel.app/]

Prérequis : Node + jsdom (npm install jsdom dans tools/, déjà fait
sur cette machine; sinon définir CANARY_JSDOM_PATH vers un module
jsdom existant).
"""
import argparse
import json
import subprocess
import sys
import tempfile
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent


def fetch(url, timeout=30):
    req = urllib.request.Request(
        url, headers={"User-Agent": "good-won-canary/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.status, resp.read()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="https://good-one-live.vercel.app/")
    args = parser.parse_args()
    base = args.url.rstrip("/") + "/"
    stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
    print(f"[canary] {stamp} — cible {base}")
    try:
        status, page = fetch(base)
    except Exception as exc:
        print(f"CANARY: FAIL — la page live ne se télécharge pas : {exc}")
        return 1
    print(f"[canary] page : HTTP {status}, {len(page)} octets")
    if status != 200 or len(page) < 10_000:
        print("CANARY: FAIL — page live absente ou tronquée "
              f"(HTTP {status}, {len(page)} octets)")
        return 1
    try:
        _, snap_raw = fetch(base + "api/snapshot")
        snapshot = json.loads(snap_raw)
    except Exception as exc:
        print(f"[canary] snapshot illisible ({exc}) : stub vide utilisé")
        snapshot = {}
    try:
        _, data_raw = fetch(base + "data.json")
        data_text = data_raw.decode("utf-8", "replace")
        json.loads(data_text)
    except Exception as exc:
        print(f"[canary] data.json illisible ({exc}) : stub vide utilisé")
        data_text = "{}"

    with tempfile.TemporaryDirectory(prefix="good-won-canary-") as tmp:
        work = Path(tmp)
        (work / "page.html").write_bytes(page)
        (work / "snapshot.json").write_text(
            json.dumps(snapshot), encoding="utf-8")
        (work / "data.json").write_text(data_text, encoding="utf-8")
        proc = subprocess.run(
            ["node", str(HERE / "canary.mjs"), str(work)],
            capture_output=True, text=True, timeout=180,
        )
    sys.stdout.write(proc.stdout)
    if proc.stderr.strip():
        sys.stderr.write(proc.stderr)
    if proc.returncode == 2 or "CANARY:" not in proc.stdout:
        print("CANARY: ERROR — le moteur Node n'a pas rendu de verdict "
              f"(code {proc.returncode})")
        return 2
    return proc.returncode


if __name__ == "__main__":
    sys.exit(main())
