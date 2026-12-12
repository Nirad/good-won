"""Tests hors-ligne de la couche cache L2 (Upstash Redis REST) de
api/admin.py : urlopen mocké (VoIP.ms + faux Redis en mémoire),
aucun appel réel, aucun identifiant réel. Ils prouvent le contrat
fail-open : L2 absent = comportement historique inchangé; L2 présent
= une instance froide (L1 vide) sert depuis Redis sans appeler
VoIP.ms; L2 en erreur = repli silencieux sur le comportement actuel.
Lancer : python3 -m unittest test_kv_cache -v"""
import importlib.util
import json
import os
import time
import unittest
import urllib.error
import urllib.parse
from pathlib import Path
from unittest import mock

_spec = importlib.util.spec_from_file_location(
    "admin", Path(__file__).parent / "api" / "admin.py"
)
admin = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(admin)

ENV = {
    "VOIPMS_API_USERNAME": "user@example.invalid",
    "VOIPMS_API_PASSWORD": "fake-voipms-password",
    "VOIPMS_SIP_ACCOUNT": "100000_test",
    "ADMIN_PASSWORD": "fake-admin-password",
}
DID = "5145550100"
KV_BASE = "https://kv.example.invalid"

SNAPSHOT_RESPONSES = {
    "getBalance": {"status": "success",
                   "balance": {"current_balance": "12.3400"}},
    "getDIDsInfo": {"status": "success", "dids": [
        {"did": DID, "description": "Montreal, QC",
         "routing": "account:100000_test", "pop": "105",
         "sms_enabled": "1", "next_billing": "2027-01-10"}]},
    "getCDR": {"status": "success", "cdr": [
        {"date": "2026-12-10 11:42:26", "callerid": "8195550100",
         "destination": DID, "description": "Inbound DID",
         "disposition": "ANSWERED", "seconds": "60", "total": "0.009"}]},
    "getRegistrationStatus": {"status": "success", "registrations": [
        {"registered": "yes", "server_hostname": "ca.voip.ms",
         "server_pop": "105", "useragent": "Acrobits SIPIS",
         "transport": "UDP", "register_next": "2026-12-10 21:57:57"}]},
}


