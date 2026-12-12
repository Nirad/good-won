"""Tests hors-ligne de la voie téléphone Termux de api/admin.py :
alerte de changement d'IP (POST brut /api/phone-alert et action
phone_alert) et photo du worker (action phone_snapshot), gardées
par le secret partagé GW_ALERT_KEY. Redis factice en mémoire, aucun
appel réel. Lancer : python3 -m unittest test_phone_endpoints -v"""
import importlib.util
import json
import os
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
}
KEY = {"X-GW-Alert-Key": ENV["GW_ALERT_KEY"]}
ALERT = {
    "event": "ip_changed",
    "old": "192.0.2.10",
    "new": "192.0.2.99",
    "ssid": "Maison",
    "at": "2026-12-12T12:00:00-05:00",
}


def snapshot_payload(pad=0):
    return {
        "tenantId": "jean-martin",
        "measuredAt": "2026-12-12T12:00:00-05:00",
        "account": "100000_test",
        "registered": True,
        "balanceCad": 12.34,
        "cdrCallsToday": 3,
        "recentCalls": [
            {
                "date": "2026-12-12 11:59:00",
                "callerid": "5145550100",
                "destination": "5145550101",
                "description": "x" * pad,
                "disposition": "ANSWERED",
                "durationSeconds": 42,
                "total": 0.01,
            }
        ],
        "dids": [],
    }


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


class PhoneLaneTestCase(unittest.TestCase):
    def setUp(self):
        env_patch = mock.patch.dict(os.environ, ENV)
        env_patch.start()
        self.addCleanup(env_patch.stop)
        self.kv = FakeKv()
        kv_patch = mock.patch.object(admin, "_kv_command", self.kv)
        kv_patch.start()
        self.addCleanup(kv_patch.stop)
        admin._reset_perf_caches()
        admin._AUTH_FAIL.update(count=0, until=0.0, last=0.0)

    def post_raw(self, body_dict, headers=None, path="/api/phone-alert"):
        body = json.dumps(body_dict).encode()
        return admin.handle_request("POST", headers or {}, body, path)

    def post_action(self, action, params, headers=None):
        body = json.dumps({"action": action, "params": params}).encode()
        return admin.handle_request(
            "POST", headers or {}, body, "/api/admin")


class TestPhoneAlert(PhoneLaneTestCase):
    def test_raw_alert_stored(self):
        code, payload = self.post_raw(ALERT, KEY)
        self.assertEqual(code, 200)
        self.assertTrue(payload["ok"])
        self.assertTrue(payload["result"]["stored"])
        record = json.loads(self.kv.store["gw:phonealert"])
        self.assertEqual(record["event"], "ip_changed")
        self.assertEqual(record["new"], "192.0.2.99")
        self.assertEqual(record["old"], "192.0.2.10")
        self.assertEqual(record["ssid"], "Maison")
        self.assertIn("receivedAt", record)
        set_cmd = self.kv.commands[0]
        self.assertEqual(set_cmd[0], "SET")
        self.assertIn("EX", set_cmd)

    def test_raw_alert_detected_by_body_without_path(self):
        code, _ = self.post_raw(ALERT, KEY, path="/api/admin")
        self.assertEqual(code, 200)

    def test_wrong_key_401_nothing_stored(self):
        code, payload = self.post_raw(
            ALERT, {"X-GW-Alert-Key": "mauvaise-cle"})
        self.assertEqual(code, 401)
        self.assertEqual(payload["error"], "unauthorized")
        self.assertNotIn("gw:phonealert", self.kv.store)

    def test_missing_key_401(self):
        code, _ = self.post_raw(ALERT, {})
        self.assertEqual(code, 401)

    def test_lane_not_configured_503(self):
        with mock.patch.dict(os.environ, {"GW_ALERT_KEY": ""}):
            code, payload = self.post_raw(ALERT, KEY)
        self.assertEqual(code, 503)
        self.assertEqual(payload["error"], "not_configured")

    def test_action_form(self):
        code, payload = self.post_action("phone_alert", ALERT, KEY)
        self.assertEqual(code, 200)
        self.assertTrue(payload["result"]["stored"])

    def test_bad_event_400(self):
        bad = dict(ALERT, event="autre_chose")
        code, _ = self.post_raw(bad, KEY)
        self.assertEqual(code, 400)

    def test_missing_new_400(self):
        bad = {k: v for k, v in ALERT.items() if k != "new"}
        code, _ = self.post_raw(bad, KEY)
        self.assertEqual(code, 400)

    def test_extra_fields_dropped(self):
        code, _ = self.post_raw(dict(ALERT, surprise="x" * 5000), KEY)
        self.assertEqual(code, 200)
        record = json.loads(self.kv.store["gw:phonealert"])
        self.assertNotIn("surprise", record)


