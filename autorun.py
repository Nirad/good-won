#!/usr/bin/env python3
"""
Phase 2 autorun — VoIP.ms dashboard fetcher (Python stdlib only).

Reads credentials ONLY from environment variables:
  VOIPMS_API_USERNAME   account email (placeholder in .env.example)
  VOIPMS_API_PASSWORD   API password created in the VoIP.ms portal
  VOIPMS_SIP_ACCOUNT    main SIP account id, e.g. 123456 (optional)
  VOIPMS_POLL_SECONDS   refresh interval in loop mode (default 120)
  VOIPMS_DATA_FILE      output path (default: data.json next to this script)

Never hardcode secrets here. Never commit a real .env / data.json to a
public git repo. The VoIP.ms API password grants broad account access:
keep this script local, restrict allowed IPs in the VoIP.ms portal,
and never expose it in a web page.

Usage:
  python3 autorun.py           # loop forever (autorun)
  python3 autorun.py --once    # one fetch, then exit
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

API_URL = "https://voip.ms/api/v1/rest.php"
HERE = Path(__file__).resolve().parent


def toronto_now() -> datetime:
    try:
        from zoneinfo import ZoneInfo

        return datetime.now(ZoneInfo("America/Toronto"))
    except Exception:
        return datetime.now(timezone.utc).astimezone()


def api_call(username: str, password: str, method: str, **params) -> dict:
    query = {"api_username": username, "api_password": password, "method": method}
    query.update({k: v for k, v in params.items() if v is not None})
    url = API_URL + "?" + urllib.parse.urlencode(query)
    req = urllib.request.Request(url, headers={"User-Agent": "voipms-dashboard-repo/1.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8", "replace"))


def first_dict(value):
    if isinstance(value, dict):
        return value
    if isinstance(value, list) and value and isinstance(value[0], dict):
        return value[0]
    return {}


def as_list(value):
    if isinstance(value, list):
        return value
    if isinstance(value, dict):
        return list(value.values())
    return []


def to_float(value, default=0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def to_int(value, default=0) -> int:
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return default


def truthy(value) -> bool:
    return str(value).strip().lower() in {"1", "yes", "true", "y", "on"}


def summarize_cdr(rows: list, did_numbers: set) -> tuple[dict, list]:
    answered = no_answer = failed = busy = inbound = outbound = 0
    seconds_total = 0
    cost_total = 0.0
    recent = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        disposition = str(row.get("disposition", "")).upper()
        if disposition == "ANSWERED":
            answered += 1
        elif disposition in {"NO ANSWER", "NOANSWER"}:
            no_answer += 1
        elif disposition == "BUSY":
            busy += 1
            failed += 1
        else:
            failed += 1
        destination = str(row.get("destination", ""))
        description = str(row.get("description", ""))
        is_inbound = description.upper().startswith("IN") or destination in did_numbers
        if is_inbound:
            inbound += 1
        else:
            outbound += 1
        seconds = to_int(row.get("seconds", row.get("duration", 0)))
        total = to_float(row.get("total", 0))
        seconds_total += seconds
        cost_total += total
        recent.append(
            {
                "date": str(row.get("date", "")),
                "callerid": str(row.get("callerid", "")),
                "destination": destination,
                "description": description,
                "disposition": disposition or "UNKNOWN",
                "durationSeconds": seconds,
                "total": total,
                "direction": "inbound" if is_inbound else "outbound",
            }
        )
    recent.sort(key=lambda c: c["date"], reverse=True)
    summary = {
        "total": len(recent),
        "answered": answered,
        "noAnswer": no_answer,
        "failed": failed,
        "busy": busy,
        "inbound": inbound,
        "outbound": outbound,
        "minutes": round(seconds_total / 60, 4),
        "cost": round(cost_total, 4),
    }
    return summary, recent[:50]


def build_snapshot(username: str, password: str, sip_account: str) -> dict:
    now = toronto_now()
    today = now.strftime("%Y-%m-%d")
    # VoIP.ms getCDR wants a numeric timezone offset (e.g. -5 for Toronto EST).
    offset_hours = int(now.utcoffset().total_seconds() // 3600) if now.utcoffset() else -5

    balance_resp = api_call(username, password, "getBalance")
    dids_resp = api_call(username, password, "getDIDsInfo")
    cdr_resp = api_call(
        username,
        password,
        "getCDR",
        date_from=today,
        date_to=today,
        answered=1,
        noanswer=1,
        busy=1,
        failed=1,
        timezone=offset_hours,
    )
    reg_resp = {}
    if sip_account:
        reg_resp = api_call(
            username, password, "getRegistrationStatus", account=sip_account
        )

    for name, resp in [
        ("getBalance", balance_resp),
        ("getDIDsInfo", dids_resp),
        ("getCDR", cdr_resp),
        ("getRegistrationStatus", reg_resp),
    ]:
        if resp and resp.get("status") not in (None, "success"):
            raise RuntimeError(f"{name}: {resp.get('status')}")

    balance_obj = first_dict(balance_resp.get("balance", balance_resp))
    balance = to_float(
        balance_obj.get("current_balance", balance_resp.get("current_balance", 0))
    )

    dids = []
    for d in as_list(dids_resp.get("dids", [])):
        if not isinstance(d, dict):
            continue
        dids.append(
            {
                "number": str(d.get("did", "")),
                "description": str(d.get("description", "")),
                "routing": str(d.get("routing", "")),
                "pop": str(d.get("pop", "")),
                "smsEnabled": truthy(d.get("sms_enabled", 0)),
                "nextBilling": str(d.get("next_billing", "")),
                "twoFactorStatus": "unknown",
            }
        )

    cdr_rows = as_list(cdr_resp.get("cdr", []))
    cdr_summary, recent = summarize_cdr(cdr_rows, {d["number"] for d in dids})

    reg = first_dict(
        reg_resp.get("registrations", reg_resp.get("registration", reg_resp))
    )
    registered = truthy(reg.get("registered", reg_resp.get("registered", "no")))

    return {
        "status": "ok",
        "measuredAt": now.isoformat(timespec="seconds"),
        "account": {
            "sipAccount": sip_account or "",
            "registered": registered,
            "server": str(reg.get("server_hostname", reg.get("server", ""))),
            "pop": str(reg.get("server_pop", reg.get("pop", ""))),
            "clientApp": str(reg.get("useragent", "")),
            "protocol": str(reg.get("transport", reg.get("protocol", ""))),
            "registerNext": str(reg.get("register_next", "")),
        },
        "balance": balance,
        "dids": dids,
        "cdr": cdr_summary,
        "recentCalls": recent,
    }


def write_atomic(path: Path, payload: dict) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def run_once(data_file: Path) -> int:
    username = os.environ.get("VOIPMS_API_USERNAME", "").strip()
    password = os.environ.get("VOIPMS_API_PASSWORD", "").strip()
    sip_account = os.environ.get("VOIPMS_SIP_ACCOUNT", "").strip()
    if not username or not password:
        payload = {
            "status": "not_configured",
            "measuredAt": toronto_now().isoformat(timespec="seconds"),
            "message": (
                "Définis VOIPMS_API_USERNAME et VOIPMS_API_PASSWORD "
                "dans l'environnement, puis relance autorun.py."
            ),
            "account": {"registered": False},
            "balance": None,
            "dids": [],
            "cdr": {"total": 0, "answered": 0, "noAnswer": 0, "failed": 0,
                    "inbound": 0, "outbound": 0, "minutes": 0, "cost": 0},
            "recentCalls": [],
        }
        write_atomic(data_file, payload)
        print("[autorun] Aucun identifiant API dans l'environnement.")
        print("[autorun] data.json écrit avec status=not_configured (aucun appel réseau).")
        return 0
    try:
        snapshot = build_snapshot(username, password, sip_account)
    except Exception as exc:  # keep last good data.json untouched on failure
        print(f"[autorun] Échec de la mesure: {exc}", file=sys.stderr)
        return 1
    write_atomic(data_file, snapshot)
    print(
        f"[autorun] {snapshot['measuredAt']} solde={snapshot['balance']} "
        f"appels={snapshot['cdr']['total']} -> {data_file}"
    )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="VoIP.ms dashboard autorun (phase 2)")
    parser.add_argument("--once", action="store_true", help="une seule mesure puis quitter")
    args = parser.parse_args()
    data_file = Path(os.environ.get("VOIPMS_DATA_FILE", HERE / "data.json"))
    if args.once:
        return run_once(data_file)
    poll = max(30, to_int(os.environ.get("VOIPMS_POLL_SECONDS", 120), 120))
    print(f"[autorun] Boucle toutes les {poll}s. Ctrl+C pour arrêter.")
    while True:
        run_once(data_file)
        time.sleep(poll)


if __name__ == "__main__":
    raise SystemExit(main())
