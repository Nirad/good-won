#!/usr/bin/env python3
"""Construit le payload `importsnapshot` (Good one) depuis les réponses
brutes de l'API VoIP.ms, de façon déterministe et correcte du premier coup.

Pourquoi : le cron `voipms-dashboard-live` recopiait les lignes CDR à la
main dans l'appel `importsnapshot` et échouait presque chaque run au
premier essai (ex. `disposition: 0` numérique au lieu d'une string,
`durationSeconds` en string, destination numérique), avant de corriger
et de réussir. Ici, aucun champ n'est recopié tel quel : chaque valeur
est coercée vers le type exact attendu par la validation.

Entrée (JSON, fichier ou stdin) — réponses brutes VoIP.ms :

    {
      "measuredAt": "2026-12-10T19:30:00-05:00",   // optionnel
      "account": "123456",                          // compte SIP principal
      "outgoingTested": true,                       // optionnel, défaut false
      "registration": { ... réponse getRegistrationStatus ... },
      "balance":      { ... réponse getBalance ... },
      "dids":         { ... réponse getDIDsInfo ... },
      "cdr":          { ... réponse getCDR ... }
    }

Les clés `getRegistrationStatus` / `getBalance` / `getDIDsInfo` /
`getCDR` sont aussi acceptées, de même que des listes/valeurs déjà
déballées. Une section absente donne des valeurs par défaut neutres;
une section présente avec un `status` autre que "success" fait échouer
le script (mieux vaut aucun snapshot qu'un snapshot faux).

Sortie (stdout ou -o) : le payload importsnapshot, prêt à passer tel
quel, sans retouche manuelle. Garanties de types :

  - recentCalls : max 50, plus récents d'abord; tous les champs sont
    des strings sauf `durationSeconds` (int) et `total` (float).
  - disposition : toujours une string parmi ANSWERED / NO ANSWER /
    BUSY / FAILED. Toute valeur numérique (0, 1, "0", ...), absente ou
    inconnue devient FAILED — les seules valeurs réelles observées sur
    le compte sont ANSWERED, NO ANSWER et FAILED (BUSY est la valeur
    VoIP.ms standard, comptée dans cdrFailed comme dans autorun.py).
  - agrégats CDR calculés sur TOUTES les lignes du jour, pas seulement
    les 50 affichées.

Aucun credential n'est lu ni écrit. Lecture seule : ce script ne touche
ni data.json, ni index.html, ni aucun cron.

Usage :
  python3 build_snapshot_payload.py raw.json > payload.json
  cat raw.json | python3 build_snapshot_payload.py - > payload.json
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path

MAX_RECENT_CALLS = 50

# Variantes connues -> disposition canonique. Tout le reste -> FAILED.
_DISPOSITIONS = {
    "ANSWERED": "ANSWERED",
    "ANSWER": "ANSWERED",
    "NO ANSWER": "NO ANSWER",
    "NOANSWER": "NO ANSWER",
    "NO_ANSWER": "NO ANSWER",
    "BUSY": "BUSY",
    "FAILED": "FAILED",
    "FAIL": "FAILED",
    "FAILURE": "FAILED",
    "CANCELLED": "FAILED",
    "CANCELED": "FAILED",
    "CANCEL": "FAILED",
    "CONGESTION": "FAILED",
    "CHANUNAVAIL": "FAILED",
}


class SnapshotInputError(ValueError):
    """Entrée inutilisable (ex. une réponse API en erreur)."""


def toronto_now_iso() -> str:
    try:
        from zoneinfo import ZoneInfo

        return datetime.now(ZoneInfo("America/Toronto")).isoformat(timespec="seconds")
    except Exception:
        return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def _is_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def to_str(value, default: str = "") -> str:
    """String propre : None -> défaut, 5145550100.0 -> '5145550100'."""
    if value is None:
        return default
    if isinstance(value, bool):
        return default
    if _is_number(value):
        if isinstance(value, float) and value.is_integer():
            return str(int(value))
        return str(value)
    return str(value).strip()


def to_float(value, default: float = 0.0) -> float:
    if isinstance(value, bool) or value is None:
        return default
    if _is_number(value):
        result = float(value)
    else:
        try:
            result = float(str(value).strip().replace(",", ".").replace("$", ""))
        except (TypeError, ValueError):
            return default
    return result if math.isfinite(result) else default


def to_int(value, default: int = 0) -> int:
    if isinstance(value, bool) or value is None:
        return default
    try:
        result = int(float(str(value).strip().replace(",", ".")))
    except (TypeError, ValueError, OverflowError):
        return default
    return result


def truthy(value) -> bool:
    if isinstance(value, bool):
        return value
    if _is_number(value):
        return value != 0
    return str(value).strip().lower() in {"1", "yes", "true", "y", "on"}


def normalize_disposition(value) -> str:
    """Toujours une string canonique; numérique/absent/inconnu -> FAILED."""
    if not isinstance(value, str):
        return "FAILED"
    return _DISPOSITIONS.get(value.strip().upper(), "FAILED")


def normalize_duration(value) -> int:
    """Secondes entières >= 0, que l'entrée soit int, float ou string."""
    return max(0, to_int(value, 0))


