"""Tests hors-ligne de l'historique des photos serveur de
api/admin.py (Admin → Comparaison « Rewind » et réglage de
rétention dans Admin → Système) : _kv_command remplacé par un faux
Redis en mémoire avec listes, api_call par des réponses VoIP.ms
factices pour le test d'intégration worker_cycle — aucun appel
réel. Lancer : python3 -m unittest test_snapshot_history -v"""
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
        ],
    },
    "getIP": {"status": "success", "ip": "203.0.113.7"},
    "getCDR": {
        "status": "success",
        "cdr": [
            {"date": "2026-12-12 11:58:00", "callerid": "5145550100",
             "destination": "8734730882", "description": "Inbound DID",
             "disposition": "ANSWERED", "seconds": "120",
             "total": "0.018"},
        ],
    },
}


class FakeKv:
    """Mini-Redis en mémoire : chaînes (SET/GET) et listes
    (LPUSH/LRANGE/LTRIM), DEL sur les deux."""

    def __init__(self):
        self.store = {}
        self.lists = {}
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
            n = 0
            for key in command[1:]:
                if self.store.pop(key, None) is not None:
                    n += 1
                if self.lists.pop(key, None) is not None:
                    n += 1
            return n
        if op == "LPUSH":
            lst = self.lists.setdefault(command[1], [])
            lst.insert(0, command[2])
            return len(lst)
        if op == "LRANGE":
            lst = self.lists.get(command[1], [])
            start, stop = int(command[2]), int(command[3])
            if stop < 0:
                stop = len(lst) + stop
            return list(lst[start:stop + 1])
        if op == "LTRIM":
            lst = self.lists.get(command[1])
            if lst is not None:
                start, stop = int(command[2]), int(command[3])
                if stop < 0:
                    stop = len(lst) + stop
                self.lists[command[1]] = lst[start:stop + 1]
            return "OK"
        return None


def payload(measured_at, balance=9.16, calls=64):
    return {"measuredAt": measured_at, "balanceCad": balance,
            "cdrCallsToday": calls, "cdrAnswered": calls,
            "cdrMinutes": 5.25, "cdrCostCad": 0.036}


