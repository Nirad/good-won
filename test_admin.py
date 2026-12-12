"""Tests hors-ligne de api/admin.py : urlopen mocké, aucun appel réel,
aucun identifiant réel. Lancer : python3 -m unittest test_admin -v"""
import importlib.util
import io
import json
import os
import threading
import time
import unittest
import urllib.parse
from datetime import datetime, timedelta, timezone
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
        # Les caches perf sont en processus : repartir à vide à chaque
        # test, sinon une liste DID cachée fuirait d'un test à l'autre.
        admin._reset_perf_caches()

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

    def test_ip_status_allowed(self):
        self.responses["getIP"] = {"status": "success", "ip": "203.0.113.7"}
        self.responses["getBalance"] = {"status": "success", "balance": {}}
        code, payload = self.post("ip_status")
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["result"]["egressIp"], "203.0.113.7")
        self.assertIs(payload["result"]["allowed"], True)
        self.assertIsNone(payload["result"]["balanceError"])

    def test_ip_status_not_allowlisted(self):
        self.responses["getIP"] = {"status": "success", "ip": "203.0.113.9"}
        self.responses["getBalance"] = {"status": "ip_not_enabled"}
        code, payload = self.post("ip_status")
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["result"]["egressIp"], "203.0.113.9")
        self.assertIs(payload["result"]["allowed"], False)
        self.assertEqual(payload["result"]["balanceError"], "ip_not_enabled")

    def test_ip_status_requires_admin_password(self):
        self.responses["getIP"] = {"status": "success", "ip": "203.0.113.7"}
        self.responses["getBalance"] = {"status": "success", "balance": {}}
        code, payload = self.post("ip_status", password="mauvais")
        self.assertEqual(code, 401, payload)
        self.assertEqual(self.methods_called(), [])


class TestInvalidCredentials(AdminTestCase):
    def test_message_names_api_password_cause(self):
        self.responses["getCDR"] = {"status": "invalid_credentials"}
        code, payload = self.post("cdr")
        self.assertEqual(code, 502, payload)
        self.assertEqual(payload["error"], "invalid_credentials")
        self.assertIn("Mot de passe API", payload["message"])
        self.assertIn("VOIPMS_API_PASSWORD", payload["message"])


class TestHeadRequests(AdminTestCase):
    """HEAD doit répondre les en-têtes du GET, sans corps (pas de 501)."""

    def setUp(self):
        super().setUp()
        import http.server

        self.server = http.server.ThreadingHTTPServer(
            ("127.0.0.1", 0), admin.handler
        )
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(
            target=self.server.serve_forever, daemon=True
        )
        self.thread.start()
        self.addCleanup(self.server.shutdown)

    def _request(self, method, path):
        import http.client

        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        conn.request(method, path)
        resp = conn.getresponse()
        body = resp.read()
        headers = {k.lower(): v for k, v in resp.getheaders()}
        conn.close()
        return resp.status, headers, body

    def test_head_matches_get_headers_without_body(self):
        get_code, get_headers, get_body = self._request("GET", "/api/admin")
        head_code, head_headers, head_body = self._request(
            "HEAD", "/api/admin"
        )
        self.assertEqual(get_code, 200)
        self.assertGreater(len(get_body), 0)
        self.assertEqual(head_code, 200)
        self.assertEqual(head_body, b"")
        self.assertEqual(
            head_headers.get("content-length"),
            get_headers.get("content-length"),
        )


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


class TestSmsHistory(AdminTestCase):
    SMS_ROW = {"id": "1", "date": "2026-12-10 19:10:59", "type": "0",
               "did": DID, "contact": "8195550100", "message": "Yo",
               "carrier_status": "Information not available"}

    def test_single_did_and_no_sms_is_empty(self):
        self.responses["getSMS"] = {"status": "no_sms"}
        code, payload = self.post("sms_history", {"did": DID})
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["result"]["sms"], [])
        self.assertEqual(payload["result"]["count"], 0)
        sent = [q for m, q in self.calls if m == "getSMS"]
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0]["did"], DID)
        self.assertIn("from", sent[0])
        self.assertIn("to", sent[0])

    def test_all_dids_merged_sorted(self):
        self.responses["getDIDsInfo"] = {"status": "success", "dids": [
            {"did": DID}, {"did": "4385550100"}]}
        older = dict(self.SMS_ROW, id="2", date="2026-12-01 10:00:00")
        self.responses["getSMS"] = lambda q: {
            "status": "success",
            "sms": [self.SMS_ROW] if q["did"] == DID else [older]}
        code, payload = self.post("sms_history", {})
        self.assertEqual(code, 200, payload)
        rows = payload["result"]["sms"]
        self.assertEqual([r["id"] for r in rows], ["1", "2"])
        self.assertEqual(payload["result"]["count"], 2)

    def test_bad_did_rejected(self):
        code, payload = self.post("sms_history", {"did": "123"})
        self.assertEqual(code, 400)
        self.assertEqual(self.calls, [])

    def test_requires_auth(self):
        code, _ = self.post("sms_history", {"did": DID}, password="wrong")
        self.assertEqual(code, 401)
        self.assertEqual(self.calls, [])


class TestVoicemail(AdminTestCase):
    def test_boxes_password_stripped(self):
        self.responses["getVoicemails"] = {"status": "success", "voicemails": [
            {"mailbox": DID, "name": "one", "password": "1075", "new": "0"}]}
        code, payload = self.post("voicemails")
        self.assertEqual(code, 200, payload)
        box = payload["result"]["voicemails"][0]
        self.assertEqual(box["mailbox"], DID)
        self.assertNotIn("password", box)
        self.assertNotIn("1075", json.dumps(payload))

    def test_messages_no_messages_is_empty(self):
        self.responses["getVoicemailMessages"] = {"status": "no_messages"}
        code, payload = self.post("voicemail_messages", {"mailbox": DID})
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["result"]["messages"], [])
        sent = [q for m, q in self.calls if m == "getVoicemailMessages"]
        self.assertEqual(sent[0]["mailbox"], DID)
        self.assertEqual(sent[0]["folder"], "INBOX")

    def test_messages_bad_mailbox_rejected(self):
        code, _ = self.post("voicemail_messages", {"mailbox": "!!"})
        self.assertEqual(code, 400)
        self.assertEqual(self.calls, [])

    def test_mark_builds_documented_call(self):
        code, payload = self.post("voicemail_mark", {
            "mailbox": DID, "folder": "INBOX", "message_num": 3,
            "listened": True})
        self.assertEqual(code, 200, payload)
        sent = [q for m, q in self.calls
                if m == "markListenedVoicemailMessage"]
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0]["listened"], "yes")
        self.assertEqual(sent[0]["message_num"], "3")

    def test_mark_bad_num_rejected(self):
        code, _ = self.post("voicemail_mark", {
            "mailbox": DID, "message_num": "abc", "listened": True})
        self.assertEqual(code, 400)
        self.assertNotIn("markListenedVoicemailMessage", self.methods_called())

    def test_delete_all_requires_confirm_matching_mailbox(self):
        code, payload = self.post("voicemail_delete_all", {"mailbox": DID})
        self.assertEqual(code, 400)
        self.assertNotIn("delMessages", self.methods_called())
        code, payload = self.post("voicemail_delete_all",
                                  {"mailbox": DID, "confirm": DID})
        self.assertEqual(code, 200, payload)
        self.assertIn("delMessages", self.methods_called())


class TestRecordingsTransactions(AdminTestCase):
    def test_recordings_uses_sip_account_and_dates(self):
        self.responses["getCallRecordings"] = {
            "status": "success", "recordings": [], "recordsTotal": 0}
        code, payload = self.post("recordings")
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["result"]["recordings"], [])
        sent = [q for m, q in self.calls if m == "getCallRecordings"]
        self.assertEqual(sent[0]["account"], ENV["VOIPMS_SIP_ACCOUNT"])
        self.assertIn("date_from", sent[0])
        self.assertIn("date_to", sent[0])

    def test_transactions_sorted_desc(self):
        self.responses["getTransactionHistory"] = {
            "status": "success", "transactions": [
                {"date": "2026-11-01 00:00:00", "ammount": "-1.10"},
                {"date": "2026-12-10 14:13:43", "ammount": "-1.10"}]}
        code, payload = self.post("transactions", {"days": 90})
        self.assertEqual(code, 200, payload)
        dates = [r["date"] for r in payload["result"]["transactions"]]
        self.assertEqual(dates, sorted(dates, reverse=True))
        sent = [q for m, q in self.calls if m == "getTransactionHistory"]
        from datetime import timedelta
        now = admin.toronto_now()
        self.assertEqual(sent[0]["date_to"], now.strftime("%Y-%m-%d"))
        self.assertEqual(sent[0]["date_from"],
                         (now - timedelta(days=90)).strftime("%Y-%m-%d"))


class TestDirectory(AdminTestCase):
    def test_empty_states_normalized(self):
        self.responses.update({
            "getPhonebook": {"status": "no_phonebook"},
            "getIVRs": {"status": "no_ivr"},
            "getRingGroups": {"status": "no_ringgroup"},
            "getQueues": {"status": "no_queue"},
            "getTimeConditions": {"status": "no_timecondition"},
        })
        code, payload = self.post("directory")
        self.assertEqual(code, 200, payload)
        for name in ("phonebook", "ivrs", "ring_groups", "queues",
                     "time_conditions"):
            part = payload["result"][name]
            self.assertTrue(part["ok"], (name, part))
            self.assertEqual(part["rows"], [])
            self.assertEqual(part["count"], 0)

    def test_one_part_error_does_not_500(self):
        self.responses["getIVRs"] = {"status": "ip_not_enabled"}
        code, payload = self.post("directory")
        self.assertEqual(code, 200, payload)
        self.assertFalse(payload["result"]["ivrs"]["ok"])
        self.assertTrue(payload["result"]["queues"]["ok"])


class TestSnapshotParallel(AdminTestCase):
    def test_five_reads_run_concurrently(self):
        # Barrière à 5 parties : si les lectures redevenaient
        # séquentielles, la première attendrait seule et la barrière
        # casserait (BrokenBarrierError) au lieu de produire un snapshot.
        barrier = threading.Barrier(5)
        payloads = {
            "getBalance": {"status": "success",
                           "balance": {"current_balance": "1.5"}},
            "getDIDsInfo": {"status": "success", "dids": []},
            "getCDR": {"status": "success", "cdr": []},
            "getRegistrationStatus": {"status": "success",
                                      "registrations": []},
        }

        def fake_api(method, **params):
            barrier.wait(timeout=10)
            return payloads[method]

        def fake_history():
            barrier.wait(timeout=10)
            return None

        with mock.patch.object(admin, "api_call", side_effect=fake_api), \
                mock.patch.object(admin, "fetch_history",
                                  side_effect=fake_history):
            snap = admin.build_snapshot()
        self.assertEqual(snap["status"], "ok")
        self.assertEqual(snap["balance"], 1.5)
        self.assertNotIn("history", snap)

    def test_parallel_error_still_propagates(self):
        self.responses["getBalance"] = {"status": "ip_not_enabled"}
        with self.assertRaises(admin.VoipmsError) as ctx:
            admin.build_snapshot()
        self.assertEqual(ctx.exception.code, "ip_not_enabled")


