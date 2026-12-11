"""Tests hors-ligne du payload importsnapshot : aucun réseau, aucun identifiant.

Cas tordus visés : ceux qui faisaient échouer le premier importsnapshot
du cron (disposition numérique 0, durationSeconds en string, champs
manquants, destination numérique, plus de 50 appels).
"""
import io
import json
import unittest
from contextlib import redirect_stdout
from unittest import mock

import build_snapshot_payload as bsp


def raw_with_cdr(rows, **extra):
    raw = {
        "measuredAt": "2026-12-10T19:30:00-05:00",
        "account": "123456",
        "registration": {
            "status": "success",
            "registrations": [{
                "registered": "yes",
                "server_hostname": "ca.voip.ms",
                "server_pop": "105",
                "useragent": "Exemple SIP",
                "transport": "UDP",
                "register_next": "2026-12-10 19:35:00",
            }],
        },
        "balance": {"status": "success", "balance": {"current_balance": "9.4495"}},
        "dids": {"status": "success", "dids": [{
            "did": "5145550100", "description": "Montreal, QC",
            "routing": "account:123456", "pop": "105",
            "sms_enabled": "1", "next_billing": "2027-01-10",
        }]},
        "cdr": {"status": "success", "cdr": rows},
    }
    raw.update(extra)
    return raw


def call(**kw):
    row = {"date": "2026-12-10 10:00:00", "callerid": "5145550100",
           "destination": "18005550100", "description": "OUT",
           "disposition": "ANSWERED", "seconds": 60, "total": "0.01"}
    row.update(kw)
    return row


class TestDisposition(unittest.TestCase):
    def test_numeric_zero_becomes_failed_string(self):
        payload = bsp.build_payload(raw_with_cdr([call(disposition=0)]))
        self.assertEqual(payload["recentCalls"][0]["disposition"], "FAILED")
        self.assertEqual(payload["cdrFailed"], 1)

    def test_numeric_and_garbage_variants(self):
        for value in (0, 1, 0.0, "0", "1", None, "", "???", True, [], {}):
            with self.subTest(value=value):
                self.assertEqual(bsp.normalize_disposition(value), "FAILED")

    def test_real_values_and_synonyms(self):
        self.assertEqual(bsp.normalize_disposition("ANSWERED"), "ANSWERED")
        self.assertEqual(bsp.normalize_disposition(" answered "), "ANSWERED")
        self.assertEqual(bsp.normalize_disposition("NO ANSWER"), "NO ANSWER")
        self.assertEqual(bsp.normalize_disposition("noanswer"), "NO ANSWER")
        self.assertEqual(bsp.normalize_disposition("BUSY"), "BUSY")
        self.assertEqual(bsp.normalize_disposition("FAILED"), "FAILED")


class TestCallFieldTypes(unittest.TestCase):
    def test_duration_string_float_negative_garbage(self):
        rows = [call(seconds="120"), call(seconds=61.9), call(seconds="-5"),
                call(seconds="abc"), call(seconds=None), call(seconds=True)]
        payload = bsp.build_payload(raw_with_cdr(rows))
        durations = sorted(c["durationSeconds"] for c in payload["recentCalls"])
        self.assertEqual(durations, [0, 0, 0, 0, 61, 120])
        for c in payload["recentCalls"]:
            self.assertIsInstance(c["durationSeconds"], int)

    def test_duration_under_alternate_keys(self):
        row = call()
        del row["seconds"]
        row["durationSeconds"] = "45"
        payload = bsp.build_payload(raw_with_cdr([row]))
        self.assertEqual(payload["recentCalls"][0]["durationSeconds"], 45)

    def test_numeric_destination_and_callerid_become_strings(self):
        payload = bsp.build_payload(raw_with_cdr([
            call(destination=5145550100, callerid=5145550199.0)]))
        c = payload["recentCalls"][0]
        self.assertEqual(c["destination"], "5145550100")
        self.assertEqual(c["callerid"], "5145550199")

    def test_total_string_comma_and_garbage(self):
        rows = [call(total="0,02"), call(total="abc"), call(total=None),
                call(total=float("nan"))]
        payload = bsp.build_payload(raw_with_cdr(rows))
        totals = sorted(c["total"] for c in payload["recentCalls"])
        self.assertEqual(totals, [0.0, 0.0, 0.0, 0.02])
        self.assertEqual(payload["cdrCostCad"], 0.02)

    def test_missing_fields_default_neutrally(self):
        payload = bsp.build_payload(raw_with_cdr([{}, {"disposition": "ANSWERED"}]))
        self.assertEqual(payload["cdrCallsToday"], 2)
        for c in payload["recentCalls"]:
            self.assertEqual(
                set(c), {"date", "callerid", "destination", "description",
                         "disposition", "durationSeconds", "total"})
            for key in ("date", "callerid", "destination", "description", "disposition"):
                self.assertIsInstance(c[key], str)

    def test_non_dict_rows_skipped(self):
        payload = bsp.build_payload(raw_with_cdr([call(), "junk", 42, None]))
        self.assertEqual(payload["cdrCallsToday"], 1)


