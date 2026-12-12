"""Tests hors-ligne de l'action worker_cycle de api/admin.py :
le cycle du worker plateforme rejoué dans la fonction Vercel
(design VERCEL-NATIVE-DESIGN.md). api_call est remplacé par des
réponses VoIP.ms factices, Redis par un faux en mémoire — aucun
appel réel. Lancer : python3 -m unittest test_worker_cycle -v"""
import copy
import importlib.util
import json
import os
import time
import unittest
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
    "GW_ALERT_KEY": "fake-gw-alert-key",
    "GW_WORKER_KEY": "",
}
KEY = {"X-GW-Alert-Key": ENV["GW_ALERT_KEY"]}

RAW = {
    "getRegistrationStatus": {
        "status": "success",
        "registrations": [{
            "account": "100000_test",
            "registered": "yes",
            "server_hostname": "montreal.voip.ms",
            "server_pop": "5",
            "register_useragent": "Acrobits",
            "register_transport": "TLS",
            "register_next": "2026-12-12 12:34:56",
        }],
    },
    "getBalance": {
        "status": "success",
        "balance": {"current_balance": "9.16"},
    },
    "getDIDsInfo": {
        "status": "success",
        "dids": [
            {"did": "5143828498", "description": "Montréal, QC",
             "sms_enabled": 1, "sms_channels": "",
             "next_billing": "2027-01-10", "pop": "5"},
            {"did": "8734730882", "description": "Amos, QC",
             "sms_enabled": 0, "next_billing": "2027-01-10", "pop": "5"},
        ],
    },
    "getIP": {
        "status": "success",
        "ip": "203.0.113.7",
    },
    "getCDR": {
        "status": "success",
        "cdr": [
            {"date": "2026-12-12 11:58:00", "callerid": "5145550100",
             "destination": "8734730882", "description": "Inbound DID",
             "disposition": "ANSWERED", "seconds": "120", "total": "0.018"},
            {"date": "2026-12-12 11:59:00", "callerid": "8734730882",
             "destination": "5145550101", "description": "Outbound",
             "disposition": "NO ANSWER", "seconds": "0", "total": "0"},
            {"date": "2026-12-12 11:57:00", "callerid": "8734730882",
             "destination": "5145550102", "description": "Outbound",
             "disposition": "BUSY", "seconds": "0", "total": "0"},
        ],
    },
}


def make_api_call(failures=None):
    calls = []

    def fake(method, **params):
        calls.append(method)
        if failures and method in failures:
            raise failures[method]
        return copy.deepcopy(RAW[method])

    fake.calls = calls
    return fake


class FakeKv:
    """Mini-Redis en mémoire pour _kv_command (SET/GET/DEL)."""

    def __init__(self):
        self.store = {}
        self.commands = []

    def __call__(self, command):
        self.commands.append([str(c) for c in command])
        op = command[0]
        if op == "SET":
            self.store[command[1]] = command[2]
            return "OK"
        if op == "GET":
            return self.store.get(command[1])
        if op == "DEL":
            return 1 if self.store.pop(command[1], None) is not None else 0
        return None


class WorkerCycleTestCase(unittest.TestCase):
    def setUp(self):
        env_patch = mock.patch.dict(os.environ, ENV)
        env_patch.start()
        self.addCleanup(env_patch.stop)
        self.kv = FakeKv()
        kv_patch = mock.patch.object(admin, "_kv_command", self.kv)
        kv_patch.start()
        self.addCleanup(kv_patch.stop)
        self.api = make_api_call()
        api_patch = mock.patch.object(admin, "api_call", self.api)
        api_patch.start()
        self.addCleanup(api_patch.stop)
        admin._reset_perf_caches()
        admin._AUTH_FAIL.update(count=0, until=0.0, last=0.0)

    def post(self, params=None, headers=None):
        body = json.dumps(
            {"action": "worker_cycle", "params": params or {}}).encode()
        return admin.handle_request(
            "POST", headers if headers is not None else KEY,
            body, "/api/admin")

    def stored_payload(self):
        envelope = json.loads(self.kv.store[admin.WORKER_CYCLE_KEY])
        self.assertIn("at", envelope)
        return envelope["data"]