class TestSnapshotStaleWhileRevalidate(AdminTestCase):
    def setUp(self):
        super().setUp()
        admin._SNAP_CACHE.update(at=0.0, payload=None)
        admin._SNAP_REFRESH.update(active=False)
        self.addCleanup(admin._SNAP_CACHE.update, at=0.0, payload=None)
        self.addCleanup(admin._SNAP_REFRESH.update, active=False)

    def _wait_for_cache(self, expected, timeout=5.0):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if admin._SNAP_CACHE["payload"] == expected:
                return True
            time.sleep(0.01)
        return False

    def test_fresh_under_60s_served_without_build(self):
        admin._SNAP_CACHE.update(at=time.time() - 30,
                                 payload={"status": "cached"})
        with mock.patch.object(admin, "build_snapshot",
                               side_effect=AssertionError("build inattendu")):
            self.assertEqual(admin.public_snapshot(), {"status": "cached"})

    def test_stale_served_immediately_and_refreshed_in_background(self):
        admin._SNAP_CACHE.update(at=time.time() - 120,
                                 payload={"status": "stale"})
        with mock.patch.object(admin, "build_snapshot",
                               return_value={"status": "fresh"}) as build:
            self.assertEqual(admin.public_snapshot(), {"status": "stale"})
            self.assertTrue(self._wait_for_cache({"status": "fresh"}))
            self.assertEqual(build.call_count, 1)

    def test_background_refresh_is_single_flight(self):
        admin._SNAP_CACHE.update(at=time.time() - 120,
                                 payload={"status": "stale"})
        release = threading.Event()
        calls = []

        def slow_build():
            calls.append(1)
            release.wait(timeout=10)
            return {"status": "fresh"}

        with mock.patch.object(admin, "build_snapshot",
                               side_effect=slow_build):
            self.assertEqual(admin.public_snapshot(), {"status": "stale"})
            self.assertEqual(admin.public_snapshot(), {"status": "stale"})
            deadline = time.monotonic() + 5
            while not calls and time.monotonic() < deadline:
                time.sleep(0.01)
            self.assertEqual(len(calls), 1)
            release.set()
            self.assertTrue(self._wait_for_cache({"status": "fresh"}))
            self.assertEqual(len(calls), 1)

    def test_older_than_300s_builds_synchronously(self):
        admin._SNAP_CACHE.update(at=time.time() - 400,
                                 payload={"status": "ancient"})
        with mock.patch.object(admin, "build_snapshot",
                               return_value={"status": "fresh"}) as build:
            self.assertEqual(admin.public_snapshot(), {"status": "fresh"})
            self.assertEqual(build.call_count, 1)

    def test_no_payload_builds_synchronously(self):
        with mock.patch.object(admin, "build_snapshot",
                               return_value={"status": "fresh"}):
            self.assertEqual(admin.public_snapshot(), {"status": "fresh"})


class TestSnapshotEdgeCacheHeaders(unittest.TestCase):
    def _handler(self):
        h = admin.handler.__new__(admin.handler)
        sent = {"headers": {}}
        h.send_response = lambda code: sent.update(code=code)
        h.send_header = lambda k, v: sent["headers"].__setitem__(k, v)
        h.end_headers = lambda: None
        h.wfile = io.BytesIO()
        return h, sent

    def _get(self, path, result):
        h, sent = self._handler()
        h.path = path
        h.headers = {}
        with mock.patch.object(admin, "handle_request", return_value=result):
            h.do_GET()
        return sent

    def test_snapshot_200_gets_edge_cache(self):
        sent = self._get("/api/admin?action=snapshot", (200, {"ok": True}))
        self.assertEqual(
            sent["headers"].get("Cache-Control"),
            "public, s-maxage=30, stale-while-revalidate=120")
        self.assertEqual(
            sent["headers"].get("Access-Control-Allow-Origin"), "*")

    def test_snapshot_error_stays_no_store(self):
        sent = self._get("/api/admin?action=snapshot",
                         (502, {"ok": False}))
        self.assertEqual(sent["headers"].get("Cache-Control"), "no-store")

    def test_plain_get_stays_no_store(self):
        sent = self._get("/api/admin", (200, {"ok": True}))
        self.assertEqual(sent["headers"].get("Cache-Control"), "no-store")

    def test_post_stays_no_store(self):
        h, sent = self._handler()
        h.headers = {"Content-Length": "2"}
        h.rfile = io.BytesIO(b"{}")
        with mock.patch.object(admin, "handle_request",
                               return_value=(200, {"ok": True})):
            h.do_POST()
        self.assertEqual(sent["headers"].get("Cache-Control"), "no-store")


class TestCalls(AdminTestCase):
    """Action calls : journal paginé et filtré côté serveur."""

    ROWS = [
        {"date": "2026-12-10 11:42:26", "callerid": "8195550100",
         "destination": DID, "description": "Inbound DID",
         "disposition": "NO ANSWER", "seconds": "0", "total": "0"},
        {"date": "2026-12-10 10:00:00", "callerid": DID,
         "destination": "8195550100", "description": "Outbound",
         "disposition": "ANSWERED", "seconds": "120", "total": "0.018"},
        {"date": "2026-12-09 09:00:00", "callerid": "4385550100",
         "destination": "5145550199", "description": "Outbound MTL",
         "disposition": "BUSY", "seconds": "0", "total": "0"},
        {"date": "2026-12-09 08:00:00", "callerid": "8195550100",
         "destination": DID, "description": "Inbound DID",
         "disposition": "FAILED", "seconds": "0", "total": "0"},
    ]

    def setUp(self):
        super().setUp()
        self.responses["getDIDsInfo"] = {"status": "success",
                                         "dids": [{"did": DID}]}
        self.responses["getCDR"] = {"status": "success",
                                    "cdr": list(self.ROWS)}

    def result(self, params=None):
        code, payload = self.post("calls", params or {})
        self.assertEqual(code, 200, payload)
        return payload["result"]

    def test_defaults_today_shape_and_sort(self):
        res = self.result()
        self.assertEqual(res["total"], 4)
        self.assertEqual(res["page"], 1)
        self.assertEqual(res["pageSize"], 20)
        self.assertEqual(res["pages"], 1)
        self.assertFalse(res["rangeCapped"])
        today = admin.toronto_today()
        self.assertEqual(res["from"], today)
        self.assertEqual(res["to"], today)
        dates = [i["date"] for i in res["items"]]
        self.assertEqual(dates, sorted(dates, reverse=True))
        self.assertEqual(
            set(res["items"][0]),
            {"date", "callerid", "destination", "description",
             "disposition", "durationSeconds", "total"})
        self.assertEqual(res["items"][1]["durationSeconds"], 120)
        self.assertEqual(res["items"][1]["total"], 0.018)
        sent = [q for m, q in self.calls if m == "getCDR"]
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0]["date_from"], today)
        self.assertEqual(sent[0]["date_to"], today)
        self.assertEqual(sent[0]["timezone"], "-5")
        self.assertEqual(sent[0]["answered"], "1")
        self.assertEqual(sent[0]["noanswer"], "1")
        self.assertEqual(sent[0]["busy"], "1")
        self.assertEqual(sent[0]["failed"], "1")

    def test_direction_filters_use_snapshot_criterion(self):
        # Entrant : description « In… » OU destination = un de nos DID.
        res = self.result({"direction": "in",
                           "from": "2026-12-09", "to": "2026-12-10"})
        self.assertEqual(res["total"], 2)
        self.assertEqual([i["disposition"] for i in res["items"]],
                         ["NO ANSWER", "FAILED"])
        res = self.result({"direction": "out",
                           "from": "2026-12-09", "to": "2026-12-10"})
        self.assertEqual(res["total"], 2)
        self.assertEqual([i["disposition"] for i in res["items"]],
                         ["ANSWERED", "BUSY"])

    def test_disposition_filters(self):
        base = {"from": "2026-12-09", "to": "2026-12-10"}
        for value, expected in (("answered", 1), ("noanswer", 1),
                                ("busy", 1), ("failed", 1)):
            res = self.result(dict(base, disposition=value))
            self.assertEqual(res["total"], expected, value)
        res = self.result(dict(base, disposition="answered"))
        self.assertEqual(res["items"][0]["callerid"], DID)

    def test_query_case_insensitive_substring(self):
        base = {"from": "2026-12-09", "to": "2026-12-10"}
        res = self.result(dict(base, query="inbound did"))
        self.assertEqual(res["total"], 2)
        res = self.result(dict(base, query="8195550100"))
        self.assertEqual(res["total"], 3)
        res = self.result(dict(base, query="OUTBOUND MTL"))
        self.assertEqual(res["total"], 1)
        res = self.result(dict(base, query="zzz-absent"))
        self.assertEqual(res["total"], 0)
        self.assertEqual(res["items"], [])

    def test_query_tolerant_digits_and_accents(self):
        # Chiffres espacés/ponctués : « 819 555 » doit trouver
        # 8195550100 (callerid des lignes 1 et 4, destination de la 2).
        base = {"from": "2026-12-09", "to": "2026-12-10"}
        res = self.result(dict(base, query="819 555"))
        self.assertEqual(res["total"], 3)
        res = self.result(dict(base, query="819-555-01"))
        self.assertEqual(res["total"], 3)
        # Le DID de test (5145550100) contient « 514555 » : on cible le
        # numéro complet de la ligne 3 pour isoler le repli chiffres.
        res = self.result(dict(base, query="(514) 555-0199"))
        self.assertEqual(res["total"], 1)
        # Accents pliés des deux côtés de la comparaison.
        self.responses["getCDR"] = {"status": "success", "cdr": [
            {"date": "2026-12-10 12:00:00", "callerid": "8195550100",
             "destination": DID, "description": "Appel Montréal",
             "disposition": "ANSWERED", "seconds": "30", "total": "0.01"},
        ]}
        # La plage 9-10 déc. est fermée : ses lignes sont cachées par
        # plage (30 j). Changer la fixture = nouvelle source : on vide
        # les caches perf, comme un redéploiement le ferait.
        admin._reset_perf_caches()
        res = self.result(dict(base, query="montreal"))
        self.assertEqual(res["total"], 1)
        res = self.result(dict(base, query="MONTRÉAL"))
        self.assertEqual(res["total"], 1)

    def test_pagination_and_bounds(self):
        base = {"from": "2026-12-09", "to": "2026-12-10", "pageSize": 2}
        res = self.result(dict(base, page=1))
        self.assertEqual(res["total"], 4)
        self.assertEqual(res["pages"], 2)
        self.assertEqual([i["date"] for i in res["items"]],
                         ["2026-12-10 11:42:26", "2026-12-10 10:00:00"])
        res = self.result(dict(base, page=2))
        self.assertEqual([i["date"] for i in res["items"]],
                         ["2026-12-09 09:00:00", "2026-12-09 08:00:00"])
        res = self.result(dict(base, page=3))
        self.assertEqual(res["items"], [])
        self.assertEqual(res["total"], 4)
        self.assertEqual(res["pages"], 2)
        self.assertEqual(res["page"], 3)

    def test_no_cdr_is_empty_not_error(self):
        self.responses["getCDR"] = {"status": "no_cdr"}
        res = self.result()
        self.assertEqual(res["total"], 0)
        self.assertEqual(res["items"], [])
        self.assertEqual(res["pages"], 0)

    def test_range_capped_at_31_days(self):
        res = self.result({"from": "2026-10-01", "to": "2026-12-10"})
        self.assertTrue(res["rangeCapped"])
        self.assertEqual(res["from"], "2026-10-01")
        self.assertEqual(res["to"], "2026-10-31")
        sent = [q for m, q in self.calls if m == "getCDR"]
        self.assertEqual(sent[0]["date_from"], "2026-10-01")
        self.assertEqual(sent[0]["date_to"], "2026-10-31")
        # Exactement 31 jours inclusifs : pas de plafond.
        res = self.result({"from": "2026-11-09", "to": "2026-12-09"})
        self.assertFalse(res["rangeCapped"])
        self.assertEqual(res["to"], "2026-12-09")

    def test_invalid_params_400_no_api_call(self):
        bad_params = [
            {"from": "2026-13-01"},
            {"from": "10/12/2026"},
            {"to": "pas-une-date"},
            {"from": "2026-12-10", "to": "2026-12-09"},
            {"pageSize": 0},
            {"pageSize": 101},
            {"pageSize": "abc"},
            {"page": 0},
            {"page": -2},
            {"direction": "sideways"},
            {"disposition": "weird"},
        ]
        for params in bad_params:
            self.calls.clear()
            code, payload = self.post("calls", params)
            self.assertEqual(code, 400, params)
            self.assertEqual(payload["error"], "invalid_params")
            self.assertTrue(payload["message"])
            self.assertEqual(self.calls, [], params)

    def test_requires_auth(self):
        code, _ = self.post("calls", {}, password="wrong")
        self.assertEqual(code, 401)
        self.assertEqual(self.calls, [])


