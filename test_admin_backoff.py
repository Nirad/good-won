"""Tests hors-ligne du backoff anti-force-brute du mot de passe
admin (D3, Phase 5) de api/admin.py : urlopen mocké (VoIP.ms + faux
Redis en mémoire), aucun appel réel, aucun identifiant réel.

Contrat prouvé :
- échecs 1 à 3 : 401 simple, comme avant; échec n°4 et suivants :
  401 + retryAfter croissant (2, 5, 10, 20, 40, puis plafond 60 s);
- pendant un délai, même le BON mot de passe reçoit 429, sans
  vérification; le délai écoulé, le bon mot de passe passe et
  remet le compteur à zéro;
- le compteur vit dans Upstash (INCR atomique) quand le L2 est là :
  une « nouvelle instance » (mémoire vidée, Redis conservé) reste
  bloquée; Redis en panne ou absent : le compteur mémoire prend le
  relais avec les mêmes seuils — jamais « aucun backoff »;
- les actions publiques ne traversent pas le backoff.

Lancer : python3 -m unittest test_admin_backoff -v"""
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
KV_BASE = "https://kv.example.invalid"
GOOD = ENV["ADMIN_PASSWORD"]
WRONG = "mauvais-mot-de-passe"

RESPONSES = {
    "getBalance": {"status": "success",
                   "balance": {"current_balance": "12.3400"}},
    "getDIDsInfo": {"status": "success", "dids": [
        {"did": "5145550100", "description": "Montreal, QC",
         "routing": "account:100000_test", "pop": "105",
         "sms_enabled": "1", "next_billing": "2027-01-10"}]},
    "getCDR": {"status": "success", "cdr": [
        {"date": "2026-12-10 11:42:26", "callerid": "8195550100",
         "destination": "5145550100", "description": "Inbound DID",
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


class BackoffTestCase(unittest.TestCase):
    kv_enabled = False
    kv_down = False

    def setUp(self):
        self.kv_store = {}     # clé -> (valeur brute, expiration epoch)
        self.kv_requests = []  # commandes Redis reçues et traitées
        self.responses = dict(RESPONSES)
        env = dict(ENV)
        if self.kv_enabled:
            env["KV_REST_API_URL"] = KV_BASE
            env["KV_REST_API_TOKEN"] = "fake-kv-token"
        else:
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
        self.addCleanup(admin._reset_perf_caches)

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
            payload = self.responses.get(method, {"status": "success"})
            if callable(payload):
                payload = payload(query)
            return FakeResponse(payload)
        raise urllib.error.URLError("hôte inattendu en test")

    def _fake_kv(self, req):
        if self.kv_down:
            raise urllib.error.URLError("redis injoignable (test)")
        command = json.loads(req.data.decode("utf-8"))
        self.kv_requests.append(command)
        op = str(command[0]).upper()
        key = command[1]
        item = self.kv_store.get(key)
        alive = item is not None and item[1] > time.time()
        if op == "GET":
            return FakeResponse({"result": item[0] if alive else None})
        if op == "SET":
            ttl = 3600
            if len(command) > 4 and str(command[3]).upper() == "EX":
                ttl = int(command[4])
            self.kv_store[key] = (str(command[2]), time.time() + ttl)
            return FakeResponse({"result": "OK"})
        if op == "INCR":
            value = int(item[0]) if alive else 0
            value += 1
            expiry = item[1] if alive else time.time() + 3600
            self.kv_store[key] = (str(value), expiry)
            return FakeResponse({"result": value})
        if op == "EXPIRE":
            if alive:
                self.kv_store[key] = (item[0], time.time() + int(command[2]))
            return FakeResponse({"result": 1 if alive else 0})
        if op == "DEL":
            self.kv_store.pop(key, None)
            return FakeResponse({"result": 1})
        raise AssertionError("commande Redis inattendue : " + op)

    # --- utilitaires --------------------------------------------------
    def post(self, password, action="__bogus__"):
        body = json.dumps({"action": action, "params": {}}).encode()
        return admin.handle_request(
            "POST", {"X-Admin-Password": password}, body)

    def post_public(self, action="public_calls"):
        body = json.dumps({"action": action, "params": {}}).encode()
        return admin.handle_request("POST", {}, body)

    def fail(self, times):
        """Enchaîne `times` mauvais mots de passe; retourne les réponses."""
        return [self.post(WRONG) for _ in range(times)]

    def expire_backoff(self):
        """Simule l'écoulement du délai dans les deux couches."""
        admin._AUTH_FAIL["until"] = 0.0
        item = self.kv_store.get(admin.AUTH_KV_UNTIL_KEY)
        if item is not None:
            self.kv_store[admin.AUTH_KV_UNTIL_KEY] = (
                repr(time.time() - 1), item[1])


class TestDelaySchedule(unittest.TestCase):
    def test_schedule_documented(self):
        self.assertEqual(
            [admin._auth_delay_for(n) for n in range(1, 13)],
            [0, 0, 0, 2, 5, 10, 20, 40, 60, 60, 60, 60],
        )


class TestBackoffMemory(BackoffTestCase):
    """Sans L2 : le compteur mémoire applique les mêmes seuils."""

    kv_enabled = False

    def test_first_three_failures_are_plain_401(self):
        for code, payload in self.fail(3):
            self.assertEqual(code, 401)
            self.assertEqual(payload["error"], "unauthorized")
            self.assertNotIn("retryAfter", payload)

    def test_burst_grows_delays_then_caps(self):
        self.fail(3)
        delays = []
        for _ in range(6):
            code, payload = self.post(WRONG)
            self.assertEqual(code, 401)
            delays.append(payload["retryAfter"])
            self.expire_backoff()
        self.assertEqual(delays, [2, 5, 10, 20, 40, 60])

    def test_correct_password_blocked_during_delay_then_passes(self):
        self.fail(4)
        code, payload = self.post(GOOD)
        self.assertEqual(code, 429)
        self.assertEqual(payload["error"], "too_many_attempts")
        self.assertGreaterEqual(payload["retryAfter"], 1)
        self.expire_backoff()
        code, payload = self.post(GOOD)
        # L'authentification a passé : on bute sur l'action inconnue.
        self.assertEqual(code, 400)
        self.assertEqual(payload["error"], "action_not_allowed")

    def test_success_resets_counter(self):
        self.fail(4)
        self.expire_backoff()
        code, _ = self.post(GOOD)
        self.assertEqual(code, 400)
        code, payload = self.post(WRONG)
        self.assertEqual(code, 401)
        self.assertNotIn("retryAfter", payload)

    def test_public_actions_ignore_backoff(self):
        self.fail(5)
        code, payload = self.post(GOOD)
        self.assertEqual(code, 429)  # la voie admin est bien fermée
        code, payload = self.post_public()
        self.assertEqual(code, 200, payload)
        self.assertTrue(payload["ok"])


class TestBackoffKv(BackoffTestCase):
    """L2 présent : compteur atomique partagé entre instances."""

    kv_enabled = True

    def test_counter_lives_in_redis_via_incr(self):
        self.fail(4)
        ops = [str(c[0]).upper() for c in self.kv_requests]
        self.assertIn("INCR", ops)
        item = self.kv_store[admin.AUTH_KV_COUNT_KEY]
        self.assertEqual(item[0], "4")

    def test_fourth_failure_sets_delay(self):
        self.fail(3)
        code, payload = self.post(WRONG)
        self.assertEqual(code, 401)
        self.assertEqual(payload["retryAfter"], 2)

    def test_cold_instance_stays_blocked(self):
        self.fail(4)
        # Nouvelle instance : mémoire vidée, Redis conservé.
        admin._AUTH_FAIL.update(count=0, until=0.0, last=0.0)
        code, payload = self.post(GOOD)
        self.assertEqual(code, 429)
        self.assertEqual(payload["error"], "too_many_attempts")

    def test_success_clears_redis_counter(self):
        self.fail(4)
        self.expire_backoff()
        code, _ = self.post(GOOD)
        self.assertEqual(code, 400)
        self.assertNotIn(admin.AUTH_KV_COUNT_KEY, self.kv_store)
        self.assertNotIn(admin.AUTH_KV_UNTIL_KEY, self.kv_store)
        code, payload = self.post(WRONG)
        self.assertEqual(code, 401)
        self.assertNotIn("retryAfter", payload)


class TestBackoffKvDown(BackoffTestCase):
    """L2 configuré mais en panne : dégradation vers la mémoire."""

    kv_enabled = True
    kv_down = True

    def test_burst_still_backed_off_from_memory(self):
        for code, payload in self.fail(3):
            self.assertEqual(code, 401)
            self.assertNotIn("retryAfter", payload)
        code, payload = self.post(WRONG)
        self.assertEqual(code, 401)
        self.assertEqual(payload["retryAfter"], 2)
        code, payload = self.post(GOOD)
        self.assertEqual(code, 429)
        self.expire_backoff()
        code, payload = self.post(GOOD)
        self.assertEqual(code, 400)
        self.assertEqual(payload["error"], "action_not_allowed")


if __name__ == "__main__":
    unittest.main()
