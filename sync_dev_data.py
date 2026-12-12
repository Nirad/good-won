#!/usr/bin/env python3
"""Convertit un snapshot Good one (getsnapshot) en data.json du serveur dev.

Usage: python3 sync_dev_data.py snapshot.json [data.json]
Le fichier d'entrée peut être la réponse complète {"data": {"snapshot": {...}}},
{"snapshot": {...}} ou le snapshot seul. Aucun identifiant n'est lu ni écrit
au-delà des données déjà présentes dans le snapshot fourni.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def unwrap(payload: dict) -> dict:
    if isinstance(payload.get("data"), dict) and isinstance(payload["data"].get("snapshot"), dict):
        return payload["data"]["snapshot"]
    if isinstance(payload.get("snapshot"), dict):
        return payload["snapshot"]
    return payload


def convert(s: dict) -> dict:
    did_numbers = {str(d.get("number", "")).replace("-", "") for d in s.get("dids", [])}
    recent = []
    for c in s.get("recentCalls", [])[:50]:
        destination = str(c.get("destination", ""))
        description = str(c.get("description", ""))
        inbound = description.lower().startswith("inbound") or destination in did_numbers
        recent.append({
            "date": str(c.get("date", "")),
            "callerid": str(c.get("callerid", "")),
            "destination": destination,
            "description": description,
            "disposition": str(c.get("disposition", "UNKNOWN")),
            "durationSeconds": int(c.get("durationSeconds", 0) or 0),
            "total": float(c.get("total", 0) or 0),
            "direction": "inbound" if inbound else "outbound",
        })
    return {
        "status": "ok",
        "measuredAt": s.get("measuredAt"),
        "account": {
            "sipAccount": str(s.get("account", "")),
            "registered": bool(s.get("registered")),
            "server": str(s.get("server", "")),
            "pop": str(s.get("pop", "")),
            "clientApp": str(s.get("clientApp", "")),
            "protocol": str(s.get("protocol", "")),
            "registerNext": str(s.get("registerNext", "")),
        },
        "balance": s.get("balanceCad"),
        "dids": [{
            "number": str(d.get("number", "")).replace("-", ""),
            "description": str(d.get("city", "")),
            "city": str(d.get("city", "")),
            "smsChannels": str(d.get("smsChannels", "")),
            # Routage RÉEL seulement : le snapshot source ne porte pas le
            # routage par DID, et l'ancien code l'inventait en collant
            # « account: » + le compte SIP à chaque numéro (faux dès qu'un
            # DID pointe ailleurs, p. ex. un groupe). Si un jour la source
            # fournit le vrai routage, on le passe tel quel; sinon « unknown ».
            "routing": str(d.get("routing") or "unknown"),
            "pop": str(s.get("pop", "")),
            "smsEnabled": bool(d.get("smsEnabled")),
            "nextBilling": str(s.get("nextBilling", "")),
            "twoFactorStatus": str(d.get("twofaStatus", "unknown")),
        } for d in s.get("dids", [])],
        "cdr": {
            "total": int(s.get("cdrCallsToday", 0) or 0),
            "answered": int(s.get("cdrAnswered", 0) or 0),
            "noAnswer": int(s.get("cdrNoAnswer", 0) or 0),
            "failed": int(s.get("cdrFailed", 0) or 0),
            "busy": 0,
            "inbound": int(s.get("cdrInbound", 0) or 0),
            "outbound": int(s.get("cdrOutbound", 0) or 0),
            "minutes": float(s.get("cdrMinutes", 0) or 0),
            "cost": float(s.get("cdrCostCad", 0) or 0),
        },
        "recentCalls": recent,
    }


def compact_history(rows, now_text):
    """Élagage de l'historique (2026-12-11) : pleine résolution sous 48 h,
    dernière ligne de chaque heure entre 48 h et 30 jours, rien au-delà.
    Les lignes illisibles sont conservées (jamais de perte sur un doute).
    Le format des lignes gardées est inchangé."""
    from datetime import datetime, timedelta

    try:
        now = datetime.fromisoformat(now_text)
    except Exception:
        return rows
    full_after = now - timedelta(hours=48)
    drop_after = now - timedelta(days=30)
    kept = []
    hourly = {}
    for row in rows:
        try:
            ts = datetime.fromisoformat(row.split(",", 1)[0])
        except Exception:
            kept.append(row)
            continue
        if ts < drop_after:
            continue
        if ts >= full_after:
            kept.append(row)
        else:
            hourly[ts.strftime("%Y-%m-%dT%H")] = row
    merged = kept + [hourly[k] for k in sorted(hourly)]
    merged.sort(key=lambda r: r.split(",", 1)[0])
    return merged


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__, file=sys.stderr)
        return 2
    src = Path(sys.argv[1])
    dst = Path(sys.argv[2]) if len(sys.argv) > 2 else HERE / "data.json"
    payload = convert(unwrap(json.loads(src.read_text(encoding="utf-8"))))
    # Historique complet conservé d'un sync à l'autre (correctif 2026-12-11 :
    # le plafond silencieux à 50 photos est retiré).
    # Format actuel d'une ligne : "AAAA-MM-JJTHH:MM:SS,registered,balance,
    # appels,répondus,minutes,coût" — date complète et valeurs CDR RÉELLES
    # de la photo (parité avec gethistory de l'original; l'ancien format
    # "HH:MM:SS,registered,balance" ne portait aucune valeur d'appel et le
    # frontend ne doit plus jamais en inventer).
    hist = ""
    if dst.exists():
        try:
            hist = str(json.loads(dst.read_text(encoding="utf-8")).get("history", ""))
        except Exception:
            hist = ""
    measured = str(payload.get("measuredAt") or "")
    if len(measured) >= 19:
        cdr = payload.get("cdr", {})
        entry = "%s,%d,%s,%s,%s,%s,%s" % (
            measured[:19],
            1 if payload["account"]["registered"] else 0,
            payload.get("balance"),
            int(cdr.get("total", 0) or 0),
            int(cdr.get("answered", 0) or 0),
            float(cdr.get("minutes", 0) or 0),
            float(cdr.get("cost", 0) or 0),
        )
        rows = [r for r in hist.split(";") if r]
        if not rows or rows[-1].split(",")[0] not in (measured[:19], measured[11:19]):
            rows.append(entry)
        rows = compact_history(rows, measured[:19])
        payload["history"] = ";".join(rows)
    elif hist:
        payload["history"] = hist
    tmp = dst.with_suffix(dst.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(dst)
    print(f"data.json mis à jour: mesure {payload['measuredAt']}, {len(payload['recentCalls'])} appels")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