class TestPublicCalls(AdminTestCase):
    """Action publique public_calls : appels filtrés SANS mot de passe.

    Même patron que « calls » (réutilise do_calls), mais la voie
    publique ne doit jamais exiger ni vérifier le mot de passe admin,
    et les actions d'administration restent fermées sans lui.
    """

    ROWS = TestCalls.ROWS

    def setUp(self):
        super().setUp()
        self.responses["getDIDsInfo"] = {"status": "success",
                                         "dids": [{"did": DID}]}
        self.responses["getCDR"] = {"status": "success",
                                    "cdr": list(self.ROWS)}

    def result(self, params=None, password=""):
        code, payload = self.post("public_calls", params or {},
                                  password=password)
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["action"], "public_calls")
        return payload["result"]

    def test_no_password_at_all(self):
        # Aucun en-tête de mot de passe : handle_request direct.
        body = json.dumps({"action": "public_calls", "params": {}}).encode()
        code, payload = admin.handle_request("POST", {}, body)
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["result"]["total"], 4)

    def test_wrong_password_ignored_not_rejected(self):
        res = self.result(password="n-importe-quoi")
        self.assertEqual(res["total"], 4)

    def test_totals_cover_full_filtered_set_not_page(self):
        res = self.result({"from": "2026-12-09", "to": "2026-12-10",
                           "pageSize": 2, "page": 1})
        self.assertEqual(res["total"], 4)
        self.assertEqual(len(res["items"]), 2)
        self.assertEqual(res["pages"], 2)
        # 120 secondes au total sur les 4 lignes, un seul coût non nul.
        self.assertEqual(res["totalMinutes"], 2.0)
        self.assertEqual(res["totalCost"], 0.018)
        res = self.result({"from": "2026-12-09", "to": "2026-12-10",
                           "disposition": "answered"})
        self.assertEqual(res["total"], 1)
        self.assertEqual(res["totalMinutes"], 2.0)
        self.assertEqual(res["totalCost"], 0.018)

    def test_period_windows(self):
        today = admin.toronto_today()
        res = self.result({"period": "today"})
        self.assertEqual((res["from"], res["to"]), (today, today))
        res = self.result({"period": "7d"})
        sent = [q for m, q in self.calls if m == "getCDR"][-1]
        self.assertEqual(sent["date_to"], today)
        self.assertEqual(res["to"], today)
        self.assertEqual(
            (admin.datetime.strptime(res["to"], "%Y-%m-%d")
             - admin.datetime.strptime(res["from"], "%Y-%m-%d")).days, 6)
        res = self.result({"period": "30d"})
        self.assertEqual(
            (admin.datetime.strptime(res["to"], "%Y-%m-%d")
             - admin.datetime.strptime(res["from"], "%Y-%m-%d")).days, 29)
        self.assertFalse(res["rangeCapped"])

    def test_period_invalid_400_no_api_call(self):
        self.calls.clear()
        code, payload = self.post("public_calls", {"period": "365d"},
                                  password="")
        self.assertEqual(code, 400)
        self.assertEqual(payload["error"], "invalid_params")
        self.assertEqual(self.calls, [])

    def test_pagination_bounds_validated_before_api(self):
        for params in ({"pageSize": 0}, {"pageSize": 101}, {"page": 0},
                       {"direction": "sideways"}):
            self.calls.clear()
            code, _ = self.post("public_calls", params, password="")
            self.assertEqual(code, 400, params)
            self.assertEqual(self.calls, [], params)

    def test_csv_public_capped_and_signalled(self):
        big = [dict(self.ROWS[1], date="2026-12-10 10:00:00",
                    callerid="819555%04d" % i) for i in range(5001)]
        self.responses["getCDR"] = {"status": "success", "cdr": big}
        res = self.result({"format": "csv"})
        self.assertEqual(res["total"], 5001)
        self.assertEqual(res["count"], 5000)
        self.assertTrue(res["truncated"])
        self.assertEqual(res["csv"].count("\n"), 5001)  # en-tête + 5000

    def test_admin_actions_stay_closed_without_password(self):
        for action in ("calls", "sms", "status", "set_routing"):
            code, _ = self.post(action, {}, password="")
            self.assertEqual(code, 401, action)
        self.assertEqual(self.calls, [])


class TestSmsFiltered(AdminTestCase):
    """Action sms : historique SMS filtré/paginé côté serveur (Lot B)."""

    ROWS = [
        {"id": "1", "date": "2026-12-10 19:10:59", "type": "0",
         "did": DID, "contact": "8195550100", "message": "Code 482910"},
        {"id": "2", "date": "2026-12-09 08:00:00", "type": "1",
         "did": DID, "contact": "4385550100", "message": "Merci pour tout"},
        {"id": "3", "date": "2026-12-01 10:00:00", "type": "0",
         "did": DID, "contact": "8195550100", "message": "code de retour"},
    ]

    def setUp(self):
        super().setUp()
        self.responses["getSMS"] = {"status": "success",
                                    "sms": list(self.ROWS)}

    def result(self, params=None):
        code, payload = self.post(
            "sms", {"did": DID} if params is None else params)
        self.assertEqual(code, 200, payload)
        return payload["result"]

    def test_shape_sort_and_defaults(self):
        res = self.result()
        self.assertEqual(res["total"], 3)
        self.assertEqual(res["count"], 3)
        self.assertEqual(res["page"], 1)
        self.assertEqual(res["pageSize"], 20)
        self.assertEqual(res["pages"], 1)
        self.assertFalse(res["truncated"])
        self.assertEqual([r["id"] for r in res["sms"]], ["1", "2", "3"])
        sent = [q for m, q in self.calls if m == "getSMS"]
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0]["did"], DID)

    def test_query_case_insensitive_message_and_contact(self):
        res = self.result({"did": DID, "query": "CODE"})
        self.assertEqual([r["id"] for r in res["sms"]], ["1", "3"])
        res = self.result({"did": DID, "query": "4385550100"})
        self.assertEqual([r["id"] for r in res["sms"]], ["2"])
        res = self.result({"did": DID, "query": "absent"})
        self.assertEqual(res["total"], 0)
        self.assertEqual(res["sms"], [])

    def test_query_tolerant_digits_and_accents(self):
        # « 819 555 » trouve le contact 8195550100 (lignes 1 et 3).
        res = self.result({"did": DID, "query": "819 555"})
        self.assertEqual([r["id"] for r in res["sms"]], ["1", "3"])
        res = self.result({"did": DID, "query": "819-555-0100"})
        self.assertEqual([r["id"] for r in res["sms"]], ["1", "3"])
        # Accents pliés : « reunion » trouve « Réunion ».
        self.responses["getSMS"] = {"status": "success", "sms": [
            {"id": "9", "date": "2026-12-10 09:00:00", "type": "0",
             "did": DID, "contact": "4385550100",
             "message": "Réunion déplacée à demain"},
        ]}
        res = self.result({"did": DID, "query": "reunion"})
        self.assertEqual([r["id"] for r in res["sms"]], ["9"])
        res = self.result({"did": DID, "query": "RÉUNION"})
        self.assertEqual([r["id"] for r in res["sms"]], ["9"])

    def test_pagination(self):
        res = self.result({"did": DID, "pageSize": 2, "page": 2})
        self.assertEqual(res["pages"], 2)
        self.assertEqual([r["id"] for r in res["sms"]], ["3"])

    def test_days_bounded(self):
        code, _ = self.post("sms", {"did": DID, "days": 91})
        self.assertEqual(code, 400)
        self.assertEqual(self.calls, [])
        code, _ = self.post("sms", {"did": DID, "days": 0})
        self.assertEqual(code, 400)
        res = self.result({"did": DID, "days": 7})
        self.assertEqual(res["total"], 3)

    def test_all_dids_merged(self):
        self.responses["getDIDsInfo"] = {"status": "success", "dids": [
            {"did": DID}, {"did": "4385550100"}]}
        self.responses["getSMS"] = lambda q: {
            "status": "success",
            "sms": [dict(self.ROWS[0], did=q["did"])]}
        res = self.result({})
        self.assertEqual(res["total"], 2)
        self.assertEqual({r["did"] for r in res["sms"]},
                         {DID, "4385550100"})

    def test_no_sms_is_empty(self):
        self.responses["getSMS"] = {"status": "no_sms"}
        res = self.result()
        self.assertEqual(res["total"], 0)
        self.assertEqual(res["sms"], [])

    def test_bad_params_400_no_api_call(self):
        for params in ({"did": "123"}, {"page": 0}, {"pageSize": 101},
                       {"pageSize": "abc"}):
            self.calls.clear()
            code, payload = self.post("sms", params)
            self.assertEqual(code, 400, params)
            self.assertEqual(payload["error"], "invalid_params")
            self.assertEqual(self.calls, [], params)

    def test_requires_auth(self):
        code, _ = self.post("sms", {"did": DID}, password="mauvais")
        self.assertEqual(code, 401)
        self.assertEqual(self.calls, [])


class TestCallsCsvExport(AdminTestCase):
    """Action calls avec format=csv : export complet filtré (Lot B)."""

    ROWS = TestCalls.ROWS

    def setUp(self):
        super().setUp()
        self.responses["getDIDsInfo"] = {"status": "success",
                                         "dids": [{"did": DID}]}
        self.responses["getCDR"] = {"status": "success",
                                    "cdr": list(self.ROWS)}

    def result(self, params=None):
        base = {"from": "2026-12-09", "to": "2026-12-10",
                "format": "csv"}
        base.update(params or {})
        code, payload = self.post("calls", base)
        self.assertEqual(code, 200, payload)
        return payload["result"]

    def test_csv_all_filtered_rows_not_just_page(self):
        res = self.result({"pageSize": 1, "page": 1})
        self.assertEqual(res["total"], 4)
        self.assertEqual(res["count"], 4)
        self.assertFalse(res["truncated"])
        lines = res["csv"].splitlines()
        self.assertEqual(len(lines), 5)  # en-tête + 4 appels
        self.assertEqual(
            lines[0],
            "date,direction,callerid,destination,description,"
            "disposition,durationSeconds,total")
        self.assertIn("entrant", lines[1])   # NO ANSWER vers notre DID
        self.assertIn("sortant", lines[2])   # ANSWERED sortant

    def test_csv_respects_filters(self):
        res = self.result({"direction": "in"})
        self.assertEqual(res["total"], 2)
        self.assertEqual(len(res["csv"].splitlines()), 3)
        res = self.result({"query": "outbound mtl"})
        self.assertEqual(res["total"], 1)

    def test_csv_escaping(self):
        rows = [dict(self.ROWS[1], description='Test, "guillemets"\nligne')]
        self.responses["getCDR"] = {"status": "success", "cdr": rows}
        res = self.result()
        import csv as csv_mod
        import io as io_mod
        parsed = list(csv_mod.reader(io_mod.StringIO(res["csv"])))
        self.assertEqual(parsed[1][4], 'Test, "guillemets"\nligne')
        self.assertEqual(parsed[1][1], "sortant")

    def test_csv_cap_signaled(self):
        many = [dict(self.ROWS[1], date="2026-12-10 10:%02d:00" % (i % 60),
                     callerid="819555%04d" % i)
                for i in range(admin.CALLS_EXPORT_MAX_ROWS + 5)]
        self.responses["getCDR"] = {"status": "success", "cdr": many}
        res = self.result()
        self.assertEqual(res["total"], admin.CALLS_EXPORT_MAX_ROWS + 5)
        self.assertEqual(res["count"], admin.CALLS_EXPORT_MAX_ROWS)
        self.assertTrue(res["truncated"])
        self.assertEqual(len(res["csv"].splitlines()),
                         admin.CALLS_EXPORT_MAX_ROWS + 1)

    def test_csv_range_capped_31_days(self):
        res = self.result({"from": "2026-10-01", "to": "2026-12-10"})
        self.assertTrue(res["rangeCapped"])
        self.assertEqual(res["to"], "2026-10-31")

    def test_bad_format_400_no_api_call(self):
        code, payload = self.post("calls", {"format": "xml"})
        self.assertEqual(code, 400)
        self.assertEqual(payload["error"], "invalid_params")
        self.assertEqual(self.calls, [])