class SnapHistoryTestCase(unittest.TestCase):
    def setUp(self):
        env_patch = mock.patch.dict(os.environ, ENV)
        env_patch.start()
        self.addCleanup(env_patch.stop)
        self.kv = FakeKv()
        kv_patch = mock.patch.object(admin, "_kv_command", self.kv)
        kv_patch.start()
        self.addCleanup(kv_patch.stop)
        admin._reset_perf_caches()

    def seed(self, entries):
        """entries : liste de (at_epoch, payload), plus récent d'abord."""
        self.kv.lists[admin.SNAP_HISTORY_KEY] = [
            json.dumps({"at": at, "data": data})
            for at, data in entries
        ]

    def history(self):
        return [json.loads(x)
                for x in self.kv.lists.get(admin.SNAP_HISTORY_KEY, [])]

    # --- append ------------------------------------------------------
    def test_append_first_entry(self):
        now = time.time()
        self.assertTrue(admin._snap_history_append(
            payload("2026-12-12T13:00:00-05:00")))
        entries = self.history()
        self.assertEqual(len(entries), 1)
        self.assertAlmostEqual(entries[0]["at"], now, delta=5)
        self.assertEqual(entries[0]["data"]["balanceCad"], 9.16)
        self.assertEqual(entries[0]["data"]["cdrCallsToday"], 64)

    def test_append_gap_ten_minutes(self):
        self.assertTrue(admin._snap_history_append(
            payload("2026-12-12T13:00:00-05:00")))
        # Deuxième photo dans la même fenêtre de 10 minutes : sautée.
        self.assertFalse(admin._snap_history_append(
            payload("2026-12-12T13:05:00-05:00")))
        self.assertEqual(len(self.history()), 1)
        # La tête vieillit au-delà de l'écart : l'ajout repart.
        entries = self.history()
        entries[0]["at"] = time.time() - 700
        self.seed([(e["at"], e["data"]) for e in entries])
        self.assertTrue(admin._snap_history_append(
            payload("2026-12-12T13:11:00-05:00")))
        self.assertEqual(len(self.history()), 2)

    def test_append_fail_open_without_kv(self):
        with mock.patch.object(admin, "_kv_command", lambda cmd: None):
            self.assertFalse(admin._snap_history_append(
                payload("2026-12-12T13:00:00-05:00")))

    # --- trim ---------------------------------------------------------
    def test_trim_retention_days(self):
        admin.do_cache_settings_set({"snap_history_days": 3})
        now = time.time()
        day = 86400.0
        self.seed([
            (now - 1 * day, payload("2026-12-11T13:00:00-05:00")),
            (now - 2 * day, payload("2026-12-10T13:00:00-05:00")),
            (now - 5 * day, payload("2026-12-07T13:00:00-05:00")),
        ])
        admin._snap_history_trim(now)
        self.assertEqual(len(self.history()), 2)

    def test_trim_hard_cap(self):
        now = time.time()
        self.seed([(now - i, payload("2026-12-12T13:00:00-05:00"))
                   for i in range(505)])
        admin._snap_history_trim(now)
        self.assertEqual(len(self.history()), admin.SNAP_HISTORY_CAP)

    def test_append_applies_retention(self):
        # Rétention par défaut (7 jours) : la vieille entrée tombe
        # dès l'ajout suivant.
        now = time.time()
        self.seed([(now - 8 * 86400.0,
                    payload("2026-12-04T13:00:00-05:00"))])
        self.assertTrue(admin._snap_history_append(
            payload("2026-12-12T13:00:00-05:00")))
        entries = self.history()
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["data"]["measuredAt"],
                         "2026-12-12T13:00:00-05:00")

    # --- list ---------------------------------------------------------
    def test_list_summaries_and_bounds(self):
        now = time.time()
        self.seed([
            (now - 60, payload("2026-12-12T13:00:00-05:00", 9.16, 64)),
            (now - 660, payload("2026-12-12T12:50:00-05:00", 9.20, 60)),
            (now - 1260, payload("2026-12-12T12:40:00-05:00", 9.25, 55)),
        ])
        result = admin.do_snapshot_history_list({"limit": 2})
        self.assertTrue(result["available"])
        self.assertEqual(result["count"], 3)
        self.assertEqual(len(result["entries"]), 2)
        self.assertEqual(result["entries"][0]["balanceCad"], 9.16)
        self.assertEqual(result["entries"][0]["cdrCallsToday"], 64)
        self.assertNotIn("recentCalls", result["entries"][0])
        self.assertEqual(result["newestAt"], "2026-12-12T13:00:00-05:00")
        self.assertEqual(result["oldestAt"], "2026-12-12T12:40:00-05:00")

    def test_list_empty_and_kv_down(self):
        result = admin.do_snapshot_history_list({})
        self.assertTrue(result["available"])
        self.assertEqual(result["count"], 0)
        with mock.patch.object(admin, "_kv_command", lambda cmd: None):
            result = admin.do_snapshot_history_list({})
        self.assertFalse(result["available"])
        self.assertEqual(result["count"], 0)

    def test_list_bad_limit(self):
        with self.assertRaises(admin.BadParams):
            admin.do_snapshot_history_list({"limit": "abc"})

    # --- get ----------------------------------------------------------
    def test_get_by_at_and_measured_at(self):
        now = time.time()
        self.seed([
            (now - 60, payload("2026-12-12T13:00:00-05:00")),
            (now - 660, payload("2026-12-12T12:50:00-05:00", 9.20, 60)),
        ])
        result = admin.do_snapshot_history_get({"at": now - 660})
        self.assertTrue(result["found"])
        self.assertEqual(result["data"]["balanceCad"], 9.20)
        result = admin.do_snapshot_history_get(
            {"measuredAt": "2026-12-12T13:00:00-05:00"})
        self.assertTrue(result["found"])
        self.assertEqual(result["data"]["cdrCallsToday"], 64)
        result = admin.do_snapshot_history_get({"at": now - 99999})
        self.assertFalse(result["found"])

    def test_get_bad_params(self):
        with self.assertRaises(admin.BadParams):
            admin.do_snapshot_history_get({})
        with self.assertRaises(admin.BadParams):
            admin.do_snapshot_history_get({"at": "abc"})

    # --- réglage de rétention -----------------------------------------
    def test_retention_setting_default_and_set(self):
        self.assertEqual(admin._cache_settings()["snap_history_days"], 7)
        result = admin.do_cache_settings_set({"snap_history_days": 3})
        self.assertTrue(result["available"])
        self.assertEqual(result["settings"]["snap_history_days"], 3)
        admin._reset_perf_caches()
        self.assertEqual(admin._cache_settings()["snap_history_days"], 3)
        with self.assertRaises(admin.BadParams):
            admin.do_cache_settings_set({"snap_history_days": 0})
        with self.assertRaises(admin.BadParams):
            admin.do_cache_settings_set({"snap_history_days": 91})

    # --- intégration worker_cycle --------------------------------------
    def test_worker_cycle_appends_history(self):
        calls = []

        def fake_api(method, **params):
            calls.append(method)
            return copy.deepcopy(RAW[method])

        with mock.patch.object(admin, "api_call", fake_api):
            body = json.dumps(
                {"action": "worker_cycle", "params": {}}).encode()
            code, resp = admin.handle_request(
                "POST", KEY, body, "/api/admin")
            self.assertEqual(code, 200, resp)
            self.assertTrue(resp["result"]["stored"])
            entries = self.history()
            self.assertEqual(len(entries), 1)
            self.assertEqual(entries[0]["data"]["balanceCad"], 9.16)
            self.assertEqual(entries[0]["data"]["cdrCallsToday"], 1)
            # Deuxième cycle forcé dans la fenêtre de 10 minutes :
            # stocké comme photo courante, mais pas dupliqué dans
            # l'historique.
            body = json.dumps(
                {"action": "worker_cycle",
                 "params": {"force": True}}).encode()
            code, resp = admin.handle_request(
                "POST", KEY, body, "/api/admin")
            self.assertEqual(code, 200, resp)
            self.assertTrue(resp["result"]["stored"])
            self.assertEqual(len(self.history()), 1)


if __name__ == "__main__":
    unittest.main()