def first_dict(value) -> dict:
    if isinstance(value, dict):
        return value
    if isinstance(value, list) and value and isinstance(value[0], dict):
        return value[0]
    return {}


def as_list(value) -> list:
    if isinstance(value, list):
        return value
    if isinstance(value, dict):
        return [v for v in value.values() if isinstance(v, dict)]
    return []


def section(raw: dict, *names: str):
    """Première section présente; échec net si l'API a répondu en erreur."""
    for name in names:
        if name in raw and raw[name] is not None:
            value = raw[name]
            if isinstance(value, dict):
                status = value.get("status")
                if status not in (None, "success", "ok"):
                    raise SnapshotInputError(f"{name}: statut API {status!r}")
            return value
    return None


def format_did_number(value) -> str:
    digits = "".join(ch for ch in to_str(value) if ch.isdigit())
    if len(digits) == 11 and digits.startswith("1"):
        digits = digits[1:]
    if len(digits) == 10:
        return f"{digits[:3]}-{digits[3:6]}-{digits[6:]}"
    return to_str(value)


def build_dids(dids_section, raw: dict) -> tuple[list, set, str]:
    if isinstance(dids_section, dict):
        rows = as_list(dids_section.get("dids", []))
    else:
        rows = as_list(dids_section)
    dids, numbers, billings = [], set(), []
    for row in rows:
        if not isinstance(row, dict):
            continue
        number = format_did_number(row.get("number", row.get("did", "")))
        digits = "".join(ch for ch in number if ch.isdigit())
        if digits:
            numbers.add(digits)
        sms_enabled = truthy(row.get("smsEnabled", row.get("sms_enabled", 0)))
        sms_channels = to_str(
            row.get("smsChannels", row.get("sms_channels", raw.get("smsChannels", "")))
        )
        if not sms_channels and sms_enabled:
            sms_channels = "SIP + courriel"
        billing = to_str(row.get("nextBilling", row.get("next_billing", "")))
        if billing:
            billings.append(billing)
        dids.append(
            {
                "number": number,
                "city": to_str(row.get("city", row.get("description", ""))),
                "smsEnabled": sms_enabled,
                "smsChannels": sms_channels,
                "twofaStatus": to_str(
                    row.get("twofaStatus", row.get("twoFactorStatus", "unknown")),
                    "unknown",
                )
                or "unknown",
            }
        )
    next_billing = to_str(raw.get("nextBilling", "")) or (min(billings) if billings else "")
    return dids, numbers, next_billing


def build_calls(cdr_section, did_numbers: set) -> tuple[dict, list]:
    if isinstance(cdr_section, dict):
        rows = as_list(cdr_section.get("cdr", []))
    else:
        rows = as_list(cdr_section)
    answered = no_answer = failed = inbound = outbound = 0
    seconds_total = 0
    cost_total = 0.0
    calls = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        disposition = normalize_disposition(row.get("disposition"))
        if disposition == "ANSWERED":
            answered += 1
        elif disposition == "NO ANSWER":
            no_answer += 1
        else:  # FAILED et BUSY, comme autorun.py
            failed += 1
        destination = to_str(row.get("destination", ""))
        description = to_str(row.get("description", ""))
        dest_digits = "".join(ch for ch in destination if ch.isdigit())
        if description.upper().startswith("IN") or dest_digits in did_numbers:
            inbound += 1
        else:
            outbound += 1
        seconds = normalize_duration(
            row.get("seconds", row.get("durationSeconds", row.get("duration", 0)))
        )
        total = round(to_float(row.get("total", 0)), 4)
        seconds_total += seconds
        cost_total += total
        calls.append(
            {
                "date": to_str(row.get("date", "")),
                "callerid": to_str(row.get("callerid", row.get("caller_id", ""))),
                "destination": destination,
                "description": description,
                "disposition": disposition,
                "durationSeconds": seconds,
                "total": total,
            }
        )
    calls.sort(key=lambda c: c["date"], reverse=True)
    aggregates = {
        "cdrCallsToday": len(calls),
        "cdrAnswered": answered,
        "cdrNoAnswer": no_answer,
        "cdrFailed": failed,
        "cdrInbound": inbound,
        "cdrOutbound": outbound,
        "cdrMinutes": round(seconds_total / 60, 4),
        "cdrCostCad": round(cost_total, 4),
    }
    return aggregates, calls[:MAX_RECENT_CALLS]