class TestDidCache(AdminTestCase):
    """Cache DID partagé (Phase 1 perf) : getDIDsInfo coûte ~6 s chez
    VoIP.ms; calls/public_calls/sms ne doivent le payer qu'une fois
    par TTL de 600 s, et un échec de rafraîchissement sert la dernière
    liste connue plutôt que de faire échouer la vue."""

    def setUp(self):
        super().setUp()
        self.responses["getDIDsInfo"] = {
            "status": "success", "dids": [{"did": DID}]}
        self.responses["getCDR"] = {
            "status": "success", "cdr": list(TestCalls.ROWS)}
        self.responses["getSMS"] = {"status": "no_sms"}

    def did_fetches(self):
        return len([m for m, _ in self.calls if m == "getDIDsInfo"])

    def test_calls_and_sms_share_one_fetch(self):
        code, _ = self.post("calls", {})
        self.assertEqual(code, 200)
        code, _ = self.post("public_calls", {"period": "7d"})
        self.assertEqual(code, 200)
        code, _ = self.post("sms", {})
        self.assertEqual(code, 200)
        code, _ = self.post("sms_history", {})
        self.assertEqual(code, 200)
        self.assertEqual(self.did_fetches(), 1)

    def test_fresh_cache_hit_skips_api(self):
        admin.get_dids_info()
        self.assertEqual(self.did_fetches(), 1)
        admin.get_dids_info()
        self.assertEqual(self.did_fetches(), 1)
        self.assertIsNotNone(admin.dids_cache_age())

    def test_expired_cache_refetches(self):
        admin.get_dids_info()
        admin._DID_CACHE.update(at=time.time() - admin.DID_CACHE_TTL - 1)
        self.responses["getDIDsInfo"] = {
            "status": "success",
            "dids": [{"did": DID}, {"did": "4385550100"}]}
        info = admin.get_dids_info()
        self.assertEqual(self.did_fetches(), 2)
        self.assertEqual(len(info["dids"]), 2)

    def test_stale_list_served_when_refresh_fails(self):
        code, payload = self.post("calls", {"direction": "in"})
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["result"]["total"], 2)
        admin._DID_CACHE.update(at=time.time() - admin.DID_CACHE_TTL - 1)
        self.responses["getDIDsInfo"] = {"status": "ip_not_enabled"}
        self.calls.clear()
        code, payload = self.post(
            "calls", {"direction": "in", "from": "2026-12-09",
                      "to": "2026-12-10"})
        self.assertEqual(code, 200, payload)
        # La classification entrant repose toujours sur le DID caché.
        self.assertEqual(payload["result"]["total"], 2)

    def test_error_propagates_without_any_cache(self):
        self.responses["getDIDsInfo"] = {"status": "ip_not_enabled"}
        code, payload = self.post("calls", {})
        self.assertEqual(code, 502)
        self.assertEqual(payload["error"], "ip_not_enabled")

    def test_set_sms_still_rereads_uncached(self):
        # current_sms_delivery relit volontairement l'état frais avant
        # une écriture : le cache ne doit pas court-circuiter cette
        # relecture (les lignes DID de test sont incomplètes pour
        # set_sms, on vérifie seulement que getDIDsInfo est rappelé).
        admin.get_dids_info()
        self.assertEqual(self.did_fetches(), 1)
        with self.assertRaises(admin.SmsDeliveryStateUnknown):
            admin.current_sms_delivery(DID)
        self.assertEqual(self.did_fetches(), 2)


class TestCallsCache(AdminTestCase):
    """Cache 15 s des réponses calls/public_calls (Phase 1 perf) :
    une répétition à paramètres identiques (pagination, retour
    d'onglet) ne doit pas repayer l'appel VoIP.ms (~1-15 s mesurés);
    des paramètres différents ou un cache expiré refont l'appel."""

    def setUp(self):
        super().setUp()
        self.responses["getDIDsInfo"] = {
            "status": "success", "dids": [{"did": DID}]}
        self.responses["getCDR"] = {
            "status": "success", "cdr": list(TestCalls.ROWS)}

    def cdr_fetches(self):
        return len([m for m, _ in self.calls if m == "getCDR"])

    def age_entries(self, seconds):
        for entry in admin._CALLS_CACHE.values():
            entry["at"] -= seconds

    def test_repeat_within_ttl_served_from_cache(self):
        code, first = self.post("calls", {})
        self.assertEqual(code, 200, first)
        self.assertNotIn("cacheAgeSeconds", first["result"])
        code, second = self.post("calls", {})
        self.assertEqual(code, 200, second)
        self.assertEqual(self.cdr_fetches(), 1)
        self.assertEqual(second["result"]["total"],
                         first["result"]["total"])
        self.assertGreaterEqual(second["result"]["cacheAgeSeconds"], 0)

    def test_public_and_admin_share_cache(self):
        code, _ = self.post("public_calls", {}, password="")
        self.assertEqual(code, 200)
        code, payload = self.post("calls", {})
        self.assertEqual(code, 200, payload)
        self.assertEqual(self.cdr_fetches(), 1)
        self.assertIn("cacheAgeSeconds", payload["result"])

    def test_different_params_miss(self):
        self.post("calls", {})
        self.post("calls", {"direction": "in"})
        self.post("calls", {"page": 2})
        self.assertEqual(self.cdr_fetches(), 3)

    def test_expired_entry_refetched(self):
        code, payload = self.post("calls", {})
        self.assertEqual(payload["result"]["total"], 4)
        self.age_entries(admin.CALLS_CACHE_TTL + 1)
        self.responses["getCDR"] = {"status": "no_cdr"}
        code, payload = self.post("calls", {})
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["result"]["total"], 0)
        self.assertEqual(self.cdr_fetches(), 2)
        self.assertNotIn("cacheAgeSeconds", payload["result"])


class TestCallsFallback(AdminTestCase):
    """Repli honnête calls/public_calls (Phase 1 perf) : si VoIP.ms
    échoue alors qu'une réponse connue existe pour les mêmes
    paramètres, la servir marquée stale avec son âge; sinon l'erreur
    remonte comme avant. Un paramètre invalide reste un 400."""

    def setUp(self):
        super().setUp()
        self.responses["getDIDsInfo"] = {
            "status": "success", "dids": [{"did": DID}]}
        self.responses["getCDR"] = {
            "status": "success", "cdr": list(TestCalls.ROWS)}

    def age_entries(self, seconds):
        for entry in admin._CALLS_CACHE.values():
            entry["at"] -= seconds

    def test_stale_served_on_voipms_error(self):
        code, first = self.post("public_calls", {"period": "30d"},
                                password="")
        self.assertEqual(code, 200, first)
        # expiré pour le TTL de fraîcheur, frais pour le repli (1 h)
        self.age_entries(admin.CALLS_CACHE_TTL + 30)
        self.responses["getCDR"] = {"status": "ip_not_enabled"}
        code, payload = self.post("public_calls", {"period": "30d"},
                                  password="")
        self.assertEqual(code, 200, payload)
        result = payload["result"]
        self.assertTrue(result["stale"])
        self.assertEqual(result["staleReason"], "ip_not_enabled")
        self.assertGreaterEqual(result["cacheAgeSeconds"],
                                admin.CALLS_CACHE_TTL)
        self.assertEqual(result["total"], first["result"]["total"])
        self.assertEqual(result["totalCost"], first["result"]["totalCost"])

    def test_stale_served_on_timeout_error(self):
        code, _ = self.post("calls", {})
        self.assertEqual(code, 200)
        self.age_entries(admin.CALLS_CACHE_TTL + 1)
        self.responses["getCDR"] = {"status": "success", "cdr": []}
        with mock.patch.object(
                admin, "call_cdr",
                side_effect=TimeoutError("temps dépassé")):
            code, payload = self.post("calls", {})
        self.assertEqual(code, 200, payload)
        self.assertTrue(payload["result"]["stale"])
        self.assertEqual(payload["result"]["staleReason"], "TimeoutError")

    def test_error_without_cache_stays_502(self):
        self.responses["getCDR"] = {"status": "ip_not_enabled"}
        code, payload = self.post("calls", {})
        self.assertEqual(code, 502)
        self.assertEqual(payload["error"], "ip_not_enabled")

    def test_ancient_entry_not_served(self):
        code, _ = self.post("calls", {})
        self.assertEqual(code, 200)
        self.age_entries(admin.CALLS_CACHE_FALLBACK_MAX_AGE + 1)
        self.responses["getCDR"] = {"status": "ip_not_enabled"}
        code, payload = self.post("calls", {})
        self.assertEqual(code, 502)
        self.assertEqual(payload["error"], "ip_not_enabled")

    def test_bad_params_never_falls_back(self):
        code, _ = self.post("calls", {})
        self.assertEqual(code, 200)
        self.age_entries(60)
        self.responses["getCDR"] = {"status": "ip_not_enabled"}
        self.calls.clear()
        code, payload = self.post("calls", {"direction": "sideways"})
        self.assertEqual(code, 400)
        self.assertEqual(payload["error"], "invalid_params")
        self.assertEqual(self.calls, [])


class TestSnapshotDidCache(AdminTestCase):
    """Le snapshot lit la liste DID via le cache partagé (Phase 1
    perf) : reconstructions moins chères pour le réchauffement, et
    une panne getDIDsInfo ne tue pas le snapshot si une liste connue
    existe."""

    def setUp(self):
        super().setUp()
        self.responses["getBalance"] = {
            "status": "success", "balance": {"current_balance": "9.5"}}
        self.responses["getDIDsInfo"] = {
            "status": "success", "dids": [{"did": DID}]}
        self.responses["getCDR"] = {"status": "success", "cdr": []}
        self.responses["getRegistrationStatus"] = {
            "status": "success", "registrations": []}

    def did_fetches(self):
        return len([m for m, _ in self.calls if m == "getDIDsInfo"])

    def test_snapshot_reuses_cached_dids(self):
        snap = admin.build_snapshot()
        self.assertEqual([d["number"] for d in snap["dids"]], [DID])
        self.assertEqual(self.did_fetches(), 1)
        snap = admin.build_snapshot()
        self.assertEqual([d["number"] for d in snap["dids"]], [DID])
        self.assertEqual(self.did_fetches(), 1)

    def test_snapshot_survives_did_failure_with_stale_list(self):
        admin.get_dids_info()
        admin._DID_CACHE.update(at=time.time() - admin.DID_CACHE_TTL - 1)
        self.responses["getDIDsInfo"] = {"status": "ip_not_enabled"}
        snap = admin.build_snapshot()
        self.assertEqual(snap["status"], "ok")
        self.assertEqual([d["number"] for d in snap["dids"]], [DID])