class TestWorkerCycle(WorkerCycleTestCase):
    def test_cycle_stores_worker_payload(self):
        code, payload = self.post()
        self.assertEqual(code, 200)
        result = payload["result"]
        self.assertTrue(result["stored"])
        self.assertEqual(result["balanceCad"], 9.16)
        self.assertEqual(result["cdrCallsToday"], 3)
        self.assertTrue(result["registered"])
        self.assertEqual(result["egressIp"], "203.0.113.7")
        data = self.stored_payload()
        # Parité importsnapshot : l'IP de sortie ne doit JAMAIS
        # entrer dans le payload stocké.
        self.assertNotIn("egressIp", data)
        self.assertEqual(data["tenantId"], "jean-martin")
        self.assertEqual(data["account"], "100000_test")
        self.assertTrue(data["registered"])
        self.assertEqual(data["clientApp"], "Acrobits")
        self.assertEqual(data["pop"], 5)
        self.assertEqual(data["balanceCad"], 9.16)
        self.assertEqual(data["cdrAnswered"], 1)
        self.assertEqual(data["cdrNoAnswer"], 1)
        self.assertEqual(data["cdrFailed"], 1)  # BUSY plié dans failed
        self.assertEqual(data["cdrInbound"], 1)
        self.assertEqual(data["cdrOutbound"], 2)
        self.assertEqual(data["cdrMinutes"], 2.0)
        self.assertEqual(data["cdrCostCad"], 0.018)
        self.assertEqual(data["nextBilling"], "2027-01-10")
        self.assertEqual(len(data["recentCalls"]), 3)
        self.assertEqual(data["recentCalls"][0]["date"],
                         "2026-12-12 11:59:00")
        did0 = data["dids"][0]
        self.assertEqual(did0["number"], "514-382-8498")
        self.assertEqual(did0["twofaStatus"], "rejected")
        self.assertTrue(did0["smsEnabled"])
        self.assertEqual(did0["smsChannels"], "SIP + courriel")
        self.assertEqual(data["dids"][1]["twofaStatus"], "unknown")
        self.assertEqual(
            sorted(self.api.calls),
            ["getBalance", "getCDR", "getDIDsInfo", "getIP",
             "getRegistrationStatus"])

    def test_wrong_key_401_no_api_call(self):
        code, payload = self.post(
            headers={"X-GW-Alert-Key": "mauvaise-cle"})
        self.assertEqual(code, 401)
        self.assertEqual(payload["error"], "unauthorized")
        self.assertEqual(self.api.calls, [])
        self.assertNotIn(admin.WORKER_CYCLE_KEY, self.kv.store)

    def test_missing_key_401(self):
        code, _ = self.post(headers={})
        self.assertEqual(code, 401)
        self.assertEqual(self.api.calls, [])

    def test_lane_not_configured_503(self):
        with mock.patch.dict(
                os.environ, {"GW_ALERT_KEY": "", "GW_WORKER_KEY": ""}):
            code, payload = self.post()
        self.assertEqual(code, 503)
        self.assertEqual(payload["error"], "not_configured")

    def test_admin_password_does_not_open_worker_lane(self):
        code, _ = self.post(
            headers={"X-Admin-Password": ENV["ADMIN_PASSWORD"]})
        self.assertEqual(code, 401)
        self.assertEqual(self.api.calls, [])

    def test_too_fresh_skip_then_force(self):
        time.sleep(0.3)  # drainer tout appel retardataire d'un test passé
        base = len(self.api.calls)
        code, _ = self.post()
        self.assertEqual(code, 200)
        self.assertEqual(len(self.api.calls), base + 5)
        code, payload = self.post()
        self.assertEqual(code, 200)
        self.assertFalse(payload["result"]["stored"])
        self.assertEqual(payload["result"]["skipped"], "too_fresh")
        self.assertIsNone(payload["result"]["egressIp"])
        self.assertEqual(len(self.api.calls), base + 5)  # aucun nouvel appel
        code, payload = self.post(params={"force": True})
        self.assertEqual(code, 200)
        self.assertTrue(payload["result"]["stored"])
        self.assertEqual(len(self.api.calls), base + 10)

    def test_getip_failure_is_tolerated(self):
        # getIP est tolérant : son échec ne fait pas échouer le
        # cycle, egressIp tombe simplement à None.
        self.api = make_api_call(
            failures={"getIP": admin.VoipmsError("ip_not_enabled")})
        with mock.patch.object(admin, "api_call", self.api):
            code, payload = self.post()
        self.assertEqual(code, 200)
        self.assertTrue(payload["result"]["stored"])
        self.assertIsNone(payload["result"]["egressIp"])
        time.sleep(0.3)  # drainer les fils, comme le test d'erreur

    def test_section_error_fails_cycle_nothing_stored(self):
        self.api = make_api_call(
            failures={"getBalance": admin.VoipmsError("ip_not_enabled")})
        with mock.patch.object(admin, "api_call", self.api):
            code, payload = self.post()
        self.assertEqual(code, 502)
        self.assertEqual(payload["error"], "ip_not_enabled")
        self.assertNotIn(admin.WORKER_CYCLE_KEY, self.kv.store)
        # Le fetch abandonne ses futures en vol (shutdown wait=False,
        # comme build_snapshot) : laisser les fils finir contre CE
        # faux-ci, sinon un appel retardataire peut atterrir sur le
        # faux du test suivant et fausser ses comptes.
        time.sleep(0.3)

    def test_no_cdr_day_is_a_valid_empty_cycle(self):
        self.api = make_api_call(
            failures={"getCDR": admin.VoipmsError("no_cdr")})
        with mock.patch.object(admin, "api_call", self.api):
            code, payload = self.post()
        self.assertEqual(code, 200)
        self.assertTrue(payload["result"]["stored"])
        self.assertEqual(payload["result"]["cdrCallsToday"], 0)
        self.assertEqual(self.stored_payload()["recentCalls"], [])

    def test_redis_down_reports_stored_false(self):
        with mock.patch.object(admin, "_kv_command", lambda cmd: None):
            code, payload = self.post()
        self.assertEqual(code, 200)
        self.assertFalse(payload["result"]["stored"])
        self.assertEqual(payload["result"]["balanceCad"], 9.16)

    def test_no_sip_account_means_unregistered(self):
        with mock.patch.dict(os.environ, {"VOIPMS_SIP_ACCOUNT": ""}):
            code, payload = self.post()
        self.assertEqual(code, 200)
        self.assertFalse(payload["result"]["registered"])
        self.assertNotIn("getRegistrationStatus", self.api.calls)


