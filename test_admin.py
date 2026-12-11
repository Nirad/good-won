"""Tests hors-ligne de api/admin.py : urlopen mocké, aucun appel réel,
aucun identifiant réel. Lancer : python3 -m unittest test_admin -v"""
import importlib.util
import json
import os
import unittest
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


class FakeResponse:
    def __init__(self, payload):
        self._body = json.dumps(payload).encode()

    def read(self):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class AdminTestCase(unittest.TestCase):
    def setUp(self):
        self.calls = []  # list of (method, query dict sans identifiants)
        self.responses = {}
        env_patch = mock.patch.dict(os.environ, ENV)
        env_patch.start()
        self.addCleanup(env_patch.stop)
        urlopen_patch = mock.patch(
            "urllib.request.urlopen", side_effect=self._fake_urlopen
        )
        urlopen_patch.start()
        self.addCleanup(urlopen_patch.stop)

    def _fake_urlopen(self, req, timeout=None):
        query = {
            k: v[0]
            for k, v in urllib.parse.parse_qs(
                urllib.parse.urlparse(req.full_url).query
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

    def post(self, action, params=None, password=ENV["ADMIN_PASSWORD"]):
        body = json.dumps({"action": action, "params": params or {}}).encode()
        return admin.handle_request(
            "POST", {"X-Admin-Password": password}, body
        )

    def methods_called(self):
        return [method for method, _ in self.calls]


class TestSetSmsPreservesDelivery(AdminTestCase):
    def test_preserves_email_and_sip_delivery(self):
        self.responses["getDIDsInfo"] = {
            "status": "success",
            "dids": [
                {
                    "did": DID,
                    "sms_enabled": "1",
                    "sms_email_enabled": "1",
                    "sms_email": "sms@example.invalid",
                    "sms_sipaccount_enabled": "1",
                    "sms_sipaccount": "100000_test",
                }
            ],
        }
        # Ancien frontend dangereux : il forçait la livraison à false.
        code, payload = self.post(
            "set_sms",
            {
                "did": DID,
                "enable": False,
                "email_enabled": False,
                "sms_sipaccount_enabled": False,
            },
        )
        self.assertEqual(code, 200, payload)
        self.assertEqual(self.methods_called(), ["getDIDsInfo", "setSMS"])
        sent = dict(self.calls[1][1])
        self.assertEqual(sent["did"], DID)
        self.assertEqual(sent["enable"], "0")
        self.assertEqual(sent["email_enabled"], "1")
        self.assertEqual(sent["email_address"], "sms@example.invalid")
        self.assertEqual(sent["sms_sipaccount_enabled"], "1")
        self.assertEqual(sent["sms_sipaccount"], "100000_test")

    def test_preserves_with_alternate_field_names(self):
        self.responses["getDIDsInfo"] = {
            "status": "success",
            "dids": [
                {
                    "did": DID,
                    "sms_enabled": 0,
                    "email_enabled": 1,
                    "email_address": "sms@example.invalid",
                    "sms_sipaccount_enabled": 0,
                    "sms_sipaccount": "100000_test",
                }
            ],
        }
        code, payload = self.post("set_sms", {"did": DID, "enable": True})
        self.assertEqual(code, 200, payload)
        sent = dict(self.calls[1][1])
        self.assertEqual(sent["enable"], "1")
        self.assertEqual(sent["email_enabled"], "1")
        self.assertEqual(sent["email_address"], "sms@example.invalid")
        self.assertEqual(sent["sms_sipaccount_enabled"], "0")
        # Compte SIP stocké renvoyé même désactivé, pour ne pas l'effacer.
        self.assertEqual(sent["sms_sipaccount"], "100000_test")


class TestSetSmsRefusesUnknownState(AdminTestCase):
    def assert_refused(self, row):
        self.responses["getDIDsInfo"] = {"status": "success", "dids": [row]}
        code, payload = self.post("set_sms", {"did": DID, "enable": True})
        self.assertEqual(code, 409, payload)
        self.assertEqual(payload["error"], "sms_delivery_state_unknown")
        self.assertIn("refusée", payload["message"])
        self.assertNotIn("setSMS", self.methods_called())

    def test_refuses_when_delivery_fields_absent(self):
        # Seul sms_enabled est documenté localement : insuffisant.
        self.assert_refused({"did": DID, "sms_enabled": "1"})

    def test_refuses_when_email_enabled_without_address(self):
        self.assert_refused(
            {
                "did": DID,
                "sms_enabled": "1",
                "sms_email_enabled": "1",
                "sms_sipaccount_enabled": "0",
            }
        )

    def test_refuses_when_did_not_found(self):
        self.assert_refused(
            {
                "did": "5145550199",
                "sms_email_enabled": "0",
                "sms_sipaccount_enabled": "0",
            }
        )

    def test_refuses_on_conflicting_aliases(self):
        self.assert_refused(
            {
                "did": DID,
                "sms_email_enabled": "1",
                "email_enabled": "0",
                "sms_email": "sms@example.invalid",
                "sms_sipaccount_enabled": "0",
            }
        )


class TestIpNotEnabled(AdminTestCase):
    def test_direct_action_mapped(self):
        self.responses["getCDR"] = {"status": "ip_not_enabled"}
        code, payload = self.post("cdr")
        self.assertEqual(code, 502, payload)
        self.assertEqual(payload["error"], "ip_not_enabled")
        self.assertIn("Vercel", payload["message"])
        self.assertIn("pas garantie fixe", payload["message"])

    def test_status_subcalls_mapped(self):
        for method in (
            "getBalance",
            "getDIDsInfo",
            "getRegistrationStatus",
            "getSubAccounts",
        ):
            self.responses[method] = {"status": "ip_not_enabled"}
        code, payload = self.post("status")
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["result"]["error"], "ip_not_enabled")
        self.assertEqual(
            payload["result"]["dids"]["error"], "ip_not_enabled"
        )

    def test_set_sms_blocked_before_write(self):
        self.responses["getDIDsInfo"] = {"status": "ip_not_enabled"}
        code, payload = self.post("set_sms", {"did": DID, "enable": True})
        self.assertEqual(code, 502, payload)
        self.assertEqual(payload["error"], "ip_not_enabled")
        self.assertNotIn("setSMS", self.methods_called())

    def test_ip_action_returns_egress_ip(self):
        self.responses["getIP"] = {"status": "success", "ip": "203.0.113.7"}
        code, payload = self.post("ip")
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["result"]["ip"], "203.0.113.7")