class TestAwsRanges(AdminTestCase):
    """Plages AWS officielles via ip_status?ranges (Phase 1 UX) :
    source de vérité = ip-ranges.json d'AWS, filtré EC2 + us-east-1
    + IPv4 seulement, agrégé, caché 12 h, repli signalé awsStale."""

    AWS_DOC = {
        "syncToken": "1765500000",
        "createDate": "2026-12-11-08-24-07",
        "prefixes": [
            {"ip_prefix": "203.0.112.0/24", "region": "us-east-1",
             "service": "EC2"},
            {"ip_prefix": "203.0.113.0/24", "region": "us-east-1",
             "service": "EC2"},
            {"ip_prefix": "198.51.100.0/24", "region": "us-east-1",
             "service": "S3"},
            {"ip_prefix": "192.0.2.0/24", "region": "us-west-2",
             "service": "EC2"},
            {"ip_prefix": "192.0.2.128/25", "region": "us-east-1",
             "service": "EC2"},
        ],
        "ipv6_prefixes": [
            {"ipv6_prefix": "2600:1f18::/33", "region": "us-east-1",
             "service": "EC2"},
        ],
    }

    def setUp(self):
        super().setUp()
        self.responses["getIP"] = {"status": "success",
                                   "ip": "203.0.113.10"}
        self.responses["getBalance"] = {
            "status": "success", "balance": {"current_balance": "9.5"}}

    def _urlopen_with_aws(self, doc):
        fallback = self._fake_urlopen

        def fake(req, timeout=None):
            if req.full_url.startswith(admin.AWS_RANGES_URL):
                return FakeResponse(doc)
            return fallback(req, timeout=timeout)

        return mock.patch("urllib.request.urlopen", side_effect=fake)

    def test_fetch_filters_ec2_us_east_1_ipv4_and_aggregates(self):
        with self._urlopen_with_aws(self.AWS_DOC):
            ranges, source = admin._fetch_aws_ranges()
        # Les deux /24 adjacents fusionnent en /23; S3, us-west-2 et
        # l'IPv6 sont exclus.
        self.assertEqual(ranges, ["192.0.2.128/25", "203.0.112.0/23"])
        self.assertIn("1765500000", source)
        self.assertIn("2026-12-11", source)

    def test_ip_status_ranges_contract(self):
        with mock.patch.object(
                admin, "_fetch_aws_ranges",
                return_value=(["203.0.113.0/23"],
                              "syncToken X, créé le Y")) as fetch:
            code, payload = self.post("ip_status", {"ranges": 1})
        self.assertEqual(code, 200, payload)
        self.assertEqual(fetch.call_count, 1)
        result = payload["result"]
        self.assertEqual(result["awsRanges"], ["203.0.113.0/23"])
        self.assertEqual(result["awsSource"], "syncToken X, créé le Y")
        self.assertFalse(result["awsStale"])
        # Le diagnostic d'origine reste présent.
        self.assertEqual(result["egressIp"], "203.0.113.10")
        self.assertTrue(result["allowed"])

    def test_cache_hit_no_refetch(self):
        with mock.patch.object(
                admin, "_fetch_aws_ranges",
                return_value=(["203.0.113.0/23"], "src")) as fetch:
            self.post("ip_status", {"ranges": 1})
            self.post("ip_status", {"ranges": 1})
        self.assertEqual(fetch.call_count, 1)

    def test_stale_served_when_fetch_fails(self):
        with mock.patch.object(
                admin, "_fetch_aws_ranges",
                return_value=(["203.0.113.0/23"], "src")):
            self.post("ip_status", {"ranges": 1})
        admin._AWS_CACHE.update(at=time.time() - admin.AWS_RANGES_TTL - 1)
        with mock.patch.object(
                admin, "_fetch_aws_ranges",
                side_effect=OSError("réseau coupé")):
            code, payload = self.post("ip_status", {"ranges": 1})
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["result"]["awsRanges"],
                         ["203.0.113.0/23"])
        self.assertTrue(payload["result"]["awsStale"])

    def test_fetch_failure_without_cache_omits_ranges(self):
        with mock.patch.object(
                admin, "_fetch_aws_ranges",
                side_effect=OSError("réseau coupé")):
            code, payload = self.post("ip_status", {"ranges": 1})
        self.assertEqual(code, 200, payload)
        self.assertNotIn("awsRanges", payload["result"])
        self.assertIn("awsError", payload["result"])
        self.assertEqual(payload["result"]["egressIp"], "203.0.113.10")

    def test_no_ranges_param_no_fetch(self):
        with mock.patch.object(
                admin, "_fetch_aws_ranges",
                side_effect=AssertionError("fetch inattendu")):
            code, payload = self.post("ip_status", {})
        self.assertEqual(code, 200, payload)
        self.assertNotIn("awsRanges", payload["result"])


class TestPublicSmsMeta(AdminTestCase):
    """Action publique public_sms_meta (Phase 2) : compteurs SMS 30 j
    SANS mot de passe, pour le mode client du lien public. Garantie
    centrale : aucun corps de message, aucun numéro de correspondant
    ne peut se retrouver dans la réponse — les données fictives ici
    contiennent un corps et un contact bien reconnaissables, et les
    tests vérifient leur absence partout dans le payload."""

    DID2 = "4385550100"
    SECRET_BODY = "Code secret 482910 ne me cite pas"
    SECRET_CONTACT = "8195559999"

    def setUp(self):
        super().setUp()
        self.responses["getDIDsInfo"] = {"status": "success", "dids": [
            {"did": DID}, {"did": self.DID2}]}
        rows_did1 = [
            {"id": "1", "date": "2026-12-10 19:10:59", "type": "0",
             "did": DID, "contact": self.SECRET_CONTACT,
             "message": self.SECRET_BODY},
            {"id": "2", "date": "2026-12-09 08:00:00", "type": "1",
             "did": DID, "contact": self.SECRET_CONTACT,
             "message": self.SECRET_BODY},
            {"id": "3", "date": "2026-12-01 10:00:00", "type": "0",
             "did": DID, "contact": self.SECRET_CONTACT,
             "message": self.SECRET_BODY},
        ]
        rows_did2 = [
            {"id": "4", "date": "2026-12-11 09:00:00", "type": "1",
             "did": self.DID2, "contact": self.SECRET_CONTACT,
             "message": self.SECRET_BODY},
        ]
        self.responses["getSMS"] = lambda q: {
            "status": "success",
            "sms": rows_did1 if q["did"] == DID else rows_did2}

    def result(self, password=""):
        code, payload = self.post("public_sms_meta", {}, password=password)
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["action"], "public_sms_meta")
        return payload["result"]

    def test_no_password_at_all(self):
        body = json.dumps({"action": "public_sms_meta",
                           "params": {}}).encode()
        code, payload = admin.handle_request("POST", {}, body)
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["result"]["total"], 4)

    def test_counters_global_and_per_did(self):
        res = self.result()
        self.assertEqual(res["periodDays"], 30)
        self.assertEqual(res["total"], 4)
        self.assertEqual(res["inbound"], 2)
        self.assertEqual(res["outbound"], 2)
        self.assertEqual(res["lastSmsAt"], "2026-12-11 09:00:00")
        by_did = {row["did"]: row for row in res["byDid"]}
        self.assertEqual(set(by_did), {DID, self.DID2})
        self.assertEqual(by_did[DID]["inbound"], 2)
        self.assertEqual(by_did[DID]["outbound"], 1)
        self.assertEqual(by_did[DID]["total"], 3)
        self.assertEqual(by_did[DID]["lastSmsAt"], "2026-12-10 19:10:59")
        self.assertEqual(by_did[self.DID2]["inbound"], 0)
        self.assertEqual(by_did[self.DID2]["outbound"], 1)
        self.assertEqual(by_did[self.DID2]["lastSmsAt"],
                         "2026-12-11 09:00:00")
        # Fenêtre de 30 jours demandée à getSMS pour chaque DID.
        sent = [q for m, q in self.calls if m == "getSMS"]
        self.assertEqual(len(sent), 2)
        from datetime import timedelta
        now = admin.toronto_now()
        self.assertEqual(sent[0]["to"], now.strftime("%Y-%m-%d"))
        self.assertEqual(sent[0]["from"],
                         (now - timedelta(days=30)).strftime("%Y-%m-%d"))

    def test_no_content_no_correspondent_anywhere(self):
        code, payload = self.post("public_sms_meta", {}, password="")
        self.assertEqual(code, 200, payload)
        blob = json.dumps(payload)
        self.assertNotIn(self.SECRET_BODY, blob)
        self.assertNotIn("482910", blob)
        self.assertNotIn(self.SECRET_CONTACT, blob)

        def keys(node):
            if isinstance(node, dict):
                for k, v in node.items():
                    yield k
                    yield from keys(v)
            elif isinstance(node, list):
                for v in node:
                    yield from keys(v)

        found = set(keys(payload["result"]))
        self.assertEqual(
            found,
            {"periodDays", "from", "to", "total", "inbound", "outbound",
             "lastSmsAt", "byDid", "did"})
        self.assertNotIn("message", found)
        self.assertNotIn("contact", found)
        self.assertNotIn("sms", found)

    def test_cache_60s_avoids_refetch(self):
        self.result()
        fetches = len([m for m, _ in self.calls if m == "getSMS"])
        self.assertEqual(fetches, 2)
        res = self.result()
        self.assertIn("cacheAgeSeconds", res)
        self.assertEqual(len([m for m, _ in self.calls
                              if m == "getSMS"]), 2)
        # Après le TTL de 60 s, on relit pour vrai.
        admin._SMS_META_CACHE.update(
            at=time.time() - admin.SMS_META_TTL - 1)
        res = self.result()
        self.assertNotIn("cacheAgeSeconds", res)
        self.assertEqual(len([m for m, _ in self.calls
                              if m == "getSMS"]), 4)

    def test_no_sms_is_zeroed(self):
        self.responses["getSMS"] = {"status": "no_sms"}
        res = self.result()
        self.assertEqual(res["total"], 0)
        self.assertEqual(res["inbound"], 0)
        self.assertEqual(res["outbound"], 0)
        self.assertIsNone(res["lastSmsAt"])
        self.assertEqual(len(res["byDid"]), 2)
        self.assertIsNone(res["byDid"][0]["lastSmsAt"])

    def test_stale_fallback_on_voipms_error(self):
        first = self.result()
        admin._SMS_META_CACHE.update(
            at=time.time() - 120)  # expiré pour 60 s, frais pour le repli
        self.responses["getSMS"] = {"status": "ip_not_enabled"}
        res = self.result()
        self.assertTrue(res["stale"])
        self.assertEqual(res["staleReason"], "ip_not_enabled")
        self.assertGreaterEqual(res["cacheAgeSeconds"], 119)
        self.assertEqual(res["total"], first["total"])

    def test_error_without_cache_stays_502(self):
        self.responses["getSMS"] = {"status": "ip_not_enabled"}
        code, payload = self.post("public_sms_meta", {}, password="")
        self.assertEqual(code, 502)
        self.assertEqual(payload["error"], "ip_not_enabled")

    def test_ancient_entry_not_served(self):
        self.result()
        admin._SMS_META_CACHE.update(
            at=time.time() - admin.SMS_META_FALLBACK_MAX_AGE - 1)
        self.responses["getSMS"] = {"status": "ip_not_enabled"}
        code, payload = self.post("public_sms_meta", {}, password="")
        self.assertEqual(code, 502)
        self.assertEqual(payload["error"], "ip_not_enabled")


class TestSmsCsvExport(AdminTestCase):
    """Action sms avec format=csv (Phase 2) : export complet filtré,
    même enveloppe que l'export des appels, derrière le mot de passe."""

    ROWS = TestSmsFiltered.ROWS

    def setUp(self):
        super().setUp()
        self.responses["getSMS"] = {"status": "success",
                                    "sms": list(self.ROWS)}

    def result(self, params=None):
        base = {"did": DID, "format": "csv"}
        base.update(params or {})
        code, payload = self.post("sms", base)
        self.assertEqual(code, 200, payload)
        return payload["result"]

    def test_csv_headers_and_rows(self):
        res = self.result()
        self.assertEqual(res["total"], 3)
        self.assertEqual(res["count"], 3)
        self.assertFalse(res["truncated"])
        import csv as csv_mod
        import io as io_mod
        parsed = list(csv_mod.reader(io_mod.StringIO(res["csv"])))
        self.assertEqual(parsed[0],
                         ["date", "direction", "did", "contact", "message"])
        self.assertEqual(len(parsed), 4)  # en-tête + 3 SMS
        # Tri récent d'abord; type 0 = entrant, type 1 = sortant.
        self.assertEqual(parsed[1][0], "2026-12-10 19:10:59")
        self.assertEqual(parsed[1][1], "entrant")
        self.assertEqual(parsed[1][4], "Code 482910")
        self.assertEqual(parsed[2][1], "sortant")
        self.assertEqual(parsed[2][3], "4385550100")

    def test_csv_respects_query_and_days(self):
        res = self.result({"query": "CODE"})
        self.assertEqual(res["total"], 2)
        self.assertEqual(res["csv"].count("\n"), 3)  # en-tête + 2
        sent = [q for m, q in self.calls if m == "getSMS"]
        self.assertEqual(sent[0]["did"], DID)
        res = self.result({"days": 7})
        self.assertEqual(res["total"], 3)
        sent = [q for m, q in self.calls if m == "getSMS"][-1]
        from datetime import timedelta
        now = admin.toronto_now()
        self.assertEqual(sent["from"],
                         (now - timedelta(days=7)).strftime("%Y-%m-%d"))

    def test_csv_cap_signaled(self):
        many = [dict(self.ROWS[0], id=str(i),
                     date="2026-12-10 10:%02d:00" % (i % 60),
                     message="message %d" % i)
                for i in range(admin.SMS_EXPORT_MAX_ROWS + 5)]
        self.responses["getSMS"] = {"status": "success", "sms": many}
        res = self.result()
        self.assertEqual(res["total"], admin.SMS_EXPORT_MAX_ROWS + 5)
        self.assertEqual(res["count"], admin.SMS_EXPORT_MAX_ROWS)
        self.assertTrue(res["truncated"])
        self.assertEqual(res["csv"].count("\n"),
                         admin.SMS_EXPORT_MAX_ROWS + 1)

    def test_csv_requires_auth(self):
        code, _ = self.post("sms", {"did": DID, "format": "csv"},
                            password="")
        self.assertEqual(code, 401)
        self.assertEqual(self.calls, [])

    def test_bad_format_400_no_api_call(self):
        code, payload = self.post("sms", {"did": DID, "format": "xml"})
        self.assertEqual(code, 400)
        self.assertEqual(payload["error"], "invalid_params")
        self.assertEqual(self.calls, [])

    def test_json_default_unchanged(self):
        code, payload = self.post("sms", {"did": DID})
        self.assertEqual(code, 200, payload)
        self.assertIn("sms", payload["result"])
        self.assertNotIn("csv", payload["result"])