class TestWorkerKeySeparation(WorkerCycleTestCase):
    def setUp(self):
        super().setUp()
        env_patch = mock.patch.dict(
            os.environ, {"GW_WORKER_KEY": "fake-worker-key"})
        env_patch.start()
        self.addCleanup(env_patch.stop)

    def test_worker_key_opens_cycle(self):
        code, _ = self.post(headers={"X-GW-Alert-Key": "fake-worker-key"})
        self.assertEqual(code, 200)

    def test_alert_key_no_longer_opens_cycle(self):
        code, _ = self.post()  # KEY = GW_ALERT_KEY
        self.assertEqual(code, 401)
        self.assertEqual(self.api.calls, [])

    def test_worker_key_does_not_open_phone_lane(self):
        body = json.dumps({
            "action": "phone_alert",
            "params": {"event": "ip_changed", "new": "192.0.2.99"},
        }).encode()
        code, _ = admin.handle_request(
            "POST", {"X-GW-Alert-Key": "fake-worker-key"},
            body, "/api/admin")
        self.assertEqual(code, 401)

    def test_alert_key_still_opens_phone_lane(self):
        body = json.dumps({
            "action": "phone_alert",
            "params": {"event": "ip_changed", "new": "192.0.2.99"},
        }).encode()
        code, payload = admin.handle_request(
            "POST", KEY, body, "/api/admin")
        self.assertEqual(code, 200)
        self.assertTrue(payload["result"]["stored"])


if __name__ == "__main__":
    unittest.main()