class TestSubaccountsEmptyState(AdminTestCase):
    def _status_with_subaccounts(self, payload):
        self.responses["getBalance"] = {"status": "success", "balance": {}}
        self.responses["getDIDsInfo"] = {"status": "success", "dids": []}
        self.responses["getRegistrationStatus"] = {"status": "success"}
        self.responses["getSubAccounts"] = payload
        code, payload_out = self.post("status")
        self.assertEqual(code, 200, payload_out)
        return payload_out["result"]

    def test_no_account_is_empty_state_not_error(self):
        # Aucun sous-compte (compte principal seulement) : VoIP.ms répond
        # no_account au lieu de success + liste vide.
        result = self._status_with_subaccounts({"status": "no_account"})
        self.assertNotIn("error", result)
        subs = result["subaccounts"]
        self.assertTrue(subs["ok"], subs)
        self.assertTrue(subs["empty"], subs)
        self.assertEqual(subs["result"]["subaccounts"], [])
        # Appel correct : getSubAccounts sans paramètre (tous les sous-comptes).
        sent = [q for m, q in self.calls if m == "getSubAccounts"]
        self.assertEqual(sent, [{}])

    def test_real_subaccounts_pass_through(self):
        rows = [{"account": "100000_test", "description": "test"}]
        result = self._status_with_subaccounts(
            {"status": "success", "subaccounts": rows}
        )
        subs = result["subaccounts"]
        self.assertTrue(subs["ok"], subs)
        self.assertNotIn("empty", subs)
        self.assertEqual(subs["result"]["subaccounts"], rows)

    def test_other_subaccounts_errors_still_errors(self):
        result = self._status_with_subaccounts({"status": "ip_not_enabled"})
        subs = result["subaccounts"]
        self.assertFalse(subs["ok"], subs)
        self.assertEqual(subs["error"], "ip_not_enabled")
        self.assertEqual(result["error"], "ip_not_enabled")


class TestAuthAndAllowlist(AdminTestCase):
    def test_wrong_password_401_no_api_call(self):
        code, payload = self.post("status", password="wrong")
        self.assertEqual(code, 401)
        self.assertEqual(payload["error"], "unauthorized")
        self.assertEqual(self.calls, [])

    def test_forbidden_actions_rejected_no_api_call(self):
        for action in ("order_did", "cancel_did", "getBalance", "setSMS", ""):
            code, payload = self.post(action)
            self.assertEqual(code, 400, (action, payload))
            self.assertEqual(payload["error"], "action_not_allowed")
        self.assertEqual(self.calls, [])

    def test_http_method_not_allowed(self):
        code, payload = admin.handle_request("PUT", {}, b"{}")
        self.assertEqual(code, 405)
        self.assertEqual(self.calls, [])