class TestTransactionsCsvExport(AdminTestCase):
    """Action transactions avec format=csv (Phase 2) : export complet
    de la fenêtre (90 jours par défaut), plafond 5000 signalé."""

    def setUp(self):
        super().setUp()
        self.responses["getTransactionHistory"] = {
            "status": "success", "transactions": [
                {"date": "2026-11-01 00:00:00",
                 "description": "Monthly Fee", "ammount": "-1.10"},
                {"date": "2026-12-10 14:13:43",
                 "description": "DID order", "ammount": "-0.85"}]}

    def result(self, params=None):
        base = {"format": "csv"}
        base.update(params or {})
        code, payload = self.post("transactions", base)
        self.assertEqual(code, 200, payload)
        return payload["result"]

    def test_csv_headers_rows_and_window(self):
        res = self.result()
        self.assertEqual(res["total"], 2)
        self.assertEqual(res["count"], 2)
        self.assertFalse(res["truncated"])
        lines = res["csv"].splitlines()
        self.assertEqual(lines[0], "date,description,ammount")
        self.assertEqual(len(lines), 3)
        # Tri récent d'abord.
        self.assertTrue(lines[1].startswith("2026-12-10 14:13:43"))
        self.assertIn("-0.85", lines[1])
        sent = [q for m, q in self.calls
                if m == "getTransactionHistory"]
        from datetime import timedelta
        now = admin.toronto_now()
        self.assertEqual(sent[0]["date_to"], now.strftime("%Y-%m-%d"))
        self.assertEqual(sent[0]["date_from"],
                         (now - timedelta(days=90)).strftime("%Y-%m-%d"))

    def test_csv_cap_signaled(self):
        many = [{"date": "2026-12-10 10:%02d:00" % (i % 60),
                 "description": "Frais %d" % i, "ammount": "-0.01"}
                for i in range(admin.TRANSACTIONS_EXPORT_MAX_ROWS + 3)]
        self.responses["getTransactionHistory"] = {
            "status": "success", "transactions": many}
        res = self.result()
        self.assertEqual(res["total"],
                         admin.TRANSACTIONS_EXPORT_MAX_ROWS + 3)
        self.assertEqual(res["count"], admin.TRANSACTIONS_EXPORT_MAX_ROWS)
        self.assertTrue(res["truncated"])
        self.assertEqual(res["csv"].count("\n"),
                         admin.TRANSACTIONS_EXPORT_MAX_ROWS + 1)

    def test_csv_requires_auth(self):
        code, _ = self.post("transactions", {"format": "csv"},
                            password="")
        self.assertEqual(code, 401)
        self.assertEqual(self.calls, [])

    def test_bad_format_400_no_api_call(self):
        code, payload = self.post("transactions", {"format": "xml"})
        self.assertEqual(code, 400)
        self.assertEqual(payload["error"], "invalid_params")
        self.assertEqual(self.calls, [])

    def test_json_default_unchanged(self):
        code, payload = self.post("transactions", {"days": 90})
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["result"]["count"], 2)
        self.assertNotIn("csv", payload["result"])