class FakeResponse:
    def __init__(self, payload):
        self._body = json.dumps(payload).encode()

    def read(self):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class KVTestCase(unittest.TestCase):
    kv_enabled = True

    def setUp(self):
        self.calls = []        # méthodes VoIP.ms appelées
        self.kv_attempts = 0   # tentatives d'accès au faux Redis
        self.kv_requests = []  # commandes Redis reçues et traitées
        self.kv_store = {}     # clé -> (valeur brute, expiration epoch)
        self.kv_down = False
        self.kv_http_error = False
        self.kv_timeout = False
        self.responses = {}
        env = dict(ENV)
        if self.kv_enabled:
            env["KV_REST_API_URL"] = KV_BASE
            env["KV_REST_API_TOKEN"] = "fake-kv-token"
        else:
            # Variables vides = non configuré, même si l'environnement
            # réel en contenait (env() les traite comme absentes).
            env["KV_REST_API_URL"] = ""
            env["KV_REST_API_TOKEN"] = ""
            env["UPSTASH_REDIS_REST_URL"] = ""
            env["UPSTASH_REDIS_REST_TOKEN"] = ""
        env_patch = mock.patch.dict(os.environ, env)
        env_patch.start()
        self.addCleanup(env_patch.stop)
        urlopen_patch = mock.patch(
            "urllib.request.urlopen", side_effect=self._fake_urlopen
        )
        urlopen_patch.start()
        self.addCleanup(urlopen_patch.stop)
        admin._reset_perf_caches()
        admin._SNAP_CACHE.update(at=0.0, payload=None)
        admin._SNAP_REFRESH.update(active=False)
        self.addCleanup(admin._SNAP_CACHE.update, at=0.0, payload=None)
        self.addCleanup(admin._SNAP_REFRESH.update, active=False)

    # --- faux réseau -------------------------------------------------
    def _fake_urlopen(self, req, timeout=None):
        url = req.full_url
        if url.startswith(KV_BASE):
            return self._fake_kv(req)
        if url.startswith(admin.API_URL):
            query = {
                k: v[0]
                for k, v in urllib.parse.parse_qs(
                    urllib.parse.urlparse(url).query
                ).items()
            }
            method = query.pop("method")
            query.pop("api_username", None)
            query.pop("api_password", None)
            self.calls.append((method, query))
            payload = self.responses.get(method, {"status": "success"})
            if callable(payload):
                payload = payload(query)
            return FakeResponse(payload)
        # Tout le reste (historique GitHub Pages, etc.) : injoignable,
        # les appelants tolérants (fetch_history) absorbent l'échec.
        raise urllib.error.URLError("hôte inattendu en test")

    def _fake_kv(self, req):
        self.kv_attempts += 1
        if self.kv_down:
            raise urllib.error.URLError("redis injoignable (test)")
        if self.kv_timeout:
            raise TimeoutError("timeout simulé")
        if self.kv_http_error:
            raise urllib.error.HTTPError(
                req.full_url, 500, "boom", {}, None)
        command = json.loads(req.data.decode("utf-8"))
        self.kv_requests.append(command)
        op = str(command[0]).upper()
        if op == "GET":
            item = self.kv_store.get(command[1])
            if item is None or item[1] < time.time():
                return FakeResponse({"result": None})
            return FakeResponse({"result": item[0]})
        if op == "SET":
            ttl = 3600
            if len(command) > 4 and str(command[3]).upper() == "EX":
                ttl = int(command[4])
            self.kv_store[command[1]] = (command[2], time.time() + ttl)
            return FakeResponse({"result": "OK"})
        if op == "SCAN":
            import fnmatch
            cursor = str(command[1])
            pattern = str(command[3]) if len(command) > 3 else "*"
            if cursor != "0":
                return FakeResponse({"result": ["0", []]})
            keys = [k for k, (_v, exp) in self.kv_store.items()
                    if exp >= time.time() and fnmatch.fnmatch(k, pattern)]
            return FakeResponse({"result": ["0", sorted(keys)]})
        if op == "STRLEN":
            item = self.kv_store.get(command[1])
            if item is None or item[1] < time.time():
                return FakeResponse({"result": 0})
            return FakeResponse(
                {"result": len(str(item[0]).encode("utf-8"))})
        if op == "TTL":
            item = self.kv_store.get(command[1])
            if item is None:
                return FakeResponse({"result": -2})
            return FakeResponse(
                {"result": max(0, int(item[1] - time.time()))})
        if op == "DEL":
            n = 0
            for key in command[1:]:
                if self.kv_store.pop(key, None) is not None:
                    n += 1
            return FakeResponse({"result": n})
        raise AssertionError("commande Redis inattendue : " + op)

    # --- utilitaires --------------------------------------------------
    def seed_kv(self, key, data, age=0.0):
        raw = json.dumps({"at": time.time() - age, "data": data})
        self.kv_store[key] = (raw, time.time() + 3600)

    def methods_called(self):
        return [method for method, _ in self.calls]


class TestKvAbsent(KVTestCase):
    """Sans variables KV : aucun trafic Redis, comportement historique."""

    kv_enabled = False

    def test_config_is_none_and_get_is_silent(self):
        self.assertIsNone(admin._kv_config())
        self.assertIsNone(admin._kv_get_envelope("gw:snapshot"))
        self.assertEqual(self.kv_attempts, 0)

    def test_snapshot_builds_exactly_as_before(self):
        self.responses.update(SNAPSHOT_RESPONSES)
        code, payload = admin.handle_request(
            "GET", {}, b"", "/api/admin?action=snapshot")
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["balance"], 12.3400)
        self.assertEqual(payload["cdr"]["total"], 1)
        self.assertIn("getBalance", self.methods_called())
        self.assertEqual(self.kv_attempts, 0)


