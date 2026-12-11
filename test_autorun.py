"""Tests hors-ligne : aucun appel réseau, aucun identifiant réel."""
import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import mock

import autorun


class TestSummarizeCdr(unittest.TestCase):
    def test_counts_and_recent(self):
        rows = [
            {"date": "2026-12-10 10:00:00", "callerid": "5145550100",
             "destination": "18005550100", "description": "OUT",
             "disposition": "ANSWERED", "seconds": 120, "total": "0.02"},
            {"date": "2026-12-10 11:00:00", "callerid": "5145550199",
             "destination": "5145550100", "description": "IN:CAN",
             "disposition": "NO ANSWER", "seconds": 0, "total": 0},
            {"date": "2026-12-10 09:00:00", "callerid": "5145550100",
             "destination": "5145550111", "description": "OUT",
             "disposition": "FAILED", "seconds": 0, "total": 0},
        ]
        summary, recent = autorun.summarize_cdr(rows, {"5145550100"})
        self.assertEqual(summary["total"], 3)
        self.assertEqual(summary["answered"], 1)
        self.assertEqual(summary["noAnswer"], 1)
        self.assertEqual(summary["failed"], 1)
        self.assertEqual(summary["inbound"], 1)
        self.assertEqual(summary["outbound"], 2)
        self.assertEqual(summary["minutes"], 2.0)
        self.assertEqual(recent[0]["date"], "2026-12-10 11:00:00")


class TestNoCredentials(unittest.TestCase):
    def test_run_once_without_env_is_graceful(self):
        with TemporaryDirectory() as tmp:
            data_file = Path(tmp) / "data.json"
            env = {k: v for k, v in os.environ.items()
                   if not k.startswith("VOIPMS_")}
            with mock.patch.dict(os.environ, env, clear=True):
                code = autorun.run_once(data_file)
            self.assertEqual(code, 0)
            self.assertIn("not_configured", data_file.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