class TestPublicActivity(AdminTestCase):
    """Action publique public_activity (Phase 3, proposition A) : fil
    unifié 7 jours appels + SMS, SANS mot de passe. Garanties : fusion
    triée antichronologique, statuts et causes en langage clair, et —
    comme public_sms_meta — aucun corps de SMS ni numéro de
    correspondant ne peut fuiter : les données fictives portent un
    corps et un contact bien reconnaissables, piégés partout."""

    DID2 = "4385550100"
    SECRET_BODY = "Code secret 731205 ne me cite pas"
    SECRET_CONTACT = "8195559999"

    CDR = [
        {"date": "2026-12-10 11:42:26", "callerid": "8195550100",
         "destination": DID, "description": "Inbound DID",
         "disposition": "NO ANSWER", "seconds": "0", "total": "0"},
        {"date": "2026-12-10 10:00:00", "callerid": DID,
         "destination": "8195550100", "description": "Outbound",
         "disposition": "ANSWERED", "seconds": "120", "total": "0.018"},
        {"date": "2026-12-09 09:00:00", "callerid": DID,
         "destination": "4385550100", "description": "Outbound MTL",
         "disposition": "BUSY", "seconds": "0", "total": "0"},
        {"date": "2026-12-09 08:00:00", "callerid": "8195550100",
         "destination": DID, "description": "Inbound DID",
         "disposition": "FAILED", "seconds": "0", "total": "0"},
    ]

    def setUp(self):
        super().setUp()
        self.responses["getDIDsInfo"] = {"status": "success", "dids": [
            {"did": DID}, {"did": self.DID2}]}
        self.responses["getCDR"] = {"status": "success",
                                    "cdr": list(self.CDR)}
        sms_did1 = [
            {"id": "1", "date": "2026-12-10 12:00:00", "type": "0",
             "did": DID, "contact": self.SECRET_CONTACT,
             "message": self.SECRET_BODY},
            {"id": "2", "date": "2026-12-08 07:30:00", "type": "1",
             "did": DID, "contact": self.SECRET_CONTACT,
             "message": self.SECRET_BODY},
        ]
        sms_did2 = [
            {"id": "3", "date": "2026-12-11 09:15:00", "type": "1",
             "did": self.DID2, "contact": self.SECRET_CONTACT,
             "message": self.SECRET_BODY},
        ]
        self.responses["getSMS"] = lambda q: {
            "status": "success",
            "sms": sms_did1 if q["did"] == DID else sms_did2}

    def result(self, password=""):
        code, payload = self.post("public_activity", {}, password=password)
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["action"], "public_activity")
        return payload["result"]

    def test_no_password_at_all(self):
        body = json.dumps({"action": "public_activity",
                           "params": {}}).encode()
        code, payload = admin.handle_request("POST", {}, body)
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["result"]["total"], 7)

    def test_merge_sorted_antichronological(self):
        res = self.result()
        self.assertEqual(res["periodDays"], 7)
        self.assertEqual(res["total"], 7)
        self.assertEqual(res["count"], 7)
        self.assertFalse(res["truncated"])
        dates = [e["date"] for e in res["events"]]
        self.assertEqual(dates, sorted(dates, reverse=True))
        kinds = [(e["date"], e["kind"]) for e in res["events"]]
        self.assertEqual(kinds[0], ("2026-12-11 09:15:00", "sms"))
        self.assertEqual(kinds[1], ("2026-12-10 12:00:00", "sms"))
        self.assertEqual(kinds[2], ("2026-12-10 11:42:26", "call"))
        self.assertEqual(kinds[-1], ("2026-12-08 07:30:00", "sms"))

    def test_window_is_seven_days(self):
        self.result()
        today = admin.toronto_today()
        from datetime import timedelta
        day_from = (admin.datetime.strptime(today, "%Y-%m-%d")
                    - timedelta(days=6)).strftime("%Y-%m-%d")
        cdr = [q for m, q in self.calls if m == "getCDR"]
        self.assertEqual(len(cdr), 1)
        self.assertEqual(cdr[0]["date_from"], day_from)
        self.assertEqual(cdr[0]["date_to"], today)
        sms = [q for m, q in self.calls if m == "getSMS"]
        self.assertEqual(len(sms), 2)
        for q in sms:
            self.assertEqual(q["from"], day_from)
            self.assertEqual(q["to"], today)

    def test_call_statuses_and_readable_causes(self):
        res = self.result()
        by_date = {e["date"]: e for e in res["events"]
                   if e["kind"] == "call"}
        answered = by_date["2026-12-10 10:00:00"]
        self.assertEqual(answered["status"], "answered")
        self.assertIsNone(answered["cause"])
        self.assertEqual(answered["direction"], "outbound")
        self.assertEqual(answered["durationSeconds"], 120)
        self.assertEqual(answered["total"], 0.018)
        missed = by_date["2026-12-10 11:42:26"]
        self.assertEqual(missed["status"], "missed")
        self.assertEqual(missed["cause"], "Pas de réponse")
        self.assertEqual(missed["direction"], "inbound")
        busy = by_date["2026-12-09 09:00:00"]
        self.assertEqual(busy["status"], "failed")
        self.assertEqual(busy["cause"], "Ligne occupée")
        failed = by_date["2026-12-09 08:00:00"]
        self.assertEqual(failed["status"], "failed")
        self.assertEqual(failed["cause"], "Échec de l'appel")
        # Jamais de code brut de disposition dans les événements.
        blob = json.dumps(res["events"])
        for raw in ("ANSWERED", "NO ANSWER", "BUSY", "FAILED"):
            self.assertNotIn(raw, blob)

    def test_sms_events_metadata_only(self):
        res = self.result()
        sms = [e for e in res["events"] if e["kind"] == "sms"]
        self.assertEqual(len(sms), 3)
        by_date = {e["date"]: e for e in sms}
        received = by_date["2026-12-10 12:00:00"]
        self.assertEqual(received["direction"], "inbound")
        self.assertEqual(received["status"], "received")
        self.assertEqual(received["did"], DID)
        self.assertIsNone(received["cause"])
        sent = by_date["2026-12-11 09:15:00"]
        self.assertEqual(sent["direction"], "outbound")
        self.assertEqual(sent["status"], "sent")
        self.assertEqual(sent["did"], self.DID2)
        for event in sms:
            self.assertEqual(
                set(event),
                {"kind", "date", "direction", "status", "cause", "did"})

    def test_no_sms_content_no_correspondent_anywhere(self):
        code, payload = self.post("public_activity", {}, password="")
        self.assertEqual(code, 200, payload)
        blob = json.dumps(payload)
        self.assertNotIn(self.SECRET_BODY, blob)
        self.assertNotIn("731205", blob)
        self.assertNotIn(self.SECRET_CONTACT, blob)
        self.assertNotIn("message", json.dumps(payload["result"]))

    def test_cap_500_signalled(self):
        big = [dict(self.CDR[1], date="2026-12-10 10:%02d:%02d" % (i // 60, i % 60),
                    callerid="819555%04d" % i) for i in range(600)]
        self.responses["getCDR"] = {"status": "success", "cdr": big}
        self.responses["getSMS"] = {"status": "no_sms"}
        res = self.result()
        self.assertEqual(res["total"], 600)
        self.assertEqual(res["count"], admin.ACTIVITY_MAX_EVENTS)
        self.assertEqual(len(res["events"]), admin.ACTIVITY_MAX_EVENTS)
        self.assertTrue(res["truncated"])

    def test_cache_60s_avoids_refetch(self):
        self.result()
        cdr_calls = len([m for m, _ in self.calls if m == "getCDR"])
        self.assertEqual(cdr_calls, 1)
        res = self.result()
        self.assertIn("cacheAgeSeconds", res)
        self.assertEqual(len([m for m, _ in self.calls
                              if m == "getCDR"]), 1)
        admin._ACTIVITY_CACHE.update(
            at=time.time() - admin.ACTIVITY_TTL - 1)
        res = self.result()
        self.assertNotIn("cacheAgeSeconds", res)
        self.assertEqual(len([m for m, _ in self.calls
                              if m == "getCDR"]), 2)

    def test_stale_fallback_on_voipms_error(self):
        first = self.result()
        admin._ACTIVITY_CACHE.update(at=time.time() - 120)
        self.responses["getCDR"] = {"status": "ip_not_enabled"}
        res = self.result()
        self.assertTrue(res["stale"])
        self.assertEqual(res["staleReason"], "ip_not_enabled")
        self.assertGreaterEqual(res["cacheAgeSeconds"], 119)
        self.assertEqual(res["total"], first["total"])

    def test_error_without_cache_stays_502(self):
        self.responses["getCDR"] = {"status": "ip_not_enabled"}
        code, payload = self.post("public_activity", {}, password="")
        self.assertEqual(code, 502)
        self.assertEqual(payload["error"], "ip_not_enabled")

    def test_ancient_entry_not_served(self):
        self.result()
        admin._ACTIVITY_CACHE.update(
            at=time.time() - admin.ACTIVITY_FALLBACK_MAX_AGE - 1)
        self.responses["getCDR"] = {"status": "ip_not_enabled"}
        code, payload = self.post("public_activity", {}, password="")
        self.assertEqual(code, 502)
        self.assertEqual(payload["error"], "ip_not_enabled")

    def test_empty_week_is_zeroed(self):
        self.responses["getCDR"] = {"status": "no_cdr"}
        self.responses["getSMS"] = {"status": "no_sms"}
        res = self.result()
        self.assertEqual(res["total"], 0)
        self.assertEqual(res["count"], 0)
        self.assertEqual(res["events"], [])
        self.assertFalse(res["truncated"])



class TestPublicHealthQc(AdminTestCase):
    """Action publique public_health_qc (Phase 3, proposition B) :
    santé qualité×coût par destination sur 30 jours, SANS mot de
    passe. Le croisement testé : le drapeau « watch » exige le taux
    d'échec ≥ 30 % ET un coût parmi les plus élevés — Vancouver échoue
    à 100 % mais coûte presque rien (pas de drapeau), Toronto coûte
    le plus cher mais ne rate rien (pas de drapeau), Montréal et les
    entrants cumulent les deux (drapeau)."""

    def setUp(self):
        super().setUp()

        def row(desc, disp, seconds, total, dest="4165550100"):
            return {"date": "2026-12-10 10:00:00", "callerid": DID,
                    "destination": dest, "description": desc,
                    "disposition": disp, "seconds": str(seconds),
                    "total": str(total)}

        rows = (
            [row("Outbound Toronto", "ANSWERED", 60, "0.01")
             for _ in range(5)]
            + [row("Outbound MTL", "ANSWERED", 120, "0.03"),
               row("Outbound MTL", "ANSWERED", 60, "0.01"),
               row("Outbound MTL", "NO ANSWER", 0, "0"),
               row("Outbound MTL", "FAILED", 0, "0"),
               row("Inbound DID", "ANSWERED", 30, "0.005", dest=DID)]
            + [row("Inbound DID", "FAILED", 0, "0.001", dest=DID)
               for _ in range(4)]
            + [row("Outbound Vancouver", "FAILED", 0, "0.0005"),
               row("Outbound Vancouver", "FAILED", 0, "0.0005"),
               row("Outbound Vancouver", "BUSY", 0, "0.0005")]
            + [row("", "ANSWERED", 60, "0.002", dest="8195550100")]
        )
        self.responses["getCDR"] = {"status": "success", "cdr": rows}

    def result(self, password=""):
        code, payload = self.post("public_health_qc", {},
                                  password=password)
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["action"], "public_health_qc")
        return payload["result"]

    def by_dest(self, res):
        return {d["destination"]: d for d in res["destinations"]}

    def test_no_password_at_all(self):
        body = json.dumps({"action": "public_health_qc",
                           "params": {}}).encode()
        code, payload = admin.handle_request("POST", {}, body)
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["result"]["count"], 5)

    def test_window_30_days_single_cdr_read(self):
        res = self.result()
        self.assertEqual(res["periodDays"], 30)
        # Une seule lecture, le CDR : aucun autre appel VoIP.ms.
        self.assertEqual(self.methods_called(), ["getCDR"])
        sent = self.calls[0][1]
        today = admin.toronto_today()
        from datetime import timedelta
        self.assertEqual(sent["date_to"], today)
        self.assertEqual(
            sent["date_from"],
            (admin.datetime.strptime(today, "%Y-%m-%d")
             - timedelta(days=29)).strftime("%Y-%m-%d"))
        self.assertEqual(res["from"], sent["date_from"])
        self.assertEqual(res["to"], today)

    def test_exact_aggregates(self):
        res = self.result()
        self.assertEqual(res["count"], 5)
        dests = self.by_dest(res)
        tor = dests["Outbound Toronto"]
        self.assertEqual(tor["calls"], 5)
        self.assertEqual(tor["answered"], 5)
        self.assertEqual(tor["failed"], 0)
        self.assertEqual(tor["failureRatePct"], 0.0)
        self.assertEqual(tor["minutes"], 5.0)
        self.assertEqual(tor["totalCost"], 0.05)
        self.assertEqual(tor["avgCostPerCall"], 0.01)
        mtl = dests["Outbound MTL"]
        self.assertEqual(mtl["calls"], 4)
        self.assertEqual(mtl["answered"], 2)
        self.assertEqual(mtl["failed"], 2)
        self.assertEqual(mtl["failureRatePct"], 50.0)
        self.assertEqual(mtl["minutes"], 3.0)
        self.assertEqual(mtl["totalCost"], 0.04)
        self.assertEqual(mtl["avgCostPerCall"], 0.01)
        inb = dests["Inbound DID"]
        self.assertEqual(inb["calls"], 5)
        self.assertEqual(inb["answered"], 1)
        self.assertEqual(inb["failed"], 4)
        self.assertEqual(inb["failureRatePct"], 80.0)
        self.assertEqual(inb["minutes"], 0.5)
        self.assertEqual(inb["totalCost"], 0.009)
        self.assertEqual(inb["avgCostPerCall"], 0.0018)
        van = dests["Outbound Vancouver"]
        self.assertEqual(van["calls"], 3)
        self.assertEqual(van["answered"], 0)
        # BUSY compte comme un échec, comme dans le snapshot.
        self.assertEqual(van["failed"], 3)
        self.assertEqual(van["failureRatePct"], 100.0)
        self.assertEqual(van["minutes"], 0.0)
        self.assertEqual(van["totalCost"], 0.0015)
        self.assertEqual(van["avgCostPerCall"], 0.0005)

    def test_description_fallback_to_number(self):
        dests = self.by_dest(self.result())
        fallback = dests["8195550100"]
        self.assertEqual(fallback["calls"], 1)
        self.assertEqual(fallback["totalCost"], 0.002)
        self.assertEqual(fallback["minutes"], 1.0)

    def test_sorted_by_cost_descending(self):
        res = self.result()
        costs = [d["totalCost"] for d in res["destinations"]]
        self.assertEqual(costs, sorted(costs, reverse=True))
        self.assertEqual(res["destinations"][0]["destination"],
                         "Outbound Toronto")

    def test_watch_needs_failure_and_cost(self):
        dests = self.by_dest(self.result())
        self.assertTrue(dests["Outbound MTL"]["watch"])
        self.assertTrue(dests["Inbound DID"]["watch"])
        # Coût nº 1 mais zéro échec : pas de drapeau.
        self.assertFalse(dests["Outbound Toronto"]["watch"])
        # 100 % d'échecs mais coût marginal (hors top 3) : pas de
        # drapeau — c'est tout le point du croisement.
        self.assertFalse(dests["Outbound Vancouver"]["watch"])
        self.assertFalse(dests["8195550100"]["watch"])

    def test_cache_5min_avoids_refetch(self):
        self.result()
        self.assertEqual(len(self.calls), 1)
        res = self.result()
        self.assertIn("cacheAgeSeconds", res)
        self.assertEqual(len(self.calls), 1)
        admin._HEALTH_QC_CACHE.update(
            at=time.time() - admin.HEALTH_QC_TTL - 1)
        res = self.result()
        self.assertNotIn("cacheAgeSeconds", res)
        self.assertEqual(len(self.calls), 2)

    def test_stale_fallback_on_voipms_error(self):
        first = self.result()
        admin._HEALTH_QC_CACHE.update(at=time.time() - 400)
        self.responses["getCDR"] = {"status": "ip_not_enabled"}
        res = self.result()
        self.assertTrue(res["stale"])
        self.assertEqual(res["staleReason"], "ip_not_enabled")
        self.assertGreaterEqual(res["cacheAgeSeconds"], 399)
        self.assertEqual(res["count"], first["count"])

    def test_error_without_cache_stays_502(self):
        self.responses["getCDR"] = {"status": "ip_not_enabled"}
        code, payload = self.post("public_health_qc", {}, password="")
        self.assertEqual(code, 502)
        self.assertEqual(payload["error"], "ip_not_enabled")

    def test_ancient_entry_not_served(self):
        self.result()
        admin._HEALTH_QC_CACHE.update(
            at=time.time() - admin.HEALTH_QC_FALLBACK_MAX_AGE - 1)
        self.responses["getCDR"] = {"status": "ip_not_enabled"}
        code, payload = self.post("public_health_qc", {}, password="")
        self.assertEqual(code, 502)
        self.assertEqual(payload["error"], "ip_not_enabled")

    def test_empty_month_is_zeroed(self):
        self.responses["getCDR"] = {"status": "no_cdr"}
        res = self.result()
        self.assertEqual(res["count"], 0)
        self.assertEqual(res["destinations"], [])