class TestAggregatesAndCap(unittest.TestCase):
    def test_recent_capped_at_50_newest_first_aggregates_over_all(self):
        rows = [call(date=f"2026-12-10 {i // 60:02d}:{i % 60:02d}:00",
                     seconds=60, total=0.01) for i in range(60)]
        payload = bsp.build_payload(raw_with_cdr(rows))
        self.assertEqual(len(payload["recentCalls"]), 50)
        self.assertEqual(payload["recentCalls"][0]["date"], "2026-12-10 00:59:00")
        self.assertEqual(payload["cdrCallsToday"], 60)
        self.assertEqual(payload["cdrAnswered"], 60)
        self.assertEqual(payload["cdrMinutes"], 60.0)
        self.assertEqual(payload["cdrCostCad"], 0.6)

    def test_inbound_outbound_and_failed_buckets(self):
        rows = [
            call(description="IN:CAN", destination="5145550100",
                 disposition="NO ANSWER", seconds=0, total=0),
            call(destination="5145550100", description="", disposition="ANSWERED"),
            call(disposition="BUSY", seconds=0, total=0),
            call(disposition=0, seconds=0, total=0),
        ]
        payload = bsp.build_payload(raw_with_cdr(rows))
        self.assertEqual(payload["cdrInbound"], 2)
        self.assertEqual(payload["cdrOutbound"], 2)
        self.assertEqual(payload["cdrAnswered"], 1)
        self.assertEqual(payload["cdrNoAnswer"], 1)
        self.assertEqual(payload["cdrFailed"], 2)  # BUSY + numérique


class TestSections(unittest.TestCase):
    def test_full_payload_shape_and_types(self):
        payload = bsp.build_payload(raw_with_cdr([call()]))
        self.assertEqual(payload["account"], "123456")
        self.assertIs(payload["registered"], True)
        self.assertEqual(payload["pop"], 105)
        self.assertIsInstance(payload["pop"], int)
        self.assertEqual(payload["balanceCad"], 9.4495)
        self.assertEqual(payload["nextBilling"], "2027-01-10")
        self.assertEqual(payload["dids"], [{
            "number": "514-555-0100", "city": "Montreal, QC",
            "smsEnabled": True, "smsChannels": "SIP + courriel",
            "twofaStatus": "unknown"}])
        self.assertIs(payload["outgoingTested"], False)

    def test_missing_sections_give_neutral_defaults(self):
        payload = bsp.build_payload({"measuredAt": "2026-12-10T19:30:00-05:00"})
        self.assertEqual(payload["recentCalls"], [])
        self.assertEqual(payload["dids"], [])
        self.assertEqual(payload["cdrCallsToday"], 0)
        self.assertEqual(payload["balanceCad"], 0.0)
        self.assertIs(payload["registered"], False)
        self.assertEqual(payload["account"], "")

    def test_api_error_status_fails_loudly(self):
        raw = raw_with_cdr([call()])
        raw["cdr"] = {"status": "ip_not_enabled"}
        with self.assertRaises(bsp.SnapshotInputError):
            bsp.build_payload(raw)

    def test_method_name_keys_and_unwrapped_lists(self):
        raw = {"account": 123456, "getBalance": {"current_balance": 5},
               "getCDR": [call(disposition=0, seconds="30")],
               "getDIDsInfo": [{"did": 5145550100, "sms_enabled": 0}]}
        payload = bsp.build_payload(raw)
        self.assertEqual(payload["account"], "123456")
        self.assertEqual(payload["balanceCad"], 5.0)
        self.assertEqual(payload["recentCalls"][0]["disposition"], "FAILED")
        self.assertEqual(payload["recentCalls"][0]["durationSeconds"], 30)
        self.assertEqual(payload["dids"][0]["number"], "514-555-0100")
        self.assertIs(payload["dids"][0]["smsEnabled"], False)
        self.assertEqual(payload["dids"][0]["smsChannels"], "")

    def test_unregistered_without_details(self):
        raw = raw_with_cdr([call()])
        raw["registration"] = {"status": "success", "registered": "no"}
        payload = bsp.build_payload(raw)
        self.assertIs(payload["registered"], False)
        self.assertEqual(payload["registerNext"], "")


class TestCli(unittest.TestCase):
    def test_stdin_to_stdout(self):
        text = json.dumps(raw_with_cdr([call(disposition=0, seconds="12")]))
        out = io.StringIO()
        with mock.patch("sys.stdin", io.StringIO(text)), redirect_stdout(out):
            self.assertEqual(bsp.main(["-"]), 0)
        payload = json.loads(out.getvalue())
        self.assertEqual(payload["recentCalls"][0]["disposition"], "FAILED")
        self.assertEqual(payload["recentCalls"][0]["durationSeconds"], 12)

    def test_bad_json_returns_1(self):
        with mock.patch("sys.stdin", io.StringIO("{nope")):
            self.assertEqual(bsp.main(["-"]), 1)


if __name__ == "__main__":
    unittest.main()