if __name__ == "__main__":
    unittest.main()


class TestPublicSnapshot(AdminTestCase):
    def setUp(self):
        super().setUp()
        admin._SNAP_CACHE.update(at=0.0, payload=None)
        self.responses.update({
            "getBalance": {"status": "success",
                           "balance": {"current_balance": "12.3400"}},
            "getDIDsInfo": {"status": "success", "dids": [
                {"did": DID, "description": "Montreal, QC",
                 "routing": "account:100000_test", "pop": "105",
                 "sms_enabled": "1", "next_billing": "2027-01-10"}]},
            "getCDR": {"status": "success", "cdr": [
                {"date": "2026-12-10 11:42:26", "callerid": "8195550100",
                 "destination": DID, "description": "Inbound DID",
                 "disposition": "NO ANSWER", "seconds": "0", "total": "0"},
                {"date": "2026-12-10 10:00:00", "callerid": DID,
                 "destination": "8195550100", "description": "Outbound",
                 "disposition": "ANSWERED", "seconds": "120",
                 "total": "0.018"}]},
            "getRegistrationStatus": {"status": "success", "registrations": [
                {"registered": "yes", "server_hostname": "ca.voip.ms",
                 "server_pop": "105", "useragent": "Acrobits SIPIS",
                 "transport": "UDP",
                 "register_next": "2026-12-10 21:57:57"}]},
        })

    def test_snapshot_shape_and_no_credentials(self):
        code, payload = admin.handle_request(
            "GET", {}, b"", "/api/admin?action=snapshot")
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["status"], "ok")
        self.assertTrue(payload["account"]["registered"])
        self.assertEqual(payload["account"]["server"], "ca.voip.ms")
        self.assertEqual(payload["balance"], 12.3400)
        self.assertEqual(payload["dids"][0]["number"], DID)
        self.assertTrue(payload["dids"][0]["smsEnabled"])
        self.assertEqual(payload["cdr"]["total"], 2)
        self.assertEqual(payload["cdr"]["answered"], 1)
        self.assertEqual(payload["cdr"]["noAnswer"], 1)
        self.assertEqual(payload["cdr"]["inbound"], 1)
        self.assertEqual(payload["cdr"]["minutes"], 2.0)
        self.assertEqual(payload["recentCalls"][0]["direction"], "inbound")
        blob = json.dumps(payload)
        self.assertNotIn(ENV["VOIPMS_API_PASSWORD"], blob)
        self.assertNotIn(ENV["ADMIN_PASSWORD"], blob)
        self.assertNotIn("api_password", blob)

    def test_snapshot_no_cdr_is_empty_day_not_502(self):
        # VoIP.ms répond "no_cdr" les jours sans appel : état vide
        # normal, le snapshot doit sortir en 200 avec un CDR à zéro.
        self.responses["getCDR"] = {"status": "no_cdr"}
        code, payload = admin.handle_request(
            "GET", {}, b"", "/api/admin?action=snapshot")
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["status"], "ok")
        self.assertEqual(payload["cdr"]["total"], 0)
        self.assertEqual(payload["recentCalls"], [])

    def test_snapshot_cached_60s(self):
        admin.handle_request("GET", {}, b"", "/api/admin?action=snapshot")
        first = list(self.methods_called())
        admin.handle_request("GET", {}, b"", "/api/admin?action=snapshot")
        self.assertEqual(self.methods_called(), first)

    def test_plain_get_still_config_status(self):
        code, payload = admin.handle_request("GET", {}, b"", "/api/admin")
        self.assertEqual(code, 200)
        self.assertTrue(payload["configured"])



HISTORY_STR = "2026-12-10T15:01:00,1,9.45,0,0,0.0,0.0;2026-12-10T15:12:00,1,9.45,51,15,86.8833,0.938"