class TestPublicPhoneState(AdminTestCase):
    """Action publique public_phone_state (Phase 4) : état réel de la
    passerelle Siperb pour le module Téléphone, SANS mot de passe.
    Garantie centrale : le détail d'une connexion Siperb contient le
    MOT DE PASSE SIP en clair (bloc Registration) — la réponse est
    construite par liste blanche, et ce test plante un faux mot de
    passe SIP, un faux PAT, un faux jeton de session et un faux
    ProvisionToken dans les réponses simulées pour vérifier qu'AUCUN
    ne se retrouve nulle part dans le payload. _siperb_http est
    remplacé par un routeur fictif : aucun appel réel."""

    TRAP_PAT = "pat-siperb-PIEGE-456"
    TRAP_SESSION = "session-PIEGE-000"
    TRAP_SIP_PASSWORD = "mot-de-passe-sip-PIEGE-123"
    TRAP_PROVISION = "provision-PIEGE-789"
    CONTRACT_KEYS = {
        "configured", "connectionFound", "connectionEnabled",
        "registrar", "sbc", "sipAccount", "phoneOpen",
        "phoneExpiresAt", "phoneLatencyMs", "measuredAt",
    }

    def setUp(self):
        super().setUp()
        pat_patch = mock.patch.dict(
            os.environ, {"SIPERB_PAT": self.TRAP_PAT})
        pat_patch.start()
        self.addCleanup(pat_patch.stop)
        self.siperb_calls = []  # (method, path)
        self.siperb_error = None  # exception à lever partout si posée
        self.expires_delta = timedelta(minutes=5)  # téléphone ouvert
        self.connections = [{
            "ConnectionId": "c1", "Name": "VoIP.ms",
            "Type": "OutboundRegistration",
        }]
        http_patch = mock.patch.object(
            admin, "_siperb_http", side_effect=self._fake_siperb)
        http_patch.start()
        self.addCleanup(http_patch.stop)

    def _expires(self):
        moment = datetime.now(timezone.utc) + self.expires_delta
        return moment.strftime("%Y-%m-%dT%H:%M:%S.000Z")

    def _fake_siperb(self, method, path, pat=None, session_token=None):
        self.siperb_calls.append((method, path))
        if self.siperb_error is not None:
            raise self.siperb_error
        if method == "POST" and path == "/Login":
            self.assertEqual(pat, self.TRAP_PAT)
            return {"UserId": "u-test", "SessionToken": self.TRAP_SESSION}
        self.assertEqual(session_token, self.TRAP_SESSION)
        if path == "/Users/u-test/Devices":
            return [{
                "Description": "Room", "Platform": "webpage",
                "ProvisionToken": self.TRAP_PROVISION,
                "RegisterState": {
                    "Event": "CONTACT_INSERT", "Expires": self._expires()},
                "Latency": {"LatencyMilliseconds": "204"},
            }]
        if path == "/Users/u-test/Connections":
            return self.connections
        if path == "/Users/u-test/Connections/c1":
            return {
                "ConnectionId": "c1", "Name": "VoIP.ms",
                "Type": "OutboundRegistration", "Disabled": False,
                "Status": {"state": "UNKNOWN"},
                "Registration": {
                    "aor": "sip:589344_gwphone@ca.voip.ms",
                    "registrar": "sip:ca.voip.ms:5060;transport=udp",
                    "registrar_address": "ca.voip.ms",
                    "registrar_port": "5060",
                    "username": "589344_gwphone",
                    "password": self.TRAP_SIP_PASSWORD,
                    "transport_type": "udp",
                    "binding": ("sip:jeton@us-east-1-sbc-4.siperb.com"
                                ":5060;transport=udp"),
                    "disabled": False,
                },
                "SbcServer": {
                    "Host": "us-east-1-sbc-4.siperb.com",
                    "LiveIp": "203.0.113.10", "LocalIp": "172.30.7.70"},
                "OutboundCallConcurrency": 3,
            }
        raise AssertionError("chemin Siperb inattendu : " + path)

    def result(self, password=""):
        code, payload = self.post("public_phone_state", {},
                                  password=password)
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["action"], "public_phone_state")
        return payload["result"]

    def test_no_password_at_all(self):
        body = json.dumps({"action": "public_phone_state",
                           "params": {}}).encode()
        code, payload = admin.handle_request("POST", {}, body)
        self.assertEqual(code, 200, payload)
        self.assertTrue(payload["result"]["configured"])

    def test_not_configured_without_pat(self):
        with mock.patch.dict(os.environ, {"SIPERB_PAT": ""}):
            res = self.result()
        self.assertFalse(res["configured"])
        self.assertEqual(set(res), self.CONTRACT_KEYS)
        self.assertFalse(res["connectionFound"])
        self.assertIsNone(res["registrar"])
        self.assertEqual(self.siperb_calls, [],
                         "aucun appel Siperb sans PAT")

    def test_whitelist_fields_and_values(self):
        res = self.result()
        self.assertEqual(set(res), self.CONTRACT_KEYS)
        self.assertTrue(res["configured"])
        self.assertTrue(res["connectionFound"])
        self.assertTrue(res["connectionEnabled"])
        self.assertEqual(res["registrar"], "ca.voip.ms")
        self.assertEqual(res["sbc"], "us-east-1-sbc-4.siperb.com")
        self.assertEqual(res["sipAccount"], "589344_gwphone")
        self.assertTrue(res["phoneOpen"])
        self.assertEqual(res["phoneExpiresAt"], self._expires())
        self.assertEqual(res["phoneLatencyMs"], 204)

    def test_no_secret_anywhere(self):
        res = self.result()
        blob = json.dumps(res)
        for trap in (self.TRAP_SIP_PASSWORD, self.TRAP_PAT,
                     self.TRAP_SESSION, self.TRAP_PROVISION):
            self.assertNotIn(trap, blob)
        # Status.state (« UNKNOWN ») n'est pas un état affichable.
        self.assertNotIn("UNKNOWN", blob)
        # Ni le bloc Registration brut, ni ses champs hors liste.
        self.assertNotIn("Registration", blob)
        self.assertNotIn("aor", blob)
        self.assertNotIn("binding", blob)
        self.assertNotIn("LiveIp", blob)

    def test_phone_closed_when_expired(self):
        self.expires_delta = timedelta(minutes=-5)
        res = self.result()
        self.assertTrue(res["configured"])
        self.assertFalse(res["phoneOpen"],
                         "une expiration passée = téléphone web fermé")
        self.assertEqual(res["phoneExpiresAt"], self._expires())

    def test_connection_not_found(self):
        self.connections = []
        res = self.result()
        self.assertTrue(res["configured"])
        self.assertFalse(res["connectionFound"])
        self.assertFalse(res["connectionEnabled"])
        self.assertIsNone(res["registrar"])
        self.assertIsNone(res["sbc"])
        self.assertIsNone(res["sipAccount"])
        # Le téléphone web reste lu même sans connexion.
        self.assertTrue(res["phoneOpen"])

    def test_cache_then_stale_then_error(self):
        first = self.result()
        calls_after_first = len(self.siperb_calls)
        self.assertGreater(calls_after_first, 0)
        second = self.result()
        self.assertEqual(len(self.siperb_calls), calls_after_first,
                         "le cache 60 s doit éviter de nouveaux appels")
        self.assertIn("cacheAgeSeconds", second)
        self.assertEqual(second["registrar"], first["registrar"])
        # Cache âgé de 2 min, Siperb tombe : repli stale signalé.
        admin._PHONE_STATE_CACHE.update(at=time.time() - 120)
        self.siperb_error = admin.SiperbError("http_500")
        stale = self.result()
        self.assertTrue(stale["stale"])
        self.assertEqual(stale["staleReason"], "http_500")
        self.assertEqual(stale["registrar"], "ca.voip.ms")
        # Cache trop vieux (> 1 h) : l'erreur remonte, 502 honnête.
        admin._PHONE_STATE_CACHE.update(at=time.time() - 3700)
        code, payload = self.post("public_phone_state", {}, password="")
        self.assertEqual(code, 502, payload)
        self.assertFalse(payload["ok"])

    def test_login_failure_without_cache_is_502(self):
        self.siperb_error = admin.SiperbError("http_401")
        code, payload = self.post("public_phone_state", {}, password="")
        self.assertEqual(code, 502, payload)
        self.assertFalse(payload["ok"])
        self.assertNotIn(self.TRAP_PAT, json.dumps(payload))


class TestPhoneBootstrap(AdminTestCase):
    """Action ADMIN phone_bootstrap (Phase 4, adaptateur natif) :
    amorce du téléphone headless Siperb. Le serveur fait /Login
    avec le PAT et lit le provisioning de l'appareil Script ; le
    navigateur authentifié ne reçoit que {session, provisioning}.
    Garanties testées ici :
    - SANS mot de passe admin : 401, et aucun appel Siperb ;
    - le PAT et le Device Token ne paraissent JAMAIS dans la
      réponse, et aucun champ hors liste blanche ne traverse ;
    - le provisioning remis est celui de la jambe PROXY (son mot
      de passe est celui du navigateur → Siperb, pas celui de
      VoIP.ms) — c'est le but du contrat, il EST présent ;
    - un appareil en mode direct (WebSocket) est REFUSÉ : son
      provisioning porterait le vrai mot de passe du PBX.
    _siperb_http est remplacé par un routeur fictif : aucun appel
    réel."""

    TRAP_PAT = "pat-siperb-PIEGE-boot"
    TRAP_DEVICE = "device-token-PIEGE-boot"
    TRAP_SESSION = "session-PIEGE-boot"
    TRAP_JWT = "jwt-PIEGE-boot"
    PROXY_PW = "pw-jambe-proxy-fictif"
    TRAP_INTERNAL = "note-interne-PIEGE"

    def setUp(self):
        super().setUp()
        env_patch = mock.patch.dict(os.environ, {
            "SIPERB_PAT": self.TRAP_PAT,
            "SIPERB_DEVICE_TOKEN": self.TRAP_DEVICE,
        })
        env_patch.start()
        self.addCleanup(env_patch.stop)
        self.siperb_calls = []  # (method, path)
        self.device = self._script_device("Proxy")
        http_patch = mock.patch.object(
            admin, "_siperb_http", side_effect=self._fake_siperb)
        http_patch.start()
        self.addCleanup(http_patch.stop)

    def _script_device(self, mode):
        settings = {
            "SipWssServer": "us-east-1-sbc-4.siperb.com",
            "SipWebsocketPort": 443,
            "SipServerPath": "/ws",
            "SipUsername": "deviceuser",
            "SipPassword": self.PROXY_PW,
            "SipDomain": "siperb.com",
            "SipContact": "contact1",
            "profileName": "Jean-Martin",
            "RegistrationMode": mode,
            "SipJwt": self.TRAP_JWT,
            # Champs piégés HORS liste blanche : ne doivent jamais
            # traverser vers le navigateur.
            "UpstreamPassword": self.TRAP_INTERNAL,
            "InternalNote": self.TRAP_INTERNAL,
        }
        if mode != "Proxy":
            settings["SipWssServer"] = "pbx.example.com"
        return {"Platform": "script", "Settings_json": settings}

    def _fake_siperb(self, method, path, pat=None, **kwargs):
        self.siperb_calls.append((method, path))
        if method == "POST" and path == "/Login":
            self.assertEqual(pat, self.TRAP_PAT)
            return {"UserId": "u-test",
                    "SessionToken": self.TRAP_SESSION}
        self.assertEqual(kwargs.get("session_token"), self.TRAP_SESSION)
        expected = ("/Users/u-test/Devices/" + self.TRAP_DEVICE
                    + "/?password=yes&settings_json=yes")
        self.assertEqual(path, expected)
        return self.device

    def result(self):
        code, payload = self.post("phone_bootstrap", {})
        self.assertEqual(code, 200, payload)
        self.assertEqual(payload["action"], "phone_bootstrap")
        return payload["result"]

    def test_requires_admin_password(self):
        body = json.dumps({"action": "phone_bootstrap",
                           "params": {}}).encode()
        code, payload = admin.handle_request("POST", {}, body)
        self.assertEqual(code, 401, payload)
        code, payload = self.post("phone_bootstrap", {}, "mauvais")
        self.assertEqual(code, 401, payload)
        self.assertEqual(self.siperb_calls, [],
                         "aucun appel Siperb sans mot de passe admin")

    def test_happy_path_proxy_whitelist_and_traps(self):
        result = self.result()
        self.assertTrue(result["configured"])
        self.assertTrue(result["ready"])
        self.assertIsNone(result["problem"])
        self.assertEqual(result["session"],
                         {"userId": "u-test",
                          "sessionToken": self.TRAP_SESSION})
        prov = result["provisioning"]
        self.assertEqual(set(prov), set(admin.PHONE_BOOTSTRAP_FIELDS))
        self.assertEqual(prov["SipWssServer"],
                         "us-east-1-sbc-4.siperb.com")
        self.assertEqual(prov["RegistrationMode"], "Proxy")
        # Le mot de passe de la JAMBE PROXY est le but du contrat :
        # il est présent (c'est lui que le SDK utilise vers Siperb).
        self.assertEqual(prov["SipPassword"], self.PROXY_PW)
        blob = json.dumps(result)
        self.assertNotIn(self.TRAP_PAT, blob)
        self.assertNotIn(self.TRAP_DEVICE, blob)
        self.assertNotIn(self.TRAP_INTERNAL, blob)

    def test_not_configured_without_device_token(self):
        with mock.patch.dict(os.environ, {"SIPERB_DEVICE_TOKEN": ""}):
            result = self.result()
        self.assertFalse(result["configured"])
        self.assertFalse(result["ready"])
        self.assertEqual(result["problem"], "not_configured")
        self.assertTrue(result["patConfigured"])
        self.assertFalse(result["deviceConfigured"])
        self.assertIsNone(result["session"])
        self.assertEqual(self.siperb_calls, [],
                         "aucun appel Siperb quand il manque un jeton")

    def test_direct_mode_device_is_refused(self):
        self.device = self._script_device("WebSocket")
        result = self.result()
        self.assertTrue(result["configured"])
        self.assertFalse(result["ready"])
        self.assertEqual(result["problem"], "device_not_proxy")
        self.assertIsNone(result["provisioning"])
        self.assertIsNone(result["session"])
        blob = json.dumps(result)
        self.assertNotIn(self.PROXY_PW, blob)
        self.assertNotIn(self.TRAP_JWT, blob)

    def test_non_script_device_is_refused(self):
        self.device = {"Platform": "webpage", "Settings_json": {}}
        result = self.result()
        self.assertFalse(result["ready"])
        self.assertEqual(result["problem"], "device_not_script")
        self.assertIsNone(result["provisioning"])

    def test_missing_provisioning_is_honest(self):
        self.device = {"Platform": "script", "Settings_json": None}
        result = self.result()
        self.assertFalse(result["ready"])
        self.assertEqual(result["problem"], "provisioning_missing")
        self.assertIsNone(result["provisioning"])


class TestStatusSpeed(AdminTestCase):
    """Connexion Compte VoIP.ms : les DID passent par le cache
    partagé (600 s), le reste reste lu en direct à chaque fois."""

    def test_second_status_reuses_dids_cache(self):
        code, payload = self.post("status")
        self.assertEqual(code, 200, payload)
        self.assertTrue(payload["result"]["dids"]["ok"])
        code, payload = self.post("status")
        self.assertEqual(code, 200, payload)
        methods = self.methods_called()
        self.assertEqual(methods.count("getDIDsInfo"), 1)
        self.assertEqual(methods.count("getBalance"), 2)
        self.assertEqual(methods.count("getRegistrationStatus"), 2)
        self.assertEqual(methods.count("getSubAccounts"), 2)
