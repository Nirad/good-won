#!/usr/bin/env python3
"""Tests du convertisseur sync_dev_data — routage honnête.

Le 2026-12-11, le convertisseur inventait le routage de chaque DID
en collant « account: » + le compte SIP du snapshot, ce qui a affiché
un faux « account:589344 » pour le 873 alors qu'il pointait sur le
groupe grp:153153. Depuis le correctif (commit bb7dbe85) : le vrai
routage passe tel quel quand la source le fournit, sinon « unknown ».
Ces tests épinglent ce comportement pour qu'il ne régresse pas.
"""
import unittest

from sync_dev_data import convert


def snapshot(dids):
    return {
        "measuredAt": "2026-12-11T23:43:37-05:00",
        "account": "589344",
        "registered": True,
        "server": "ca.voip.ms",
        "pop": "105",
        "clientApp": "Acrobits",
        "protocol": "UDP",
        "registerNext": "",
        "balanceCad": 9.331,
        "cdrCallsToday": 0,
        "recentCalls": [],
        "dids": dids,
    }


def did(number, **extra):
    d = {
        "number": number,
        "city": "Amos, QC",
        "smsChannels": "SIP + courriel",
        "smsEnabled": True,
        "nextBilling": "",
        "twofaStatus": "unknown",
    }
    d.update(extra)
    return d


class RoutingHonnête(unittest.TestCase):
    def test_sans_routage_dans_la_source_unknown(self):
        out = convert(snapshot([did("873-473-0882"), did("514-382-8498")]))
        self.assertEqual([d["routing"] for d in out["dids"]], ["unknown", "unknown"])

    def test_jamais_de_routage_invente(self):
        out = convert(snapshot([did("873-473-0882")]))
        self.assertNotIn("account:589344", [d["routing"] for d in out["dids"]])

    def test_vrai_routage_passe_tel_quel(self):
        out = convert(snapshot([did("873-473-0882", routing="grp:153153")]))
        self.assertEqual(out["dids"][0]["routing"], "grp:153153")

    def test_routage_vide_devient_unknown(self):
        out = convert(snapshot([did("873-473-0882", routing="")]))
        self.assertEqual(out["dids"][0]["routing"], "unknown")


if __name__ == "__main__":
    unittest.main()