class TestKvColdInstance(KVTestCase):
    """L2 présent : une instance froide sert depuis Redis."""

    def test_snapshot_served_from_l2_without_voipms(self):
        seeded = {"status": "ok", "balance": 9.99, "marker": "from-l2",
                  "dids": [], "recentCalls": []}
        self.seed_kv(admin.KV_SNAPSHOT_KEY, seeded, age=10)
        payload = admin.public_snapshot()
        self.assertEqual(payload["marker"], "from-l2")
        self.assertEqual(self.calls, [])

    def test_dids_served_from_l2_without_voipms(self):
        seeded = {"status": "success", "dids": [{"did": DID}]}
        self.seed_kv(admin.KV_DIDS_KEY, seeded, age=10)
        self.assertEqual(admin.get_dids_info(), seeded)
        self.assertNotIn("getDIDsInfo", self.methods_called())

    def test_calls_served_from_l2_without_voipms(self):
        key = admin._calls_cache_key({}, "json", 1, 20)
        seeded = {"total": 7, "totalMinutes": 1.5, "totalCost": 0.01,
                  "page": 1, "pageSize": 20, "pages": 1,
                  "rangeCapped": False, "from": "2026-12-11",
                  "to": "2026-12-11", "items": []}
        self.seed_kv(admin._kv_calls_key(key), seeded, age=5)
        result = admin.do_calls({})
        self.assertEqual(result["total"], 7)
        self.assertGreaterEqual(result["cacheAgeSeconds"], 4)
        self.assertNotIn("getCDR", self.methods_called())

    def test_snapshot_write_through_then_cold_instance(self):
        self.responses.update(SNAPSHOT_RESPONSES)
        payload = admin.public_snapshot()
        self.assertEqual(payload["balance"], 12.3400)
        self.assertIn(admin.KV_SNAPSHOT_KEY, self.kv_store)
        # Nouvelle instance : L1 vidé, VoIP.ms ne doit plus être lu.
        admin._reset_perf_caches()
        admin._SNAP_CACHE.update(at=0.0, payload=None)
        self.calls.clear()
        again = admin.public_snapshot()
        self.assertEqual(again["balance"], 12.3400)
        self.assertEqual(self.calls, [])

    def test_dids_write_through_then_cold_instance(self):
        self.responses.update(SNAPSHOT_RESPONSES)
        admin.get_dids_info()
        self.assertIn(admin.KV_DIDS_KEY, self.kv_store)
        admin._reset_perf_caches()
        self.calls.clear()
        admin.get_dids_info()
        self.assertNotIn("getDIDsInfo", self.methods_called())


class TestKvFailOpen(KVTestCase):
    """L2 en erreur : le comportement actuel reprend, sans exception."""

    def test_kv_down_snapshot_still_builds(self):
        self.kv_down = True
        self.responses.update(SNAPSHOT_RESPONSES)
        code, payload = admin.handle_request(
            "GET", {}, b"", "/api/admin?action=snapshot")
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["balance"], 12.3400)

    def test_kv_http500_calls_still_compute(self):
        self.kv_http_error = True
        self.responses.update(SNAPSHOT_RESPONSES)
        result = admin.do_calls({})
        self.assertEqual(result["total"], 1)
        self.assertIn("getCDR", self.methods_called())

    def test_kv_timeout_dids_still_work(self):
        self.kv_timeout = True
        self.responses.update(SNAPSHOT_RESPONSES)
        info = admin.get_dids_info()
        self.assertEqual(info["dids"][0]["did"], DID)

    def test_breaker_opens_after_failure(self):
        self.kv_down = True
        self.assertIsNone(admin._kv_get_envelope("gw:snapshot"))
        self.assertIsNone(admin._kv_get_envelope("gw:snapshot"))
        # Un seul essai réseau : le coupe-circuit absorbe le second.
        self.assertEqual(self.kv_attempts, 1)

    def test_garbage_value_is_a_miss(self):
        self.kv_store[admin.KV_DIDS_KEY] = ("pas du json", time.time() + 60)
        self.responses.update(SNAPSHOT_RESPONSES)
        info = admin.get_dids_info()
        self.assertEqual(info["dids"][0]["did"], DID)
        self.assertIn("getDIDsInfo", self.methods_called())


class TestKvStale(KVTestCase):
    """L2 tiède/périmé : servi comme le repli stale du L1, signalé."""

    def test_snapshot_stale_l2_served_immediately(self):
        seeded = {"status": "ok", "balance": 8.88, "marker": "stale-l2",
                  "dids": [], "recentCalls": []}
        self.seed_kv(admin.KV_SNAPSHOT_KEY, seeded, age=120)
        self.responses.update(SNAPSHOT_RESPONSES)
        payload = admin.public_snapshot()
        self.assertEqual(payload["marker"], "stale-l2")
        # Laisser la reconstruction d'arrière-plan (SWR) se terminer
        # pendant que le réseau est encore mocké.
        deadline = time.time() + 5
        while admin._SNAP_REFRESH["active"] and time.time() < deadline:
            time.sleep(0.02)

    def test_calls_stale_l2_on_voipms_error(self):
        key = admin._calls_cache_key({}, "json", 1, 20)
        seeded = {"total": 3, "totalMinutes": 0.5, "totalCost": 0.0,
                  "page": 1, "pageSize": 20, "pages": 1,
                  "rangeCapped": False, "from": "2026-12-11",
                  "to": "2026-12-11", "items": []}
        self.seed_kv(admin._kv_calls_key(key), seeded, age=600)
        self.responses.update(SNAPSHOT_RESPONSES)
        self.responses["getCDR"] = {"status": "ip_not_enabled"}
        result = admin.do_calls({})
        self.assertTrue(result["stale"])
        self.assertEqual(result["staleReason"], "ip_not_enabled")
        self.assertEqual(result["total"], 3)