def build_payload(raw) -> dict:
    """Réponses API brutes (dict) -> payload importsnapshot validé."""
    if not isinstance(raw, dict):
        raise SnapshotInputError("entrée JSON : un objet est attendu")
    if isinstance(raw.get("data"), dict) and "cdr" not in raw and "getCDR" not in raw:
        raw = raw["data"]

    registration = section(raw, "registration", "getRegistrationStatus")
    balance_section = section(raw, "balance", "getBalance")
    dids_section = section(raw, "dids", "getDIDsInfo")
    cdr_section = section(raw, "cdr", "getCDR")

    reg = {}
    if isinstance(registration, dict):
        reg = first_dict(
            registration.get("registrations", registration.get("registration", registration))
        )
    registered = truthy(
        reg.get("registered", registration.get("registered", "no"))
        if isinstance(registration, dict)
        else "no"
    )

    if isinstance(balance_section, dict):
        balance_obj = first_dict(balance_section.get("balance", balance_section))
        balance = to_float(
            balance_obj.get(
                "current_balance", balance_section.get("current_balance", 0)
            )
        )
    else:
        balance = to_float(balance_section, 0.0)

    dids, did_numbers, next_billing = build_dids(dids_section, raw)
    aggregates, recent_calls = build_calls(cdr_section, did_numbers)

    account_raw = raw.get("account", raw.get("sipAccount", reg.get("account", "")))
    if isinstance(account_raw, dict):
        account_raw = account_raw.get("sipAccount", account_raw.get("account", ""))
    pop = to_int(reg.get("server_pop", reg.get("pop", raw.get("pop", 0))), 0)
    if not pop and isinstance(dids_section, dict):
        for row in as_list(dids_section.get("dids", [])):
            if isinstance(row, dict) and to_int(row.get("pop", 0)):
                pop = to_int(row.get("pop", 0))
                break

    payload = {
        "measuredAt": to_str(raw.get("measuredAt", "")) or toronto_now_iso(),
        "account": to_str(account_raw),
        "registered": registered,
        "clientApp": to_str(reg.get("register_useragent", reg.get("useragent", reg.get("clientApp", "")))),
        "protocol": to_str(reg.get("register_transport", reg.get("transport", reg.get("protocol", "")))),
        "server": to_str(reg.get("server_hostname", reg.get("server", ""))),
        "pop": pop,
        "registerNext": to_str(reg.get("register_next", reg.get("registerNext", ""))),
        "balanceCad": round(balance, 4),
        **aggregates,
        "outgoingTested": truthy(raw.get("outgoingTested", False)),
        "nextBilling": next_billing,
        "dids": dids,
        "recentCalls": recent_calls,
    }
    validate_payload(payload)
    return payload


def validate_payload(payload: dict) -> None:
    """Garde-fou interne : si un type dérape, on échoue ici, pas à l'import."""
    assert isinstance(payload["measuredAt"], str) and payload["measuredAt"]
    assert isinstance(payload["account"], str)
    assert isinstance(payload["registered"], bool)
    assert isinstance(payload["outgoingTested"], bool)
    assert isinstance(payload["pop"], int) and not isinstance(payload["pop"], bool)
    for key in ("balanceCad", "cdrMinutes", "cdrCostCad"):
        assert isinstance(payload[key], float) and math.isfinite(payload[key]), key
    for key in (
        "cdrCallsToday", "cdrAnswered", "cdrNoAnswer",
        "cdrFailed", "cdrInbound", "cdrOutbound",
    ):
        assert isinstance(payload[key], int), key
    assert len(payload["recentCalls"]) <= MAX_RECENT_CALLS
    for call in payload["recentCalls"]:
        for key in ("date", "callerid", "destination", "description", "disposition"):
            assert isinstance(call[key], str), (key, call)
        assert isinstance(call["durationSeconds"], int)
        assert isinstance(call["total"], float) and math.isfinite(call["total"])


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        description="Payload importsnapshot déterministe depuis les réponses VoIP.ms brutes"
    )
    parser.add_argument("input", nargs="?", default="-",
                        help="fichier JSON d'entrée (défaut : stdin)")
    parser.add_argument("-o", "--output", help="fichier de sortie (défaut : stdout)")
    args = parser.parse_args(argv)
    try:
        text = sys.stdin.read() if args.input == "-" else Path(args.input).read_text(encoding="utf-8")
        payload = build_payload(json.loads(text))
    except (OSError, json.JSONDecodeError, SnapshotInputError) as exc:
        print(f"[build_snapshot_payload] {exc}", file=sys.stderr)
        return 1
    out = json.dumps(payload, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    if args.output:
        Path(args.output).write_text(out, encoding="utf-8")
    else:
        sys.stdout.write(out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