class TestPhoneSnapshot(PhoneLaneTestCase):
    def test_snapshot_stored_as_envelope(self):
        snap = snapshot_payload()
        code, payload = self.post_action("phone_snapshot", snap, KEY)
        self.assertEqual(code, 200)
        self.assertTrue(payload["result"]["stored"])
        envelope = json.loads(self.kv.store["gw:phonesnapshot"])
        self.assertIn("at", envelope)
        self.assertEqual(envelope["data"]["measuredAt"],
                         snap["measuredAt"])
        self.assertEqual(envelope["data"]["balanceCad"], 12.34)

    def test_snapshot_wrong_key_401(self):
        code, _ = self.post_action(
            "phone_snapshot", snapshot_payload(),
            {"X-GW-Alert-Key": "non"})
        self.assertEqual(code, 401)
        self.assertNotIn("gw:phonesnapshot", self.kv.store)

    def test_snapshot_invalid_400(self):
        snap = snapshot_payload()
        snap["registered"] = "oui"
        code, _ = self.post_action("phone_snapshot", snap, KEY)
        self.assertEqual(code, 400)
        snap = snapshot_payload()
        del snap["measuredAt"]
        code, _ = self.post_action("phone_snapshot", snap, KEY)
        self.assertEqual(code, 400)

    def test_snapshot_over_admin_body_limit(self):
        # Une vraie photo dépasse MAX_BODY (64 Ko) : la voie
        # téléphone a son propre plafond et doit l'accepter.
        snap = snapshot_payload(pad=admin.MAX_BODY + 1000)
        body = json.dumps(
            {"action": "phone_snapshot", "params": snap}).encode()
        self.assertGreater(len(body), admin.MAX_BODY)
        self.assertLessEqual(len(body), admin.PHONE_MAX_BODY)
        code, payload = admin.handle_request(
            "POST", KEY, body, "/api/admin")
        self.assertEqual(code, 200)
        self.assertTrue(payload["result"]["stored"])


class TestLaneSeparation(PhoneLaneTestCase):
    def test_admin_password_does_not_open_phone_lane(self):
        code, _ = self.post_action(
            "phone_alert", ALERT,
            {"X-Admin-Password": ENV["ADMIN_PASSWORD"]})
        self.assertEqual(code, 401)

    def test_phone_key_does_not_open_admin_lane(self):
        code, payload = self.post_action(
            "status", {}, dict(KEY, **{"X-Admin-Password": "mauvais"}))
        self.assertEqual(code, 401)
        self.assertEqual(payload["error"], "unauthorized")

    def test_admin_lane_still_dispatches(self):
        body = json.dumps({"action": "inconnue", "params": {}}).encode()
        code, payload = admin.handle_request(
            "POST", {"X-Admin-Password": ENV["ADMIN_PASSWORD"]},
            body, "/api/admin")
        self.assertEqual(code, 400)
        self.assertEqual(payload["error"], "action_not_allowed")


if __name__ == "__main__":
    unittest.main()