if __name__ == "__main__":
    unittest.main()


class TestCacheAdmin(KVTestCase):
    """Admin du cache : taille par groupe et purge scopée."""

    def post(self, action, params=None):
        body = json.dumps(
            {"action": action, "params": params or {}}).encode()
        return admin.handle_request(
            "POST", {"X-Admin-Password": ENV["ADMIN_PASSWORD"]}, body)

    def seed_all(self):
        self.seed_kv("gw:snapshot", {"status": "ok"})
        self.seed_kv("gw:dids", {"dids": []})
        self.seed_kv("gw:calls:" + "a" * 64, {"total": 3})
        self.seed_kv("gw:cdrrange:2026-12-06:2026-12-11",
                     [{"date": "2026-12-10 11:42:26"}])
        # Protection anti-force-brute : jamais listée ni purgée.
        self.kv_store["gw:adminfail:count"] = ("2", time.time() + 900)

    def test_info_groups_and_excludes_adminfail(self):
        self.seed_all()
        code, payload = self.post("cache_info")
        self.assertEqual(code, 200, payload)
        result = payload["result"]
        self.assertTrue(result["available"])
        self.assertEqual(result["totalKeys"], 4)
        groups = {g["id"]: g for g in result["groups"]}
        self.assertEqual(groups["snapshot"]["keys"], 1)
        self.assertEqual(groups["cdrrange"]["keys"], 1)
        self.assertEqual(groups["cdrrange"]["ranges"][0]["range"],
                         "2026-12-06:2026-12-11")
        self.assertIsNotNone(
            groups["cdrrange"]["ranges"][0]["ttlDays"])

    def test_purge_cdrrange_only(self):
        # Appel direct de l'action (hors handle_request) : la couche
        # auth réinitialise le compteur anti-force-brute à chaque
        # succès, ce qui masquerait ce que la purge elle-même touche.
        self.seed_all()
        result = admin.do_cache_purge({"scope": "cdrrange"})
        self.assertEqual(result["deleted"], 1)
        self.assertNotIn("gw:cdrrange:2026-12-06:2026-12-11",
                         self.kv_store)
        self.assertIn("gw:snapshot", self.kv_store)
        self.assertIn("gw:adminfail:count", self.kv_store)

    def test_purge_all_keeps_adminfail(self):
        self.seed_all()
        result = admin.do_cache_purge({"scope": "all"})
        self.assertEqual(result["deleted"], 4)
        self.assertEqual(list(self.kv_store), ["gw:adminfail:count"])
        # Aucune commande de la purge ne vise le préfixe adminfail.
        for command in self.kv_requests:
            for part in command[1:]:
                self.assertFalse(
                    str(part).startswith("gw:adminfail"), command)

    def test_kv_down_is_honest_not_fatal(self):
        self.seed_all()
        self.kv_down = True
        code, payload = self.post("cache_info")
        self.assertEqual(code, 200, payload)
        self.assertFalse(payload["result"]["available"])
        code, payload = self.post("cache_purge", {"scope": "all"})
        self.assertEqual(code, 200, payload)
        self.assertFalse(payload["result"]["available"])


    def test_settings_defaults_in_info(self):
        self.seed_all()
        code, payload = self.post("cache_info")
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["result"]["settings"],
                         {"cdrrange_days": 30, "calls_ttl_s": 3600,
                          "stale_ttl_s": 3600})
        self.assertIn("region", payload["result"])
        self.assertIn("serverTime", payload["result"])

    def test_settings_set_persists_and_drives_ttl(self):
        self.seed_all()
        result = admin.do_cache_settings_set({"cdrrange_days": 7})
        self.assertTrue(result["available"])
        self.assertEqual(result["settings"]["cdrrange_days"], 7)
        stored = json.loads(self.kv_store["gw:settings"][0])
        self.assertEqual(stored["cdrrange_days"], 7)
        self.assertEqual(admin._cdrrange_ttl(), 7 * 86400.0)
        # Après vidage des caches mémoire, le réglage est relu de Redis.
        admin._reset_perf_caches()
        self.assertEqual(admin._cache_settings()["cdrrange_days"], 7)
        # Et l'écriture d'une plage CDR utilise le nouveau TTL (EX) :
        # on retire l'enveloppe ensemencée pour forcer l'écriture.
        del self.kv_store["gw:cdrrange:2026-12-06:2026-12-11"]
        admin._reset_perf_caches()
        self.responses.update(SNAPSHOT_RESPONSES)
        rows = admin._cdr_rows("2026-12-06", "2026-12-11", "2026-12-12")
        self.assertEqual(len(rows), 1)
        sets = [c for c in self.kv_requests
                if str(c[0]).upper() == "SET"
                and str(c[1]).startswith("gw:cdrrange:")]
        self.assertEqual(len(sets), 1)
        self.assertEqual(int(sets[0][4]), 7 * 86400)

    def test_settings_validation(self):
        self.seed_all()
        with self.assertRaises(admin.BadParams):
            admin.do_cache_settings_set({"cdrrange_days": 500})
        with self.assertRaises(admin.BadParams):
            admin.do_cache_settings_set({"calls_ttl_s": "abc"})
        with self.assertRaises(admin.BadParams):
            admin.do_cache_settings_set({"stale_ttl_s": 10})

    def test_settings_cdrrange_bound_365(self):
        # Nouvelle borne haute : 365 accepté, 366 refusé.
        result = admin.do_cache_settings_set({"cdrrange_days": 365})
        self.assertTrue(result["available"])
        self.assertEqual(result["settings"]["cdrrange_days"], 365)
        with self.assertRaises(admin.BadParams):
            admin.do_cache_settings_set({"cdrrange_days": 366})

    # --- archive_warm : tranches mensuelles, jamais par jour --------
    def _fake_cdr_by_range(self, query):
        # Deux lignes par appel, datées aux bords de la plage demandée.
        def row(day, seconds):
            return {"date": day + " 09:00:00", "callerid": "8195550100",
                    "destination": DID, "description": "Inbound DID",
                    "disposition": "ANSWERED", "seconds": str(seconds),
                    "total": "0.005"}
        return {"status": "success", "cdr": [
            row(query["date_from"], 30), row(query["date_to"], 45)]}

    def test_archive_warm_monthly_chunks_default_30d(self):
        self.responses["getCDR"] = self._fake_cdr_by_range
        with mock.patch.object(admin, "toronto_today",
                               return_value="2026-12-12"):
            code, payload = self.post("archive_warm")
        self.assertEqual(code, 200, payload)
        result = payload["result"]
        self.assertEqual(result["days"], 30)
        # 2026-11-12 → 2026-12-11 : deux tranches de mois calendaires,
        # aucune tranche d'un seul jour.
        self.assertEqual(result["chunks"], [
            {"from": "2026-11-12", "to": "2026-11-30", "rows": 2},
            {"from": "2026-12-01", "to": "2026-12-11", "rows": 2},
        ])
        self.assertEqual(result["totalRows"], 4)
        # Les clés Redis attendues ont été écrites par _cdr_rows.
        self.assertIn("gw:cdrrange:2026-11-12:2026-11-30", self.kv_store)
        self.assertIn("gw:cdrrange:2026-12-01:2026-12-11", self.kv_store)
        # Un seul appel getCDR par tranche, aux bornes exactes.
        cdr_calls = [(q["date_from"], q["date_to"])
                     for m, q in self.calls if m == "getCDR"]
        self.assertEqual(cdr_calls, [("2026-11-12", "2026-11-30"),
                                     ("2026-12-01", "2026-12-11")])
        # Deuxième réchauffement : tout vient du cache, zéro appel.
        self.calls.clear()
        with mock.patch.object(admin, "toronto_today",
                               return_value="2026-12-12"):
            again = admin.do_archive_warm({})
        self.assertEqual(again["totalRows"], 4)
        self.assertEqual(self.calls, [])

    def test_archive_warm_365d_caps_at_13_month_chunks(self):
        admin.do_cache_settings_set({"cdrrange_days": 365})
        self.responses["getCDR"] = self._fake_cdr_by_range
        with mock.patch.object(admin, "toronto_today",
                               return_value="2026-12-12"):
            result = admin.do_archive_warm({})
        self.assertEqual(result["days"], 365)
        chunks = result["chunks"]
        self.assertEqual(len(chunks), 13)
        self.assertEqual(chunks[0]["from"], "2025-12-12")
        self.assertEqual(chunks[0]["to"], "2025-12-31")
        self.assertEqual(chunks[-1]["from"], "2026-12-01")
        self.assertEqual(chunks[-1]["to"], "2026-12-11")
        self.assertEqual(result["totalRows"], 26)
        # Chaque tranche reste à l'intérieur d'un seul mois calendaire.
        for chunk in chunks:
            self.assertEqual(chunk["from"][:7], chunk["to"][:7])
