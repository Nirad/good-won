"""Real VoIP.ms administration endpoint (Vercel Python serverless).

Credentials come ONLY from Vercel environment variables set by the owner:
  VOIPMS_API_USERNAME, VOIPMS_API_PASSWORD, VOIPMS_SIP_ACCOUNT, ADMIN_PASSWORD
  SIPERB_PAT (optional) — Personal Access Token Siperb, read ONLY by the
  public_phone_state action; absent means that action honestly reports
  configured:false.
  SIPERB_DEVICE_TOKEN (optional) — Device Token of the Siperb Script
  device used by the ADMIN action phone_bootstrap (native web phone);
  absent means that action honestly reports deviceConfigured:false.
  GW_ALERT_KEY (optional) — shared secret of the Termux phone lane
  (actions phone_alert / phone_snapshot and the raw POST
  /api/phone-alert, header X-GW-Alert-Key); absent means that lane
  honestly answers 503 not_configured. Never the admin password:
  the phone never holds it.
  GW_WORKER_KEY (optional) — dedicated key of the Vercel-native
  worker cycle (action worker_cycle, same X-GW-Alert-Key header);
  when set, it replaces GW_ALERT_KEY for that action only, so the
  external pinger that triggers the cycle never holds the phone
  key. Absent, worker_cycle falls back to GW_ALERT_KEY.
  UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN (optional) — L2
  shared cache (Upstash Redis via the Vercel Marketplace); the
  integration injects them as KV_REST_API_URL / KV_REST_API_TOKEN.
  Absent means the in-process L1 caches behave exactly as before
  (the L2 layer is fail-open, see the KV section below).
  Never hardcode or log any of them. POST JSON {"action": ..., "params": {...}} with
header X-Admin-Password. Allowlisted actions only; no order/cancel/delete/
billing actions, no arbitrary method passthrough.
"""
import csv
import hashlib
import hmac
import io
import json
import math
import os
import re
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler

API_URL = "https://voip.ms/api/v1/rest.php"
REQUIRED_ENV = ("VOIPMS_API_USERNAME", "VOIPMS_API_PASSWORD", "ADMIN_PASSWORD")
ALL_ENV = REQUIRED_ENV + ("VOIPMS_SIP_ACCOUNT",)
MAX_BODY = 65536
DID_RE = re.compile(r"^\d{10}$")
DST_RE = re.compile(r"^1?\d{10}$")
POP_RE = re.compile(r"^\d{1,4}$")
ROUTING_RE = re.compile(
    r"^(account|subaccount|queue|ringgroup|ivr|voicemail|callback|forwarding|trunk)"
    r":[A-Za-z0-9_.\-]{1,64}$"
)
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
SIP_RE = re.compile(r"^[A-Za-z0-9_.\-]{1,64}$")


def env(name):
    return os.environ.get(name, "").strip()


def missing_env():
    return [name for name in REQUIRED_ENV if not env(name)]


VOIPMS_ERROR_MESSAGES = {
    "ip_not_enabled": (
        "IP de sortie Vercel non autorisée chez VoIP.ms (ip_not_enabled) : "
        "autorise l'IP de sortie de Vercel dans le portail VoIP.ms "
        "(Enable IP Addresses), puis réessaie. "
        "Cette IP n'est pas garantie fixe."
    ),
    "invalid_credentials": (
        "Mot de passe API VoIP.ms refusé (invalid_credentials) : le mot "
        "de passe API ne correspond pas à celui du portail VoIP.ms. "
        "S'il a été changé dans le portail, mets à jour la variable "
        "d'environnement VOIPMS_API_PASSWORD dans Vercel, puis redéploie."
    ),
}
STATUS_CODE_RE = re.compile(r"^[a-z0-9_]{1,64}$")


class VoipmsError(Exception):
    """VoIP.ms returned a non-success status (e.g. ip_not_enabled)."""

    def __init__(self, code):
        self.code = code
        super().__init__(
            VOIPMS_ERROR_MESSAGES.get(code, "VoIP.ms a retourné une erreur : " + code)
        )


class SmsDeliveryStateUnknown(Exception):
    """Current SMS delivery state unreadable: refuse the write."""


def sanitize(value):
    """Strip credential echoes recursively."""
    if isinstance(value, dict):
        return {
            k: sanitize(v)
            for k, v in value.items()
            if k.lower() not in ("api_password", "password", "api_username")
        }
    if isinstance(value, list):
        return [sanitize(v) for v in value]
    return value