class PersistenceTestCase(AdminTestCase):
    """Dispatching fake: VoIP.ms (hérité), Vercel Blob et GitHub Pages."""

    def setUp(self):
        super().setUp()
        self.blob_store = {}
        self.history_payload = {"history": HISTORY_STR}
        self.history_fails = False
        urlopen_patch = mock.patch(
            "urllib.request.urlopen", side_effect=self._dispatch_urlopen
        )
        urlopen_patch.start()
        self.addCleanup(urlopen_patch.stop)
        admin._HIST_CACHE.update(at=0.0, value=None)
        admin._SNAP_CACHE.update(at=0.0, payload=None)
        self.addCleanup(admin._HIST_CACHE.update, at=0.0, value=None)
        self.addCleanup(admin._SNAP_CACHE.update, at=0.0, payload=None)

    def _dispatch_urlopen(self, req, timeout=None):
        url = req.full_url
        if "blob.vercel-storage.com" in url or "blob.example" in url:
            return self._fake_blob(req)
        if "nirad.github.io" in url:
            if self.history_fails:
                raise OSError("réseau simulé en panne")
            return FakeResponse(self.history_payload)
        return self._fake_urlopen(req, timeout=timeout)

    def _fake_blob(self, req):
        url = req.full_url
        method = req.get_method()
        if method == "PUT":
            pathname = urllib.parse.urlparse(url).path.lstrip("/")
            self.blob_store[pathname] = json.loads(req.data.decode())
            return FakeResponse({"url": "https://blob.example/" + pathname})
        if "?" in url:  # list
            prefix = urllib.parse.parse_qs(
                urllib.parse.urlparse(url).query).get("prefix", [""])[0]
            blobs = [
                {"pathname": p, "url": "https://blob.example/" + p}
                for p in self.blob_store if p.startswith(prefix)
            ]
            return FakeResponse({"blobs": blobs})
        pathname = url.split("blob.example/", 1)[1]
        return FakeResponse(self.blob_store[pathname])


class TestSnapshotHistory(PersistenceTestCase):
    def test_snapshot_includes_history_from_github_store(self):
        code, payload = admin.handle_request(
            "GET", {}, b"", "/api/admin?action=snapshot")
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["history"], HISTORY_STR)

    def test_snapshot_survives_history_source_failure(self):
        self.history_fails = True
        code, payload = admin.handle_request(
            "GET", {}, b"", "/api/admin?action=snapshot")
        self.assertEqual(code, 200, payload)
        self.assertNotIn("history", payload)


class TestTableauStorage(PersistenceTestCase):
    def _with_blob(self):
        patcher = mock.patch.dict(
            os.environ, {"BLOB_READ_WRITE_TOKEN": "fake-blob-token"})
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_tableau_requires_admin_password(self):
        self._with_blob()
        code, payload = self.post("tableau_get", password="mauvais")
        self.assertEqual(code, 401)
        self.assertEqual(self.blob_store, {})

    def test_tableau_not_configured_without_blob_token(self):
        code, payload = self.post("tableau_get")
        self.assertEqual(code, 503)
        self.assertEqual(payload["error"], "storage_not_configured")
        code, payload = self.post("tableau_set", {"data": {"mask": True}})
        self.assertEqual(code, 503)
        self.assertEqual(payload["error"], "storage_not_configured")

    def test_tableau_roundtrip(self):
        self._with_blob()
        code, payload = self.post("tableau_get")
        self.assertEqual(code, 200, payload)
        self.assertTrue(payload["result"]["empty"])
        data = {
            "mask": True,
            "refreshSec": 60,
            "thresholds": {"balance": 5, "age": 10, "rate": 20},
            "notes": {"5143828498": "ligne principale"},
            "audit": [{"at": "2026-12-11T02:00:00", "action": "Test",
                       "detail": "roundtrip"}],
        }
        code, payload = self.post("tableau_set", {"data": data})
        self.assertEqual(code, 200, payload)
        self.assertTrue(payload["result"]["stored"])
        code, payload = self.post("tableau_get")
        self.assertEqual(code, 200, payload)
        self.assertFalse(payload["result"]["empty"])
        self.assertEqual(payload["result"]["data"], data)
        self.assertNotIn("fake-blob-token", json.dumps(payload))

    def test_tableau_rejects_unknown_keys_and_bad_types(self):
        self._with_blob()
        code, _ = self.post("tableau_set", {"data": {"pinHash": "x"}})
        self.assertEqual(code, 400)
        code, _ = self.post("tableau_set", {"data": {"refreshSec": 42}})
        self.assertEqual(code, 400)
        code, _ = self.post("tableau_set", {"data": {"notes": []}})
        self.assertEqual(code, 400)
        self.assertEqual(self.blob_store, {})