def api_call(method, **params):
    query = {
        "api_username": env("VOIPMS_API_USERNAME"),
        "api_password": env("VOIPMS_API_PASSWORD"),
        "method": method,
    }
    query.update({k: v for k, v in params.items() if v is not None})
    url = API_URL + "?" + urllib.parse.urlencode(query)
    req = urllib.request.Request(url, headers={"User-Agent": "good-one-admin/1.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        result = sanitize(json.loads(resp.read().decode("utf-8", "replace")))
    if isinstance(result, dict):
        status = result.get("status")
        if status not in (None, "success"):
            code = str(status)
            raise VoipmsError(code if STATUS_CODE_RE.match(code) else "voipms_error")
    return result


def toronto_today():
    try:
        from zoneinfo import ZoneInfo

        return datetime.now(ZoneInfo("America/Toronto")).strftime("%Y-%m-%d")
    except Exception:
        return datetime.now(timezone.utc).strftime("%Y-%m-%d")


class BadParams(Exception):
    pass


def need_did(params):
    did = str(params.get("did", "")).strip()
    if not DID_RE.match(did):
        raise BadParams("did doit contenir exactement 10 chiffres")
    return did


def as_bool(value, name):
    if isinstance(value, bool):
        return value
    if value in (1, "1", "true", "yes", "on"):
        return True
    if value in (0, "0", "false", "no", "off", None):
        return False
    raise BadParams(name + " doit être booléen")


def call_tolerant(method, **params):
    try:
        return {"ok": True, "result": api_call(method, **params)}
    except VoipmsError as exc:
        return {"ok": False, "error": exc.code, "message": str(exc)}
    except Exception as exc:  # per-call error, never credentials in message
        return {"ok": False, "error": type(exc).__name__ + ": " + str(exc)[:200]}


def do_ip(params):
    # Read-only: VoIP.ms reports the caller IP (here, Vercel egress),
    # which is what must be added to Enable IP Addresses in the portal.
    return api_call("getIP")


def do_ip_status(params):
    # Read-only allowlist diagnostic. The VoIP.ms API exposes NO method
    # to read or edit its own IP allowlist (probed 2026-12-11: getIPs,
    # getAllowedIPs, getIPAddresses, getEnabledIPs, getApiIPs,
    # getWhitelist, getIPWhitelist all return invalid_method); the list
    # lives only in the portal (SOAP & REST/JSON API -> Enable IP
    # Addresses). What the API can do: getIP bypasses the allowlist and
    # reports the caller IP (here, Vercel egress), and a normal method
    # (getBalance) tells whether that egress IP is currently allowed.
    ip_part = call_tolerant("getIP")
    bal_part = call_tolerant("getBalance")
    egress = None
    if ip_part.get("ok"):
        egress = (ip_part.get("result") or {}).get("ip")
    if bal_part.get("ok"):
        allowed = True
    elif bal_part.get("error") == "ip_not_enabled":
        allowed = False
    else:
        allowed = None
    result = {
        "egressIp": egress,
        "allowed": allowed,
        "balanceError": None if bal_part.get("ok") else bal_part.get("error"),
    }
    if params.get("ranges"):
        # À la demande seulement : la section Liste blanche peut
        # demander les plages AWS officielles (voir get_aws_ranges).
        # Sans le paramètre, aucun fetch externe n'est fait.
        ranges, source, stale = get_aws_ranges()
        if ranges is not None:
            result["awsRanges"] = ranges
            result["awsSource"] = source
            result["awsStale"] = stale
        else:
            result["awsError"] = (
                "Plages AWS indisponibles pour le moment "
                "(source officielle injoignable)."
            )
    return result


def call_subaccounts():
    # getSubAccounts sans paramètre = tous les sous-comptes (le paramètre
    # optionnel "account" ne sert qu'à en cibler un précis). Quand le compte
    # n'a que le compte SIP principal et aucun sous-compte, VoIP.ms répond
    # status "no_account" au lieu de success + liste vide : c'est un état
    # vide normal, pas une erreur. On le normalise ici, pour cette méthode
    # seulement; tout autre statut reste une erreur.
    part = call_tolerant("getSubAccounts")
    if not part["ok"] and part.get("error") == "no_account":
        return {
            "ok": True,
            "empty": True,
            "result": {"status": "success", "subaccounts": []},
            "message": "Aucun sous-compte (compte principal seulement).",
        }
    return part


def call_cdr(date_from, date_to, tz):
    # getCDR répond status "no_cdr" quand il n'y a aucun appel dans la
    # période (état vide normal, fréquent juste après minuit) au lieu de
    # success + liste vide. Le normaliser ici seulement : sans ça,
    # l'endpoint snapshot public retournait 502 les jours sans appel,
    # après plusieurs secondes d'attente, et le tableau restait figé
    # sur son repli. Tout autre statut reste une erreur.
    try:
        return api_call(
            "getCDR", date_from=date_from, date_to=date_to, answered=1,
            noanswer=1, busy=1, failed=1, timezone=tz,
        )
    except VoipmsError as exc:
        if exc.code == "no_cdr":
            return {"status": "success", "cdr": []}
        raise


def _status_dids():
    """getDIDsInfo via le cache partagé (TTL 600 s, L1 + L2).

    La liste des numéros change rarement et l'appel coûte ~5 s chez
    VoIP.ms; le snapshot et les autres vues gardent le cache chaud.
    Même forme de réponse que call_tolerant; les replis du cache
    (dernière liste connue) s'appliquent avant toute erreur.
    """
    try:
        return {"ok": True, "result": get_dids_info()}
    except VoipmsError as exc:
        return {"ok": False, "error": exc.code, "message": str(exc)}
    except Exception as exc:  # même contrat que call_tolerant
        return {"ok": False,
                "error": type(exc).__name__ + ": " + str(exc)[:200]}


def do_status(params):
    sip = env("VOIPMS_SIP_ACCOUNT")
    # Les 4 lectures sont indépendantes : en séquence, la connexion
    # coûtait ~18 s mesurés (4 à 5,5 s par appel VoIP.ms le
    # 2026-12-12); en parallèle, elle coûte l'appel le plus lent.
    jobs = {
        "balance": lambda: call_tolerant("getBalance"),
        "dids": _status_dids,
        "subaccounts": call_subaccounts,
    }
    if sip:
        jobs["registration"] = (
            lambda: call_tolerant("getRegistrationStatus", account=sip))
    parts = {}
    with ThreadPoolExecutor(max_workers=4) as pool:
        futures = {key: pool.submit(fn) for key, fn in jobs.items()}
        for key, future in futures.items():
            parts[key] = future.result()
    result = {
        "balance": parts["balance"],
        "dids": parts["dids"],
        "registration": parts.get("registration", {
            "ok": False, "error": "VOIPMS_SIP_ACCOUNT manquant"}),
        "subaccounts": parts["subaccounts"],
    }
    if any(
        isinstance(part, dict) and part.get("error") == "ip_not_enabled"
        for part in result.values()
    ):
        result["error"] = "ip_not_enabled"
        result["message"] = VOIPMS_ERROR_MESSAGES["ip_not_enabled"]
    return result


def do_cdr(params):
    today = toronto_today()
    return call_cdr(today, today, -5)


# --- Caches perf (Phase 1, 2026-12-11) ---------------------------------
# Mesures du 2026-12-11 (PERF-API-VS-SNAPSHOT.md) : getDIDsInfo coûte
# ~6,3 s médiane chez VoIP.ms et la liste des numéros change rarement.
# Cache en processus, TTL 600 s, partagé par calls/public_calls/sms et
# le snapshot : au-delà du TTL, un rafraîchissement est tenté, mais si
# VoIP.ms échoue, la dernière liste connue est servie plutôt que de
# faire échouer l'appelant (repli honnête : une classification
# entrant/sortant légèrement datée vaut mieux qu'un écran en erreur).
# Sans aucune liste connue, l'erreur remonte comme avant. Le cache ne
# survit pas aux cold starts serverless; il profite aux instances
# chaudes, qui servent le trafic réel.
DID_CACHE_TTL = 600.0
_DID_CACHE = {"at": 0.0, "payload": None}

# Réponses calls/public_calls cachées 120 s à paramètres identiques
# (pagination, retour d'onglet) — fenêtre alignée sur le sondage aux
# 2 minutes qui réchauffe ces vues — et conservées 1 h comme repli :
# si VoIP.ms tombe ou dépasse son timeout, la dernière réponse connue
# est servie avec stale=true et son âge, jamais une erreur nue.
CALLS_CACHE_TTL = 120.0
CALLS_CACHE_FALLBACK_MAX_AGE = 3600.0
_CALLS_CACHE = {}


def _reset_perf_caches():
    """Vide les caches perf (isolation des tests, diagnostics)."""
    _AUTH_FAIL.update(count=0, until=0.0, last=0.0)
    _DID_CACHE.update(at=0.0, payload=None)
    _CALLS_CACHE.clear()
    _CDRRANGE_CACHE.clear()
    _SMSRANGE_CACHE.clear()
    _TXRANGE_CACHE.clear()
    _RECORDINGS_CACHE.clear()
    _DIRECTORY_CACHE.clear()
    _SETTINGS_CACHE.update(at=0.0, data=None)
    _AWS_CACHE.update(at=0.0, ranges=None, source="")
    _SMS_META_CACHE.update(at=0.0, payload=None)
    _ACTIVITY_CACHE.update(at=0.0, payload=None)
    _HEALTH_QC_CACHE.update(at=0.0, payload=None)
    _PHONE_STATE_CACHE.update(at=0.0, payload=None)
    _SIPERB_SESSION.update(at=0.0, user_id="", token="")
    _KV_STATE.update(down_until=0.0)


# --- Cache L2 partagé : Upstash Redis (Phase 4, 2026-12-11) --------
# Les caches en processus ci-dessus vivent dans la mémoire d'UNE
# instance de fonction : chaque instance froide repartait à zéro et
# son premier visiteur payait la reconstruction VoIP.ms complète
# (~5,6-7,4 s mesurés, voir EVAL-CACHE-STOCKAGE.md). Le L2 est un
# Redis REST (Upstash, palier gratuit, créé via la Marketplace
# Vercel) partagé par toutes les instances, branché DERRIÈRE le L1 :
# lecture L1 -> L2 -> reconstruction; écriture L2 à chaque
# reconstruction réussie. FAIL-OPEN TOTAL : variables absentes,
# erreur ou lenteur (> 300 ms) de Redis = le comportement actuel,
# bit pour bit; un coupe-circuit en processus suspend le L2 30 s
# après un échec, pour ne pas repayer le timeout à chaque requête.
# Contenu : uniquement les mêmes métadonnées/agrégats que les
# actions publiques servent déjà (snapshot sanitisé, liste DID déjà
# sanitisée par api_call, résultats calls) — aucun secret, aucun
# corps de SMS. Chaque valeur est une enveloppe {"at", "data"} : le
# TTL Redis borne la rétention (1 h, comme les replis stale du L1),
# l'âge dans l'enveloppe décide de la fraîcheur, comme en L1.
KV_TIMEOUT = 0.3
KV_BREAKER_SECONDS = 30.0
KV_STALE_MAX_AGE = 3600.0
KV_SNAPSHOT_KEY = "gw:snapshot"
KV_DIDS_KEY = "gw:dids"
_KV_STATE = {"down_until": 0.0}


def _kv_config():
    base = env("UPSTASH_REDIS_REST_URL") or env("KV_REST_API_URL")
    token = env("UPSTASH_REDIS_REST_TOKEN") or env("KV_REST_API_TOKEN")
    if not base or not token:
        return None
    return base.rstrip("/"), token


def _kv_command(command):
    """Une commande Redis via l'API REST Upstash; None sur échec.

    Fail-open : configuration absente, coupe-circuit ouvert, erreur
    réseau/HTTP, timeout ou réponse inattendue donnent tous None,
    et l'appelant poursuit exactement comme sans L2.
    """
    config = _kv_config()
    if config is None or time.time() < _KV_STATE["down_until"]:
        return None
    base, token = config
    req = urllib.request.Request(
        base,
        data=json.dumps(command).encode(),
        headers={
            "Authorization": "Bearer " + token,
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=KV_TIMEOUT) as resp:
            payload = json.loads(resp.read().decode("utf-8", "replace"))
    except Exception:
        _KV_STATE["down_until"] = time.time() + KV_BREAKER_SECONDS
        return None
    if not isinstance(payload, dict) or "result" not in payload:
        _KV_STATE["down_until"] = time.time() + KV_BREAKER_SECONDS
        return None
    return payload["result"]


def _kv_get_envelope(key):
    """Enveloppe {"at": epoch, "data": ...} lue du L2, ou None."""
    raw = _kv_command(["GET", key])
    if not isinstance(raw, str):
        return None
    try:
        envelope = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(envelope, dict) or "at" not in envelope \
            or "data" not in envelope:
        return None
    return envelope


def _kv_set_envelope(key, data, ttl):
    """Écrit l'enveloppe dans le L2; tout échec est silencieux."""
    envelope = json.dumps(
        {"at": time.time(), "data": data}, ensure_ascii=False)
    _kv_command(["SET", key, envelope, "EX", max(1, int(ttl))])


def _kv_calls_key(key):
    # La clé L1 d'appels est un JSON de paramètres (texte de
    # recherche inclus, longueur libre) : le L2 la hache.
    return "gw:calls:" + hashlib.sha256(key.encode()).hexdigest()


# --- Journal du serveur (Admin → Système) ---------------------------
# Événements d'administration du cache (purges, archivages, réglages)
# gardés dans Redis sous « gw:log » : entrées JSON, plus récent
# d'abord, plafond LOG_MAX entrées, expiration alignée sur la
# rétention des plages (_cdrrange_ttl). Fail-open total, comme tout
# le L2 : un Redis absent ou en erreur ne casse jamais l'action
# journalisée. Le journal est une copie périssable, pas une source
# de vérité; il n'est ni listé ni purgé via gw:adminfail:*.
LOG_KEY = "gw:log"
LOG_MAX = 200
LOG_READ = 50


def _log_event(kind, detail):
    entry = {"at": toronto_now().isoformat(), "kind": str(kind),
             "detail": detail}
    if _kv_command(["LPUSH", LOG_KEY,
                    json.dumps(entry, ensure_ascii=False)]) is None:
        return
    _kv_command(["LTRIM", LOG_KEY, "0", str(LOG_MAX - 1)])
    _kv_command(["EXPIRE", LOG_KEY, str(int(_cdrrange_ttl()))])


def do_server_log(params):
    raw = _kv_command(["LRANGE", LOG_KEY, "0", str(LOG_READ - 1)])
    if not isinstance(raw, list):
        return {"available": False, "events": []}
    events = []
    for item in raw:
        try:
            entry = json.loads(item)
        except (TypeError, ValueError):
            continue
        if isinstance(entry, dict):
            events.append(entry)
    return {"available": True, "events": events}


# --- Admin du cache serveur (Admin → Compte VoIP.ms) ----------------
# Taille et purge des caches L2 (Redis), derrière le mot de passe
# admin. Groupes = les préfixes « gw: » des données du tableau; la
# protection anti-force-brute (gw:adminfail:*) n'en fait PAS partie :
# la purger affaiblirait la sécurité, elle n'est ni listée ni purgée.
CACHE_GROUPS = (
    ("snapshot", "gw:snapshot", "Photo du tableau"),
    ("dids", "gw:dids", "Numéros (DID)"),
    ("calls", "gw:calls:*", "Réponses appels (filtres et pages)"),
    ("cdrrange", "gw:cdrrange:*", "Plages CDR préchargées (30 j)"),
    ("sms", "gw:smsrange:*", "SMS archivés"),
    ("transactions", "gw:txrange:*", "Transactions archivées"),
    ("recordings", "gw:recordings:*", "Enregistrements (liste)"),
    ("directory", "gw:directory:*", "Répertoire"),
    ("log", "gw:log", "Journal du serveur"),
)
CACHE_SCAN_CAP = 300


def _kv_scan_keys(pattern):
    """Clés Redis d'un motif via SCAN; None si le L2 ne répond pas."""
    keys = []
    cursor = "0"
    for _ in range(60):
        res = _kv_command(["SCAN", cursor, "MATCH", pattern,
                           "COUNT", "100"])
        if not isinstance(res, list) or len(res) != 2:
            return None
        cursor = str(res[0])
        batch = res[1] if isinstance(res[1], list) else []
        keys.extend(str(k) for k in batch)
        if cursor == "0" or len(keys) >= CACHE_SCAN_CAP:
            break
    return keys[:CACHE_SCAN_CAP]


def _fmt_bytes(n):
    if n < 1024:
        return str(n) + " o"
    if n < 1024 * 1024:
        return ("%.1f" % (n / 1024.0)).replace(".", ",") + " Ko"
    return ("%.2f" % (n / 1048576.0)).replace(".", ",") + " Mo"


def do_cache_info(params):
    groups = []
    total_keys = 0
    total_bytes = 0
    for gid, pattern, label in CACHE_GROUPS:
        keys = _kv_scan_keys(pattern)
        if keys is None:
            return {"available": False,
                    "message": "Cache Redis injoignable ou non configuré."}
        size = 0
        log_events = None
        if gid == "log" and keys:
            # Liste Redis : STRLEN ne s'applique pas; la taille est
            # la somme des entrées JSON, comptées au passage.
            raw = _kv_command(["LRANGE", keys[0], "0", "-1"])
            entries = raw if isinstance(raw, list) else []
            log_events = len(entries)
            size = sum(len(str(x).encode("utf-8")) for x in entries)
        else:
            for key in keys:
                n = _kv_command(["STRLEN", key])
                if isinstance(n, int):
                    size += n
        group = {"id": gid, "label": label, "keys": len(keys),
                 "bytes": size, "sizeLabel": _fmt_bytes(size)}
        if log_events is not None:
            group["events"] = log_events
        if gid == "cdrrange":
            ranges = []
            for key in keys:
                ttl = _kv_command(["TTL", key])
                ranges.append({
                    "range": key[len("gw:cdrrange:"):],
                    "ttlDays": (round(ttl / 86400.0, 1)
                                if isinstance(ttl, int) and ttl >= 0
                                else None),
                })
            group["ranges"] = sorted(ranges, key=lambda r: r["range"])
        groups.append(group)
        total_keys += len(keys)
        total_bytes += size
    return {"available": True, "groups": groups, "totalKeys": total_keys,
            "totalBytes": total_bytes,
            "totalSizeLabel": _fmt_bytes(total_bytes),
            "settings": _cache_settings(),
            "region": env("VERCEL_REGION"),
            "serverTime": toronto_now().strftime("%Y-%m-%d %H:%M:%S"),
            "l1": {"calls": len(_CALLS_CACHE),
                   "cdrrange": len(_CDRRANGE_CACHE),
                   "smsrange": len(_SMSRANGE_CACHE),
                   "txrange": len(_TXRANGE_CACHE)}}


def do_cache_purge(params):
    scope = str(params.get("scope", "all") or "all").strip().lower()
    valid = {g[0] for g in CACHE_GROUPS} | {"all"}
    if scope not in valid:
        raise BadParams("scope doit valoir all, snapshot, dids, "
                        "calls, cdrrange, sms, transactions, "
                        "recordings, directory ou log")
    selected = [g for g in CACHE_GROUPS if scope == "all" or g[0] == scope]
    deleted = 0
    kv_ok = True
    for gid, pattern, _label in selected:
        keys = _kv_scan_keys(pattern)
        if keys is None:
            kv_ok = False
            continue
        for i in range(0, len(keys), 50):
            n = _kv_command(["DEL"] + keys[i:i + 50])
            if isinstance(n, int):
                deleted += n
            else:
                kv_ok = False
    # L1 de cette instance : vidé aux mêmes scopes, toujours.
    if scope in ("all", "calls"):
        _CALLS_CACHE.clear()
    if scope in ("all", "cdrrange"):
        _CDRRANGE_CACHE.clear()
    if scope in ("all", "sms"):
        _SMSRANGE_CACHE.clear()
    if scope in ("all", "transactions"):
        _TXRANGE_CACHE.clear()
    if scope in ("all", "recordings"):
        _RECORDINGS_CACHE.clear()
    if scope in ("all", "directory"):
        _DIRECTORY_CACHE.clear()
    if scope in ("all", "snapshot"):
        _SNAP_CACHE.update(at=0.0, payload=None)
    if scope in ("all", "dids"):
        _DID_CACHE.update(at=0.0, payload=None)
    _log_event("cache_purge", {"scope": scope, "deleted": deleted})
    return {"available": kv_ok, "scope": scope, "deleted": deleted}


# --- Réglages du cache (Admin → Système) ----------------------------
# Gardés dans Redis (clé gw:settings, JSON brut, sans expiration),
# lus avec un petit cache mémoire de 30 s. Défauts = les constantes
# historiques; bornes validées à l'écriture comme à la lecture.
SETTINGS_KEY = "gw:settings"
_SETTINGS_CACHE = {"at": 0.0, "data": None}
SETTINGS_BOUNDS = {
    "cdrrange_days": (1, 365),
    "calls_ttl_s": (60, 86400),
    "stale_ttl_s": (300, 86400),
    "snap_history_days": (1, 90),
}


def _settings_defaults():
    return {
        "cdrrange_days": int(CDRRANGE_TTL // 86400),
        "calls_ttl_s": int(CALLS_CACHE_FALLBACK_MAX_AGE),
        "stale_ttl_s": int(KV_STALE_MAX_AGE),
        "snap_history_days": 7,
    }


def _clean_settings(raw):
    out = _settings_defaults()
    if isinstance(raw, dict):
        for key, (lo, hi) in SETTINGS_BOUNDS.items():
            value = raw.get(key)
            if isinstance(value, (int, float)) \
                    and not isinstance(value, bool):
                out[key] = max(lo, min(hi, int(value)))
    return out


def _cache_settings():
    now = time.time()
    cached = _SETTINGS_CACHE["data"]
    if cached is not None and now - _SETTINGS_CACHE["at"] < 30.0:
        return cached
    settings = _settings_defaults()
    raw = _kv_command(["GET", SETTINGS_KEY])
    if isinstance(raw, str):
        try:
            settings = _clean_settings(json.loads(raw))
        except Exception:
            pass
    _SETTINGS_CACHE.update(at=now, data=settings)
    return settings


def _cdrrange_ttl():
    return _cache_settings()["cdrrange_days"] * 86400.0


def _calls_ttl():
    return float(_cache_settings()["calls_ttl_s"])


def _stale_ttl():
    return float(_cache_settings()["stale_ttl_s"])


def do_cache_settings_set(params):
    merged = dict(_cache_settings())
    for key, (lo, hi) in SETTINGS_BOUNDS.items():
        if key in params:
            try:
                value = int(params[key])
            except (TypeError, ValueError):
                raise BadParams(key + " doit être un nombre entier")
            if value < lo or value > hi:
                raise BadParams(
                    "%s doit être entre %d et %d" % (key, lo, hi))
            merged[key] = value
    if _kv_command(["SET", SETTINGS_KEY,
                    json.dumps(merged)]) is None:
        return {"available": False, "settings": merged,
                "message": "Redis injoignable : réglages non "
                           "enregistrés."}
    _SETTINGS_CACHE.update(at=time.time(), data=merged)
    _log_event("cache_settings_set", {"settings": merged})
    return {"available": True, "settings": merged}


def _archive_month_chunks(start, end):
    """Découpe [start, end] (dates) en tranches de MOIS CALENDAIRES.

    Jamais de tranche par jour : chaque tranche va d'un début (le 1er
    du mois ou le début de la période) à une fin (la fin du mois ou la
    fin de la période). Les bords de période peuvent donc être des
    tranches partielles, y compris d'un seul jour.
    """
    chunks = []
    cur = start
    while cur <= end:
        if cur.month == 12:
            next_month = cur.replace(year=cur.year + 1, month=1, day=1)
        else:
            next_month = cur.replace(month=cur.month + 1, day=1)
        chunk_end = min(next_month - timedelta(days=1), end)
        chunks.append((cur, chunk_end))
        cur = chunk_end + timedelta(days=1)
    return chunks


def do_archive_warm(params):
    """Archive systématique des CDR fermés, par mois calendaires.

    Période : d'aujourd'hui (Toronto) moins « cdrrange_days » jours,
    jusqu'à hier — donc uniquement des plages fermées, immuables.
    Chaque tranche passe par _cdr_rows : un seul appel VoIP.ms par
    tranche non cachée, puis la copie vit dans Redis avec le TTL des
    réglages (périssable, purgeable via cache_purge). Lectures
    seulement chez VoIP.ms; aucune écriture au compte.
    """
    days = _cache_settings()["cdrrange_days"]
    today_str = toronto_today()
    today = datetime.strptime(today_str, "%Y-%m-%d").date()
    end = today - timedelta(days=1)
    start = today - timedelta(days=days)
    chunks = _archive_month_chunks(start, end)[-13:]
    out = []
    total = 0
    for chunk_from, chunk_to in chunks:
        rows = _cdr_rows(chunk_from.strftime("%Y-%m-%d"),
                         chunk_to.strftime("%Y-%m-%d"), today_str)
        out.append({"from": chunk_from.strftime("%Y-%m-%d"),
                    "to": chunk_to.strftime("%Y-%m-%d"),
                    "rows": len(rows)})
        total += len(rows)
    _log_event("archive_warm",
               {"days": days, "chunks": len(out), "totalRows": total})
    return {"chunks": out, "totalRows": total, "days": days}


# --- Archives SMS (Admin → Système) ---------------------------------
# Même patron que les archives CDR : les SMS des plages fermées sont
# copiés par tranches de mois calendaires sous « gw:smsrange:<from>:
# <to> » (L1 mémoire + L2 Redis, TTL _cdrrange_ttl), après un seul
# passage de lectures getSMS (une par DID du compte, lecture seule).
# Les originaux restent chez VoIP.ms; la copie est périssable et
# purgeable (scope « sms » de cache_purge).
_SMSRANGE_CACHE = {}


def _sms_account_dids():
    info = get_dids_info()
    return [
        str(r.get("did", ""))
        for r in _rows(info.get("dids", []) if isinstance(info, dict) else [])
        if DID_RE.match(str(r.get("did", "")))
    ][:10]


def _sms_fetch_range(date_from, date_to):
    """Lecture live fusionnée d'une plage : un getSMS par DID."""
    merged = []
    for one in _sms_account_dids():
        resp = call_list("getSMS", "sms", ("no_sms",), did=one,
                         **{"from": date_from, "to": date_to})
        merged.extend(_rows(resp.get("sms", [])))
    return merged


def _sms_rows(date_from, date_to, today_str):
    # Miroir de _cdr_rows pour les SMS : plage FERMÉE (to <
    # aujourd'hui) cachée L1 + L2 « gw:smsrange:<from>:<to> » après
    # un seul passage de lectures; plage incluant aujourd'hui lue en
    # direct, sans cache, comme avant.
    if date_to >= today_str:
        return _sms_fetch_range(date_from, date_to)
    key = date_from + ":" + date_to
    now = time.time()
    entry = _SMSRANGE_CACHE.get(key)
    if entry is not None and now - entry["at"] < _cdrrange_ttl():
        return entry["rows"]
    envelope = _kv_get_envelope("gw:smsrange:" + key)
    if envelope is not None and now - envelope["at"] < _cdrrange_ttl():
        rows = envelope["data"]
        if len(_SMSRANGE_CACHE) > 32:
            _SMSRANGE_CACHE.clear()
        _SMSRANGE_CACHE[key] = {"at": envelope["at"], "rows": rows}
        return rows
    rows = _sms_fetch_range(date_from, date_to)
    if len(_SMSRANGE_CACHE) > 32:
        _SMSRANGE_CACHE.clear()
    _SMSRANGE_CACHE[key] = {"at": now, "rows": rows}
    _kv_set_envelope("gw:smsrange:" + key, rows, _cdrrange_ttl())
    return rows


def _sms_cached_rows(date_from, date_to, dids):
    """Lignes SMS brutes des archives « gw:smsrange:* » si elles
    couvrent ENTIÈREMENT [date_from, date_to]; None au moindre doute
    (couverture partielle, enveloppe absente ou illisible, DID hors
    compte, date de ligne malformée) — l'appelant retombe alors sur
    la lecture live, inchangée."""
    account = _sms_account_dids()
    if any(one not in account for one in dids):
        return None
    keys = _kv_scan_keys("gw:smsrange:*")
    if not keys:
        return None
    spans = []
    for key in keys:
        parts = key[len("gw:smsrange:"):].split(":")
        if len(parts) != 2:
            return None
        spans.append((parts[0], parts[1], key))
    spans.sort()
    needed = []
    cursor = date_from
    for span_from, span_to, key in spans:
        if span_from > cursor:
            break
        if span_to < cursor:
            continue
        needed.append(key)
        cursor = (datetime.strptime(span_to, "%Y-%m-%d")
                  + timedelta(days=1)).strftime("%Y-%m-%d")
        if cursor > date_to:
            break
    if cursor <= date_to or not needed:
        return None
    wanted = set(dids)
    merged = []
    for key in needed:
        envelope = _kv_get_envelope(key)
        if envelope is None:
            return None
        for row in _rows(envelope["data"]):
            day = str(row.get("date", ""))[:10]
            try:
                datetime.strptime(day, "%Y-%m-%d")
            except ValueError:
                return None
            if date_from <= day <= date_to \
                    and str(row.get("did", "")) in wanted:
                merged.append(row)
    return merged


def do_sms_archive_warm(params):
    """Archive systématique des SMS fermés, par mois calendaires.

    Même contrat que do_archive_warm : période fermée (aujourd'hui
    Toronto moins « cdrrange_days » jours, jusqu'à hier), tranches
    de _archive_month_chunks plafonnées à 13, chaque tranche lue une
    seule fois chez VoIP.ms (getSMS, lecture seule) puis servie du
    cache « gw:smsrange:* » avec le TTL des réglages.
    """
    days = _cache_settings()["cdrrange_days"]
    today_str = toronto_today()
    today = datetime.strptime(today_str, "%Y-%m-%d").date()
    end = today - timedelta(days=1)
    start = today - timedelta(days=days)
    chunks = _archive_month_chunks(start, end)[-13:]
    out = []
    total = 0
    for chunk_from, chunk_to in chunks:
        rows = _sms_rows(chunk_from.strftime("%Y-%m-%d"),
                         chunk_to.strftime("%Y-%m-%d"), today_str)
        out.append({"from": chunk_from.strftime("%Y-%m-%d"),
                    "to": chunk_to.strftime("%Y-%m-%d"),
                    "rows": len(rows)})
        total += len(rows)
    _log_event("sms_archive_warm",
               {"days": days, "chunks": len(out), "totalRows": total})
    return {"chunks": out, "totalRows": total, "days": days}


# --- Archives transactions (Admin → Système) ------------------------
# Même patron que les archives CDR/SMS : les transactions des plages
# fermées sont copiées par tranches de mois calendaires sous
# « gw:txrange:<from>:<to> » (L1 mémoire + L2 Redis, TTL
# _cdrrange_ttl), après un seul passage de lecture
# getTransactionHistory par tranche (lecture seule, mêmes paramètres
# que do_transactions). Les originaux restent chez VoIP.ms; la copie
# est périssable et purgeable (scope « transactions » de cache_purge).
_TXRANGE_CACHE = {}


def _tx_fetch_range(date_from, date_to):
    """Lecture live d'une plage : un getTransactionHistory."""
    resp = call_list("getTransactionHistory", "transactions", (),
                     date_from=date_from, date_to=date_to)
    return _rows(resp.get("transactions", []))


def _tx_rows(date_from, date_to, today_str):
    # Miroir de _sms_rows pour les transactions : plage FERMÉE
    # (to < aujourd'hui) cachée L1 + L2 « gw:txrange:<from>:<to> »
    # après un seul passage de lecture; plage incluant aujourd'hui
    # lue en direct, sans cache, comme avant.
    if date_to >= today_str:
        return _tx_fetch_range(date_from, date_to)
    key = date_from + ":" + date_to
    now = time.time()
    entry = _TXRANGE_CACHE.get(key)
    if entry is not None and now - entry["at"] < _cdrrange_ttl():
        return entry["rows"]
    envelope = _kv_get_envelope("gw:txrange:" + key)
    if envelope is not None and now - envelope["at"] < _cdrrange_ttl():
        rows = envelope["data"]
        if len(_TXRANGE_CACHE) > 32:
            _TXRANGE_CACHE.clear()
        _TXRANGE_CACHE[key] = {"at": envelope["at"], "rows": rows}
        return rows
    rows = _tx_fetch_range(date_from, date_to)
    if len(_TXRANGE_CACHE) > 32:
        _TXRANGE_CACHE.clear()
    _TXRANGE_CACHE[key] = {"at": now, "rows": rows}
    _kv_set_envelope("gw:txrange:" + key, rows, _cdrrange_ttl())
    return rows


def _tx_cached_rows(date_from, date_to):
    """Lignes de transactions brutes des archives « gw:txrange:* »
    si elles couvrent ENTIÈREMENT [date_from, date_to]; None au
    moindre doute (couverture partielle, enveloppe absente ou
    illisible, date de ligne malformée) — l'appelant retombe alors
    sur la lecture live, inchangée (miroir de _sms_cached_rows)."""
    keys = _kv_scan_keys("gw:txrange:*")
    if not keys:
        return None
    spans = []
    for key in keys:
        parts = key[len("gw:txrange:"):].split(":")
        if len(parts) != 2:
            return None
        spans.append((parts[0], parts[1], key))
    spans.sort()
    needed = []
    cursor = date_from
    for span_from, span_to, key in spans:
        if span_from > cursor:
            break
        if span_to < cursor:
            continue
        needed.append(key)
        cursor = (datetime.strptime(span_to, "%Y-%m-%d")
                  + timedelta(days=1)).strftime("%Y-%m-%d")
        if cursor > date_to:
            break
    if cursor <= date_to or not needed:
        return None
    merged = []
    for key in needed:
        envelope = _kv_get_envelope(key)
        if envelope is None:
            return None
        for row in _rows(envelope["data"]):
            day = str(row.get("date", ""))[:10]
            try:
                datetime.strptime(day, "%Y-%m-%d")
            except ValueError:
                return None
            if date_from <= day <= date_to:
                merged.append(row)
    return merged


def do_transactions_archive_warm(params):
    """Archive systématique des transactions fermées, par mois
    calendaires.

    Même contrat que do_sms_archive_warm : période fermée
    (aujourd'hui Toronto moins « cdrrange_days » jours, jusqu'à
    hier), tranches de _archive_month_chunks plafonnées à 13, chaque
    tranche lue une seule fois chez VoIP.ms (getTransactionHistory,
    lecture seule) puis servie du cache « gw:txrange:* » avec le
    TTL des réglages.
    """
    days = _cache_settings()["cdrrange_days"]
    today_str = toronto_today()
    today = datetime.strptime(today_str, "%Y-%m-%d").date()
    end = today - timedelta(days=1)
    start = today - timedelta(days=days)
    chunks = _archive_month_chunks(start, end)[-13:]
    out = []
    total = 0
    for chunk_from, chunk_to in chunks:
        rows = _tx_rows(chunk_from.strftime("%Y-%m-%d"),
                        chunk_to.strftime("%Y-%m-%d"), today_str)
        out.append({"from": chunk_from.strftime("%Y-%m-%d"),
                    "to": chunk_to.strftime("%Y-%m-%d"),
                    "rows": len(rows)})
        total += len(rows)
    _log_event("transactions_archive_warm",
               {"days": days, "chunks": len(out), "totalRows": total})
    return {"chunks": out, "totalRows": total, "days": days}


# --- Backoff anti-force-brute du mot de passe admin (D3, Phase 5) --
# La voie POST authentifiée n'avait AUCUNE limite de tentatives : un
# seul mot de passe gardait lectures complètes et écritures du
# compte. Ce backoff ne protège QUE cette voie; les actions
# publiques (PUBLIC_ACTIONS) et le GET snapshot ne passent jamais
# par lui et n'en subissent aucun délai.
#
# Seuils (échecs CONSÉCUTIFS, fenêtre glissante de 900 s sans échec
# avant retour à zéro) :
#   échecs 1 à 3 : aucun délai, simple 401 comme avant;
#   échec n°4 -> 2 s, n°5 -> 5 s, n°6 -> 10 s, n°7 -> 20 s,
#   n°8 -> 40 s, n°9 et suivants -> 60 s (PLAFOND).
# Pendant un délai, TOUTE tentative — même avec le bon mot de
# passe — reçoit 429 + retryAfter sans vérification du mot de
# passe. Le plafond de 60 s et la réinitialisation au premier
# succès font qu'on ne peut jamais se verrouiller dehors pour de
# bon : au pire, une minute d'attente.
#
# Stockage, deux couches aux mêmes règles :
#   1. Upstash (si configuré et joignable) : compteur ATOMIQUE
#      INCR + TTL de fenêtre, échéance « until » en clé séparée —
#      partagés par TOUTES les instances serverless, là où un
#      compteur mémoire seul serait poreux (chaque instance froide
#      repartirait à zéro et l'attaquant n'aurait qu'à attendre un
#      cold start).
#   2. Mémoire de l'instance : repli quand le L2 est absent ou en
#      panne (mêmes seuils, même fenêtre). La dégradation va TOUJOURS
#      vers ce compteur — jamais vers « aucun backoff ». Les lectures
#      prennent le max des deux couches et les écritures se
#      recopient dans la couche locale, pour qu'un changement de
#      couche en pleine rafale ne remette pas le compteur à zéro.
AUTH_FAIL_WINDOW = 900.0
AUTH_FAIL_FREE = 3
AUTH_FAIL_DELAYS = (2, 5, 10, 20, 40, 60)
AUTH_KV_COUNT_KEY = "gw:adminfail:count"
AUTH_KV_UNTIL_KEY = "gw:adminfail:until"
_AUTH_FAIL = {"count": 0, "until": 0.0, "last": 0.0}


def _auth_delay_for(count):
    """Délai (secondes) imposé après le count-ième échec consécutif."""
    if count <= AUTH_FAIL_FREE:
        return 0
    idx = min(count - AUTH_FAIL_FREE - 1, len(AUTH_FAIL_DELAYS) - 1)
    return AUTH_FAIL_DELAYS[idx]


def _auth_kv_available():
    """Le L2 est-il configuré et hors coupe-circuit en ce moment?"""
    return _kv_config() is not None and time.time() >= _KV_STATE["down_until"]


def _auth_blocked_remaining():
    """Secondes de backoff restantes (0 = voie libre), max des couches."""
    now = time.time()
    until = _AUTH_FAIL["until"]
    if _auth_kv_available():
        raw = _kv_command(["GET", AUTH_KV_UNTIL_KEY])
        if isinstance(raw, str):
            try:
                until = max(until, float(raw))
            except ValueError:
                pass
    if until > now:
        return int(until - now) + 1
    return 0


def _auth_record_failure():
    """Comptabilise un échec; retourne le délai imposé (secondes)."""
    now = time.time()
    count = None
    if _auth_kv_available():
        result = _kv_command(["INCR", AUTH_KV_COUNT_KEY])
        if isinstance(result, int):
            count = result
            _kv_command(
                ["EXPIRE", AUTH_KV_COUNT_KEY, int(AUTH_FAIL_WINDOW)])
    if count is None:
        # Repli mémoire : même fenêtre glissante que le TTL Redis.
        if now - _AUTH_FAIL["last"] > AUTH_FAIL_WINDOW:
            _AUTH_FAIL["count"] = 0
        _AUTH_FAIL["count"] += 1
        count = _AUTH_FAIL["count"]
    else:
        # Miroir local : si le L2 tombe en pleine rafale, la couche
        # mémoire repart du compteur déjà atteint, pas de zéro.
        _AUTH_FAIL["count"] = max(_AUTH_FAIL["count"], count)
    _AUTH_FAIL["last"] = now
    delay = _auth_delay_for(count)
    if delay > 0:
        until = now + delay
        _AUTH_FAIL["until"] = max(_AUTH_FAIL["until"], until)
        if count is not None and _auth_kv_available():
            _kv_command(["SET", AUTH_KV_UNTIL_KEY, repr(until),
                         "EX", int(delay) + 60])
    return delay


def _auth_record_success():
    """Un succès remet le compteur à zéro, dans les deux couches."""
    _AUTH_FAIL.update(count=0, until=0.0, last=0.0)
    if _auth_kv_available():
        _kv_command(["DEL", AUTH_KV_COUNT_KEY])
        _kv_command(["DEL", AUTH_KV_UNTIL_KEY])


def get_dids_info():
    """getDIDsInfo caché (TTL 600 s), partagé par toutes les vues."""
    payload = _DID_CACHE["payload"]
    now = time.time()
    if payload is not None and now - _DID_CACHE["at"] < DID_CACHE_TTL:
        return payload
    # Instance froide (ou copie L1 périmée) : le L2 connaît peut-être
    # déjà la liste, écrite par une autre instance. Sans L2
    # (enveloppe None), le chemin est exactement l'ancien.
    envelope = _kv_get_envelope(KV_DIDS_KEY)
    if envelope is not None and now - envelope["at"] < DID_CACHE_TTL:
        _DID_CACHE.update(at=envelope["at"], payload=envelope["data"])
        return envelope["data"]
    try:
        fresh = api_call("getDIDsInfo")
    except Exception:
        if payload is not None:
            return payload
        if envelope is not None:
            # Même repli honnête qu'en L1, depuis le L2 : une liste
            # connue d'une autre instance vaut mieux qu'une erreur.
            _DID_CACHE.update(at=envelope["at"], payload=envelope["data"])
            return envelope["data"]
        raise
    _DID_CACHE.update(at=time.time(), payload=fresh)
    _kv_set_envelope(KV_DIDS_KEY, fresh, _stale_ttl())
    return fresh


def dids_cache_age():
    """Âge en secondes de la liste DID cachée, ou None si jamais lue."""
    if _DID_CACHE["payload"] is None:
        return None
    return time.time() - _DID_CACHE["at"]


# Plages AWS officielles (référence de la section Liste blanche) :
# la source de vérité est le fichier ip-ranges.json d'AWS, lu côté
# serveur à la demande seulement (param ranges de ip_status), filtré
# EC2 + us-east-1 + IPv4, agrégé (collapse_addresses : couverture
# identique, liste plus courte), caché 12 h en processus. Si le fetch
# échoue, la dernière copie connue est servie avec awsStale=true;
# sans copie connue, le champ est absent et le frontend affiche son
# message honnête avec le lien officiel.
AWS_RANGES_URL = "https://ip-ranges.amazonaws.com/ip-ranges.json"
AWS_RANGES_TTL = 12 * 3600.0
_AWS_CACHE = {"at": 0.0, "ranges": None, "source": ""}


def _fetch_aws_ranges():
    import ipaddress

    req = urllib.request.Request(
        AWS_RANGES_URL, headers={"User-Agent": "good-one-admin/1.0"})
    with urllib.request.urlopen(req, timeout=15) as resp:
        doc = json.loads(resp.read().decode("utf-8", "replace"))
    networks = []
    for row in _rows(doc.get("prefixes", []) if isinstance(doc, dict)
                     else []):
        if row.get("service") != "EC2" or row.get("region") != "us-east-1":
            continue
        try:
            networks.append(ipaddress.ip_network(str(row.get("ip_prefix"))))
        except ValueError:
            continue
    collapsed = ipaddress.collapse_addresses(networks)
    ranges = [str(n) for n in sorted(
        collapsed, key=lambda n: (int(n.network_address), n.prefixlen))]
    source = (
        "syncToken " + str(doc.get("syncToken", "?"))
        + ", créé le " + str(doc.get("createDate", "?"))
    ) if isinstance(doc, dict) else ""
    return ranges, source


def get_aws_ranges():
    """Retourne (ranges, source, stale); (None, "", False) si rien."""
    now = time.time()
    cached = _AWS_CACHE["ranges"]
    if cached is not None and now - _AWS_CACHE["at"] < AWS_RANGES_TTL:
        return cached, _AWS_CACHE["source"], False
    try:
        ranges, source = _fetch_aws_ranges()
    except Exception:
        ranges, source = None, ""
    if ranges:
        _AWS_CACHE.update(at=now, ranges=ranges, source=source)
        return ranges, source, False
    if cached is not None:
        return cached, _AWS_CACHE["source"], True
    return None, "", False


DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
CALLS_MAX_RANGE_DAYS = 31
CALLS_DISPOSITIONS = {
    "ANSWERED": "answered",
    "NO ANSWER": "noanswer",
    "NOANSWER": "noanswer",
    "BUSY": "busy",
}


def _parse_day(value, name):
    text = str(value).strip()
    if not DATE_RE.match(text):
        raise BadParams(name + " doit être une date YYYY-MM-DD")
    try:
        return datetime.strptime(text, "%Y-%m-%d").date()
    except ValueError:
        raise BadParams(name + " doit être une date YYYY-MM-DD valide")


def _parse_int_param(value, name, minimum, maximum, default):
    if value is None:
        return default
    if isinstance(value, bool) or (
        isinstance(value, float) and not value.is_integer()
    ):
        raise BadParams(name + " doit être un entier")
    try:
        number = int(value)
    except (TypeError, ValueError):
        raise BadParams(name + " doit être un entier")
    if number < minimum or (maximum is not None and number > maximum):
        if maximum is None:
            raise BadParams(name + " doit être ≥ " + str(minimum))
        raise BadParams(
            name + " doit être entre " + str(minimum) + " et " + str(maximum)
        )
    return number


def _fold_search(text):
    # Texte comparable pour la recherche : minuscules, accents retirés
    # (« Montréal » rejoint « montreal »).
    decomposed = unicodedata.normalize("NFKD", str(text or ""))
    return "".join(
        c for c in decomposed if not unicodedata.combining(c)).lower()


def _search_digits(text):
    return re.sub(r"\D", "", str(text or ""))


def _query_matches(query, haystack, number_fields):
    # Recherche tolérante, partagée appels/SMS : le texte plié (accents
    # et casse ignorés) doit apparaître dans le texte plié, OU la suite
    # de chiffres de la requête (≥ 3 chiffres, espaces et ponctuation
    # ignorés) doit apparaître dans les chiffres d'un champ numéro —
    # ainsi « 514 382 » trouve 5143828498 et « 819-555 » 8195550100.
    if not query:
        return True
    if _fold_search(query) in _fold_search(haystack):
        return True
    digits = _search_digits(query)
    if len(digits) >= 3:
        return any(
            digits in _search_digits(field) for field in number_fields)
    return False


CDRRANGE_TTL = 30 * 86400
_CDRRANGE_CACHE = {}


def _cdr_rows(date_from, date_to, today_str):
    # Lignes CDR brutes d'une plage. Plage FERMÉE (to < aujourd'hui) :
    # immuable, donc cachée 30 jours (L1 mémoire + L2 Redis
    # « gw:cdrrange:<from>:<to> ») après UN seul appel VoIP.ms —
    # c'est ce qui rend le préchargement utile : réchauffer la plage
    # une fois la rend instantanée pour tous les filtres, pages et
    # exports qui la couvrent. Plage incluant aujourd'hui : lecture
    # directe, comme avant (fraîcheur et repli stale inchangés).
    if date_to >= today_str:
        resp = call_cdr(date_from, date_to, -5)
        return _rows(resp.get("cdr", []) if isinstance(resp, dict) else [])
    key = date_from + ":" + date_to
    now = time.time()
    entry = _CDRRANGE_CACHE.get(key)
    if entry is not None and now - entry["at"] < _cdrrange_ttl():
        return entry["rows"]
    envelope = _kv_get_envelope("gw:cdrrange:" + key)
    if envelope is not None and now - envelope["at"] < _cdrrange_ttl():
        rows = envelope["data"]
        if len(_CDRRANGE_CACHE) > 32:
            _CDRRANGE_CACHE.clear()
        _CDRRANGE_CACHE[key] = {"at": envelope["at"], "rows": rows}
        return rows
    resp = call_cdr(date_from, date_to, -5)
    rows = _rows(resp.get("cdr", []) if isinstance(resp, dict) else [])
    if len(_CDRRANGE_CACHE) > 32:
        _CDRRANGE_CACHE.clear()
    _CDRRANGE_CACHE[key] = {"at": now, "rows": rows}
    _kv_set_envelope("gw:cdrrange:" + key, rows, _cdrrange_ttl())
    return rows


def _filtered_calls(params):
    # Journal d'appels filtré côté serveur (lecture seule), partagé par
    # la pagination (do_calls) et l'export CSV complet (format="csv").
    # Direction et disposition normalisées EXACTEMENT comme
    # build_snapshot : entrant si la description commence par « IN »
    # ou si la destination est un de nos DID; disposition ANSWERED /
    # NO ANSWER / BUSY reconnues, tout le reste tombe dans « failed ».
    today = toronto_today()
    # Période nommée (today/7d/30d) : from/to explicites gagnent,
    # sinon la période donne la fenêtre, bornée ensuite à 31 jours.
    period = str(params.get("period", "") or "").strip().lower()
    default_from = today
    if period:
        if period not in ("today", "7d", "30d"):
            raise BadParams("period doit valoir today, 7d ou 30d")
        span = {"today": 0, "7d": 6, "30d": 29}[period]
        today_d = datetime.strptime(today, "%Y-%m-%d").date()
        default_from = (today_d - timedelta(days=span)).strftime("%Y-%m-%d")
    day_from = _parse_day(params.get("from") or default_from, "from")
    day_to = _parse_day(params.get("to") or today, "to")
    if day_from > day_to:
        raise BadParams("from doit être avant ou égal à to")
    range_capped = False
    if (day_to - day_from).days >= CALLS_MAX_RANGE_DAYS:
        day_to = day_from + timedelta(days=CALLS_MAX_RANGE_DAYS - 1)
        range_capped = True
    direction = str(params.get("direction", "all") or "all").strip().lower()
    if direction not in ("all", "in", "out"):
        raise BadParams("direction doit valoir all, in ou out")
    disp_filter = str(
        params.get("disposition", "all") or "all").strip().lower()
    if disp_filter not in ("all", "answered", "noanswer", "busy", "failed"):
        raise BadParams(
            "disposition doit valoir all, answered, noanswer, busy ou failed")
    query = str(params.get("query", "") or "").strip()
    date_from = day_from.strftime("%Y-%m-%d")
    date_to = day_to.strftime("%Y-%m-%d")
    info = get_dids_info()
    did_numbers = {
        str(r.get("did", ""))
        for r in _rows(info.get("dids", []) if isinstance(info, dict) else [])
    }
    items = []
    inbound_flags = []
    for row in _cdr_rows(date_from, date_to, today):
        disposition = str(row.get("disposition", "")).upper()
        key = CALLS_DISPOSITIONS.get(disposition, "failed")
        destination = str(row.get("destination", ""))
        description = str(row.get("description", ""))
        is_inbound = (
            description.upper().startswith("IN") or destination in did_numbers
        )
        if direction == "in" and not is_inbound:
            continue
        if direction == "out" and is_inbound:
            continue
        if disp_filter != "all" and key != disp_filter:
            continue
        callerid = str(row.get("callerid", ""))
        if not _query_matches(
            query,
            callerid + " " + destination + " " + description,
            (callerid, destination),
        ):
            continue
        items.append({
            "date": str(row.get("date", "")),
            "callerid": callerid,
            "destination": destination,
            "description": description,
            "disposition": disposition or "UNKNOWN",
            "durationSeconds": int(
                _num(row.get("seconds", row.get("duration", 0)))),
            "total": _num(row.get("total", 0)),
        })
        inbound_flags.append(is_inbound)
    paired = sorted(zip(items, inbound_flags),
                    key=lambda pair: pair[0]["date"], reverse=True)
    return {
        "rangeCapped": range_capped,
        "from": date_from,
        "to": date_to,
        "items": [item for item, _ in paired],
        "inbound": [flag for _, flag in paired],
    }


CALLS_EXPORT_MAX_ROWS = 5000
CALLS_CSV_FIELDS = ("date", "direction", "callerid", "destination",
                    "description", "disposition", "durationSeconds", "total")


def _calls_cache_key(params, fmt, page, page_size):
    # Clé = paramètres qui déterminent la réponse, normalisés comme
    # _filtered_calls les lit (chaînes rognées, casse pliée pour les
    # énumérations et la recherche, qui est insensible à la casse).
    # Les défauts explicites donnent la même clé que leur absence.
    norm = {
        "format": fmt,
        "page": page,
        "pageSize": page_size,
        "period": str(params.get("period", "") or "").strip().lower(),
        "from": str(params.get("from", "") or "").strip(),
        "to": str(params.get("to", "") or "").strip(),
        "direction": str(
            params.get("direction", "all") or "all").strip().lower(),
        "disposition": str(
            params.get("disposition", "all") or "all").strip().lower(),
        "query": str(params.get("query", "") or "").strip(),
    }
    return json.dumps(norm, sort_keys=True, ensure_ascii=False)


def do_calls(params):
    fmt = str(params.get("format", "json") or "json").strip().lower()
    if fmt not in ("json", "csv"):
        raise BadParams("format doit valoir json ou csv")
    # Pagination validée AVANT tout appel API (comportement historique :
    # un paramètre invalide donne 400 sans toucher au compte).
    page = _parse_int_param(params.get("page"), "page", 1, None, 1)
    page_size = _parse_int_param(
        params.get("pageSize"), "pageSize", 1, 100, 20)
    key = _calls_cache_key(params, fmt, page, page_size)
    now = time.time()
    entry = _CALLS_CACHE.get(key)
    if entry is not None and now - entry["at"] < CALLS_CACHE_TTL:
        # Répétition à paramètres identiques (pagination, retour
        # d'onglet) : servie sans rappeler VoIP.ms, âge signalé.
        result = dict(entry["result"])
        result["cacheAgeSeconds"] = round(now - entry["at"], 1)
        return result
    # L1 non frais : le L2 a peut-être la réponse, écrite par une
    # autre instance (même fraîcheur exigée, même âge signalé, et la
    # copie remonte en L1). Sans L2, enveloppe None et rien ne change.
    kv_key = _kv_calls_key(key)
    envelope = _kv_get_envelope(kv_key)
    if envelope is not None and now - envelope["at"] < CALLS_CACHE_TTL:
        if len(_CALLS_CACHE) > 128:
            _CALLS_CACHE.clear()
        _CALLS_CACHE[key] = {
            "at": envelope["at"], "result": envelope["data"]}
        result = dict(envelope["data"])
        result["cacheAgeSeconds"] = round(now - envelope["at"], 1)
        return result
    try:
        result = _do_calls_compute(params, fmt, page, page_size)
    except BadParams:
        raise  # un paramètre invalide reste un 400, jamais un repli
    except Exception as exc:
        # Repli honnête : VoIP.ms lent (timeout 30 s de api_call) ou en
        # erreur — si une réponse connue existe pour ces paramètres,
        # la servir avec son âge explicite plutôt qu'une erreur nue.
        # Au-delà d'une heure, ou sans rien en cache, l'erreur remonte.
        # Le repli cherche en L1 d'abord (comportement historique),
        # puis dans le L2, qui rend le repli indépendant de l'instance.
        if entry is not None and (
                now - entry["at"] < _calls_ttl()):
            stale = dict(entry["result"])
            stale["stale"] = True
            stale["cacheAgeSeconds"] = round(now - entry["at"], 1)
            stale["staleReason"] = (
                exc.code if isinstance(exc, VoipmsError)
                else type(exc).__name__)
            return stale
        if envelope is not None and (
                now - envelope["at"] < _calls_ttl()):
            stale = dict(envelope["data"])
            stale["stale"] = True
            stale["cacheAgeSeconds"] = round(now - envelope["at"], 1)
            stale["staleReason"] = (
                exc.code if isinstance(exc, VoipmsError)
                else type(exc).__name__)
            return stale
        raise
    if len(_CALLS_CACHE) > 128:
        _CALLS_CACHE.clear()
    _CALLS_CACHE[key] = {"at": now, "result": result}
    _kv_set_envelope(kv_key, result, _calls_ttl())
    return result


def _do_calls_compute(params, fmt, page, page_size):
    filtered = _filtered_calls(params)
    items = filtered["items"]
    total = len(items)
    # Totaux du jeu filtré COMPLET (pas seulement la page) : l'UI les
    # affiche comme résumé précis du résultat des filtres.
    total_minutes = round(
        sum(i["durationSeconds"] for i in items) / 60, 4)
    total_cost = round(sum(i["total"] for i in items), 4)
    if fmt == "csv":
        # Export complet des appels filtrés (pas seulement la page
        # affichée), plafonné et signalé : truncated=true quand le
        # plafond coupe, pour ne jamais laisser croire à un export
        # intégral qui ne l'est pas.
        truncated = total > CALLS_EXPORT_MAX_ROWS
        buf = io.StringIO()
        writer = csv.writer(buf, lineterminator="\n")
        writer.writerow(CALLS_CSV_FIELDS)
        for item, is_inbound in zip(
                items[:CALLS_EXPORT_MAX_ROWS], filtered["inbound"]):
            writer.writerow([
                item["date"], "entrant" if is_inbound else "sortant",
                item["callerid"], item["destination"], item["description"],
                item["disposition"], item["durationSeconds"], item["total"],
            ])
        return {
            "csv": buf.getvalue(),
            "count": min(total, CALLS_EXPORT_MAX_ROWS),
            "total": total,
            "truncated": truncated,
            "rangeCapped": filtered["rangeCapped"],
            "from": filtered["from"],
            "to": filtered["to"],
        }
    pages = (total + page_size - 1) // page_size if total else 0
    start = (page - 1) * page_size
    return {
        "total": total,
        "totalMinutes": total_minutes,
        "totalCost": total_cost,
        "page": page,
        "pageSize": page_size,
        "pages": pages,
        "rangeCapped": filtered["rangeCapped"],
        "from": filtered["from"],
        "to": filtered["to"],
        "items": items[start:start + page_size],
    }


# getDIDsInfo field names for SMS delivery are not documented in this repo
# (only sms_enabled is used locally). Accept the plausible aliases, but
# require a complete, unambiguous current state before writing: setSMS
# takes the full delivery config, so guessing could silently cut the
# existing email/SIP delivery.
SMS_EMAIL_ENABLED_FIELDS = ("sms_email_enabled", "email_enabled")
SMS_EMAIL_FIELDS = ("sms_email", "email_address", "sms_email_address")
SMS_SIP_ENABLED_FIELDS = ("sms_sipaccount_enabled", "sms_sip_enabled")
SMS_SIP_FIELDS = ("sms_sipaccount", "sms_sip_account")


def parse_bool_strict(value):
    if isinstance(value, bool):
        return value
    if value in (1, "1"):
        return True
    if value in (0, "0"):
        return False
    if isinstance(value, str) and value.strip().lower() in ("true", "yes", "on"):
        return True
    if isinstance(value, str) and value.strip().lower() in ("false", "no", "off"):
        return False
    return None


def _unknown_delivery(detail):
    return SmsDeliveryStateUnknown(
        "État de livraison SMS actuel illisible pour ce numéro ("
        + detail
        + ") : écriture refusée pour ne pas couper la livraison existante "
        "(courriel/SIP). Aucun changement envoyé à VoIP.ms."
    )


def _current_flag(row, fields, label):
    parsed = []
    for name in fields:
        if name in row and row[name] not in (None, ""):
            value = parse_bool_strict(row[name])
            if value is None:
                raise _unknown_delivery(label + " illisible")
            parsed.append(value)
    if not parsed:
        raise _unknown_delivery(label + " absent de getDIDsInfo")
    if len(set(parsed)) > 1:
        raise _unknown_delivery(label + " contradictoire")
    return parsed[0]


def _current_text(row, fields, label, pattern, required):
    values = {
        str(row[name]).strip()
        for name in fields
        if name in row and row[name] not in (None, "") and str(row[name]).strip()
    }
    if len(values) > 1:
        raise _unknown_delivery(label + " contradictoire")
    value = values.pop() if values else ""
    if value and not pattern.match(value):
        raise _unknown_delivery(label + " illisible")
    if required and not value:
        raise _unknown_delivery(label + " absent alors que la livraison est activée")
    return value


def current_sms_delivery(did):
    """Re-read getDIDsInfo server-side; return delivery config to resend as-is."""
    info = api_call("getDIDsInfo")
    rows = info.get("dids") if isinstance(info, dict) else None
    if isinstance(rows, dict):
        rows = list(rows.values())
    if not isinstance(rows, list):
        raise _unknown_delivery("réponse getDIDsInfo sans liste de numéros")
    row = next(
        (
            r
            for r in rows
            if isinstance(r, dict) and str(r.get("did", "")).strip() == did
        ),
        None,
    )
    if row is None:
        raise _unknown_delivery("numéro absent de getDIDsInfo")
    email_enabled = _current_flag(row, SMS_EMAIL_ENABLED_FIELDS, "livraison courriel")
    sip_enabled = _current_flag(row, SMS_SIP_ENABLED_FIELDS, "livraison SIP")
    return {
        "email_enabled": email_enabled,
        "email_address": _current_text(
            row, SMS_EMAIL_FIELDS, "adresse courriel SMS", EMAIL_RE, email_enabled
        ),
        "sms_sipaccount_enabled": sip_enabled,
        "sms_sipaccount": _current_text(
            row, SMS_SIP_FIELDS, "compte SIP SMS", SIP_RE, sip_enabled
        ),
    }


def do_set_sms(params):
    did = need_did(params)
    if "enable" not in params:
        raise BadParams("enable requis")
    enable = as_bool(params.get("enable"), "enable")
    # Delivery params from the client are deliberately ignored: the current
    # delivery (email/SIP) is re-read server-side and resent unchanged, so
    # toggling SMS can never cut it. Unknown state -> refuse, no setSMS.
    delivery = current_sms_delivery(did)
    return api_call(
        "setSMS",
        did=did,
        enable=1 if enable else 0,
        email_enabled=1 if delivery["email_enabled"] else 0,
        email_address=delivery["email_address"] or None,
        sms_sipaccount=delivery["sms_sipaccount"] or None,
        sms_sipaccount_enabled=1 if delivery["sms_sipaccount_enabled"] else 0,
    )


def do_set_routing(params):
    did = need_did(params)
    routing = str(params.get("routing", "")).strip()
    if not ROUTING_RE.match(routing):
        raise BadParams("routing invalide (format attendu : account:<id>)")
    return api_call("setDIDRouting", did=did, routing=routing)


def do_set_pop(params):
    did = need_did(params)
    pop = str(params.get("pop", "")).strip()
    if not POP_RE.match(pop):
        raise BadParams("pop doit être numérique")
    return api_call("setDIDPOP", did=did, pop=pop)


def do_send_sms(params):
    did = need_did(params)
    dst = str(params.get("dst", "")).strip()
    if not DST_RE.match(dst):
        raise BadParams("dst doit contenir 10 chiffres (ou 11 avec le 1)")
    message = str(params.get("message", ""))
    if not message.strip() or len(message) > 320:
        raise BadParams("message requis, 320 caractères max")
    return api_call("sendSMS", did=did, dst=dst, message=message)



# Public live snapshot GET ?action=snapshot: public dashboard data,
# credentials stay in env, response sanitized, cached 60s in-process.
# Au-delà de 60 s et jusqu'à 300 s : stale-while-revalidate en
# processus (le payload en place est servi immédiatement, un seul
# refresh reconstruit en arrière-plan) — le cache en processus ne
# survit pas aux cold starts serverless, mais il évite qu'une requête
# chanceuse paie la reconstruction complète pendant que les autres
# continuent de servir le cache tiède. Depuis la Phase 4, le L2
# Redis (section plus haut) couvre le cold start lui-même : une
# instance neuve sert la dernière photo du L2 pendant qu'une seule
# reconstruction rafraîchit.
_SNAP_CACHE = {"at": 0.0, "payload": None}
_SNAP_REFRESH = {"active": False}
_SNAP_LOCK = threading.Lock()


def _rows(value):
    if isinstance(value, list):
        return [r for r in value if isinstance(r, dict)]
    if isinstance(value, dict):
        return [r for r in value.values() if isinstance(r, dict)]
    return []


def _first(value):
    rows = _rows(value)
    return rows[0] if rows else (value if isinstance(value, dict) else {})


def _num(value, default=0.0):
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _truthy(value):
    return str(value).strip().lower() in ("1", "yes", "true", "y", "on")


def toronto_now():
    try:
        from zoneinfo import ZoneInfo

        return datetime.now(ZoneInfo("America/Toronto"))
    except Exception:
        return datetime.now(timezone.utc)


# Statuts 2FA vérifiés par Jean-Martin (rejetés par Credit Karma le
# 2026-12-10 après assignation VoIP.ms); tout autre DID reste "unknown".
TWO_FACTOR_STATUS = {
    "4388208491": "rejected",
    "5143828498": "rejected",
    "8734730882": "unknown",
}


def build_snapshot():
    now = toronto_now()
    today = now.strftime("%Y-%m-%d")
    offset = int(now.utcoffset().total_seconds() // 3600) if now.utcoffset() else -5
    sip = env("VOIPMS_SIP_ACCOUNT")
    # Les 5 lectures sont indépendantes : en séquence elles coûtaient
    # ~6 s en production (4 appels VoIP.ms + l'historique distant, au
    # bord du timeout du frontend). En parallèle, le snapshot coûte le
    # plus lent des appels, pas leur somme. Mêmes erreurs qu'avant :
    # api_call lève VoipmsError (relancée par Future.result), call_cdr
    # reste tolérant au no_cdr, fetch_history n'échoue jamais.
    pool = ThreadPoolExecutor(max_workers=5)
    try:
        f_balance = pool.submit(api_call, "getBalance")
        # get_dids_info (cache 600 s) plutôt que l'appel direct : les
        # reconstructions du snapshot — dont celles déclenchées par le
        # réchauffement aux 2 minutes — ne repaient pas ~6 s de
        # getDIDsInfo, et une panne VoIP.ms sur cette seule méthode ne
        # tue plus le snapshot si une liste connue existe.
        f_dids = pool.submit(get_dids_info)
        f_cdr = pool.submit(call_cdr, today, today, offset)
        f_reg = pool.submit(
            lambda: api_call("getRegistrationStatus", account=sip) if sip else {}
        )
        f_history = pool.submit(fetch_history)
        balance_resp = f_balance.result()
        dids_resp = f_dids.result()
        cdr_resp = f_cdr.result()
        reg_resp = f_reg.result()
        history = f_history.result()
    finally:
        # wait=False : sur le chemin d'erreur, ne pas attendre les
        # appels encore en vol (le comportement d'échec reste immédiat,
        # comme en séquentiel); sur le chemin de succès, tout est déjà
        # récolté.
        pool.shutdown(wait=False)
    bal = _first(balance_resp.get("balance", balance_resp))
    dids = [
        {
            "number": str(d.get("did", "")),
            "description": str(d.get("description", "")),
            "routing": str(d.get("routing", "")),
            "pop": str(d.get("pop", "")),
            "smsEnabled": _truthy(d.get("sms_enabled", 0)),
            "nextBilling": str(d.get("next_billing", "")),
            "twoFactorStatus": TWO_FACTOR_STATUS.get(
                str(d.get("did", "")), "unknown"),
        }
        for d in _rows(dids_resp.get("dids", []))
    ]
    did_numbers = {d["number"] for d in dids}
    c = dict(answered=0, noAnswer=0, failed=0, busy=0, inbound=0, outbound=0)
    seconds_total = cost_total = 0
    recent = []
    for row in _rows(cdr_resp.get("cdr", [])):
        disposition = str(row.get("disposition", "")).upper()
        key = {"ANSWERED": "answered", "NO ANSWER": "noAnswer",
               "NOANSWER": "noAnswer", "BUSY": "busy"}.get(disposition, "failed")
        c[key] += 1
        if key == "busy":
            c["failed"] += 1
        destination = str(row.get("destination", ""))
        description = str(row.get("description", ""))
        is_inbound = (
            description.upper().startswith("IN") or destination in did_numbers
        )
        c["inbound" if is_inbound else "outbound"] += 1
        seconds = int(_num(row.get("seconds", row.get("duration", 0))))
        total = _num(row.get("total", 0))
        seconds_total += seconds
        cost_total += total
        recent.append({
            "date": str(row.get("date", "")),
            "callerid": str(row.get("callerid", "")),
            "destination": destination,
            "description": description,
            "disposition": disposition or "UNKNOWN",
            "durationSeconds": seconds,
            "total": total,
            "direction": "inbound" if is_inbound else "outbound",
        })
    recent.sort(key=lambda c: c["date"], reverse=True)
    reg = _first(reg_resp.get("registrations", reg_resp.get("registration", reg_resp)))
    snapshot = {
        "status": "ok",
        "measuredAt": now.isoformat(timespec="seconds"),
        "account": {
            "sipAccount": sip,
            "registered": _truthy(reg.get("registered", reg_resp.get("registered", "no"))),
            "server": str(reg.get("server_hostname", reg.get("server", ""))),
            "pop": str(reg.get("server_pop", reg.get("pop", ""))),
            "clientApp": str(reg.get("register_useragent", reg.get(
                "useragent", reg.get("user_agent", reg.get("agent", ""))))),
            "protocol": str(reg.get("register_transport", reg.get(
                "transport", reg.get("protocol", reg.get("proto", ""))))),
            "registerNext": str(reg.get("register_next", "")),
        },
        "balance": _num(bal.get("current_balance", balance_resp.get("current_balance", 0))),
        "dids": dids,
        "cdr": dict(total=len(recent), minutes=round(seconds_total / 60, 4),
                    cost=round(cost_total, 4), **c),
        "recentCalls": recent[:50],
    }
    if history:
        snapshot["history"] = history
    return snapshot


def _refresh_snapshot_background():
    try:
        payload = sanitize(build_snapshot())
        _SNAP_CACHE.update(at=time.time(), payload=payload)
        _kv_set_envelope(KV_SNAPSHOT_KEY, payload, _stale_ttl())
    except Exception:
        pass  # le payload en place reste servi; un prochain appel réessaiera
    finally:
        with _SNAP_LOCK:
            _SNAP_REFRESH["active"] = False


def _start_snapshot_refresh():
    """Démarre au plus une reconstruction en arrière-plan (SWR)."""
    with _SNAP_LOCK:
        if _SNAP_REFRESH["active"]:
            return
        _SNAP_REFRESH["active"] = True
    threading.Thread(
        target=_refresh_snapshot_background, daemon=True
    ).start()


def public_snapshot():
    payload = _SNAP_CACHE["payload"]
    if payload:
        age = time.time() - _SNAP_CACHE["at"]
        if age < 60:
            return payload
        if age < 300:
            _start_snapshot_refresh()
            return payload
    # Instance froide (ou copie locale trop vieille) : le L2 sert la
    # dernière bonne photo immédiatement — fraîche (< 60 s) telle
    # quelle, sinon avec la même reconstruction en arrière-plan que
    # le SWR en processus. C'est le chemin qui scelle le cold start :
    # < 1 s au lieu de ~5,6-7,4 s de reconstruction. Sans L2
    # (enveloppe None), reconstruction synchrone comme avant.
    envelope = _kv_get_envelope(KV_SNAPSHOT_KEY)
    if envelope is not None and (
            time.time() - envelope["at"] < _stale_ttl()):
        _SNAP_CACHE.update(at=envelope["at"], payload=envelope["data"])
        if time.time() - envelope["at"] >= 60:
            _start_snapshot_refresh()
        return envelope["data"]
    payload = sanitize(build_snapshot())
    _SNAP_CACHE.update(at=time.time(), payload=payload)
    _kv_set_envelope(KV_SNAPSHOT_KEY, payload, _stale_ttl())
    return payload


# Persistance serveur (2026-12-11) : (a) le snapshot live inclut
# l'historique lu depuis le data.json GitHub Pages (magasin alimenté aux
# 2 min par la synchro Muse, cache 120 s, échec = pas d'historique,
# jamais d'échec du snapshot); (b) les données Admin « Tableau » vont
# dans Vercel Blob (good-won/tableau.json) si BLOB_READ_WRITE_TOKEN
# existe (injecté quand un Blob store est lié au projet), sinon 503
# storage_not_configured et repli localStorage. NIP jamais synchronisé.
HISTORY_URL_DEFAULT = "https://nirad.github.io/good-won/data.json"
_HIST_CACHE = {"at": 0.0, "value": None}


def fetch_history():
    if _HIST_CACHE["value"] and time.time() - _HIST_CACHE["at"] < 120:
        return _HIST_CACHE["value"]
    try:
        req = urllib.request.Request(
            env("GOODWON_HISTORY_URL") or HISTORY_URL_DEFAULT,
            headers={"User-Agent": "good-one-admin/1.0"})
        with urllib.request.urlopen(req, timeout=5) as resp:
            payload = json.loads(resp.read().decode("utf-8", "replace"))
        hist = payload.get("history") if isinstance(payload, dict) else None
        if isinstance(hist, str) and hist:
            _HIST_CACHE.update(at=time.time(), value=hist)
    except Exception:
        pass
    return _HIST_CACHE["value"]


class StorageNotConfigured(Exception):
    pass


BLOB_API = "https://blob.vercel-storage.com"
TABLEAU_PATH = "good-won/tableau.json"


def _blob(method, url, body=None):
    if not env("BLOB_READ_WRITE_TOKEN"):
        raise StorageNotConfigured("BLOB_READ_WRITE_TOKEN absent")
    headers = {"Authorization": "Bearer " + env("BLOB_READ_WRITE_TOKEN")}
    if body is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=15) as resp:
        return resp.read()


def do_tableau_get(params):
    listing = json.loads(_blob(
        "GET", BLOB_API + "/?prefix=" + urllib.parse.quote(TABLEAU_PATH)
        + "&limit=10").decode("utf-8", "replace"))
    blobs = listing.get("blobs") if isinstance(listing, dict) else None
    match = next((b for b in (blobs or []) if isinstance(b, dict)
                  and b.get("pathname") == TABLEAU_PATH), None)
    if not match or not match.get("url"):
        return {"empty": True, "data": None, "updatedAt": None}
    doc = json.loads(_blob("GET", match["url"]).decode("utf-8", "replace"))
    if not isinstance(doc, dict) or not isinstance(doc.get("data"), dict):
        return {"empty": True, "data": None, "updatedAt": None}
    return {"empty": False, "data": doc["data"],
            "updatedAt": doc.get("updatedAt")}


def do_tableau_set(params):
    data = params.get("data")
    if not isinstance(data, dict):
        raise BadParams("data doit être un objet")
    bad = [k for k in data
           if k not in ("mask", "refreshSec", "thresholds", "notes", "audit")]
    if bad:
        raise BadParams("clés inconnues : " + ", ".join(sorted(bad)))
    if "mask" in data and not isinstance(data["mask"], bool):
        raise BadParams("mask doit être booléen")
    if "refreshSec" in data and data["refreshSec"] not in (0, 15, 30, 60):
        raise BadParams("refreshSec invalide")
    for key, kind in (("thresholds", dict), ("notes", dict), ("audit", list)):
        if key in data and not isinstance(data[key], kind):
            raise BadParams(key + " de mauvais type")
    if len(json.dumps(data, ensure_ascii=False)) > 60000:
        raise BadParams("données trop volumineuses")
    doc = {"version": 1,
           "updatedAt": toronto_now().isoformat(timespec="seconds"),
           "data": data}
    _blob("PUT", BLOB_API + "/" + TABLEAU_PATH,
          body=json.dumps(doc, ensure_ascii=False).encode())
    return {"stored": True, "updatedAt": doc["updatedAt"]}


# --- Extension 2026-12-11 : SMS, messagerie vocale, enregistrements,
# transactions, configuration (lecture). Noms de méthodes vérifiés en
# direct (lecture seule) le 2026-12-11 : getSMS (no_sms = vide),
# getVoicemails, getVoicemailMessages (mailbox requis, no_messages =
# vide), getCallRecordings (account + date_from + date_to requis),
# getTransactionHistory, getPhonebook (no_phonebook), getIVRs (no_ivr),
# getRingGroups (no_ringgroup), getQueues (no_queue — getCallQueues
# n'existe pas : invalid_method), getTimeConditions (no_timecondition).
# Écritures vocales codées mais JAMAIS exercées ici :
# markListenedVoicemailMessage (doc officielle) et delMessages (seule
# suppression offerte par l'API : toute la boîte, pas par message).
MAILBOX_RE = re.compile(r"^[A-Za-z0-9_.\-]{1,64}$")
FOLDER_RE = re.compile(r"^[A-Za-z]{1,32}$")


def date_range(days, default=90, maximum=365):
    try:
        days = int(days)
    except (TypeError, ValueError):
        days = default
    days = max(1, min(days, maximum))
    now = toronto_now()
    return (now - timedelta(days=days)).strftime("%Y-%m-%d"), now.strftime("%Y-%m-%d")


def call_list(method, list_key, empty_codes=(), **params):
    """api_call où certains statuts 'no_*' sont des états vides normaux."""
    try:
        resp = api_call(method, **params)
    except VoipmsError as exc:
        if exc.code in empty_codes:
            return {"status": "success", list_key: []}
        raise
    if isinstance(resp, dict):
        rows = resp.get(list_key)
        if isinstance(rows, dict):
            resp = dict(resp)
            resp[list_key] = list(rows.values())
    return resp


def do_sms_history(params):
    date_from, date_to = date_range(params.get("days"), default=90)
    did = str(params.get("did", "")).strip()
    if did:
        if not DID_RE.match(did):
            raise BadParams("did doit contenir exactement 10 chiffres")
        dids = [did]
    else:
        info = get_dids_info()
        dids = [
            str(r.get("did", ""))
            for r in _rows(info.get("dids", []) if isinstance(info, dict) else [])
            if DID_RE.match(str(r.get("did", "")))
        ][:10]
    merged = []
    for one in dids:
        resp = call_list("getSMS", "sms", ("no_sms",), did=one,
                         **{"from": date_from, "to": date_to})
        merged.extend(_rows(resp.get("sms", [])))
    merged.sort(key=lambda r: str(r.get("date", "")), reverse=True)
    return {"sms": merged[:200], "count": len(merged),
            "from": date_from, "to": date_to}


SMS_MAX_DAYS = 90
SMS_MAX_ROWS = 2000


def _sms_direction(row):
    # Champ « type » de getSMS : « 1 » = envoyé (sortant), tout le
    # reste (« 0 ») = reçu (entrant). Même convention que
    # public_sms_meta.
    return "sortant" if str(row.get("type", "")) == "1" else "entrant"


def _filtered_sms(params, days):
    # Lignes SMS filtrées (recherche) et triées, partagé par la vue
    # JSON paginée (do_sms) et l'export CSV complet (format="csv").
    date_from, date_to = date_range(days, default=SMS_MAX_DAYS,
                                    maximum=SMS_MAX_DAYS)
    did = str(params.get("did", "")).strip()
    if did:
        if not DID_RE.match(did):
            raise BadParams("did doit contenir exactement 10 chiffres")
        dids = [did]
    else:
        info = get_dids_info()
        dids = [
            str(r.get("did", ""))
            for r in _rows(info.get("dids", []) if isinstance(info, dict) else [])
            if DID_RE.match(str(r.get("did", "")))
        ][:10]
    query = str(params.get("query", "") or "").strip()
    merged = None
    if date_to < toronto_today():
        # Fenêtre entièrement fermée : si les archives SMS couvrent
        # toute la plage, la copie est servie sans rappeler getSMS;
        # au moindre doute, None et la lecture live ci-dessous
        # reprend, inchangée.
        merged = _sms_cached_rows(date_from, date_to, dids)
    if merged is None:
        merged = []
        for one in dids:
            resp = call_list("getSMS", "sms", ("no_sms",), did=one,
                             **{"from": date_from, "to": date_to})
            merged.extend(_rows(resp.get("sms", [])))
    if query:
        merged = [
            row for row in merged
            if _query_matches(
                query,
                str(row.get("message", "")) + " " +
                str(row.get("contact", "")) + " " +
                str(row.get("did", "")),
                (str(row.get("contact", "")), str(row.get("did", ""))),
            )
        ]
    merged.sort(key=lambda r: str(r.get("date", "")), reverse=True)
    return merged, date_from, date_to


SMS_EXPORT_MAX_ROWS = 5000
SMS_CSV_FIELDS = ("date", "direction", "did", "contact", "message")


def do_sms(params):
    # Historique SMS filtré et paginé côté serveur (lecture seule),
    # même patron que l'action « calls » : période bornée à 90 jours,
    # recherche texte insensible à la casse (message, contact, numéro),
    # pagination bornée. Les lignes retournées gardent la forme brute
    # de getSMS, comme sms_history. format="csv" : export complet des
    # lignes filtrées (mêmes filtres/recherche), plafonné à 5000 et
    # signalé, même enveloppe que l'export CSV des appels.
    fmt = str(params.get("format", "json") or "json").strip().lower()
    if fmt not in ("json", "csv"):
        raise BadParams("format doit valoir json ou csv")
    days = _parse_int_param(
        params.get("days"), "days", 1, SMS_MAX_DAYS, SMS_MAX_DAYS)
    # Pagination validée avant la résolution des DID (aucun appel API
    # quand un paramètre est invalide).
    page = _parse_int_param(params.get("page"), "page", 1, None, 1)
    page_size = _parse_int_param(
        params.get("pageSize"), "pageSize", 1, 100, 20)
    merged, date_from, date_to = _filtered_sms(params, days)
    total = len(merged)
    if fmt == "csv":
        truncated = total > SMS_EXPORT_MAX_ROWS
        buf = io.StringIO()
        writer = csv.writer(buf, lineterminator="\n")
        writer.writerow(SMS_CSV_FIELDS)
        for row in merged[:SMS_EXPORT_MAX_ROWS]:
            writer.writerow([
                str(row.get("date", "")), _sms_direction(row),
                str(row.get("did", "")), str(row.get("contact", "")),
                str(row.get("message", "")),
            ])
        return {"csv": buf.getvalue(),
                "count": min(total, SMS_EXPORT_MAX_ROWS),
                "total": total, "truncated": truncated,
                "from": date_from, "to": date_to}
    truncated = total > SMS_MAX_ROWS
    merged = merged[:SMS_MAX_ROWS]
    total_pages = (total + page_size - 1) // page_size if total else 0
    start = (page - 1) * page_size
    return {"sms": merged[start:start + page_size], "total": total,
            "count": total, "page": page, "pageSize": page_size,
            "pages": total_pages, "truncated": truncated,
            "from": date_from, "to": date_to}


# --- Phase 2 : métadonnées SMS publiques (mode client) -----------------
# Action publique SANS mot de passe « public_sms_meta » : uniquement
# des compteurs sur 30 jours (entrants/sortants, global et par DID du
# compte) et la date du dernier SMS. Le corps des messages et les
# numéros des correspondants ne quittent JAMAIS le serveur : les lignes
# getSMS sont réduites à (did, type, date) dès la lecture, avant tout
# comptage. Direction : champ « type » de getSMS — « 1 » = envoyé
# (sortant), tout le reste (« 0 ») = reçu (entrant).
# Cache en processus 60 s (getSMS coûte une lecture par DID); repli
# honnête identique à public_calls : en cas d'erreur VoIP.ms, la
# dernière réponse connue de moins d'une heure est servie avec
# stale=true et son âge, sinon l'erreur d'origine remonte (502).
SMS_META_DAYS = 30
SMS_META_TTL = 60.0
SMS_META_FALLBACK_MAX_AGE = 3600.0
_SMS_META_CACHE = {"at": 0.0, "payload": None}


def _sms_meta_compute():
    date_from, date_to = date_range(
        SMS_META_DAYS, default=SMS_META_DAYS, maximum=SMS_META_DAYS)
    info = get_dids_info()
    dids = [
        str(r.get("did", ""))
        for r in _rows(info.get("dids", []) if isinstance(info, dict) else [])
        if DID_RE.match(str(r.get("did", "")))
    ][:10]
    by_did = []
    total_in = total_out = 0
    last = None
    for one in dids:
        resp = call_list("getSMS", "sms", ("no_sms",), did=one,
                         **{"from": date_from, "to": date_to})
        d_in = d_out = 0
        d_last = None
        for row in _rows(resp.get("sms", [])):
            # Réduction immédiate : seuls le sens et la date comptent;
            # contact et message ne sont jamais copiés nulle part.
            if str(row.get("type", "")) == "1":
                d_out += 1
            else:
                d_in += 1
            date = str(row.get("date", ""))
            if date and (d_last is None or date > d_last):
                d_last = date
        by_did.append({
            "did": one,
            "inbound": d_in,
            "outbound": d_out,
            "total": d_in + d_out,
            "lastSmsAt": d_last,
        })
        total_in += d_in
        total_out += d_out
        if d_last is not None and (last is None or d_last > last):
            last = d_last
    return {
        "periodDays": SMS_META_DAYS,
        "from": date_from,
        "to": date_to,
        "total": total_in + total_out,
        "inbound": total_in,
        "outbound": total_out,
        "lastSmsAt": last,
        "byDid": by_did,
    }


def do_public_sms_meta(params):
    now = time.time()
    payload = _SMS_META_CACHE["payload"]
    if payload is not None and now - _SMS_META_CACHE["at"] < SMS_META_TTL:
        result = dict(payload)
        result["cacheAgeSeconds"] = round(now - _SMS_META_CACHE["at"], 1)
        return result
    try:
        result = _sms_meta_compute()
    except Exception as exc:
        # Même repli honnête que calls/public_calls (voir do_calls).
        if payload is not None and (
                now - _SMS_META_CACHE["at"] < SMS_META_FALLBACK_MAX_AGE):
            stale = dict(payload)
            stale["stale"] = True
            stale["cacheAgeSeconds"] = round(now - _SMS_META_CACHE["at"], 1)
            stale["staleReason"] = (
                exc.code if isinstance(exc, VoipmsError)
                else type(exc).__name__)
            return stale
        raise
    _SMS_META_CACHE.update(at=now, payload=result)
    return result


# --- Phase 3 : fil d'activité public unifié (brainstorm, prop. A) ----
# Action publique SANS mot de passe « public_activity » : chronologie
# unique des 7 derniers jours fusionnant les appels (même niveau de
# détail public que public_calls) et les SMS en MÉTADONNÉES seulement
# (date, sens, DID) — jamais le corps des messages, jamais le numéro
# du correspondant : les lignes getSMS sont réduites à (did, type,
# date) dès la lecture, comme public_sms_meta. Chaque événement porte
# un statut en langage clair et, pour les échecs d'appel, une cause
# lisible déduite de la disposition (jamais le code brut seul).
# Plafond 500 événements, signalé (truncated). Cache L1 en processus
# 60 s + L2 Redis partagé (patron public_calls, clé « gw:activity ») :
# une instance froide sert la copie fraîche écrite par une autre
# instance au lieu de payer le calcul complet. Repli honnête
# identique à public_sms_meta : en cas d'erreur VoIP.ms, la dernière
# réponse connue de moins d'une heure (L1 d'abord, puis L2) est
# servie avec stale=true et son âge, sinon l'erreur remonte (502).
ACTIVITY_DAYS = 7
ACTIVITY_MAX_EVENTS = 500
ACTIVITY_TTL = 60.0
ACTIVITY_FALLBACK_MAX_AGE = 3600.0
ACTIVITY_KV_KEY = "gw:activity"
_ACTIVITY_CACHE = {"at": 0.0, "payload": None}

# Disposition CDR brute -> (statut en langage clair, cause lisible).
# La cause ne paraît que quand l'appel n'a pas abouti.
CALL_EVENT_STATUS = {
    "ANSWERED": ("answered", None),
    "NO ANSWER": ("missed", "Pas de réponse"),
    "NOANSWER": ("missed", "Pas de réponse"),
    "BUSY": ("failed", "Ligne occupée"),
    "FAILED": ("failed", "Échec de l'appel"),
}


def _activity_window():
    today = toronto_today()
    day_to = datetime.strptime(today, "%Y-%m-%d").date()
    day_from = day_to - timedelta(days=ACTIVITY_DAYS - 1)
    return day_from.strftime("%Y-%m-%d"), day_to.strftime("%Y-%m-%d")


def _activity_compute():
    date_from, date_to = _activity_window()
    # Lectures indépendantes en parallèle (patron _worker_fetch_raw) :
    # en séquence, le CDR des 7 jours, la liste des DID puis un
    # getSMS par DID s'additionnaient (~40 s mesurés à froid le
    # 2026-12-12); en parallèle, le calcul coûte le plus lent des
    # appels, pas leur somme. Mêmes données, même fenêtre, mêmes
    # champs — seul l'ordre d'attente change, et le tri final rend
    # la sortie identique. Une erreur d'une lecture fait échouer le
    # calcul entier, comme avant (repli stale de l'appelant).
    pool = ThreadPoolExecutor(max_workers=8)
    try:
        f_filtered = pool.submit(
            _filtered_calls, {"from": date_from, "to": date_to})
        f_info = pool.submit(get_dids_info)
        filtered = f_filtered.result()
        info = f_info.result()
        dids = [
            str(r.get("did", ""))
            for r in _rows(
                info.get("dids", []) if isinstance(info, dict) else [])
            if DID_RE.match(str(r.get("did", "")))
        ][:10]
        f_sms = [
            pool.submit(call_list, "getSMS", "sms", ("no_sms",), did=one,
                        **{"from": date_from, "to": date_to})
            for one in dids
        ]
        events = []
        # Appels : _filtered_calls applique EXACTEMENT la classification
        # (direction) et le niveau de détail de public_calls.
        for item, is_inbound in zip(filtered["items"],
                                    filtered["inbound"]):
            status, cause = CALL_EVENT_STATUS.get(
                item["disposition"], ("failed", "Échec de l'appel"))
            events.append({
                "kind": "call",
                "date": item["date"],
                "direction": "inbound" if is_inbound else "outbound",
                "status": status,
                "cause": cause,
                "callerid": item["callerid"],
                "destination": item["destination"],
                "description": item["description"],
                "durationSeconds": item["durationSeconds"],
                "total": item["total"],
            })
        # SMS : métadonnées seulement (voir l'en-tête de section) —
        # seuls le DID, le sens (champ « type » de getSMS, même
        # convention que public_sms_meta) et la date sont copiés
        # dans l'événement.
        for one, fut in zip(dids, f_sms):
            resp = fut.result()
            for row in _rows(resp.get("sms", [])):
                outbound = str(row.get("type", "")) == "1"
                events.append({
                    "kind": "sms",
                    "date": str(row.get("date", "")),
                    "direction": "outbound" if outbound else "inbound",
                    "status": "sent" if outbound else "received",
                    "cause": None,
                    "did": one,
                })
    finally:
        pool.shutdown(wait=False)
    events.sort(key=lambda e: e["date"], reverse=True)
    total = len(events)
    return {
        "periodDays": ACTIVITY_DAYS,
        "from": date_from,
        "to": date_to,
        "total": total,
        "count": min(total, ACTIVITY_MAX_EVENTS),
        "truncated": total > ACTIVITY_MAX_EVENTS,
        "events": events[:ACTIVITY_MAX_EVENTS],
    }


def do_public_activity(params):
    now = time.time()
    payload = _ACTIVITY_CACHE["payload"]
    if payload is not None and now - _ACTIVITY_CACHE["at"] < ACTIVITY_TTL:
        result = dict(payload)
        result["cacheAgeSeconds"] = round(now - _ACTIVITY_CACHE["at"], 1)
        return result
    # L1 non frais : le L2 a peut-être la réponse fraîche, écrite par
    # une autre instance (même fraîcheur exigée, même âge signalé, et
    # la copie remonte en L1). Sans L2, enveloppe None et rien ne
    # change — c'est ce qui rend le premier chargement indépendant
    # de l'instance qui reçoit la demande.
    envelope = _kv_get_envelope(ACTIVITY_KV_KEY)
    if envelope is not None and now - envelope["at"] < ACTIVITY_TTL:
        _ACTIVITY_CACHE.update(
            at=envelope["at"], payload=envelope["data"])
        result = dict(envelope["data"])
        result["cacheAgeSeconds"] = round(now - envelope["at"], 1)
        return result
    try:
        result = _activity_compute()
    except Exception as exc:
        # Même repli honnête que public_sms_meta (voir do_public_sms_meta).
        # Le repli cherche en L1 d'abord (comportement historique),
        # puis dans le L2, qui rend le repli indépendant de l'instance.
        if payload is not None and (
                now - _ACTIVITY_CACHE["at"] < ACTIVITY_FALLBACK_MAX_AGE):
            stale = dict(payload)
            stale["stale"] = True
            stale["cacheAgeSeconds"] = round(now - _ACTIVITY_CACHE["at"], 1)
            stale["staleReason"] = (
                exc.code if isinstance(exc, VoipmsError)
                else type(exc).__name__)
            return stale
        if envelope is not None and (
                now - envelope["at"] < ACTIVITY_FALLBACK_MAX_AGE):
            stale = dict(envelope["data"])
            stale["stale"] = True
            stale["cacheAgeSeconds"] = round(now - envelope["at"], 1)
            stale["staleReason"] = (
                exc.code if isinstance(exc, VoipmsError)
                else type(exc).__name__)
            return stale
        raise
    _ACTIVITY_CACHE.update(at=now, payload=result)
    _kv_set_envelope(ACTIVITY_KV_KEY, result, ACTIVITY_FALLBACK_MAX_AGE)
    return result


# --- Phase 3 : santé qualité × coût publique (brainstorm, prop. B) --
# Action publique SANS mot de passe « public_health_qc » : le
# croisement que la compétition ne fait pas — pour chaque destination
# du CDR sur 30 jours, taux d'échec ET coût. La destination est le
# champ « description » du CDR (qui porte le ratecenter des appels
# sortants), avec repli sur le numéro composé quand elle est vide.
# Un appel « échoue » quand il n'a pas été répondu (no answer, busy,
# failed — la même définition que les compteurs du snapshot, où busy
# compte dans failed). Tri par coût décroissant. Drapeau « watch » :
# taux d'échec ≥ 30 % ET coût parmi les 3 plus élevés, avec coût > 0
# et au moins 3 appels — un seuil d'effectif pour ne pas conclure sur
# du bruit; les effectifs restent affichés à côté des pourcentages.
# Aucune lecture nouvelle : un seul getCDR, déjà lu par ailleurs.
# Cache en processus 5 min; repli honnête identique aux autres
# actions publiques (stale < 1 h signalé, sinon l'erreur remonte).
HEALTH_QC_DAYS = 30
HEALTH_QC_TTL = 300.0
HEALTH_QC_FALLBACK_MAX_AGE = 3600.0
HEALTH_QC_WATCH_MIN_CALLS = 3
HEALTH_QC_WATCH_TOP_COSTS = 3
HEALTH_QC_WATCH_MIN_FAILURE_RATE = 30.0
_HEALTH_QC_CACHE = {"at": 0.0, "payload": None}


def _health_qc_compute():
    today = toronto_today()
    day_to = datetime.strptime(today, "%Y-%m-%d").date()
    day_from = day_to - timedelta(days=HEALTH_QC_DAYS - 1)
    date_from = day_from.strftime("%Y-%m-%d")
    date_to = day_to.strftime("%Y-%m-%d")
    resp = call_cdr(date_from, date_to, -5)
    groups = {}
    for row in _rows(resp.get("cdr", []) if isinstance(resp, dict) else []):
        label = (str(row.get("description", "")).strip()
                 or str(row.get("destination", "")).strip() or "—")
        group = groups.setdefault(label, {
            "destination": label, "calls": 0, "answered": 0,
            "seconds": 0, "cost": 0.0})
        group["calls"] += 1
        disposition = str(row.get("disposition", "")).upper()
        if CALLS_DISPOSITIONS.get(disposition, "failed") == "answered":
            group["answered"] += 1
        group["seconds"] += int(
            _num(row.get("seconds", row.get("duration", 0))))
        group["cost"] += _num(row.get("total", 0))
    destinations = []
    for group in groups.values():
        calls = group["calls"]
        failed = calls - group["answered"]
        destinations.append({
            "destination": group["destination"],
            "calls": calls,
            "answered": group["answered"],
            "failed": failed,
            "failureRatePct": round(100.0 * failed / calls, 1),
            "minutes": round(group["seconds"] / 60, 4),
            "totalCost": round(group["cost"], 4),
            "avgCostPerCall": round(group["cost"] / calls, 4),
            "watch": False,
        })
    destinations.sort(key=lambda d: d["totalCost"], reverse=True)
    top_costly = {
        d["destination"]
        for d in destinations[:HEALTH_QC_WATCH_TOP_COSTS]
        if d["totalCost"] > 0
    }
    for dest in destinations:
        dest["watch"] = (
            dest["failureRatePct"] >= HEALTH_QC_WATCH_MIN_FAILURE_RATE
            and dest["calls"] >= HEALTH_QC_WATCH_MIN_CALLS
            and dest["destination"] in top_costly)
    return {
        "periodDays": HEALTH_QC_DAYS,
        "from": date_from,
        "to": date_to,
        "count": len(destinations),
        "destinations": destinations,
    }


def do_public_health_qc(params):
    now = time.time()
    payload = _HEALTH_QC_CACHE["payload"]
    if payload is not None and now - _HEALTH_QC_CACHE["at"] < HEALTH_QC_TTL:
        result = dict(payload)
        result["cacheAgeSeconds"] = round(now - _HEALTH_QC_CACHE["at"], 1)
        return result
    try:
        result = _health_qc_compute()
    except Exception as exc:
        # Même repli honnête que public_activity (voir plus haut).
        if payload is not None and (
                now - _HEALTH_QC_CACHE["at"] < HEALTH_QC_FALLBACK_MAX_AGE):
            stale = dict(payload)
            stale["stale"] = True
            stale["cacheAgeSeconds"] = round(now - _HEALTH_QC_CACHE["at"], 1)
            stale["staleReason"] = (
                exc.code if isinstance(exc, VoipmsError)
                else type(exc).__name__)
            return stale
        raise
    _HEALTH_QC_CACHE.update(at=now, payload=result)
    return result


# --- Phase 4 : état réel du téléphone Siperb (module Téléphone) -----
# Action publique SANS mot de passe « public_phone_state » : l'état
# réel de la passerelle Siperb du module Téléphone — la connexion
# « VoIP.ms » est-elle là et active, et le téléphone web est-il
# ouvert en ce moment. Le PAT Siperb vit UNIQUEMENT dans la variable
# d'environnement SIPERB_PAT (côté serveur); absente → la réponse
# honnête configured:false, jamais une erreur. Auth Siperb en deux
# temps : POST /Login (PAT en Bearer) retourne {UserId,
# SessionToken}, ensuite chaque GET porte X-Api-Key: <SessionToken>.
# La session est gardée en mémoire du processus seulement (réutilisée
# ~1 h, reconnexion unique sur 401) et n'est jamais journalisée.
#
# ⚠️ LISTE BLANCHE STRICTE : le détail d'une connexion Siperb
# contient le MOT DE PASSE SIP en clair dans son bloc Registration,
# et un appareil porte un ProvisionToken. La réponse est donc
# CONSTRUITE champ par champ à partir de la liste blanche ci-dessous
# — jamais de passage direct d'une réponse Siperb, jamais le bloc
# Registration brut. Status.state (« UNKNOWN » chez Siperb) n'est
# pas un état affichable : il n'est jamais copié. phoneOpen est
# DÉDUIT de l'expiration RegisterState de l'appareil web comparée à
# maintenant (une expiration passée = le téléphone web est fermé,
# pas un compte brisé). Erreurs : jamais le corps d'une réponse
# Siperb dans un message (il pourrait contenir un écho sensible),
# seulement le code HTTP. Cache en processus 60 s; repli honnête
# identique aux autres actions publiques (stale < 1 h signalé,
# sinon l'erreur remonte en 502).
SIPERB_API_BASE = "https://api.siperb.com"
SIPERB_TIMEOUT = 10
SIPERB_SESSION_TTL = 3600.0
PHONE_STATE_TTL = 60.0
PHONE_STATE_FALLBACK_MAX_AGE = 3600.0
_PHONE_STATE_CACHE = {"at": 0.0, "payload": None}
_SIPERB_SESSION = {"at": 0.0, "user_id": "", "token": ""}


class SiperbError(Exception):
    """Siperb a refusé ou est injoignable — code sûr seulement."""

    def __init__(self, code):
        self.code = code
        super().__init__("Siperb : " + code)


def _siperb_http(method, path, pat=None, session_token=None):
    req = urllib.request.Request(SIPERB_API_BASE + path, method=method)
    if pat is not None:
        req.add_header("Authorization", "Bearer " + pat)
    if session_token is not None:
        req.add_header("X-Api-Key", session_token)
    try:
        with urllib.request.urlopen(req, timeout=SIPERB_TIMEOUT) as resp:
            return json.loads(resp.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as exc:
        # Jamais le corps de la réponse : codes HTTP seulement.
        raise SiperbError("http_%d" % exc.code)
    except Exception:
        raise SiperbError("unreachable")


def _siperb_session(pat):
    now = time.time()
    if (_SIPERB_SESSION["token"]
            and now - _SIPERB_SESSION["at"] < SIPERB_SESSION_TTL):
        return _SIPERB_SESSION["user_id"], _SIPERB_SESSION["token"]
    payload = _siperb_http("POST", "/Login", pat=pat)
    user_id = token = ""
    if isinstance(payload, dict):
        user_id = str(payload.get("UserId") or "")
        token = str(payload.get("SessionToken") or "")
    if not user_id or not token:
        raise SiperbError("login_invalid_response")
    _SIPERB_SESSION.update(at=now, user_id=user_id, token=token)
    return user_id, token


def _siperb_get(suffix, pat):
    user_id, token = _siperb_session(pat)
    try:
        return _siperb_http(
            "GET", "/Users/" + user_id + suffix, session_token=token)
    except SiperbError as exc:
        if exc.code != "http_401":
            raise
        # Session expirée ou révoquée : une reconnexion, un réessai.
        _SIPERB_SESSION.update(at=0.0, user_id="", token="")
        user_id, token = _siperb_session(pat)
        return _siperb_http(
            "GET", "/Users/" + user_id + suffix, session_token=token)


def _parse_iso_utc(value):
    """Horodatage ISO 8601 de Siperb (suffixe Z) → datetime UTC ou None."""
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def _siperb_host(value):
    """SbcServer peut être un dict {Host: ...} ou une simple chaîne."""
    if isinstance(value, str) and value.strip():
        return value.strip()
    if isinstance(value, dict):
        for key in ("Host", "host", "Name", "name", "Address", "address"):
            if value.get(key):
                return str(value[key])
    return None


def _host_from_sip_uri(value):
    """« sip:compte@ca.voip.ms:5060;transport=udp » → « ca.voip.ms »."""
    text = str(value or "")
    if "@" not in text:
        return None
    host = text.rsplit("@", 1)[1].split(":")[0].split(";")[0].strip()
    return host or None


def _phone_state_compute(pat):
    devices = _siperb_get("/Devices", pat)
    connections = _siperb_get("/Connections", pat)
    now_utc = datetime.now(timezone.utc)

    # Téléphone web : l'appareil dont l'expiration RegisterState est
    # la plus tardive décide; sa latence l'accompagne.
    phone_expires = None
    phone_expires_raw = None
    phone_latency = None
    for device in _rows(devices):
        register = device.get("RegisterState")
        if not isinstance(register, dict):
            continue
        expires = _parse_iso_utc(register.get("Expires"))
        if expires is None:
            continue
        if phone_expires is None or expires > phone_expires:
            phone_expires = expires
            phone_expires_raw = str(register.get("Expires"))
            latency = device.get("Latency")
            raw_latency = (
                latency.get("LatencyMilliseconds")
                if isinstance(latency, dict) else None)
            latency_num = _num(raw_latency, None)
            phone_latency = (
                int(round(latency_num)) if latency_num is not None else None)

    # Connexion « VoIP.ms » : la liste donne l'id, le détail donne
    # l'état. Repli : la première connexion d'enregistrement sortant.
    target = None
    for conn in _rows(connections):
        if str(conn.get("Name", "")) == "VoIP.ms":
            target = conn
            break
    if target is None:
        for conn in _rows(connections):
            if str(conn.get("Type", "")) == "OutboundRegistration":
                target = conn
                break

    found = target is not None
    enabled = False
    registrar = sbc = sip_account = None
    if found:
        detail = target
        conn_id = str(target.get("ConnectionId", ""))
        if conn_id:
            full = _siperb_get(
                "/Connections/" + urllib.parse.quote(conn_id, safe=""), pat)
            if isinstance(full, dict) and full:
                detail = full
        registration = detail.get("Registration")
        if not isinstance(registration, dict):
            registration = {}
        # LISTE BLANCHE : seuls ces champs précis sortent du bloc
        # Registration — le mot de passe SIP qui s'y trouve ne peut
        # pas suivre, le bloc lui-même n'est jamais copié.
        registrar = registration.get("registrar_address") or None
        if not registrar:
            registrar = _host_from_sip_uri(registration.get("aor"))
        sip_account = registration.get("username") or None
        sbc = _siperb_host(detail.get("SbcServer"))
        if not sbc:
            sbc = _host_from_sip_uri(registration.get("binding"))
        enabled = (
            not _truthy(detail.get("Disabled"))
            and not _truthy(registration.get("disabled")))

    return {
        "configured": True,
        "connectionFound": found,
        "connectionEnabled": enabled,
        "registrar": registrar,
        "sbc": sbc,
        "sipAccount": sip_account,
        "phoneOpen": phone_expires is not None and phone_expires > now_utc,
        "phoneExpiresAt": phone_expires_raw,
        "phoneLatencyMs": phone_latency,
        "measuredAt": toronto_now().isoformat(),
    }


def do_public_phone_state(params):
    pat = env("SIPERB_PAT")
    if not pat:
        # Pas configuré : réponse honnête et complète, pas une erreur.
        return {
            "configured": False,
            "connectionFound": False,
            "connectionEnabled": False,
            "registrar": None,
            "sbc": None,
            "sipAccount": None,
            "phoneOpen": False,
            "phoneExpiresAt": None,
            "phoneLatencyMs": None,
            "measuredAt": toronto_now().isoformat(),
        }
    now = time.time()
    payload = _PHONE_STATE_CACHE["payload"]
    if payload is not None and now - _PHONE_STATE_CACHE["at"] < PHONE_STATE_TTL:
        result = dict(payload)
        result["cacheAgeSeconds"] = round(now - _PHONE_STATE_CACHE["at"], 1)
        return result
    try:
        result = _phone_state_compute(pat)
    except Exception as exc:
        # Même repli honnête que public_health_qc (voir plus haut).
        if payload is not None and (
                now - _PHONE_STATE_CACHE["at"] < PHONE_STATE_FALLBACK_MAX_AGE):
            stale = dict(payload)
            stale["stale"] = True
            stale["cacheAgeSeconds"] = round(now - _PHONE_STATE_CACHE["at"], 1)
            stale["staleReason"] = (
                exc.code if isinstance(exc, SiperbError)
                else type(exc).__name__)
            return stale
        raise
    _PHONE_STATE_CACHE.update(at=now, payload=result)
    return result


# --- Phase 4 : amorce du téléphone NATIF Siperb (adaptateur nº 2) --
# Action ADMIN (mot de passe exigé) « phone_bootstrap » : prépare,
# côté serveur, ce qu'il faut au SDK headless Siperb dans le
# navigateur pour s'enregistrer via le Proxy Siperb avec NOTRE
# interface (aucune UI Siperb, aucun iframe). Le serveur fait le
# POST /Login avec le PAT (env SIPERB_PAT), puis lit le provisioning
# de l'appareil Script (env SIPERB_DEVICE_TOKEN) par le même appel
# REST que le chargeur officiel : GET /Users/{uid}/Devices/{token}/
# ?password=yes&settings_json=yes (spec OpenAPI de Siperb : le
# paramètre password=yes inclut le mot de passe SIP et le JWT du
# provisioning; settings_json=yes inclut le bloc Settings_json).
# Le navigateur ne reçoit QUE {session, provisioning} : le PAT et
# le Device Token ne quittent jamais le serveur.
#
# POURQUOI ADMIN ET PAS PUBLIC : la réponse remet un vrai pouvoir
# d'appel — le jeton de session Siperb (qui sert AUSSI de clé
# X-Api-Key de leur API, et que /Login peut réutiliser jusqu'à
# 25 jours) et le provisioning de l'appareil. Sur la page publique,
# n'importe quel visiteur pourrait s'enregistrer et appeler aux
# frais du compte. Derrière le mot de passe admin, seul le
# navigateur du propriétaire le reçoit, et le module le garde en
# mémoire seulement (jamais dans le stockage du navigateur).
#
# GARDE-FOU PROXY (le point de sécurité central) : le provisioning
# d'un appareil en mode Proxy pointe vers les SBC de Siperb, et son
# SipPassword est le mot de passe de CETTE jambe-là (navigateur →
# Siperb) — le mot de passe VoIP.ms vit dans la Connection, côté
# serveurs Siperb, et n'en sort jamais (doc officielle Siperb :
# « PBX credentials stay off the browser »; leur guide headless
# recommande provisioning + proxy « for anything public », par
# opposition à la page d'exemple qui met un vrai mot de passe SIP
# dans le code client). En mode direct (WebSocket), au contraire,
# SipPassword SERAIT le vrai mot de passe du PBX livré au
# navigateur : si l'appareil n'est pas en mode Proxy et que le
# serveur WSS n'est pas un *.siperb.com, on REFUSE de remettre le
# provisioning (problem=device_not_proxy). Liste blanche stricte
# sur les champs du provisioning : rien d'autre ne traverse.
PHONE_BOOTSTRAP_FIELDS = (
    "SipWssServer", "SipWebsocketPort", "SipServerPath",
    "SipUsername", "SipPassword", "SipDomain", "SipContact",
    "profileName", "RegistrationMode", "SipJwt",
)


def do_phone_bootstrap(params):
    pat = env("SIPERB_PAT")
    device_token = env("SIPERB_DEVICE_TOKEN")
    base = {
        "patConfigured": bool(pat),
        "deviceConfigured": bool(device_token),
        "session": None,
        "provisioning": None,
        "measuredAt": toronto_now().isoformat(),
    }
    if not pat or not device_token:
        return dict(base, configured=False, ready=False,
                    problem="not_configured")
    user_id, token = _siperb_session(pat)
    suffix = ("/Devices/" + urllib.parse.quote(device_token, safe="")
              + "/?password=yes&settings_json=yes")
    device = _siperb_get(suffix, pat)
    if not isinstance(device, dict) \
            or str(device.get("Platform", "")) != "script":
        return dict(base, configured=True, ready=False,
                    problem="device_not_script")
    settings = device.get("Settings_json")
    if not isinstance(settings, dict) or not settings:
        return dict(base, configured=True, ready=False,
                    problem="provisioning_missing")
    provisioning = {
        key: settings.get(key) for key in PHONE_BOOTSTRAP_FIELDS
        if settings.get(key) is not None
    }
    mode = str(provisioning.get("RegistrationMode") or "")
    wss = str(provisioning.get("SipWssServer") or "")
    if mode != "Proxy" and not wss.endswith(".siperb.com"):
        # Mode direct : SipPassword serait le mot de passe VoIP.ms.
        # On ne le remettra jamais à un navigateur.
        return dict(base, configured=True, ready=False,
                    problem="device_not_proxy")
    for required in ("SipWssServer", "SipUsername", "SipPassword",
                     "SipDomain"):
        if not provisioning.get(required):
            return dict(base, configured=True, ready=False,
                        problem="provisioning_incomplete")
    return dict(base, configured=True, ready=True, problem=None,
                session={"userId": user_id, "sessionToken": token},
                provisioning=provisioning)


def do_voicemails(params):
    resp = api_call("getVoicemails")
    boxes = _rows(resp.get("voicemails", []) if isinstance(resp, dict) else [])
    # sanitize() retire déjà le champ "password" de chaque boîte.
    return {"voicemails": boxes, "count": len(boxes)}


def need_mailbox(params):
    mailbox = str(params.get("mailbox", "")).strip()
    if not MAILBOX_RE.match(mailbox):
        raise BadParams("mailbox invalide")
    return mailbox


def need_folder(params):
    folder = str(params.get("folder", "INBOX")).strip() or "INBOX"
    if not FOLDER_RE.match(folder):
        raise BadParams("folder invalide")
    return folder


def do_voicemail_messages(params):
    mailbox = need_mailbox(params)
    folder = need_folder(params)
    resp = call_list("getVoicemailMessages", "messages", ("no_messages",),
                     mailbox=mailbox, folder=folder)
    rows = _rows(resp.get("messages", []))
    return {"messages": rows, "count": len(rows),
            "mailbox": mailbox, "folder": folder}


def do_voicemail_mark(params):
    # Écriture codée, protégée par le mot de passe admin; non exercée
    # pendant le développement (aucun test réel sur le compte).
    mailbox = need_mailbox(params)
    folder = need_folder(params)
    num = str(params.get("message_num", "")).strip()
    if not num.isdigit() or not (1 <= int(num) <= 999999):
        raise BadParams("message_num invalide")
    listened = as_bool(params.get("listened"), "listened")
    return api_call("markListenedVoicemailMessage", mailbox=mailbox,
                    folder=folder, message_num=int(num),
                    listened="yes" if listened else "no")


def do_voicemail_delete_all(params):
    # delMessages efface TOUS les messages de la boîte (l'API n'offre
    # pas de suppression par message). Garde-fou : le paramètre confirm
    # doit répéter exactement le numéro de boîte. Codé, non exercé.
    mailbox = need_mailbox(params)
    if str(params.get("confirm", "")).strip() != mailbox:
        raise BadParams(
            "confirm doit répéter exactement le numéro de boîte : "
            "delMessages efface TOUS ses messages")
    return api_call("delMessages", mailbox=mailbox)


# --- Cache court partagé (enregistrements, répertoire) --------------
# Lectures VoIP.ms lentes dont le contenu bouge peu à court terme :
# la réponse est cachée L1 mémoire + L2 Redis sous une clé dérivée
# des paramètres normalisés (même esprit que _calls_cache_key,
# hachée comme _kv_calls_key), avec le TTL des réponses d'appels
# (_calls_ttl, réglage « calls_ttl_s »). Seules les réponses
# calculées sans erreur sont cachées : une exception du calcul
# remonte telle quelle et ne laisse aucune entrée. Les originaux
# restent chez VoIP.ms; les copies sont périssables et purgeables
# (scopes « recordings » / « directory » de cache_purge).
_RECORDINGS_CACHE = {}
_DIRECTORY_CACHE = {}
_SHORT_CACHE_MAX = 128


def _norm_days(value, default):
    # Même normalisation que date_range : entier borné à 1..365,
    # défaut si la valeur est illisible.
    try:
        days = int(value)
    except (TypeError, ValueError):
        days = default
    return max(1, min(days, 365))


def _short_cached(cache, kv_prefix, norm, compute):
    """Réponse de compute() servie du cache court quand elle y est.

    L1 (cette instance) d'abord, puis L2 (autres instances), sinon
    compute() puis écriture dans les deux couches. Fail-open sur le
    L2 comme partout : sans Redis, le L1 seul s'applique.
    """
    key = json.dumps(norm, sort_keys=True, ensure_ascii=False)
    now = time.time()
    ttl = _calls_ttl()
    entry = cache.get(key)
    if entry is not None and now - entry["at"] < ttl:
        return entry["result"]
    kv_key = kv_prefix + hashlib.sha256(key.encode()).hexdigest()
    envelope = _kv_get_envelope(kv_key)
    if envelope is not None and now - envelope["at"] < ttl:
        if len(cache) > _SHORT_CACHE_MAX:
            cache.clear()
        cache[key] = {"at": envelope["at"], "result": envelope["data"]}
        return envelope["data"]
    result = compute()
    if len(cache) > _SHORT_CACHE_MAX:
        cache.clear()
    cache[key] = {"at": now, "result": result}
    _kv_set_envelope(kv_key, result, ttl)
    return result


def _recordings_compute(days):
    # Liste des enregistrements seulement (métadonnées de
    # getCallRecordings) : l'audio n'est jamais téléchargé ici.
    sip = env("VOIPMS_SIP_ACCOUNT")
    date_from, date_to = date_range(days, default=30)
    resp = api_call("getCallRecordings", account=sip,
                    date_from=date_from, date_to=date_to)
    rows = _rows(resp.get("recordings", []) if isinstance(resp, dict) else [])
    return {"recordings": rows[:100], "count": len(rows),
            "total": resp.get("recordsTotal") if isinstance(resp, dict) else None,
            "from": date_from, "to": date_to}


def do_recordings(params):
    sip = env("VOIPMS_SIP_ACCOUNT")
    if not sip:
        return {"ok": False, "error": "VOIPMS_SIP_ACCOUNT manquant",
                "recordings": []}
    days = _norm_days(params.get("days"), 30)
    return _short_cached(_RECORDINGS_CACHE, "gw:recordings:",
                         {"days": days},
                         lambda: _recordings_compute(days))


TRANSACTIONS_EXPORT_MAX_ROWS = 5000
TRANSACTIONS_CSV_FIELDS = ("date", "description", "ammount")


def do_transactions(params):
    # Historique des transactions (lecture seule), 90 jours par
    # défaut. format="csv" : export complet de la fenêtre, plafonné
    # à 5000 lignes et signalé, même enveloppe que les exports CSV
    # des appels et des SMS. Le champ montant garde l'orthographe
    # « ammount » de l'API VoIP.ms.
    fmt = str(params.get("format", "json") or "json").strip().lower()
    if fmt not in ("json", "csv"):
        raise BadParams("format doit valoir json ou csv")
    date_from, date_to = date_range(params.get("days"), default=90)
    rows = None
    if date_to < toronto_today():
        # Fenêtre entièrement fermée : si les archives transactions
        # couvrent toute la plage, la copie est servie sans rappeler
        # getTransactionHistory; au moindre doute, None et la lecture
        # live ci-dessous reprend, inchangée.
        rows = _tx_cached_rows(date_from, date_to)
    if rows is None:
        resp = call_list("getTransactionHistory", "transactions", (),
                         date_from=date_from, date_to=date_to)
        rows = _rows(resp.get("transactions", []))
    rows.sort(key=lambda r: str(r.get("date", "")), reverse=True)
    if fmt == "csv":
        total = len(rows)
        truncated = total > TRANSACTIONS_EXPORT_MAX_ROWS
        buf = io.StringIO()
        writer = csv.writer(buf, lineterminator="\n")
        writer.writerow(TRANSACTIONS_CSV_FIELDS)
        for row in rows[:TRANSACTIONS_EXPORT_MAX_ROWS]:
            writer.writerow([
                row.get(field) if row.get(field) is not None else ""
                for field in TRANSACTIONS_CSV_FIELDS
            ])
        return {"csv": buf.getvalue(),
                "count": min(total, TRANSACTIONS_EXPORT_MAX_ROWS),
                "total": total, "truncated": truncated,
                "from": date_from, "to": date_to}
    return {"transactions": rows[:200], "count": len(rows),
            "from": date_from, "to": date_to}


DIRECTORY_PARTS = (
    ("phonebook", "getPhonebook", "phonebook", ("no_phonebook",)),
    ("ivrs", "getIVRs", "ivrs", ("no_ivr",)),
    ("ring_groups", "getRingGroups", "ringgroups", ("no_ringgroup",)),
    ("queues", "getQueues", "queues", ("no_queue",)),
    ("time_conditions", "getTimeConditions", "timeconditions",
     ("no_timecondition",)),
)


def _directory_compute():
    # Lecture seule : chaque partie est tolérante (état vide normal ou
    # erreur rapportée par partie, jamais un 500 global).
    result = {}
    for name, method, list_key, empty_codes in DIRECTORY_PARTS:
        part = call_tolerant(method)
        if not part["ok"] and part.get("error") in empty_codes:
            part = {"ok": True, "empty": True,
                    "result": {"status": "success", list_key: []}}
        if part["ok"]:
            rows = _rows((part["result"] or {}).get(list_key, []))
            # getPhonebook peut retourner sa liste sous une autre clé :
            # repli sur la première liste trouvée dans la réponse.
            if not rows and isinstance(part["result"], dict):
                for value in part["result"].values():
                    if isinstance(value, (list, dict)):
                        rows = _rows(value)
                        if rows:
                            break
            part = dict(part)
            part["rows"] = rows
            part["count"] = len(rows)
        result[name] = part
    return result


# --- Historique des photos serveur (Comparaison « Rewind ») ---------
# Liste Redis gw:snaphistory, plus récente d'abord; chaque entrée est
# {"at": epoch, "data": payload du worker}. Alimentée par
# do_worker_cycle après un stockage réussi (le payload y est complet,
# format importsnapshot) — le chemin /api/snapshot construit un autre
# format (data.json du tableau), on n'y mélange donc pas les formats.
# Au plus une entrée par 10 minutes; bornée par le réglage
# snap_history_days (Admin → Système, défaut 7 jours) et un plafond
# dur de 500 entrées. Lecture seule partout ailleurs : le rewind ne
# réécrit jamais la photo live. Fail-open Redis comme partout.
SNAP_HISTORY_KEY = "gw:snaphistory"
SNAP_HISTORY_CAP = 500
SNAP_HISTORY_MIN_GAP = 600.0


def _snap_history_entries():
    """Entrées de l'historique, plus récentes d'abord; None si le L2
    est injoignable (à distinguer d'un historique vide)."""
    raw = _kv_command(["LRANGE", SNAP_HISTORY_KEY, "0", "-1"])
    if not isinstance(raw, list):
        return None
    entries = []
    for item in raw:
        try:
            obj = json.loads(item)
        except (TypeError, ValueError):
            continue
        if isinstance(obj, dict) and isinstance(obj.get("data"), dict):
            entries.append(obj)
    return entries


def _snap_history_trim(now):
    """Applique la rétention (jours) et le plafond dur à la liste.

    Les entrées sont triées de la plus récente à la plus ancienne :
    on garde le préfixe encore dans la fenêtre, on coupe le reste.
    """
    entries = _snap_history_entries()
    if not entries:
        return
    cutoff = now - _cache_settings()["snap_history_days"] * 86400.0
    keep = 0
    for entry in entries:
        try:
            at = float(entry.get("at") or 0)
        except (TypeError, ValueError):
            at = 0.0
        if at < cutoff or keep >= SNAP_HISTORY_CAP:
            break
        keep += 1
    if keep < len(entries):
        if keep <= 0:
            _kv_command(["DEL", SNAP_HISTORY_KEY])
        else:
            _kv_command(["LTRIM", SNAP_HISTORY_KEY, "0", str(keep - 1)])


def _snap_history_append(payload):
    """Ajoute la photo du cycle à l'historique. Fail-open : True si
    l'entrée est ajoutée, False sinon (entrée trop récente, Redis
    absent/en erreur) — jamais d'exception, le cycle continue."""
    try:
        now = time.time()
        head = _kv_command(["LRANGE", SNAP_HISTORY_KEY, "0", "0"])
        if isinstance(head, list) and head:
            try:
                head_at = float(json.loads(head[0]).get("at") or 0)
            except (TypeError, ValueError, AttributeError):
                head_at = 0.0
            if now - head_at < SNAP_HISTORY_MIN_GAP:
                return False
        entry = json.dumps({"at": now, "data": payload},
                           ensure_ascii=False)
        if _kv_command(["LPUSH", SNAP_HISTORY_KEY, entry]) is None:
            return False
        _snap_history_trim(now)
        return True
    except Exception:
        return False


def do_snapshot_history_list(params):
    try:
        limit = int(params.get("limit", 50))
    except (TypeError, ValueError):
        raise BadParams("limit doit être un nombre entier")
    limit = max(1, min(200, limit))
    entries = _snap_history_entries()
    if entries is None:
        return {"available": False, "count": 0, "entries": [],
                "oldestAt": None, "newestAt": None}
    out = []
    for entry in entries[:limit]:
        data = entry["data"]
        out.append({
            "at": entry.get("at"),
            "measuredAt": data.get("measuredAt"),
            "balanceCad": data.get("balanceCad"),
            "cdrCallsToday": data.get("cdrCallsToday"),
        })
    return {
        "available": True,
        "count": len(entries),
        "entries": out,
        "oldestAt": entries[-1]["data"].get("measuredAt")
                    if entries else None,
        "newestAt": entries[0]["data"].get("measuredAt")
                    if entries else None,
    }


def do_snapshot_history_get(params):
    want_at = params.get("at")
    want_measured = params.get("measuredAt")
    if want_at is None and not want_measured:
        raise BadParams("at ou measuredAt requis")
    target = None
    if want_at is not None:
        try:
            target = float(want_at)
        except (TypeError, ValueError):
            raise BadParams("at doit être un nombre")
    entries = _snap_history_entries()
    if entries is None:
        return {"available": False, "found": False}
    for entry in entries:
        if target is not None:
            try:
                if float(entry.get("at") or 0) != target:
                    continue
            except (TypeError, ValueError):
                continue
        elif entry["data"].get("measuredAt") != want_measured:
            continue
        return {"available": True, "found": True,
                "at": entry.get("at"), "data": entry["data"]}
    return {"available": True, "found": False}


def do_directory(params):
    # Aucun paramètre ne détermine la réponse : la clé normalisée est
    # constante et la réponse entière vit dans le cache court (voir
    # _short_cached), le répertoire bougeant très rarement.
    return _short_cached(_DIRECTORY_CACHE, "gw:directory:", {},
                         _directory_compute)


ACTIONS = {
    "ip": do_ip,
    "ip_status": do_ip_status,
    "phone_bootstrap": do_phone_bootstrap,
    "status": do_status,
    "cdr": do_cdr,
    "calls": do_calls,
    "cache_info": do_cache_info,
    "cache_purge": do_cache_purge,
    "cache_settings_set": do_cache_settings_set,
    "snapshot_history_list": do_snapshot_history_list,
    "snapshot_history_get": do_snapshot_history_get,
    "archive_warm": do_archive_warm,
    "sms_archive_warm": do_sms_archive_warm,
    "transactions_archive_warm": do_transactions_archive_warm,
    "server_log": do_server_log,
    "set_sms": do_set_sms,
    "set_routing": do_set_routing,
    "set_pop": do_set_pop,
    "send_sms": do_send_sms,
    "tableau_get": do_tableau_get,
    "tableau_set": do_tableau_set,
    "sms_history": do_sms_history,
    "sms": do_sms,
    "voicemails": do_voicemails,
    "voicemail_messages": do_voicemail_messages,
    "voicemail_mark": do_voicemail_mark,
    "voicemail_delete_all": do_voicemail_delete_all,
    "recordings": do_recordings,
    "transactions": do_transactions,
    "directory": do_directory,
}

# Voie de lecture PUBLIQUE (sans mot de passe admin) : le journal
# d'appels filtré, que le snapshot public expose déjà pour le jour
# courant, les métadonnées SMS (compteurs seulement, aucun contenu
# ni correspondant — voir do_public_sms_meta), le fil d'activité
# unifié 7 jours (appels + métadonnées SMS — voir do_public_activity)
# et la santé qualité×coût par destination (voir do_public_health_qc),
# et l'état réel du téléphone Siperb en liste blanche stricte
# (voir do_public_phone_state). La page est publique
# avec l'autorisation explicite du propriétaire, qui sait que
# numéros, solde et logs y sont visibles.
# Aucune action d'administration ne passe par cette voie.
PUBLIC_ACTIONS = {
    "public_calls": do_calls,
    "public_sms_meta": do_public_sms_meta,
    "public_activity": do_public_activity,
    "public_health_qc": do_public_health_qc,
    "public_phone_state": do_public_phone_state,
}


# --- Voie téléphone Termux (worker plateforme, spec téléphone §5/§8) --
# Le téléphone du propriétaire roule le worker plateforme et pousse
# deux choses, authentifiées par le secret partagé X-GW-Alert-Key
# (variable GW_ALERT_KEY, comparée en temps constant) — jamais par le
# mot de passe admin, que le téléphone ne détient pas :
#   - l'alerte de changement d'IP résidentielle : POST brut vers
#     /api/phone-alert (réécrit vers cette fonction, voir vercel.json)
#     avec le corps même de l'alerte, ou l'action « phone_alert »;
#     gardée sous gw:phonealert jusqu'à ce que le cron du tableau la
#     relaie (même patron que les alertes d'enregistrement);
#   - sa photo du compte : action « phone_snapshot », corps = le
#     payload de worker/snapshot.py build_payload (déjà validé à la
#     source); gardée en enveloppe {"at", "data"} sous
#     gw:phonesnapshot, comme les autres copies L2, pour le pipeline
#     du tableau. Ni l'une ni l'autre n'appelle VoIP.ms.
# Fail-open Redis comme partout : un L2 absent ou en erreur donne
# stored:false dans le résultat, jamais un 500.
PHONE_ALERT_KEY = "gw:phonealert"
PHONE_SNAPSHOT_KEY = "gw:phonesnapshot"
PHONE_ALERT_TTL = 30 * 24 * 3600
PHONE_SNAPSHOT_TTL = 24 * 3600
# Une photo du worker (50 appels récents + DID) dépasse le plafond
# des actions admin; la voie téléphone a son propre plafond, borné.
PHONE_MAX_BODY = 262144


def _short_str(value, limit=128):
    if value is None:
        return ""
    return str(value)[:limit]


def do_phone_alert(params):
    # Corps posté par worker/phone_guard.py : {"event": "ip_changed",
    # "old": ..., "new": ..., "ssid": ..., "at": ...}. On ne garde que
    # ces champs, en texte borné, plus l'heure de réception serveur.
    if params.get("event") != "ip_changed":
        raise BadParams("event doit valoir ip_changed")
    new_ip = _short_str(params.get("new"))
    if not new_ip:
        raise BadParams("new (nouvelle IP) est requis")
    record = {
        "event": "ip_changed",
        "old": _short_str(params.get("old")),
        "new": new_ip,
        "ssid": _short_str(params.get("ssid")),
        "at": _short_str(params.get("at"), 64),
        "receivedAt": toronto_now().isoformat(),
    }
    stored = _kv_command(
        ["SET", PHONE_ALERT_KEY,
         json.dumps(record, ensure_ascii=False),
         "EX", str(PHONE_ALERT_TTL)]
    ) == "OK"
    return {"stored": stored, "new": new_ip}


def do_phone_snapshot(params):
    # Validation minimale : la forme qui compte pour le pipeline
    # (fraîcheur, enregistrement, solde, appels du jour); le reste du
    # payload est stocké tel quel.
    if not isinstance(params, dict):
        raise BadParams("params doit être l'objet snapshot du worker")
    measured = params.get("measuredAt")
    if not isinstance(measured, str) or not measured:
        raise BadParams("snapshot.measuredAt requis")
    if not isinstance(params.get("registered"), bool):
        raise BadParams("snapshot.registered doit être booléen")
    balance = params.get("balanceCad")
    if isinstance(balance, bool) or not isinstance(balance, (int, float)):
        raise BadParams("snapshot.balanceCad doit être un nombre")
    calls = params.get("recentCalls")
    if not isinstance(calls, list) or len(calls) > 200:
        raise BadParams("snapshot.recentCalls doit être une liste (max 200)")
    envelope = json.dumps(
        {"at": time.time(), "data": params}, ensure_ascii=False)
    stored = _kv_command(
        ["SET", PHONE_SNAPSHOT_KEY, envelope,
         "EX", str(PHONE_SNAPSHOT_TTL)]
    ) == "OK"
    return {"stored": stored, "measuredAt": measured}


PHONE_ACTIONS = {
    "phone_alert": do_phone_alert,
    "phone_snapshot": do_phone_snapshot,
}


# --- Cycle worker natif Vercel (prototype, 2026-12-12) --------------
# Design : ~/workspace/goodwon-platform/VERCEL-NATIVE-DESIGN.md.
# L'action « worker_cycle » rejoue, DANS la fonction Vercel, le cycle
# du worker plateforme (worker/poller.py run_cycle, un seul locataire :
# le compte des variables d'environnement) : lectures parallèles
# getRegistrationStatus / getBalance / getDIDsInfo / getCDR du jour,
# construction du MÊME payload que worker/snapshot.py build_payload
# (format importsnapshot), écriture en enveloppe {"at", "data"} sous
# gw:workercycle. Un pinger externe gratuit (cron-job.org) l'appelle
# aux 2 minutes; les Cron Jobs Vercel Hobby (1x/jour) ne le peuvent
# pas. Même voie d'authentification que le téléphone (X-GW-Alert-Key),
# avec clé dédiée GW_WORKER_KEY si elle existe (voir l'en-tête).
# Garde anti-rafale : si la dernière photo écrite a moins de
# WORKER_MIN_INTERVAL secondes, le cycle est sauté (le pinger ne doit
# pas pouvoir doubler la charge API, ni chevaucher deux cycles);
# « force » dans les paramètres contourne la garde (tests manuels).
# Échec d'une section API = échec du cycle, comme le worker : aucune
# photo fausse n'est écrite, la précédente reste en place. Redis
# absent/en erreur = stored:false honnête, jamais un 500.
WORKER_CYCLE_KEY = "gw:workercycle"
WORKER_SNAPSHOT_TTL = 24 * 3600
WORKER_MIN_INTERVAL = 100.0
WORKER_TENANT_ID = "jean-martin"

_WORKER_DISPOSITIONS = {
    "ANSWERED": "ANSWERED", "ANSWER": "ANSWERED",
    "NO ANSWER": "NO ANSWER", "NOANSWER": "NO ANSWER",
    "NO_ANSWER": "NO ANSWER", "BUSY": "BUSY",
    "FAILED": "FAILED", "FAIL": "FAILED", "FAILURE": "FAILED",
    "CANCELLED": "FAILED", "CANCELED": "FAILED", "CANCEL": "FAILED",
    "CONGESTION": "FAILED", "CHANUNAVAIL": "FAILED",
}


def _worker_str(value, default=""):
    # Même contrat que snapshot.to_str du worker plateforme.
    if value is None or isinstance(value, bool):
        return default
    if isinstance(value, (int, float)):
        if isinstance(value, float) and value.is_integer():
            return str(int(value))
        return str(value)
    return str(value).strip()


def _worker_float(value, default=0.0):
    if isinstance(value, bool) or value is None:
        return default
    if isinstance(value, (int, float)):
        result = float(value)
    else:
        try:
            result = float(
                str(value).strip().replace(",", ".").replace("$", ""))
        except (TypeError, ValueError):
            return default
    return result if math.isfinite(result) else default


def _worker_int(value, default=0):
    if isinstance(value, bool) or value is None:
        return default
    try:
        result = int(float(str(value).strip().replace(",", ".")))
    except (TypeError, ValueError, OverflowError):
        return default
    return result


def _worker_did_number(value):
    digits = "".join(ch for ch in _worker_str(value) if ch.isdigit())
    if len(digits) == 11 and digits.startswith("1"):
        digits = digits[1:]
    if len(digits) == 10:
        return f"{digits[:3]}-{digits[3:6]}-{digits[6:]}"
    return _worker_str(value)


def _worker_build_dids(dids_resp):
    rows = _rows(dids_resp.get("dids", [])) if isinstance(dids_resp, dict) \
        else _rows(dids_resp)
    dids, numbers, billings = [], set(), []
    for row in rows:
        if not isinstance(row, dict):
            continue
        number = _worker_did_number(row.get("number", row.get("did", "")))
        digits = "".join(ch for ch in number if ch.isdigit())
        if digits:
            numbers.add(digits)
        sms_enabled = _truthy(row.get("smsEnabled", row.get("sms_enabled", 0)))
        sms_channels = _worker_str(
            row.get("smsChannels", row.get("sms_channels", "")))
        if not sms_channels and sms_enabled:
            sms_channels = "SIP + courriel"
        billing = _worker_str(row.get("nextBilling", row.get("next_billing", "")))
        if billing:
            billings.append(billing)
        dids.append({
            "number": number,
            "city": _worker_str(row.get("city", row.get("description", ""))),
            "smsEnabled": sms_enabled,
            "smsChannels": sms_channels,
            # Mêmes statuts 2FA vérifiés que le snapshot tableau
            # (TWO_FACTOR_STATUS), sous le nom du format worker.
            "twofaStatus": TWO_FACTOR_STATUS.get(digits, "unknown"),
        })
    return dids, numbers, (min(billings) if billings else "")


def _worker_build_calls(cdr_resp, did_numbers):
    rows = _rows(cdr_resp.get("cdr", [])) if isinstance(cdr_resp, dict) \
        else _rows(cdr_resp)
    answered = no_answer = failed = inbound = outbound = 0
    seconds_total = 0
    cost_total = 0.0
    calls = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        disposition = _WORKER_DISPOSITIONS.get(
            str(row.get("disposition", "")).strip().upper(), "FAILED")
        if disposition == "ANSWERED":
            answered += 1
        elif disposition == "NO ANSWER":
            no_answer += 1
        else:  # FAILED et BUSY comptés ensemble, comme le worker
            failed += 1
        destination = _worker_str(row.get("destination", ""))
        description = _worker_str(row.get("description", ""))
        dest_digits = "".join(ch for ch in destination if ch.isdigit())
        if description.upper().startswith("IN") or dest_digits in did_numbers:
            inbound += 1
        else:
            outbound += 1
        seconds = max(0, _worker_int(
            row.get("seconds", row.get("durationSeconds",
                                       row.get("duration", 0))), 0))
        total = round(_worker_float(row.get("total", 0)), 4)
        seconds_total += seconds
        cost_total += total
        calls.append({
            "date": _worker_str(row.get("date", "")),
            "callerid": _worker_str(row.get("callerid", row.get("caller_id", ""))),
            "destination": destination,
            "description": description,
            "disposition": disposition,
            "durationSeconds": seconds,
            "total": total,
        })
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
    return aggregates, calls[:50]


def _worker_validate(payload):
    """Mêmes garde-fous que snapshot.validate_payload du worker."""
    def bad(field):
        raise ValueError(f"payload worker invalide : {field}")
    if not isinstance(payload["measuredAt"], str) or not payload["measuredAt"]:
        bad("measuredAt")
    if not isinstance(payload["account"], str):
        bad("account")
    if not isinstance(payload["registered"], bool):
        bad("registered")
    if not isinstance(payload["pop"], int) or isinstance(payload["pop"], bool):
        bad("pop")
    for key in ("balanceCad", "cdrMinutes", "cdrCostCad"):
        if not isinstance(payload[key], float) \
                or not math.isfinite(payload[key]):
            bad(key)
    for key in ("cdrCallsToday", "cdrAnswered", "cdrNoAnswer",
                "cdrFailed", "cdrInbound", "cdrOutbound"):
        if not isinstance(payload[key], int):
            bad(key)
    if len(payload["recentCalls"]) > 50:
        bad("recentCalls")
    for call in payload["recentCalls"]:
        for key in ("date", "callerid", "destination",
                    "description", "disposition"):
            if not isinstance(call[key], str):
                bad("recentCalls." + key)
        if not isinstance(call["durationSeconds"], int):
            bad("recentCalls.durationSeconds")
        if not isinstance(call["total"], float) \
                or not math.isfinite(call["total"]):
            bad("recentCalls.total")


def _worker_build_payload(raw):
    """Réponses API brutes -> payload du worker (miroir de snapshot.py)."""
    reg_resp = raw.get("registration")
    reg = {}
    if isinstance(reg_resp, dict):
        reg = _first(reg_resp.get(
            "registrations", reg_resp.get("registration", reg_resp)))
    registered = _truthy(
        reg.get("registered", reg_resp.get("registered", "no"))
        if isinstance(reg_resp, dict) else "no")

    balance_resp = raw.get("balance")
    if isinstance(balance_resp, dict):
        balance_obj = _first(balance_resp.get("balance", balance_resp))
        balance = _worker_float(balance_obj.get(
            "current_balance", balance_resp.get("current_balance", 0)))
    else:
        balance = _worker_float(balance_resp, 0.0)

    dids, did_numbers, next_billing = _worker_build_dids(raw.get("dids"))
    aggregates, recent_calls = _worker_build_calls(raw.get("cdr"), did_numbers)

    pop = _worker_int(reg.get("server_pop", reg.get("pop", 0)), 0)
    if not pop and isinstance(raw.get("dids"), dict):
        for row in _rows(raw["dids"].get("dids", [])):
            if isinstance(row, dict) and _worker_int(row.get("pop", 0)):
                pop = _worker_int(row.get("pop", 0))
                break

    payload = {
        "tenantId": WORKER_TENANT_ID,
        "measuredAt": toronto_now().isoformat(timespec="seconds"),
        "account": _worker_str(raw.get("account", "")),
        "registered": registered,
        "clientApp": _worker_str(reg.get(
            "register_useragent", reg.get("useragent", reg.get("clientApp", "")))),
        "protocol": _worker_str(reg.get(
            "register_transport", reg.get("transport", reg.get("protocol", "")))),
        "server": _worker_str(reg.get("server_hostname", reg.get("server", ""))),
        "pop": pop,
        "registerNext": _worker_str(reg.get(
            "register_next", reg.get("registerNext", ""))),
        "balanceCad": round(balance, 4),
        **aggregates,
        "outgoingTested": False,
        "nextBilling": next_billing,
        "dids": dids,
        "recentCalls": recent_calls,
    }
    _worker_validate(payload)
    return payload


def _worker_fetch_raw():
    """Les 5 lectures du cycle, en parallèle comme build_snapshot.

    api_call lève VoipmsError sur tout statut non-success : une
    section en erreur fait échouer le cycle (contrat du worker).
    call_cdr normalise seulement « no_cdr » (jour sans appel = cycle
    valide à zéro appel). getDIDsInfo est lu frais à chaque cycle,
    comme le worker — pas le cache 600 s du snapshot tableau.
    getIP passe par call_tolerant : il contourne la liste blanche et
    rapporte l'IP de sortie du cycle, sans jamais pouvoir le faire
    échouer; l'IP reste dans raw (jamais dans le payload stocké).
    """
    now = toronto_now()
    today = now.strftime("%Y-%m-%d")
    offset = int(now.utcoffset().total_seconds() // 3600) \
        if now.utcoffset() else -5
    sip = env("VOIPMS_SIP_ACCOUNT")
    pool = ThreadPoolExecutor(max_workers=5)
    try:
        f_reg = pool.submit(
            lambda: api_call("getRegistrationStatus", account=sip)
            if sip else None)
        f_balance = pool.submit(api_call, "getBalance")
        f_dids = pool.submit(api_call, "getDIDsInfo")
        f_cdr = pool.submit(call_cdr, today, today, offset)
        f_ip = pool.submit(call_tolerant, "getIP")
        raw = {"account": sip}
        reg = f_reg.result()
        if reg is not None:
            raw["registration"] = reg
        raw["balance"] = f_balance.result()
        raw["dids"] = f_dids.result()
        raw["cdr"] = f_cdr.result()
        ip_part = f_ip.result()
        if ip_part.get("ok"):
            raw["egressIp"] = (ip_part.get("result") or {}).get("ip")
    finally:
        pool.shutdown(wait=False)
    return raw


def do_worker_cycle(params):
    if not isinstance(params, dict):
        raise BadParams("params doit être un objet")
    envelope = _kv_get_envelope(WORKER_CYCLE_KEY)
    if envelope is not None and params.get("force") is not True:
        age = time.time() - envelope["at"]
        if age < WORKER_MIN_INTERVAL:
            data = envelope["data"] if isinstance(envelope["data"], dict) \
                else {}
            return {
                "stored": False,
                "skipped": "too_fresh",
                "ageSeconds": round(age, 1),
                "measuredAt": data.get("measuredAt"),
                "egressIp": None,
            }
    raw = _worker_fetch_raw()
    payload = _worker_build_payload(raw)
    envelope_out = json.dumps(
        {"at": time.time(), "data": payload}, ensure_ascii=False)
    stored = _kv_command(
        ["SET", WORKER_CYCLE_KEY, envelope_out,
         "EX", str(WORKER_SNAPSHOT_TTL)]
    ) == "OK"
    if stored:
        # Photo gardée dans l'historique Rewind (au plus 1 par
        # 10 minutes, rétention réglable dans Admin → Système).
        _snap_history_append(payload)
    return {
        "stored": stored,
        "measuredAt": payload["measuredAt"],
        "registered": payload["registered"],
        "balanceCad": payload["balanceCad"],
        "cdrCallsToday": payload["cdrCallsToday"],
        "egressIp": raw.get("egressIp"),
    }


WORKER_ACTIONS = {
    "worker_cycle": do_worker_cycle,
}


def _dispatch(fn, action, params):
    """Exécute une action et mappe ses erreurs, admin comme publique."""
    try:
        result = fn(params)
    except StorageNotConfigured:
        return 503, {
            "ok": False,
            "error": "storage_not_configured",
            "message": (
                "Aucun stockage serveur lié au projet (BLOB_READ_WRITE_TOKEN "
                "absent) : crée et lie un Vercel Blob store au projet, les "
                "données Admin restent locales à ce navigateur en attendant."
            ),
        }
    except BadParams as exc:
        return 400, {"ok": False, "error": "invalid_params", "message": str(exc)}
    except SmsDeliveryStateUnknown as exc:
        return 409, {
            "ok": False,
            "error": "sms_delivery_state_unknown",
            "message": str(exc),
        }
    except VoipmsError as exc:
        return 502, {"ok": False, "error": exc.code, "message": str(exc)}
    except Exception as exc:
        return 502, {
            "ok": False,
            "error": "voipms_error",
            "message": (type(exc).__name__ + ": " + str(exc))[:300],
        }
    return 200, {"ok": True, "action": action, "result": sanitize(result)}


def handle_request(method, headers, body, path=""):
    """Pure-ish core for unit tests. Returns (status_code, payload dict)."""
    headers = {str(k).lower(): str(v) for k, v in (headers or {}).items()}
    if method == "GET":
        if "action=snapshot" in (path or ""):
            if not env("VOIPMS_API_USERNAME") or not env("VOIPMS_API_PASSWORD"):
                return 503, {"ok": False, "error": "not_configured"}
            try:
                return 200, public_snapshot()
            except VoipmsError as exc:
                return 502, {"ok": False, "error": exc.code, "message": str(exc)}
            except Exception as exc:
                return 502, {"ok": False, "error": "voipms_error",
                             "message": (type(exc).__name__ + ": " + str(exc))[:300]}
        missing = [name for name in ALL_ENV if not env(name)]
        return 200, {"ok": True, "configured": not missing_env(), "missing": missing}
    if method != "POST":
        return 405, {"ok": False, "error": "method_not_allowed"}
    # Voie publique : on jette un œil au corps pour repérer une action
    # publique AVANT toute exigence de mot de passe. Un corps illisible
    # ou trop gros retombe sur le parcours normal (401/400 comme avant).
    peek = None
    if body is not None and len(body) <= PHONE_MAX_BODY:
        try:
            peek = json.loads(body.decode("utf-8", "replace"))
        except Exception:
            peek = None
    if isinstance(peek, dict) and len(body) <= MAX_BODY \
            and peek.get("action") in PUBLIC_ACTIONS:
        if not env("VOIPMS_API_USERNAME") or not env("VOIPMS_API_PASSWORD"):
            return 503, {"ok": False, "error": "not_configured"}
        pub_params = peek.get("params") or {}
        if not isinstance(pub_params, dict):
            return 400, {"ok": False, "error": "invalid_params"}
        return _dispatch(
            PUBLIC_ACTIONS[peek["action"]], peek["action"], pub_params)
    # Voie téléphone : actions phone_* ou POST brut /api/phone-alert
    # (le gardien poste le corps même de l'alerte, sans enveloppe
    # action/params). Même voie pour l'action worker_cycle du cycle
    # natif Vercel (clé dédiée GW_WORKER_KEY si définie).
    # Authentification par le secret partagé seulement,
    # AVANT toute exigence de mot de passe admin — le téléphone ne le
    # détient pas et un refus ici ne nourrit pas le backoff admin.
    phone_action = None
    phone_params = None
    if isinstance(peek, dict):
        if isinstance(peek.get("action"), str) \
                and (peek["action"] in PHONE_ACTIONS
                     or peek["action"] in WORKER_ACTIONS):
            phone_action = peek["action"]
            phone_params = peek.get("params") or {}
        elif "phone-alert" in (path or "") or (
            peek.get("event") == "ip_changed" and "action" not in peek
        ):
            phone_action = "phone_alert"
            phone_params = peek
    if phone_action is not None:
        if not isinstance(phone_params, dict):
            return 400, {"ok": False, "error": "invalid_params"}
        expected_key = env("GW_ALERT_KEY")
        if phone_action in WORKER_ACTIONS:
            # Le pinger externe ne détient que la clé du cycle si
            # elle existe; repli sur la clé téléphone sinon.
            expected_key = env("GW_WORKER_KEY") or expected_key
        if not expected_key:
            return 503, {"ok": False, "error": "not_configured"}
        provided_key = headers.get("x-gw-alert-key", "")
        if not hmac.compare_digest(provided_key, expected_key):
            return 401, {"ok": False, "error": "unauthorized"}
        handler = PHONE_ACTIONS.get(
            phone_action, WORKER_ACTIONS.get(phone_action))
        return _dispatch(handler, phone_action, phone_params)
    missing = missing_env()
    if missing:
        return 503, {"ok": False, "error": "not_configured", "missing": missing}
    provided = headers.get("x-admin-password", "")
    # Backoff D3 : pendant un délai d'échec, aucune vérification du
    # mot de passe — 429 immédiat, même pour le bon mot de passe.
    remaining = _auth_blocked_remaining()
    if remaining > 0:
        return 429, {"ok": False, "error": "too_many_attempts",
                     "retryAfter": remaining}
    if not hmac.compare_digest(provided, env("ADMIN_PASSWORD")):
        delay = _auth_record_failure()
        payload = {"ok": False, "error": "unauthorized"}
        if delay > 0:
            payload["retryAfter"] = delay
        return 401, payload
    _auth_record_success()
    if body is None or len(body) > MAX_BODY:
        return 400, {"ok": False, "error": "invalid_body"}
    try:
        payload = json.loads(body.decode("utf-8", "replace"))
    except Exception:
        return 400, {"ok": False, "error": "invalid_json"}
    if not isinstance(payload, dict):
        return 400, {"ok": False, "error": "invalid_json"}
    action = payload.get("action")
    params = payload.get("params") or {}
    if action not in ACTIONS:
        return 400, {"ok": False, "error": "action_not_allowed", "action": action}
    if not isinstance(params, dict):
        return 400, {"ok": False, "error": "invalid_params"}
    return _dispatch(ACTIONS[action], action, params)


class handler(BaseHTTPRequestHandler):
    def _send(self, code, payload, cors=False, edge_cache=False,
              head_only=False):
        body = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        if cors:
            self.send_header("Access-Control-Allow-Origin", "*")
        if edge_cache:
            # Snapshot public seulement : l'edge Vercel peut servir la
            # copie 30 s et la revalider en arrière-plan, ce qui absorbe
            # les cold starts. Tout le reste (POST, admin, erreurs)
            # reste no-store.
            # Comportement plateforme vérifié le 2026-12-11 (réserve
            # A3, close) : Vercel consomme s-maxage et
            # stale-while-revalidate à l'interne et réécrit l'en-tête
            # vu par le client en « Cache-Control: public » tout court.
            # Ce « public » seul n'est PAS un échec du cache : la
            # preuve est dans X-Vercel-Cache (HIT/STALE observés sur
            # plusieurs PoP) et Age qui croît entre appels. Ne pas
            # « corriger » l'en-tête en se fiant à sa valeur affichée.
            self.send_header(
                "Cache-Control",
                "public, s-maxage=30, stale-while-revalidate=120",
            )
        else:
            self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if not head_only:
            self.wfile.write(body)

    def do_GET(self):
        code, payload = handle_request("GET", self.headers, b"", self.path)
        is_snapshot = "action=snapshot" in (self.path or "")
        self._send(
            code, payload,
            cors=is_snapshot,
            edge_cache=is_snapshot and code == 200,
        )

    def do_HEAD(self):
        # Sans do_HEAD, BaseHTTPRequestHandler répond 501 — observé en
        # prod sur /api/snapshot (curl -I, sondes de santé). Même
        # traitement que GET, en-têtes identiques, aucun corps.
        code, payload = handle_request("GET", self.headers, b"", self.path)
        is_snapshot = "action=snapshot" in (self.path or "")
        self._send(
            code, payload,
            cors=is_snapshot,
            edge_cache=is_snapshot and code == 200,
            head_only=True,
        )

    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        # Plafond de lecture = celui de la voie téléphone (le plus
        # grand); handle_request applique ensuite le plafond propre
        # à chaque voie (MAX_BODY pour l'admin et le public).
        body = self.rfile.read(min(length, PHONE_MAX_BODY + 1)) \
            if length > 0 else b""
        code, payload = handle_request(
            "POST", self.headers, body, getattr(self, "path", ""))
        self._send(code, payload)

    def log_message(self, *args):  # never log headers/credentials
        pass
